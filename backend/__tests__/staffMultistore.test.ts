import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Phase 2c-1: staff on the multi-store tables, against a real (in-process)
 * Postgres with every migration applied and legacy data backfilled.
 */
vi.mock('@neondatabase/serverless', async () => (await import('./pgliteNeon')).neonModule);

import { pg, runner } from './pgliteNeon';
import { runLegacyBackfill, runMigrations } from '../db/migrate';
import { hashSecret, verifySessionToken } from '../lib/auth';
import { callHandler } from './helpers';

const saved = process.env.DATABASE_URL;
let db: typeof import('../db/database');
let authHandler: (req: any, res: any) => unknown;
let ordersHandler: (req: any, res: any) => unknown;
const PIN = '482913';

async function staffRows(employeeId: string) {
  return (
    await pg.query<any>(
      `SELECT s.*, b.name AS branch_name, o.slug FROM staff s
       JOIN organizations o ON o.id = s.org_id LEFT JOIN branches b ON b.id = s.branch_id
       WHERE s.employee_id = $1 ORDER BY s.is_active DESC`,
      [employeeId]
    )
  ).rows;
}

async function login(employeeId: string, pin = PIN) {
  return callHandler(authHandler, { body: { action: 'staff-login', employeeId, staffPin: pin } });
}

beforeAll(async () => {
  await runMigrations(runner, { log: () => {} });
  const { hash, salt } = hashSecret(PIN);
  await pg.query(`
    INSERT INTO stores (id, name, short_name, chain, city, lane, latitude, longitude, catalog_version, created_at) VALUES
      ('reliance-bkc', 'Reliance Smart BKC', 'BKC', 'Reliance Smart', 'Mumbai', 'L1', 19.06, 72.86, 'v1', '2026-01-01'),
      ('dmart-parel', 'DMart Parel', 'Parel', 'DMart', 'Mumbai', 'L2', 19.0, 72.8, 'v1', '2026-01-02'),
      ('dmart-thane', 'DMart Thane', 'Thane', 'DMart', 'Thane', 'L3', 19.2, 72.9, 'v1', '2026-01-03')`);
  await pg.query(
    `INSERT INTO staff_accounts (employee_id, phone, name, assigned_store, pin_hash, pin_salt, is_active, is_manager) VALUES
      ('MGR-001', '9800000001', 'Shreyal', 'Dmart', $1, $2, TRUE, TRUE),
      ('GRD-PAREL', '9800000002', 'Parel Guard', 'DMart Parel', $1, $2, TRUE, FALSE),
      ('MGR-THANE', '9800000003', 'Thane Manager', 'DMart Thane', $1, $2, TRUE, TRUE),
      ('EMP-101', '9800000004', 'Demo', 'DMart Parel', $1, $2, FALSE, FALSE)`,
    [hash, salt]
  );
  await runLegacyBackfill(runner);

  process.env.DATABASE_URL = 'postgresql://user:pass@fake-host.example/neondb';
  vi.resetModules();
  db = await import('../db/database');
  authHandler = (await import('../api/auth')).default;
  ordersHandler = (await import('../api/orders')).default;
}, 60000);

afterAll(async () => {
  if (saved === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = saved;
});

beforeEach(async () => {
  await pg.query('DELETE FROM rate_limits');
});

describe('staff on the new tables', () => {
  it('reads staff from the staff table with branch and role', async () => {
    const mgr = await db.dbGetStaffByEmployeeId('mgr-001');
    // "Dmart" matched no store, so the backfill used the oldest branch
    expect(mgr).toMatchObject({ role: 'BRANCH_MANAGER', isManager: true, assignedStore: 'Reliance Smart BKC' });
    expect(mgr?.branchId).toMatch(/^[0-9a-f-]{36}$/);
    const guard = await db.dbGetStaffByEmployeeId('GRD-PAREL');
    expect(guard).toMatchObject({ role: 'GUARD', isManager: false, assignedStore: 'DMart Parel' });
  });

  it('moves a manager to another chain; the backfill does not undo it', async () => {
    const mgr = (await db.dbGetStaffByEmployeeId('MGR-001'))!;
    const parel = (await db.dbListBranches()).find((b) => b.name === 'DMart Parel')!;
    const moved = await db.dbUpsertStaffAccount({ ...mgr, branchId: parel.id, assignedStore: parel.name });
    expect(moved).toMatchObject({ branchId: parel.id, assignedStore: 'DMart Parel', orgSlug: 'dmart' });

    let rows = await staffRows('MGR-001');
    expect(rows.filter((r) => r.is_active).map((r) => r.branch_name)).toEqual(['DMart Parel']);
    expect(rows.find((r) => r.slug !== 'dmart')?.is_active).toBe(false);
    const legacy = (await pg.query<any>(`SELECT assigned_store FROM staff_accounts WHERE employee_id = 'MGR-001'`)).rows[0];
    expect(legacy.assigned_store).toBe('DMart Parel');

    await runLegacyBackfill(runner);
    rows = await staffRows('MGR-001');
    expect(rows.filter((r) => r.is_active).map((r) => [r.branch_name, r.role])).toEqual([['DMart Parel', 'BRANCH_MANAGER']]);
    expect((await db.dbGetStaffByEmployeeId('MGR-001'))?.assignedStore).toBe('DMart Parel');
  });

  it('keeps new roles across a backfill re-run', async () => {
    const guard = (await db.dbGetStaffByEmployeeId('GRD-PAREL'))!;
    await db.dbUpsertStaffAccount({ ...guard, role: 'FLOOR_STAFF' });
    await runLegacyBackfill(runner);
    expect((await db.dbGetStaffByEmployeeId('GRD-PAREL'))?.role).toBe('FLOOR_STAFF');
    await db.dbUpsertStaffAccount({ ...guard, role: 'GUARD' });
  });

  it('refuses unknown branches and phone numbers already in use', async () => {
    const guard = (await db.dbGetStaffByEmployeeId('GRD-PAREL'))!;
    await expect(
      db.dbUpsertStaffAccount({ ...guard, branchId: null, assignedStore: 'Nowhere Mart' })
    ).rejects.toMatchObject({ code: 'BRANCH_NOT_FOUND' });
    await expect(
      db.dbUpsertStaffAccount({ ...guard, employeeId: 'NEW-1', id: undefined, phone: '9800000003' })
    ).rejects.toMatchObject({ code: 'PHONE_TAKEN' });
    expect(await staffRows('NEW-1')).toEqual([]);
  });
});

describe('staff sign-in and actions', () => {
  it('signs in with branch and role in the session, without writing a shopper profile', async () => {
    const r = await login('GRD-PAREL');
    expect(r.statusCode).toBe(200);
    expect(r.payload.staff).toMatchObject({ role: 'GUARD', branchName: 'DMart Parel' });
    const session = verifySessionToken(r.payload.sessionToken)!;
    expect(session).toMatchObject({ role: 'STORE_STAFF', staffRole: 'GUARD', isManager: false, assignedStore: 'DMart Parel' });
    expect(session.branchId).toMatch(/^[0-9a-f-]{36}$/);
    expect(session.orgId).toMatch(/^[0-9a-f-]{36}$/);
    const users = (await pg.query(`SELECT 1 FROM users WHERE phone = '9800000002'`)).rows;
    expect(users).toEqual([]);
    const row = (await staffRows('GRD-PAREL'))[0];
    expect(row.last_login_at).not.toBeNull();
  });

  it('refuses inactive staff', async () => {
    expect((await login('EMP-101')).statusCode).toBe(401);
  });

  it('lets a branch manager add floor roles to their own branch only', async () => {
    const token = (await login('MGR-001')).payload.sessionToken;
    const add = (body: Record<string, unknown>) =>
      callHandler(authHandler, {
        token,
        body: { action: 'create-staff', employeeId: 'FLR-1', name: 'Floor One', phone: '9800000010', staffPin: '1234', ...body },
      });

    let r = await add({ staffRole: 'FLOOR_STAFF' });
    expect(r.statusCode).toBe(200);
    expect(r.payload.staff).toMatchObject({ role: 'FLOOR_STAFF', assignedStore: 'DMart Parel' });

    r = await add({ employeeId: 'MGR-2', phone: '9800000011', staffRole: 'BRANCH_MANAGER' });
    expect(r.statusCode).toBe(403);
    expect(r.payload.code).toBe('ROLE_NOT_ALLOWED');

    // Another branch's manager cannot be taken over
    r = await add({ employeeId: 'MGR-THANE', phone: '9800000012' });
    expect(r.statusCode).toBe(409);

    // Phone already used by another staff member
    r = await add({ employeeId: 'FLR-2', phone: '9800000003' });
    expect(r.statusCode).toBe(409);
    expect(r.payload.code).toBe('PHONE_TAKEN');
  });

  it('does not let a guard add staff', async () => {
    const token = (await login('GRD-PAREL')).payload.sessionToken;
    const r = await callHandler(authHandler, {
      token,
      body: { action: 'create-staff', employeeId: 'X-1', name: 'X', phone: '9800000020', staffPin: '1234' },
    });
    expect(r.statusCode).toBe(403);
    expect(r.payload.code).toBe('ROLE_REQUIRED');
  });

  it('does not let floor staff change trust scores', async () => {
    const token = (await login('FLR-1', '1234')).payload.sessionToken;
    const r = await callHandler(authHandler, {
      token,
      body: { action: 'adjust-trust', phone: '9811111111', trustDelta: -30 },
    });
    expect(r.statusCode).toBe(403);
  });

  it("only accepts a manager PIN from the guard's own branch", async () => {
    const guardToken = (await login('GRD-PAREL')).payload.sessionToken;
    const orderId = 'EXP-IN-OVERRIDE01';
    // A paid pass issued three hours ago: long expired
    const pass: any = {
      type: 'EXPRESSCART_EXIT_PASS',
      orderId,
      storeName: 'DMart Parel',
      timestamp: new Date(Date.now() - 3 * 3600_000).toISOString(),
      upiRef: 'u',
      paymentMethod: 'UPI',
      customerName: 'Shopper',
      customerPhone: '9811111111',
      customerTrustScore: 95,
      totalPrice: 100,
      totalMrp: 120,
      totalSavings: 20,
      promoSavings: 0,
      totalItemCount: 1,
      cartWeightGrams: 100,
      isFamilyOrder: false,
      cart1ItemCount: 1,
      cart1WeightGrams: 100,
      cart2ItemCount: 0,
      cart2WeightGrams: 0,
      auditItems: [],
      allPaidItems: [],
      securityFlags: [],
      actualPhysicalItemsInCart: [],
      exitVerified: false,
      requiresCounterCheckout: false,
      verificationMode: 'QR_GATE_SCAN',
      counterStatus: 'NONE',
      paymentStatus: 'PAID',
    };
    pass.signature = db.signExitPassPayload(pass);
    await db.dbSaveOrder(pass);
    await pg.query(`UPDATE orders SET created_at = NOW() - INTERVAL '3 hours' WHERE order_id = $1`, [orderId]);
    const approve = (managerEmployeeId: string) =>
      callHandler(ordersHandler, {
        token: guardToken,
        body: { action: 'approve-exit', orderId, overrideExpired: true, overrideReason: 'Card machine was down', managerEmployeeId, managerPin: PIN },
      });

    const otherBranch = await approve('MGR-THANE');
    expect(otherBranch.statusCode).toBe(401);
    expect(otherBranch.payload.code).toBe('MANAGER_APPROVAL_INVALID');

    const sameBranch = await approve('MGR-001');
    expect(sameBranch.statusCode).toBe(200);
  });

  it('records sensitive actions in the audit log', async () => {
    const entries = await db.dbListAuditLog({ limit: 100 });
    const actions = entries.map((e) => e.action);
    expect(actions).toContain('STAFF_LOGIN');
    expect(actions).toContain('STAFF_CREATE');
    expect(actions).toContain('EXIT_PASS_OVERRIDE');
    const override = entries.find((e) => e.action === 'EXIT_PASS_OVERRIDE')!;
    expect(override).toMatchObject({ actorType: 'STAFF', actorId: 'GRD-PAREL', entityId: 'EXP-IN-OVERRIDE01' });
    expect(override.after).toMatchObject({ approvedBy: 'MGR-001', viaManagerPin: true });
    expect(override.branchId).toMatch(/^[0-9a-f-]{36}$/);
    // PIN hashes never reach the audit log
    expect(JSON.stringify(entries)).not.toMatch(/pin_?hash|pinSalt/i);
  });
});
