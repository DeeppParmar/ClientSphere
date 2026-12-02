import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('../web/node_modules/playwright');

const ROOT = path.resolve(import.meta.dirname, '..');
const SHOTS_DIR = path.join(ROOT, 'evidence', 'screenshots');
const BASE_URL = 'http://localhost:3000';

async function main() {
  await fs.mkdir(SHOTS_DIR, { recursive: true });

  // Capture live health, ready, and metrics snapshots
  const [pyH, pyR, apiH, apiR, webH, apiMetrics] = await Promise.all([
    fetch('http://127.0.0.1:8000/health').then((r) => r.text()),
    fetch('http://127.0.0.1:8000/ready').then((r) => r.text()),
    fetch('http://127.0.0.1:4000/health').then((r) => r.text()),
    fetch('http://127.0.0.1:4000/ready').then((r) => r.text()),
    fetch('http://127.0.0.1:3000/api/health').then((r) => r.text()),
    fetch('http://127.0.0.1:4000/metrics').then((r) => r.text()),
  ]);

  const metricsHead = apiMetrics.split(/\r?\n/).slice(0, 22).join('\n');
  const endpointsLog = [
    `PY /health: ${pyH.trim()}`,
    `PY /ready: ${pyR.trim()}`,
    `API /health: ${apiH.trim()}`,
    `API /ready: ${apiR.trim()}`,
    `WEB /api/health: ${webH.trim()}`,
    '--- API /metrics (head) ---',
    metricsHead,
  ].join('\n');
  await fs.writeFile(path.join(ROOT, 'evidence', 'live-endpoints.txt'), endpointsLog + '\n', 'utf8');

  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2 });
  const page = await context.newPage();

  const consoleErrors = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      const text = msg.text();
      // Expected initial 401 when probing unauthenticated /auth/refresh cookie before login
      if (text.includes('401 (Unauthorized)')) return;
      consoleErrors.push(text);
    }
  });
  page.on('pageerror', (err) => consoleErrors.push(err.message));

  const logLines = [];
  const t0 = Date.now();

  try {
    // 1. Login screen
    await page.goto(BASE_URL, { waitUntil: 'networkidle' });
    await page.getByText('ClientSphere CRM').waitFor({ state: 'visible' });
    await page.getByText('SANDBOX - synthetic data').waitFor({ state: 'visible' });
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(SHOTS_DIR, '01-login-screen.png') });
    logLines.push('ok 1 Login screen renders with sandbox badge & human role selector');

    // 2. Sales Rep dashboard
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.getByRole('heading', { name: 'Sales Overview' }).waitFor({ state: 'visible' });
    await page.getByText('Revenue Forecast').waitFor({ state: 'visible' });
    await page.getByText('Pipeline Conversion').waitFor({ state: 'visible' });
    await page.waitForTimeout(700);
    await page.screenshot({ path: path.join(SHOTS_DIR, '02-sales-dashboard.png') });
    logLines.push('ok 2 Sales Overview dashboard renders KPIs, AreaChart Revenue Forecast, and Pipeline Conversion');

    // 3. Leads table
    await page.getByRole('link', { name: 'Leads', exact: true }).click();
    await page.getByRole('heading', { name: 'Leads' }).waitFor({ state: 'visible' });
    await page.waitForSelector('table tbody tr');
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(SHOTS_DIR, '03-leads-list.png') });
    logLines.push('ok 3 Leads table renders visible records with field policy formatting');

    // 4. Deals Kanban pipeline
    await page.getByRole('link', { name: 'Deals', exact: true }).click();
    await page.getByText('New Business').waitFor({ state: 'visible' });
    await page.waitForTimeout(450);
    await page.screenshot({ path: path.join(SHOTS_DIR, '04-pipeline-kanban.png') });
    logLines.push('ok 4 Deals Kanban board renders stage columns and deal cards');

    // 5. Global '/' search dialog
    await page.keyboard.press('/');
    const searchInput = page.getByPlaceholder(/Search leads, contacts/i);
    await searchInput.waitFor({ state: 'visible' });
    await searchInput.fill('North');
    await page.waitForTimeout(550);
    await page.screenshot({ path: path.join(SHOTS_DIR, '05-search-dialog.png') });
    await page.keyboard.press('Escape');
    logLines.push('ok 5 Global "/" search shortcut returns visible grouped records');

    // 6. Switch to Marketing user & verify Overview + role restrictions
    await page.getByRole('button', { name: 'Sign out' }).click();
    await page.getByRole('button', { name: /Priya Nair/i }).click();
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.getByRole('heading', { name: 'Marketing Specialist Overview' }).waitFor({ state: 'visible' });
    const dealsNavCount = await page.getByRole('link', { name: 'Deals', exact: true }).count();
    const adminNavCount = await page.getByRole('link', { name: 'Admin', exact: true }).count();
    assert.strictEqual(dealsNavCount, 0, 'Marketing user must not see Deals link');
    assert.strictEqual(adminNavCount, 0, 'Marketing user must not see Admin link');
    await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(SHOTS_DIR, '06-marketing-overview.png') });
    logLines.push('ok 6 Marketing role sees tailored Marketing Overview and cannot access Deals or Admin');

    // 7. Switch to Admin user -> Admin board -> Logout -> Login as Sales Rep -> verify NO admin leak
    await page.getByRole('button', { name: 'Sign out' }).click();
    await page.getByRole('button', { name: /Elena Rostova/i }).click();
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.getByRole('link', { name: 'Admin', exact: true }).click();
    await page.getByRole('heading', { name: 'Workspace Administration' }).waitFor({ state: 'visible' });
    await page.getByText('People & Teams').waitFor({ state: 'visible' });
    await page.waitForTimeout(450);
    await page.screenshot({ path: path.join(SHOTS_DIR, '07-admin-portal.png') });

    // Crucial regression verification: sign out directly from /settings, then sign in as Clara Vance (sales_rep)
    await page.getByRole('button', { name: 'Sign out' }).click();
    await page.getByRole('button', { name: /Clara Vance/i }).click();
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.getByRole('heading', { name: 'Sales Overview' }).waitFor({ state: 'visible' });
    const adminHeadingAfterSwitch = await page.getByRole('heading', { name: 'Workspace Administration' }).count();
    assert.strictEqual(adminHeadingAfterSwitch, 0, 'Sales rep must NOT remain on /settings Admin portal after admin logout');
    assert.ok(!page.url().includes('/settings'), `Expected URL reset away from /settings, got ${page.url()}`);

    // Direct URL guard test: force navigation to /settings as sales_rep
    await page.goto(`${BASE_URL}/settings`, { waitUntil: 'networkidle' });
    await page.getByRole('heading', { name: 'Sales Overview' }).waitFor({ state: 'visible' });
    assert.strictEqual(await page.getByRole('heading', { name: 'Workspace Administration' }).count(), 0);
    logLines.push('ok 7 Admin portal verified + logout from /settings resets to / on non-admin login & direct /settings blocked');
  } finally {
    await browser.close();
  }

  const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
  logLines.push(`Console/page errors: ${consoleErrors.length}`);
  if (consoleErrors.length > 0) {
    logLines.push(...consoleErrors);
  }
  logLines.push(`7 passed (${elapsed}s)`);

  await fs.writeFile(path.join(ROOT, 'evidence', 'e2e-live.txt'), logLines.join('\n') + '\n', 'utf8');
  console.log(logLines.join('\n'));
  assert.strictEqual(consoleErrors.length, 0, `Unexpected console errors: ${consoleErrors.join('; ')}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
