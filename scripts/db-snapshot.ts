import { getPool, closePool } from '../api/src/db/pool.js';

async function main() {
  const pool = getPool();
  const res = await pool.query<{ orgs: number; users: number; contacts: number; leads: number; opportunities: number }>(`
    SELECT
      (SELECT count(*)::int FROM organizations) AS orgs,
      (SELECT count(*)::int FROM users) AS users,
      (SELECT count(*)::int FROM contacts) AS contacts,
      (SELECT count(*)::int FROM leads) AS leads,
      (SELECT count(*)::int FROM opportunities) AS opportunities
  `);
  console.log(JSON.stringify({ timestamp: new Date().toISOString(), counts: res.rows[0] }));
  await closePool();
}

main().catch(async (err) => {
  console.error(err);
  await closePool();
  process.exit(1);
});
