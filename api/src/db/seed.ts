import crypto from 'node:crypto';
import path from 'node:path';
import argon2 from 'argon2';
import { withOrgTransaction, withTransaction, closePool } from './pool.js';
import { runMigrations } from './migrate.js';
import {
  FIRST_NAMES,
  LAST_NAMES,
  COMPANY_PREFIXES,
  COMPANY_SUFFIXES,
  INDUSTRIES,
  JOB_TITLES,
  LEAD_SOURCES,
  OPP_TOPICS,
  ACTIVITY_SUBJECTS,
} from './seed-data.js';

export const SEED_IDS = {
  org1: '11111111-1111-4111-8111-111111111101',
  org2: '22222222-2222-4222-8222-222222222202',
  teamEmea: '11111111-1111-4111-8111-111111111201',
  teamNa: '11111111-1111-4111-8111-111111111202',
  teamOrg2: '22222222-2222-4222-8222-222222222201',
  pipelineNewBiz: '11111111-1111-4111-8111-111111111301',
  pipelineRenewals: '11111111-1111-4111-8111-111111111302',
  pipelineOrg2: '22222222-2222-4222-8222-222222222301',
};

function hashKey(raw: string): string {
  return crypto.createHash('sha256').update(raw).digest('hex');
}

export async function seedDatabase(): Promise<void> {
  await runMigrations();

  const existing = await withTransaction(async (c) => {
    await c.query("SELECT set_config('app.bypass_rls', 'on', true)");
    return c.query('SELECT id FROM organizations WHERE id = $1', [SEED_IDS.org1]);
  });

  if (existing.rows.length > 0) {
    console.log('Seed data already present; skipping.');
    return;
  }

  const passwordHash = await argon2.hash('ClientSphere!2026');

  await withTransaction(async (c) => {
    await c.query("SELECT set_config('app.bypass_rls', 'on', true)");
    await c.query(
      `INSERT INTO organizations (id, name, slug, currency, default_region)
       VALUES ($1, $2, $3, 'USD', 'US'), ($4, $5, $6, 'USD', 'US')`,
      [
        SEED_IDS.org1, 'Acme Enterprise Cloud', 'acme-corp',
        SEED_IDS.org2, 'Globex Isolation Corp', 'globex-iso',
      ]
    );
  });

  await withOrgTransaction(SEED_IDS.org1, async (c) => {
    await c.query(
      `INSERT INTO teams (id, org_id, name, region) VALUES
        ($1, $3, 'EMEA', 'EMEA'),
        ($2, $3, 'NA', 'North America')`,
      [SEED_IDS.teamEmea, SEED_IDS.teamNa, SEED_IDS.org1]
    );

    const users = [
      { id: '11111111-1111-4111-8111-111111111401', email: 'emea.rep1@clientsphere.local', name: 'Clara Vance', role: 'sales_rep', team: SEED_IDS.teamEmea, mgr: false },
      { id: '11111111-1111-4111-8111-111111111402', email: 'emea.rep2@clientsphere.local', name: 'Henrik Lindqvist', role: 'sales_rep', team: SEED_IDS.teamEmea, mgr: false },
      { id: '11111111-1111-4111-8111-111111111403', email: 'emea.mgr@clientsphere.local', name: 'Nadia Khoury', role: 'sales_manager', team: SEED_IDS.teamEmea, mgr: true },
      { id: '11111111-1111-4111-8111-111111111404', email: 'na.rep1@clientsphere.local', name: 'Liam OConnor', role: 'sales_rep', team: SEED_IDS.teamNa, mgr: false },
      { id: '11111111-1111-4111-8111-111111111405', email: 'na.rep2@clientsphere.local', name: 'Hannah Brooks', role: 'sales_rep', team: SEED_IDS.teamNa, mgr: false },
      { id: '11111111-1111-4111-8111-111111111406', email: 'na.mgr@clientsphere.local', name: 'David Kim', role: 'sales_manager', team: SEED_IDS.teamNa, mgr: true },
      { id: '11111111-1111-4111-8111-111111111407', email: 'marketing@clientsphere.local', name: 'Priya Nair', role: 'marketing_user', team: null, mgr: false },
      { id: '11111111-1111-4111-8111-111111111408', email: 'support@clientsphere.local', name: 'Samuel Patel', role: 'support_user', team: null, mgr: false },
      { id: '11111111-1111-4111-8111-111111111409', email: 'admin@clientsphere.local', name: 'Elena Rostova', role: 'crm_admin', team: null, mgr: false },
    ];

    for (const u of users) {
      await c.query(
        `INSERT INTO users (id, org_id, email, password_hash, full_name, role, status)
         VALUES ($1, $2, $3, $4, $5, $6, 'active')`,
        [u.id, SEED_IDS.org1, u.email, passwordHash, u.name, u.role]
      );
      if (u.team) {
        await c.query(
          `INSERT INTO team_members (org_id, team_id, user_id, is_manager) VALUES ($1, $2, $3, $4)`,
          [SEED_IDS.org1, u.team, u.id, u.mgr]
        );
      }
    }

    await c.query(
      `INSERT INTO assignment_pointers (org_id, team_id, last_user_idx) VALUES ($1, $2, -1), ($1, $3, -1)`,
      [SEED_IDS.org1, SEED_IDS.teamEmea, SEED_IDS.teamNa]
    );

    // Field policies (HIDDEN | MASKED | READ_ONLY)
    const policies: Array<[string, string, string, string]> = [
      ['contact', 'phone', 'marketing_user', 'MASKED'],
      ['lead', 'phone', 'marketing_user', 'MASKED'],
      ['opportunity', 'amount', 'marketing_user', 'HIDDEN'],
      ['contact', 'phone', 'support_user', 'MASKED'],
      ['opportunity', 'amount', 'support_user', 'HIDDEN'],
      ['lead', 'phone', 'support_user', 'HIDDEN'],
      ['opportunity', 'internal_margin', 'sales_rep', 'HIDDEN'],
      ['opportunity', 'internal_margin', 'marketing_user', 'HIDDEN'],
      ['opportunity', 'internal_margin', 'support_user', 'HIDDEN'],
      ['company', 'annual_revenue', 'support_user', 'MASKED'],
      ['lead', 'source', 'sales_rep', 'READ_ONLY'],
    ];
    for (const [ent, fld, role, mode] of policies) {
      await c.query(
        `INSERT INTO field_policies (org_id, entity_type, field_name, role, mode) VALUES ($1, $2, $3, $4, $5)`,
        [SEED_IDS.org1, ent, fld, role, mode]
      );
    }

    await c.query(
      `INSERT INTO custom_field_defs (org_id, entity_type, field_key, label, field_type, options, is_required, is_restricted) VALUES
        ($1, 'lead', 'budget_tier', 'Budget Tier', 'select', '["<25k","25k-100k","100k+"]'::jsonb, false, false),
        ($1, 'company', 'account_tier', 'Account Tier', 'select', '["Strategic","Enterprise","Growth"]'::jsonb, false, false),
        ($1, 'opportunity', 'internal_margin', 'Internal Margin %', 'number', '[]'::jsonb, false, true),
        ($1, 'contact', 'preferred_channel', 'Preferred Channel', 'select', '["email","phone","meeting"]'::jsonb, false, false)`,
      [SEED_IDS.org1]
    );

    // 2 Pipelines: New Business (6 stages) and Renewals (4 stages)
    await c.query(
      `INSERT INTO pipelines (id, org_id, name, is_default) VALUES
        ($1, $3, 'New Business', true),
        ($2, $3, 'Renewals', false)`,
      [SEED_IDS.pipelineNewBiz, SEED_IDS.pipelineRenewals, SEED_IDS.org1]
    );

    const nbStages = [
      { id: '11111111-1111-4111-8111-111111111501', name: 'Qualification', pos: 1, prob: 10, won: false, lost: false },
      { id: '11111111-1111-4111-8111-111111111502', name: 'Discovery', pos: 2, prob: 25, won: false, lost: false },
      { id: '11111111-1111-4111-8111-111111111503', name: 'Proposal', pos: 3, prob: 50, won: false, lost: false },
      { id: '11111111-1111-4111-8111-111111111504', name: 'Negotiation', pos: 4, prob: 75, won: false, lost: false },
      { id: '11111111-1111-4111-8111-111111111505', name: 'Closed Won', pos: 5, prob: 100, won: true, lost: false },
      { id: '11111111-1111-4111-8111-111111111506', name: 'Closed Lost', pos: 6, prob: 0, won: false, lost: true },
    ];
    for (const s of nbStages) {
      await c.query(
        `INSERT INTO stages (id, org_id, pipeline_id, name, position, probability, is_won, is_lost)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [s.id, SEED_IDS.org1, SEED_IDS.pipelineNewBiz, s.name, s.pos, s.prob, s.won, s.lost]
      );
    }

    const nbTransitions: Array<[number, number, boolean]> = [
      [0, 1, false], [0, 2, false], [0, 5, false],
      [1, 0, false], [1, 2, false], [1, 3, false], [1, 5, false],
      [2, 1, false], [2, 3, false], [2, 4, false], [2, 5, false],
      [3, 2, false], [3, 4, false], [3, 5, false],
      [4, 3, true], [5, 0, true], [5, 1, true], [5, 2, true], [5, 3, true],
    ];
    for (const [f, t, mgr] of nbTransitions) {
      await c.query(
        `INSERT INTO stage_transitions (org_id, pipeline_id, from_stage_id, to_stage_id, requires_manager)
         VALUES ($1, $2, $3, $4, $5)`,
        [SEED_IDS.org1, SEED_IDS.pipelineNewBiz, nbStages[f].id, nbStages[t].id, mgr]
      );
    }

    const renStages = [
      { id: '11111111-1111-4111-8111-111111111511', name: 'Upcoming Renewal', pos: 1, prob: 40, won: false, lost: false },
      { id: '11111111-1111-4111-8111-111111111512', name: 'Terms Review', pos: 2, prob: 70, won: false, lost: false },
      { id: '11111111-1111-4111-8111-111111111513', name: 'Renewed', pos: 3, prob: 100, won: true, lost: false },
      { id: '11111111-1111-4111-8111-111111111514', name: 'Churned', pos: 4, prob: 0, won: false, lost: true },
    ];
    for (const s of renStages) {
      await c.query(
        `INSERT INTO stages (id, org_id, pipeline_id, name, position, probability, is_won, is_lost)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [s.id, SEED_IDS.org1, SEED_IDS.pipelineRenewals, s.name, s.pos, s.prob, s.won, s.lost]
      );
    }
    const renTransitions: Array<[number, number, boolean]> = [
      [0, 1, false], [0, 3, false],
      [1, 0, false], [1, 2, false], [1, 3, false],
      [2, 1, true], [3, 0, true], [3, 1, true],
    ];
    for (const [f, t, mgr] of renTransitions) {
      await c.query(
        `INSERT INTO stage_transitions (org_id, pipeline_id, from_stage_id, to_stage_id, requires_manager)
         VALUES ($1, $2, $3, $4, $5)`,
        [SEED_IDS.org1, SEED_IDS.pipelineRenewals, renStages[f].id, renStages[t].id, mgr]
      );
    }

    const reps = [
      { id: users[0].id, team: SEED_IDS.teamEmea },
      { id: users[1].id, team: SEED_IDS.teamEmea },
      { id: users[3].id, team: SEED_IDS.teamNa },
      { id: users[4].id, team: SEED_IDS.teamNa },
    ];

    // ~60 Companies
    const companyIds: string[] = [];
    for (let i = 0; i < 60; i++) {
      const pfx = COMPANY_PREFIXES[i % COMPANY_PREFIXES.length];
      const sfx = COMPANY_SUFFIXES[(i * 3) % COMPANY_SUFFIXES.length];
      const name = `${pfx} ${sfx}${i >= 25 ? ` ${i + 1}` : ''}`;
      const domain = `${pfx.toLowerCase()}-${sfx.toLowerCase()}-${i + 1}.example.com`;
      const rep = reps[i % reps.length];
      const cid = `11111111-1111-4111-8111-${String(200000000001 + i).padStart(12, '0')}`;
      companyIds.push(cid);
      await c.query(
        `INSERT INTO companies (id, org_id, name, domain, normalized_domain, industry, employee_count, annual_revenue, owner_id, team_id, share_scope, custom_fields)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'TEAM', $11::jsonb)`,
        [
          cid, SEED_IDS.org1, name, domain, domain,
          INDUSTRIES[i % INDUSTRIES.length],
          150 + ((i * 47) % 4800),
          (2500000 + i * 450000).toFixed(2),
          rep.id, rep.team,
          JSON.stringify({ account_tier: i % 3 === 0 ? 'Strategic' : i % 2 === 0 ? 'Enterprise' : 'Growth' }),
        ]
      );
    }

    // ~150 Contacts (60 linked to 2+ companies via contact_companies with 1 primary)
    const contactIds: string[] = [];
    for (let i = 0; i < 150; i++) {
      const fn = FIRST_NAMES[i % FIRST_NAMES.length];
      const ln = LAST_NAMES[(i * 7 + 3) % LAST_NAMES.length];
      const email = `${fn.toLowerCase()}.${ln.toLowerCase()}.${i + 1}@enterprise.example.com`;
      const phone = `+1415555${String(1000 + i).padStart(4, '0')}`;
      const rep = reps[i % reps.length];
      const id = `11111111-1111-4111-8111-${String(300000000001 + i).padStart(12, '0')}`;
      contactIds.push(id);
      await c.query(
        `INSERT INTO contacts (id, org_id, first_name, last_name, email, normalized_email, phone, normalized_phone, job_title, owner_id, team_id, share_scope, custom_fields)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'TEAM', $12::jsonb)`,
        [
          id, SEED_IDS.org1, fn, ln, email, email, phone, phone,
          JOB_TITLES[i % JOB_TITLES.length], rep.id, rep.team,
          JSON.stringify({ preferred_channel: i % 3 === 0 ? 'phone' : 'email' }),
        ]
      );

      await c.query(
        `INSERT INTO contact_companies (org_id, contact_id, company_id, role_title, is_primary)
         VALUES ($1, $2, $3, $4, true)`,
        [SEED_IDS.org1, id, companyIds[i % companyIds.length], JOB_TITLES[i % JOB_TITLES.length]]
      );

      if (i < 60) {
        await c.query(
          `INSERT INTO contact_companies (org_id, contact_id, company_id, role_title, is_primary)
           VALUES ($1, $2, $3, 'Advisory Board', false)`,
          [SEED_IDS.org1, id, companyIds[(i + 11) % companyIds.length]]
        );
      }

      await c.query(
        `INSERT INTO consents (org_id, subject_type, subject_id, channel, status, policy_version, source, captured_at)
         VALUES ($1, 'contact', $2, 'email', $3, 'v2.1', 'onboarding_form', now() - interval '15 days')`,
        [SEED_IDS.org1, id, i % 10 === 9 ? 'revoked' : 'granted']
      );
    }

    // ~100 Leads
    const leadIds: string[] = [];
    for (let i = 0; i < 100; i++) {
      const fn = FIRST_NAMES[(i + 5) % FIRST_NAMES.length];
      const ln = LAST_NAMES[(i * 5 + 1) % LAST_NAMES.length];
      const email = `${fn.toLowerCase()}.${ln.toLowerCase()}.lead${i + 1}@prospect.example.com`;
      const phone = `+44207946${String(1000 + i).padStart(4, '0')}`;
      const rep = reps[i % reps.length];
      const compName = `${COMPANY_PREFIXES[(i + 3) % COMPANY_PREFIXES.length]} ${COMPANY_SUFFIXES[(i + 2) % COMPANY_SUFFIXES.length]}`;
      const statuses = ['new', 'contacted', 'qualified', 'new', 'contacted'];
      const id = `11111111-1111-4111-8111-${String(400000000001 + i).padStart(12, '0')}`;
      leadIds.push(id);
      const score = 35 + ((i * 13) % 60);
      await c.query(
        `INSERT INTO leads (id, org_id, first_name, last_name, email, normalized_email, phone, normalized_phone, company_name, normalized_domain, job_title, source, status, score, score_factors, owner_id, team_id, share_scope, custom_fields)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15::jsonb, $16, $17, 'TEAM', $18::jsonb)`,
        [
          id, SEED_IDS.org1, fn, ln, email, email, phone, phone, compName, 'prospect.example.com',
          JOB_TITLES[(i + 2) % JOB_TITLES.length], LEAD_SOURCES[i % LEAD_SOURCES.length],
          statuses[i % statuses.length], score,
          JSON.stringify([
            { factor: 'work_email', points: 25, reason: 'Corporate email domain' },
            { factor: 'title_seniority', points: score - 25, reason: 'Decision-maker seniority' },
          ]),
          rep.id, rep.team,
          JSON.stringify({ budget_tier: i % 3 === 0 ? '100k+' : '25k-100k' }),
        ]
      );

      await c.query(
        `INSERT INTO consents (org_id, subject_type, subject_id, channel, status, policy_version, source, captured_at)
         VALUES ($1, 'lead', $2, 'email', $3, 'v2.1', 'web_capture', now() - interval '7 days')`,
        [SEED_IDS.org1, id, i % 9 === 8 ? 'revoked' : 'granted']
      );
    }

    // ~80 Opportunities (64 New Business + 16 Renewals) with collaborators
    const oppIds: string[] = [];
    for (let i = 0; i < 80; i++) {
      const rep = reps[i % reps.length];
      const compId = companyIds[i % companyIds.length];
      const isRenewal = i >= 64;
      const pipelineId = isRenewal ? SEED_IDS.pipelineRenewals : SEED_IDS.pipelineNewBiz;
      const stList = isRenewal ? renStages : nbStages;
      const st = stList[i % stList.length];
      const amount = (18000 + ((i * 7500) % 145000)).toFixed(2);
      const dayOffset = st.won || st.lost ? -(5 + (i % 35)) : 5 + ((i * 5) % 85);
      const closeDate = new Date(Date.now() + dayOffset * 86400000).toISOString().slice(0, 10);
      const lostReason = st.lost ? 'Budget deferred to next fiscal year' : null;
      const title = `${COMPANY_PREFIXES[i % COMPANY_PREFIXES.length]} — ${isRenewal ? 'Annual Renewal' : OPP_TOPICS[i % OPP_TOPICS.length]} #${i + 1}`;
      const id = `11111111-1111-4111-8111-${String(500000000001 + i).padStart(12, '0')}`;
      oppIds.push(id);

      await c.query(
        `INSERT INTO opportunities (id, org_id, title, pipeline_id, stage_id, company_id, owner_id, team_id, share_scope, amount, close_date, lost_reason, custom_fields)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'TEAM', $9, $10, $11, $12::jsonb)`,
        [
          id, SEED_IDS.org1, title, pipelineId, st.id, compId, rep.id, rep.team,
          amount, closeDate, lostReason,
          JSON.stringify({ internal_margin: 34 + (i % 15) }),
        ]
      );

      await c.query(
        `INSERT INTO opportunity_contacts (org_id, opportunity_id, contact_id, role)
         VALUES ($1, $2, $3, 'Economic Buyer')`,
        [SEED_IDS.org1, id, contactIds[i % contactIds.length]]
      );

      if (i % 3 === 0) {
        const partner = rep.team === SEED_IDS.teamEmea
          ? (rep.id === users[0].id ? users[1].id : users[0].id)
          : (rep.id === users[3].id ? users[4].id : users[3].id);
        await c.query(
          `INSERT INTO opportunity_team (org_id, opportunity_id, user_id, role)
           VALUES ($1, $2, $3, 'solutions_consultant')`,
          [SEED_IDS.org1, id, partner]
        );
      }

      await c.query(
        `INSERT INTO stage_history (org_id, opportunity_id, from_stage_id, to_stage_id, changed_by)
         VALUES ($1, $2, NULL, $3, $4)`,
        [SEED_IDS.org1, id, st.id, rep.id]
      );
    }

    // ~400 Activities
    const actTypes = ['task', 'call', 'email', 'meeting', 'note'] as const;
    for (let i = 0; i < 400; i++) {
      const rep = reps[i % reps.length];
      const t = actTypes[i % actTypes.length];
      const subjList = ACTIVITY_SUBJECTS[t];
      const subj = `${subjList[i % subjList.length]} #${i + 1}`;
      const isTask = t === 'task';
      const status = isTask ? (i % 4 === 0 ? 'completed' : 'open') : 'completed';
      const dueHoursOffset = i % 10 === 0 ? -48 : i % 10 === 1 ? 2 : 72;
      const dueAt = new Date(Date.now() + dueHoursOffset * 3600000).toISOString();
      const oppId = oppIds[i % oppIds.length];
      const contactId = contactIds[i % contactIds.length];

      await c.query(
        `INSERT INTO activities (org_id, type, subject, body, status, due_at, completed_at, assignee_id, owner_id, team_id, share_scope, contact_id, opportunity_id, call_direction, duration_seconds, call_outcome, start_at, end_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8, $9, 'TEAM', $10, $11, $12, $13, $14, $15, $16)`,
        [
          SEED_IDS.org1, t, subj, `Logged ${t} for account alignment.`,
          status, dueAt, status === 'completed' ? new Date().toISOString() : null,
          rep.id, rep.team, contactId, oppId,
          t === 'call' ? 'outbound' : null,
          t === 'call' ? 180 + (i % 300) : null,
          t === 'call' ? 'connected' : null,
          t === 'meeting' ? dueAt : null,
          t === 'meeting' ? new Date(new Date(dueAt).getTime() + 1800000).toISOString() : null,
        ]
      );
    }

    // 3 Sample Automation Rules
    await c.query(
      `INSERT INTO automation_rules (id, org_id, name, trigger_type, entity_type, conditions, actions, ignore_automation_originated, rate_limit_per_hour, is_active)
       VALUES
        ('11111111-1111-4111-8111-111111111601', $1, 'High-Score Lead Follow-Up Task', 'record_created', 'lead',
         '{"op":"AND","rules":[{"field":"score","operator":"gte","value":70}]}'::jsonb,
         '[{"type":"create_task","subject":"Call high-score lead within 4h","due_hours":4}]'::jsonb,
         true, 100, true),
        ('11111111-1111-4111-8111-111111111602', $1, 'Negotiation Executive Review', 'stage_changed', 'opportunity',
         '{"op":"AND","rules":[{"field":"amount","operator":"gte","value":50000}]}'::jsonb,
         '[{"type":"create_task","subject":"Schedule deal desk review","due_hours":24}]'::jsonb,
         true, 60, true),
        ('11111111-1111-4111-8111-111111111603', $1, 'Overdue Task Escalation', 'task_overdue', 'activity',
         '{"op":"AND","rules":[]}'::jsonb,
         '[{"type":"create_task","subject":"Manager escalation for overdue task","due_hours":8}]'::jsonb,
         true, 60, true)`,
      [SEED_IDS.org1]
    );

    // 2+ Integration Connections + Capture Key
    await c.query(
      `INSERT INTO integration_connections (org_id, type, status, last_success_at) VALUES
        ($1, 'email_mailpit', 'ACTIVE', now()),
        ($1, 'calendar_ics', 'ACTIVE', now()),
        ($1, 'telephony_mock', 'ACTIVE', now()),
        ($1, 'lead_capture', 'ACTIVE', now()),
        ($1, 'webhook_outbound', 'ACTIVE', now())`,
      [SEED_IDS.org1]
    );

    await c.query(
      `INSERT INTO lead_capture_keys (org_id, name, key_prefix, key_hash, source, is_active)
       VALUES ($1, 'Marketing Website Form', 'cs_live_seed', $2, 'web_form', true)`,
      [SEED_IDS.org1, hashKey('cs_live_seed_key_001')]
    );
  });

  // Org 2 (Tenant isolation tests only)
  await withOrgTransaction(SEED_IDS.org2, async (c) => {
    await c.query(`INSERT INTO teams (id, org_id, name, region) VALUES ($1, $2, 'APAC', 'Asia Pacific')`, [SEED_IDS.teamOrg2, SEED_IDS.org2]);

    const org2Rep = '22222222-2222-4222-8222-222222222401';
    const org2Admin = '22222222-2222-4222-8222-222222222402';
    await c.query(
      `INSERT INTO users (id, org_id, email, password_hash, full_name, role, status) VALUES
        ($1, $3, 'globex.rep@clientsphere.local', $4, 'Kenji Takahashi', 'sales_rep', 'active'),
        ($2, $3, 'globex.admin@clientsphere.local', $4, 'Marta Kowalski', 'crm_admin', 'active')`,
      [org2Rep, org2Admin, SEED_IDS.org2, passwordHash]
    );
    await c.query(`INSERT INTO team_members (org_id, team_id, user_id, is_manager) VALUES ($1, $2, $3, false)`, [SEED_IDS.org2, SEED_IDS.teamOrg2, org2Rep]);

    await c.query(`INSERT INTO pipelines (id, org_id, name, is_default) VALUES ($1, $2, 'Globex Standard', true)`, [SEED_IDS.pipelineOrg2, SEED_IDS.org2]);
    const s1 = '22222222-2222-4222-8222-222222222501';
    const s2 = '22222222-2222-4222-8222-222222222502';
    await c.query(
      `INSERT INTO stages (id, org_id, pipeline_id, name, position, probability, is_won, is_lost) VALUES
        ($1, $3, $4, 'Qualified', 1, 20, false, false),
        ($2, $3, $4, 'Closed Won', 2, 100, true, false)`,
      [s1, s2, SEED_IDS.org2, SEED_IDS.pipelineOrg2]
    );
    await c.query(
      `INSERT INTO stage_transitions (org_id, pipeline_id, from_stage_id, to_stage_id, requires_manager)
       VALUES ($1, $2, $3, $4, false)`,
      [SEED_IDS.org2, SEED_IDS.pipelineOrg2, s1, s2]
    );

    const comp2 = '22222222-2222-4222-8222-222222222601';
    const cont2 = '22222222-2222-4222-8222-222222222602';
    const opp2 = '22222222-2222-4222-8222-222222222603';
    const lead2 = '22222222-2222-4222-8222-222222222604';

    await c.query(
      `INSERT INTO companies (id, org_id, name, domain, normalized_domain, industry, owner_id, team_id, share_scope)
       VALUES ($1, $2, 'Globex Sovereign Holdings', 'globex-holdings.example.com', 'globex-holdings.example.com', 'FinTech', $3, $4, 'TEAM')`,
      [comp2, SEED_IDS.org2, org2Rep, SEED_IDS.teamOrg2]
    );
    await c.query(
      `INSERT INTO contacts (id, org_id, first_name, last_name, email, normalized_email, phone, normalized_phone, owner_id, team_id, share_scope)
       VALUES ($1, $2, 'Sora', 'Watanabe', 'sora.watanabe@globex.example.com', 'sora.watanabe@globex.example.com', '+81355501010', '+81355501010', $3, $4, 'TEAM')`,
      [cont2, SEED_IDS.org2, org2Rep, SEED_IDS.teamOrg2]
    );
    await c.query(`INSERT INTO contact_companies (org_id, contact_id, company_id, role_title, is_primary) VALUES ($1, $2, $3, 'CFO', true)`, [SEED_IDS.org2, cont2, comp2]);
    await c.query(
      `INSERT INTO opportunities (id, org_id, title, pipeline_id, stage_id, company_id, owner_id, team_id, share_scope, amount, close_date)
       VALUES ($1, $2, 'Globex Confidential Deal', $3, $4, $5, $6, $7, 'TEAM', 99000.00, (current_date + 30))`,
      [opp2, SEED_IDS.org2, SEED_IDS.pipelineOrg2, s1, comp2, org2Rep, SEED_IDS.teamOrg2]
    );
    await c.query(
      `INSERT INTO leads (id, org_id, first_name, last_name, email, normalized_email, company_name, owner_id, team_id, share_scope, score)
       VALUES ($1, $2, 'Yuki', 'Tanaka', 'yuki.tanaka@globex-prospect.example.com', 'yuki.tanaka@globex-prospect.example.com', 'Pacific Freight', $3, $4, 'TEAM', 80)`,
      [lead2, SEED_IDS.org2, org2Rep, SEED_IDS.teamOrg2]
    );
  });

  console.log('Seed completed: 2 orgs, 2 pipelines, 60 companies, 150 contacts, 100 leads, 80 opps, 400 activities.');
}

if (process.argv[1] && path.resolve(process.argv[1]).endsWith('seed.ts')) {
  seedDatabase()
    .then(async () => { await closePool(); })
    .catch(async (err) => { console.error('Seed failed:', err); await closePool(); process.exit(1); });
}
