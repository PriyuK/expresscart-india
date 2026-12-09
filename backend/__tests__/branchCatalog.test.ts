import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Phase 2c-2: each store prices from its own product list. Runs on a real
 * (in-process) Postgres with every migration applied.
 */
vi.mock('@neondatabase/serverless', async () => (await import('./pgliteNeon')).neonModule);

import { pg, runner } from './pgliteNeon';
import { runLegacyBackfill, runMigrations } from '../db/migrate';
import { hashSecret } from '../lib/auth';
import { callHandler } from './helpers';

const PARALLEL_PIN = '482913';
const PAREL = 'DMart Parel';
const THANE = 'DMart Thane';
const BKC = 'Reliance Smart BKC';

let db: typeof import('../db/database');
let pricing: typeof import('../lib/pricing');
let catalogHandler: (req: any, res: any) => unknown;
let authHandler: (req: any, res: any) => unknown;
let managerToken = '';
const saved = process.env.DATABASE_URL;

function product(barcode: string, storePrice: number, offerType: any = 'NONE'): any {
  return {
    barcode,
    name: `Item ${barcode}`,
    brand: 'Test',
    unit: '1 pc',
    category: 'Staples',
    mrp: storePrice + 10,
    storePrice,
    weightGrams: 500,
    emoji: 'TT',
    bgColor: '#fff',
    accentColor: '#000',
    aisle: 'A1',
    gstPercent: 5,
    offerType,
    packageColorHex: '#f00',
    packageColorName: 'red',
    priceSource: 'STORE_POS',
  };
}

async function branchRow(store: string, barcode: string) {
  return (
    await pg.query<any>(
      `SELECT bp.* FROM branch_products bp JOIN branches b ON b.id = bp.branch_id
       WHERE b.name = $1 AND bp.barcode = $2`,
      [store, barcode]
    )
  ).rows[0];
}

const branchId = async (store: string) => (await db.dbResolveBranch(store))!.id;
const write = (body: Record<string, unknown>) => callHandler(catalogHandler, { token: managerToken, body });
const lookup = (barcode: string, store?: string) =>
  callHandler(catalogHandler, { method: 'GET', query: store ? { barcode, store } : { barcode } });

beforeAll(async () => {
  await runMigrations(runner, { log: () => {} });
  const { hash, salt } = hashSecret(PARALLEL_PIN);
  await pg.query(`
    INSERT INTO stores (id, name, short_name, chain, city, lane, latitude, longitude, catalog_version, created_at) VALUES
      ('reliance-bkc', '${BKC}', 'BKC', 'Reliance Smart', 'Mumbai', 'L1', 19.06, 72.86, 'v1', '2026-01-01'),
      ('dmart-parel', '${PAREL}', 'Parel', 'DMart', 'Mumbai', 'L2', 19.0, 72.8, 'v1', '2026-01-02'),
      ('dmart-thane', '${THANE}', 'Thane', 'DMart', 'Thane', 'L3', 19.2, 72.9, 'v1', '2026-01-03')`);
  await pg.query(
    `INSERT INTO staff_accounts (employee_id, phone, name, assigned_store, pin_hash, pin_salt, is_active, is_manager)
     VALUES ('MGR-PAREL', '9800000101', 'Parel Manager', '${PAREL}', $1, $2, TRUE, TRUE)`,
    [hash, salt]
  );
  await runLegacyBackfill(runner);

  process.env.DATABASE_URL = 'postgresql://user:pass@fake-host.example/neondb';
  vi.resetModules();
  db = await import('../db/database');
  pricing = await import('../lib/pricing');
  catalogHandler = (await import('../api/catalog')).default;
  authHandler = (await import('../api/auth')).default;

  // The shared list, as the live catalogue imports write it today
  await db.dbBulkUpsertProducts([
    product('111', 100, 'BOGO'),
    product('222', 50),
    product('333', 200, 'BUY_3_GET_15_OFF'),
  ]);
  const login = await callHandler(authHandler, {
    body: { action: 'staff-login', employeeId: 'MGR-PAREL', staffPin: PARALLEL_PIN },
  });
  managerToken = login.payload.sessionToken;
}, 60000);

afterAll(() => {
  if (saved === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = saved;
});

beforeEach(async () => {
  await pg.query('DELETE FROM rate_limits');
});

describe('shared list → every store', () => {
  it('copies shared products, prices (in paise) and offers to every store', async () => {
    for (const store of [PAREL, THANE, BKC]) {
      const row = await branchRow(store, '111');
      expect(row).toMatchObject({ source: 'LEGACY', is_active: true });
      expect(Number(row.price_paise)).toBe(10000);
      const items = await db.dbGetBranchCatalog(await branchId(store));
      expect(items.find((i) => i.barcode === '111')).toMatchObject({ storePrice: 100, mrp: 110, offerType: 'BOGO' });
      expect(items.find((i) => i.barcode === '333')?.offerType).toBe('BUY_3_GET_15_OFF');
    }
  });
});

describe("a manager's changes stay in their store", () => {
  it('changes a price at Parel only', async () => {
    const r = await write({ action: 'upsert-product', product: { ...product('222', 45), offerType: 'BUY_2_EXTRA_10_OFF' } });
    expect(r.statusCode).toBe(200);
    expect(r.payload.product).toMatchObject({ storePrice: 45, offerType: 'BUY_2_EXTRA_10_OFF' });
    expect(r.payload.catalog.find((i: any) => i.barcode === '222').storePrice).toBe(45);

    expect(await branchRow(PAREL, '222')).toMatchObject({ source: 'MANUAL' });
    expect(Number((await branchRow(THANE, '222')).price_paise)).toBe(5000);
    expect(Number((await branchRow(BKC, '222')).price_paise)).toBe(5000);
    expect((await db.dbGetProductByBarcode('222'))?.storePrice).toBe(50);

    const audit = (await db.dbListAuditLog()).find((e) => e.action === 'PRODUCT_UPSERT');
    expect(audit?.after).toMatchObject({ scope: 'BRANCH', branch: PAREL, storePrice: 45 });
  });

  it('bills each store at its own price and offer', async () => {
    const cart = [{ barcode: '222', quantity: 2 }];
    const parel = await pricing.priceCart(cart, [], { store: PAREL });
    const thane = await pricing.priceCart(cart, [], { store: THANE });
    expect(parel.ok && parel.cart.rawStoreTotal).toBe(90);
    expect(parel.ok && parel.cart.promoSavings).toBe(9); // 10% of ₹90
    expect(thane.ok && thane.cart.rawStoreTotal).toBe(100);
    expect(thane.ok && thane.cart.promoSavings).toBe(0);
    // Unknown store: the shared list, as before
    const shared = await pricing.priceCart(cart, [], { store: 'Nowhere' });
    expect(shared.ok && shared.cart.rawStoreTotal).toBe(100);
  });

  it('a shared-list update reaches other stores but not Parel’s own price', async () => {
    await db.dbUpsertProduct(product('222', 55));
    expect(Number((await branchRow(THANE, '222')).price_paise)).toBe(5500);
    expect(Number((await branchRow(PAREL, '222')).price_paise)).toBe(4500);
    // and a backfill re-run does not undo it either
    await runLegacyBackfill(runner);
    expect(Number((await branchRow(PAREL, '222')).price_paise)).toBe(4500);
  });

  it('removes an item from Parel only', async () => {
    expect((await write({ action: 'delete-product', barcode: '333' })).statusCode).toBe(200);
    const parelLookup = await lookup('333', PAREL);
    expect(parelLookup.statusCode).toBe(404);
    expect((await lookup('333', THANE)).payload.product).toMatchObject({ storePrice: 200 });

    const parel = await pricing.priceCart([{ barcode: '333', quantity: 1 }], [], { store: PAREL });
    expect(parel.ok).toBe(false);
    const thane = await pricing.priceCart([{ barcode: '333', quantity: 3 }], [], { store: THANE });
    expect(thane.ok && thane.cart.promoSavings).toBe(90); // 15% of ₹600

    // A shared-list refresh does not bring it back at Parel
    await db.dbUpsertProduct(product('333', 210, 'BUY_3_GET_15_OFF'));
    expect((await branchRow(PAREL, '333')).is_active).toBe(false);
  });

  it('serves the store list to the shopper app', async () => {
    const r = await callHandler(catalogHandler, { method: 'GET', query: { store: PAREL } });
    expect(r.statusCode).toBe(200);
    const byCode = Object.fromEntries(r.payload.catalog.map((i: any) => [i.barcode, i]));
    expect(byCode['222'].storePrice).toBe(45);
    expect(byCode['333']).toBeUndefined();
    const thane = await callHandler(catalogHandler, { method: 'GET', query: { store: THANE } });
    expect(thane.payload.catalog.find((i: any) => i.barcode === '222').storePrice).toBe(55);
  });

  it('a CSV upload with "replace all" only replaces Parel’s list', async () => {
    const r = await write({ action: 'bulk-upsert-products', replaceAll: true, products: [product('444', 30)] });
    expect(r.statusCode).toBe(200);
    expect(r.payload.catalog.map((i: any) => i.barcode)).toEqual(['444']);
    expect(await branchRow(PAREL, '444')).toMatchObject({ source: 'CSV', is_active: true });
    expect((await branchRow(PAREL, '111')).is_active).toBe(false);
    expect((await branchRow(THANE, '111')).is_active).toBe(true);
    expect(await branchRow(THANE, '444')).toBeUndefined();
  });

  it('a removal from the shared list switches off unedited copies only', async () => {
    await db.dbDeleteProduct('111');
    expect((await branchRow(THANE, '111')).is_active).toBe(false);
    expect((await branchRow(BKC, '111')).is_active).toBe(false);
  });

  it("does not let a manager edit another store's details", async () => {
    const r = await write({
      action: 'upsert-store',
      store: { id: 'dmart-thane', name: 'Hijacked', city: 'Thane', latitude: 19.2, longitude: 72.9 },
    });
    expect(r.statusCode).toBe(403);
    expect(r.payload.code).toBe('OWN_STORE_ONLY');
    const own = await write({
      action: 'upsert-store',
      store: { id: 'dmart-parel', name: PAREL, shortName: 'Lower Parel', city: 'Mumbai', latitude: 19.0, longitude: 72.8 },
    });
    expect(own.statusCode).toBe(200);
    const b = (await pg.query<any>(`SELECT short_name FROM branches WHERE legacy_store_id = 'dmart-parel'`)).rows[0];
    expect(b.short_name).toBe('Lower Parel');
  });
});
