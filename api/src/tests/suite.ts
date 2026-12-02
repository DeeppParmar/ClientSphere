import request from 'supertest';
import { config } from '../config.js';
import { closePool, getPool, setTestPool, withOrgTransaction } from '../db/pool.js';
import { seedDatabase, SEED_IDS } from '../db/seed.js';
import { createApp } from '../app.js';
import { signHmac } from '../lib/crypto.js';
import { enqueueOutbox } from '../lib/audit.js';
import { processImportCommit } from '../services/importProcessor.js';
import { processOutboxBatch, retryStep } from '../services/automationEngine.js';

export interface TestHarness {
  describe: (name: string, fn: () => void) => void;
  it: (name: string, fn: () => Promise<void>) => void;
  beforeAll: (fn: () => Promise<void>) => void;
  afterAll: (fn: () => Promise<void>) => void;
  expect: (actual: any) => {
    toBe: (expected: any) => void;
    notToBe: (expected: any) => void;
    toBeTruthy: () => void;
    toBeGreaterThan: (n: number) => void;
    toHaveLength: (n: number) => void;
    toEqual: (expected: any) => void;
    toMatch: (re: RegExp) => void;
  };
}

function extractRefreshCookie(setCookie: string[] | string | undefined): string {
  const arr = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
  const match = arr.find((c) => c.startsWith('cs_refresh='));
  return match ? match.split(';')[0] : '';
}

function deepScanForbiddenKeys(obj: unknown, forbidden: Set<string>, found: string[] = []): string[] {
  if (!obj || typeof obj !== 'object') return found;
  if (Array.isArray(obj)) {
    for (const item of obj) deepScanForbiddenKeys(item, forbidden, found);
    return found;
  }
  for (const [k, v] of Object.entries(obj)) {
    if (forbidden.has(k) && v !== undefined && v !== null) found.push(k);
    deepScanForbiddenKeys(v, forbidden, found);
  }
  return found;
}

export function registerCrmSuite(h: TestHarness) {
  let app: ReturnType<typeof createApp>;
  let realFetch: typeof globalThis.fetch;

  async function login(email: string, orgSlug?: string) {
    const res = await request(app)
      .post('/api/v1/auth/login')
      .send({ email, password: 'ClientSphere!2026', ...(orgSlug ? { orgSlug } : {}) });
    h.expect(res.status).toBe(200);
    const cookie = extractRefreshCookie(res.headers['set-cookie']);
    h.expect(cookie).toMatch(/^cs_refresh=/);
    h.expect((res.body as any).refreshToken).toBe(undefined);
    return {
      accessToken: res.body.accessToken as string,
      refreshCookie: cookie,
      rawSetCookie: (res.headers['set-cookie'] || []) as string[],
      user: res.body.user as any,
    };
  }

  h.describe('ClientSphere Comprehensive CRM Integration & Security Suite', () => {
    h.beforeAll(async () => {
      process.env.NODE_ENV = 'test';
      config.databaseUrl = 'memory://pg';
      setTestPool(null as any);
      await seedDatabase();

      realFetch = globalThis.fetch;
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.startsWith(config.pyServiceUrl)) {
          if (url.endsWith('/v1/leads/score')) {
            return new Response(
              JSON.stringify({
                input_hash: 'test',
                results: [{ id: 'new', score: 85, factors: [{ factor: 'work_email', points: 25, detail: 'Corporate email' }] }],
                assumptions: [],
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          if (url.endsWith('/v1/leads/parse-csv')) {
            const body = JSON.parse(String(init?.body || '{}'));
            const lines = String(body.csv_text || '').trim().split(/\r?\n/).slice(1);
            const valid_rows: any[] = [];
            const errors: any[] = [];
            lines.forEach((line, idx) => {
              const [first_name, last_name, email, phone, company_name] = line.split(',');
              if (!last_name || !email?.includes('@')) {
                errors.push({ row_no: idx + 1, field: 'email', code: 'INVALID_EMAIL', message: 'Invalid row', raw_data: { first_name, last_name, email } });
              } else {
                valid_rows.push({
                  row_no: idx + 1,
                  first_name,
                  last_name,
                  email,
                  normalized_email: email.toLowerCase().trim(),
                  phone,
                  normalized_phone: phone,
                  company_name,
                  raw_data: { first_name, last_name, email },
                });
              }
            });
            return new Response(
              JSON.stringify({
                input_hash: 'test',
                total_rows: lines.length,
                valid_count: valid_rows.length,
                error_count: errors.length,
                valid_rows,
                errors,
                assumptions: ['test-mock'],
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          if (url.endsWith('/v1/leads/duplicates')) {
            return new Response(JSON.stringify({ input_hash: 'test', matches: [], blocks_evaluated: 1, assumptions: [] }), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            });
          }
          return new Response(JSON.stringify({ by_month: [], funnel: [], total_weighted: '0.00', ranked: [] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return realFetch(input, init);
      }) as typeof fetch;

      app = createApp();
    });

    h.afterAll(async () => {
      globalThis.fetch = realFetch;
      await closePool();
    });

    h.it('Auth: httpOnly SameSite=Strict cookie rotation, X-CSRF-Refresh guard, and reuse revocation', async () => {
      const auth = await login('emea.rep1@clientsphere.local');
      h.expect(auth.rawSetCookie.join(';')).toMatch(/HttpOnly/i);
      h.expect(auth.rawSetCookie.join(';')).toMatch(/SameSite=Strict/i);
      h.expect(auth.rawSetCookie.join(';')).toMatch(/Path=\/api\/v1\/auth/);

      const noCsrf = await request(app).post('/api/v1/auth/refresh').set('Cookie', auth.refreshCookie);
      h.expect(noCsrf.status).toBe(403);
      h.expect(noCsrf.body.error.code).toBe('CSRF_HEADER_REQUIRED');

      const r1 = await request(app)
        .post('/api/v1/auth/refresh')
        .set('Cookie', auth.refreshCookie)
        .set('X-CSRF-Refresh', '1');
      h.expect(r1.status).toBe(200);
      const nextCookie = extractRefreshCookie(r1.headers['set-cookie']);
      h.expect(nextCookie).notToBe(auth.refreshCookie);

      const reuse = await request(app)
        .post('/api/v1/auth/refresh')
        .set('Cookie', auth.refreshCookie)
        .set('X-CSRF-Refresh', '1');
      h.expect(reuse.status).toBe(401);
      h.expect(reuse.body.error.code).toBe('REFRESH_REUSE_DETECTED');

      const afterRevoke = await request(app)
        .post('/api/v1/auth/refresh')
        .set('Cookie', nextCookie)
        .set('X-CSRF-Refresh', '1');
      h.expect(afterRevoke.status).toBe(401);

      const bad = await request(app).post('/api/v1/auth/login').send({ email: 'emea.rep1@clientsphere.local', password: 'WrongPassword!' });
      h.expect(bad.status).toBe(401);
      h.expect(bad.body.error.requestId).toBeTruthy();
    });

    h.it('Security access-matrix: central ROUTE_REGISTRY deny-by-default across all 5 roles & unauth', async () => {
      const rep = await login('emea.rep1@clientsphere.local');
      const mkt = await login('marketing@clientsphere.local');
      const sup = await login('support@clientsphere.local');
      const admin = await login('admin@clientsphere.local');

      h.expect((await request(app).get('/api/v1/leads')).status).toBe(401);
      h.expect((await request(app).get('/api/v1/unknown-route').set('Authorization', `Bearer ${admin.accessToken}`)).status).toBe(403);
      h.expect((await request(app).get('/api/v1/opportunities/kanban').set('Authorization', `Bearer ${mkt.accessToken}`)).status).toBe(403);
      h.expect((await request(app).get('/api/v1/leads').set('Authorization', `Bearer ${sup.accessToken}`)).status).toBe(403);
      h.expect((await request(app).get('/api/v1/leads').set('Authorization', `Bearer ${admin.accessToken}`)).status).toBe(403);
      h.expect((await request(app).get('/api/v1/opportunities').set('Authorization', `Bearer ${admin.accessToken}`)).status).toBe(403);
      h.expect((await request(app).post('/api/v1/users').set('Authorization', `Bearer ${rep.accessToken}`).send({})).status).toBe(403);
      h.expect((await request(app).get('/api/v1/audit-logs').set('Authorization', `Bearer ${rep.accessToken}`)).status).toBe(403);
    });

    h.it('A04 Tenant isolation, RLS enforcement, share_scope, deep-key-scan masking, and N+1 query guard', async () => {
      const emeaRep1 = await login('emea.rep1@clientsphere.local');
      const emeaRep2 = await login('emea.rep2@clientsphere.local');
      const emeaMgr = await login('emea.mgr@clientsphere.local');
      const naRep = await login('na.rep1@clientsphere.local');
      const mkt = await login('marketing@clientsphere.local');
      const admin = await login('admin@clientsphere.local');
      const globexRep = await login('globex.rep@clientsphere.local', 'globex-iso');

      // Cross-org 404 on every module + SET LOCAL RLS table policy check
      const org1OppId = '11111111-1111-4111-8111-500000000001';
      h.expect((await request(app).get(`/api/v1/opportunities/${org1OppId}`).set('Authorization', `Bearer ${globexRep.accessToken}`)).status).toBe(404);
      h.expect((await request(app).get(`/api/v1/contacts/11111111-1111-4111-8111-300000000001`).set('Authorization', `Bearer ${globexRep.accessToken}`)).status).toBe(404);

      const rlsCount = await withOrgTransaction(SEED_IDS.org2, async (c) => {
        const policies = await c.query<{ cnt: string }>(`SELECT count(*)::text AS cnt FROM pg_policies WHERE schemaname = 'public'`);
        const orgCheck = await c.query<{ cur: string }>(`SELECT current_setting('app.org_id', true) AS cur`);
        return { policies: Number(policies.rows[0].cnt), cur: orgCheck.rows[0].cur };
      });
      h.expect(rlsCount.policies).toBeGreaterThan(15);
      h.expect(rlsCount.cur).toBe(SEED_IDS.org2);

      // Summary DTO whitelist / deep-key-scan: list responses must never contain sensitive fields
      const leadsList = await request(app).get('/api/v1/leads?limit=15').set('Authorization', `Bearer ${emeaRep1.accessToken}`);
      h.expect(leadsList.status).toBe(200);
      h.expect(deepScanForbiddenKeys(leadsList.body.items, new Set(['email', 'phone', 'normalized_email', 'normalized_phone']))).toHaveLength(0);

      // N+1 query guard on list / kanban endpoints
      const pool = getPool();
      const origQuery = pool.query.bind(pool);
      let qCount = 0;
      (pool as any).query = (...args: any[]) => {
        qCount++;
        return origQuery(...args);
      };
      try {
        qCount = 0;
        await request(app).get('/api/v1/contacts?limit=50').set('Authorization', `Bearer ${emeaRep1.accessToken}`);
        h.expect(qCount <= 12).toBe(true);
      } finally {
        (pool as any).query = origQuery;
      }

      // PRIVATE vs TEAM vs ORG share_scope + manager team override
      const privLead = await request(app)
        .post('/api/v1/leads')
        .set('Authorization', `Bearer ${emeaRep1.accessToken}`)
        .send({
          firstName: 'Private',
          lastName: 'Prospect',
          email: 'private.prospect@scope-test.example.com',
          shareScope: 'PRIVATE',
        });
      h.expect(privLead.status).toBe(201);
      const privLeadId = privLead.body.lead.id;
      h.expect((await request(app).get(`/api/v1/leads/${privLeadId}`).set('Authorization', `Bearer ${emeaRep2.accessToken}`)).status).toBe(404);
      h.expect((await request(app).get(`/api/v1/leads/${privLeadId}`).set('Authorization', `Bearer ${emeaMgr.accessToken}`)).status).toBe(200);

      // Collaborator concurrency + instant visibility + instant removal
      const compRes = await request(app)
        .post('/api/v1/companies')
        .set('Authorization', `Bearer ${naRep.accessToken}`)
        .send({ name: 'NA Secret Corp', domain: 'nasecret.example.com' });
      h.expect(compRes.status).toBe(201);

      const oppRes = await request(app)
        .post('/api/v1/opportunities')
        .set('Authorization', `Bearer ${naRep.accessToken}`)
        .send({ title: 'NA Exclusive Deal', companyId: compRes.body.company.id, amount: '80000.00' });
      h.expect(oppRes.status).toBe(201);
      const naOppId = oppRes.body.opportunity.id;

      h.expect((await request(app).get(`/api/v1/opportunities/${naOppId}`).set('Authorization', `Bearer ${emeaRep1.accessToken}`)).status).toBe(404);
      h.expect((await request(app).get('/api/v1/search?q=NA%20Exclusive').set('Authorization', `Bearer ${emeaRep1.accessToken}`)).body.opportunities).toHaveLength(0);

      await Promise.all([
        request(app).post(`/api/v1/opportunities/${naOppId}/collaborators`).set('Authorization', `Bearer ${naRep.accessToken}`).send({ userId: emeaRep1.user.id }),
        request(app).post(`/api/v1/opportunities/${naOppId}/collaborators`).set('Authorization', `Bearer ${naRep.accessToken}`).send({ userId: emeaRep1.user.id }),
      ]);
      const visibleNow = await request(app).get(`/api/v1/opportunities/${naOppId}`).set('Authorization', `Bearer ${emeaRep1.accessToken}`);
      h.expect(visibleNow.status).toBe(200);
      h.expect(visibleNow.body.collaborators).toHaveLength(1);

      await request(app).delete(`/api/v1/opportunities/${naOppId}/collaborators/${emeaRep1.user.id}`).set('Authorization', `Bearer ${naRep.accessToken}`);
      h.expect((await request(app).get(`/api/v1/opportunities/${naOppId}`).set('Authorization', `Bearer ${emeaRep1.accessToken}`)).status).toBe(404);

      // Field policy masking (phone & email masked for marketing_user; audit_access_log written on non-owner unmasked read)
      const contactId = '11111111-1111-4111-8111-300000000001';
      const mktContact = await request(app).get(`/api/v1/contacts/${contactId}`).set('Authorization', `Bearer ${mkt.accessToken}`);
      h.expect(mktContact.status).toBe(200);
      h.expect(mktContact.body.contact.phone).toMatch(/••••/);

      await request(app).get(`/api/v1/contacts/${contactId}`).set('Authorization', `Bearer ${emeaRep2.accessToken}`);
      const accessLogs = await request(app).get('/api/v1/audit-access-logs').set('Authorization', `Bearer ${admin.accessToken}`);
      h.expect(accessLogs.body.items.length).toBeGreaterThan(0);
    });

    h.it('A03/A12 Duplicate 409 visibility leak guard, primary switch, merge, 428/409, and Idempotency-Key', async () => {
      const rep1 = await login('emea.rep1@clientsphere.local');
      const naRep = await login('na.rep1@clientsphere.local');

      // Concurrent duplicate creation -> single 201 + single 409 with visible existingId
      const payload = { firstName: 'Maya', lastName: 'Lin', email: '  MAYA.LIN@CONCURRENT.IO ', phone: '+14155559900', shareScope: 'PRIVATE' };
      const [r1, r2] = await Promise.all([
        request(app).post('/api/v1/contacts').set('Authorization', `Bearer ${rep1.accessToken}`).send(payload),
        request(app).post('/api/v1/contacts').set('Authorization', `Bearer ${rep1.accessToken}`).send(payload),
      ]);
      h.expect([r1.status, r2.status].sort()).toEqual([201, 409]);
      const created = r1.status === 201 ? r1.body.contact : r2.body.contact;
      const conflict = r1.status === 409 ? r1 : r2;
      h.expect(conflict.body.error.details.existingId).toBe(created.id);

      // Duplicate created by user who CANNOT view the PRIVATE existing contact -> 409 must NOT leak existingId!
      const hiddenDup = await request(app).post('/api/v1/contacts').set('Authorization', `Bearer ${naRep.accessToken}`).send(payload);
      h.expect(hiddenDup.status).toBe(409);
      h.expect(hiddenDup.body.error.details?.existingId).toBe(undefined);

      const c1 = (await request(app).post('/api/v1/companies').set('Authorization', `Bearer ${rep1.accessToken}`).send({ name: 'Alpha Co', domain: 'alpha-co.example.com' })).body.company.id;
      const c2 = (await request(app).post('/api/v1/companies').set('Authorization', `Bearer ${rep1.accessToken}`).send({ name: 'Beta Co', domain: 'beta-co.example.com' })).body.company.id;
      await request(app).post(`/api/v1/contacts/${created.id}/companies`).set('Authorization', `Bearer ${rep1.accessToken}`).send({ companyId: c1, isPrimary: true });
      await request(app).post(`/api/v1/contacts/${created.id}/companies`).set('Authorization', `Bearer ${rep1.accessToken}`).send({ companyId: c2, isPrimary: false });

      const sw = await request(app)
        .patch(`/api/v1/contacts/${created.id}/companies/${c2}/primary`)
        .set('Authorization', `Bearer ${rep1.accessToken}`);
      h.expect(sw.status).toBe(200);
      h.expect(sw.body.companies.filter((x: any) => x.is_primary)).toHaveLength(1);
      h.expect(sw.body.companies.find((x: any) => x.is_primary).company_id).toBe(c2);

      const dupContact = (
        await request(app)
          .post('/api/v1/contacts')
          .set('Authorization', `Bearer ${rep1.accessToken}`)
          .send({ firstName: 'Maya', lastName: 'Lin-Dup', email: 'maya.dup@concurrent.io', companyId: c1 })
      ).body.contact;
      const merged = await request(app)
        .post(`/api/v1/contacts/${created.id}/merge`)
        .set('Authorization', `Bearer ${rep1.accessToken}`)
        .set('Idempotency-Key', `merge-${created.id}-${dupContact.id}`)
        .send({ sourceContactId: dupContact.id });
      h.expect(merged.status).toBe(200);

      // Missing If-Match -> 428 PRECONDITION_REQUIRED
      const noIfMatch = await request(app)
        .patch(`/api/v1/contacts/${created.id}`)
        .set('Authorization', `Bearer ${rep1.accessToken}`)
        .send({ jobTitle: 'Blocked' });
      h.expect(noIfMatch.status).toBe(428);

      const edit1 = await request(app)
        .patch(`/api/v1/contacts/${created.id}`)
        .set('Authorization', `Bearer ${rep1.accessToken}`)
        .set('If-Match', String(merged.body.contact.version))
        .send({ jobTitle: 'VP Strategy' });
      h.expect(edit1.status).toBe(200);

      const staleEdit = await request(app)
        .patch(`/api/v1/contacts/${created.id}`)
        .set('Authorization', `Bearer ${rep1.accessToken}`)
        .set('If-Match', String(merged.body.contact.version))
        .send({ jobTitle: 'Stale Title' });
      h.expect(staleEdit.status).toBe(409);
      h.expect(staleEdit.body.error.details.currentVersion).toBe(edit1.body.contact.version);
      h.expect(staleEdit.body.error.details.current.job_title).toBe('VP Strategy');

      // Idempotency-Key replay & conflict
      const idemKey = `lead-idem-${Date.now()}`;
      const bodyA = { firstName: 'Idem', lastName: 'Lead', email: 'idem.lead@example.com' };
      const id1 = await request(app).post('/api/v1/leads').set('Authorization', `Bearer ${rep1.accessToken}`).set('Idempotency-Key', idemKey).send(bodyA);
      const id2 = await request(app).post('/api/v1/leads').set('Authorization', `Bearer ${rep1.accessToken}`).set('Idempotency-Key', idemKey).send(bodyA);
      const id3 = await request(app).post('/api/v1/leads').set('Authorization', `Bearer ${rep1.accessToken}`).set('Idempotency-Key', idemKey).send({ ...bodyA, firstName: 'Different' });
      h.expect(id1.status).toBe(201);
      h.expect(id2.status).toBe(201);
      h.expect(id2.body.lead.id).toBe(id1.body.lead.id);
      h.expect(id3.status).toBe(409);
    });

    h.it('A02/A12 Pipeline transitions, Closed-Won/Lost guards, manager-only reopen, consent 422, and lead convert', async () => {
      const rep = await login('emea.rep1@clientsphere.local');
      const mgr = await login('emea.mgr@clientsphere.local');

      const lead = (
        await request(app)
          .post('/api/v1/leads')
          .set('Authorization', `Bearer ${rep.accessToken}`)
          .send({ firstName: 'Owen', lastName: 'Gallagher', email: 'owen.g@pipeline-test.example.com', companyName: 'Gallagher Freight' })
      ).body.lead;

      // Sending email activity without consent returns 422 NO_CONSENT
      const noConsent = await request(app)
        .post('/api/v1/activities')
        .set('Authorization', `Bearer ${rep.accessToken}`)
        .send({ type: 'email', subject: 'Hello Owen', leadId: lead.id });
      h.expect(noConsent.status).toBe(422);
      h.expect(noConsent.body.error.code).toBe('NO_CONSENT');

      const conv = await request(app)
        .post(`/api/v1/leads/${lead.id}/convert`)
        .set('Authorization', `Bearer ${rep.accessToken}`)
        .set('Idempotency-Key', `conv-${lead.id}`)
        .send({ createOpportunity: true, amount: '45000.00' });
      h.expect(conv.status).toBe(200);
      const oppId = conv.body.opportunityId;

      const qual = '11111111-1111-4111-8111-111111111501';
      const prop = '11111111-1111-4111-8111-111111111503';
      const won = '11111111-1111-4111-8111-111111111505';
      const lost = '11111111-1111-4111-8111-111111111506';

      h.expect(
        (await request(app).post(`/api/v1/opportunities/${oppId}/stage`).set('Authorization', `Bearer ${rep.accessToken}`).set('If-Match', '1').send({ toStageId: won, amount: '45000.00', closeDate: '2026-12-20' })).status
      ).toBe(422);
      h.expect(
        (await request(app).post(`/api/v1/opportunities/${oppId}/stage`).set('Authorization', `Bearer ${rep.accessToken}`).set('If-Match', '1').send({ toStageId: prop })).status
      ).toBe(200);
      h.expect(
        (await request(app).post(`/api/v1/opportunities/${oppId}/stage`).set('Authorization', `Bearer ${rep.accessToken}`).set('If-Match', '2').send({ toStageId: lost })).status
      ).toBe(422);
      h.expect(
        (await request(app).post(`/api/v1/opportunities/${oppId}/stage`).set('Authorization', `Bearer ${rep.accessToken}`).set('If-Match', '2').send({ toStageId: lost, lostReason: 'Timing mismatch' })).status
      ).toBe(200);
      h.expect(
        (await request(app).post(`/api/v1/opportunities/${oppId}/stage`).set('Authorization', `Bearer ${rep.accessToken}`).set('If-Match', '3').send({ toStageId: qual })).status
      ).toBe(403);
      h.expect(
        (await request(app).post(`/api/v1/opportunities/${oppId}/stage`).set('Authorization', `Bearer ${mgr.accessToken}`).set('If-Match', '3').send({ toStageId: qual })).status
      ).toBe(200);
    });

    h.it('A02/A07/A08/A12 Imports crash-resume & UPDATE_EMPTY, automation dead-letters, lead capture & telephony state machine', async () => {
      const mkt = await login('marketing@clientsphere.local');
      const admin = await login('admin@clientsphere.local');

      const csvText = 'first_name,last_name,email,phone,company_name\nIris,West,iris.west@import-test.example.com,+14155550888,Flash Labs\nBad,,broken,,FailCo\n';
      const up = await request(app)
        .post('/api/v1/imports/upload')
        .set('Authorization', `Bearer ${mkt.accessToken}`)
        .send({ filename: 'test-batch.csv', csvText, entityType: 'lead' });
      h.expect(up.status).toBe(201);
      const impId = up.body.import.id;

      h.expect(
        (await request(app).post('/api/v1/imports/upload').set('Authorization', `Bearer ${mkt.accessToken}`).send({ filename: 'copy.csv', csvText, entityType: 'lead' })).status
      ).toBe(409);

      const dry = await request(app).post(`/api/v1/imports/${impId}/dry-run`).set('Authorization', `Bearer ${mkt.accessToken}`);
      h.expect(dry.status).toBe(200);
      h.expect(dry.body.validCount).toBe(1);
      h.expect(dry.body.errorCount).toBe(1);

      const com1 = await request(app)
        .post(`/api/v1/imports/${impId}/commit`)
        .set('Authorization', `Bearer ${mkt.accessToken}`)
        .set('Idempotency-Key', `imp-commit-${impId}`);
      h.expect(com1.status).toBe(200);
      h.expect(com1.body.import.summary.created).toBe(1);
      h.expect(com1.body.import.summary.failed).toBe(1);

      // Re-running processor is idempotent (resume never duplicates)
      const resumeSummary = await processImportCommit(SEED_IDS.org1, impId, mkt.user.id);
      h.expect(resumeSummary.created).toBe(1);

      h.expect(
        (await request(app).post(`/api/v1/imports/${impId}/commit`).set('Authorization', `Bearer ${mkt.accessToken}`).set('Idempotency-Key', `imp-commit-2-${impId}`)).status
      ).toBe(409);

      // Capture lead & key revocation
      const cap1 = await request(app)
        .post('/api/v1/capture/leads')
        .set('X-API-Key', 'cs_live_seed_key_001')
        .send({
          externalId: 'ext-lead-9001',
          firstName: 'Tessa',
          lastName: 'Keller',
          email: 'tessa.keller@capture.example.com',
          consent: { granted: true, policyVersion: 'v2.1', capturedAt: new Date().toISOString(), channel: 'email' },
        });
      h.expect(cap1.status).toBe(201);

      const cap2 = await request(app)
        .post('/api/v1/capture/leads')
        .set('X-API-Key', 'cs_live_seed_key_001')
        .send({
          externalId: 'ext-lead-9001',
          firstName: 'Tessa',
          lastName: 'Keller',
          email: 'tessa.keller@capture.example.com',
          consent: { granted: true, policyVersion: 'v2.1', capturedAt: new Date().toISOString(), channel: 'email' },
        });
      h.expect(cap2.status).toBe(200);
      h.expect(cap2.body.deduplicated).toBe(true);

      // Telephony webhook state progression + regression ignored
      const sendTel = async (evtId: string, callId: string, callStatus: string, duration = 0) => {
        const ts = Math.floor(Date.now() / 1000).toString();
        const raw = JSON.stringify({
          orgId: SEED_IDS.org1,
          providerEventId: evtId,
          providerCallId: callId,
          callStatus,
          durationSeconds: duration,
          contactPhone: '+14155551000',
          subject: '[MOCK] Pricing Call',
        });
        const sig = signHmac(config.telephonyWebhookSecret, `${ts}.${raw}`);
        return request(app)
          .post('/api/v1/webhooks/telephony')
          .set('X-Telephony-Timestamp', ts)
          .set('X-Telephony-Signature', sig)
          .set('Content-Type', 'application/json')
          .send(raw);
      };

      const t1 = await sendTel('tel-evt-a', 'call-900', 'ringing');
      const t2 = await sendTel('tel-evt-b', 'call-900', 'completed', 185);
      const t3Regress = await sendTel('tel-evt-c', 'call-900', 'initiated', 0);
      h.expect(t1.status).toBe(201);
      h.expect(t2.status).toBe(201);
      h.expect(t3Regress.status).toBe(200);
      h.expect(t3Regress.body.regressionIgnored).toBe(true);

      // Automation loop safeguard + dead letter replay
      await withOrgTransaction(SEED_IDS.org1, async (c) => {
        await enqueueOutbox(c, {
          orgId: SEED_IDS.org1,
          eventType: 'record_created',
          aggregateType: 'lead',
          aggregateId: cap1.body.leadId,
          payload: { record: { id: cap1.body.leadId, score: 95, owner_id: '11111111-1111-4111-8111-111111111401' } },
          depth: 3,
          origin: 'user',
        });
      });
      await processOutboxBatch(200);
      const runsRes = await request(app).get('/api/v1/automations/runs').set('Authorization', `Bearer ${admin.accessToken}`);
      h.expect(runsRes.body.runs.some((r: any) => r.status === 'halted_loop')).toBe(true);

      const whRule = await request(app)
        .post('/api/v1/automations')
        .set('Authorization', `Bearer ${admin.accessToken}`)
        .send({
          name: 'Failing Outbound Webhook',
          triggerType: 'record_created',
          entityType: 'lead',
          conditions: { op: 'AND', rules: [{ field: 'score', operator: 'gte', value: 10 }] },
          actions: [{ type: 'webhook', url: 'http://127.0.0.1:59999/unreachable' }],
        });
      h.expect(whRule.status).toBe(201);

      await withOrgTransaction(SEED_IDS.org1, async (c) => {
        await enqueueOutbox(c, {
          orgId: SEED_IDS.org1,
          eventType: 'record_created',
          aggregateType: 'lead',
          aggregateId: cap1.body.leadId,
          payload: { record: { id: cap1.body.leadId, score: 90, owner_id: '11111111-1111-4111-8111-111111111401' } },
          depth: 0,
        });
      });
      await processOutboxBatch(200);
      const dead = await request(app).get('/api/v1/automations/dead-letters').set('Authorization', `Bearer ${admin.accessToken}`);
      h.expect(dead.body.items.length).toBeGreaterThan(0);
      const replayed = await retryStep(SEED_IDS.org1, dead.body.items[0].id, true);
      h.expect(replayed.status).toBe('dead_letter');
    });
  });
}
