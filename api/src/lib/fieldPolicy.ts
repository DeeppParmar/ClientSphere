import type { DbClient } from '../db/pool.js';
import type { AuthUser, UserRole } from '../middleware/auth.js';

export type FieldMode = 'HIDDEN' | 'MASKED' | 'READ_ONLY';
export type PolicyEntity = 'lead' | 'contact' | 'company' | 'opportunity';

const SENSITIVE_FIELDS = ['email', 'phone', 'amount', 'annual_revenue'] as const;

// List endpoints return summary DTOs without sensitive fields
export const SUMMARY_DTO_WHITELIST: Record<PolicyEntity, Set<string>> = {
  lead: new Set(['id', 'first_name', 'last_name', 'company_name', 'job_title', 'source', 'status', 'score', 'owner_id', 'owner_name', 'team_id', 'share_scope', 'version', 'created_at', 'updated_at']),
  contact: new Set(['id', 'first_name', 'last_name', 'job_title', 'owner_id', 'owner_name', 'team_id', 'share_scope', 'primary_company_id', 'primary_company_name', 'version', 'created_at', 'updated_at']),
  company: new Set(['id', 'name', 'domain', 'industry', 'employee_count', 'owner_id', 'owner_name', 'team_id', 'share_scope', 'version', 'created_at', 'updated_at']),
  opportunity: new Set(['id', 'title', 'pipeline_id', 'stage_id', 'stage_name', 'probability', 'is_won', 'is_lost', 'company_id', 'company_name', 'owner_id', 'owner_name', 'team_id', 'share_scope', 'close_date', 'version', 'created_at', 'updated_at']),
};

export function maskValue(fieldName: string, value: unknown): unknown {
  if (value === null || value === undefined || value === '') return value;
  const str = String(value);
  if (fieldName === 'phone') {
    const tail = str.length >= 4 ? str.slice(-4) : '****';
    return `••••${tail}`;
  }
  if (fieldName === 'email') {
    const parts = str.split('@');
    if (parts.length === 2) {
      return `${parts[0].slice(0, 1)}***@${parts[1]}`;
    }
    return '***';
  }
  return '***';
}

export async function loadFieldPolicies(
  client: DbClient,
  orgId: string,
  entityType: PolicyEntity,
  role: UserRole
): Promise<Map<string, FieldMode>> {
  const res = await client.query<{ field_name: string; mode: FieldMode }>(
    `SELECT field_name, mode FROM field_policies WHERE org_id = $1 AND entity_type = $2 AND role = $3`,
    [orgId, entityType, role]
  );
  const map = new Map<string, FieldMode>();
  for (const row of res.rows) {
    map.set(row.field_name, row.mode);
  }

  if (role !== 'sales_manager' && role !== 'crm_admin') {
    const restricted = await client.query<{ field_key: string }>(
      `SELECT field_key FROM custom_field_defs WHERE org_id = $1 AND entity_type = $2 AND is_restricted = true AND archived_at IS NULL`,
      [orgId, entityType]
    );
    for (const r of restricted.rows) {
      if (!map.has(r.field_key)) {
        map.set(r.field_key, 'HIDDEN');
      }
    }
  }
  return map;
}

export function toSummaryDto(entityType: PolicyEntity, row: Record<string, any>): Record<string, any> {
  const allow = SUMMARY_DTO_WHITELIST[entityType];
  const out: Record<string, any> = {};
  for (const k of allow) {
    if (k in row) out[k] = row[k];
  }
  return out;
}

export function serializeRecordWithPolicy<T extends Record<string, any>>(
  row: T,
  policies: Map<string, FieldMode>
): { data: Record<string, any>; unmaskedSensitiveFields: string[]; readOnlyFields: string[] } {
  const out: Record<string, any> = { ...row };
  const unmaskedSensitiveFields: string[] = [];
  const readOnlyFields: string[] = [];

  for (const [field, mode] of policies.entries()) {
    if (mode === 'READ_ONLY') {
      readOnlyFields.push(field);
    }
    if (field in out) {
      if (mode === 'HIDDEN') {
        delete out[field];
      } else if (mode === 'MASKED') {
        out[field] = maskValue(field, out[field]);
      }
    }
    if (out.custom_fields && typeof out.custom_fields === 'object' && field in out.custom_fields) {
      const cf = { ...out.custom_fields };
      if (mode === 'HIDDEN') {
        delete cf[field];
      } else if (mode === 'MASKED') {
        cf[field] = maskValue(field, cf[field]);
      }
      out.custom_fields = cf;
    }
  }

  for (const sf of SENSITIVE_FIELDS) {
    if (sf in out && out[sf] !== null && out[sf] !== undefined) {
      const mode = policies.get(sf);
      if (!mode || mode === 'READ_ONLY') {
        unmaskedSensitiveFields.push(sf);
      }
    }
  }

  return { data: out, unmaskedSensitiveFields, readOnlyFields };
}

export function filterAuditDiffByPolicy(
  diffObj: Record<string, any> | null,
  policies: Map<string, FieldMode>
): Record<string, any> | null {
  if (!diffObj || typeof diffObj !== 'object') return diffObj;
  const { data } = serializeRecordWithPolicy(diffObj, policies);
  return data;
}

export async function recordSensitiveAccess(
  client: DbClient,
  user: AuthUser,
  entityType: string,
  entityId: string | null,
  accessType: 'read_sensitive' | 'export' | 'import_commit' | 'field_policy_change',
  fieldsAccessed: string[],
  requestId?: string
): Promise<void> {
  if (fieldsAccessed.length === 0) return;
  await client.query(
    `INSERT INTO audit_access_log (org_id, actor_id, actor_role, entity_type, entity_id, access_type, fields_accessed, request_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [user.orgId, user.id, user.role, entityType, entityId, accessType, fieldsAccessed, requestId || null]
  );
}
