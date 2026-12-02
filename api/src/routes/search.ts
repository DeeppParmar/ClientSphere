import { Router } from 'express';
import { withOrgTransaction } from '../db/pool.js';
import { config } from '../config.js';
import { logger } from '../lib/logger.js';
import { visibleTo } from '../lib/visibility.js';
import { toSummaryRows } from '../lib/crmHelpers.js';
import { searchLimiter, type AuthedRequest } from '../middleware/auth.js';

export const searchRouter = Router();

// Top-bar search: visible-only summary results grouped by type (max 5 each)
searchRouter.get('/search', searchLimiter, async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (!q) {
      res.json({ leads: [], contacts: [], companies: [], opportunities: [] });
      return;
    }

    const results = await withOrgTransaction(user.orgId, async (c) => {
      const searchEntity = async (entity: 'lead' | 'contact' | 'company' | 'opportunity', sqlBuilder: (vis: string, qParam: string) => string) => {
        const params: unknown[] = [`%${q}%`];
        const vis = visibleTo(user, entity, 't', (v) => { params.push(v); return `$${params.length}`; });
        const r = await c.query(sqlBuilder(vis, '$1'), params);
        return toSummaryRows(entity, r.rows);
      };

      const [leads, contacts, companies, opportunities] = await Promise.all([
        searchEntity('lead', (vis, qp) => `SELECT t.id, t.first_name, t.last_name, t.company_name, t.status, t.score FROM leads t WHERE ${vis} AND (t.first_name || ' ' || t.last_name ILIKE ${qp} OR COALESCE(t.company_name,'') ILIKE ${qp}) LIMIT 5`),
        searchEntity('contact', (vis, qp) => `SELECT t.id, t.first_name, t.last_name, t.job_title FROM contacts t WHERE ${vis} AND t.merged_into_id IS NULL AND (t.first_name || ' ' || t.last_name ILIKE ${qp} OR COALESCE(t.job_title,'') ILIKE ${qp}) LIMIT 5`),
        searchEntity('company', (vis, qp) => `SELECT t.id, t.name, t.domain, t.industry FROM companies t WHERE ${vis} AND (t.name ILIKE ${qp} OR COALESCE(t.domain,'') ILIKE ${qp}) LIMIT 5`),
        searchEntity('opportunity', (vis, qp) => `SELECT t.id, t.title, t.close_date FROM opportunities t WHERE ${vis} AND t.title ILIKE ${qp} LIMIT 5`),
      ]);

      return { leads, contacts, companies, opportunities };
    });

    res.json(results);
  } catch (err) {
    next(err);
  }
});

// Sales dashboard: API filters rows via visibleTo(user) BEFORE sending to authz-blind intelligence service
searchRouter.get('/dashboard', async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const asOf = typeof req.query.asOf === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.asOf)
      ? req.query.asOf
      : new Date().toISOString().slice(0, 10);
    const scope = req.query.scope === 'me' ? 'me' : 'teams';
    const period = typeof req.query.period === 'string' ? req.query.period : 'quarter';

    const payload = await withOrgTransaction(user.orgId, async (c) => {
      const stagesRes = await c.query(
        `SELECT id, name, position, probability, is_won AS is_closed_won, is_lost AS is_closed_lost
         FROM stages WHERE org_id = $1 ORDER BY position ASC`,
        [user.orgId]
      );

      const oppParams: unknown[] = [];
      const addOpp = (v: unknown) => { oppParams.push(v); return `$${oppParams.length}`; };
      const oppConds = [visibleTo(user, 'opportunity', 'o', addOpp)];
      if (scope === 'me') oppConds.push(`o.owner_id = ${addOpp(user.id)}`);

      const oppsRes = await c.query(
        `SELECT o.id, o.stage_id, o.amount::text AS amount, o.close_date::text AS close_date,
                o.created_at::date::text AS created_at, false AS is_archived
         FROM opportunities o WHERE ${oppConds.join(' AND ')}`,
        oppParams
      );

      const histRes = await c.query(
        `SELECT sh.opportunity_id, sh.from_stage_id, sh.to_stage_id, sh.changed_at::date::text AS changed_at
         FROM stage_history sh
         JOIN opportunities o ON o.id = sh.opportunity_id AND o.org_id = sh.org_id
         WHERE ${oppConds.join(' AND ')}`,
        oppParams
      );

      const leadParams: unknown[] = [];
      const addLead = (v: unknown) => { leadParams.push(v); return `$${leadParams.length}`; };
      const leadConds = [visibleTo(user, 'lead', 'l', addLead), `l.status <> 'converted'`];
      if (scope === 'me') leadConds.push(`l.owner_id = ${addLead(user.id)}`);
      const leadsRes = await c.query(
        `SELECT l.id, l.first_name, l.last_name, l.email, l.phone, l.company_name, l.job_title, l.source,
                l.created_at::date::text AS created_at,
                COALESCE((SELECT status = 'granted' FROM consents co WHERE co.org_id = l.org_id AND co.subject_type = 'lead' AND co.subject_id = l.id AND co.channel = 'email' ORDER BY co.captured_at DESC LIMIT 1), true) AS has_consent
         FROM leads l WHERE ${leadConds.join(' AND ')} LIMIT 200`,
        leadParams
      );

      const actParams: unknown[] = [];
      const actVis = visibleTo(user, 'activity', 'a', (v) => { actParams.push(v); return `$${actParams.length}`; });
      const followUpsRes = await c.query(
        `SELECT a.id, a.type, a.subject, a.status, a.due_at, a.version, a.opportunity_id, a.contact_id, a.lead_id
         FROM activities a
         WHERE ${actVis} AND a.status = 'open' AND a.due_at IS NOT NULL
           AND a.due_at <= (date_trunc('day', now()) + interval '1 day')
         ORDER BY a.due_at ASC LIMIT 20`,
        actParams
      );

      return {
        stages: stagesRes.rows,
        opportunities: oppsRes.rows,
        stageHistory: histRes.rows,
        leads: leadsRes.rows,
        followUps: followUpsRes.rows,
        counts: {
          visibleLeads: leadsRes.rows.length,
          visibleOpportunities: oppsRes.rows.length,
        },
      };
    });

    const analyticsReq = {
      as_of: asOf,
      period_granularity: period === 'month' ? 'month' : 'quarter',
      stages: payload.stages,
      opportunities: payload.opportunities,
      stage_history: payload.stageHistory,
    };

    const callPy = async (path: string, body: unknown) => {
      try {
        const r = await fetch(`${config.pyServiceUrl}${path}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Service-Token': config.serviceToken,
            ...(req.requestId ? { 'X-Request-Id': req.requestId } : {}),
          },
          body: JSON.stringify(body),
        });
        if (!r.ok) {
          logger.warn({ path, status: r.status, text: await r.text() }, 'Intelligence service error');
          return null;
        }
        return await r.json();
      } catch {
        return null;
      }
    };

    const [forecast, conversion, velocity, priority] = await Promise.all([
      callPy('/v1/analytics/forecast', analyticsReq),
      callPy('/v1/analytics/stage-conversion', analyticsReq),
      callPy('/v1/analytics/sales-velocity', analyticsReq),
      callPy('/v1/analytics/lead-priority', { as_of: asOf, leads: payload.leads }),
    ]);

    const leadMap = new Map(payload.leads.map((l: any) => [l.id, l]));
    const priorityLeads = (priority?.ranked || []).slice(0, 10).map((item: any) => {
      const l = leadMap.get(item.id) || {};
      return {
        ...item,
        name: `${l.first_name || ''} ${l.last_name || ''}`.trim(),
        companyName: l.company_name || '',
      };
    });

    res.json({
      asOf,
      scope,
      period,
      counts: payload.counts,
      followUps: payload.followUps,
      forecast,
      conversion,
      velocity,
      priorityLeads,
      priorityAssumptions: priority?.assumptions || [],
    });
  } catch (err) {
    next(err);
  }
});
