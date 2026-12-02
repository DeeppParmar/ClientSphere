import type { NextFunction, Response } from 'express';
import { withOrgTransaction } from '../db/pool.js';
import { sha256Hex } from '../lib/crypto.js';
import { AppError } from '../lib/errors.js';
import type { AuthedRequest } from '../middleware/auth.js';

export function idempotencyMiddleware(required = false) {
  return async (req: AuthedRequest, res: Response, next: NextFunction): Promise<void> => {
    const key = req.header('Idempotency-Key')?.trim();
    if (!key) {
      if (required) {
        next(new AppError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key header is required for this operation'));
        return;
      }
      next();
      return;
    }

    const user = req.user;
    if (!user) {
      next();
      return;
    }

    const reqHash = sha256Hex(JSON.stringify(req.body || {}));
    const routePath = req.originalUrl.split('?')[0];

    try {
      const cached = await withOrgTransaction(user.orgId, async (c) => {
        const r = await c.query<{ request_hash: string; response_status: number; response_body: any }>(
          `SELECT request_hash, response_status, response_body
           FROM idempotency_keys
           WHERE org_id = $1 AND idempotency_key = $2 AND method = $3 AND path = $4 AND expires_at > now()`,
          [user.orgId, key, req.method, routePath]
        );
        return r.rows[0] || null;
      });

      if (cached) {
        if (cached.request_hash !== reqHash) {
          next(new AppError(409, 'IDEMPOTENCY_MISMATCH', 'Idempotency-Key reused with a different request payload'));
          return;
        }
        res.status(cached.response_status).json(cached.response_body);
        return;
      }

      const origJson = res.json.bind(res);
      res.json = ((body: any) => {
        if (res.statusCode >= 200 && res.statusCode < 300) {
          withOrgTransaction(user.orgId, (c) =>
            c.query(
              `INSERT INTO idempotency_keys (org_id, idempotency_key, method, path, request_hash, response_status, response_body, expires_at)
               VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, now() + interval '24 hours')
               ON CONFLICT (org_id, idempotency_key, method, path) DO NOTHING`,
              [user.orgId, key, req.method, routePath, reqHash, res.statusCode, JSON.stringify(body)]
            )
          ).catch(() => undefined);
        }
        return origJson(body);
      }) as typeof res.json;

      next();
    } catch (err) {
      next(err);
    }
  };
}
