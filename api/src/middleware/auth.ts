import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import rateLimit from 'express-rate-limit';
import { config } from '../config.js';
import { AppError } from '../lib/errors.js';

export type UserRole =
  | 'sales_rep'
  | 'sales_manager'
  | 'marketing_user'
  | 'support_user'
  | 'crm_admin';

export interface AuthUser {
  id: string;
  orgId: string;
  role: UserRole;
  teamIds: string[];
  managedTeamIds: string[];
  email: string;
  fullName: string;
}

export interface AuthedRequest extends Request {
  user?: AuthUser;
  requestId?: string;
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) {
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      out[k] = decodeURIComponent(v);
    }
  }
  return out;
}

export function signAccessToken(user: AuthUser): string {
  return jwt.sign(
    {
      sub: user.id,
      orgId: user.orgId,
      role: user.role,
      teamIds: user.teamIds,
      managedTeamIds: user.managedTeamIds,
      email: user.email,
      fullName: user.fullName,
    },
    config.jwtSecret,
    { expiresIn: config.jwtExpiresIn as jwt.SignOptions['expiresIn'] }
  );
}

export function extractAuthIfPresent(req: AuthedRequest, _res: Response, next: NextFunction): void {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    next();
    return;
  }
  const token = header.slice('Bearer '.length).trim();
  try {
    const payload = jwt.verify(token, config.jwtSecret) as {
      sub: string;
      orgId: string;
      role: UserRole;
      teamIds?: string[];
      managedTeamIds?: string[];
      email: string;
      fullName: string;
    };
    req.user = {
      id: payload.sub,
      orgId: payload.orgId,
      role: payload.role,
      teamIds: payload.teamIds || [],
      managedTeamIds: payload.managedTeamIds || [],
      email: payload.email,
      fullName: payload.fullName,
    };
    next();
  } catch {
    next(new AppError(401, 'TOKEN_INVALID', 'Access token expired or invalid'));
  }
}

export function requireAuth(req: AuthedRequest, _res: Response, next: NextFunction): void {
  if (!req.user) {
    extractAuthIfPresent(req, _res, () => {
      if (!req.user) {
        next(new AppError(401, 'UNAUTHORIZED', 'Missing or invalid Bearer token'));
        return;
      }
      next();
    });
    return;
  }
  next();
}

export function requireRole(...roles: UserRole[]) {
  return (req: AuthedRequest, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      next(new AppError(401, 'UNAUTHORIZED', 'Authentication required'));
      return;
    }
    if (!roles.includes(req.user.role)) {
      next(new AppError(403, 'FORBIDDEN', 'Insufficient role permissions'));
      return;
    }
    next();
  };
}

const isTest = process.env.NODE_ENV === 'test';

export const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: isTest ? 1000 : 30,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, _res, next) => next(new AppError(429, 'RATE_LIMITED', 'Too many login attempts')),
});

export const captureLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: isTest ? 1000 : 120,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, _res, next) => next(new AppError(429, 'RATE_LIMITED', 'Lead capture rate limit exceeded')),
});

export const importLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: isTest ? 1000 : 20,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, _res, next) => next(new AppError(429, 'RATE_LIMITED', 'Import rate limit exceeded')),
});

export const searchLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: isTest ? 1000 : 120,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (_req, _res, next) => next(new AppError(429, 'RATE_LIMITED', 'Search rate limit exceeded')),
});
