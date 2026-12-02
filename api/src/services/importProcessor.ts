import { withOrgTransaction } from '../db/pool.js';
import { enqueueOutbox, writeAuditLog } from '../lib/audit.js';
import { lastJobRunGauge } from '../lib/metrics.js';
import { normalizeEmail, normalizePhone } from '../lib/normalize.js';

const CHUNK_SIZE = 500;

export async function processImportCommit(
  orgId: string,
  importId: string,
  actorId: string
): Promise<{ created: number; updated: number; skipped: number; duplicate: number; failed: number }> {
  const impInfo = await withOrgTransaction(orgId, async (c) => {
    const impRes = await c.query<{ entity_type: string; duplicate_mode: 'SKIP' | 'UPDATE_EMPTY'; status: string; summary: any }>(
      `SELECT entity_type, duplicate_mode, status, summary FROM imports WHERE id = $1 AND org_id = $2`,
      [importId, orgId]
    );
    if (impRes.rows.length === 0) throw new Error('Import job not found');
    const row = impRes.rows[0];
    if (row.status === 'completed') return { alreadyDone: true as const, summary: row.summary };

    const runIns = await c.query<{ id: string }>(
      `INSERT INTO job_runs (org_id, job_name, status, details)
       VALUES ($1, 'import_commit', 'running', $2::jsonb) RETURNING id`,
      [orgId, JSON.stringify({ importId })]
    );
    return { alreadyDone: false as const, row, jobRunId: runIns.rows[0].id };
  });

  if (impInfo.alreadyDone) return impInfo.summary;
  const duplicateMode = impInfo.row.duplicate_mode || 'SKIP';

  const pendingRes = await withOrgTransaction(orgId, (c) =>
    c.query<{ id: string; row_no: number; normalized_data: any }>(
      `SELECT id, row_no, normalized_data FROM import_rows
       WHERE import_id = $1 AND org_id = $2 AND status = 'pending'
       ORDER BY row_no ASC`,
      [importId, orgId]
    )
  );

  const actorTeamRes = await withOrgTransaction(orgId, (c) =>
    c.query<{ team_id: string | null }>(
      `SELECT team_id FROM team_members WHERE user_id = $1 AND org_id = $2 ORDER BY team_id ASC LIMIT 1`,
      [actorId, orgId]
    )
  );
  const teamId = actorTeamRes.rows[0]?.team_id || null;

  try {
    for (let i = 0; i < pendingRes.rows.length; i += CHUNK_SIZE) {
      const chunk = pendingRes.rows.slice(i, i + CHUNK_SIZE);
      await withOrgTransaction(orgId, async (c) => {
        for (const row of chunk) {
          const d = row.normalized_data;
          if (!d) {
            await c.query(
              `UPDATE import_rows SET status = 'failed', error_code = 'MISSING_PAYLOAD', error_message = 'Missing normalized payload'
               WHERE id = $1 AND status = 'pending'`,
              [row.id]
            );
            continue;
          }
          const normEmail = normalizeEmail(d.normalized_email || d.email);
          const normPhone = normalizePhone(d.normalized_phone || d.phone);

          try {
            if (normEmail || normPhone) {
              const dup = await c.query<{ id: string }>(
                `SELECT id FROM leads
                 WHERE org_id = $1 AND archived_at IS NULL
                   AND (($2::text IS NOT NULL AND normalized_email = $2) OR ($3::text IS NOT NULL AND normalized_phone = $3))
                 LIMIT 1`,
                [orgId, normEmail, normPhone]
              );
              if (dup.rows.length > 0) {
                const existingId = dup.rows[0].id;
                if (duplicateMode === 'UPDATE_EMPTY') {
                  await c.query(
                    `UPDATE leads
                     SET email = COALESCE(email, $1),
                         normalized_email = COALESCE(normalized_email, $2),
                         phone = COALESCE(phone, $3),
                         normalized_phone = COALESCE(normalized_phone, $4),
                         company_name = COALESCE(company_name, $5),
                         job_title = COALESCE(job_title, $6),
                         version = version + 1,
                         updated_at = now()
                     WHERE id = $7 AND org_id = $8`,
                    [
                      d.email || null,
                      normEmail,
                      d.phone || null,
                      normPhone,
                      d.company_name || null,
                      d.job_title || null,
                      existingId,
                      orgId,
                    ]
                  );
                  await c.query(
                    `UPDATE import_rows SET status = 'updated', created_record_id = $1 WHERE id = $2 AND status = 'pending'`,
                    [existingId, row.id]
                  );
                } else {
                  await c.query(
                    `UPDATE import_rows
                     SET status = 'duplicate', error_code = 'DUPLICATE_RECORD',
                         error_message = 'Email or phone already exists', created_record_id = $1
                     WHERE id = $2 AND status = 'pending'`,
                    [existingId, row.id]
                  );
                }
                continue;
              }
            }

            await c.query('SAVEPOINT sp_import_row');
            const ins = await c.query<{ id: string }>(
              `INSERT INTO leads (
                 org_id, first_name, last_name, email, normalized_email, phone, normalized_phone,
                 company_name, job_title, source, owner_id, team_id
               )
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
              [
                orgId,
                d.first_name,
                d.last_name,
                d.email || null,
                normEmail,
                d.phone || null,
                normPhone,
                d.company_name || null,
                d.job_title || null,
                d.source || 'csv_import',
                actorId,
                teamId,
              ]
            );
            await c.query('RELEASE SAVEPOINT sp_import_row');
            await c.query(
              `UPDATE import_rows SET status = 'created', created_record_id = $1 WHERE id = $2 AND status = 'pending'`,
              [ins.rows[0].id, row.id]
            );
            await enqueueOutbox(c, {
              orgId,
              eventType: 'record_created',
              aggregateType: 'lead',
              aggregateId: ins.rows[0].id,
              payload: { record: { id: ins.rows[0].id, ...d, owner_id: actorId, team_id: teamId } },
            });
          } catch (err: any) {
            await c.query('ROLLBACK TO SAVEPOINT sp_import_row').catch(() => undefined);
            const isDup = err?.code === '23505';
            await c.query(
              `UPDATE import_rows SET status = $1, error_code = $2, error_message = $3 WHERE id = $4 AND status = 'pending'`,
              [
                isDup ? 'duplicate' : 'failed',
                isDup ? 'UNIQUE_CONFLICT' : 'INSERT_ERROR',
                err?.message || 'Insert failed',
                row.id,
              ]
            );
          }
        }
      });
    }

    const summary = await withOrgTransaction(orgId, async (c) => {
      const counts = await c.query<{ status: string; cnt: string }>(
        `SELECT status, count(*)::text AS cnt FROM import_rows WHERE import_id = $1 AND org_id = $2 GROUP BY status`,
        [importId, orgId]
      );
      const out = { created: 0, updated: 0, skipped: 0, duplicate: 0, failed: 0 };
      for (const row of counts.rows) {
        if (row.status in out) {
          (out as any)[row.status] = Number(row.cnt);
        }
      }
      await c.query(
        `UPDATE imports SET status = 'completed', summary = $1::jsonb, updated_at = now() WHERE id = $2 AND org_id = $3`,
        [JSON.stringify(out), importId, orgId]
      );
      await c.query(
        `UPDATE job_runs SET status = 'completed', details = $1::jsonb, finished_at = now() WHERE id = $2`,
        [JSON.stringify({ importId, ...out }), impInfo.jobRunId]
      );
      await writeAuditLog(c, {
        orgId,
        actorId,
        entityType: 'import',
        entityId: importId,
        action: 'commit_completed',
        afterData: out,
      });
      return out;
    });

    lastJobRunGauge.set({ job_name: 'import_commit' }, Math.floor(Date.now() / 1000));
    return summary;
  } catch (err: any) {
    await withOrgTransaction(orgId, (c) =>
      c.query(
        `UPDATE job_runs SET status = 'failed', error_message = $1, finished_at = now() WHERE id = $2`,
        [err?.message || 'Import commit failed', impInfo.jobRunId]
      )
    ).catch(() => undefined);
    throw err;
  }
}
