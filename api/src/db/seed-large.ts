import path from 'node:path';
import { withOrgTransaction, closePool } from './pool.js';
import { SEED_IDS, seedDatabase } from './seed.js';
import { FIRST_NAMES, LAST_NAMES, LEAD_SOURCES } from './seed-data.js';

export async function seedLargeDatabase(): Promise<{ leads: number; opportunities: number; activities: number }> {
  await seedDatabase();

  const countRes = await withOrgTransaction(SEED_IDS.org1, (c) =>
    c.query<{ cnt: string }>('SELECT count(*)::text AS cnt FROM opportunities WHERE org_id = $1', [SEED_IDS.org1])
  );
  if (Number(countRes.rows[0]?.cnt || 0) >= 20000) {
    return { leads: 20000, opportunities: 20000, activities: 10000 };
  }

  await withOrgTransaction(SEED_IDS.org1, async (c) => {
    const reps = [
      { id: '11111111-1111-4111-8111-111111111401', team: SEED_IDS.teamEmea },
      { id: '11111111-1111-4111-8111-111111111402', team: SEED_IDS.teamEmea },
      { id: '11111111-1111-4111-8111-111111111404', team: SEED_IDS.teamNa },
      { id: '11111111-1111-4111-8111-111111111405', team: SEED_IDS.teamNa },
    ];
    const stageIds = [
      '11111111-1111-4111-8111-111111111501',
      '11111111-1111-4111-8111-111111111502',
      '11111111-1111-4111-8111-111111111503',
      '11111111-1111-4111-8111-111111111504',
      '11111111-1111-4111-8111-111111111505',
      '11111111-1111-4111-8111-111111111506',
    ];
    const compRes = await c.query<{ id: string }>('SELECT id FROM companies WHERE org_id = $1 LIMIT 60', [SEED_IDS.org1]);
    const compIds = compRes.rows.map((r) => r.id);

    for (let offset = 0; offset < 20000; offset += 1000) {
      const vals: unknown[] = [];
      const placeholders: string[] = [];
      for (let j = 0; j < 1000; j++) {
        const idx = offset + j;
        const rep = reps[idx % reps.length];
        const fn = FIRST_NAMES[idx % FIRST_NAMES.length];
        const ln = LAST_NAMES[(idx * 3) % LAST_NAMES.length];
        const email = `bulk.${idx}@scale-prospect.example.com`;
        const base = vals.length;
        placeholders.push(
          `($${base + 1},$${base + 2},$${base + 3},$${base + 4},$${base + 5},$${base + 6},$${base + 7},$${base + 8},$${base + 9},$${base + 10})`
        );
        vals.push(
          SEED_IDS.org1, fn, ln, email, email,
          LEAD_SOURCES[idx % LEAD_SOURCES.length], 'new', 20 + (idx % 75), rep.id, rep.team
        );
      }
      await c.query(
        `INSERT INTO leads (org_id, first_name, last_name, email, normalized_email, source, status, score, owner_id, team_id)
         VALUES ${placeholders.join(',')} ON CONFLICT DO NOTHING`,
        vals
      );
    }

    const sampleOppIds: string[] = [];
    for (let offset = 0; offset < 20000; offset += 1000) {
      const vals: unknown[] = [];
      const placeholders: string[] = [];
      for (let j = 0; j < 1000; j++) {
        const idx = offset + j;
        const rep = reps[idx % reps.length];
        const stageIdx = idx % 6;
        const closeDate = new Date(Date.now() + ((idx % 120) - 30) * 86400000).toISOString().slice(0, 10);
        const amount = (5000 + ((idx * 173) % 190000)).toFixed(2);
        const base = vals.length;
        placeholders.push(
          `($${base + 1},$${base + 2},$${base + 3},$${base + 4},$${base + 5},$${base + 6},$${base + 7},$${base + 8},$${base + 9},$${base + 10})`
        );
        vals.push(
          SEED_IDS.org1, `Scale Opportunity #${idx + 1}`, SEED_IDS.pipelineNewBiz, stageIds[stageIdx],
          compIds[idx % compIds.length], rep.id, rep.team, amount, closeDate,
          stageIdx === 5 ? 'Competitive loss' : null
        );
      }
      const ins = await c.query<{ id: string }>(
        `INSERT INTO opportunities (org_id, title, pipeline_id, stage_id, company_id, owner_id, team_id, amount, close_date, lost_reason)
         VALUES ${placeholders.join(',')} RETURNING id`,
        vals
      );
      if (sampleOppIds.length < 500) sampleOppIds.push(...ins.rows.map((r) => r.id));
    }

    for (let offset = 0; offset < 10000; offset += 1000) {
      const vals: unknown[] = [];
      const placeholders: string[] = [];
      for (let j = 0; j < 1000; j++) {
        const idx = offset + j;
        const rep = reps[idx % reps.length];
        const base = vals.length;
        placeholders.push(
          `($${base + 1},$${base + 2},$${base + 3},$${base + 4},$${base + 5},$${base + 6},$${base + 7})`
        );
        vals.push(
          SEED_IDS.org1, idx % 2 === 0 ? 'task' : 'call', `Scale Follow-Up #${idx + 1}`,
          'open', rep.id, rep.team, sampleOppIds[idx % sampleOppIds.length]
        );
      }
      await c.query(
        `INSERT INTO activities (org_id, type, subject, status, owner_id, team_id, opportunity_id)
         VALUES ${placeholders.join(',')}`,
        vals
      );
    }
  });

  console.log('seed:large complete: 20k leads + 20k opportunities + 10k activities = 50k rows.');
  return { leads: 20000, opportunities: 20000, activities: 10000 };
}

if (process.argv[1] && path.resolve(process.argv[1]).endsWith('seed-large.ts')) {
  seedLargeDatabase()
    .then(async () => { await closePool(); })
    .catch(async (err) => { console.error('seed:large failed:', err); await closePool(); process.exit(1); });
}
