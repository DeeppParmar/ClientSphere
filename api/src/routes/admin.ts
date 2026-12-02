import { Router } from 'express';
import argon2 from 'argon2';
import { z } from 'zod';
import { withOrgTransaction } from '../db/pool.js';
import { AppError } from '../lib/errors.js';
import { writeAuditLog } from '../lib/audit.js';
import { filterAuditDiffByPolicy, loadFieldPolicies, recordSensitiveAccess, type PolicyEntity } from '../lib/fieldPolicy.js';
import { type AuthedRequest } from '../middleware/auth.js';

export const adminRouter = Router();

adminRouter.get('/pipelines', async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const data = await withOrgTransaction(user.orgId, async (c) => {
      const pipes = await c.query(`SELECT * FROM pipelines WHERE org_id = $1 AND archived_at IS NULL ORDER BY is_default DESC, name ASC`, [user.orgId]);
      const stages = await c.query(`SELECT * FROM stages WHERE org_id = $1 ORDER BY position ASC`, [user.orgId]);
      const transitions = await c.query(`SELECT * FROM stage_transitions WHERE org_id = $1`, [user.orgId]);
      return { pipelines: pipes.rows, stages: stages.rows, transitions: transitions.rows };
    });
    res.json(data);
  } catch (err) {
    next(err);
  }
});

adminRouter.get('/users', async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const users = await withOrgTransaction(user.orgId, async (c) => {
      const r = await c.query(
        `SELECT u.id, u.email, u.full_name, u.role, u.status, u.created_at,
                COALESCE(json_agg(json_build_object('team_id', tm.team_id, 'team_name', t.name, 'is_manager', tm.is_manager)) FILTER (WHERE tm.team_id IS NOT NULL), '[]') AS teams
         FROM users u
         LEFT JOIN team_members tm ON tm.user_id = u.id AND tm.org_id = u.org_id
         LEFT JOIN teams t ON t.id = tm.team_id AND t.org_id = tm.org_id
         WHERE u.org_id = $1 AND u.archived_at IS NULL
         GROUP BY u.id
         ORDER BY u.full_name ASC`,
        [user.orgId]
      );
      return r.rows;
    });
    res.json({ users });
  } catch (err) {
    next(err);
  }
});

adminRouter.post('/users', async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const body = z.object({
      email: z.string().trim().email(),
      fullName: z.string().min(1).max(160),
      password: z.string().min(8),
      role: z.enum(['sales_rep', 'sales_manager', 'marketing_user', 'support_user', 'crm_admin']),
      teamId: z.string().uuid().optional().nullable(),
      isManager: z.boolean().default(false),
    }).parse(req.body);

    const passwordHash = await argon2.hash(body.password);
    const created = await withOrgTransaction(user.orgId, async (c) => {
      const ins = await c.query(
        `INSERT INTO users (org_id, email, password_hash, full_name, role, status)
         VALUES ($1, $2, $3, $4, $5, 'active') RETURNING id, email, full_name, role, status, created_at`,
        [user.orgId, body.email.toLowerCase(), passwordHash, body.fullName, body.role]
      );
      if (body.teamId) {
        await c.query(
          `INSERT INTO team_members (org_id, team_id, user_id, is_manager) VALUES ($1, $2, $3, $4)`,
          [user.orgId, body.teamId, ins.rows[0].id, body.isManager]
        );
      }
      await writeAuditLog(c, {
        orgId: user.orgId,
        actorId: user.id,
        entityType: 'user',
        entityId: ins.rows[0].id,
        action: 'create_user',
        afterData: ins.rows[0],
        requestId: req.requestId,
      });
      return ins.rows[0];
    });
    res.status(201).json({ user: created });
  } catch (err) {
    next(err);
  }
});

adminRouter.patch('/users/:id', async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const body = z.object({
      role: z.enum(['sales_rep', 'sales_manager', 'marketing_user', 'support_user', 'crm_admin']).optional(),
      status: z.enum(['active', 'disabled']).optional(),
      fullName: z.string().min(1).max(160).optional(),
    }).parse(req.body);

    const updated = await withOrgTransaction(user.orgId, async (c) => {
      const ex = await c.query(`SELECT id, email, full_name, role, status FROM users WHERE id = $1 AND org_id = $2`, [req.params.id, user.orgId]);
      if (ex.rows.length === 0) throw new AppError(404, 'NOT_FOUND', 'User not found');
      const b = ex.rows[0];
      const upd = await c.query(
        `UPDATE users SET role = $1, status = $2, full_name = $3 WHERE id = $4 AND org_id = $5 RETURNING id, email, full_name, role, status`,
        [body.role ?? b.role, body.status ?? b.status, body.fullName ?? b.full_name, req.params.id, user.orgId]
      );
      // Revoke all refresh tokens on role change or disable
      if ((body.role && body.role !== b.role) || body.status === 'disabled') {
        await c.query(`UPDATE refresh_tokens SET revoked_at = COALESCE(revoked_at, now()) WHERE user_id = $1 AND org_id = $2`, [req.params.id, user.orgId]);
      }
      await writeAuditLog(c, {
        orgId: user.orgId,
        actorId: user.id,
        entityType: 'user',
        entityId: String(req.params.id),
        action: 'update_user',
        beforeData: b,
        afterData: upd.rows[0],
        requestId: req.requestId,
      });
      return upd.rows[0];
    });
    res.json({ user: updated });
  } catch (err) {
    next(err);
  }
});

adminRouter.get('/teams', async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const teams = await withOrgTransaction(user.orgId, async (c) => {
      const r = await c.query(`SELECT * FROM teams WHERE org_id = $1 AND archived_at IS NULL ORDER BY name ASC`, [user.orgId]);
      return r.rows;
    });
    res.json({ teams });
  } catch (err) {
    next(err);
  }
});

adminRouter.post('/teams', async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const body = z.object({ name: z.string().min(1).max(100), region: z.string().min(1).max(80) }).parse(req.body);
    const team = await withOrgTransaction(user.orgId, async (c) => {
      const r = await c.query(`INSERT INTO teams (org_id, name, region) VALUES ($1, $2, $3) RETURNING *`, [user.orgId, body.name, body.region]);
      return r.rows[0];
    });
    res.status(201).json({ team });
  } catch (err) {
    next(err);
  }
});

adminRouter.get('/field-policies', async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const rows = await withOrgTransaction(user.orgId, async (c) => {
      const r = await c.query(`SELECT * FROM field_policies WHERE org_id = $1 ORDER BY entity_type, role, field_name`, [user.orgId]);
      return r.rows;
    });
    res.json({ policies: rows });
  } catch (err) {
    next(err);
  }
});

adminRouter.put('/field-policies', async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const body = z.object({
      entityType: z.enum(['lead', 'contact', 'company', 'opportunity']),
      fieldName: z.string().min(1).max(80),
      role: z.enum(['sales_rep', 'sales_manager', 'marketing_user', 'support_user', 'crm_admin']),
      mode: z.enum(['HIDDEN', 'MASKED', 'READ_ONLY']),
    }).parse(req.body);

    const saved = await withOrgTransaction(user.orgId, async (c) => {
      const r = await c.query(
        `INSERT INTO field_policies (org_id, entity_type, field_name, role, mode)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (org_id, entity_type, field_name, role)
         DO UPDATE SET mode = EXCLUDED.mode
         RETURNING *`,
        [user.orgId, body.entityType, body.fieldName, body.role, body.mode]
      );
      await writeAuditLog(c, {
        orgId: user.orgId,
        actorId: user.id,
        entityType: 'field_policy',
        entityId: r.rows[0].id,
        action: 'upsert',
        afterData: r.rows[0],
        requestId: req.requestId,
      });
      await recordSensitiveAccess(c, user, 'field_policy', r.rows[0].id, 'field_policy_change', [body.fieldName], req.requestId);
      return r.rows[0];
    });
    res.json({ policy: saved });
  } catch (err) {
    next(err);
  }
});

adminRouter.get('/custom-fields', async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const rows = await withOrgTransaction(user.orgId, async (c) => {
      const r = await c.query(`SELECT * FROM custom_field_defs WHERE org_id = $1 AND archived_at IS NULL ORDER BY entity_type, field_key`, [user.orgId]);
      return r.rows;
    });
    res.json({ customFields: rows });
  } catch (err) {
    next(err);
  }
});

adminRouter.post('/custom-fields', async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const body = z.object({
      entityType: z.enum(['lead', 'contact', 'company', 'opportunity']),
      fieldKey: z.string().regex(/^[a-z0-9_]+$/),
      label: z.string().min(1).max(100),
      fieldType: z.enum(['text', 'number', 'date', 'boolean', 'select']),
      options: z.array(z.string()).default([]),
      isRequired: z.boolean().default(false),
      isRestricted: z.boolean().default(false),
    }).parse(req.body);

    const created = await withOrgTransaction(user.orgId, async (c) => {
      const r = await c.query(
        `INSERT INTO custom_field_defs (org_id, entity_type, field_key, label, field_type, options, is_required, is_restricted)
         VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8) RETURNING *`,
        [user.orgId, body.entityType, body.fieldKey, body.label, body.fieldType, JSON.stringify(body.options), body.isRequired, body.isRestricted]
      );
      return r.rows[0];
    });
    res.status(201).json({ customField: created });
  } catch (err) {
    next(err);
  }
});

adminRouter.post('/consents', async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const body = z.object({
      subjectType: z.enum(['lead', 'contact']),
      subjectId: z.string().uuid(),
      channel: z.enum(['email', 'phone', 'marketing']),
      status: z.enum(['granted', 'revoked']),
      policyVersion: z.string().min(1).max(40).default('v2.1'),
      source: z.string().min(1).max(60).default('manual_ui'),
    }).parse(req.body);

    const consent = await withOrgTransaction(user.orgId, async (c) => {
      const r = await c.query(
        `INSERT INTO consents (org_id, subject_type, subject_id, channel, status, policy_version, source, captured_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, now()) RETURNING *`,
        [user.orgId, body.subjectType, body.subjectId, body.channel, body.status, body.policyVersion, body.source]
      );
      return r.rows[0];
    });
    res.status(201).json({ consent });
  } catch (err) {
    next(err);
  }
});

// Audit diffs are filtered through the caller's field_policy at read time
adminRouter.get('/audit-logs', async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const rows = await withOrgTransaction(user.orgId, async (c) => {
      const r = await c.query(
        `SELECT a.*, u.full_name AS actor_name FROM audit_log a
         LEFT JOIN users u ON u.id = a.actor_id AND u.org_id = a.org_id
         WHERE a.org_id = $1 ORDER BY a.created_at DESC LIMIT 100`,
        [user.orgId]
      );
      const policyCache = new Map<string, Awaited<ReturnType<typeof loadFieldPolicies>>>();
      const out = [];
      for (const row of r.rows) {
        const ent = row.entity_type as PolicyEntity;
        if (['lead', 'contact', 'company', 'opportunity'].includes(ent)) {
          if (!policyCache.has(ent)) {
            policyCache.set(ent, await loadFieldPolicies(c, user.orgId, ent, user.role));
          }
          const pol = policyCache.get(ent)!;
          out.push({
            ...row,
            before_data: filterAuditDiffByPolicy(row.before_data, pol),
            after_data: filterAuditDiffByPolicy(row.after_data, pol),
          });
        } else {
          out.push(row);
        }
      }
      return out;
    });
    res.json({ items: rows });
  } catch (err) {
    next(err);
  }
});

adminRouter.get('/audit-access-logs', async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const rows = await withOrgTransaction(user.orgId, async (c) => {
      const r = await c.query(
        `SELECT a.*, u.full_name AS actor_name FROM audit_access_log a
         LEFT JOIN users u ON u.id = a.actor_id AND u.org_id = a.org_id
         WHERE a.org_id = $1 ORDER BY a.created_at DESC LIMIT 100`,
        [user.orgId]
      );
      return r.rows;
    });
    res.json({ items: rows });
  } catch (err) {
    next(err);
  }
});
