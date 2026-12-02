import http from 'node:http';
import { config } from '../api/src/config.js';
import { closePool, setTestPool, withOrgTransaction } from '../api/src/db/pool.js';
import { seedDatabase, SEED_IDS } from '../api/src/db/seed.js';
import { createApp } from '../api/src/app.js';

interface CheckRow {
  name: string;
  pass: boolean;
  detail: string;
}

async function main() {
  process.env.NODE_ENV = 'test';
  config.databaseUrl = 'memory://pg';
  setTestPool(null as any);
  await seedDatabase();
  const app = createApp();
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as any).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  const req = async (method: string, path: string, token?: string, body?: unknown, extraHeaders?: Record<string, string>) => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(extraHeaders || {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let parsed: any = {};
    try { parsed = JSON.parse(text); } catch { /* csv/text */ }
    return { status: res.status, body: parsed, text };
  };

  const login = async (email: string, orgSlug?: string) => {
    const r = await req('POST', '/api/v1/auth/login', undefined, {
      email,
      password: 'ClientSphere!2026',
      ...(orgSlug ? { orgSlug } : {}),
    });
    return r.body as { accessToken: string; user: any };
  };

  const emeaRep1 = await login('emea.rep1@clientsphere.local');
  const emeaRep2 = await login('emea.rep2@clientsphere.local');
  const naRep1 = await login('na.rep1@clientsphere.local');
  const naRep2 = await login('na.rep2@clientsphere.local');
  const mkt = await login('marketing@clientsphere.local');
  const sup = await login('support@clientsphere.local');
  const admin = await login('admin@clientsphere.local');
  const globexRep = await login('globex.rep@clientsphere.local', 'globex-iso');

  const results: CheckRow[] = [];
  const check = (name: string, pass: boolean, detail: string) => results.push({ name, pass, detail });

  // 1 & 2. Contact linked to 2 companies + concurrent atomic primary switch
  const coA = (await req('POST', '/api/v1/companies', emeaRep1.accessToken, { name: 'Capstone Co A', domain: 'cap-a.example.com' })).body.company.id;
  const coB = (await req('POST', '/api/v1/companies', emeaRep1.accessToken, { name: 'Capstone Co B', domain: 'cap-b.example.com' })).body.company.id;
  const ctA = (await req('POST', '/api/v1/contacts', emeaRep1.accessToken, {
    firstName: 'Cap', lastName: 'Primary', email: 'cap.primary@cap-a.example.com', phone: '+14155557701', companyId: coA, shareScope: 'ORG',
  })).body.contact;
  const linkB = await req('POST', `/api/v1/contacts/${ctA.id}/companies`, emeaRep1.accessToken, { companyId: coB, roleTitle: 'Advisor', isPrimary: false });
  check('1. Contact linked to 2 companies', linkB.status === 201 && linkB.body.companies.length === 2, `links=${linkB.body.companies?.length}`);

  const [sw1, sw2] = await Promise.all([
    req('PATCH', `/api/v1/contacts/${ctA.id}/companies/${coB}/primary`, emeaRep1.accessToken),
    req('PATCH', `/api/v1/contacts/${ctA.id}/companies/${coA}/primary`, emeaRep1.accessToken),
  ]);
  const afterSw = await req('GET', `/api/v1/contacts/${ctA.id}`, emeaRep1.accessToken);
  const primaries = (afterSw.body.companies || []).filter((x: any) => x.is_primary);
  check('2. Parallel primary switch atomic (1 primary)', sw1.status === 200 && sw2.status === 200 && primaries.length === 1, `primaries=${primaries.length}`);

  // 3. Merge keeps all links without duplicates
  const ctDup = (await req('POST', '/api/v1/contacts', emeaRep1.accessToken, {
    firstName: 'Cap', lastName: 'Dup', email: 'cap.dup@cap-a.example.com', companyId: coA,
  })).body.contact;
  const coC = (await req('POST', '/api/v1/companies', emeaRep1.accessToken, { name: 'Capstone Co C', domain: 'cap-c.example.com' })).body.company.id;
  await req('POST', `/api/v1/contacts/${ctDup.id}/companies`, emeaRep1.accessToken, { companyId: coC, roleTitle: 'Consultant', isPrimary: false });
  const mergeRes = await req('POST', `/api/v1/contacts/${ctA.id}/merge`, emeaRep1.accessToken, { sourceContactId: ctDup.id }, { 'Idempotency-Key': `cap-merge-${ctA.id}` });
  const afterMerge = await req('GET', `/api/v1/contacts/${ctA.id}`, emeaRep1.accessToken);
  check('3. Merge keeps all links without duplicates', mergeRes.status === 200 && afterMerge.body.companies.length === 3, `companies=${afterMerge.body.companies?.length}`);

  // 4, 5, 6, 8. 3 reps collaborate; outside rep gets 404 everywhere; add/remove takes effect at once; concurrent add -> 1 row
  const naComp = (await req('POST', '/api/v1/companies', naRep1.accessToken, { name: 'NA Capstone Co', domain: 'na-cap.example.com' })).body.company.id;
  const naOpp = (await req('POST', '/api/v1/opportunities', naRep1.accessToken, { title: 'Capstone Joint Deal', companyId: naComp, amount: '120000.00' })).body.opportunity;
  await req('POST', '/api/v1/activities', naRep1.accessToken, { type: 'note', subject: 'NA Confidential Strategy', opportunityId: naOpp.id, status: 'completed' });

  const outDetail = await req('GET', `/api/v1/opportunities/${naOpp.id}`, emeaRep1.accessToken);
  const outSearch = await req('GET', '/api/v1/search?q=Capstone%20Joint%20Deal', emeaRep1.accessToken);
  const outKanban = await req('GET', '/api/v1/opportunities/kanban', emeaRep1.accessToken);
  const outExport = await req('GET', '/api/v1/opportunities/export', emeaRep1.accessToken);
  const outActs = await req('GET', '/api/v1/activities', emeaRep1.accessToken);
  const kanbanHas = JSON.stringify(outKanban.body).includes(naOpp.id);
  const exportHas = outExport.text.includes(naOpp.id);
  const actsHas = JSON.stringify(outActs.body).includes('NA Confidential Strategy');
  check(
    '4. Rep outside team gets 404 on every path',
    outDetail.status === 404 && outSearch.body.opportunities.length === 0 && !kanbanHas && !exportHas && !actsHas,
    `detail=${outDetail.status}, search=${outSearch.body.opportunities.length}, kanban=${kanbanHas}, export=${exportHas}`
  );

  await req('POST', `/api/v1/opportunities/${naOpp.id}/collaborators`, naRep1.accessToken, { userId: naRep2.user.id });
  await Promise.all([
    req('POST', `/api/v1/opportunities/${naOpp.id}/collaborators`, naRep1.accessToken, { userId: emeaRep1.user.id }),
    req('POST', `/api/v1/opportunities/${naOpp.id}/collaborators`, naRep1.accessToken, { userId: emeaRep1.user.id }),
  ]);

  const emeaVisible = await req('GET', `/api/v1/opportunities/${naOpp.id}`, emeaRep1.accessToken);
  const collabRows = (emeaVisible.body.collaborators || []).filter((x: any) => x.user_id === emeaRep1.user.id);
  check('5. 3 reps collaborate + concurrent add -> 1 row', emeaVisible.status === 200 && emeaVisible.body.collaborators.length === 2 && collabRows.length === 1, `collabs=${emeaVisible.body.collaborators?.length}`);

  await req('DELETE', `/api/v1/opportunities/${naOpp.id}/collaborators/${emeaRep1.user.id}`, naRep1.accessToken);
  const afterRemove = await req('GET', `/api/v1/opportunities/${naOpp.id}`, emeaRep1.accessToken);
  check('6. Add/remove collaborator takes effect at once', emeaVisible.status === 200 && afterRemove.status === 404, `before=${emeaVisible.status}, after=${afterRemove.status}`);

  // 7. Two concurrent edits -> one 200, one 409 with currentVersion & current
  const [ed1, ed2] = await Promise.all([
    req('PATCH', `/api/v1/opportunities/${naOpp.id}`, naRep1.accessToken, { title: 'Edit Winner' }, { 'If-Match': String(naOpp.version) }),
    req('PATCH', `/api/v1/opportunities/${naOpp.id}`, naRep1.accessToken, { title: 'Edit Loser' }, { 'If-Match': String(naOpp.version) }),
  ]);
  const edStatuses = [ed1.status, ed2.status].sort();
  const conflictRes = ed1.status === 409 ? ed1 : ed2;
  check('7. Concurrent edits -> 200 & 409 with diff', edStatuses[0] === 200 && edStatuses[1] === 409 && !!conflictRes.body?.error?.details?.current, `statuses=${edStatuses.join(',')}`);

  // 8. Relationship view hides invisible opp counts & records
  const privCo = (await req('POST', '/api/v1/companies', emeaRep1.accessToken, { name: 'Shared Relationship Co', domain: 'shared-rel.example.com', shareScope: 'ORG' })).body.company.id;
  const emeaPrivOpp = (await req('POST', '/api/v1/opportunities', emeaRep1.accessToken, { title: 'Hidden EMEA Deal', companyId: privCo, amount: '50000.00', shareScope: 'PRIVATE' })).body.opportunity.id;
  const naCoView = await req('GET', `/api/v1/companies/${privCo}`, naRep1.accessToken);
  const hiddenOppLeaked = JSON.stringify(naCoView.body).includes(emeaPrivOpp);
  check('8. Relationship view hides invisible opps', !hiddenOppLeaked, `leaked=${hiddenOppLeaked}`);

  // 9. Duplicate 409 hides existingId when invisible
  const privEmail = 'cap.hidden.dup@example.com';
  await req('POST', '/api/v1/contacts', emeaRep1.accessToken, { firstName: 'Secret', lastName: 'Dup', email: privEmail, shareScope: 'PRIVATE' });
  const naDup = await req('POST', '/api/v1/contacts', naRep1.accessToken, { firstName: 'Secret', lastName: 'Dup', email: privEmail });
  check('9. Duplicate 409 hides invisible existingId', naDup.status === 409 && !naDup.body?.error?.details?.existingId, `status=${naDup.status}, existingId=${naDup.body?.error?.details?.existingId || 'hidden'}`);

  // 10. Cross-org link & read rejected
  let crossOrgRejected = false;
  try {
    await withOrgTransaction(SEED_IDS.org1, async (c) => {
      await c.query(
        `INSERT INTO contact_companies (org_id, contact_id, company_id, role_title, is_primary) VALUES ($1, $2, $3, 'Illegal', false)`,
        [SEED_IDS.org1, ctA.id, '22222222-2222-4222-8222-222222222601']
      );
    });
  } catch {
    crossOrgRejected = true;
  }
  const crossOrgApi = await req('GET', `/api/v1/opportunities/${naOpp.id}`, globexRep.accessToken);
  check('10. Cross-org link & read rejected', crossOrgRejected && crossOrgApi.status === 404, `fkRejected=${crossOrgRejected}, api=${crossOrgApi.status}`);

  // 11. Masked fields for marketing/support
  const mktView = await req('GET', `/api/v1/contacts/${ctA.id}`, mkt.accessToken);
  const supView = await req('GET', `/api/v1/contacts/${ctA.id}`, sup.accessToken);
  const maskedOk =
    String(mktView.body.contact?.phone || '').includes('••••') &&
    String(supView.body.contact?.phone || '').includes('••••');
  check('11. Masked fields for marketing/support', maskedOk, `mktPhone=${mktView.body.contact?.phone}, supPhone=${supView.body.contact?.phone}`);

  // 12. Admin audit rows present & audit diffs respect field policy (sensitive fields filtered)
  await req('GET', `/api/v1/contacts/${ctA.id}`, emeaRep2.accessToken);
  const aud = await req('GET', '/api/v1/audit-logs', admin.accessToken);
  const acc = await req('GET', '/api/v1/audit-access-logs', admin.accessToken);
  const ctAudit = (aud.body.items || []).find((a: any) => a.entity_type === 'contact' && a.after_data);
  const rawPhoneLeakedInAudit = ctAudit ? String(ctAudit.after_data?.phone || '').includes('14155557701') : false;
  check('12. Audit logs present & diff respects field policy', aud.body.items.length > 0 && acc.body.items.length > 0 && !rawPhoneLeakedInAudit, `audit=${aud.body.items.length}, access=${acc.body.items.length}, rawPhoneLeaked=${rawPhoneLeakedInAudit}`);

  console.log('\n=== ClientSphere Capstone Verification Table ===');
  console.log('Check                                                   Result  Detail');
  console.log('------------------------------------------------------  ------  ------------------------------');
  let failCount = 0;
  for (const r of results) {
    if (!r.pass) failCount++;
    console.log(`${r.name.padEnd(54)}  ${(r.pass ? 'PASS' : 'FAIL').padEnd(6)}  ${r.detail}`);
  }
  console.log(`\nCapstone Score: ${results.length - failCount}/${results.length} PASS`);

  server.close();
  await closePool();
  if (failCount > 0) process.exit(1);
}

main().catch(async (err) => {
  console.error(err);
  await closePool();
  process.exit(1);
});
