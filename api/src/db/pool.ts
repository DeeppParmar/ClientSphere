import { Pool, type PoolClient, type QueryResult, type QueryResultRow } from 'pg';
import path from 'node:path';
import { config, REPO_ROOT } from '../config.js';

export interface DbClient {
  query<T extends QueryResultRow = any>(text: string, params?: unknown[]): Promise<QueryResult<T>>;
  release(): void;
}

export interface DbPool {
  query<T extends QueryResultRow = any>(text: string, params?: unknown[]): Promise<QueryResult<T>>;
  connect(): Promise<DbClient>;
  exec(sql: string): Promise<void>;
  end(): Promise<void>;
}

let activePool: DbPool | null = null;
let pgliteMutex: Promise<void> = Promise.resolve();

function createPglitePool(dataDir: string): DbPool {
  let instancePromise: Promise<any> | null = null;

  async function getDb() {
    if (!instancePromise) {
      instancePromise = (async () => {
        const { PGlite } = await import('@electric-sql/pglite');
        const { pg_trgm } = await import('@electric-sql/pglite/contrib/pg_trgm');
        const resolved =
          dataDir === 'memory'
            ? undefined
            : path.isAbsolute(dataDir)
              ? dataDir
              : path.resolve(REPO_ROOT, dataDir);
        const db = resolved
          ? new PGlite(resolved, { extensions: { pg_trgm } })
          : new PGlite({ extensions: { pg_trgm } });
        await db.waitReady;
        return db;
      })();
    }
    return instancePromise;
  }

  function runLocked<T>(fn: () => Promise<T>): Promise<T> {
    const next = pgliteMutex.then(fn, fn);
    pgliteMutex = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  return {
    async query<T extends QueryResultRow = any>(text: string, params?: unknown[]): Promise<QueryResult<T>> {
      return runLocked(async () => {
        const db = await getDb();
        const res = await db.query(text, params as any[]);
        return {
          rows: res.rows as T[],
          rowCount: res.affectedRows ?? res.rows.length,
          command: '',
          oid: 0,
          fields: (res.fields ?? []) as any[],
        };
      });
    },
    async connect(): Promise<DbClient> {
      const db = await getDb();
      let releaseLock: (() => void) | null = null;
      await new Promise<void>((resolve) => {
        const prev = pgliteMutex;
        pgliteMutex = new Promise<void>((r) => {
          releaseLock = r;
        });
        prev.then(resolve, resolve);
      });

      let released = false;
      return {
        async query<T extends QueryResultRow = any>(text: string, params?: unknown[]): Promise<QueryResult<T>> {
          const res = await db.query(text, params as any[]);
          return {
            rows: res.rows as T[],
            rowCount: res.affectedRows ?? res.rows.length,
            command: '',
            oid: 0,
            fields: (res.fields ?? []) as any[],
          };
        },
        release() {
          if (!released) {
            released = true;
            releaseLock?.();
          }
        },
      };
    },
    async exec(sql: string): Promise<void> {
      return runLocked(async () => {
        const db = await getDb();
        await db.exec(sql);
      });
    },
    async end(): Promise<void> {
      if (instancePromise) {
        const db = await instancePromise;
        await db.close();
        instancePromise = null;
      }
    },
  };
}

function createPgPool(connectionString: string): DbPool {
  const pool = new Pool({ connectionString, max: 20 });
  return {
    query: (text, params) => pool.query(text, params),
    connect: async (): Promise<DbClient> => {
      const client: PoolClient = await pool.connect();
      return {
        query: (text, params) => client.query(text, params),
        release: () => client.release(),
      };
    },
    exec: async (sql: string) => {
      await pool.query(sql);
    },
    end: () => pool.end(),
  };
}

export function getPool(): DbPool {
  if (!activePool) {
    if (config.databaseUrl.startsWith('pglite://')) {
      const dir = config.databaseUrl.replace('pglite://', '') || './.local-pglite';
      activePool = createPglitePool(dir);
    } else if (config.databaseUrl === 'memory://pg') {
      activePool = createPglitePool('memory');
    } else {
      activePool = createPgPool(config.databaseUrl);
    }
  }
  return activePool;
}

export function setTestPool(pool: DbPool): void {
  activePool = pool;
}

export async function closePool(): Promise<void> {
  if (activePool) {
    await activePool.end();
    activePool = null;
  }
}

export async function withTransaction<T>(fn: (client: DbClient) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

// Tenant-scoped transaction that sets Postgres RLS context via SET LOCAL
export async function withOrgTransaction<T>(
  orgId: string | null,
  fn: (client: DbClient) => Promise<T>,
  options?: { bypassRls?: boolean }
): Promise<T> {
  return withTransaction(async (client) => {
    if (options?.bypassRls) {
      await client.query("SELECT set_config('app.bypass_rls', 'on', true)");
    } else if (orgId) {
      await client.query("SELECT set_config('app.bypass_rls', 'off', true)");
      await client.query("SELECT set_config('app.org_id', $1, true)", [orgId]);
    }
    return fn(client);
  });
}
