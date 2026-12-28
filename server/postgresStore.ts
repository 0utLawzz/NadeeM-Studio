import pg from 'pg';

const { Pool } = pg;

const globalPg = globalThis as typeof globalThis & {
  __nadeemStudioPgPool?: pg.Pool;
};

export function isPostgresConfigured(): boolean {
  const url = (process.env['DATABASE_URL'] || '').trim();
  return url.startsWith('postgres://') || url.startsWith('postgresql://');
}

export function getPgPool(): pg.Pool | null {
  if (!isPostgresConfigured()) return null;
  if (!globalPg.__nadeemStudioPgPool) {
    const connectionString = (process.env['DATABASE_URL'] || '').trim();
    const needsSsl = !connectionString.includes('localhost') && !connectionString.includes('127.0.0.1');
    globalPg.__nadeemStudioPgPool = new Pool({
      connectionString,
      max: 5,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
      ssl: needsSsl ? { rejectUnauthorized: true } : undefined,
    });
  }
  return globalPg.__nadeemStudioPgPool;
}

export async function checkPostgresConnectivity(): Promise<{
  configured: boolean;
  reachable: boolean;
  error?: string;
}> {
  const pool = getPgPool();
  if (!pool) return { configured: false, reachable: false };
  try {
    await pool.query('SELECT 1 AS ok');
    return { configured: true, reachable: true };
  } catch (err) {
    return {
      configured: true,
      reachable: false,
      error: err instanceof Error ? err.message : 'PostgreSQL connection failed.',
    };
  }
}
