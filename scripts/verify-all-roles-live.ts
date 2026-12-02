import assert from 'node:assert/strict';

const API = 'http://127.0.0.1:4000/api/v1';
const WEB = 'http://127.0.0.1:3000';
const PY = 'http://127.0.0.1:8000';

async function apiJson(path: string, token?: string, method = 'GET', body?: unknown, headers?: Record<string, string>) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(headers || {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data: any = null;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}

async function login(email: string, orgSlug?: string) {
  const r = await apiJson('/auth/login', undefined, 'POST', {
    email,
    password: 'ClientSphere!2026',
    ...(orgSlug ? { orgSlug } : {}),
  });
  assert.strictEqual(r.status, 200, `Login failed for ${email}: ${JSON.stringify(r.data)}`);
  return r.data.accessToken as string;
}

async function main() {
  // 1. Verify all 3 live services + docs + metrics
  assert.strictEqual((await fetch(`${PY}/health`)).status, 200);
  assert.strictEqual((await fetch(`${PY}/ready`)).status, 200);
  assert.strictEqual((await fetch('http://127.0.0.1:4000/health')).status, 200);
  assert.strictEqual((await fetch('http://127.0.0.1:4000/ready')).status, 200);
  assert.strictEqual((await fetch('http://127.0.0.1:4000/docs')).status, 200);
  assert.strictEqual((await fetch('http://127.0.0.1:4000/docs/openapi.yaml')).status, 200);
  assert.strictEqual((await fetch('http://127.0.0.1:4000/metrics')).status, 200);

  // 2. Verify every Next.js Web UI route renders HTTP 200
  const routes = ['/', '/leads', '/contacts', '/companies', '/pipeline', '/activities', '/imports', '/automations', '/settings'];
  for (const r of routes) {
    const res = await fetch(`${WEB}${r}`);
    assert.strictEqual(res.status, 200, `Web route ${r} returned ${res.status}`);
  }
  console.log(`PASS: All ${routes.length} Next.js routes returned HTTP 200`);

  // 3. Verify all 5 roles + Python live dashboard & CSV dry-run
  const roles = [
    { role: 'sales_rep', email: 'emea.rep1@clientsphere.local' },
    { role: 'sales_manager', email: 'emea.mgr@clientsphere.local' },
    { role: 'marketing_user', email: 'marketing@clientsphere.local' },
    { role: 'support_user', email: 'support@clientsphere.local' },
    { role: 'crm_admin', email: 'admin@clientsphere.local' },
  ];

  for (const r of roles) {
    const tok = await login(r.email);
    const search = await apiJson('/search?q=Northstar', tok);
    assert.strictEqual(search.status, 200, `${r.role} search failed`);

    const dash = await apiJson('/dashboard', tok);
    const kanban = await apiJson('/opportunities/kanban', tok);
    if (r.role === 'sales_rep' || r.role === 'sales_manager') {
      assert.strictEqual(dash.status, 200, `${r.role} dashboard failed`);
      assert.strictEqual(kanban.status, 200, `${r.role} kanban failed`);
      if (r.role === 'sales_rep') {
        assert.ok(dash.data.forecast?.total_weighted, 'Live intelligence forecast should populate on dashboard');
      }
    } else {
      assert.strictEqual(dash.status, 403, `${r.role} should be denied /dashboard`);
      assert.strictEqual(kanban.status, 403, `${r.role} should be denied /opportunities/kanban`);
    }

    const policies = await apiJson('/field-policies', tok);
    if (r.role === 'crm_admin' || r.role === 'sales_manager') {
      assert.strictEqual(policies.status, 200);
    } else {
      assert.strictEqual(policies.status, 403);
    }
  }
  console.log('PASS: All 5 role matrices & live intelligence FastAPI dashboard integration verified');

  // 4. Live CSV import dry-run through Express -> intelligence FastAPI
  const mktTok = await login('marketing@clientsphere.local');
  const tsRand = Date.now();
  const phoneTail = String(tsRand).slice(-4);
  const csv = `first_name,last_name,email,phone,company_name\nLive,Verify,live.verify.${tsRand}@example.com,+1415555${phoneTail},Verify Co\n`;
  const up = await apiJson('/imports/upload', mktTok, 'POST', { filename: `live-${Date.now()}.csv`, csvText: csv, entityType: 'lead' });
  assert.strictEqual(up.status, 201);
  const dry = await apiJson(`/imports/${up.data.import.id}/dry-run`, mktTok, 'POST');
  assert.strictEqual(dry.status, 200);
  assert.strictEqual(dry.data.validCount, 1);
  const com = await apiJson(`/imports/${up.data.import.id}/commit`, mktTok, 'POST', {}, { 'Idempotency-Key': `live-commit-${up.data.import.id}` });
  assert.strictEqual(com.status, 200, `Import commit failed (${com.status}): ${JSON.stringify(com.data)}`);
  assert.strictEqual(com.data.import.summary.created, 1);
  console.log('PASS: Live Express -> intelligence FastAPI CSV upload -> dry-run -> commit verified');

  // 5. Cross-org isolation live check
  const globexTok = await login('globex.rep@clientsphere.local', 'globex-iso');
  const cross = await apiJson('/opportunities/11111111-1111-4111-8111-500000000001', globexTok);
  assert.strictEqual(cross.status, 404);
  console.log('PASS: Live cross-org read returned 404');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
