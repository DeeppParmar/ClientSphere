import type { DbClient } from '../db/pool.js';
import { withOrgTransaction, withTransaction } from '../db/pool.js';
import { enqueueOutbox, writeAuditLog } from '../lib/audit.js';
import { roundRobinAssign } from '../lib/crmHelpers.js';
import { deadLettersGauge, lastJobRunGauge, outboxLagGauge } from '../lib/metrics.js';
import { checkConsent, sendSandboxEmailWithIcs, sendSignedOutboundWebhook } from './integrations.js';

const MAX_CHAIN_DEPTH = 3;
const MAX_RETRIES = 5;

const WHITELISTED_FIELDS = new Set([
  'status', 'score', 'source', 'amount', 'stage_id', 'company_name', 'industry', 'team_id', 'type',
]);

const MERGE_FIELD_WHITELIST = ['first_name', 'last_name', 'company_name', 'email', 'status', 'title'];

export interface ConditionNode {
  op?: 'AND' | 'OR';
  rules?: ConditionNode[];
  field?: string;
  operator?: 'eq' | 'neq' | 'gt' | 'gte' | 'lt' | 'lte' | 'contains' | 'in';
  value?: unknown;
}

export function renderTemplate(template: string, record: Record<string, any>): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_match, key) => {
    if (!MERGE_FIELD_WHITELIST.includes(key)) return '';
    return String(record[key] ?? '');
  });
}

export function evaluateConditions(node: ConditionNode | null | undefined, record: Record<string, any>): boolean {
  if (!node) return true;
  if (node.rules && Array.isArray(node.rules)) {
    if (node.rules.length === 0) return true;
    const mode = node.op === 'OR' ? 'OR' : 'AND';
    return mode === 'AND'
      ? node.rules.every((r) => evaluateConditions(r, record))
      : node.rules.some((r) => evaluateConditions(r, record));
  }
  if (!node.field || !WHITELISTED_FIELDS.has(node.field)) return false;
  const actual = record[node.field];
  const expected = node.value;
  switch (node.operator) {
    case 'eq':
      return String(actual ?? '') === String(expected ?? '');
    case 'neq':
      return String(actual ?? '') !== String(expected ?? '');
    case 'gt':
      return Number(actual) > Number(expected);
    case 'gte':
      return Number(actual) >= Number(expected);
    case 'lt':
      return Number(actual) < Number(expected);
    case 'lte':
      return Number(actual) <= Number(expected);
    case 'contains':
      return String(actual ?? '').toLowerCase().includes(String(expected ?? '').toLowerCase());
    case 'in':
      return Array.isArray(expected) && expected.map(String).includes(String(actual ?? ''));
    default:
      return false;
  }
}

async function recordDeadLetter(
  c: DbClient,
  orgId: string,
  runId: string,
  stepId: string,
  actionType: string,
  payload: unknown,
  errorMessage: string
): Promise<void> {
  await c.query(
    `INSERT INTO dead_letters (org_id, run_id, step_id, job_name, payload, error_message)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6)`,
    [orgId, runId, stepId, `automation:${actionType}`, JSON.stringify(payload || {}), errorMessage]
  );
}

async function executeStepAction(
  c: DbClient,
  orgId: string,
  step: { id: string; run_id: string; step_idx: number; action_type: string; payload: any; attempts: number },
  context: { recordType: string; recordId: string; record: Record<string, any>; chainId: string; depth: number }
): Promise<{ ok: boolean; skippedNoConsent?: boolean; result?: any; error?: string }> {
  const action = step.payload || {};

  if (step.action_type === 'create_task') {
    let leadId = context.recordType === 'lead' ? context.recordId : context.record.lead_id || null;
    let contactId = context.recordType === 'contact' ? context.recordId : context.record.contact_id || null;
    let companyId = context.recordType === 'company' ? context.recordId : context.record.company_id || null;
    let opportunityId = context.recordType === 'opportunity' ? context.recordId : context.record.opportunity_id || null;
    if (!leadId && !contactId && !companyId && !opportunityId && context.recordType === 'activity') {
      const parentAct = await c.query<{ lead_id: string | null; contact_id: string | null; company_id: string | null; opportunity_id: string | null }>(
        `SELECT lead_id, contact_id, company_id, opportunity_id FROM activities WHERE id = $1 AND org_id = $2`,
        [context.recordId, orgId]
      );
      if (parentAct.rows.length > 0) {
        leadId = parentAct.rows[0].lead_id;
        contactId = parentAct.rows[0].contact_id;
        companyId = parentAct.rows[0].company_id;
        opportunityId = parentAct.rows[0].opportunity_id;
      }
    }
    if (!leadId && !contactId && !companyId && !opportunityId) {
      return { ok: false, error: 'Missing parent CRM entity to attach task' };
    }
    const dueAt = new Date(Date.now() + Number(action.due_hours || 24) * 3600000).toISOString();
    const ownerId = context.record.owner_id;
    const ins = await c.query<{ id: string }>(
      `INSERT INTO activities (org_id, type, subject, body, status, due_at, owner_id, team_id, lead_id, contact_id, company_id, opportunity_id)
       VALUES ($1, 'task', $2, $3, 'open', $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
      [
        orgId,
        renderTemplate(String(action.subject || 'Automated follow-up task'), context.record),
        'Generated by ClientSphere automation rule',
        dueAt,
        ownerId,
        context.record.team_id || null,
        leadId,
        contactId,
        companyId,
        opportunityId,
      ]
    );
    await enqueueOutbox(c, {
      orgId,
      eventType: 'record_created',
      aggregateType: 'activity',
      aggregateId: ins.rows[0].id,
      payload: { record: { id: ins.rows[0].id, owner_id: ownerId, team_id: context.record.team_id } },
      chainId: context.chainId,
      depth: context.depth + 1,
      origin: 'automation',
    });
    return { ok: true, result: { activityId: ins.rows[0].id } };
  }

  if (step.action_type === 'assign_round_robin') {
    const teamId = action.teamId || context.record.team_id;
    if (!teamId) return { ok: false, error: 'Missing teamId for round-robin assignment' };
    const assignedUserId = await roundRobinAssign(c, orgId, teamId);
    if (!assignedUserId) return { ok: false, error: 'No active sales_rep in team' };
    const table = context.recordType === 'lead' ? 'leads' : 'opportunities';
    await c.query(
      `UPDATE ${table} SET owner_id = $1, version = version + 1, updated_at = now() WHERE id = $2 AND org_id = $3`,
      [assignedUserId, context.recordId, orgId]
    );
    return { ok: true, result: { assignedUserId } };
  }

  if (step.action_type === 'update_field') {
    const field = String(action.field || '');
    if (field === 'status' && context.recordType === 'lead') {
      await c.query(
        `UPDATE leads SET status = $1, version = version + 1, updated_at = now() WHERE id = $2 AND org_id = $3`,
        [String(action.value), context.recordId, orgId]
      );
      return { ok: true, result: { field, value: action.value } };
    }
    return { ok: false, error: `Unsupported update_field target: ${context.recordType}.${field}` };
  }

  if (step.action_type === 'send_email') {
    if (context.recordType === 'lead' || context.recordType === 'contact') {
      const ok = await checkConsent(c, orgId, context.recordType, context.recordId, 'email');
      if (!ok) {
        return { ok: true, skippedNoConsent: true, result: { status: 'SKIPPED_NO_CONSENT' } };
      }
    }
    const email = context.record.email;
    if (!email) return { ok: false, error: 'Recipient email missing' };
    try {
      const res = await sendSandboxEmailWithIcs(c, orgId, {
        to: email,
        subject: renderTemplate(String(action.subject || 'ClientSphere Update'), context.record),
        text: renderTemplate(String(action.body || 'Automated CRM message'), context.record),
      });
      return { ok: true, result: res };
    } catch (err: any) {
      return { ok: false, error: err?.message || 'Email delivery error' };
    }
  }

  if (step.action_type === 'webhook') {
    try {
      const res = await sendSignedOutboundWebhook(c, orgId, String(action.url || ''), {
        event: 'automation_action',
        orgId,
        recordType: context.recordType,
        recordId: context.recordId,
        data: context.record,
      });
      return { ok: true, result: res };
    } catch (err: any) {
      return { ok: false, error: err?.message || 'Webhook delivery failed' };
    }
  }

  if (step.action_type === 'delayed_follow_up') {
    const table = context.recordType === 'lead' ? 'leads' : context.recordType === 'opportunity' ? 'opportunities' : null;
    if (table) {
      const fresh = await c.query(`SELECT * FROM ${table} WHERE id = $1 AND org_id = $2`, [context.recordId, orgId]);
      if (fresh.rows.length > 0 && action.conditions && !evaluateConditions(action.conditions, fresh.rows[0])) {
        return { ok: true, result: { skipped: 'CONDITION_NO_LONGER_MET' } };
      }
    }
    const linkCol = context.recordType === 'lead' ? 'lead_id' : 'opportunity_id';
    const ins = await c.query<{ id: string }>(
      `INSERT INTO activities (org_id, type, subject, body, status, due_at, owner_id, team_id, ${linkCol})
       VALUES ($1, 'task', $2, 'Delayed follow-up triggered', 'open', now() + interval '1 hour', $3, $4, $5) RETURNING id`,
      [
        orgId,
        renderTemplate(String(action.subject || 'Delayed follow-up'), context.record),
        context.record.owner_id,
        context.record.team_id || null,
        context.recordId,
      ]
    );
    return { ok: true, result: { activityId: ins.rows[0].id } };
  }

  return { ok: false, error: `Unknown action type: ${step.action_type}` };
}

export async function scanOverdueTasks(orgId?: string): Promise<number> {
  return withTransaction(async (c) => {
    await c.query("SELECT set_config('app.bypass_rls', 'on', true)");
    const rows = await c.query<{
      id: string;
      org_id: string;
      owner_id: string;
      team_id: string | null;
      subject: string;
      due_at: string;
      lead_id: string | null;
      contact_id: string | null;
      company_id: string | null;
      opportunity_id: string | null;
    }>(
      `SELECT a.id, a.org_id, a.owner_id, a.team_id, a.subject, a.due_at, a.lead_id, a.contact_id, a.company_id, a.opportunity_id
       FROM activities a
       WHERE a.type = 'task'
         AND a.status = 'open'
         AND a.due_at IS NOT NULL
         AND a.due_at < now()
         AND a.archived_at IS NULL
         AND ($1::uuid IS NULL OR a.org_id = $1::uuid)
         AND NOT EXISTS (
           SELECT 1 FROM outbox o
           WHERE o.org_id = a.org_id AND o.event_type = 'task_overdue' AND o.aggregate_id = a.id
         )
       LIMIT 50`,
      [orgId ?? null]
    );
    for (const task of rows.rows) {
      await enqueueOutbox(c, {
        orgId: task.org_id,
        eventType: 'task_overdue',
        aggregateType: 'activity',
        aggregateId: task.id,
        payload: { record: task },
      });
    }
    return rows.rows.length;
  });
}

async function refreshMetrics(): Promise<void> {
  await withTransaction(async (c) => {
    await c.query("SELECT set_config('app.bypass_rls', 'on', true)");
    const lag = await c.query<{ lag_s: string }>(
      `SELECT COALESCE(EXTRACT(EPOCH FROM (now() - MIN(created_at))), 0)::text AS lag_s
       FROM outbox WHERE processed_at IS NULL`
    );
    const dl = await c.query<{ cnt: string }>(`SELECT count(*)::text AS cnt FROM dead_letters WHERE replayed_at IS NULL`);
    outboxLagGauge.set(Number(lag.rows[0]?.lag_s || 0));
    deadLettersGauge.set(Number(dl.rows[0]?.cnt || 0));
    lastJobRunGauge.set({ job_name: 'outbox_poll' }, Math.floor(Date.now() / 1000));
  }).catch(() => undefined);
}

export async function processOutboxBatch(limit = 25): Promise<{ processed: number; runsCreated: number; overdueQueued: number }> {
  const overdueQueued = await scanOverdueTasks();

  const events = await withTransaction(async (c) => {
    await c.query("SELECT set_config('app.bypass_rls', 'on', true)");
    const r = await c.query<{
      id: string;
      org_id: string;
      event_type: string;
      aggregate_type: string;
      aggregate_id: string;
      payload: any;
      chain_id: string;
      depth: number;
      origin: string;
    }>(
      `SELECT id, org_id, event_type, aggregate_type, aggregate_id, payload, chain_id, depth, origin
       FROM outbox WHERE processed_at IS NULL
       ORDER BY created_at ASC LIMIT $1`,
      [limit]
    );
    return r.rows;
  });

  let runsCreated = 0;

  for (const ev of events) {
    await withOrgTransaction(ev.org_id, async (c) => {
      const claim = await c.query(`UPDATE outbox SET processed_at = now() WHERE id = $1 AND processed_at IS NULL RETURNING id`, [ev.id]);
      if (claim.rows.length === 0) return;

      const record = ev.payload?.after || ev.payload?.record || {};
      const rules = await c.query<{
        id: string;
        name: string;
        conditions: ConditionNode;
        actions: any[];
        ignore_automation_originated: boolean;
        rate_limit_per_hour: number;
      }>(
        `SELECT id, name, conditions, actions, ignore_automation_originated, rate_limit_per_hour
         FROM automation_rules
         WHERE org_id = $1 AND trigger_type = $2 AND entity_type = $3 AND is_active = true AND archived_at IS NULL`,
        [ev.org_id, ev.event_type, ev.aggregate_type]
      );

      for (const rule of rules.rows) {
        if (rule.ignore_automation_originated && ev.origin === 'automation') continue;
        if (!evaluateConditions(rule.conditions, record)) continue;

        if (ev.depth >= MAX_CHAIN_DEPTH) {
          await c.query(
            `INSERT INTO automation_runs (org_id, rule_id, event_id, record_type, record_id, chain_id, depth, status, error_message, finished_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,'halted_loop','Max automation chain depth (3) reached',now())
             ON CONFLICT (rule_id, record_id, event_id) DO NOTHING`,
            [ev.org_id, rule.id, ev.id, ev.aggregate_type, ev.aggregate_id, ev.chain_id, ev.depth]
          );
          continue;
        }

        const rateRes = await c.query<{ cnt: string }>(
          `SELECT count(*)::text AS cnt FROM automation_runs
           WHERE org_id = $1 AND rule_id = $2 AND started_at >= now() - interval '1 hour'`,
          [ev.org_id, rule.id]
        );
        if (Number(rateRes.rows[0].cnt) >= rule.rate_limit_per_hour) {
          await c.query(
            `UPDATE automation_rules SET is_active = false, disabled_reason = 'RATE_FUSE_TRIPPED', version = version + 1
             WHERE id = $1 AND org_id = $2`,
            [rule.id, ev.org_id]
          );
          await writeAuditLog(c, {
            orgId: ev.org_id,
            actorId: null,
            entityType: 'automation_rule',
            entityId: rule.id,
            action: 'rate_fuse_disabled',
            afterData: { ruleName: rule.name, limit: rule.rate_limit_per_hour },
          });
          await c.query(
            `INSERT INTO automation_runs (org_id, rule_id, event_id, record_type, record_id, chain_id, depth, status, error_message, finished_at)
             VALUES ($1,$2,$3,$4,$5,$6,$7,'skipped_rate_fuse','Hourly rate fuse tripped; rule auto-disabled',now())
             ON CONFLICT (rule_id, record_id, event_id) DO NOTHING`,
            [ev.org_id, rule.id, ev.id, ev.aggregate_type, ev.aggregate_id, ev.chain_id, ev.depth]
          );
          continue;
        }

        const runIns = await c.query<{ id: string }>(
          `INSERT INTO automation_runs (org_id, rule_id, event_id, record_type, record_id, chain_id, depth, status)
           VALUES ($1,$2,$3,$4,$5,$6,$7,'running')
           ON CONFLICT (rule_id, record_id, event_id) DO NOTHING
           RETURNING id`,
          [ev.org_id, rule.id, ev.id, ev.aggregate_type, ev.aggregate_id, ev.chain_id, ev.depth]
        );
        if (runIns.rows.length === 0) continue;
        const runId = runIns.rows[0].id;
        runsCreated++;

        const actions = Array.isArray(rule.actions) ? rule.actions : [];
        let runStatus = 'completed';
        let runError: string | null = null;

        for (let idx = 0; idx < actions.length; idx++) {
          const act = actions[idx];
          const stepIns = await c.query<{ id: string; run_id: string; step_idx: number; action_type: string; payload: any; attempts: number }>(
            `INSERT INTO automation_steps (org_id, run_id, step_idx, action_type, status, attempts, payload)
             VALUES ($1, $2, $3, $4, 'pending', 1, $5::jsonb)
             ON CONFLICT (run_id, step_idx) DO NOTHING
             RETURNING id, run_id, step_idx, action_type, payload, attempts`,
            [ev.org_id, runId, idx, String(act.type || 'unknown'), JSON.stringify(act)]
          );
          if (stepIns.rows.length === 0) continue;
          const step = stepIns.rows[0];

          const execRes = await executeStepAction(c, ev.org_id, step, {
            recordType: ev.aggregate_type,
            recordId: ev.aggregate_id,
            record,
            chainId: ev.chain_id,
            depth: ev.depth,
          });

          if (execRes.ok) {
            const st = execRes.skippedNoConsent ? 'skipped_no_consent' : 'completed';
            if (execRes.skippedNoConsent && runStatus === 'completed') runStatus = 'skipped_no_consent';
            await c.query(
              `UPDATE automation_steps SET status = $1, result = $2::jsonb WHERE id = $3`,
              [st, JSON.stringify(execRes.result || {}), step.id]
            );
          } else {
            const retryable = step.action_type === 'send_email' || step.action_type === 'webhook';
            const nextStatus = retryable ? 'retrying' : 'dead_letter';
            const backoffSec = Math.pow(2, step.attempts);
            await c.query(
              `UPDATE automation_steps SET status = $1, last_error = $2, next_retry_at = now() + ($3 || ' seconds')::interval WHERE id = $4`,
              [nextStatus, execRes.error || 'Step failed', String(backoffSec), step.id]
            );
            if (nextStatus === 'dead_letter') {
              await recordDeadLetter(c, ev.org_id, runId, step.id, step.action_type, step.payload, execRes.error || 'Step failed');
              runStatus = 'dead_letter';
            } else {
              runStatus = 'failed';
            }
            runError = execRes.error || 'Step failed';
          }
        }

        await c.query(
          `UPDATE automation_runs SET status = $1, error_message = $2, finished_at = now() WHERE id = $3`,
          [runStatus, runError, runId]
        );
      }
    });
  }

  await refreshMetrics();
  return { processed: events.length, runsCreated, overdueQueued };
}

export async function retryStep(
  orgId: string,
  stepId: string,
  forceReplay = false
): Promise<{ status: string; attempts: number; lastError: string | null }> {
  return withOrgTransaction(orgId, async (c) => {
    const r = await c.query<any>(
      `SELECT s.*, r.record_type, r.record_id, r.chain_id, r.depth, r.event_id
       FROM automation_steps s
       JOIN automation_runs r ON r.id = s.run_id AND r.org_id = s.org_id
       WHERE s.id = $1 AND s.org_id = $2 FOR UPDATE`,
      [stepId, orgId]
    );
    if (r.rows.length === 0) throw new Error('Automation step not found');
    const step = r.rows[0];
    if (step.status === 'completed') {
      return { status: 'completed', attempts: step.attempts, lastError: null };
    }

    const attempts = step.attempts + 1;
    const table =
      step.record_type === 'lead'
        ? 'leads'
        : step.record_type === 'contact'
          ? 'contacts'
          : step.record_type === 'company'
            ? 'companies'
            : step.record_type === 'opportunity'
              ? 'opportunities'
              : 'activities';
    const recRes = await c.query(`SELECT * FROM ${table} WHERE id = $1 AND org_id = $2`, [step.record_id, orgId]);
    const record = recRes.rows[0] || {};

    const execRes = await executeStepAction(c, orgId, { ...step, attempts }, {
      recordType: step.record_type,
      recordId: step.record_id,
      record,
      chainId: step.chain_id,
      depth: step.depth,
    });

    if (execRes.ok) {
      const st = execRes.skippedNoConsent ? 'skipped_no_consent' : 'completed';
      await c.query(
        `UPDATE automation_steps SET status = $1, attempts = $2, result = $3::jsonb, last_error = NULL, updated_at = now() WHERE id = $4`,
        [st, attempts, JSON.stringify(execRes.result || {}), step.id]
      );
      await c.query(`UPDATE automation_runs SET status = $1, error_message = NULL, finished_at = now() WHERE id = $2`, [st, step.run_id]);
      await c.query(`UPDATE dead_letters SET replayed_at = now() WHERE step_id = $1 AND org_id = $2 AND replayed_at IS NULL`, [step.id, orgId]);
      return { status: st, attempts, lastError: null };
    }

    const exhaust = !forceReplay && attempts >= MAX_RETRIES;
    const nextStatus = exhaust || forceReplay ? 'dead_letter' : 'retrying';
    const backoffSec = Math.pow(2, attempts);
    await c.query(
      `UPDATE automation_steps SET status = $1, attempts = $2, last_error = $3, next_retry_at = now() + ($4 || ' seconds')::interval, updated_at = now() WHERE id = $5`,
      [nextStatus, attempts, execRes.error || 'Failed', String(backoffSec), step.id]
    );
    if (nextStatus === 'dead_letter') {
      await recordDeadLetter(c, orgId, step.run_id, step.id, step.action_type, step.payload, execRes.error || 'Failed');
      await c.query(`UPDATE automation_runs SET status = 'dead_letter', error_message = $1, finished_at = now() WHERE id = $2`, [execRes.error, step.run_id]);
    }
    return { status: nextStatus, attempts, lastError: execRes.error || null };
  });
}
