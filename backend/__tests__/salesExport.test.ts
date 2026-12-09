import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

/**
 * Phase 3b: daily sales export, on a real in-process Postgres with every
 * migration applied. Day boundaries are India time.
 */
vi.mock('@neondatabase/serverless', async () => (await import('./pgliteNeon')).neonModule);

import { pg, runner } from './pgliteNeon';
import { runLegacyBackfill, runMigrations } from '../db/migrate';
import { hashSecret } from '../lib/auth';
import { readXlsxRows } from '../lib/xlsx';
import { callHandler } from './helpers';

const PIN = '482913';
const PAREL = 'DMart Parel';
const THANE = 'DMart Thane';
const DAY = '2026-12-08';

let db: typeof import('../db/database');
let exportLib: typeof import('../lib/salesExport');
let handler: (req: any, res: any) => unknown;
const tokens: Record<string, string> = {};
const saved = process.env.DATABASE_URL;

const item = (barcode: string, storePrice: number, quantity: number, offerType = 'NONE', gstPercent = 5) => ({
  barcode, name: `Item ${barcode}`, quantity, storePrice, mrp: storePrice + 10, weightGrams: 500,
  offerType, gstPercent, cartSlot: 1,
});

let seq = 0;
async function order(store: string, at: string, items: any[], overrides: Record<string, any> = {}) {
  seq += 1;
  const gross = items.reduce((s, i) => s + i.storePrice * i.quantity, 0);
  const promo = overrides.promoSavings ?? 0;
  const pass: any = {
    type: 'EXPRESSCART_EXIT_PASS', orderId: `EXP-IN-SALES${String(seq).padStart(4, '0')}`, storeName: store,
    timestamp: at, upiRef: `upi-${seq}`, paymentMethod: 'UPI', customerName: 'Shopper', customerPhone: '9811100001',
    customerTrustScore: 95, totalPrice: gross - promo, totalMrp: gross + 10, totalSavings: 10, promoSavings: promo,
    totalItemCount: items.reduce((s, i) => s + i.quantity, 0), cartWeightGrams: 500, isFamilyOrder: false,
    cart1ItemCount: items.length, cart1WeightGrams: 500, cart2ItemCount: 0, cart2WeightGrams: 0,
    auditItems: items, allPaidItems: items, securityFlags: [], actualPhysicalItemsInCart: [],
    exitVerified: true, requiresCounterCheckout: false, verificationMode: 'QR_GATE_SCAN', counterStatus: 'NONE',
    paymentStatus: 'PAID', ...overrides,
  };
  pass.signature = db.signExitPassPayload(pass);
  await db.dbSaveOrder(pass);
  await pg.query('UPDATE orders SET created_at = $2 WHERE order_id = $1', [pass.orderId, at]);
  return pass.orderId as string;
}

const ids: Record<string, string> = {};
const get = (query: Record<string, string>, who = 'MGR-PAREL') =>
  callHandler(handler, { method: 'GET', token: tokens[who], query });

beforeAll(async () => {
  await runMigrations(runner, { log: () => {} });
  const { hash, salt } = hashSecret(PIN);
  await pg.query(`
    INSERT INTO stores (id, name, short_name, chain, city, lane, latitude, longitude, catalog_version, created_at) VALUES
      ('dmart-parel', '${PAREL}', 'Parel', 'DMart', 'Mumbai', 'L2', 19.0, 72.8, 'v1', '2026-01-02'),
      ('dmart-thane', '${THANE}', 'Thane', 'DMart', 'Thane', 'L3', 19.2, 72.9, 'v1', '2026-01-03')`);
  await pg.query(
    `INSERT INTO staff_accounts (employee_id, phone, name, assigned_store, pin_hash, pin_salt, is_active, is_manager) VALUES
       ('MGR-PAREL', '9800000201', 'Parel Manager', '${PAREL}', $1, $2, TRUE, TRUE),
       ('GRD-PAREL', '9800000202', 'Parel Guard', '${PAREL}', $1, $2, TRUE, FALSE),
       ('MGR-THANE', '9800000203', 'Thane Manager', '${THANE}', $1, $2, TRUE, TRUE)`,
    [hash, salt]
  );
  await runLegacyBackfill(runner);

  process.env.DATABASE_URL = 'postgresql://user:pass@fake-host.example/neondb';
  vi.resetModules();
  db = await import('../db/database');
  exportLib = await import('../lib/salesExport');
  handler = (await import('../api/sales-export')).default;
  const auth = (await import('../api/auth')).default;
  for (const id of ['MGR-PAREL', 'GRD-PAREL', 'MGR-THANE']) {
    tokens[id] = (await callHandler(auth, { body: { action: 'staff-login', employeeId: id, staffPin: PIN } })).payload.sessionToken;
  }

  // 8 Dec in India runs from 7 Dec 18:30 UTC to 8 Dec 18:30 UTC
  ids.early = await order(PAREL, '2026-12-07T18:45:00Z', [item('222', 50, 2, 'BUY_2_EXTRA_10_OFF'), item('333', 200, 1)], { promoSavings: 10 });
  ids.counter = await order(PAREL, '2026-12-08T04:30:00Z', [item('555', 80, 1)], { paymentMethod: 'Pay at Counter', requiresCounterCheckout: true });
  ids.unpaid = await order(PAREL, '2026-12-08T05:00:00Z', [item('666', 70, 1)], { paymentStatus: 'PENDING' });
  ids.late = await order(PAREL, '2026-12-08T18:20:00Z', [item('444', 100, 1, 'NONE', 18)], { refundStatus: 'PROCESSED', refundAmount: 50 });
  ids.nextDay = await order(PAREL, '2026-12-08T18:40:00Z', [item('777', 30, 1)]);
  ids.dayBefore = await order(PAREL, '2026-12-07T18:20:00Z', [item('888', 30, 1)]);
  ids.thane = await order(THANE, '2026-12-08T06:00:00Z', [item('999', 40, 1)]);
}, 60000);

afterAll(() => {
  if (saved === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = saved;
});

describe('one store, one India day', () => {
  it('exports only app-paid sales from that day, with GST backed out', async () => {
    const branch = (await db.dbResolveBranch(PAREL))!;
    const e = await exportLib.buildSalesExport(branch, DAY);

    expect(e.orders.map((o) => o.orderId).sort()).toEqual([ids.early, ids.counter, ids.unpaid, ids.late].sort());
    expect(new Set(e.lines.map((l) => l.orderId))).toEqual(new Set([ids.early, ids.late]));
    expect(e.orders.find((o) => o.orderId === ids.counter)?.treatment).toBe('COUNTER_BILLED');
    expect(e.orders.find((o) => o.orderId === ids.unpaid)?.treatment).toBe('UNPAID');
    expect(e.orders.find((o) => o.orderId === ids.early)?.time).toBe('00:15');
    expect(e.orders.find((o) => o.orderId === ids.late)?.time).toBe('23:50');

    expect(e.totals).toEqual({
      ordersExported: 2,
      ordersCounterBilled: 1,
      ordersUnpaid: 1,
      units: 4,
      grossPaise: 40000,
      discountPaise: 1000, // 10% off two ₹50 items
      netPaise: 39000,
      chargedPaise: 39000,
      gstPaise: 429 + 952 + 1525,
      refundedPaise: 5000,
    });
    expect(e.gst).toEqual([
      { percent: 5, taxablePaise: 9000 - 429 + 20000 - 952, gstPaise: 429 + 952, netPaise: 29000 },
      { percent: 18, taxablePaise: 10000 - 1525, gstPaise: 1525, netPaise: 10000 },
    ]);
    // Lines agree with what was charged, so no reconciliation note
    expect(e.orders.find((o) => o.orderId === ids.early)?.note).toBe('');
  });

  it('gives each store its own sales', async () => {
    const e = await exportLib.buildSalesExport((await db.dbResolveBranch(THANE))!, DAY);
    expect(e.orders.map((o) => o.orderId)).toEqual([ids.thane]);
  });
});

describe('GET /api/sales-export', () => {
  it('downloads an Excel file for the manager’s own store', async () => {
    const r = await get({ date: DAY });
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toContain('spreadsheetml');
    expect(r.headers['content-disposition']).toContain(`expresscart-sales-dmart-parel-${DAY}.xlsx`);
    const summary = readXlsxRows(new Uint8Array(r.payload));
    expect(summary).toContainEqual(['Store', PAREL]);
    expect(summary).toContainEqual(['Net sales (incl. GST)', '390.00']);
    expect(summary).toContainEqual(['Billed on the store till (not exported)', '1']);

    const audit = (await db.dbListAuditLog()).find((a) => a.action === 'SALES_EXPORT');
    expect(audit?.after).toMatchObject({ day: DAY, format: 'xlsx', orders: 2, netPaise: 39000 });
  });

  it('downloads the lines as CSV', async () => {
    const r = await get({ date: DAY, format: 'csv' });
    expect(r.statusCode).toBe(200);
    const rows = String(r.payload).replace(/^﻿/, '').trim().split('\r\n');
    expect(rows).toHaveLength(1 + 3);
    expect(rows[0]).toMatch(/^Date,Time \(IST\),Order no,Order ID/);
    expect(rows.slice(1).every((l) => l.startsWith(`${DAY},`))).toBe(true);
  });

  it('keeps managers to their own store and refuses guards', async () => {
    const thane = await get({ date: DAY, format: 'json', branch: PAREL }, 'MGR-THANE');
    expect(thane.payload.branch.name).toBe(THANE);
    expect(thane.payload.orders.map((o: any) => o.orderId)).toEqual([ids.thane]);
    expect((await get({ date: DAY }, 'GRD-PAREL')).statusCode).toBe(403);
  });

  it('rejects bad and future dates', async () => {
    expect((await get({ date: '08-12-2026' })).statusCode).toBe(400);
    expect((await get({ date: '2099-01-01' })).statusCode).toBe(400);
    expect((await get({ date: DAY, format: 'pdf' })).statusCode).toBe(400);
  });
});
