import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { runMigrations, type SqlRunner } from '../db/migrate';

/**
 * dbGetBranchConfigSource against a real (in-process) Postgres with the
 * migrations applied. The Neon driver is swapped for one that runs on PGlite.
 */
const pg = new PGlite();

vi.mock('@neondatabase/serverless', () => ({
  neon: () => {
    const sql: any = (strings: TemplateStringsArray, ...values: unknown[]) => {
      const text = strings.reduce((acc, s, i) => acc + s + (i < values.length ? `$${i + 1}` : ''), '');
      return pg.query(text, values as any[]).then((r) => r.rows);
    };
    sql.query = (text: string, params: unknown[] = []) => pg.query(text, params as any[]).then((r) => r.rows);
    return sql;
  },
}));

const runner: SqlRunner = {
  query: async (text, params) => (await pg.query(text, params as any[])).rows as any[],
  exec: async (text) => {
    await pg.exec(text);
  },
};

const saved = process.env.DATABASE_URL;
let db: typeof import('../db/database');
let parel: { id: string };

beforeAll(async () => {
  await runMigrations(runner, { log: () => {} });
  const [org] = (
    await pg.query<{ id: string }>(
      `INSERT INTO organizations (slug, name, branding, settings)
       VALUES ('dmart', 'DMart', '{"displayName":"DMart"}', '{"modules":{"familyMode":false}}') RETURNING id`
    )
  ).rows;
  parel = (
    await pg.query<{ id: string }>(
      `INSERT INTO branches (org_id, code, name, short_name, legacy_store_id, settings)
       VALUES ($1, 'PAREL', 'DMart Parel', 'Parel', 'dmart-parel', '{"exitPass":{"expiryMinutes":30}}') RETURNING id`,
      [org.id]
    )
  ).rows[0];
  await pg.query(
    `INSERT INTO branches (org_id, code, name, legacy_store_id, is_active) VALUES ($1, 'OLD', 'DMart Old', 'dmart-old', FALSE)`,
    [org.id]
  );
  process.env.DATABASE_URL = 'postgresql://user:pass@fake-host.example/neondb';
  vi.resetModules();
  db = await import('../db/database');
}, 60000);

afterAll(async () => {
  if (saved === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = saved;
  await pg.close();
});

describe('dbGetBranchConfigSource', () => {
  it('finds a branch by UUID, legacy store ID, name or short name', async () => {
    for (const ref of [parel.id, 'dmart-parel', 'DMart Parel', 'Parel']) {
      const s = await db.dbGetBranchConfigSource(ref);
      expect(s?.branch.id, ref).toBe(parel.id);
      expect(s?.branch.settings).toEqual({ exitPass: { expiryMinutes: 30 } });
      expect(s?.org).toMatchObject({ slug: 'dmart', settings: { modules: { familyMode: false } } });
    }
  });

  it('returns null for unknown or inactive branches', async () => {
    expect(await db.dbGetBranchConfigSource('nowhere')).toBeNull();
    expect(await db.dbGetBranchConfigSource('dmart-old')).toBeNull();
    expect(await db.dbGetBranchConfigSource('   ')).toBeNull();
  });
});
