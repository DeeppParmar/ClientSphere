import type { DbClient } from '../db/pool.js';
import type { AuthUser } from '../middleware/auth.js';
import { AppError } from './errors.js';
import {
  loadFieldPolicies,
  recordSensitiveAccess,
  serializeRecordWithPolicy,
  toSummaryDto,
  type PolicyEntity,
} from './fieldPolicy.js';
import { visibleTo } from './visibility.js';

export function parseLimit(raw: unknown, defaultLimit = 25, maxLimit = 100): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return defaultLimit;
  return Math.min(Math.floor(n), maxLimit);
}

export function decodeCursor(raw: unknown): { createdAt: string; id: string } | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const decoded = Buffer.from(raw, 'base64url').toString('utf8');
    const [createdAt, id] = decoded.split('|');
    if (!createdAt || !id) return null;
    return { createdAt, id };
  } catch {
    return null;
  }
}

export function encodeCursor(row: { created_at: string | Date; id: string }): string {
  const ts = row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at);
  return Buffer.from(`${ts}|${row.id}`, 'utf8').toString('base64url');
}

/**
 * List endpoints return summary DTOs without sensitive fields.
 */
export function toSummaryRows(entityType: PolicyEntity, rows: Record<string, any>[]): Record<string, any>[] {
  return rows.map((r) => toSummaryDto(entityType, r));
}

/**
 * Detail & export endpoints apply per-role field_policy whitelists and log audit_access_log
 * whenever unmasked sensitive fields are read by a non-owner (or exported).
 */
export async function applyPolicyToRows(
  client: DbClient,
  user: AuthUser,
  entityType: PolicyEntity,
  rows: Record<string, any>[],
  accessType?: 'read_sensitive' | 'export',
  requestId?: string
): Promise<Record<string, any>[]> {
  const policies = await loadFieldPolicies(client, user.orgId, entityType, user.role);
  const nonOwnerFields = new Set<string>();
  const out = rows.map((r) => {
    const res = serializeRecordWithPolicy(r, policies);
    if (accessType === 'export' || (accessType === 'read_sensitive' && r.owner_id !== user.id)) {
      res.unmaskedSensitiveFields.forEach((f) => nonOwnerFields.add(f));
    }
    return res.data;
  });

  if (accessType && out.length > 0 && nonOwnerFields.size > 0) {
    const entityId = out.length === 1 ? (out[0].id as string) : null;
    await recordSensitiveAccess(
      client,
      user,
      entityType,
      entityId,
      accessType,
      Array.from(nonOwnerFields),
      requestId
    );
  }
  return out;
}

export async function assertOptimisticVersionOrThrow(
  client: DbClient,
  user: AuthUser,
  entity: 'lead' | 'contact' | 'company' | 'opportunity' | 'activity',
  table: string,
  id: string
): Promise<never> {
  const params: unknown[] = [id];
  const vis = visibleTo(user, entity, 't', (v) => {
    params.push(v);
    return `$${params.length}`;
  });
  const check = await client.query(`SELECT t.* FROM ${table} t WHERE t.id = $1 AND ${vis}`, params);
  if (check.rows.length === 0) {
    throw new AppError(404, 'NOT_FOUND', `${entity} not found`);
  }
  const row = check.rows[0];
  let current = row;
  if (entity !== 'activity') {
    const [masked] = await applyPolicyToRows(client, user, entity, [row]);
    current = masked;
  }
  throw new AppError(409, 'CONFLICT', 'Record was modified by another request', {
    currentVersion: row.version,
    current,
  });
}

export async function assertReadOnlyFieldsNotModified(
  client: DbClient,
  user: AuthUser,
  entityType: PolicyEntity,
  incomingKeys: string[]
): Promise<void> {
  const policies = await loadFieldPolicies(client, user.orgId, entityType, user.role);
  for (const k of incomingKeys) {
    const mode = policies.get(k);
    if (mode === 'READ_ONLY' || mode === 'HIDDEN') {
      throw new AppError(403, 'FIELD_READ_ONLY', `Field '${k}' is ${mode} for role ${user.role}`);
    }
  }
}

export function toCsv(headers: string[], rows: Record<string, any>[]): string {
  const esc = (v: unknown) => {
    let s = v === null || v === undefined ? '' : String(v);
    // CSV injection protection
    if (/^[=+\-@]/.test(s)) {
      s = `'${s}`;
    }
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [headers.join(',')];
  for (const r of rows) {
    lines.push(headers.map((h) => esc(r[h])).join(','));
  }
  return lines.join('\r\n');
}

export async function roundRobinAssign(
  client: DbClient,
  orgId: string,
  teamId: string
): Promise<string | null> {
  // Only active eligible sales_rep members of the team
  const repsRes = await client.query<{ id: string }>(
    `SELECT u.id
     FROM team_members tm
     JOIN users u ON u.id = tm.user_id AND u.org_id = tm.org_id
     WHERE tm.org_id = $1 AND tm.team_id = $2
       AND u.role = 'sales_rep' AND u.status = 'active' AND u.archived_at IS NULL
     ORDER BY u.id ASC`,
    [orgId, teamId]
  );
  if (repsRes.rows.length === 0) return null;

  await client.query(
    `INSERT INTO assignment_pointers (org_id, team_id, last_user_idx)
     VALUES ($1, $2, -1) ON CONFLICT (org_id, team_id) DO NOTHING`,
    [orgId, teamId]
  );

  // Atomic pessimistic UPDATE ... RETURNING on assignment_pointers
  const curRes = await client.query<{ last_user_idx: number }>(
    `UPDATE assignment_pointers
     SET last_user_idx = (last_user_idx + 1) % $3,
         updated_at = now()
     WHERE org_id = $1 AND team_id = $2
     RETURNING last_user_idx`,
    [orgId, teamId, repsRes.rows.length]
  );

  const idx = curRes.rows[0].last_user_idx;
  const chosenId = repsRes.rows[idx].id;
  await client.query(
    `UPDATE assignment_pointers SET last_user_id = $1 WHERE org_id = $2 AND team_id = $3`,
    [chosenId, orgId, teamId]
  );
  return chosenId;
}
