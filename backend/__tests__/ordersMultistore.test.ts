import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Phase 2c-3: live orders, payments, exit checks and trust changes mirrored
 * into the multi-store tables, and staff limited to their own store's orders.
 * Real (in-process) Postgres with every migration applied.
 */
vi.mock('@neondatabase/serverless', async () => (await import('./pgliteNeon')).neonModule);

import { pg, runner } from './pgliteNeon';
import { runLegacyBackfill, runMigrations } from '../db/migrate';
import { hashSecret } from '../lib/auth';
import { callHandler } from './helpers';

const PIN = '482913';
const PAREL = 'DMart Parel';
const THANE = 'DMart Thane';
const SHOPPER = '9811111111';

let db: typeof import('../db/database');
let ordersHandler: (req: any, res: any) => unknown;
let authHandler: (req: any, res: any) => unknown;
let parelGuard = '';
let thaneGuard = '';
let parelManager = '';
const saved = process.env.DATABASE_URL;

const line = (barcode: string, storePrice: number, quantity: number, offerType = 'NONE') => ({
  barcode,
  name: `Item ${barcode}`,
  quantity,
  storePrice,
  mrp: storePrice + 10,
  weightGrams: 500,
  offerType,
  gstPercent: 5,
  cartSlot: 1,
});

let seq = 0;
async function saveOrder(storeName: string, items: any[], overrides: Record<string, any> = {}) {
  seq += 1;
  const total = items.reduce((s, i) => s + i.storePrice * i.quantity, 0);
  const pass: any = {
    type: 'EXPRESSCART_EXIT_PASS',
    orderId: `EXP-IN-TEST${String(seq).padStart(6, '0')}`,
    storeName,
    timestamp: new Date().toISOString(),
    upiRef: 'u',
    paymentMethod: 'UPI',
    customerName: 'Shopper',
    customerPhone: SHOPPER,
    customerTrustScore: 95,
    totalPrice: total,
    totalMrp: total + 10,
    totalSavings: 10,
    promoSavings: 0,
    totalItemCount: items.length,
    cartWeightGrams: 500,
    isFamilyOrder: false,
    cart1ItemCount: items.length,
    cart1WeightGrams: 500,
    cart2ItemCount: 0,
    cart2WeightGrams: 0,
    auditItems: items,
    allPaidItems: items,
    securityFlags: [],
    actualPhysicalItemsInCart: [],
    exitVerified: false,
    requiresCounterCheckout: false,
    verificationMode: 'QR_GATE_SCAN',
    counterStatus: 'NONE',
    paymentStatus: 'PAID',
    ...overrides,
  };
  pass.signature = db.signExitPassPayload(pass);
  return db.dbSaveOrder(pass);
}

const orderRow = async (orderId: string) =>
  (await pg.query<any>(
    `SELECT o.*, b.name AS branch_name FROM orders o LEFT JOIN branches b ON b.id = o.branch_id WHERE o.order_id = $1`,
    [orderId]
  )).rows[0];

async function login(employeeId: string) {
  const r = await callHandler(authHandler, { body: { action: 'staff-login', employeeId, staffPin: PIN } });
  expect(r.statusCode).toBe(200);
  return r.payload.sessionToken as string;
}

beforeAll(async () => {
  await runMigrations(runner, { log: () => {} });
  const { hash, salt } = hashSecret(PIN);
  await pg.query(`
    INSERT INTO stores (id, name, short_name, chain, city, lane, latitude, longitude, catalog_version, created_at) VALUES
      ('dmart-parel', '${PAREL}', 'Parel', 'DMart', 'Mumbai', 'L2', 19.0, 72.8, 'v1', '2026-01-02'),
      ('dmart-thane', '${THANE}', 'Thane', 'DMart', 'Thane', 'L3', 19.2, 72.9, 'v1', '2026-01-03')`);
  await pg.query(
    `INSERT INTO staff_accounts (employee_id, phone, name, assigned_store, pin_hash, pin_salt, is_active, is_manager) VALUES
      ('GRD-P', '9800000201', 'Parel Guard', '${PAREL}', $1, $2, TRUE, FALSE),
      ('GRD-T', '9800000202', 'Thane Guard', '${THANE}', $1, $2, TRUE, FALSE),
      ('MGR-P', '9800000203', 'Parel Manager', '${PAREL}', $1, $2, TRUE, TRUE)`,
    [hash, salt]
  );
  await runLegacyBackfill(runner);

  process.env.DATABASE_URL = 'postgresql://user:pass@fake-host.example/neondb';
  vi.resetModules();
  db = await import('../db/database');
  ordersHandler = (await import('../api/orders')).default;
  authHandler = (await import('../api/auth')).default;

  await db.dbBulkUpsertProducts(
    ['111', '222', '333'].map((barcode) => ({
      barcode,
      name: `Item ${barcode}`,
      brand: 'T',
      unit: '1',
      category: 'C',
      mrp: 110,
      storePrice: 100,
      weightGrams: 500,
      emoji: 'T',
      bgColor: '#fff',
      accentColor: '#000',
      aisle: 'A',
      gstPercent: 5,
      offerType: 'NONE',
      packageColorHex: '#f00',
      packageColorName: 'red',
      priceSource: 'STORE_POS',
    })) as any
  );
  await db.dbUpsertUser({
    name: 'Shopper',
    phone: SHOPPER,
    role: 'SHOPPER',
    isVerified: true,
    trustScore: 90,
    walletBalance: 0,
    verifiedAt: new Date().toISOString(),
  } as any);
  parelGuard = await login('GRD-P');
  thaneGuard = await login('GRD-T');
  parelManager = await login('MGR-P');
}, 60000);

afterAll(() => {
  if (saved === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = saved;
});

beforeEach(async () => {
  await pg.query(`DELETE FROM rate_limits WHERE key NOT LIKE 'spotscan:%'`);
});

describe('orders into the new tables', () => {
  it('mirrors a new order: store, shopper, paise, lines, payment', async () => {
    const order = await saveOrder(PAREL, [line('111', 100, 2, 'BOGO'), line('222', 49, 1)]);
    const row = await orderRow(order.orderId);
    expect(row.branch_name).toBe(PAREL);
    expect(row.org_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(row.shopper_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(Number(row.total_paise)).toBe(row.total_price * 100);

    const items = (await pg.query<any>(
      `SELECT line_no, barcode, qty, unit_price_paise, discount_paise, branch_product_id FROM order_items
       WHERE order_id = $1 ORDER BY line_no`,
      [order.orderId]
    )).rows;
    expect(items.map((i) => [i.barcode, i.qty, Number(i.unit_price_paise), Number(i.discount_paise)])).toEqual([
      ['111', 2, 10000, 10000], // one free
      ['222', 1, 4900, 0],
    ]);
    expect(items.every((i) => i.branch_product_id)).toBe(true);

    const pay = (await pg.query<any>(`SELECT status, amount_paise FROM payments WHERE order_id = $1`, [order.orderId])).rows;
    expect(pay).toHaveLength(1);
    expect(pay[0].status).toBe('PAID');

    // the shopper's global record exists and matches
    const shopper = (await pg.query<any>(`SELECT trust_score FROM shoppers WHERE phone = $1`, [SHOPPER])).rows[0];
    expect(shopper.trust_score).toBe(90);
  });

  it('numbers orders per store', async () => {
    const a = await saveOrder(PAREL, [line('111', 100, 1)]);
    const b = await saveOrder(PAREL, [line('111', 100, 1)]);
    const t = await saveOrder(THANE, [line('111', 100, 1)]);
    const [ra, rb, rt] = await Promise.all([orderRow(a.orderId), orderRow(b.orderId), orderRow(t.orderId)]);
    expect(Number(rb.order_no)).toBe(Number(ra.order_no) + 1);
    expect(Number(rt.order_no)).toBe(1);
  });
});

describe('staff see their own store only', () => {
  it('hides and blocks another store’s orders', async () => {
    const order = await saveOrder(PAREL, [line('111', 100, 1)]);
    const get = (token: string) => callHandler(ordersHandler, { method: 'GET', query: { orderId: order.orderId }, token });
    expect((await get(thaneGuard)).statusCode).toBe(404);
    expect((await get(parelGuard)).statusCode).toBe(200);

    const thaneList = await callHandler(ordersHandler, { method: 'GET', token: thaneGuard });
    expect(thaneList.payload.orders.some((o: any) => o.orderId === order.orderId)).toBe(false);
    const parelList = await callHandler(ordersHandler, { method: 'GET', token: parelGuard });
    expect(parelList.payload.orders.some((o: any) => o.orderId === order.orderId)).toBe(true);

    const approve = (token: string) =>
      callHandler(ordersHandler, { token, body: { action: 'approve-exit', orderId: order.orderId } });
    expect((await approve(thaneGuard)).statusCode).toBe(404);
    const ok = await approve(parelGuard);
    expect(ok.statusCode).toBe(200);

    const check = (await pg.query<any>(
      `SELECT ec.result, ec.guard_employee_id, s.employee_id AS guard
       FROM exit_checks ec LEFT JOIN staff s ON s.id = ec.guard_staff_id WHERE ec.order_id = $1`,
      [order.orderId]
    )).rows;
    expect(check).toEqual([{ result: 'PASS', guard_employee_id: 'GRD-P', guard: 'GRD-P' }]);

    const counter = await callHandler(ordersHandler, {
      token: thaneGuard,
      body: { action: 'send-to-counter', orderId: order.orderId },
    });
    expect(counter.statusCode).toBe(404);
  });
});

describe('trust changes are logged', () => {
  it('penalises an unpaid item once per order, however often it is scanned', async () => {
    const order = await saveOrder(PAREL, [line('111', 100, 1)]);
    const before = (await db.dbGetUser(SHOPPER))!.trustScore;
    const scan = (token: string) =>
      callHandler(ordersHandler, { token, body: { action: 'reverse-spot-scan', orderId: order.orderId, scannedBarcode: '333' } });

    expect((await scan(thaneGuard)).statusCode).toBe(404);
    for (let i = 0; i < 3; i++) {
      const r = await scan(parelGuard);
      expect(r.payload.status).toBe('UNPAID_THEFT_CAUGHT');
    }
    expect((await db.dbGetUser(SHOPPER))!.trustScore).toBe(before - 15);

    const events = await db.dbListTrustEvents(SHOPPER);
    const spot = events.filter((e) => e.reason === 'SPOT_SCAN_UNPAID');
    expect(spot).toHaveLength(1);
    expect(spot[0]).toMatchObject({ delta: -15, score_after: before - 15, order_id: order.orderId });
    expect(spot[0].branch_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(spot[0].staff_id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('logs staff trust changes and keeps the shopper record in step', async () => {
    const before = (await db.dbGetUser(SHOPPER))!.trustScore;
    const r = await callHandler(authHandler, {
      token: parelManager,
      body: { action: 'adjust-trust', phone: SHOPPER, trustDelta: 5 },
    });
    expect(r.statusCode).toBe(200);
    const [latest] = await db.dbListTrustEvents(SHOPPER);
    expect(latest).toMatchObject({ reason: 'STAFF_ADJUST', delta: 5, score_after: before + 5 });
    const shopper = (await pg.query<any>(`SELECT trust_score FROM shoppers WHERE phone = $1`, [SHOPPER])).rows[0];
    expect(shopper.trust_score).toBe(before + 5);
  });

  it('erases the shopper record and trust history when the account is deleted', async () => {
    const order = await saveOrder(PAREL, [line('111', 100, 1)]);
    await db.dbDeleteShopperAccount(SHOPPER);
    expect((await pg.query(`SELECT 1 FROM shoppers WHERE phone = $1`, [SHOPPER])).rows).toEqual([]);
    expect(await db.dbListTrustEvents(SHOPPER)).toEqual([]);
    const row = await orderRow(order.orderId);
    expect(row.shopper_id).toBeNull();
    expect(row.customer_phone).toBe('DELETED');
    expect(Number(row.total_paise)).toBe(10000);
  });
});
