import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { config } from '../config.js';
import { withOrgTransaction } from '../db/pool.js';
import { sha256Hex } from '../lib/crypto.js';
import { AppError } from '../lib/errors.js';
import { toCsv } from '../lib/crmHelpers.js';
import { recordSensitiveAccess } from '../lib/fieldPolicy.js';
import { importLimiter, type AuthedRequest } from '../middleware/auth.js';
import { idempotencyMiddleware } from '../middleware/idempotency.js';
import { enqueueImportCommitJob } from '../services/queue.js';

export const importsRouter = Router();
const MAX_CSV_BYTES = 5 * 1024 * 1024;
const MAX_CSV_ROWS = 20000;

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_CSV_BYTES },
});

function decodeUtf8Strict(buf: Buffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    throw new AppError(400, 'INVALID_UTF8', 'CSV file must be valid UTF-8 encoded');
  }
}

function splitCsvHeader(csvText: string): string[] {
  const firstLine = csvText.split(/\r?\n/)[0] || '';
  return firstLine.split(',').map((h) => h.trim().replace(/^"|"$/g, '')).filter(Boolean);
}

function countNonEmptyDataRows(csvText: string): number {
  const lines = csvText.split(/\r?\n/).filter((l) => l.trim().length > 0);
  return Math.max(0, lines.length - 1);
}

importsRouter.get('/', async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const rows = await withOrgTransaction(user.orgId, async (c) => {
      const r = await c.query(
        `SELECT id, entity_type, filename, duplicate_mode, status, total_rows, summary, created_at, updated_at
         FROM imports WHERE org_id = $1 ORDER BY created_at DESC LIMIT 50`,
        [user.orgId]
      );
      return r.rows;
    });
    res.json({ items: rows });
  } catch (err) {
    next(err);
  }
});

importsRouter.post(
  '/upload',
  importLimiter,
  upload.single('file'),
  async (req: AuthedRequest, res, next) => {
    try {
      const user = req.user!;
      let filename = 'upload.csv';
      let csvText = '';
      let rawBytes: Buffer;
      let entityType: 'lead' | 'contact' | 'company' = 'lead';
      let duplicateMode: 'SKIP' | 'UPDATE_EMPTY' = 'SKIP';

      if (req.file) {
        filename = req.file.originalname || 'upload.csv';
        csvText = decodeUtf8Strict(req.file.buffer);
        rawBytes = req.file.buffer;
        if (typeof req.body?.entityType === 'string' && ['lead', 'contact', 'company'].includes(req.body.entityType)) {
          entityType = req.body.entityType;
        }
        if (req.body?.duplicateMode === 'UPDATE_EMPTY') duplicateMode = 'UPDATE_EMPTY';
      } else {
        const body = z.object({
          filename: z.string().min(1).max(200).default('leads.csv'),
          csvText: z.string().min(1),
          entityType: z.enum(['lead', 'contact', 'company']).default('lead'),
          duplicateMode: z.enum(['SKIP', 'UPDATE_EMPTY']).default('SKIP'),
        }).parse(req.body);
        rawBytes = Buffer.from(body.csvText, 'utf8');
        if (rawBytes.byteLength > MAX_CSV_BYTES) {
          throw new AppError(413, 'FILE_TOO_LARGE', 'CSV exceeds 5 MB limit');
        }
        filename = body.filename;
        csvText = body.csvText;
        entityType = body.entityType;
        duplicateMode = body.duplicateMode;
      }

      const headers = splitCsvHeader(csvText);
      if (headers.length === 0) {
        throw new AppError(400, 'EMPTY_CSV', 'CSV header row is missing');
      }
      const dataRowCount = countNonEmptyDataRows(csvText);
      if (dataRowCount > MAX_CSV_ROWS) {
        throw new AppError(400, 'TOO_MANY_ROWS', `CSV exceeds maximum of ${MAX_CSV_ROWS} rows`);
      }

      const fileHash = sha256Hex(csvText);

      const created = await withOrgTransaction(user.orgId, async (c) => {
        const existing = await c.query<{ id: string }>(
          `SELECT i.id FROM imports i
           JOIN import_files f ON f.id = i.file_id AND f.org_id = i.org_id
           WHERE i.org_id = $1 AND f.file_hash = $2 LIMIT 1`,
          [user.orgId, fileHash]
        );
        if (existing.rows.length > 0) {
          throw new AppError(409, 'DUPLICATE_IMPORT_FILE', 'This CSV file hash was already uploaded', {
            existingImportId: existing.rows[0].id,
          });
        }

        const fileIns = await c.query<{ id: string }>(
          `INSERT INTO import_files (org_id, filename, file_hash, content_bytes, size_bytes, row_count)
           VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
          [user.orgId, filename, fileHash, rawBytes, rawBytes.byteLength, dataRowCount]
        );

        const ins = await c.query(
          `INSERT INTO imports (org_id, file_id, created_by, entity_type, filename, file_hash, duplicate_mode, status, total_rows, summary)
           VALUES ($1, $2, $3, $4, $5, $6, $7, 'uploaded', $8, $9::jsonb)
           RETURNING id, entity_type, filename, duplicate_mode, status, total_rows, created_at`,
          [
            user.orgId,
            fileIns.rows[0].id,
            user.id,
            entityType,
            filename,
            fileHash,
            duplicateMode,
            dataRowCount,
            JSON.stringify({ headers }),
          ]
        );
        return ins.rows[0];
      });

      res.status(201).json({ import: created, headers });
    } catch (err) {
      next(err);
    }
  }
);

importsRouter.post('/:id/map', async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const importId = String(req.params.id);
    const body = z.object({
      columnMapping: z.record(z.string()),
      duplicateMode: z.enum(['SKIP', 'UPDATE_EMPTY']).optional(),
    }).parse(req.body);

    const updated = await withOrgTransaction(user.orgId, async (c) => {
      const r = await c.query(
        `UPDATE imports
         SET column_mapping = $1::jsonb,
             duplicate_mode = COALESCE($2, duplicate_mode),
             status = 'mapped',
             updated_at = now()
         WHERE id = $3 AND org_id = $4 AND status IN ('uploaded', 'mapped', 'dry_run')
         RETURNING id, status, duplicate_mode, column_mapping`,
        [JSON.stringify(body.columnMapping), body.duplicateMode ?? null, importId, user.orgId]
      );
      if (r.rows.length === 0) throw new AppError(404, 'NOT_FOUND', 'Import not found or already committed');
      return r.rows[0];
    });
    res.json({ import: updated });
  } catch (err) {
    next(err);
  }
});

importsRouter.post('/:id/dry-run', async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const importId = String(req.params.id);
    const imp = await withOrgTransaction(user.orgId, async (c) => {
      const r = await c.query<{
        id: string;
        column_mapping: Record<string, string>;
        summary: any;
        content_bytes: Buffer;
      }>(
        `SELECT i.id, i.column_mapping, i.summary, f.content_bytes
         FROM imports i
         JOIN import_files f ON f.id = i.file_id AND f.org_id = i.org_id
         WHERE i.id = $1 AND i.org_id = $2`,
        [importId, user.orgId]
      );
      if (r.rows.length === 0) throw new AppError(404, 'NOT_FOUND', 'Import not found');
      return r.rows[0];
    });

    const csvText = decodeUtf8Strict(Buffer.from(imp.content_bytes));
    const pyResp = await fetch(`${config.pyServiceUrl}/v1/leads/parse-csv`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Service-Token': config.serviceToken,
      },
      body: JSON.stringify({
        csv_text: csvText,
        column_mapping: imp.column_mapping || {},
        default_region: 'US',
      }),
    });
    if (!pyResp.ok) throw new AppError(502, 'PY_UNAVAILABLE', 'Intelligence CSV parser unavailable');
    const parsedReport: any = await pyResp.json();

    await withOrgTransaction(user.orgId, async (c) => {
      await c.query(`DELETE FROM import_rows WHERE import_id = $1 AND org_id = $2`, [imp.id, user.orgId]);

      for (const vr of parsedReport.valid_rows || []) {
        await c.query(
          `INSERT INTO import_rows (org_id, import_id, row_no, raw_data, normalized_data, status)
           VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, 'pending')
           ON CONFLICT (import_id, row_no) DO NOTHING`,
          [user.orgId, imp.id, vr.row_no, JSON.stringify(vr.raw_data), JSON.stringify(vr)]
        );
      }
      for (const errRow of parsedReport.errors || []) {
        const isInFileDup = errRow.code === 'DUPLICATE_IN_FILE';
        await c.query(
          `INSERT INTO import_rows (org_id, import_id, row_no, raw_data, status, error_code, error_message)
           VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7)
           ON CONFLICT (import_id, row_no)
           DO UPDATE SET error_code = COALESCE(import_rows.error_code, EXCLUDED.error_code),
                         error_message = COALESCE(import_rows.error_message || '; ', '') || EXCLUDED.error_message`,
          [
            user.orgId,
            imp.id,
            errRow.row_no,
            JSON.stringify(errRow.raw_data || {}),
            isInFileDup ? 'duplicate' : 'failed',
            errRow.code || 'VALIDATION_ERROR',
            `${errRow.field}: ${errRow.message}`,
          ]
        );
      }

      await c.query(
        `UPDATE imports SET status = 'dry_run', total_rows = $1, summary = $2::jsonb, updated_at = now()
         WHERE id = $3 AND org_id = $4`,
        [
          parsedReport.total_rows,
          JSON.stringify({
            headers: imp.summary?.headers || [],
            validCount: parsedReport.valid_count,
            errorCount: parsedReport.error_count,
            assumptions: parsedReport.assumptions,
            inputHash: parsedReport.input_hash,
          }),
          imp.id,
          user.orgId,
        ]
      );
    });

    res.json({
      importId: imp.id,
      totalRows: parsedReport.total_rows,
      validCount: parsedReport.valid_count,
      errorCount: parsedReport.error_count,
      errors: parsedReport.errors,
      preview: (parsedReport.valid_rows || []).slice(0, 10),
    });
  } catch (err) {
    next(err);
  }
});

importsRouter.post('/:id/commit', idempotencyMiddleware(true), async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const importId = String(req.params.id);
    const duplicateMode = z.object({ duplicateMode: z.enum(['SKIP', 'UPDATE_EMPTY']).optional() }).parse(req.body || {}).duplicateMode;

    const claimed = await withOrgTransaction(user.orgId, async (c) => {
      const upd = await c.query(
        `UPDATE imports
         SET status = 'committing',
             duplicate_mode = COALESCE($1, duplicate_mode),
             updated_at = now()
         WHERE id = $2 AND org_id = $3 AND status IN ('dry_run', 'mapped')
         RETURNING id, status`,
        [duplicateMode ?? null, importId, user.orgId]
      );
      if (upd.rows.length > 0) {
        await recordSensitiveAccess(c, user, 'import', importId, 'import_commit', ['email', 'phone', 'name'], req.requestId);
        return { alreadyCommitted: false, row: upd.rows[0] };
      }

      const existing = await c.query(
        `SELECT id, status, summary FROM imports WHERE id = $1 AND org_id = $2`,
        [importId, user.orgId]
      );
      if (existing.rows.length === 0) throw new AppError(404, 'NOT_FOUND', 'Import not found');
      return { alreadyCommitted: true, row: existing.rows[0] };
    });

    if (claimed.alreadyCommitted) {
      throw new AppError(409, 'IMPORT_ALREADY_COMMITTED', `Import is already in status '${claimed.row.status}'`, {
        import: claimed.row,
      });
    }

    await enqueueImportCommitJob(user.orgId, importId, user.id);

    const finalState = await withOrgTransaction(user.orgId, async (c) => {
      const r = await c.query(
        `SELECT id, entity_type, filename, duplicate_mode, status, total_rows, summary, updated_at
         FROM imports WHERE id = $1 AND org_id = $2`,
        [importId, user.orgId]
      );
      return r.rows[0];
    });

    res.json({ import: finalState });
  } catch (err) {
    next(err);
  }
});

importsRouter.get('/:id', async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const importId = String(req.params.id);
    const data = await withOrgTransaction(user.orgId, async (c) => {
      const r = await c.query(
        `SELECT id, entity_type, filename, duplicate_mode, status, total_rows, column_mapping, summary, created_at, updated_at
         FROM imports WHERE id = $1 AND org_id = $2`,
        [importId, user.orgId]
      );
      if (r.rows.length === 0) throw new AppError(404, 'NOT_FOUND', 'Import not found');
      const rows = await c.query(
        `SELECT row_no, status, error_code, error_message, created_record_id, raw_data
         FROM import_rows WHERE import_id = $1 AND org_id = $2 ORDER BY row_no ASC LIMIT 200`,
        [importId, user.orgId]
      );
      return { import: r.rows[0], rows: rows.rows };
    });
    res.json(data);
  } catch (err) {
    next(err);
  }
});

importsRouter.get('/:id/errors.csv', async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const importId = String(req.params.id);
    const csv = await withOrgTransaction(user.orgId, async (c) => {
      const exists = await c.query(`SELECT id FROM imports WHERE id = $1 AND org_id = $2`, [importId, user.orgId]);
      if (exists.rows.length === 0) throw new AppError(404, 'NOT_FOUND', 'Import not found');
      const r = await c.query(
        `SELECT row_no, status, COALESCE(error_code, '') AS error_code, COALESCE(error_message, '') AS error_message, raw_data::text AS raw_data
         FROM import_rows
         WHERE import_id = $1 AND org_id = $2 AND status IN ('failed', 'duplicate', 'skipped')
         ORDER BY row_no ASC`,
        [importId, user.orgId]
      );
      return toCsv(['row_no', 'status', 'error_code', 'error_message', 'raw_data'], r.rows);
    });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="import-${importId}-errors.csv"`);
    res.send(csv);
  } catch (err) {
    next(err);
  }
});
