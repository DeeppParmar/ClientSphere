import type { NextFunction, Response } from 'express';
import { AppError } from './errors.js';
import type { AuthedRequest, UserRole } from '../middleware/auth.js';

export type HttpMethod = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

export interface RoutePolicy {
  method: HttpMethod;
  pathPattern: string;
  module: string;
  roles: UserRole[] | 'PUBLIC';
}

const ALL_CRM_ROLES: UserRole[] = ['sales_rep', 'sales_manager', 'marketing_user', 'support_user', 'crm_admin'];
const SALES_AND_MKT: UserRole[] = ['sales_rep', 'sales_manager', 'marketing_user'];
const SALES_ONLY: UserRole[] = ['sales_rep', 'sales_manager'];
const SALES_MKT_SUP: UserRole[] = ['sales_rep', 'sales_manager', 'marketing_user', 'support_user'];

export const ROUTE_REGISTRY: RoutePolicy[] = [
  // Auth
  { method: 'POST', pathPattern: '/auth/login', module: 'auth', roles: 'PUBLIC' },
  { method: 'POST', pathPattern: '/auth/refresh', module: 'auth', roles: 'PUBLIC' },
  { method: 'POST', pathPattern: '/auth/logout', module: 'auth', roles: 'PUBLIC' },
  { method: 'GET', pathPattern: '/auth/me', module: 'auth', roles: ALL_CRM_ROLES },

  // Public integration endpoints (protected by API key / HMAC)
  { method: 'POST', pathPattern: '/capture/leads', module: 'capture', roles: 'PUBLIC' },
  { method: 'POST', pathPattern: '/webhooks/telephony', module: 'webhooks', roles: 'PUBLIC' },

  // Leads (support_user excluded; crm_admin has no hidden CRM record access)
  { method: 'GET', pathPattern: '/leads', module: 'leads', roles: SALES_AND_MKT },
  { method: 'GET', pathPattern: '/leads/export', module: 'leads', roles: SALES_AND_MKT },
  { method: 'POST', pathPattern: '/leads', module: 'leads', roles: SALES_AND_MKT },
  { method: 'GET', pathPattern: '/leads/:id', module: 'leads', roles: SALES_AND_MKT },
  { method: 'PATCH', pathPattern: '/leads/:id', module: 'leads', roles: SALES_AND_MKT },
  { method: 'DELETE', pathPattern: '/leads/:id', module: 'leads', roles: SALES_AND_MKT },
  { method: 'POST', pathPattern: '/leads/:id/unarchive', module: 'leads', roles: SALES_AND_MKT },
  { method: 'POST', pathPattern: '/leads/:id/convert', module: 'leads', roles: SALES_ONLY },
  { method: 'GET', pathPattern: '/leads/:id/duplicates', module: 'leads', roles: SALES_AND_MKT },

  // Contacts
  { method: 'GET', pathPattern: '/contacts', module: 'contacts', roles: SALES_MKT_SUP },
  { method: 'GET', pathPattern: '/contacts/export', module: 'contacts', roles: SALES_MKT_SUP },
  { method: 'POST', pathPattern: '/contacts', module: 'contacts', roles: SALES_MKT_SUP },
  { method: 'GET', pathPattern: '/contacts/:id', module: 'contacts', roles: SALES_MKT_SUP },
  { method: 'PATCH', pathPattern: '/contacts/:id', module: 'contacts', roles: SALES_MKT_SUP },
  { method: 'DELETE', pathPattern: '/contacts/:id', module: 'contacts', roles: SALES_MKT_SUP },
  { method: 'POST', pathPattern: '/contacts/:id/unarchive', module: 'contacts', roles: SALES_MKT_SUP },
  { method: 'GET', pathPattern: '/contacts/:id/duplicates', module: 'contacts', roles: SALES_MKT_SUP },
  { method: 'POST', pathPattern: '/contacts/:id/companies', module: 'relationships', roles: SALES_AND_MKT },
  { method: 'PATCH', pathPattern: '/contacts/:id/companies/:companyId/primary', module: 'relationships', roles: SALES_AND_MKT },
  { method: 'DELETE', pathPattern: '/contacts/:id/companies/:companyId', module: 'relationships', roles: SALES_AND_MKT },
  { method: 'POST', pathPattern: '/contacts/:id/merge', module: 'contacts', roles: SALES_ONLY },

  // Companies
  { method: 'GET', pathPattern: '/companies', module: 'companies', roles: SALES_MKT_SUP },
  { method: 'GET', pathPattern: '/companies/export', module: 'companies', roles: SALES_MKT_SUP },
  { method: 'POST', pathPattern: '/companies', module: 'companies', roles: SALES_MKT_SUP },
  { method: 'GET', pathPattern: '/companies/:id', module: 'companies', roles: SALES_MKT_SUP },
  { method: 'PATCH', pathPattern: '/companies/:id', module: 'companies', roles: SALES_MKT_SUP },
  { method: 'DELETE', pathPattern: '/companies/:id', module: 'companies', roles: SALES_MKT_SUP },
  { method: 'POST', pathPattern: '/companies/:id/unarchive', module: 'companies', roles: SALES_MKT_SUP },

  // Opportunities & Pipelines (sales_rep & sales_manager only)
  { method: 'GET', pathPattern: '/opportunities', module: 'opportunities', roles: SALES_ONLY },
  { method: 'GET', pathPattern: '/opportunities/kanban', module: 'opportunities', roles: SALES_ONLY },
  { method: 'GET', pathPattern: '/opportunities/export', module: 'opportunities', roles: SALES_ONLY },
  { method: 'POST', pathPattern: '/opportunities', module: 'opportunities', roles: SALES_ONLY },
  { method: 'GET', pathPattern: '/opportunities/:id', module: 'opportunities', roles: SALES_ONLY },
  { method: 'PATCH', pathPattern: '/opportunities/:id', module: 'opportunities', roles: SALES_ONLY },
  { method: 'DELETE', pathPattern: '/opportunities/:id', module: 'opportunities', roles: SALES_ONLY },
  { method: 'POST', pathPattern: '/opportunities/:id/stage', module: 'opportunities', roles: SALES_ONLY },
  { method: 'POST', pathPattern: '/opportunities/:id/collaborators', module: 'opportunities', roles: SALES_ONLY },
  { method: 'DELETE', pathPattern: '/opportunities/:id/collaborators/:userId', module: 'opportunities', roles: SALES_ONLY },
  { method: 'POST', pathPattern: '/opportunities/:id/contacts', module: 'relationships', roles: SALES_ONLY },
  { method: 'GET', pathPattern: '/pipelines', module: 'pipelines', roles: [...SALES_ONLY, 'crm_admin'] },

  // Activities & Tasks
  { method: 'GET', pathPattern: '/activities', module: 'activities', roles: SALES_MKT_SUP },
  { method: 'POST', pathPattern: '/activities', module: 'activities', roles: SALES_MKT_SUP },
  { method: 'PATCH', pathPattern: '/activities/:id', module: 'activities', roles: SALES_MKT_SUP },
  { method: 'POST', pathPattern: '/activities/:id/cancel', module: 'activities', roles: SALES_MKT_SUP },

  // Imports (support_user excluded)
  { method: 'GET', pathPattern: '/imports', module: 'imports', roles: SALES_AND_MKT },
  { method: 'POST', pathPattern: '/imports/upload', module: 'imports', roles: SALES_AND_MKT },
  { method: 'POST', pathPattern: '/imports/:id/map', module: 'imports', roles: SALES_AND_MKT },
  { method: 'POST', pathPattern: '/imports/:id/dry-run', module: 'imports', roles: SALES_AND_MKT },
  { method: 'POST', pathPattern: '/imports/:id/commit', module: 'imports', roles: SALES_AND_MKT },
  { method: 'GET', pathPattern: '/imports/:id', module: 'imports', roles: SALES_AND_MKT },
  { method: 'GET', pathPattern: '/imports/:id/errors.csv', module: 'imports', roles: SALES_AND_MKT },

  // Automation (crm_admin + sales_manager manage; sales_rep can view runs)
  { method: 'GET', pathPattern: '/automations', module: 'automation', roles: ['crm_admin', 'sales_manager', 'sales_rep'] },
  { method: 'POST', pathPattern: '/automations', module: 'automation', roles: ['crm_admin', 'sales_manager'] },
  { method: 'PATCH', pathPattern: '/automations/:id', module: 'automation', roles: ['crm_admin', 'sales_manager'] },
  { method: 'GET', pathPattern: '/automations/runs', module: 'automation', roles: ['crm_admin', 'sales_manager', 'sales_rep'] },
  { method: 'GET', pathPattern: '/automations/dead-letters', module: 'automation', roles: ['crm_admin', 'sales_manager'] },
  { method: 'POST', pathPattern: '/automations/steps/:stepId/replay', module: 'automation', roles: ['crm_admin', 'sales_manager'] },
  { method: 'POST', pathPattern: '/automations/process-outbox', module: 'automation', roles: ['crm_admin', 'sales_manager', 'sales_rep'] },

  // Integrations (admin config)
  { method: 'GET', pathPattern: '/integrations', module: 'integrations', roles: ['crm_admin', 'sales_manager'] },
  { method: 'PUT', pathPattern: '/integrations/:provider', module: 'integrations', roles: ['crm_admin'] },
  { method: 'POST', pathPattern: '/integrations/lead-capture-keys', module: 'integrations', roles: ['crm_admin'] },
  { method: 'DELETE', pathPattern: '/integrations/lead-capture-keys/:id', module: 'integrations', roles: ['crm_admin'] },
  { method: 'POST', pathPattern: '/integrations/telephony/call', module: 'integrations', roles: SALES_MKT_SUP },

  // Search, Dashboard & Consents
  { method: 'GET', pathPattern: '/search', module: 'search', roles: ALL_CRM_ROLES },
  { method: 'GET', pathPattern: '/dashboard', module: 'analytics', roles: SALES_ONLY },
  { method: 'POST', pathPattern: '/consents', module: 'consents', roles: SALES_MKT_SUP },

  // Admin: Users, Teams, Policies, Custom Fields, Audit
  { method: 'GET', pathPattern: '/users', module: 'users', roles: ALL_CRM_ROLES },
  { method: 'POST', pathPattern: '/users', module: 'users', roles: ['crm_admin'] },
  { method: 'PATCH', pathPattern: '/users/:id', module: 'users', roles: ['crm_admin'] },
  { method: 'GET', pathPattern: '/teams', module: 'teams', roles: ALL_CRM_ROLES },
  { method: 'POST', pathPattern: '/teams', module: 'teams', roles: ['crm_admin'] },
  { method: 'GET', pathPattern: '/field-policies', module: 'audit', roles: ['crm_admin', 'sales_manager'] },
  { method: 'PUT', pathPattern: '/field-policies', module: 'audit', roles: ['crm_admin'] },
  { method: 'GET', pathPattern: '/custom-fields', module: 'custom_fields', roles: ALL_CRM_ROLES },
  { method: 'POST', pathPattern: '/custom-fields', module: 'custom_fields', roles: ['crm_admin'] },
  { method: 'GET', pathPattern: '/audit-logs', module: 'audit', roles: ['crm_admin'] },
  { method: 'GET', pathPattern: '/audit-access-logs', module: 'audit', roles: ['crm_admin'] },
];

function matchPattern(pattern: string, reqPath: string): boolean {
  const pSegs = pattern.split('/').filter(Boolean);
  const rSegs = reqPath.split('/').filter(Boolean);
  if (pSegs.length !== rSegs.length) return false;
  return pSegs.every((seg, i) => seg.startsWith(':') || seg === rSegs[i]);
}

export function findRoutePolicy(method: string, reqPath: string): RoutePolicy | null {
  const m = method.toUpperCase() as HttpMethod;
  const cleanPath = reqPath.split('?')[0].replace(/\/+$/, '') || '/';
  // Exact match first, then parameterized match
  const exact = ROUTE_REGISTRY.find((r) => r.method === m && r.pathPattern === cleanPath);
  if (exact) return exact;
  return ROUTE_REGISTRY.find((r) => r.method === m && matchPattern(r.pathPattern, cleanPath)) || null;
}

export function enforceRouteRegistry(req: AuthedRequest, _res: Response, next: NextFunction): void {
  const policy = findRoutePolicy(req.method, req.path);
  if (!policy) {
    next(new AppError(403, 'ROUTE_POLICY_MISSING', `Route ${req.method} ${req.path} is denied by default`));
    return;
  }
  if (policy.roles === 'PUBLIC') {
    next();
    return;
  }
  if (!req.user) {
    next(new AppError(401, 'UNAUTHORIZED', 'Authentication required'));
    return;
  }
  if (!policy.roles.includes(req.user.role)) {
    next(new AppError(403, 'FORBIDDEN', `Role ${req.user.role} cannot access module ${policy.module}`));
    return;
  }
  next();
}
