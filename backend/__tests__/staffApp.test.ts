import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { afterEach, describe, expect, it } from 'vitest';

/** Phase 4a: one codebase builds the shopper app and the staff app. */
const root = join(__dirname, '..', '..');
const require = createRequire(import.meta.url);
const appJson = JSON.parse(readFileSync(join(root, 'app.json'), 'utf8')).expo;
const appConfig = require(join(root, 'app.config.js'));
const saved = process.env.EXPO_PUBLIC_APP_VARIANT;

afterEach(() => {
  if (saved === undefined) delete process.env.EXPO_PUBLIC_APP_VARIANT;
  else process.env.EXPO_PUBLIC_APP_VARIANT = saved;
});

describe('app.config.js', () => {
  it('leaves the shopper app exactly as app.json describes it', () => {
    delete process.env.EXPO_PUBLIC_APP_VARIANT;
    expect(appConfig({ config: appJson })).toBe(appJson);
  });

  it('makes a separate staff app with its own screens, name, ids and /staff address', () => {
    process.env.EXPO_PUBLIC_APP_VARIANT = 'staff';
    const staff = appConfig({ config: appJson });
    expect(staff.name).toBe('ExpressCart Staff');
    expect(staff.android.package).not.toBe(appJson.android.package);
    expect(staff.ios.bundleIdentifier).not.toBe(appJson.ios.bundleIdentifier);
    expect(staff.experiments.baseUrl).toBe('/staff');
    expect(staff.plugins).toContainEqual(['expo-router', { root: './apps/staff/app' }]);
    expect(staff.plugins).not.toContain('expo-router');
  });
});

describe('vercel.json', () => {
  it('sends /staff addresses to the staff app before the shopper catch-all', () => {
    const { rewrites, buildCommand } = JSON.parse(readFileSync(join(root, 'vercel.json'), 'utf8'));
    const at = (src: string) => rewrites.findIndex((r: any) => r.source === src);
    expect(rewrites[at('/staff')].destination).toBe('/staff/index.html');
    expect(rewrites[at('/staff/(.*)')].destination).toBe('/staff/index.html');
    expect(at('/staff/(.*)')).toBeLessThan(at('/((?!api/).*)'));
    expect(buildCommand).toBe('npm run build:web');
  });
});

describe('the shopper app has no staff screens (4c)', () => {
  const read = (p: string) => readFileSync(join(root, p), 'utf8');

  it('has no staff sign-in or gate screen', () => {
    const auth = read('app/auth.tsx');
    expect(auth).not.toMatch(/loginAsStaff|Staff PIN|staff terminal|mode === 'staff'/);
    expect(auth).toContain("window.location.assign('/staff')");
    const guard = read('app/guard.tsx');
    expect(guard).not.toContain('GuardScreen');
    expect(guard).toContain('/staff/gate');
  });

  it('signs out a leftover staff sign-in', () => {
    expect(read('app/_layout.tsx')).toMatch(/userRole === 'STORE_STAFF'\) useCartStore\.getState\(\)\.logoutUser\(\)/);
  });

  it('sends old /guard bookmarks to the staff gate', () => {
    const { redirects } = JSON.parse(read('vercel.json'));
    expect(redirects).toContainEqual({ source: '/guard', destination: '/staff/gate', permanent: false });
  });
});

describe('staff roles', () => {
  it('gives every role a home, and keeps the gate and sales away from floor staff', async () => {
    const { ROLE_TILES } = await import('../../apps/staff/lib/roles');
    for (const tiles of Object.values(ROLE_TILES)) expect(tiles.length).toBeGreaterThan(0);
    expect(ROLE_TILES.FLOOR_STAFF).toEqual(['tasks', 'lookup']);
    expect(ROLE_TILES.GUARD).not.toContain('tasks');
    expect(ROLE_TILES.GUARD).not.toContain('sales');
    expect(ROLE_TILES.BRANCH_MANAGER).toEqual(expect.arrayContaining(['gate', 'lookup', 'sales']));
  });
});

describe('service worker', () => {
  it('never answers API calls (other than the catalogue) from its cache', () => {
    const sw = readFileSync(join(root, 'public', 'sw.js'), 'utf8');
    const catalogue = sw.indexOf("url.pathname.startsWith('/api/catalog')");
    const skipApi = sw.indexOf("if (url.pathname.startsWith('/api/')) return;");
    const shellCache = sw.indexOf('caches.match(request).then((cachedResponse)');
    expect(catalogue).toBeGreaterThan(-1);
    expect(skipApi).toBeGreaterThan(catalogue);
    expect(shellCache).toBeGreaterThan(skipApi);
    expect(sw).not.toContain("'expresscart-india-pwa-v2'");
  });
});
