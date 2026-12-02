import { Router } from 'express';
import { z } from 'zod';
import { withOrgTransaction } from '../db/pool.js';
import { AppError } from '../lib/errors.js';
import { visibleTo } from '../lib/visibility.js';
import { normalizeEmail, normalizePhone } from '../lib/normalize.js';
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

export const contactsRouter = Router();

const createContactSchema = z.object({
  firstName: z.string().min(1).max(120),
  lastName: z.string().min(1).max(120),
  email: z.string().trim().email().optional().nullable(),
  phone: z.string().max(40).optional().nullable(),
  jobTitle: z.string().max(160).optional().nullable(),
  companyId: z.string().uuid().optional(),
  roleTitle: z.string().max(120).optional(),
  shareScope: z.enum(['PRIVATE', 'TEAM', 'ORG']).default('TEAM'),
  customFields: z.record(z.unknown()).optional(),
});

const updateContactSchema = createContactSchema.partial().extend({
  ownerId: z.string().uuid().optional(),
});

const linkCompanySchema = z.object({
  companyId: z.string().uuid(),
  roleTitle: z.string().min(1).max(120).default('Member'),
  isPrimary: z.boolean().default(false),
});

const mergeSchema = z.object({
  sourceContactId: z.string().uuid(),
});

contactsRouter.get('/', async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const limit = parseLimit(req.query.limit);
    const cursor = decodeCursor(req.query.cursor);
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';

    const data = await withOrgTransaction(user.orgId, async (c) => {
      const params: unknown[] = [];
      const add = (v: unknown) => {
        params.push(v);
        return `$${params.length}`;
      };
      const conds = [visibleTo(user, 'contact', 'ct', add), 'ct.merged_into_id IS NULL'];
      if (q) {
        const p = add(`%${q}%`);
        conds.push(`(ct.first_name || ' ' || ct.last_name ILIKE ${p} OR COALESCE(ct.job_title,'') ILIKE ${p})`);
      }
      if (cursor) {
        const pTs = add(cursor.createdAt);
        const pId = add(cursor.id);
        conds.push(`(ct.created_at, ct.id) < (${pTs}::timestamptz, ${pId}::uuid)`);
      }

      const limP = add(limit + 1);
      const r = await c.query(
        `SELECT ct.id, ct.first_name, ct.last_name, ct.job_title, ct.owner_id, u.full_name AS owner_name,
                ct.team_id, ct.share_scope, ct.version, ct.created_at, ct.updated_at,
                pc.company_id AS primary_company_id, comp.name AS primary_company_name
         FROM contacts ct
         LEFT JOIN users u ON u.id = ct.owner_id AND u.org_id = ct.org_id
         LEFT JOIN contact_companies pc ON pc.contact_id = ct.id AND pc.org_id = ct.org_id AND pc.is_primary = true
         LEFT JOIN companies comp ON comp.id = pc.company_id AND comp.org_id = ct.org_id
         WHERE ${conds.join(' AND ')}
         ORDER BY ct.created_at DESC, ct.id DESC
         LIMIT ${limP}::int`,
        params
      );

      const hasMore = r.rows.length > limit;
      const slice = hasMore ? r.rows.slice(0, limit) : r.rows;
      return {
        items: toSummaryRows('contact', slice),
        nextCursor: hasMore ? encodeCursor(slice[slice.length - 1]) : null,
      };
    });

    res.json(data);
  } catch (err) {
    next(err);
  }
});

contactsRouter.get('/export', async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const csv = await withOrgTransaction(user.orgId, async (c) => {
      const params: unknown[] = [];
      const vis = visibleTo(user, 'contact', 'ct', (v) => {
        params.push(v);
        return `$${params.length}`;
      });
      const r = await c.query(
        `SELECT ct.id, ct.first_name, ct.last_name, ct.email, ct.phone, ct.job_title, ct.created_at
         FROM contacts ct WHERE ${vis} AND ct.merged_into_id IS NULL ORDER BY ct.created_at DESC LIMIT 1000`,
        params
      );
      const masked = await applyPolicyToRows(c, user, 'contact', r.rows, 'export', req.requestId);
      return toCsv(['id', 'first_name', 'last_name', 'email', 'phone', 'job_title', 'created_at'], masked);
    });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="contacts.csv"');
    res.send(csv);
  } catch (err) {
    next(err);
  }
});

contactsRouter.post('/', idempotencyMiddleware(false), async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const body = createContactSchema.parse(req.body);
    const normEmail = normalizeEmail(body.email);
    const normPhone = normalizePhone(body.phone);
    const defaultTeamId = user.teamIds[0] || null;

    const created = await withOrgTransaction(user.orgId, async (c) => {
      const throwDupIfExists = async (dupId: string) => {
        const vp: unknown[] = [dupId];
        const vis = visibleTo(user, 'contact', 'ct', (v) => {
          vp.push(v);
          return `$${vp.length}`;
        });
        const canSee = await c.query(`SELECT 1 FROM contacts ct WHERE ct.id = $1 AND ${vis}`, vp);
        throw new AppError(
          409,
          'DUPLICATE',
          'A matching contact already exists',
          canSee.rows.length > 0 ? { existingId: dupId } : undefined
        );
      };

      if (normEmail) {
        const dup = await c.query<{ id: string }>(
          `SELECT id FROM contacts WHERE org_id = $1 AND normalized_email = $2 AND archived_at IS NULL AND merged_into_id IS NULL`,
          [user.orgId, normEmail]
        );
        if (dup.rows.length > 0) await throwDupIfExists(dup.rows[0].id);
      }
      if (normPhone) {
        const dup = await c.query<{ id: string }>(
          `SELECT id FROM contacts WHERE org_id = $1 AND normalized_phone = $2 AND archived_at IS NULL AND merged_into_id IS NULL`,
          [user.orgId, normPhone]
        );
        if (dup.rows.length > 0) await throwDupIfExists(dup.rows[0].id);
      }

      const customFields = await validateCustomFields(c, user.orgId, 'contact', body.customFields);

      let row: any;
      try {
        const ins = await c.query(
          `INSERT INTO contacts (org_id, first_name, last_name, email, normalized_email, phone, normalized_phone, job_title, owner_id, team_id, share_scope, custom_fields)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb)
           RETURNING *`,
          [
            user.orgId, body.firstName, body.lastName, body.email || null, normEmail,
            body.phone || null, normPhone, body.jobTitle || null, user.id, defaultTeamId,
            body.shareScope, JSON.stringify(customFields),
          ]
        );
        row = ins.rows[0];
      } catch (err: any) {
        if (err?.code === '23505') {
          const existing = await c.query<{ id: string }>(
            `SELECT id FROM contacts WHERE org_id = $1 AND (normalized_email = $2 OR normalized_phone = $3) AND archived_at IS NULL AND merged_into_id IS NULL LIMIT 1`,
            [user.orgId, normEmail, normPhone]
          );
          if (existing.rows[0]?.id) {
            await throwDupIfExists(existing.rows[0].id);
          }
          throw new AppError(409, 'DUPLICATE', 'A matching contact already exists');
        }
        throw err;
      }

      if (body.companyId) {
        await c.query(
          `INSERT INTO contact_companies (org_id, contact_id, company_id, role_title, is_primary)
           VALUES ($1, $2, $3, $4, true)`,
          [user.orgId, row.id, body.companyId, body.roleTitle || body.jobTitle || 'Member']
        );
      }

      await writeAuditLog(c, {
        orgId: user.orgId,
        actorId: user.id,
        entityType: 'contact',
        entityId: row.id,
        action: 'create',
        afterData: row,
        requestId: req.requestId,
      });
      await enqueueOutbox(c, {
        orgId: user.orgId,
        eventType: 'record_created',
        aggregateType: 'contact',
        aggregateId: row.id,
        payload: { record: row },
      });
      const [masked] = await applyPolicyToRows(c, user, 'contact', [row]);
      return masked;
    });

    res.status(201).json({ contact: created });
  } catch (err) {
    next(err);
  }
});

contactsRouter.get('/:id', async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const data = await withOrgTransaction(user.orgId, async (c) => {
      const params: unknown[] = [req.params.id];
      const vis = visibleTo(user, 'contact', 'ct', (v) => {
        params.push(v);
        return `$${params.length}`;
      });
      const r = await c.query(
        `SELECT ct.*, u.full_name AS owner_name FROM contacts ct
         LEFT JOIN users u ON u.id = ct.owner_id AND u.org_id = ct.org_id
         WHERE ct.id = $1 AND ${vis}`,
        params
      );
      if (r.rows.length === 0) throw new AppError(404, 'NOT_FOUND', 'Contact not found');
      const [contact] = await applyPolicyToRows(c, user, 'contact', r.rows, 'read_sensitive', req.requestId);

      // Relationship views list ONLY visible records (no hidden counts!)
      const compParams: unknown[] = [req.params.id];
      const compVis = visibleTo(user, 'company', 'co', (v) => {
        compParams.push(v);
        return `$${compParams.length}`;
      });
      const comps = await c.query(
        `SELECT cc.company_id, cc.role_title, cc.is_primary, co.name, co.domain, co.industry
         FROM contact_companies cc
         JOIN companies co ON co.id = cc.company_id AND co.org_id = cc.org_id
         WHERE cc.contact_id = $1 AND ${compVis}
         ORDER BY cc.is_primary DESC, co.name ASC`,
        compParams
      );

      const oppParams: unknown[] = [req.params.id];
      const oppVis = visibleTo(user, 'opportunity', 'o', (v) => {
        oppParams.push(v);
        return `$${oppParams.length}`;
      });
      const opps = await c.query(
        `SELECT o.id, o.title, o.close_date, s.name AS stage_name, oc.role
         FROM opportunity_contacts oc
         JOIN opportunities o ON o.id = oc.opportunity_id AND o.org_id = oc.org_id
         JOIN stages s ON s.id = o.stage_id AND s.org_id = o.org_id
         WHERE oc.contact_id = $1 AND ${oppVis}
         ORDER BY o.created_at DESC`,
        oppParams
      );

      const actParams: unknown[] = [req.params.id];
      const actVis = visibleTo(user, 'activity', 'a', (v) => {
        actParams.push(v);
        return `$${actParams.length}`;
      });
      const acts = await c.query(
        `SELECT a.* FROM activities a WHERE a.contact_id = $1 AND ${actVis} ORDER BY a.created_at DESC LIMIT 50`,
        actParams
      );

      const audits = await c.query(
        `SELECT a.*, u.full_name AS actor_name FROM audit_log a
         LEFT JOIN users u ON u.id = a.actor_id AND u.org_id = a.org_id
         WHERE a.org_id = $1 AND a.entity_type = 'contact' AND a.entity_id = $2
         ORDER BY a.created_at DESC LIMIT 30`,
        [user.orgId, req.params.id]
      );

      return {
        contact,
        companies: comps.rows,
        opportunities: opps.rows,
        activities: acts.rows,
        auditLog: audits.rows,
      };
    });

    res.json(data);
  } catch (err) {
    next(err);
  }
});

contactsRouter.patch('/:id', async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const expectedVersion = parseIfMatchRequired(req.header('If-Match'));
    const body = updateContactSchema.parse(req.body);

    const updated = await withOrgTransaction(user.orgId, async (c) => {
      await assertReadOnlyFieldsNotModified(c, user, 'contact', Object.keys(req.body || {}));

      const params: unknown[] = [req.params.id];
      const vis = visibleTo(user, 'contact', 'ct', (v) => {
        params.push(v);
        return `$${params.length}`;
      });
      const existingRes = await c.query(`SELECT ct.* FROM contacts ct WHERE ct.id = $1 AND ${vis}`, params);
      if (existingRes.rows.length === 0) throw new AppError(404, 'NOT_FOUND', 'Contact not found');
      const before = existingRes.rows[0];

      if (body.ownerId && body.ownerId !== before.owner_id) {
        if (user.role !== 'sales_manager' || !before.team_id || !user.managedTeamIds.includes(before.team_id)) {
          throw new AppError(403, 'MANAGER_REQUIRED', 'Only a manager of this team can reassign ownership');
        }
      }

      const nextEmail = body.email !== undefined ? body.email : before.email;
      const nextPhone = body.phone !== undefined ? body.phone : before.phone;
      const customFields = body.customFields !== undefined
        ? await validateCustomFields(c, user.orgId, 'contact', body.customFields)
        : before.custom_fields;

      const upd = await c.query(
        `UPDATE contacts
         SET first_name = $1, last_name = $2, email = $3, normalized_email = $4,
             phone = $5, normalized_phone = $6, job_title = $7, owner_id = $8, share_scope = $9, custom_fields = $10::jsonb, version = version + 1
         WHERE id = $11 AND org_id = $12 AND version = $13 AND archived_at IS NULL
         RETURNING *`,
        [
          body.firstName ?? before.first_name,
          body.lastName ?? before.last_name,
          nextEmail,
          normalizeEmail(nextEmail),
          nextPhone,
          normalizePhone(nextPhone),
          body.jobTitle !== undefined ? body.jobTitle : before.job_title,
          body.ownerId ?? before.owner_id,
          body.shareScope ?? before.share_scope,
          JSON.stringify(customFields),
          req.params.id,
          user.orgId,
          expectedVersion,
        ]
      );
      if (upd.rows.length === 0) {
        await assertOptimisticVersionOrThrow(c, user, 'contact', 'contacts', String(req.params.id));
      }

      const after = upd.rows[0];
      await writeAuditLog(c, {
        orgId: user.orgId,
        actorId: user.id,
        entityType: 'contact',
        entityId: after.id,
        action: 'update',
        beforeData: before,
        afterData: after,
        requestId: req.requestId,
      });
      const [masked] = await applyPolicyToRows(c, user, 'contact', [after]);
      return masked;
    });

    res.json({ contact: updated });
  } catch (err) {
    next(err);
  }
});

contactsRouter.delete('/:id', async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    await withOrgTransaction(user.orgId, async (c) => {
      const params: unknown[] = [req.params.id];
      const vis = visibleTo(user, 'contact', 'ct', (v) => {
        params.push(v);
        return `$${params.length}`;
      });
      const r = await c.query(`SELECT ct.* FROM contacts ct WHERE ct.id = $1 AND ${vis}`, params);
      if (r.rows.length === 0) throw new AppError(404, 'NOT_FOUND', 'Contact not found');
      await c.query(`UPDATE contacts SET archived_at = now(), version = version + 1 WHERE id = $1 AND org_id = $2`, [req.params.id, user.orgId]);
      await writeAuditLog(c, {
        orgId: user.orgId,
        actorId: user.id,
        entityType: 'contact',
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

contactsRouter.post('/:id/unarchive', async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const contact = await withOrgTransaction(user.orgId, async (c) => {
      const r = await c.query(
        `UPDATE contacts SET archived_at = NULL, version = version + 1
         WHERE id = $1 AND org_id = $2 AND archived_at IS NOT NULL AND merged_into_id IS NULL RETURNING *`,
        [req.params.id, user.orgId]
      );
      if (r.rows.length === 0) throw new AppError(404, 'NOT_FOUND', 'Archived contact not found');
      return r.rows[0];
    });
    res.json({ contact });
  } catch (err) {
    next(err);
  }
});

contactsRouter.get('/:id/duplicates', async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const payload = await withOrgTransaction(user.orgId, async (c) => {
      const p1: unknown[] = [req.params.id];
      const vis1 = visibleTo(user, 'contact', 'ct', (v) => { p1.push(v); return `$${p1.length}`; });
      const target = await c.query(`SELECT id, first_name, last_name, email, phone FROM contacts ct WHERE ct.id = $1 AND ${vis1}`, p1);
      if (target.rows.length === 0) throw new AppError(404, 'NOT_FOUND', 'Contact not found');
      const p2: unknown[] = [req.params.id];
      const vis2 = visibleTo(user, 'contact', 'ct', (v) => { p2.push(v); return `$${p2.length}`; });
      const others = await c.query(`SELECT id, first_name, last_name, email, phone FROM contacts ct WHERE ct.id <> $1 AND ct.merged_into_id IS NULL AND ${vis2} LIMIT 500`, p2);
      return { target: target.rows[0], others: others.rows };
    });
    const pyRes = await fetch(`${config.pyServiceUrl}/v1/leads/duplicates`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Service-Token': config.serviceToken },
      body: JSON.stringify({ candidates: [payload.target], existing: payload.others, threshold: 75 }),
    });
    if (!pyRes.ok) throw new AppError(502, 'PY_UNAVAILABLE', 'Duplicate service unavailable');
    res.json(await pyRes.json());
  } catch (err) {
    next(err);
  }
});

contactsRouter.post('/:id/companies', async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const body = linkCompanySchema.parse(req.body);

    const links = await withOrgTransaction(user.orgId, async (c) => {
      const params: unknown[] = [req.params.id];
      const vis = visibleTo(user, 'contact', 'ct', (v) => { params.push(v); return `$${params.length}`; });
      const ct = await c.query(`SELECT ct.id FROM contacts ct WHERE ct.id = $1 AND ${vis}`, params);
      if (ct.rows.length === 0) throw new AppError(404, 'NOT_FOUND', 'Contact not found');

      const cp: unknown[] = [body.companyId];
      const cvis = visibleTo(user, 'company', 'co', (v) => { cp.push(v); return `$${cp.length}`; });
      const comp = await c.query(`SELECT co.id FROM companies co WHERE co.id = $1 AND ${cvis}`, cp);
      if (comp.rows.length === 0) throw new AppError(404, 'NOT_FOUND', 'Company not found');

      await c.query(`SELECT id FROM contacts WHERE id = $1 AND org_id = $2 FOR UPDATE`, [req.params.id, user.orgId]);
      const existingLinks = await c.query(
        `SELECT id, is_primary FROM contact_companies WHERE contact_id = $1 AND org_id = $2 FOR UPDATE`,
        [req.params.id, user.orgId]
      );
      const shouldBePrimary = body.isPrimary || existingLinks.rows.length === 0;
      if (shouldBePrimary) {
        await c.query(
          `UPDATE contact_companies SET is_primary = false WHERE contact_id = $1 AND org_id = $2 AND is_primary = true`,
          [req.params.id, user.orgId]
        );
      }

      await c.query(
        `INSERT INTO contact_companies (org_id, contact_id, company_id, role_title, is_primary)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (contact_id, company_id) DO NOTHING`,
        [user.orgId, req.params.id, body.companyId, body.roleTitle, shouldBePrimary]
      );

      const all = await c.query(
        `SELECT cc.company_id, cc.role_title, cc.is_primary, co.name
         FROM contact_companies cc JOIN companies co ON co.id = cc.company_id AND co.org_id = cc.org_id
         WHERE cc.contact_id = $1 AND cc.org_id = $2 ORDER BY cc.is_primary DESC, co.name ASC`,
        [req.params.id, user.orgId]
      );
      return all.rows;
    });

    res.status(201).json({ companies: links });
  } catch (err) {
    next(err);
  }
});

contactsRouter.patch('/:id/companies/:companyId/primary', async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const links = await withOrgTransaction(user.orgId, async (c) => {
      const params: unknown[] = [req.params.id];
      const vis = visibleTo(user, 'contact', 'ct', (v) => { params.push(v); return `$${params.length}`; });
      const ct = await c.query(`SELECT ct.id FROM contacts ct WHERE ct.id = $1 AND ${vis} FOR UPDATE`, params);
      if (ct.rows.length === 0) throw new AppError(404, 'NOT_FOUND', 'Contact not found');

      const locked = await c.query<{ company_id: string }>(
        `SELECT company_id FROM contact_companies WHERE contact_id = $1 AND org_id = $2 FOR UPDATE`,
        [req.params.id, user.orgId]
      );
      if (!locked.rows.some((r) => r.company_id === req.params.companyId)) {
        throw new AppError(404, 'NOT_FOUND', 'Company link not found on contact');
      }

      await c.query(`UPDATE contact_companies SET is_primary = false WHERE contact_id = $1 AND org_id = $2 AND is_primary = true`, [req.params.id, user.orgId]);
      await c.query(`UPDATE contact_companies SET is_primary = true WHERE contact_id = $1 AND org_id = $2 AND company_id = $3`, [req.params.id, user.orgId, req.params.companyId]);

      await writeAuditLog(c, {
        orgId: user.orgId,
        actorId: user.id,
        entityType: 'contact',
        entityId: String(req.params.id),
        action: 'switch_primary_company',
        afterData: { primaryCompanyId: String(req.params.companyId) },
        requestId: req.requestId,
      });

      const all = await c.query(
        `SELECT cc.company_id, cc.role_title, cc.is_primary, co.name
         FROM contact_companies cc JOIN companies co ON co.id = cc.company_id AND co.org_id = cc.org_id
         WHERE cc.contact_id = $1 AND cc.org_id = $2 ORDER BY cc.is_primary DESC, co.name ASC`,
        [req.params.id, user.orgId]
      );
      return all.rows;
    });

    res.json({ companies: links });
  } catch (err) {
    next(err);
  }
});

contactsRouter.delete('/:id/companies/:companyId', async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    await withOrgTransaction(user.orgId, async (c) => {
      const params: unknown[] = [req.params.id];
      const vis = visibleTo(user, 'contact', 'ct', (v) => { params.push(v); return `$${params.length}`; });
      const ct = await c.query(`SELECT ct.id FROM contacts ct WHERE ct.id = $1 AND ${vis}`, params);
      if (ct.rows.length === 0) throw new AppError(404, 'NOT_FOUND', 'Contact not found');
      await c.query(`DELETE FROM contact_companies WHERE org_id = $1 AND contact_id = $2 AND company_id = $3`, [user.orgId, req.params.id, req.params.companyId]);
    });
    res.json({ removed: true });
  } catch (err) {
    next(err);
  }
});

contactsRouter.post('/:id/merge', idempotencyMiddleware(true), async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const body = mergeSchema.parse(req.body);
    if (body.sourceContactId === req.params.id) {
      throw new AppError(400, 'INVALID_MERGE', 'Cannot merge a contact into itself');
    }

    const merged = await withOrgTransaction(user.orgId, async (c) => {
      const pTarget: unknown[] = [req.params.id];
      const visTarget = visibleTo(user, 'contact', 'ct', (v) => { pTarget.push(v); return `$${pTarget.length}`; });
      const targetRes = await c.query(`SELECT ct.* FROM contacts ct WHERE ct.id = $1 AND ${visTarget} FOR UPDATE`, pTarget);
      if (targetRes.rows.length === 0) throw new AppError(404, 'NOT_FOUND', 'Target contact not found');

      const pSrc: unknown[] = [body.sourceContactId];
      const visSrc = visibleTo(user, 'contact', 'ct', (v) => { pSrc.push(v); return `$${pSrc.length}`; });
      const srcRes = await c.query(`SELECT ct.* FROM contacts ct WHERE ct.id = $1 AND ${visSrc} FOR UPDATE`, pSrc);
      if (srcRes.rows.length === 0) throw new AppError(404, 'NOT_FOUND', 'Source contact not found');

      const target = targetRes.rows[0];
      const source = srcRes.rows[0];

      const targetHasPrimary = (await c.query(`SELECT 1 FROM contact_companies WHERE contact_id = $1 AND is_primary = true`, [target.id])).rows.length > 0;
      const srcCompanies = await c.query<{ company_id: string; role_title: string; is_primary: boolean }>(
        `SELECT company_id, role_title, is_primary FROM contact_companies WHERE contact_id = $1 AND org_id = $2`,
        [source.id, user.orgId]
      );
      let usedPrimary = targetHasPrimary;
      for (const link of srcCompanies.rows) {
        const makePrimary = !usedPrimary && link.is_primary;
        if (makePrimary) usedPrimary = true;
        await c.query(
          `INSERT INTO contact_companies (org_id, contact_id, company_id, role_title, is_primary)
           VALUES ($1, $2, $3, $4, $5) ON CONFLICT (contact_id, company_id) DO NOTHING`,
          [user.orgId, target.id, link.company_id, link.role_title, makePrimary]
        );
      }
      await c.query(`DELETE FROM contact_companies WHERE contact_id = $1 AND org_id = $2`, [source.id, user.orgId]);

      await c.query(
        `INSERT INTO opportunity_contacts (org_id, opportunity_id, contact_id, role)
         SELECT org_id, opportunity_id, $1, role FROM opportunity_contacts
         WHERE contact_id = $2 AND org_id = $3 ON CONFLICT (opportunity_id, contact_id) DO NOTHING`,
        [target.id, source.id, user.orgId]
      );
      await c.query(`DELETE FROM opportunity_contacts WHERE contact_id = $1 AND org_id = $2`, [source.id, user.orgId]);

      await c.query(`UPDATE activities SET contact_id = $1 WHERE contact_id = $2 AND org_id = $3`, [target.id, source.id, user.orgId]);
      await c.query(`UPDATE leads SET converted_contact_id = $1 WHERE converted_contact_id = $2 AND org_id = $3`, [target.id, source.id, user.orgId]);

      const updTarget = await c.query(
        `UPDATE contacts
         SET email = COALESCE(email, $1), normalized_email = COALESCE(normalized_email, $2),
             phone = COALESCE(phone, $3), normalized_phone = COALESCE(normalized_phone, $4),
             job_title = COALESCE(job_title, $5), version = version + 1
         WHERE id = $6 AND org_id = $7 RETURNING *`,
        [
          target.email ? null : source.email,
          target.normalized_email ? null : source.normalized_email,
          target.phone ? null : source.phone,
          target.normalized_phone ? null : source.normalized_phone,
          source.job_title, target.id, user.orgId,
        ]
      );

      await c.query(
        `UPDATE contacts SET merged_into_id = $1, archived_at = now(), version = version + 1 WHERE id = $2 AND org_id = $3`,
        [target.id, source.id, user.orgId]
      );

      await writeAuditLog(c, {
        orgId: user.orgId,
        actorId: user.id,
        entityType: 'contact',
        entityId: target.id,
        action: 'merge',
        beforeData: { sourceId: source.id, source },
        afterData: updTarget.rows[0],
        requestId: req.requestId,
      });

      const [masked] = await applyPolicyToRows(c, user, 'contact', [updTarget.rows[0]]);
      return { contact: masked, mergedFromId: source.id };
    });

    res.json(merged);
  } catch (err) {
    next(err);
  }
});
