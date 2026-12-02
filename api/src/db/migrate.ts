import fs from 'node:fs/promises';
import path from 'node:path';
import { config, REPO_ROOT } from '../config.js';
import { getPool, closePool } from './pool.js';

export async function runMigrations(): Promise<string[]> {
  const migrationsDir = path.join(REPO_ROOT, 'db', 'migrations');
  const files = (await fs.readdir(migrationsDir))
    .filter((f) => f.endsWith('.sql'))
    .sort();

  // Migrations run via admin URL when available so DDL + roles + RLS succeed
  const useAdmin =
    !config.databaseUrl.startsWith('pglite://') &&
    config.databaseUrl !== 'memory://pg' &&
    config.databaseAdminUrl !== config.databaseUrl;

  let pool = getPool();
  let adminPool: import('pg').Pool | null = null;
  if (useAdmin) {
    const { Pool } = await import('pg');
    adminPool = new Pool({ connectionString: config.databaseAdminUrl });
  }

  const execSql = async (sql: string) => {
    if (adminPool) {
      await adminPool.query(sql);
    } else {
      await pool.exec(sql);
    }
  };

  const querySql = async (sql: string, params?: unknown[]) => {
    if (adminPool) {
      return adminPool.query(sql, params);
    }
    return pool.query(sql, params);
  };

  await execSql(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      filename TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `);

  const appliedRes = await querySql('SELECT filename FROM schema_migrations');
  const applied = new Set(appliedRes.rows.map((r: any) => r.filename as string));
  const ran: string[] = [];

  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = await fs.readFile(path.join(migrationsDir, file), 'utf8');
    await execSql(sql);
    await querySql('INSERT INTO schema_migrations (filename) VALUES ($1) ON CONFLICT DO NOTHING', [file]);
    ran.push(file);
  }

  if (adminPool) {
    await adminPool.end();
  }
  return ran;
}

if (process.argv[1] && path.resolve(process.argv[1]).endsWith('migrate.ts')) {
  runMigrations()
    .then(async (ran) => {
      console.log(ran.length ? `Applied migrations: ${ran.join(', ')}` : 'Migrations up to date.');
      await closePool();
    })
    .catch(async (err) => {
      console.error('Migration failed:', err);
      await closePool();
      process.exit(1);
    });
}
