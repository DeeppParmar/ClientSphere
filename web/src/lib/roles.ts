import type { SessionUser } from './api';

export type CrmRole = SessionUser['role'];

export const ROLE_META: Record<
  CrmRole,
  { label: string; shortLabel: string; summary: string }
> = {
  sales_rep: {
    label: 'Sales Representative',
    shortLabel: 'Sales Rep',
    summary: 'Manages own and team leads, contacts, accounts, and active deals.',
  },
  sales_manager: {
    label: 'Sales Manager',
    shortLabel: 'Sales Manager',
    summary: 'Reviews team revenue forecasts, reassigns owners, and reopens closed deals.',
  },
  marketing_user: {
    label: 'Marketing Specialist',
    shortLabel: 'Marketing',
    summary: 'Imports leads, updates contacts and accounts. Private deal pricing stays hidden.',
  },
  support_user: {
    label: 'Customer Support',
    shortLabel: 'Support',
    summary: 'Views contacts and accounts, and logs customer calls or notes.',
  },
  crm_admin: {
    label: 'Workspace Admin',
    shortLabel: 'Admin',
    summary: 'Manages team members, workflows, integrations, and audit history.',
  },
};

export function roleLabel(role?: string, short = false): string {
  if (!role) return 'Member';
  const meta = ROLE_META[role as CrmRole];
  if (!meta) return role.replace(/_/g, ' ');
  return short ? meta.shortLabel : meta.label;
}

export function roleSummary(role?: string): string {
  if (!role) return '';
  return ROLE_META[role as CrmRole]?.summary || '';
}

const INTEGRATION_LABELS: Record<string, { name: string; note: string }> = {
  email_mailpit: { name: 'Email Sandbox', note: 'Mailpit outbound & meeting invites' },
  calendar_ics: { name: 'Calendar Invites', note: 'Standard .ics meeting invitations' },
  telephony_mock: { name: 'Phone Calls (Mock)', note: 'Simulated call logging & webhooks' },
  lead_capture: { name: 'Web Lead Forms', note: 'API-key external capture endpoint' },
  webhook_outbound: { name: 'Partner Webhooks', note: 'Signed outbound workflow alerts' },
};

export function integrationLabel(key?: string): { name: string; note: string } {
  if (!key) return { name: 'Integration', note: '' };
  return INTEGRATION_LABELS[key] || { name: key.replace(/_/g, ' '), note: '' };
}

export function formatShortPeriod(period: string): string {
  if (/^\d{4}-\d{2}$/.test(period)) {
    const [y, m] = period.split('-').map(Number);
    return new Date(y, m - 1, 1).toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
  }
  return period;
}

export const ROUTE_ACCESS: Array<{ prefix: string; roles: CrmRole[] }> = [
  { prefix: '/settings', roles: ['crm_admin'] },
  { prefix: '/automations', roles: ['sales_rep', 'sales_manager', 'crm_admin'] },
  { prefix: '/pipeline', roles: ['sales_rep', 'sales_manager'] },
  { prefix: '/opportunities', roles: ['sales_rep', 'sales_manager'] },
  { prefix: '/leads', roles: ['sales_rep', 'sales_manager', 'marketing_user'] },
  { prefix: '/imports', roles: ['sales_rep', 'sales_manager', 'marketing_user'] },
  { prefix: '/contacts', roles: ['sales_rep', 'sales_manager', 'marketing_user', 'support_user'] },
  { prefix: '/companies', roles: ['sales_rep', 'sales_manager', 'marketing_user', 'support_user'] },
  { prefix: '/activities', roles: ['sales_rep', 'sales_manager', 'marketing_user', 'support_user'] },
  { prefix: '/', roles: ['sales_rep', 'sales_manager', 'marketing_user', 'support_user', 'crm_admin'] },
];

export function isRouteAllowed(pathname: string, role?: CrmRole | null): boolean {
  if (!role) return false;
  const clean = pathname.split('?')[0].replace(/\/+$/, '') || '/';
  const match = ROUTE_ACCESS.find((r) =>
    r.prefix === '/' ? clean === '/' : clean === r.prefix || clean.startsWith(`${r.prefix}/`)
  );
  if (!match) return false;
  return match.roles.includes(role);
}
