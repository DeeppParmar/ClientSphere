import { Router } from 'express';
import { z } from 'zod';
import { withOrgTransaction } from '../db/pool.js';
import { AppError } from '../lib/errors.js';
import { visibleTo } from '../lib/visibility.js';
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
import { idempotencyMiddleware } from '../middleware/idempotency.js';
import { type AuthedRequest } from '../middleware/auth.js';

export const opportunitiesRouter = Router();

const createOppSchema = z.object({
  title: z.string().min(1).max(200),
  pipelineId: z.string().uuid().optional(),
  stageId: z.string().uuid().optional(),
  companyId: z.string().uuid(),
  amount: z.string().regex(/^\d+(\.\d{1,2})?$/).default('0.00'),
  closeDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
  shareScope: z.enum(['PRIVATE', 'TEAM', 'ORG']).default('TEAM'),
  customFields: z.record(z.unknown()).optional(),
});

const updateOppSchema = z.object({
  title: z.string().min(1).max(200).optional(),
  amount: z.string().regex(/^\d+(\.\d{1,2})?$/).optional(),
  closeDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
  lostReason: z.string().max(500).optional().nullable(),
  ownerId: z.string().uuid().optional(),
  shareScope: z.enum(['PRIVATE', 'TEAM', 'ORG']).optional(),
  customFields: z.record(z.unknown()).optional(),
});

const moveStageSchema = z.object({
  toStageId: z.string().uuid(),
  amount: z.string().regex(/^\d+(\.\d{1,2})?$/).optional(),
  closeDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
  lostReason: z.string().max(500).optional().nullable(),
});

const collaboratorSchema = z.object({
  userId: z.string().uuid(),
  role: z.string().min(1).max(60).default('collaborator'),
});

opportunitiesRouter.get('/', async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const limit = parseLimit(req.query.limit);
    const cursor = decodeCursor(req.query.cursor);
    const stageId = typeof req.query.stageId === 'string' ? req.query.stageId : null;
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';

    const data = await withOrgTransaction(user.orgId, async (c) => {
      const params: unknown[] = [];
      const add = (v: unknown) => { params.push(v); return `$${params.length}`; };
      const conds = [visibleTo(user, 'opportunity', 'o', add)];
      if (stageId) conds.push(`o.stage_id = ${add(stageId)}`);
      if (q) conds.push(`o.title ILIKE ${add(`%${q}%`)}`);
      if (cursor) {
        const pTs = add(cursor.createdAt);
        const pId = add(cursor.id);
        conds.push(`(o.created_at, o.id) < (${pTs}::timestamptz, ${pId}::uuid)`);
      }

      const limP = add(limit + 1);
      const r = await c.query(
        `SELECT o.id, o.title, o.pipeline_id, o.stage_id, s.name AS stage_name, s.probability, s.is_won, s.is_lost,
                o.company_id, co.name AS company_name, o.owner_id, u.full_name AS owner_name, o.team_id, o.share_scope,
                o.close_date, o.version, o.created_at, o.updated_at
         FROM opportunities o
         JOIN stages s ON s.id = o.stage_id AND s.org_id = o.org_id
         JOIN companies co ON co.id = o.company_id AND co.org_id = o.org_id
         LEFT JOIN users u ON u.id = o.owner_id AND u.org_id = o.org_id
         WHERE ${conds.join(' AND ')}
         ORDER BY o.created_at DESC, o.id DESC
         LIMIT ${limP}::int`,
        params
      );
      const hasMore = r.rows.length > limit;
      const slice = hasMore ? r.rows.slice(0, limit) : r.rows;
      return {
        items: toSummaryRows('opportunity', slice),
        nextCursor: hasMore ? encodeCursor(slice[slice.length - 1]) : null,
      };
    });

    res.json(data);
  } catch (err) {
    next(err);
  }
});

opportunitiesRouter.get('/kanban', async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const requestedPipelineId = typeof req.query.pipelineId === 'string' ? req.query.pipelineId : null;

    const data = await withOrgTransaction(user.orgId, async (c) => {
      const allPipes = (
        await c.query<{ id: string; name: string; is_default: boolean }>(
          `SELECT id, name, is_default FROM pipelines WHERE org_id = $1 AND archived_at IS NULL ORDER BY is_default DESC, created_at ASC`,
          [user.orgId]
        )
      ).rows;
      if (allPipes.length === 0) return { pipelines: [], pipeline: null, columns: [] };
      const pipeline = (requestedPipelineId && allPipes.find((p) => p.id === requestedPipelineId)) || allPipes[0];

      const stagesRes = await c.query<{
        id: string; name: string; position: number; probability: number; is_won: boolean; is_lost: boolean;
      }>(
        `SELECT id, name, position, probability, is_won, is_lost
         FROM stages WHERE org_id = $1 AND pipeline_id = $2 ORDER BY position ASC`,
        [user.orgId, pipeline.id]
      );

      const transitionsRes = await c.query<{ from_stage_id: string; to_stage_id: string; requires_manager: boolean }>(
        `SELECT from_stage_id, to_stage_id, requires_manager FROM stage_transitions WHERE org_id = $1 AND pipeline_id = $2`,
        [user.orgId, pipeline.id]
      );

      const params: unknown[] = [pipeline.id];
      const vis = visibleTo(user, 'opportunity', 'o', (v) => { params.push(v); return `$${params.length}`; });
      const oppsRes = await c.query(
        `SELECT o.id, o.title, o.stage_id, o.amount, o.close_date, o.version, o.owner_id,
                co.name AS company_name, u.full_name AS owner_name,
                (SELECT MIN(a.due_at) FROM activities a WHERE a.org_id = o.org_id AND a.opportunity_id = o.id AND a.status = 'open' AND a.archived_at IS NULL) AS next_activity_at
         FROM opportunities o
         JOIN companies co ON co.id = o.company_id AND co.org_id = o.org_id
         LEFT JOIN users u ON u.id = o.owner_id AND u.org_id = o.org_id
         WHERE o.pipeline_id = $1 AND ${vis}
         ORDER BY o.updated_at DESC`,
        params
      );

      const maskedOpps = await applyPolicyToRows(c, user, 'opportunity', oppsRes.rows);
      const byStage = new Map<string, any[]>();
      for (const st of stagesRes.rows) byStage.set(st.id, []);
      for (const opp of maskedOpps) {
        byStage.get(opp.stage_id)?.push(opp);
      }

      const columns = stagesRes.rows.map((st) => {
        const cards = byStage.get(st.id) || [];
        let totalCents = 0n;
        let weightedCents = 0n;
        for (const card of cards) {
          const amt = Number(card.amount);
          if (Number.isFinite(amt)) {
            const cents = BigInt(Math.round(amt * 100));
            totalCents += cents;
            weightedCents += (cents * BigInt(st.probability)) / 100n;
          }
        }
        const fmt = (cents: bigint) => `${(Number(cents) / 100).toFixed(2)}`;
        return {
          ...st,
          count: cards.length,
          totalAmount: fmt(totalCents),
          weightedAmount: fmt(weightedCents),
          cards,
        };
      });

      return { pipelines: allPipes, pipeline, transitions: transitionsRes.rows, columns };
    });

    res.json(data);
  } catch (err) {
    next(err);
  }
});

opportunitiesRouter.get('/export', async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const csv = await withOrgTransaction(user.orgId, async (c) => {
      const params: unknown[] = [];
      const vis = visibleTo(user, 'opportunity', 'o', (v) => { params.push(v); return `$${params.length}`; });
      const r = await c.query(
        `SELECT o.id, o.title, s.name AS stage_name, o.amount, o.close_date, o.created_at
         FROM opportunities o JOIN stages s ON s.id = o.stage_id AND s.org_id = o.org_id
         WHERE ${vis} ORDER BY o.created_at DESC LIMIT 1000`,
        params
      );
      const masked = await applyPolicyToRows(c, user, 'opportunity', r.rows, 'export', req.requestId);
      return toCsv(['id', 'title', 'stage_name', 'amount', 'close_date', 'created_at'], masked);
    });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="opportunities.csv"');
    res.send(csv);
  } catch (err) {
    next(err);
  }
});

opportunitiesRouter.post('/', idempotencyMiddleware(false), async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const body = createOppSchema.parse(req.body);
    const defaultTeamId = user.teamIds[0] || null;

    const created = await withOrgTransaction(user.orgId, async (c) => {
      const cp: unknown[] = [body.companyId];
      const cvis = visibleTo(user, 'company', 'co', (v) => { cp.push(v); return `$${cp.length}`; });
      const compRes = await c.query(`SELECT co.id FROM companies co WHERE co.id = $1 AND ${cvis}`, cp);
      if (compRes.rows.length === 0) throw new AppError(404, 'COMPANY_NOT_FOUND', 'Company not found');

      let pipelineId = body.pipelineId;
      let stageId = body.stageId;
      if (!pipelineId || !stageId) {
        const def = await c.query<{ pipeline_id: string; stage_id: string }>(
          `SELECT p.id AS pipeline_id, s.id AS stage_id
           FROM pipelines p JOIN stages s ON s.pipeline_id = p.id AND s.org_id = p.org_id
           WHERE p.org_id = $1 AND p.archived_at IS NULL
             AND ($2::uuid IS NULL OR p.id = $2)
           ORDER BY p.is_default DESC, s.position ASC LIMIT 1`,
          [user.orgId, pipelineId || null]
        );
        if (def.rows.length === 0) throw new AppError(400, 'NO_PIPELINE', 'No active pipeline');
        pipelineId = pipelineId || def.rows[0].pipeline_id;
        stageId = stageId || def.rows[0].stage_id;
      }

      const customFields = await validateCustomFields(c, user.orgId, 'opportunity', body.customFields);
      const ins = await c.query(
        `INSERT INTO opportunities (org_id, title, pipeline_id, stage_id, company_id, owner_id, team_id, share_scope, amount, close_date, custom_fields)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb) RETURNING *`,
        [user.orgId, body.title, pipelineId, stageId, body.companyId, user.id, defaultTeamId, body.shareScope, body.amount, body.closeDate || null, JSON.stringify(customFields)]
      );
      const row = ins.rows[0];
      await c.query(
        `INSERT INTO stage_history (org_id, opportunity_id, from_stage_id, to_stage_id, changed_by) VALUES ($1,$2,NULL,$3,$4)`,
        [user.orgId, row.id, stageId, user.id]
      );
      await writeAuditLog(c, {
        orgId: user.orgId,
        actorId: user.id,
        entityType: 'opportunity',
        entityId: row.id,
        action: 'create',
        afterData: row,
        requestId: req.requestId,
      });
      await enqueueOutbox(c, {
        orgId: user.orgId,
        eventType: 'record_created',
        aggregateType: 'opportunity',
        aggregateId: row.id,
        payload: { record: row },
      });
      const [masked] = await applyPolicyToRows(c, user, 'opportunity', [row]);
      return masked;
    });

    res.status(201).json({ opportunity: created });
  } catch (err) {
    next(err);
  }
});

opportunitiesRouter.get('/:id', async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const data = await withOrgTransaction(user.orgId, async (c) => {
      const params: unknown[] = [req.params.id];
      const vis = visibleTo(user, 'opportunity', 'o', (v) => { params.push(v); return `$${params.length}`; });
      const r = await c.query(
        `SELECT o.*, s.name AS stage_name, s.probability, s.is_won, s.is_lost,
                co.name AS company_name, u.full_name AS owner_name, org.currency
         FROM opportunities o
         JOIN stages s ON s.id = o.stage_id AND s.org_id = o.org_id
         JOIN companies co ON co.id = o.company_id AND co.org_id = o.org_id
         JOIN organizations org ON org.id = o.org_id
         LEFT JOIN users u ON u.id = o.owner_id AND u.org_id = o.org_id
         WHERE o.id = $1 AND ${vis}`,
        params
      );
      if (r.rows.length === 0) throw new AppError(404, 'NOT_FOUND', 'Opportunity not found');
      const [opportunity] = await applyPolicyToRows(c, user, 'opportunity', r.rows, 'read_sensitive', req.requestId);

      const ctParams: unknown[] = [req.params.id];
      const ctVis = visibleTo(user, 'contact', 'ct', (v) => { ctParams.push(v); return `$${ctParams.length}`; });
      const contacts = await c.query(
        `SELECT ct.id, ct.first_name, ct.last_name, ct.job_title, oc.role
         FROM opportunity_contacts oc
         JOIN contacts ct ON ct.id = oc.contact_id AND ct.org_id = oc.org_id
         WHERE oc.opportunity_id = $1 AND ${ctVis}`,
        ctParams
      );

      const collabs = await c.query(
        `SELECT ot.user_id, ot.role, u.full_name, u.email, u.role AS user_role
         FROM opportunity_team ot JOIN users u ON u.id = ot.user_id AND u.org_id = ot.org_id
         WHERE ot.opportunity_id = $1 AND ot.org_id = $2 ORDER BY ot.created_at ASC`,
        [req.params.id, user.orgId]
      );

      const history = await c.query(
        `SELECT sh.*, sf.name AS from_stage_name, st.name AS to_stage_name, u.full_name AS changed_by_name
         FROM stage_history sh
         LEFT JOIN stages sf ON sf.id = sh.from_stage_id AND sf.org_id = sh.org_id
         JOIN stages st ON st.id = sh.to_stage_id AND st.org_id = sh.org_id
         LEFT JOIN users u ON u.id = sh.changed_by AND u.org_id = sh.org_id
         WHERE sh.opportunity_id = $1 AND sh.org_id = $2 ORDER BY sh.changed_at DESC`,
        [req.params.id, user.orgId]
      );

      const acts = await c.query(
        `SELECT * FROM activities WHERE opportunity_id = $1 AND org_id = $2 AND archived_at IS NULL ORDER BY created_at DESC LIMIT 50`,
        [req.params.id, user.orgId]
      );

      const allowedTransitions = await c.query(
        `SELECT st.to_stage_id, st.requires_manager, s.name AS to_stage_name, s.is_won, s.is_lost
         FROM stage_transitions st JOIN stages s ON s.id = st.to_stage_id AND s.org_id = st.org_id
         WHERE st.org_id = $1 AND st.pipeline_id = $2 AND st.from_stage_id = $3 ORDER BY s.position ASC`,
        [user.orgId, r.rows[0].pipeline_id, r.rows[0].stage_id]
      );

      const audits = await c.query(
        `SELECT a.*, u.full_name AS actor_name FROM audit_log a
         LEFT JOIN users u ON u.id = a.actor_id AND u.org_id = a.org_id
         WHERE a.org_id = $1 AND a.entity_type = 'opportunity' AND a.entity_id = $2 ORDER BY a.created_at DESC LIMIT 30`,
        [user.orgId, req.params.id]
      );

      return {
        opportunity,
        contacts: contacts.rows,
        collaborators: collabs.rows,
        stageHistory: history.rows,
        activities: acts.rows,
        allowedTransitions: allowedTransitions.rows,
        auditLog: audits.rows,
      };
    });

    res.json(data);
  } catch (err) {
    next(err);
  }
});

opportunitiesRouter.patch('/:id', async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const expectedVersion = parseIfMatchRequired(req.header('If-Match'));
    const body = updateOppSchema.parse(req.body);

    const updated = await withOrgTransaction(user.orgId, async (c) => {
      await assertReadOnlyFieldsNotModified(c, user, 'opportunity', Object.keys(req.body || {}));

      const params: unknown[] = [req.params.id];
      const vis = visibleTo(user, 'opportunity', 'o', (v) => { params.push(v); return `$${params.length}`; });
      const existingRes = await c.query(`SELECT o.* FROM opportunities o WHERE o.id = $1 AND ${vis}`, params);
      if (existingRes.rows.length === 0) throw new AppError(404, 'NOT_FOUND', 'Opportunity not found');
      const before = existingRes.rows[0];

      if (body.ownerId && body.ownerId !== before.owner_id) {
        if (user.role !== 'sales_manager' || !before.team_id || !user.managedTeamIds.includes(before.team_id)) {
          throw new AppError(403, 'MANAGER_REQUIRED', 'Only a manager of this team can reassign ownership');
        }
      }

      const customFields = body.customFields !== undefined
        ? await validateCustomFields(c, user.orgId, 'opportunity', body.customFields)
        : before.custom_fields;

      const upd = await c.query(
        `UPDATE opportunities
         SET title = $1, amount = $2, close_date = $3, lost_reason = $4, owner_id = $5, share_scope = $6, custom_fields = $7::jsonb, version = version + 1
         WHERE id = $8 AND org_id = $9 AND version = $10 AND archived_at IS NULL
         RETURNING *`,
        [
          body.title ?? before.title,
          body.amount ?? before.amount,
          body.closeDate !== undefined ? body.closeDate : before.close_date,
          body.lostReason !== undefined ? body.lostReason : before.lost_reason,
          body.ownerId ?? before.owner_id,
          body.shareScope ?? before.share_scope,
          JSON.stringify(customFields),
          req.params.id,
          user.orgId,
          expectedVersion,
        ]
      );
      if (upd.rows.length === 0) {
        await assertOptimisticVersionOrThrow(c, user, 'opportunity', 'opportunities', String(req.params.id));
      }

      const after = upd.rows[0];
      await writeAuditLog(c, {
        orgId: user.orgId,
        actorId: user.id,
        entityType: 'opportunity',
        entityId: after.id,
        action: 'update',
        beforeData: before,
        afterData: after,
        requestId: req.requestId,
      });
      await enqueueOutbox(c, {
        orgId: user.orgId,
        eventType: 'field_changed',
        aggregateType: 'opportunity',
        aggregateId: after.id,
        payload: { before, after },
      });
      const [masked] = await applyPolicyToRows(c, user, 'opportunity', [after]);
      return masked;
    });

    res.json({ opportunity: updated });
  } catch (err) {
    next(err);
  }
});

opportunitiesRouter.delete('/:id', async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    await withOrgTransaction(user.orgId, async (c) => {
      const params: unknown[] = [req.params.id];
      const vis = visibleTo(user, 'opportunity', 'o', (v) => { params.push(v); return `$${params.length}`; });
      const r = await c.query(`SELECT o.* FROM opportunities o WHERE o.id = $1 AND ${vis}`, params);
      if (r.rows.length === 0) throw new AppError(404, 'NOT_FOUND', 'Opportunity not found');
      await c.query(`UPDATE opportunities SET archived_at = now(), version = version + 1 WHERE id = $1 AND org_id = $2`, [req.params.id, user.orgId]);
    });
    res.json({ archived: true });
  } catch (err) {
    next(err);
  }
});

opportunitiesRouter.post('/:id/stage', async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const expectedVersion = parseIfMatchRequired(req.header('If-Match'));
    const body = moveStageSchema.parse(req.body);

    const updated = await withOrgTransaction(user.orgId, async (c) => {
      const params: unknown[] = [req.params.id];
      const vis = visibleTo(user, 'opportunity', 'o', (v) => { params.push(v); return `$${params.length}`; });
      const oppRes = await c.query(`SELECT o.* FROM opportunities o WHERE o.id = $1 AND ${vis} FOR UPDATE`, params);
      if (oppRes.rows.length === 0) throw new AppError(404, 'NOT_FOUND', 'Opportunity not found');
      const before = oppRes.rows[0];

      if (before.stage_id === body.toStageId) {
        throw new AppError(400, 'SAME_STAGE', 'Opportunity is already in that stage');
      }

      const transRes = await c.query<{ requires_manager: boolean; is_won: boolean; is_lost: boolean; stage_name: string }>(
        `SELECT st.requires_manager, s.is_won, s.is_lost, s.name AS stage_name
         FROM stage_transitions st JOIN stages s ON s.id = st.to_stage_id AND s.org_id = st.org_id
         WHERE st.org_id = $1 AND st.pipeline_id = $2 AND st.from_stage_id = $3 AND st.to_stage_id = $4`,
        [user.orgId, before.pipeline_id, before.stage_id, body.toStageId]
      );
      if (transRes.rows.length === 0) {
        throw new AppError(422, 'INVALID_STAGE_TRANSITION', 'Stage transition is not permitted by pipeline rules');
      }
      const trans = transRes.rows[0];

      if (trans.requires_manager && user.role !== 'sales_manager') {
        throw new AppError(403, 'MANAGER_REQUIRED', 'Only a sales_manager can reopen a closed opportunity');
      }

      const nextAmount = body.amount ?? String(before.amount);
      const nextCloseDate = body.closeDate !== undefined ? body.closeDate : before.close_date;
      const nextLostReason = body.lostReason !== undefined ? body.lostReason : before.lost_reason;

      if (trans.is_won && (!(Number(nextAmount) > 0) || !nextCloseDate)) {
        throw new AppError(422, 'CLOSED_WON_REQUIREMENTS', 'Closed-Won requires amount > 0 and a closeDate');
      }
      if (trans.is_lost && (!nextLostReason || !nextLostReason.trim())) {
        throw new AppError(422, 'CLOSED_LOST_REASON_REQUIRED', 'Closed-Lost requires a lostReason');
      }

      const upd = await c.query(
        `UPDATE opportunities
         SET stage_id = $1, amount = $2, close_date = $3, lost_reason = $4, version = version + 1
         WHERE id = $5 AND org_id = $6 AND version = $7 AND archived_at IS NULL
         RETURNING *`,
        [body.toStageId, nextAmount, nextCloseDate, nextLostReason, req.params.id, user.orgId, expectedVersion]
      );
      if (upd.rows.length === 0) {
        await assertOptimisticVersionOrThrow(c, user, 'opportunity', 'opportunities', String(req.params.id));
      }

      const after = upd.rows[0];
      await c.query(
        `INSERT INTO stage_history (org_id, opportunity_id, from_stage_id, to_stage_id, changed_by)
         VALUES ($1, $2, $3, $4, $5)`,
        [user.orgId, after.id, before.stage_id, body.toStageId, user.id]
      );
      await writeAuditLog(c, {
        orgId: user.orgId,
        actorId: user.id,
        entityType: 'opportunity',
        entityId: after.id,
        action: 'stage_change',
        beforeData: { stage_id: before.stage_id },
        afterData: { stage_id: after.stage_id, stage_name: trans.stage_name },
        requestId: req.requestId,
      });
      await enqueueOutbox(c, {
        orgId: user.orgId,
        eventType: 'stage_changed',
        aggregateType: 'opportunity',
        aggregateId: after.id,
        payload: { before, after, toStageName: trans.stage_name },
      });

      const [masked] = await applyPolicyToRows(c, user, 'opportunity', [after]);
      return masked;
    });

    res.json({ opportunity: updated });
  } catch (err) {
    next(err);
  }
});

// Only owner or manager can add/remove collaborators
opportunitiesRouter.post('/:id/collaborators', async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const body = collaboratorSchema.parse(req.body);

    const collabs = await withOrgTransaction(user.orgId, async (c) => {
      const params: unknown[] = [req.params.id];
      const vis = visibleTo(user, 'opportunity', 'o', (v) => { params.push(v); return `$${params.length}`; });
      const opp = await c.query<{ id: string; owner_id: string; team_id: string | null }>(
        `SELECT o.id, o.owner_id, o.team_id FROM opportunities o WHERE o.id = $1 AND ${vis}`,
        params
      );
      if (opp.rows.length === 0) throw new AppError(404, 'NOT_FOUND', 'Opportunity not found');
      const row = opp.rows[0];
      const isMgr = user.role === 'sales_manager' && row.team_id && user.managedTeamIds.includes(row.team_id);
      if (row.owner_id !== user.id && !isMgr) {
        throw new AppError(403, 'OWNER_OR_MANAGER_REQUIRED', 'Only the owner or team manager can manage collaborators');
      }

      const uCheck = await c.query(`SELECT id FROM users WHERE id = $1 AND org_id = $2 AND archived_at IS NULL`, [body.userId, user.orgId]);
      if (uCheck.rows.length === 0) throw new AppError(404, 'USER_NOT_FOUND', 'Collaborator user not found in organization');

      await c.query(
        `INSERT INTO opportunity_team (org_id, opportunity_id, user_id, role)
         VALUES ($1, $2, $3, $4) ON CONFLICT (opportunity_id, user_id) DO NOTHING`,
        [user.orgId, req.params.id, body.userId, body.role]
      );

      await writeAuditLog(c, {
        orgId: user.orgId,
        actorId: user.id,
        entityType: 'opportunity',
        entityId: String(req.params.id),
        action: 'add_collaborator',
        afterData: { userId: body.userId, role: body.role },
        requestId: req.requestId,
      });

      const list = await c.query(
        `SELECT ot.user_id, ot.role, u.full_name, u.email
         FROM opportunity_team ot JOIN users u ON u.id = ot.user_id AND u.org_id = ot.org_id
         WHERE ot.opportunity_id = $1 AND ot.org_id = $2`,
        [req.params.id, user.orgId]
      );
      return list.rows;
    });

    res.status(201).json({ collaborators: collabs });
  } catch (err) {
    next(err);
  }
});

opportunitiesRouter.delete('/:id/collaborators/:userId', async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    await withOrgTransaction(user.orgId, async (c) => {
      const params: unknown[] = [req.params.id];
      const vis = visibleTo(user, 'opportunity', 'o', (v) => { params.push(v); return `$${params.length}`; });
      const opp = await c.query<{ id: string; owner_id: string; team_id: string | null }>(
        `SELECT o.id, o.owner_id, o.team_id FROM opportunities o WHERE o.id = $1 AND ${vis}`,
        params
      );
      if (opp.rows.length === 0) throw new AppError(404, 'NOT_FOUND', 'Opportunity not found');
      const row = opp.rows[0];
      const isMgr = user.role === 'sales_manager' && row.team_id && user.managedTeamIds.includes(row.team_id);
      if (row.owner_id !== user.id && !isMgr) {
        throw new AppError(403, 'OWNER_OR_MANAGER_REQUIRED', 'Only the owner or team manager can manage collaborators');
      }

      await c.query(`DELETE FROM opportunity_team WHERE org_id = $1 AND opportunity_id = $2 AND user_id = $3`, [user.orgId, req.params.id, req.params.userId]);
      await writeAuditLog(c, {
        orgId: user.orgId,
        actorId: user.id,
        entityType: 'opportunity',
        entityId: String(req.params.id),
        action: 'remove_collaborator',
        afterData: { userId: String(req.params.userId) },
        requestId: req.requestId,
      });
    });
    res.json({ removed: true });
  } catch (err) {
    next(err);
  }
});

opportunitiesRouter.post('/:id/contacts', async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const body = z.object({ contactId: z.string().uuid(), role: z.string().default('Stakeholder') }).parse(req.body);

    await withOrgTransaction(user.orgId, async (c) => {
      const params: unknown[] = [req.params.id];
      const vis = visibleTo(user, 'opportunity', 'o', (v) => { params.push(v); return `$${params.length}`; });
      const opp = await c.query(`SELECT o.id FROM opportunities o WHERE o.id = $1 AND ${vis}`, params);
      if (opp.rows.length === 0) throw new AppError(404, 'NOT_FOUND', 'Opportunity not found');

      await c.query(
        `INSERT INTO opportunity_contacts (org_id, opportunity_id, contact_id, role)
         VALUES ($1, $2, $3, $4) ON CONFLICT (opportunity_id, contact_id) DO UPDATE SET role = EXCLUDED.role`,
        [user.orgId, req.params.id, body.contactId, body.role]
      );
    });
    res.status(201).json({ linked: true });
  } catch (err) {
    next(err);
  }
});
