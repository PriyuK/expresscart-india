import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { callHandler } from './helpers';

/** Vercel's Hobby plan refuses to deploy more than 12 functions. */
const MAX_FUNCTIONS = 12;
const root = join(__dirname, '..', '..');

function functionFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return functionFiles(p);
    return /\.(ts|js|mjs)$/.test(name) && !name.endsWith('.d.ts') ? [p] : [];
  });
}

describe('Vercel deployment', () => {
  it(`keeps api/ within ${MAX_FUNCTIONS} functions`, () => {
    const files = functionFiles(join(root, 'api'));
    expect(files.length, files.map((f) => f.slice(root.length + 1)).join('\n')).toBeLessThanOrEqual(MAX_FUNCTIONS);
  });

  it('routes the manager tools to the shared function, ahead of the catch-all', () => {
    const { rewrites } = JSON.parse(readFileSync(join(root, 'vercel.json'), 'utf8'));
    const index = (src: string) => rewrites.findIndex((r: any) => r.source === src);
    for (const tool of ['catalog-import', 'sales-export', 'floor-tasks']) {
      const i = index(`/api/${tool}`);
      expect(rewrites[i]?.destination).toBe(`/api/store-tools?tool=${tool}`);
      expect(i).toBeLessThan(index('/api/(.*)'));
    }
  });

  it('dispatches to the right tool and 404s anything else', async () => {
    const handler = (await import('../api/store-tools')).default;
    // No session: each real tool answers 401, so it was reached
    expect((await callHandler(handler, { method: 'GET', query: { tool: 'sales-export' } })).statusCode).toBe(401);
    expect((await callHandler(handler, { method: 'GET', query: { tool: 'catalog-import' } })).statusCode).toBe(401);
    expect((await callHandler(handler, { method: 'GET', query: { tool: 'nope' } })).statusCode).toBe(404);
  });
});
