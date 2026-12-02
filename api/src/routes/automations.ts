import { Router } from 'express';
import { z } from 'zod';
import { withOrgTransaction } from '../db/pool.js';
import { AppError } from '../lib/errors.js';
import { parseIfMatchRequired, writeAuditLog } from '../lib/audit.js';
import type { AuthedRequest } from '../middleware/auth.js';
import { processOutboxBatch, retryStep } from '../services/automationEngine.js';

export const automationsRouter = Router();

const ruleSchema = z.object({
  name: z.string().min(1).max(160),
  triggerType: z.enum(['record_created', 'stage_changed', 'field_changed', 'task_overdue']),
  entityType: z.enum(['lead', 'contact', 'company', 'opportunity', 'activity']),
  conditions: z.record(z.unknown()).default({ op: 'AND', rules: [] }),
  actions: z.array(z.record(z.unknown())).min(1),
  ignoreAutomationOriginated: z.boolean().default(true),
  rateLimitPerHour: z.number().int().min(1).max(1000).default(60),
  isActive: z.boolean().default(true),
});

automationsRouter.get('/', async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const rows = await withOrgTransaction(user.orgId, async (c) => {
      const r = await c.query(
        `SELECT * FROM automation_rules WHERE org_id = $1 AND archived_at IS NULL ORDER BY created_at DESC`,
        [user.orgId]
      );
      return r.rows;
    });
    res.json({ items: rows });
  } catch (err) {
    next(err);
  }
});

automationsRouter.post('/', async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const body = ruleSchema.parse(req.body);
    const created = await withOrgTransaction(user.orgId, async (c) => {
      const ins = await c.query(
        `INSERT INTO automation_rules (org_id, name, trigger_type, entity_type, conditions, actions, ignore_automation_originated, rate_limit_per_hour, is_active)
         VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7,$8,$9) RETURNING *`,
        [
          user.orgId,
          body.name,
          body.triggerType,
          body.entityType,
          JSON.stringify(body.conditions),
          JSON.stringify(body.actions),
          body.ignoreAutomationOriginated,
          body.rateLimitPerHour,
          body.isActive,
        ]
      );
      await writeAuditLog(c, {
        orgId: user.orgId,
        actorId: user.id,
        entityType: 'automation_rule',
        entityId: ins.rows[0].id,
        action: 'create',
        afterData: ins.rows[0],
        requestId: req.requestId,
      });
      return ins.rows[0];
    });
    res.status(201).json({ rule: created });
  } catch (err) {
    next(err);
  }
});

automationsRouter.patch('/:id', async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const ruleId = String(req.params.id);
    const expectedVersion = parseIfMatchRequired(req.header('if-match'));
    const body = ruleSchema.partial().parse(req.body);
    const updated = await withOrgTransaction(user.orgId, async (c) => {
      const ex = await c.query(`SELECT * FROM automation_rules WHERE id = $1 AND org_id = $2`, [ruleId, user.orgId]);
      if (ex.rows.length === 0) throw new AppError(404, 'NOT_FOUND', 'Automation rule not found');
      const b = ex.rows[0];
      if (b.version !== expectedVersion) {
        throw new AppError(409, 'CONFLICT', 'Rule was modified by another request', { currentVersion: b.version, current: b });
      }

      const upd = await c.query(
        `UPDATE automation_rules
         SET name = $1, conditions = $2::jsonb, actions = $3::jsonb, is_active = $4,
             disabled_reason = CASE WHEN $4 = true THEN NULL ELSE disabled_reason END,
             version = version + 1, updated_at = now()
         WHERE id = $5 AND org_id = $6 AND version = $7 RETURNING *`,
        [
          body.name ?? b.name,
          JSON.stringify(body.conditions ?? b.conditions),
          JSON.stringify(body.actions ?? b.actions),
          body.isActive ?? b.is_active,
          ruleId,
          user.orgId,
          expectedVersion,
        ]
      );
      await writeAuditLog(c, {
        orgId: user.orgId,
        actorId: user.id,
        entityType: 'automation_rule',
        entityId: ruleId,
        action: 'update',
        beforeData: b,
        afterData: upd.rows[0],
        requestId: req.requestId,
      });
      return upd.rows[0];
    });
    res.json({ rule: updated });
  } catch (err) {
    next(err);
  }
});

automationsRouter.get('/runs', async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const data = await withOrgTransaction(user.orgId, async (c) => {
      const runs = await c.query(
        `SELECT r.*, ar.name AS rule_name
         FROM automation_runs r
         JOIN automation_rules ar ON ar.id = r.rule_id AND ar.org_id = r.org_id
         WHERE r.org_id = $1 ORDER BY r.started_at DESC LIMIT 100`,
        [user.orgId]
      );
      const steps = await c.query(
        `SELECT * FROM automation_steps WHERE org_id = $1 ORDER BY created_at DESC LIMIT 200`,
        [user.orgId]
      );
      const byRun = new Map<string, any[]>();
      for (const s of steps.rows) {
        if (!byRun.has(s.run_id)) byRun.set(s.run_id, []);
        byRun.get(s.run_id)!.push(s);
      }
      return runs.rows.map((r) => ({ ...r, steps: byRun.get(r.id) || [] }));
    });
    res.json({ runs: data });
  } catch (err) {
    next(err);
  }
});

automationsRouter.get('/dead-letters', async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const items = await withOrgTransaction(user.orgId, async (c) => {
      const r = await c.query(
        `SELECT s.*, r.rule_id, r.record_type, r.record_id, dl.id AS dead_letter_id, dl.replayed_at
         FROM automation_steps s
         JOIN automation_runs r ON r.id = s.run_id AND r.org_id = s.org_id
         LEFT JOIN dead_letters dl ON dl.step_id = s.id AND dl.org_id = s.org_id
         WHERE s.org_id = $1 AND s.status IN ('dead_letter', 'retrying')
         ORDER BY s.updated_at DESC LIMIT 100`,
        [user.orgId]
      );
      return r.rows;
    });
    res.json({ items });
  } catch (err) {
    next(err);
  }
});

automationsRouter.post('/steps/:stepId/replay', async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const result = await retryStep(user.orgId, String(req.params.stepId), true);
    res.json({ step: result });
  } catch (err) {
    next(err);
  }
});

automationsRouter.post('/process-outbox', async (_req, res, next) => {
  try {
    const result = await processOutboxBatch(50);
    res.json(result);
  } catch (err) {
    next(err);
  }
});
