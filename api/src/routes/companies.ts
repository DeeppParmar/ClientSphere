import { Router } from 'express';
import { z } from 'zod';
import { withOrgTransaction } from '../db/pool.js';
import { AppError } from '../lib/errors.js';
import { visibleTo } from '../lib/visibility.js';
import { normalizeDomain } from '../lib/normalize.js';
import { parseIfMatchRequired, validateCustomFields, writeAuditLog } from '../lib/audit.js';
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

export const companiesRouter = Router();

const createCompanySchema = z.object({
  name: z.string().min(1).max(200),
  domain: z.string().max(200).optional().nullable(),
  industry: z.string().max(120).optional().nullable(),
  employeeCount: z.number().int().nonnegative().optional().nullable(),
  annualRevenue: z.string().regex(/^\d+(\.\d{1,2})?$/).optional().nullable(),
  shareScope: z.enum(['PRIVATE', 'TEAM', 'ORG']).default('TEAM'),
  customFields: z.record(z.unknown()).optional(),
});

const updateCompanySchema = createCompanySchema.partial().extend({
  ownerId: z.string().uuid().optional(),
});

companiesRouter.get('/', async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const limit = parseLimit(req.query.limit);
    const cursor = decodeCursor(req.query.cursor);
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';

    const data = await withOrgTransaction(user.orgId, async (c) => {
      const params: unknown[] = [];
      const add = (v: unknown) => { params.push(v); return `$${params.length}`; };
      const conds = [visibleTo(user, 'company', 'co', add)];
      if (q) {
        const p = add(`%${q}%`);
        conds.push(`(co.name ILIKE ${p} OR COALESCE(co.domain,'') ILIKE ${p} OR COALESCE(co.industry,'') ILIKE ${p})`);
      }
      if (cursor) {
        const pTs = add(cursor.createdAt);
        const pId = add(cursor.id);
        conds.push(`(co.created_at, co.id) < (${pTs}::timestamptz, ${pId}::uuid)`);
      }
      const limP = add(limit + 1);
      const r = await c.query(
        `SELECT co.id, co.name, co.domain, co.industry, co.employee_count, co.owner_id, u.full_name AS owner_name,
                co.team_id, co.share_scope, co.version, co.created_at, co.updated_at
         FROM companies co
         LEFT JOIN users u ON u.id = co.owner_id AND u.org_id = co.org_id
         WHERE ${conds.join(' AND ')}
         ORDER BY co.created_at DESC, co.id DESC
         LIMIT ${limP}::int`,
        params
      );
      const hasMore = r.rows.length > limit;
      const slice = hasMore ? r.rows.slice(0, limit) : r.rows;
      return {
        items: toSummaryRows('company', slice),
        nextCursor: hasMore ? encodeCursor(slice[slice.length - 1]) : null,
      };
    });

    res.json(data);
  } catch (err) {
    next(err);
  }
});

companiesRouter.get('/export', async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const csv = await withOrgTransaction(user.orgId, async (c) => {
      const params: unknown[] = [];
      const vis = visibleTo(user, 'company', 'co', (v) => { params.push(v); return `$${params.length}`; });
      const r = await c.query(
        `SELECT co.id, co.name, co.domain, co.industry, co.employee_count, co.annual_revenue, co.created_at
         FROM companies co WHERE ${vis} ORDER BY co.created_at DESC LIMIT 1000`,
        params
      );
      const masked = await applyPolicyToRows(c, user, 'company', r.rows, 'export', req.requestId);
      return toCsv(['id', 'name', 'domain', 'industry', 'employee_count', 'annual_revenue', 'created_at'], masked);
    });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="companies.csv"');
    res.send(csv);
  } catch (err) {
    next(err);
  }
});

companiesRouter.post('/', idempotencyMiddleware(false), async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const body = createCompanySchema.parse(req.body);
    const normDomain = normalizeDomain(body.domain);
    const defaultTeamId = user.teamIds[0] || null;

    const created = await withOrgTransaction(user.orgId, async (c) => {
      if (normDomain) {
        const dup = await c.query<{ id: string }>(
          `SELECT id FROM companies WHERE org_id = $1 AND normalized_domain = $2 AND archived_at IS NULL`,
          [user.orgId, normDomain]
        );
        if (dup.rows.length > 0) {
          const vp: unknown[] = [dup.rows[0].id];
          const vis = visibleTo(user, 'company', 'co', (v) => { vp.push(v); return `$${vp.length}`; });
          const canSee = await c.query(`SELECT 1 FROM companies co WHERE co.id = $1 AND ${vis}`, vp);
          throw new AppError(
            409,
            'DUPLICATE',
            'Company with this domain already exists',
            canSee.rows.length > 0 ? { existingId: dup.rows[0].id } : undefined
          );
        }
      }
      const customFields = await validateCustomFields(c, user.orgId, 'company', body.customFields);
      const ins = await c.query(
        `INSERT INTO companies (org_id, name, domain, normalized_domain, industry, employee_count, annual_revenue, owner_id, team_id, share_scope, custom_fields)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb)
         RETURNING *`,
        [
          user.orgId, body.name, body.domain || null, normDomain, body.industry || null,
          body.employeeCount ?? null, body.annualRevenue ?? null, user.id, defaultTeamId,
          body.shareScope, JSON.stringify(customFields),
        ]
      );
      await writeAuditLog(c, {
        orgId: user.orgId,
        actorId: user.id,
        entityType: 'company',
        entityId: ins.rows[0].id,
        action: 'create',
        afterData: ins.rows[0],
        requestId: req.requestId,
      });
      const [masked] = await applyPolicyToRows(c, user, 'company', [ins.rows[0]]);
      return masked;
    });

    res.status(201).json({ company: created });
  } catch (err) {
    next(err);
  }
});

companiesRouter.get('/:id', async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const data = await withOrgTransaction(user.orgId, async (c) => {
      const params: unknown[] = [req.params.id];
      const vis = visibleTo(user, 'company', 'co', (v) => { params.push(v); return `$${params.length}`; });
      const r = await c.query(
        `SELECT co.*, u.full_name AS owner_name FROM companies co
         LEFT JOIN users u ON u.id = co.owner_id AND u.org_id = co.org_id
         WHERE co.id = $1 AND ${vis}`,
        params
      );
      if (r.rows.length === 0) throw new AppError(404, 'NOT_FOUND', 'Company not found');
      const [company] = await applyPolicyToRows(c, user, 'company', r.rows, 'read_sensitive', req.requestId);

      const ctParams: unknown[] = [req.params.id];
      const ctVis = visibleTo(user, 'contact', 'ct', (v) => { ctParams.push(v); return `$${ctParams.length}`; });
      const contactsRes = await c.query(
        `SELECT ct.id, ct.first_name, ct.last_name, ct.job_title, cc.role_title, cc.is_primary
         FROM contact_companies cc JOIN contacts ct ON ct.id = cc.contact_id AND ct.org_id = cc.org_id
         WHERE cc.company_id = $1 AND ct.merged_into_id IS NULL AND ${ctVis}
         ORDER BY cc.is_primary DESC, ct.last_name ASC`,
        ctParams
      );

      const oppParams: unknown[] = [req.params.id];
      const oppVis = visibleTo(user, 'opportunity', 'o', (v) => { oppParams.push(v); return `$${oppParams.length}`; });
      const oppsRes = await c.query(
        `SELECT o.id, o.title, o.close_date, s.name AS stage_name
         FROM opportunities o JOIN stages s ON s.id = o.stage_id AND s.org_id = o.org_id
         WHERE o.company_id = $1 AND ${oppVis} ORDER BY o.created_at DESC`,
        oppParams
      );

      const actParams: unknown[] = [req.params.id];
      const actVis = visibleTo(user, 'activity', 'a', (v) => { actParams.push(v); return `$${actParams.length}`; });
      const acts = await c.query(`SELECT a.* FROM activities a WHERE a.company_id = $1 AND ${actVis} ORDER BY a.created_at DESC LIMIT 50`, actParams);

      const audits = await c.query(
        `SELECT a.*, u.full_name AS actor_name FROM audit_log a
         LEFT JOIN users u ON u.id = a.actor_id AND u.org_id = a.org_id
         WHERE a.org_id = $1 AND a.entity_type = 'company' AND a.entity_id = $2 ORDER BY a.created_at DESC LIMIT 30`,
        [user.orgId, req.params.id]
      );

      return { company, contacts: contactsRes.rows, opportunities: oppsRes.rows, activities: acts.rows, auditLog: audits.rows };
    });

    res.json(data);
  } catch (err) {
    next(err);
  }
});

companiesRouter.patch('/:id', async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const expectedVersion = parseIfMatchRequired(req.header('If-Match'));
    const body = updateCompanySchema.parse(req.body);

    const updated = await withOrgTransaction(user.orgId, async (c) => {
      await assertReadOnlyFieldsNotModified(c, user, 'company', Object.keys(req.body || {}));

      const params: unknown[] = [req.params.id];
      const vis = visibleTo(user, 'company', 'co', (v) => { params.push(v); return `$${params.length}`; });
      const existingRes = await c.query(`SELECT co.* FROM companies co WHERE co.id = $1 AND ${vis}`, params);
      if (existingRes.rows.length === 0) throw new AppError(404, 'NOT_FOUND', 'Company not found');
      const before = existingRes.rows[0];

      const nextDomain = body.domain !== undefined ? body.domain : before.domain;
      const customFields = body.customFields !== undefined
        ? await validateCustomFields(c, user.orgId, 'company', body.customFields)
        : before.custom_fields;

      const upd = await c.query(
        `UPDATE companies
         SET name = $1, domain = $2, normalized_domain = $3, industry = $4,
             employee_count = $5, annual_revenue = $6, share_scope = $7, custom_fields = $8::jsonb, version = version + 1
         WHERE id = $9 AND org_id = $10 AND version = $11 AND archived_at IS NULL
         RETURNING *`,
        [
          body.name ?? before.name, nextDomain, normalizeDomain(nextDomain),
          body.industry !== undefined ? body.industry : before.industry,
          body.employeeCount !== undefined ? body.employeeCount : before.employee_count,
          body.annualRevenue !== undefined ? body.annualRevenue : before.annual_revenue,
          body.shareScope ?? before.share_scope,
          JSON.stringify(customFields),
          req.params.id, user.orgId, expectedVersion,
        ]
      );
      if (upd.rows.length === 0) {
        await assertOptimisticVersionOrThrow(c, user, 'company', 'companies', String(req.params.id));
      }

      const after = upd.rows[0];
      await writeAuditLog(c, {
        orgId: user.orgId,
        actorId: user.id,
        entityType: 'company',
        entityId: after.id,
        action: 'update',
        beforeData: before,
        afterData: after,
        requestId: req.requestId,
      });
      const [masked] = await applyPolicyToRows(c, user, 'company', [after]);
      return masked;
    });

    res.json({ company: updated });
  } catch (err) {
    next(err);
  }
});

companiesRouter.delete('/:id', async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    await withOrgTransaction(user.orgId, async (c) => {
      const params: unknown[] = [req.params.id];
      const vis = visibleTo(user, 'company', 'co', (v) => { params.push(v); return `$${params.length}`; });
      const r = await c.query(`SELECT co.* FROM companies co WHERE co.id = $1 AND ${vis}`, params);
      if (r.rows.length === 0) throw new AppError(404, 'NOT_FOUND', 'Company not found');
      await c.query(`UPDATE companies SET archived_at = now(), version = version + 1 WHERE id = $1 AND org_id = $2`, [req.params.id, user.orgId]);
    });
    res.json({ archived: true });
  } catch (err) {
    next(err);
  }
});

companiesRouter.post('/:id/unarchive', async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const company = await withOrgTransaction(user.orgId, async (c) => {
      const r = await c.query(
        `UPDATE companies SET archived_at = NULL, version = version + 1 WHERE id = $1 AND org_id = $2 AND archived_at IS NOT NULL RETURNING *`,
        [req.params.id, user.orgId]
      );
      if (r.rows.length === 0) throw new AppError(404, 'NOT_FOUND', 'Archived company not found');
      return r.rows[0];
    });
    res.json({ company });
  } catch (err) {
    next(err);
  }
});
