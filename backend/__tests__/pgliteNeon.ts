/**
 * A Neon driver stand-in that runs every query on one in-process PGlite
 * database. Use from a test file with:
 *
 *   vi.mock('@neondatabase/serverless', async () => (await import('./pgliteNeon')).neonModule);
 */
import { PGlite } from '@electric-sql/pglite';
import type { SqlRunner } from '../db/migrate';

// One database per test file, even across vi.resetModules().
const g = globalThis as any;
export const pg: PGlite = (g.__expresscartPglite ??= new PGlite());

export const runner: SqlRunner = {
  query: async (text, params) => (await pg.query(text, params as any[])).rows as any[],
  exec: async (text) => {
    await pg.exec(text);
  },
};

function neon() {
  const sql: any = (strings: TemplateStringsArray, ...values: unknown[]) => {
    const text = strings.reduce((acc, s, i) => acc + s + (i < values.length ? `$${i + 1}` : ''), '');
    return pg.query(text, values as any[]).then((r) => r.rows);
  };
  sql.query = (text: string, params: unknown[] = []) =>
    pg.query(text, params as any[]).then((r) => r.rows);
  return sql;
}

export const neonModule = { neon };
