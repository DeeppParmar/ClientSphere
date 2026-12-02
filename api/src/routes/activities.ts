import { Router } from 'express';
import { z } from 'zod';
import { withOrgTransaction } from '../db/pool.js';
import { AppError } from '../lib/errors.js';
import { visibleTo } from '../lib/visibility.js';
import { enqueueOutbox, parseIfMatchRequired, writeAuditLog } from '../lib/audit.js';
import { assertOptimisticVersionOrThrow, decodeCursor, encodeCursor, parseLimit } from '../lib/crmHelpers.js';
import { checkConsent, buildIcsInvite, sendSandboxEmailWithIcs } from '../services/integrations.js';
import { idempotencyMiddleware } from '../middleware/idempotency.js';
import { type AuthedRequest } from '../middleware/auth.js';

export const activitiesRouter = Router();

const createActivitySchema = z.object({
  type: z.enum(['task', 'call', 'email', 'meeting', 'note']),
  subject: z.string().min(1).max(200),
  body: z.string().max(4000).default(''),
  status: z.enum(['open', 'completed', 'cancelled']).default('open'),
  dueAt: z.string().optional().nullable(),
  startAt: z.string().optional().nullable(),
  endAt: z.string().optional().nullable(),
  attendees: z.array(z.string()).default([]),
  callDirection: z.enum(['inbound', 'outbound']).optional(),
  durationSeconds: z.number().int().nonnegative().optional(),
  callOutcome: z.string().max(80).optional(),
  leadId: z.string().uuid().optional().nullable(),
  contactId: z.string().uuid().optional().nullable(),
  companyId: z.string().uuid().optional().nullable(),
  opportunityId: z.string().uuid().optional().nullable(),
  shareScope: z.enum(['PRIVATE', 'TEAM', 'ORG']).default('TEAM'),
  sendInvite: z.boolean().default(false),
});

const updateActivitySchema = z.object({
  subject: z.string().min(1).max(200).optional(),
  body: z.string().max(4000).optional(),
  status: z.enum(['open', 'completed', 'cancelled']).optional(),
  dueAt: z.string().optional().nullable(),
  startAt: z.string().optional().nullable(),
  endAt: z.string().optional().nullable(),
});

activitiesRouter.get('/', async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const limit = parseLimit(req.query.limit);
    const cursor = decodeCursor(req.query.cursor);
    const type = typeof req.query.type === 'string' ? req.query.type : null;
    const status = typeof req.query.status === 'string' ? req.query.status : null;
    const followUpsOnly = req.query.followUps === 'true';

    const data = await withOrgTransaction(user.orgId, async (c) => {
      const params: unknown[] = [];
      const add = (v: unknown) => { params.push(v); return `$${params.length}`; };
      const conds = [visibleTo(user, 'activity', 'a', add)];
      if (type) conds.push(`a.type = ${add(type)}`);
      if (status) conds.push(`a.status = ${add(status)}`);
      if (followUpsOnly) {
        conds.push(`a.status = 'open' AND a.due_at IS NOT NULL AND a.due_at <= (date_trunc('day', now()) + interval '1 day')`);
      }
      if (cursor) {
        const pTs = add(cursor.createdAt);
        const pId = add(cursor.id);
        conds.push(`(a.created_at, a.id) < (${pTs}::timestamptz, ${pId}::uuid)`);
      }

      const limP = add(limit + 1);
      const r = await c.query(
        `SELECT a.*, u.full_name AS owner_name
         FROM activities a
         LEFT JOIN users u ON u.id = a.owner_id AND u.org_id = a.org_id
         WHERE ${conds.join(' AND ')}
         ORDER BY a.created_at DESC, a.id DESC
         LIMIT ${limP}::int`,
        params
      );
      const hasMore = r.rows.length > limit;
      const slice = hasMore ? r.rows.slice(0, limit) : r.rows;
      return {
        items: slice,
        nextCursor: hasMore ? encodeCursor(slice[slice.length - 1]) : null,
      };
    });

    res.json(data);
  } catch (err) {
    next(err);
  }
});

activitiesRouter.post('/', idempotencyMiddleware(false), async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const body = createActivitySchema.parse(req.body);
    if (!body.leadId && !body.contactId && !body.companyId && !body.opportunityId) {
      throw new AppError(400, 'MISSING_ENTITY_LINK', 'Activity must link to at least one lead, contact, company, or opportunity');
    }
    if (user.role === 'support_user' && !['note', 'call', 'task'].includes(body.type)) {
      throw new AppError(403, 'FORBIDDEN', 'Support users can only log notes, calls, or tasks');
    }
    const defaultTeamId = user.teamIds[0] || null;

    const result = await withOrgTransaction(user.orgId, async (c) => {
      if (body.opportunityId) {
        const p: unknown[] = [body.opportunityId];
        const v = visibleTo(user, 'opportunity', 'o', (val) => { p.push(val); return `$${p.length}`; });
        const r = await c.query(`SELECT id FROM opportunities o WHERE o.id = $1 AND ${v}`, p);
        if (r.rows.length === 0) throw new AppError(404, 'NOT_FOUND', 'Opportunity not found');
      }

      // Emails strictly require effective consent -> otherwise 422 NO_CONSENT
      if (body.type === 'email') {
        const subjType = body.contactId ? 'contact' : body.leadId ? 'lead' : null;
        const subjId = body.contactId || body.leadId;
        if (!subjType || !subjId) {
          throw new AppError(422, 'NO_CONSENT', 'Email activity requires a consented lead or contact');
        }
        const ok = await checkConsent(c, user.orgId, subjType, subjId, 'email');
        if (!ok) {
          throw new AppError(422, 'NO_CONSENT', 'Subject has not granted active email consent');
        }
      }

      const startAt = body.startAt || body.dueAt || null;
      const endAt = body.endAt || (startAt && body.type === 'meeting' ? new Date(new Date(startAt).getTime() + 1800000).toISOString() : null);

      const ins = await c.query(
        `INSERT INTO activities (org_id, type, subject, body, status, due_at, completed_at, assignee_id, owner_id, team_id, share_scope,
                                 lead_id, contact_id, company_id, opportunity_id, call_direction, duration_seconds, call_outcome,
                                 start_at, end_at, attendees, ics_sequence)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20::jsonb,$21) RETURNING *`,
        [
          user.orgId, body.type, body.subject, body.body, body.status,
          body.dueAt || null, body.status === 'completed' ? new Date().toISOString() : null,
          user.id, defaultTeamId, body.shareScope,
          body.leadId || null, body.contactId || null, body.companyId || null, body.opportunityId || null,
          body.callDirection || (body.type === 'call' ? 'outbound' : null),
          body.durationSeconds ?? null,
          body.callOutcome || (body.type === 'call' ? 'initiated' : null),
          startAt, endAt, JSON.stringify(body.attendees), body.type === 'meeting' ? 1 : 0,
        ]
      );
      const row = ins.rows[0];

      let icsContent: string | undefined;
      if (body.type === 'meeting' && (body.sendInvite || body.attendees.length > 0)) {
        icsContent = buildIcsInvite({
          uid: row.id,
          sequence: 1,
          method: 'REQUEST',
          summary: row.subject,
          description: row.body || row.subject,
          startIso: startAt || new Date().toISOString(),
          endIso: endAt || undefined,
          organizerEmail: user.email,
          attendeeEmail: body.attendees[0] || user.email,
        });
      }

      if (body.type === 'email' && (body.contactId || body.leadId)) {
        const subjType = body.contactId ? 'contact' : 'lead';
        const subjId = (body.contactId || body.leadId)!;
        const rec = await c.query<{ email: string | null }>(
          `SELECT email FROM ${subjType === 'contact' ? 'contacts' : 'leads'} WHERE id = $1 AND org_id = $2`,
          [subjId, user.orgId]
        );
        if (rec.rows[0]?.email) {
          await enqueueOutbox(c, {
            orgId: user.orgId,
            eventType: 'send_email',
            aggregateType: 'activity',
            aggregateId: row.id,
            payload: { to: rec.rows[0].email, subject: row.subject, text: row.body || row.subject },
          });
        }
      } else if (icsContent && body.attendees[0]) {
        await sendSandboxEmailWithIcs(c, user.orgId, {
          to: body.attendees[0],
          subject: row.subject,
          text: row.body || row.subject,
          icsContent,
        });
      }

      await writeAuditLog(c, {
        orgId: user.orgId,
        actorId: user.id,
        entityType: 'activity',
        entityId: row.id,
        action: 'create',
        afterData: row,
        requestId: req.requestId,
      });
      await enqueueOutbox(c, {
        orgId: user.orgId,
        eventType: 'record_created',
        aggregateType: 'activity',
        aggregateId: row.id,
        payload: { record: row },
      });
      return { activity: row, ...(icsContent ? { ics: icsContent } : {}) };
    });

    res.status(201).json(result);
  } catch (err) {
    next(err);
  }
});

activitiesRouter.patch('/:id', async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const expectedVersion = parseIfMatchRequired(req.header('If-Match'));
    const body = updateActivitySchema.parse(req.body);

    const updated = await withOrgTransaction(user.orgId, async (c) => {
      const params: unknown[] = [req.params.id];
      const vis = visibleTo(user, 'activity', 'a', (v) => { params.push(v); return `$${params.length}`; });
      const existing = await c.query(`SELECT a.* FROM activities a WHERE a.id = $1 AND ${vis}`, params);
      if (existing.rows.length === 0) throw new AppError(404, 'NOT_FOUND', 'Activity not found');
      const before = existing.rows[0];
      const nextStatus = body.status ?? before.status;
      const bumpSeq = before.type === 'meeting' ? 1 : 0;

      const upd = await c.query(
        `UPDATE activities
         SET subject = $1, body = $2, status = $3, due_at = $4, start_at = $5, end_at = $6,
             completed_at = CASE WHEN $3 = 'completed' AND completed_at IS NULL THEN now() ELSE completed_at END,
             ics_sequence = ics_sequence + $7,
             version = version + 1
         WHERE id = $8 AND org_id = $9 AND version = $10 AND archived_at IS NULL
         RETURNING *`,
        [
          body.subject ?? before.subject,
          body.body ?? before.body,
          nextStatus,
          body.dueAt !== undefined ? body.dueAt : before.due_at,
          body.startAt !== undefined ? body.startAt : before.start_at,
          body.endAt !== undefined ? body.endAt : before.end_at,
          bumpSeq,
          req.params.id,
          user.orgId,
          expectedVersion,
        ]
      );
      if (upd.rows.length === 0) {
        await assertOptimisticVersionOrThrow(c, user, 'activity', 'activities', String(req.params.id));
      }
      await writeAuditLog(c, {
        orgId: user.orgId,
        actorId: user.id,
        entityType: 'activity',
        entityId: String(req.params.id),
        action: 'update',
        beforeData: before,
        afterData: upd.rows[0],
        requestId: req.requestId,
      });
      return upd.rows[0];
    });

    res.json({ activity: updated });
  } catch (err) {
    next(err);
  }
});

activitiesRouter.post('/:id/cancel', async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const expectedVersion = parseIfMatchRequired(req.header('If-Match'));
    const out = await withOrgTransaction(user.orgId, async (c) => {
      const params: unknown[] = [req.params.id];
      const vis = visibleTo(user, 'activity', 'a', (v) => { params.push(v); return `$${params.length}`; });
      const existing = await c.query(`SELECT a.* FROM activities a WHERE a.id = $1 AND ${vis}`, params);
      if (existing.rows.length === 0) throw new AppError(404, 'NOT_FOUND', 'Activity not found');
      const upd = await c.query(
        `UPDATE activities SET status = 'cancelled', ics_sequence = ics_sequence + 1, version = version + 1
         WHERE id = $1 AND org_id = $2 AND version = $3 RETURNING *`,
        [req.params.id, user.orgId, expectedVersion]
      );
      if (upd.rows.length === 0) {
        await assertOptimisticVersionOrThrow(c, user, 'activity', 'activities', String(req.params.id));
      }
      const row = upd.rows[0];
      const ics = row.type === 'meeting'
        ? buildIcsInvite({
            uid: row.id,
            sequence: row.ics_sequence,
            method: 'CANCEL',
            summary: row.subject,
            description: 'Cancelled',
            startIso: row.start_at || new Date().toISOString(),
            organizerEmail: user.email,
            attendeeEmail: (row.attendees?.[0]) || user.email,
          })
        : undefined;
      return { activity: row, ...(ics ? { ics } : {}) };
    });
    res.json(out);
  } catch (err) {
    next(err);
  }
});
