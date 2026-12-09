/**
 * Applies database migrations (and optionally re-runs the legacy backfill).
 *
 *   npm run db:migrate -- --dry-run     list what would be applied
 *   npm run db:migrate                  apply pending migrations
 *   npm run db:backfill                 re-copy legacy data into the multi-store tables
 *
 * DATABASE_URL (or POSTGRES_URL) must point at the target database. The
 * password is never printed.
 */
import { Pool, neonConfig } from '@neondatabase/serverless';
import { runLegacyBackfill, runMigrations, type SqlRunner } from '../db/migrate';

function fail(message: string): never {
  console.error(`\n✗ ${message}\n`);
  process.exit(1);
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const dryRun = args.has('--dry-run');
  const backfillOnly = args.has('--backfill');

  const url = (process.env.DATABASE_URL || process.env.POSTGRES_URL || '').trim();
  if (!url) fail('DATABASE_URL is not set. Set it to the target database first.');
  let host = '';
  try {
    const parsed = new URL(url);
    if (!/^postgres(ql)?:$/.test(parsed.protocol)) throw new Error('bad protocol');
    host = parsed.host;
  } catch {
    fail(`DATABASE_URL is not a valid postgresql:// connection string (starts with "${url.slice(0, 12)}...").`);
  }

  if (!neonConfig.webSocketConstructor && typeof (globalThis as any).WebSocket !== 'undefined') {
    neonConfig.webSocketConstructor = (globalThis as any).WebSocket;
  }
  const pool = new Pool({ connectionString: url });
  const client = await pool.connect().catch((err) =>
    fail(`Could not connect to ${host}: ${err?.message || err?.error?.message || err?.type || 'connection failed'}`)
  );
  const db: SqlRunner = {
    query: async (text, params) => (await client.query(text, params as any[])).rows as any[],
    exec: async (text) => {
      await client.query(text);
    },
  };

  console.log(`Database: ${host}`);
  try {
    if (backfillOnly) {
      const counts = await runLegacyBackfill(db);
      console.log('✓ Legacy data copied into the multi-store tables:');
      console.table(counts);
      return;
    }
    const result = await runMigrations(db, { dryRun, log: (line) => console.log(line) });
    if (dryRun) {
      console.log(`Already applied: ${result.alreadyApplied.join(', ') || 'none'}`);
      console.log(`Would apply:     ${result.pending.join(', ') || 'nothing'}`);
      return;
    }
    console.log(result.applied.length ? `✓ Applied ${result.applied.length} migration(s)` : '✓ Already up to date');
    if (result.applied.some((id) => id.startsWith('003_'))) {
      const counts = await runLegacyBackfill(db);
      console.table(counts);
    }
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((err) => fail(err?.message || String(err)));
