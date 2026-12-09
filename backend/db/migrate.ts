/**
 * Minimal SQL migration runner.
 *
 * - Migrations are the files in backend/db/migrations, named NNN_description.sql,
 *   applied in order, each inside its own transaction.
 * - Applied migrations are recorded in `schema_migrations` with a checksum. An
 *   applied file that is later edited is an error: add a new migration instead.
 * - A Postgres advisory lock stops two runs from migrating at the same time.
 *
 * The runner talks to the database through `SqlRunner`, so the same code runs
 * against Neon (backend/scripts/migrate.ts) and an in-memory PGlite in tests.
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

export interface SqlRunner {
  /** Parameterised single statement; returns the rows. */
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<T[]>;
  /** One or more statements without parameters. */
  exec(text: string): Promise<void>;
}

export interface Migration {
  id: string;
  sql: string;
  checksum: string;
}

export const MIGRATIONS_DIR = path.join(__dirname, 'migrations');
const LOCK_KEY = 482_910_377; // arbitrary constant for pg_advisory_lock

export function loadMigrations(dir: string = MIGRATIONS_DIR): Migration[] {
  const files = fs
    .readdirSync(dir)
    .filter((f) => /^\d{3}_[a-z0-9_]+\.sql$/.test(f))
    .sort();
  const ids = new Set<string>();
  return files.map((file) => {
    const id = file.replace(/\.sql$/, '');
    const prefix = id.slice(0, 3);
    if (ids.has(prefix)) throw new Error(`Two migrations share the number ${prefix}`);
    ids.add(prefix);
    const sql = fs.readFileSync(path.join(dir, file), 'utf8').replace(/\r\n/g, '\n');
    const checksum = crypto.createHash('sha256').update(sql).digest('hex');
    return { id, sql, checksum };
  });
}

export interface MigrateResult {
  applied: string[];
  alreadyApplied: string[];
  pending: string[];
}

export async function runMigrations(
  db: SqlRunner,
  options: { dryRun?: boolean; log?: (line: string) => void; migrations?: Migration[] } = {}
): Promise<MigrateResult> {
  const log = options.log ?? (() => {});
  const migrations = options.migrations ?? loadMigrations();

  await db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id TEXT PRIMARY KEY,
      checksum TEXT NOT NULL,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await db.query('SELECT pg_advisory_lock($1)', [LOCK_KEY]);
  try {
    const rows = await db.query<{ id: string; checksum: string }>(
      'SELECT id, checksum FROM schema_migrations ORDER BY id'
    );
    const done = new Map(rows.map((r) => [r.id, r.checksum]));

    for (const m of migrations) {
      const recorded = done.get(m.id);
      if (recorded && recorded !== m.checksum) {
        throw new Error(
          `Migration ${m.id} was changed after it was applied. Revert the edit and add a new migration instead.`
        );
      }
    }
    const known = new Set(migrations.map((m) => m.id));
    for (const id of done.keys()) {
      if (!known.has(id)) log(`! ${id} is recorded in the database but has no file here`);
    }

    const alreadyApplied = migrations.filter((m) => done.has(m.id)).map((m) => m.id);
    const pendingMigrations = migrations.filter((m) => !done.has(m.id));
    const pending = pendingMigrations.map((m) => m.id);
    if (options.dryRun) {
      return { applied: [], alreadyApplied, pending };
    }

    const applied: string[] = [];
    for (const m of pendingMigrations) {
      log(`→ applying ${m.id}`);
      await db.exec('BEGIN');
      try {
        await db.exec(m.sql);
        await db.query('INSERT INTO schema_migrations (id, checksum) VALUES ($1, $2)', [
          m.id,
          m.checksum,
        ]);
        await db.exec('COMMIT');
      } catch (err: any) {
        await db.exec('ROLLBACK').catch(() => {});
        throw new Error(`Migration ${m.id} failed and was rolled back: ${err?.message || err}`);
      }
      applied.push(m.id);
      log(`✓ ${m.id}`);
    }
    return { applied, alreadyApplied, pending: [] };
  } finally {
    await db.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]).catch(() => {});
  }
}

/** Re-copies legacy data into the multi-store tables (valid until the Phase 2 cutover). */
export async function runLegacyBackfill(db: SqlRunner): Promise<Record<string, number>> {
  const rows = await db.query<{ result: Record<string, number> }>(
    'SELECT expresscart_backfill_legacy() AS result'
  );
  return rows[0]?.result ?? {};
}
