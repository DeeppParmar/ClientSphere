import type { DbClient } from '../db/pool.js';
import { AppError } from './errors.js';

export async function writeAuditLog(
  client: DbClient,
  params: {
    orgId: string;
    actorId: string | null;
    entityType: string;
    entityId: string;
    action: string;
    beforeData?: unknown;
    afterData?: unknown;
    requestId?: string;
  }
): Promise<void> {
  await client.query(
    `INSERT INTO audit_log (org_id, actor_id, entity_type, entity_id, action, before_data, after_data, request_id)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8)`,
    [
      params.orgId,
      params.actorId,
      params.entityType,
      params.entityId,
      params.action,
      params.beforeData !== undefined ? JSON.stringify(params.beforeData) : null,
      params.afterData !== undefined ? JSON.stringify(params.afterData) : null,
      params.requestId || null,
    ]
  );
}

export async function enqueueOutbox(
  client: DbClient,
  params: {
    orgId: string;
    eventType: string;
    aggregateType: string;
    aggregateId: string;
    payload: Record<string, unknown>;
    chainId?: string;
    depth?: number;
    origin?: 'user' | 'automation' | 'integration';
  }
): Promise<string> {
  const res = await client.query<{ id: string }>(
    `INSERT INTO outbox (org_id, event_type, aggregate_type, aggregate_id, payload, chain_id, depth, origin)
     VALUES ($1, $2, $3, $4, $5::jsonb, COALESCE($6::uuid, gen_random_uuid()), $7, $8)
     RETURNING id`,
    [
      params.orgId,
      params.eventType,
      params.aggregateType,
      params.aggregateId,
      JSON.stringify(params.payload),
      params.chainId || null,
      params.depth ?? 0,
      params.origin || 'user',
    ]
  );
  return res.rows[0].id;
}

export function parseIfMatchRequired(ifMatchHeader: string | undefined): number {
  if (ifMatchHeader === undefined || !ifMatchHeader.trim()) {
    throw new AppError(428, 'PRECONDITION_REQUIRED', 'If-Match header with record version is required');
  }
  const cleaned = ifMatchHeader.replace(/"/g, '').replace(/^W\//, '').trim();
  const parsed = Number(cleaned);
  if (Number.isInteger(parsed) && parsed > 0) return parsed;
  throw new AppError(400, 'INVALID_IF_MATCH', 'If-Match header must be a positive integer version');
}

export async function validateCustomFields(
  client: DbClient,
  orgId: string,
  entityType: 'lead' | 'contact' | 'company' | 'opportunity',
  customFields: Record<string, unknown> | undefined
): Promise<Record<string, unknown>> {
  const defsRes = await client.query<{
    field_key: string;
    field_type: string;
    options: string[];
    is_required: boolean;
  }>(
    `SELECT field_key, field_type, options, is_required
     FROM custom_field_defs
     WHERE org_id = $1 AND entity_type = $2 AND archived_at IS NULL`,
    [orgId, entityType]
  );

  const incoming = customFields || {};
  const allowed = new Map(defsRes.rows.map((d) => [d.field_key, d]));

  for (const key of Object.keys(incoming)) {
    const def = allowed.get(key);
    if (!def) {
      throw new AppError(400, 'UNKNOWN_CUSTOM_FIELD', `Unknown custom field '${key}' for ${entityType}`);
    }
    const val = incoming[key];
    if (val === null || val === undefined) continue;
    if (def.field_type === 'number' && typeof val !== 'number') {
      throw new AppError(400, 'INVALID_CUSTOM_FIELD', `Custom field '${key}' must be a number`);
    }
    if (def.field_type === 'boolean' && typeof val !== 'boolean') {
      throw new AppError(400, 'INVALID_CUSTOM_FIELD', `Custom field '${key}' must be a boolean`);
    }
    if (def.field_type === 'select' && !def.options.includes(String(val))) {
      throw new AppError(400, 'INVALID_CUSTOM_FIELD', `Custom field '${key}' must be one of: ${def.options.join(', ')}`);
    }
    if ((def.field_type === 'text' || def.field_type === 'date') && typeof val !== 'string') {
      throw new AppError(400, 'INVALID_CUSTOM_FIELD', `Custom field '${key}' must be a string`);
    }
  }

  for (const def of defsRes.rows) {
    if (def.is_required && (incoming[def.field_key] === undefined || incoming[def.field_key] === null || incoming[def.field_key] === '')) {
      throw new AppError(400, 'REQUIRED_CUSTOM_FIELD', `Custom field '${def.field_key}' is required`);
    }
  }

  return incoming;
}
