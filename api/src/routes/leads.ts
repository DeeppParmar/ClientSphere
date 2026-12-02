import { Router } from 'express';
import { z } from 'zod';
import { withOrgTransaction } from '../db/pool.js';
import { AppError } from '../lib/errors.js';
import { visibleTo } from '../lib/visibility.js';
import { normalizeDomain, normalizeEmail, normalizePhone } from '../lib/normalize.js';
import {
  enqueueOutbox,
  parseIfMatchRequired,
  validateCustomFields,
  writeAuditLog,
} from '../lib/audit.js';
import {
  applyPolicyToRows,
  assertOptimisticVersionOrThrow,
  assertReadOnlyFieldsNotModified,
  decodeCursor,
  encodeCursor,
  parseLimit,
  toCsv,
  toSummaryRows,
} from '../lib/crmHelpers.js';
import { config } from '../config.js';
import { idempotencyMiddleware } from '../middleware/idempotency.js';
import { type AuthedRequest } from '../middleware/auth.js';

export const leadsRouter = Router();

const createLeadSchema = z.object({
  firstName: z.string().min(1).max(120),
  lastName: z.string().min(1).max(120),
  email: z.string().trim().email().optional().nullable(),
  phone: z.string().max(40).optional().nullable(),
  companyName: z.string().max(200).optional().nullable(),
  jobTitle: z.string().max(160).optional().nullable(),
  source: z.string().max(80).default('manual'),
  status: z.enum(['new', 'contacted', 'qualified', 'disqualified']).default('new'),
  shareScope: z.enum(['PRIVATE', 'TEAM', 'ORG']).default('TEAM'),
  customFields: z.record(z.unknown()).optional(),
});

const updateLeadSchema = createLeadSchema.partial().extend({
  ownerId: z.string().uuid().optional(),
});

const convertLeadSchema = z.object({
  createOpportunity: z.boolean().default(true),
  opportunityTitle: z.string().min(1).max(200).optional(),
  amount: z.string().regex(/^\d+(\.\d{1,2})?$/).default('25000.00'),
  closeDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

leadsRouter.get('/', async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const limit = parseLimit(req.query.limit);
    const cursor = decodeCursor(req.query.cursor);
    const status = typeof req.query.status === 'string' ? req.query.status : null;
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';

    const data = await withOrgTransaction(user.orgId, async (c) => {
      const params: unknown[] = [];
      const add = (v: unknown) => {
        params.push(v);
        return `$${params.length}`;
      };
      const conds = [visibleTo(user, 'lead', 'l', add)];
      if (status) conds.push(`l.status = ${add(status)}`);
      if (q) {
        const p = add(`%${q}%`);
        conds.push(`(l.first_name || ' ' || l.last_name ILIKE ${p} OR COALESCE(l.company_name,'') ILIKE ${p})`);
      }
      if (cursor) {
        const pTs = add(cursor.createdAt);
        const pId = add(cursor.id);
        conds.push(`(l.created_at, l.id) < (${pTs}::timestamptz, ${pId}::uuid)`);
      }

      const limP = add(limit + 1);
      const r = await c.query(
        `SELECT l.id, l.first_name, l.last_name, l.company_name, l.job_title, l.source, l.status, l.score,
                l.owner_id, u.full_name AS owner_name, l.team_id, l.share_scope, l.version, l.created_at, l.updated_at
         FROM leads l
         LEFT JOIN users u ON u.id = l.owner_id AND u.org_id = l.org_id
         WHERE ${conds.join(' AND ')}
         ORDER BY l.created_at DESC, l.id DESC
         LIMIT ${limP}::int`,
        params
      );

      const hasMore = r.rows.length > limit;
      const slice = hasMore ? r.rows.slice(0, limit) : r.rows;
      return {
        items: toSummaryRows('lead', slice),
        nextCursor: hasMore ? encodeCursor(slice[slice.length - 1]) : null,
      };
    });

    res.json(data);
  } catch (err) {
    next(err);
  }
});

leadsRouter.get('/export', async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const csv = await withOrgTransaction(user.orgId, async (c) => {
      const params: unknown[] = [];
      const vis = visibleTo(user, 'lead', 'l', (v) => {
        params.push(v);
        return `$${params.length}`;
      });
      const r = await c.query(
        `SELECT l.id, l.first_name, l.last_name, l.email, l.phone, l.company_name, l.job_title, l.status, l.score, l.source, l.created_at
         FROM leads l WHERE ${vis} ORDER BY l.created_at DESC LIMIT 1000`,
        params
      );
      const masked = await applyPolicyToRows(c, user, 'lead', r.rows, 'export', req.requestId);
      return toCsv(
        ['id', 'first_name', 'last_name', 'email', 'phone', 'company_name', 'job_title', 'status', 'score', 'source', 'created_at'],
        masked
      );
    });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="leads.csv"');
    res.send(csv);
  } catch (err) {
    next(err);
  }
});

leadsRouter.post('/', idempotencyMiddleware(false), async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const body = createLeadSchema.parse(req.body);
    const normEmail = normalizeEmail(body.email);
    const normPhone = normalizePhone(body.phone);
    const defaultTeamId = user.teamIds[0] || null;

    let score = 20;
    let scoreFactors: unknown[] = [];
    try {
      const pyRes = await fetch(`${config.pyServiceUrl}/v1/leads/score`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Service-Token': config.serviceToken },
        body: JSON.stringify({
          leads: [{
            id: 'new',
            first_name: body.firstName,
            last_name: body.lastName,
            email: normEmail,
            phone: normPhone,
            company_name: body.companyName,
            job_title: body.jobTitle,
            source: body.source,
          }],
        }),
      });
      if (pyRes.ok) {
        const parsed = (await pyRes.json()) as { results: Array<{ score: number; factors: unknown[] }> };
        if (parsed.results?.[0]) {
          score = parsed.results[0].score;
          scoreFactors = parsed.results[0].factors;
        }
      }
    } catch {
      // Fallback score when intelligence service is unavailable in unit tests
    }

    const created = await withOrgTransaction(user.orgId, async (c) => {
      const checkDup = async (col: 'normalized_email' | 'normalized_phone', val: string | null) => {
        if (!val) return;
        const dup = await c.query<{ id: string }>(
          `SELECT id FROM leads WHERE org_id = $1 AND ${col} = $2 AND archived_at IS NULL LIMIT 1`,
          [user.orgId, val]
        );
        if (dup.rows.length > 0) {
          const vp: unknown[] = [dup.rows[0].id];
          const vis = visibleTo(user, 'lead', 'l', (v) => {
            vp.push(v);
            return `$${vp.length}`;
          });
          const canSee = await c.query(`SELECT 1 FROM leads l WHERE l.id = $1 AND ${vis}`, vp);
          throw new AppError(
            409,
            'DUPLICATE',
            'Lead with matching email or phone already exists',
            canSee.rows.length > 0 ? { existingId: dup.rows[0].id } : undefined
          );
        }
      };

      await checkDup('normalized_email', normEmail);
      await checkDup('normalized_phone', normPhone);
      const customFields = await validateCustomFields(c, user.orgId, 'lead', body.customFields);

      const ins = await c.query(
        `INSERT INTO leads (org_id, first_name, last_name, email, normalized_email, phone, normalized_phone,
                            company_name, normalized_domain, job_title, source, status, score, score_factors,
                            owner_id, team_id, share_scope, custom_fields)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,$15,$16,$17,$18::jsonb)
         RETURNING *`,
        [
          user.orgId, body.firstName, body.lastName, body.email || null, normEmail,
          body.phone || null, normPhone, body.companyName || null,
          normEmail ? normEmail.split('@')[1] : normalizeDomain(body.companyName),
          body.jobTitle || null, body.source, body.status, score, JSON.stringify(scoreFactors),
          user.id, defaultTeamId, body.shareScope, JSON.stringify(customFields),
        ]
      );
      const row = ins.rows[0];
      await writeAuditLog(c, {
        orgId: user.orgId,
        actorId: user.id,
        entityType: 'lead',
        entityId: row.id,
        action: 'create',
        afterData: row,
        requestId: req.requestId,
      });
      await enqueueOutbox(c, {
        orgId: user.orgId,
        eventType: 'record_created',
        aggregateType: 'lead',
        aggregateId: row.id,
        payload: { record: row },
      });
      const [masked] = await applyPolicyToRows(c, user, 'lead', [row]);
      return masked;
    });

    res.status(201).json({ lead: created });
  } catch (err) {
    next(err);
  }
});

leadsRouter.get('/:id', async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const data = await withOrgTransaction(user.orgId, async (c) => {
      const params: unknown[] = [req.params.id];
      const vis = visibleTo(user, 'lead', 'l', (v) => {
        params.push(v);
        return `$${params.length}`;
      });
      const r = await c.query(
        `SELECT l.*, u.full_name AS owner_name FROM leads l
         LEFT JOIN users u ON u.id = l.owner_id AND u.org_id = l.org_id
         WHERE l.id = $1 AND ${vis}`,
        params
      );
      if (r.rows.length === 0) throw new AppError(404, 'NOT_FOUND', 'Lead not found');

      const [lead] = await applyPolicyToRows(c, user, 'lead', r.rows, 'read_sensitive', req.requestId);
      const acts = await c.query(
        `SELECT * FROM activities WHERE org_id = $1 AND lead_id = $2 AND archived_at IS NULL ORDER BY created_at DESC LIMIT 50`,
        [user.orgId, req.params.id]
      );
      const audits = await c.query(
        `SELECT a.*, u.full_name AS actor_name FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id AND u.org_id = a.org_id
         WHERE a.org_id = $1 AND a.entity_type = 'lead' AND a.entity_id = $2 ORDER BY a.created_at DESC LIMIT 30`,
        [user.orgId, req.params.id]
      );
      const consents = await c.query(
        `SELECT * FROM consents WHERE org_id = $1 AND subject_type = 'lead' AND subject_id = $2 ORDER BY captured_at DESC`,
        [user.orgId, req.params.id]
      );
      return { lead, activities: acts.rows, auditLog: audits.rows, consents: consents.rows };
    });

    res.json(data);
  } catch (err) {
    next(err);
  }
});

leadsRouter.patch('/:id', async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const expectedVersion = parseIfMatchRequired(req.header('If-Match'));
    const body = updateLeadSchema.parse(req.body);

    const updated = await withOrgTransaction(user.orgId, async (c) => {
      await assertReadOnlyFieldsNotModified(c, user, 'lead', Object.keys(req.body || {}));

      const params: unknown[] = [req.params.id];
      const vis = visibleTo(user, 'lead', 'l', (v) => {
        params.push(v);
        return `$${params.length}`;
      });
      const existingRes = await c.query(`SELECT l.* FROM leads l WHERE l.id = $1 AND ${vis}`, params);
      if (existingRes.rows.length === 0) throw new AppError(404, 'NOT_FOUND', 'Lead not found');
      const before = existingRes.rows[0];

      if (body.ownerId && body.ownerId !== before.owner_id) {
        if (user.role !== 'sales_manager' || !before.team_id || !user.managedTeamIds.includes(before.team_id)) {
          throw new AppError(403, 'MANAGER_REQUIRED', 'Only a manager of this team can reassign ownership');
        }
      }

      const nextEmail = body.email !== undefined ? body.email : before.email;
      const nextPhone = body.phone !== undefined ? body.phone : before.phone;
      const customFields = body.customFields !== undefined
        ? await validateCustomFields(c, user.orgId, 'lead', body.customFields)
        : before.custom_fields;

      const upd = await c.query(
        `UPDATE leads
         SET first_name = $1, last_name = $2, email = $3, normalized_email = $4,
             phone = $5, normalized_phone = $6, company_name = $7, job_title = $8,
             status = $9, owner_id = $10, share_scope = $11, custom_fields = $12::jsonb, version = version + 1
         WHERE id = $13 AND org_id = $14 AND version = $15 AND archived_at IS NULL
         RETURNING *`,
        [
          body.firstName ?? before.first_name,
          body.lastName ?? before.last_name,
          nextEmail,
          normalizeEmail(nextEmail),
          nextPhone,
          normalizePhone(nextPhone),
          body.companyName !== undefined ? body.companyName : before.company_name,
          body.jobTitle !== undefined ? body.jobTitle : before.job_title,
          body.status ?? before.status,
          body.ownerId ?? before.owner_id,
          body.shareScope ?? before.share_scope,
          JSON.stringify(customFields),
          req.params.id,
          user.orgId,
          expectedVersion,
        ]
      );

      if (upd.rows.length === 0) {
        await assertOptimisticVersionOrThrow(c, user, 'lead', 'leads', String(req.params.id));
      }

      const after = upd.rows[0];
      await writeAuditLog(c, {
        orgId: user.orgId,
        actorId: user.id,
        entityType: 'lead',
        entityId: after.id,
        action: 'update',
        beforeData: before,
        afterData: after,
        requestId: req.requestId,
      });
      await enqueueOutbox(c, {
        orgId: user.orgId,
        eventType: 'field_changed',
        aggregateType: 'lead',
        aggregateId: after.id,
        payload: { before, after },
      });
      const [masked] = await applyPolicyToRows(c, user, 'lead', [after]);
      return masked;
    });

    res.json({ lead: updated });
  } catch (err) {
    next(err);
  }
});

leadsRouter.delete('/:id', async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    await withOrgTransaction(user.orgId, async (c) => {
      const params: unknown[] = [req.params.id];
      const vis = visibleTo(user, 'lead', 'l', (v) => {
        params.push(v);
        return `$${params.length}`;
      });
      const r = await c.query(`SELECT l.* FROM leads l WHERE l.id = $1 AND ${vis}`, params);
      if (r.rows.length === 0) throw new AppError(404, 'NOT_FOUND', 'Lead not found');
      await c.query(`UPDATE leads SET archived_at = now(), version = version + 1 WHERE id = $1 AND org_id = $2`, [req.params.id, user.orgId]);
      await writeAuditLog(c, {
        orgId: user.orgId,
        actorId: user.id,
        entityType: 'lead',
        entityId: String(req.params.id),
        action: 'archive',
        beforeData: r.rows[0],
        requestId: req.requestId,
      });
    });
    res.json({ archived: true });
  } catch (err) {
    next(err);
  }
});

leadsRouter.post('/:id/unarchive', async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const lead = await withOrgTransaction(user.orgId, async (c) => {
      const r = await c.query(
        `UPDATE leads SET archived_at = NULL, version = version + 1
         WHERE id = $1 AND org_id = $2 AND archived_at IS NOT NULL RETURNING *`,
        [req.params.id, user.orgId]
      );
      if (r.rows.length === 0) throw new AppError(404, 'NOT_FOUND', 'Archived lead not found');
      await writeAuditLog(c, {
        orgId: user.orgId,
        actorId: user.id,
        entityType: 'lead',
        entityId: String(req.params.id),
        action: 'unarchive',
        afterData: r.rows[0],
        requestId: req.requestId,
      });
      return r.rows[0];
    });
    res.json({ lead });
  } catch (err) {
    next(err);
  }
});

leadsRouter.post('/:id/convert', idempotencyMiddleware(true), async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const body = convertLeadSchema.parse(req.body || {});

    const converted = await withOrgTransaction(user.orgId, async (c) => {
      const params: unknown[] = [req.params.id];
      const vis = visibleTo(user, 'lead', 'l', (v) => {
        params.push(v);
        return `$${params.length}`;
      });
      const leadRes = await c.query(`SELECT l.* FROM leads l WHERE l.id = $1 AND ${vis} FOR UPDATE`, params);
      if (leadRes.rows.length === 0) throw new AppError(404, 'NOT_FOUND', 'Lead not found');
      const lead = leadRes.rows[0];
      if (lead.status === 'converted') {
        throw new AppError(409, 'ALREADY_CONVERTED', 'Lead is already converted', {
          contactId: lead.converted_contact_id,
          companyId: lead.converted_company_id,
          opportunityId: lead.converted_opportunity_id,
        });
      }

      const domain = lead.normalized_email ? lead.normalized_email.split('@')[1] : normalizeDomain(lead.company_name);
      let companyId: string;
      const compLookup = domain
        ? await c.query<{ id: string }>(
            `SELECT id FROM companies WHERE org_id = $1 AND normalized_domain = $2 AND archived_at IS NULL`,
            [user.orgId, domain]
          )
        : { rows: [] };

      if (compLookup.rows.length > 0) {
        companyId = compLookup.rows[0].id;
      } else {
        const compIns = await c.query<{ id: string }>(
          `INSERT INTO companies (org_id, name, domain, normalized_domain, owner_id, team_id, share_scope)
           VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
          [user.orgId, lead.company_name || `${lead.first_name} ${lead.last_name} Co`, domain, domain, lead.owner_id, lead.team_id, lead.share_scope]
        );
        companyId = compIns.rows[0].id;
      }

      let contactId: string;
      const existingCont = lead.normalized_email
        ? await c.query<{ id: string }>(
            `SELECT id FROM contacts WHERE org_id = $1 AND normalized_email = $2 AND archived_at IS NULL AND merged_into_id IS NULL`,
            [user.orgId, lead.normalized_email]
          )
        : { rows: [] };

      if (existingCont.rows.length > 0) {
        contactId = existingCont.rows[0].id;
      } else {
        const contIns = await c.query<{ id: string }>(
          `INSERT INTO contacts (org_id, first_name, last_name, email, normalized_email, phone, normalized_phone, job_title, owner_id, team_id, share_scope)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
          [user.orgId, lead.first_name, lead.last_name, lead.email, lead.normalized_email, lead.phone, lead.normalized_phone, lead.job_title, lead.owner_id, lead.team_id, lead.share_scope]
        );
        contactId = contIns.rows[0].id;
      }

      const hasPrimary = await c.query(
        `SELECT 1 FROM contact_companies WHERE contact_id = $1 AND is_primary = true`,
        [contactId]
      );
      await c.query(
        `INSERT INTO contact_companies (org_id, contact_id, company_id, role_title, is_primary)
         VALUES ($1, $2, $3, $4, $5) ON CONFLICT (contact_id, company_id) DO NOTHING`,
        [user.orgId, contactId, companyId, lead.job_title || 'Primary Contact', hasPrimary.rows.length === 0]
      );

      let opportunityId: string | null = null;
      if (body.createOpportunity) {
        const pipeRes = await c.query<{ pipeline_id: string; stage_id: string }>(
          `SELECT p.id AS pipeline_id, s.id AS stage_id
           FROM pipelines p
           JOIN stages s ON s.pipeline_id = p.id AND s.org_id = p.org_id
           WHERE p.org_id = $1 AND p.archived_at IS NULL
           ORDER BY p.is_default DESC, s.position ASC
           LIMIT 1`,
          [user.orgId]
        );
        if (pipeRes.rows.length === 0) throw new AppError(400, 'NO_PIPELINE', 'No active pipeline configured');
        const { pipeline_id, stage_id } = pipeRes.rows[0];
        const oppIns = await c.query<{ id: string }>(
          `INSERT INTO opportunities (org_id, title, pipeline_id, stage_id, company_id, owner_id, team_id, share_scope, amount, close_date)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
          [
            user.orgId,
            body.opportunityTitle || `${lead.company_name || lead.last_name} — New Opportunity`,
            pipeline_id, stage_id, companyId, lead.owner_id, lead.team_id, lead.share_scope,
            body.amount,
            body.closeDate || new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10),
          ]
        );
        opportunityId = oppIns.rows[0].id;
        await c.query(
          `INSERT INTO opportunity_contacts (org_id, opportunity_id, contact_id, role) VALUES ($1,$2,$3,'Primary Contact')`,
          [user.orgId, opportunityId, contactId]
        );
        await c.query(
          `INSERT INTO stage_history (org_id, opportunity_id, from_stage_id, to_stage_id, changed_by) VALUES ($1,$2,NULL,$3,$4)`,
          [user.orgId, opportunityId, stage_id, user.id]
        );
      }

      // Archive converted lead cleanly
      await c.query(
        `UPDATE leads SET status = 'converted', converted_contact_id = $1, converted_company_id = $2,
                          converted_opportunity_id = $3, converted_at = now(), archived_at = now(), version = version + 1
         WHERE id = $4 AND org_id = $5`,
        [contactId, companyId, opportunityId, lead.id, user.orgId]
      );

      await writeAuditLog(c, {
        orgId: user.orgId,
        actorId: user.id,
        entityType: 'lead',
        entityId: lead.id,
        action: 'convert',
        afterData: { contactId, companyId, opportunityId },
        requestId: req.requestId,
      });

      return { leadId: lead.id, contactId, companyId, opportunityId };
    });

    res.json(converted);
  } catch (err) {
    next(err);
  }
});

leadsRouter.get('/:id/duplicates', async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const payload = await withOrgTransaction(user.orgId, async (c) => {
      const p1: unknown[] = [req.params.id];
      const vis1 = visibleTo(user, 'lead', 'l', (v) => {
        p1.push(v);
        return `$${p1.length}`;
      });
      const target = await c.query(`SELECT id, first_name, last_name, email, phone, company_name FROM leads l WHERE l.id = $1 AND ${vis1}`, p1);
      if (target.rows.length === 0) throw new AppError(404, 'NOT_FOUND', 'Lead not found');

      const p2: unknown[] = [req.params.id];
      const vis2 = visibleTo(user, 'lead', 'l', (v) => {
        p2.push(v);
        return `$${p2.length}`;
      });
      const others = await c.query(
        `SELECT id, first_name, last_name, email, phone, company_name FROM leads l WHERE l.id <> $1 AND ${vis2} LIMIT 500`,
        p2
      );
      return { target: target.rows[0], others: others.rows };
    });

    const pyRes = await fetch(`${config.pyServiceUrl}/v1/leads/duplicates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Service-Token': config.serviceToken },
      body: JSON.stringify({ candidates: [payload.target], existing: payload.others, threshold: 75 }),
    });
    if (!pyRes.ok) throw new AppError(502, 'PY_UNAVAILABLE', 'Duplicate detection service unavailable');
    res.json(await pyRes.json());
  } catch (err) {
    next(err);
  }
});
