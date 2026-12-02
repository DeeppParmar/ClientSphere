import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { StatusChip, EmptyState, formatMoney, formatCompactMoney } from './StatusChip.js';
import { roleLabel, isRouteAllowed } from '../lib/roles.js';

const chipHtml = renderToStaticMarkup(React.createElement(StatusChip, { status: 'Closed Won' }));
assert.ok(chipHtml.includes('Closed Won'), 'StatusChip should render label');
assert.strictEqual(formatMoney('125000.50'), '$125,000.50');
assert.strictEqual(formatMoney('***'), '***');
assert.strictEqual(formatCompactMoney(125000), '$125k');
assert.strictEqual(roleLabel('crm_admin'), 'Workspace Admin');
assert.strictEqual(roleLabel('sales_rep', true), 'Sales Rep');

// Strict route/role guard verification
assert.strictEqual(isRouteAllowed('/settings', 'crm_admin'), true);
assert.strictEqual(isRouteAllowed('/settings', 'sales_rep'), false);
assert.strictEqual(isRouteAllowed('/settings', 'sales_manager'), false);
assert.strictEqual(isRouteAllowed('/settings', 'marketing_user'), false);
assert.strictEqual(isRouteAllowed('/settings', 'support_user'), false);
assert.strictEqual(isRouteAllowed('/leads', 'support_user'), false);
assert.strictEqual(isRouteAllowed('/leads', 'crm_admin'), false);
assert.strictEqual(isRouteAllowed('/pipeline', 'marketing_user'), false);
assert.strictEqual(isRouteAllowed('/opportunities/abc', 'marketing_user'), false);
assert.strictEqual(isRouteAllowed('/contacts', 'crm_admin'), false);
assert.strictEqual(isRouteAllowed('/contacts/123', 'support_user'), true);
assert.strictEqual(isRouteAllowed('/', 'crm_admin'), true);
assert.strictEqual(isRouteAllowed('/', 'support_user'), true);

const emptyHtml = renderToStaticMarkup(
  React.createElement(EmptyState, { message: 'No leads found.', actionLabel: 'Create Lead', onAction: () => {} })
);
assert.ok(emptyHtml.includes('No leads found.') && emptyHtml.includes('Create Lead'));
console.log('PASS: Web UI component & strict role-route checks passed');
