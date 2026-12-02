import crypto from 'node:crypto';
import { Router, type Response } from 'express';
import argon2 from 'argon2';
import { z } from 'zod';
import { config } from '../config.js';
import { withOrgTransaction, withTransaction, type DbClient } from '../db/pool.js';
import { AppError } from '../lib/errors.js';
import { sha256Hex } from '../lib/crypto.js';
import {
  loginLimiter,
  parseCookies,
  requireAuth,
  signAccessToken,
  type AuthedRequest,
  type AuthUser,
  type UserRole,
} from '../middleware/auth.js';

export const authRouter = Router();

const REFRESH_COOKIE = 'cs_refresh';
const failedLoginTracker = new Map<string, { count: number; lockedUntil: number }>();

const loginSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(6),
  orgSlug: z.string().optional(),
});

function generateRefreshToken(): { raw: string; hash: string } {
  const raw = crypto.randomBytes(32).toString('hex');
  return { raw, hash: sha256Hex(raw) };
}

function setRefreshCookie(res: Response, rawToken: string): void {
  res.cookie(REFRESH_COOKIE, rawToken, {
    httpOnly: true,
    secure: config.nodeEnv === 'production',
    sameSite: 'strict',
    path: '/api/v1/auth',
    maxAge: config.refreshTtlDays * 86400 * 1000,
  });
}

function clearRefreshCookie(res: Response): void {
  res.clearCookie(REFRESH_COOKIE, {
    httpOnly: true,
    secure: config.nodeEnv === 'production',
    sameSite: 'strict',
    path: '/api/v1/auth',
  });
}

async function loadUserTeams(c: DbClient, orgId: string, userId: string): Promise<{ teamIds: string[]; managedTeamIds: string[] }> {
  const r = await c.query<{ team_id: string; is_manager: boolean }>(
    `SELECT team_id, is_manager FROM team_members WHERE org_id = $1 AND user_id = $2`,
    [orgId, userId]
  );
  const teamIds = r.rows.map((x: any) => x.team_id);
  const managedTeamIds = r.rows.filter((x: any) => x.is_manager).map((x: any) => x.team_id);
  return { teamIds, managedTeamIds };
}

authRouter.post('/login', loginLimiter, async (req, res, next) => {
  try {
    const body = loginSchema.parse(req.body);
    const emailNorm = body.email.trim().toLowerCase();

    const lock = failedLoginTracker.get(emailNorm);
    if (lock && lock.lockedUntil > Date.now() && process.env.NODE_ENV !== 'test') {
      throw new AppError(429, 'ACCOUNT_LOCKED', 'Account temporarily locked after repeated failed logins');
    }

    const result = await withTransaction(async (c) => {
      await c.query("SELECT set_config('app.bypass_rls', 'on', true)");
      const userRes = await c.query<{
        id: string;
        org_id: string;
        email: string;
        password_hash: string;
        full_name: string;
        role: UserRole;
        status: string;
        org_name: string;
        org_slug: string;
        currency: string;
      }>(
        `SELECT u.id, u.org_id, u.email, u.password_hash, u.full_name, u.role, u.status,
                o.name AS org_name, o.slug AS org_slug, o.currency
         FROM users u
         JOIN organizations o ON o.id = u.org_id
         WHERE lower(u.email) = $1 AND u.archived_at IS NULL AND o.archived_at IS NULL
           AND ($2::text IS NULL OR o.slug = $2)
         LIMIT 2`,
        [emailNorm, body.orgSlug || null]
      );

      if (userRes.rows.length === 0) {
        throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
      }
      if (userRes.rows.length > 1) {
        throw new AppError(400, 'AMBIGUOUS_ORG', 'Multiple organizations match this email; specify orgSlug');
      }

      const row = userRes.rows[0];
      if (row.status !== 'active') {
        throw new AppError(403, 'USER_DISABLED', 'User account is disabled');
      }
      const ok = await argon2.verify(row.password_hash, body.password);
      if (!ok) {
        const prev = failedLoginTracker.get(emailNorm) || { count: 0, lockedUntil: 0 };
        const count = prev.count + 1;
        failedLoginTracker.set(emailNorm, {
          count,
          lockedUntil: count >= 5 ? Date.now() + 5 * 60 * 1000 : 0,
        });
        throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
      }
      failedLoginTracker.delete(emailNorm);

      const { teamIds, managedTeamIds } = await loadUserTeams(c, row.org_id, row.id);
      const { raw, hash } = generateRefreshToken();
      const familyId = crypto.randomUUID();
      const expiresAt = new Date(Date.now() + config.refreshTtlDays * 86400000).toISOString();

      await c.query(
        `INSERT INTO refresh_tokens (org_id, user_id, token_hash, family_id, expires_at)
         VALUES ($1, $2, $3, $4, $5)`,
        [row.org_id, row.id, hash, familyId, expiresAt]
      );

      const authUser: AuthUser = {
        id: row.id,
        orgId: row.org_id,
        role: row.role,
        teamIds,
        managedTeamIds,
        email: row.email,
        fullName: row.full_name,
      };

      return {
        accessToken: signAccessToken(authUser),
        refreshToken: raw,
        expiresIn: config.jwtExpiresIn,
        user: {
          ...authUser,
          orgName: row.org_name,
          orgSlug: row.org_slug,
          currency: row.currency,
        },
      };
    });

    setRefreshCookie(res, result.refreshToken);
    res.json({
      accessToken: result.accessToken,
      expiresIn: result.expiresIn,
      user: result.user,
    });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/refresh', async (req, res, next) => {
  try {
    if (!req.header('X-CSRF-Refresh')) {
      throw new AppError(403, 'CSRF_HEADER_REQUIRED', 'X-CSRF-Refresh header is required to rotate tokens');
    }

    const cookies = parseCookies(req.headers.cookie);
    const rawRefresh = cookies[REFRESH_COOKIE];
    if (!rawRefresh) {
      throw new AppError(401, 'MISSING_REFRESH_COOKIE', 'Refresh cookie missing');
    }
    const tokenHash = sha256Hex(rawRefresh);

    const rotated = await withTransaction(async (c) => {
      await c.query("SELECT set_config('app.bypass_rls', 'on', true)");
      const tokRes = await c.query<{
        id: string;
        org_id: string;
        user_id: string;
        family_id: string;
        expires_at: string;
        revoked_at: string | null;
      }>(
        `SELECT id, org_id, user_id, family_id, expires_at, revoked_at
         FROM refresh_tokens WHERE token_hash = $1 FOR UPDATE`,
        [tokenHash]
      );

      if (tokRes.rows.length === 0) {
        throw new AppError(401, 'INVALID_REFRESH', 'Invalid refresh token');
      }
      const existing = tokRes.rows[0];

      if (existing.revoked_at !== null) {
        return { reuseFamilyId: existing.family_id } as const;
      }

      if (new Date(existing.expires_at).getTime() <= Date.now()) {
        throw new AppError(401, 'REFRESH_EXPIRED', 'Refresh token expired');
      }

      const userRes = await c.query<{
        id: string;
        org_id: string;
        email: string;
        full_name: string;
        role: UserRole;
        status: string;
        org_name: string;
        org_slug: string;
        currency: string;
      }>(
        `SELECT u.id, u.org_id, u.email, u.full_name, u.role, u.status, o.name AS org_name, o.slug AS org_slug, o.currency
         FROM users u JOIN organizations o ON o.id = u.org_id
         WHERE u.id = $1 AND u.org_id = $2 AND u.archived_at IS NULL`,
        [existing.user_id, existing.org_id]
      );

      if (userRes.rows.length === 0 || userRes.rows[0].status !== 'active') {
        throw new AppError(401, 'USER_INACTIVE', 'User is disabled or inactive');
      }
      const u = userRes.rows[0];
      const { teamIds, managedTeamIds } = await loadUserTeams(c, u.org_id, u.id);
      const nextTok = generateRefreshToken();
      const newId = crypto.randomUUID();
      const expiresAt = new Date(Date.now() + config.refreshTtlDays * 86400000).toISOString();

      await c.query(
        `INSERT INTO refresh_tokens (id, org_id, user_id, token_hash, family_id, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [newId, u.org_id, u.id, nextTok.hash, existing.family_id, expiresAt]
      );
      await c.query(
        `UPDATE refresh_tokens SET revoked_at = now(), replaced_by_id = $1 WHERE id = $2`,
        [newId, existing.id]
      );

      const authUser: AuthUser = {
        id: u.id,
        orgId: u.org_id,
        role: u.role,
        teamIds,
        managedTeamIds,
        email: u.email,
        fullName: u.full_name,
      };

      return {
        reuseFamilyId: null as string | null,
        accessToken: signAccessToken(authUser),
        refreshToken: nextTok.raw,
        expiresIn: config.jwtExpiresIn,
        user: { ...authUser, orgName: u.org_name, orgSlug: u.org_slug, currency: u.currency },
      };
    });

    if (rotated.reuseFamilyId) {
      await withTransaction(async (c) => {
        await c.query("SELECT set_config('app.bypass_rls', 'on', true)");
        await c.query(
          `UPDATE refresh_tokens SET revoked_at = COALESCE(revoked_at, now()) WHERE family_id = $1`,
          [rotated.reuseFamilyId]
        );
      });
      clearRefreshCookie(res);
      throw new AppError(401, 'REFRESH_REUSE_DETECTED', 'Refresh token was already rotated or revoked');
    }

    setRefreshCookie(res, rotated.refreshToken!);
    res.json({
      accessToken: rotated.accessToken,
      expiresIn: rotated.expiresIn,
      user: rotated.user,
    });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/logout', async (req, res, next) => {
  try {
    const cookies = parseCookies(req.headers.cookie);
    const rawRefresh = cookies[REFRESH_COOKIE];
    if (rawRefresh) {
      const tokenHash = sha256Hex(rawRefresh);
      await withTransaction(async (c) => {
        await c.query("SELECT set_config('app.bypass_rls', 'on', true)");
        await c.query(
          `UPDATE refresh_tokens SET revoked_at = COALESCE(revoked_at, now()) WHERE token_hash = $1`,
          [tokenHash]
        );
      });
    }
    clearRefreshCookie(res);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

authRouter.get('/me', requireAuth, async (req: AuthedRequest, res, next) => {
  try {
    const user = req.user!;
    const data = await withOrgTransaction(user.orgId, async (c) => {
      const r = await c.query(
        `SELECT u.id, u.org_id, u.email, u.full_name, u.role, u.status, o.name AS org_name, o.slug AS org_slug, o.currency
         FROM users u
         JOIN organizations o ON o.id = u.org_id
         WHERE u.id = $1 AND u.org_id = $2`,
        [user.id, user.orgId]
      );
      const teams = await c.query(
        `SELECT tm.team_id, tm.is_manager, t.name FROM team_members tm JOIN teams t ON t.id = tm.team_id AND t.org_id = tm.org_id WHERE tm.user_id = $1 AND tm.org_id = $2`,
        [user.id, user.orgId]
      );
      return { ...r.rows[0], teams: teams.rows };
    });
    res.json({ user: data });
  } catch (err) {
    next(err);
  }
});
