import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Phase 4b: floor tasks and recorded gate overrides, on a real in-process
 * Postgres with every migration applied.
 */
vi.mock('@neondatabase/serverless', async () => (await import('./pgliteNeon')).neonModule);

import { pg, runner } from './pgliteNeon';
import { runLegacyBackfill, runMigrations } from '../db/migrate';
import { hashSecret } from '../lib/auth';
import { callHandler, shopperToken } from './helpers';

const PIN = '482913';
const PAREL = 'DMart Parel';
const THANE = 'DMart Thane';

let db: typeof import('../db/database');
let tasksHandler: (req: any, res: any) => unknown;
let ordersHandler: (req: any, res: any) => unknown;
const token: Record<string, string> = {};
const saved = process.env.DATABASE_URL;

function product(barcode: string, storePrice: number): any {
  return {
    barcode, name: `Item ${barcode}`, brand: 'Test', unit: '1 pc', category: 'Staples', mrp: storePrice + 10,
    storePrice, weightGrams: 500, emoji: 'TT', bgColor: '#fff', accentColor: '#000', aisle: 'A1', gstPercent: 5,
    offerType: 'NONE', packageColorHex: '#f00', packageColorName: 'red', priceSource: 'STORE_POS',
  };
}

const list = async (who = 'FLR-PAREL') => (await callHandler(tasksHandler, { method: 'GET', token: token[who] })).payload;
const post = (body: Record<string, unknown>, who = 'FLR-PAREL') => callHandler(tasksHandler, { token: token[who], body });
const stock = async (barcode: string, store = PAREL) =>
  (await pg.query<any>(
    `SELECT bp.stock_qty, bp.id FROM branch_products bp JOIN branches b ON b.id = bp.branch_id WHERE b.name = $1 AND bp.barcode = $2`,
    [store, barcode]
  )).rows[0];
const setStock = (barcode: string, qty: number | null, reorder: number | null = null) =>
  pg.query(
    `UPDATE branch_products bp SET stock_qty = $2, reorder_level = $3 FROM branches b
     WHERE b.id = bp.branch_id AND b.name = $4 AND bp.barcode = $1`,
    [barcode, qty, reorder, PAREL]
  );

beforeAll(async () => {
  await runMigrations(runner, { log: () => {} });
  const { hash, salt } = hashSecret(PIN);
  await pg.query(`
    INSERT INTO stores (id, name, short_name, chain, city, lane, latitude, longitude, catalog_version, created_at) VALUES
      ('dmart-parel', '${PAREL}', 'Parel', 'DMart', 'Mumbai', 'L2', 19.0, 72.8, 'v1', '2026-01-02'),
      ('dmart-thane', '${THANE}', 'Thane', 'DMart', 'Thane', 'L3', 19.2, 72.9, 'v1', '2026-01-03')`);
  await pg.query(
    `INSERT INTO staff_accounts (employee_id, phone, name, assigned_store, pin_hash, pin_salt, is_active, is_manager) VALUES
       ('MGR-PAREL', '9800000301', 'Parel Manager', '${PAREL}', $1, $2, TRUE, TRUE),
       ('FLR-PAREL', '9800000302', 'Ravi', '${PAREL}', $1, $2, TRUE, FALSE),
       ('GRD-PAREL', '9800000303', 'Parel Guard', '${PAREL}', $1, $2, TRUE, FALSE),
       ('MGR-THANE', '9800000304', 'Thane Manager', '${THANE}', $1, $2, TRUE, TRUE)`,
    [hash, salt]
  );
  await runLegacyBackfill(runner);
  await pg.query(`UPDATE staff SET role = 'FLOOR_STAFF' WHERE employee_id = 'FLR-PAREL'`);

  process.env.DATABASE_URL = 'postgresql://user:pass@fake-host.example/neondb';
  vi.resetModules();
  db = await import('../db/database');
  tasksHandler = (await import('../api/floor-tasks')).default;
  ordersHandler = (await import('../api/orders')).default;
  const auth = (await import('../api/auth')).default;
  await db.dbBulkUpsertProducts([product('111', 100), product('222', 50), product('333', 200)]);
  for (const id of ['MGR-PAREL', 'FLR-PAREL', 'GRD-PAREL', 'MGR-THANE']) {
    token[id] = (await callHandler(auth, { body: { action: 'staff-login', employeeId: id, staffPin: PIN } })).payload.sessionToken;
  }
  token.SHOPPER = shopperToken('9811100009');
}, 60000);

afterAll(() => {
  if (saved === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = saved;
});

beforeEach(async () => {
  await pg.query('DELETE FROM rate_limits');
});

describe('restock tasks', () => {
  it('opens one task per low-stock product, using its reorder level or the store default (5)', async () => {
    await setStock('111', null); // stock not tracked: never a task
    await setStock('222', 2);
    await setStock('333', 8, 10);
    const first = await list();
    expect(first.enabled).toBe(true);
    const restocks = first.tasks.filter((t: any) => t.type === 'RESTOCK');
    expect(restocks.map((t: any) => t.product.barcode).sort()).toEqual(['222', '333']);
    // Listing again does not duplicate
    expect((await list()).tasks.filter((t: any) => t.type === 'RESTOCK')).toHaveLength(2);
  });

  it('claim, then done with a count: adds stock and records the movement', async () => {
    const task = (await list()).tasks.find((t: any) => t.product?.barcode === '222');
    const claimed = await post({ action: 'claim', taskId: task.id });
    expect(claimed.payload.task).toMatchObject({ status: 'IN_PROGRESS', assignedTo: { employeeId: 'FLR-PAREL' } });

    const done = await post({ action: 'done', taskId: task.id, restockQty: 20 });
    expect(done.payload.task.status).toBe('DONE');
    expect((await stock('222')).stock_qty).toBe(22);
    const moves = await pg.query<any>(
      `SELECT sm.delta, sm.reason, s.employee_id FROM stock_movements sm LEFT JOIN staff s ON s.id = sm.staff_id
       WHERE sm.ref_id = $1`,
      [task.id]
    );
    expect(moves.rows).toEqual([{ delta: 20, reason: 'RESTOCK', employee_id: 'FLR-PAREL' }]);

    expect((await post({ action: 'done', taskId: task.id, restockQty: 5 })).statusCode).toBe(409);
    const after = await list();
    expect(after.tasks.filter((t: any) => t.product?.barcode === '222' && t.status !== 'DONE')).toEqual([]);
  });

  it('closes an untouched automatic task when stock recovers some other way', async () => {
    await setStock('333', 30, 10);
    const tasks = (await list()).tasks;
    expect(tasks.find((t: any) => t.product?.barcode === '333')).toBeUndefined();
  });
});

describe('who can do what', () => {
  it('lets anyone report a shelf tag once, keeps guards from doing tasks and floor staff from cancelling', async () => {
    const a = await post({ action: 'create', type: 'PRICE_TAG', barcode: '111', note: 'Tag says ₹120' }, 'GRD-PAREL');
    expect(a.statusCode).toBe(200);
    const again = await post({ action: 'create', type: 'PRICE_TAG', barcode: '111' }, 'MGR-PAREL');
    expect(again.payload.task.id).toBe(a.payload.task.id);
    expect((await post({ action: 'create', type: 'PRICE_TAG', barcode: '999' })).statusCode).toBe(404);
    expect((await post({ action: 'create', type: 'PRICE_TAG' })).statusCode).toBe(400);

    expect((await post({ action: 'claim', taskId: a.payload.task.id }, 'GRD-PAREL')).statusCode).toBe(403);
    expect((await post({ action: 'cancel', taskId: a.payload.task.id }, 'FLR-PAREL')).statusCode).toBe(403);
    expect((await post({ action: 'cancel', taskId: a.payload.task.id }, 'MGR-PAREL')).payload.task.status).toBe('CANCELLED');
  });

  it('keeps each store to its own tasks', async () => {
    const parelTask = (await post({ action: 'create', type: 'SPILL', note: 'Aisle 3' })).payload.task;
    expect((await list('MGR-THANE')).tasks.find((t: any) => t.id === parelTask.id)).toBeUndefined();
    expect((await post({ action: 'done', taskId: parelTask.id }, 'MGR-THANE')).statusCode).toBe(404);
    expect((await post({ action: 'done', taskId: 'not-a-uuid' })).statusCode).toBe(404);
  });
});

describe('shopper help requests', () => {
  it('puts a help request at the top, limits repeats and respects the store setting', async () => {
    const help = (body: Record<string, unknown> = {}) =>
      callHandler(tasksHandler, { token: token.SHOPPER, body: { action: 'help', store: PAREL, note: 'Cannot find ghee', ...body } });
    expect((await help()).statusCode).toBe(200);
    const top = (await list()).tasks[0];
    expect(top).toMatchObject({ type: 'CUSTOMER_HELP', note: 'Cannot find ghee', createdBy: 'shopper ••0009' });

    expect((await help()).statusCode).toBe(200);
    expect((await help()).statusCode).toBe(200);
    expect((await help()).statusCode).toBe(429);

    await pg.query('DELETE FROM rate_limits');
    expect((await help({ store: 'Nowhere' })).statusCode).toBe(404);
    expect((await callHandler(tasksHandler, { body: { action: 'help', store: PAREL } })).statusCode).toBe(401);

    await pg.query(`UPDATE branches SET settings = '{"modules":{"floorTasks":false}}' WHERE name = $1`, [PAREL]);
    expect((await help()).statusCode).toBe(409);
    expect((await list()).enabled).toBe(false);
    await pg.query(`UPDATE branches SET settings = '{}' WHERE name = $1`, [PAREL]);
  });
});

describe('gate override', () => {
  it('saves the reason and approver on the exit check, and keeps them when the order changes later', async () => {
    const pass: any = {
      type: 'EXPRESSCART_EXIT_PASS', orderId: 'EXP-IN-OVERRIDE4B', storeName: PAREL,
      timestamp: new Date(Date.now() - 3 * 3600_000).toISOString(), upiRef: 'u', paymentMethod: 'UPI',
      customerName: 'Shopper', customerPhone: '9811100009', customerTrustScore: 95, totalPrice: 50, totalMrp: 60,
      totalSavings: 10, promoSavings: 0, totalItemCount: 1, cartWeightGrams: 500, isFamilyOrder: false,
      cart1ItemCount: 1, cart1WeightGrams: 500, cart2ItemCount: 0, cart2WeightGrams: 0,
      auditItems: [], allPaidItems: [{ barcode: '222', name: 'Item 222', quantity: 1, storePrice: 50, mrp: 60, gstPercent: 5 }],
      securityFlags: [], actualPhysicalItemsInCart: [], exitVerified: false, requiresCounterCheckout: false,
      verificationMode: 'QR_GATE_SCAN', counterStatus: 'NONE', paymentStatus: 'PAID',
    };
    pass.signature = db.signExitPassPayload(pass);
    await db.dbSaveOrder(pass);
    await pg.query(`UPDATE orders SET created_at = NOW() - INTERVAL '3 hours' WHERE order_id = $1`, [pass.orderId]);

    const r = await callHandler(ordersHandler, {
      token: token['GRD-PAREL'],
      body: {
        action: 'approve-exit', orderId: pass.orderId, overrideExpired: true,
        overrideReason: 'Shopper was stuck at the counter queue', managerEmployeeId: 'MGR-PAREL', managerPin: PIN,
      },
    });
    expect(r.statusCode).toBe(200);

    const check = async () =>
      (await pg.query<any>(
        `SELECT ec.result, ec.reason, s.employee_id AS approver, ec.guard_employee_id
         FROM exit_checks ec LEFT JOIN staff s ON s.id = ec.override_by WHERE ec.order_id = $1`,
        [pass.orderId]
      )).rows;
    expect(await check()).toEqual([
      { result: 'OVERRIDE', reason: 'Shopper was stuck at the counter queue', approver: 'MGR-PAREL', guard_employee_id: 'GRD-PAREL' },
    ]);

    // A later change to the order (e.g. a refund) re-runs the mirror; the override stays
    await pg.query(`SELECT expresscart_sync_order($1)`, [pass.orderId]);
    expect((await check())[0]).toMatchObject({ result: 'OVERRIDE', approver: 'MGR-PAREL' });

    const audit = (await db.dbListAuditLog()).find((a) => a.action === 'EXIT_PASS_OVERRIDE' && a.entityId === pass.orderId);
    expect(audit?.after).toMatchObject({ approvedBy: 'MGR-PAREL', reason: 'Shopper was stuck at the counter queue' });
  });
});
