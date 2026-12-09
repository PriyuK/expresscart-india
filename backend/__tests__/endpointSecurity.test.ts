/**
 * Phase 2a: access rules and rate limits on the live endpoints, run against the
 * local development database (a temp file per test file, see setup.ts).
 */
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import authHandler from '../api/auth';
import catalogHandler from '../api/catalog';
import familyHandler from '../api/family';
import ordersHandler from '../api/orders';
import orderStatusHandler from '../api/order-status/[order_id]';
import {
  _resetMemoryRateLimits,
  dbGetUser,
  dbSaveOrder,
  dbUpsertProduct,
  dbUpsertUser,
  signExitPassPayload,
} from '../db/database';
import { callHandler, shopperToken, staffToken } from './helpers';

const ALICE = '9000000101';
const BOB = '9000000102';
const CAROL = '9000000103';
const product: any = {
  barcode: '8901000000011',
  name: 'Test Atta 5kg',
  brand: 'Test',
  unit: '5kg',
  category: 'Staples',
  mrp: 300,
  storePrice: 260,
  weightGrams: 5000,
  emoji: 'x',
  bgColor: '#fff',
  accentColor: '#000',
  aisle: 'A1',
  gstPercent: 5,
  offerType: 'NONE',
  packageColorHex: '#f00',
  packageColorName: 'red',
};

beforeAll(async () => {
  await dbUpsertProduct(product);
});

const guard = () => staffToken({ employeeId: 'EMP-102', isManager: false });
const manager = () => staffToken({ employeeId: 'EMP-101', isManager: true });

async function saveOrder(overrides: Record<string, any> = {}) {
  const orderId = overrides.orderId || `EXP-IN-T${Math.random().toString(36).slice(2, 10).toUpperCase()}`;
  const base: any = {
    type: 'EXPRESSCART_EXIT_PASS',
    orderId,
    storeName: 'Reliance/DMart Express Pilot - Store #01',
    timestamp: new Date().toISOString(),
    upiRef: 'u',
    paymentMethod: 'UPI',
    customerName: 'Alice',
    customerPhone: ALICE,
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
    ...overrides,
  };
  base.signature = signExitPassPayload(base);
  return dbSaveOrder(base);
}

beforeEach(() => _resetMemoryRateLimits());

describe('orders: reading', () => {
  it('needs a session; shoppers only see their own orders', async () => {
    const order = await saveOrder();
    const get = (token?: string) =>
      callHandler(ordersHandler, { method: 'GET', query: { orderId: order.orderId }, token });

    expect((await get()).statusCode).toBe(401);
    expect((await get(shopperToken(BOB))).statusCode).toBe(404);
    expect((await get(shopperToken(ALICE))).statusCode).toBe(200);
    expect((await get(guard())).statusCode).toBe(200);
  });
});

describe('orders: counter checkout', () => {
  it('needs a signed-in shopper and bills catalogue prices, not phone prices', async () => {
    const body = {
      action: 'checkout',
      requiresCounterCheckout: true,
      customerPhone: BOB,
      cart1Items: [{ barcode: product.barcode, quantity: 2, storePrice: 1, weightGrams: 1 }],
    };
    expect((await callHandler(ordersHandler, { body })).statusCode).toBe(401);

    const res = await callHandler(ordersHandler, { body, token: shopperToken(ALICE) });
    expect(res.statusCode).toBe(200);
    const pass = res.payload.exitPass;
    expect(pass.customerPhone).toBe(ALICE); // from the session, not the body
    expect(pass.allPaidItems[0].storePrice).toBe(product.storePrice);
    expect(pass.cartWeightGrams).toBe(product.weightGrams * 2);
    expect(pass.orderId).toMatch(/^EXP-IN-[A-Z0-9]{10}$/);
    expect(pass.signature).toMatch(/^HMAC-SHA256-/);
  });

  it('never raises trust: repeating counter checkouts cannot farm points', async () => {
    await dbUpsertUser({ phone: CAROL, name: 'Carol', role: 'SHOPPER', isVerified: true, trustScore: 50, walletBalance: 0, verifiedAt: new Date().toISOString() } as any);
    for (let i = 0; i < 3; i += 1) {
      await callHandler(ordersHandler, {
        body: { action: 'checkout', requiresCounterCheckout: true, cart1Items: [{ barcode: product.barcode, quantity: 1 }] },
        token: shopperToken(CAROL),
      });
    }
    expect((await dbGetUser(CAROL))?.trustScore).toBe(50);
  });
});

describe('orders: gate', () => {
  const expired = () => saveOrder({ timestamp: new Date(Date.now() - 3 * 3600_000).toISOString() });
  const approve = (orderId: string, token: string, extra: Record<string, any> = {}) =>
    callHandler(ordersHandler, { body: { action: 'approve-exit', orderId, overrideExpired: true, overrideReason: 'Shopper was held at the counter', ...extra }, token });

  it('an expired pass needs a manager: guard alone is refused, wrong PIN is refused', async () => {
    const order = await expired();
    expect((await approve(order.orderId, guard())).payload.code).toBe('MANAGER_APPROVAL_REQUIRED');
    expect((await approve(order.orderId, guard(), { managerEmployeeId: 'EMP-101', managerPin: '0000' })).statusCode).toBe(401);
    // EMP-102 is not a manager, so their own PIN cannot approve
    expect((await approve(order.orderId, guard(), { managerEmployeeId: 'EMP-102', managerPin: '2048' })).statusCode).toBe(401);
  });

  it('an expired pass is approved with a manager PIN or by a signed-in manager', async () => {
    const a = await expired();
    const viaPin = await approve(a.orderId, guard(), { managerEmployeeId: 'emp-101', managerPin: '4819' });
    expect(viaPin.statusCode).toBe(200);
    expect(viaPin.payload.exitPass.verifiedByStaffId).toBe('EMP-102');

    const b = await expired();
    expect((await approve(b.orderId, manager())).statusCode).toBe(200);
  });

  it('an override needs a reason', async () => {
    const order = await expired();
    const r = await approve(order.orderId, manager(), { overrideReason: ' ' });
    expect(r.statusCode).toBe(400);
    expect(r.payload.code).toBe('OVERRIDE_REASON_REQUIRED');
  });

  it('manager PIN guessing is rate-limited', async () => {
    const order = await expired();
    const codes: number[] = [];
    for (let i = 0; i < 6; i += 1) {
      codes.push((await approve(order.orderId, guard(), { managerEmployeeId: 'EMP-101', managerPin: `11${i}1` })).statusCode);
    }
    expect(codes).toEqual([401, 401, 401, 401, 401, 429]);
  });

  it('ignores a pass supplied by the phone in reverse spot-scan', async () => {
    const res = await callHandler(ordersHandler, {
      body: {
        action: 'reverse-spot-scan',
        orderId: 'EXP-IN-DOESNOTEXIST',
        scannedBarcode: product.barcode,
        fallbackPass: { orderId: 'x', allPaidItems: [{ barcode: product.barcode }] },
      },
      token: guard(),
    });
    expect(res.statusCode).toBe(404);
  });
});

describe('staff login and OTP rate limits', () => {
  it('locks an employee ID after 5 wrong PINs', async () => {
    const codes: number[] = [];
    for (let i = 0; i < 6; i += 1) {
      const res = await callHandler(authHandler, {
        body: { action: 'staff-login', employeeId: 'EMP-102', staffPin: `99${i}9` },
      });
      codes.push(res.statusCode);
    }
    expect(codes).toEqual([401, 401, 401, 401, 401, 429]);
    // Even the right PIN waits for the window to pass
    const right = await callHandler(authHandler, { body: { action: 'staff-login', employeeId: 'EMP-102', staffPin: '2048' } });
    expect(right.statusCode).toBe(429);
  });

  it('limits OTP sends per IP across different phone numbers', async () => {
    const codes: number[] = [];
    for (let i = 0; i < 21; i += 1) {
      const res = await callHandler(authHandler, {
        body: { action: 'send-otp', phone: `91000${String(i).padStart(5, '0')}` },
        ip: '198.51.100.7',
      });
      codes.push(res.statusCode);
    }
    expect(codes.slice(0, 20).every((c) => c === 200)).toBe(true);
    expect(codes[20]).toBe(429);
  });
});

describe('trust changes', () => {
  const adjust = (token: string, trustDelta: number) =>
    callHandler(authHandler, { body: { action: 'adjust-trust', phone: ALICE, trustDelta }, token });

  it('guards can penalise or add +1; bigger changes need a manager', async () => {
    await dbUpsertUser({ phone: ALICE, name: 'Alice', role: 'SHOPPER', isVerified: true, trustScore: 80, walletBalance: 0, verifiedAt: new Date().toISOString() } as any);
    expect((await adjust(guard(), -30)).statusCode).toBe(200);
    expect((await adjust(guard(), 1)).statusCode).toBe(200);
    expect((await adjust(guard(), 44)).payload.code).toBe('MANAGER_REQUIRED');
    expect((await adjust(guard(), -31)).statusCode).toBe(403);
    expect((await adjust(manager(), 44)).statusCode).toBe(200);
    expect((await dbGetUser(ALICE))?.trustScore).toBe(95);
  });
});

describe('catalogue writes', () => {
  it('only managers can change products or prices', async () => {
    const body = { action: 'upsert-product', product: { ...product, storePrice: 1 } };
    expect((await callHandler(catalogHandler, { body, token: guard() })).statusCode).toBe(403);
    expect((await callHandler(catalogHandler, { body, token: shopperToken(ALICE) })).statusCode).toBe(403);
  });
});

describe('create-staff', () => {
  it('managers add staff only to their own store and cannot take over a manager account', async () => {
    const body = (extra: Record<string, any>) => ({
      action: 'create-staff',
      employeeId: 'EMP-300',
      name: 'New Guard',
      phone: '9000000300',
      staffPin: '123456',
      ...extra,
    });
    const elsewhere = await callHandler(authHandler, { body: body({ assignedStore: 'Other Store' }), token: manager() });
    expect(elsewhere.statusCode).toBe(403);
    const ok = await callHandler(authHandler, { body: body({}), token: manager() });
    expect(ok.statusCode).toBe(200);
    expect(ok.payload.staff.assignedStore).toBe('Reliance/DMart Express Pilot - Store #01');
    const takeover = await callHandler(authHandler, { body: body({ employeeId: 'EMP-101', phone: '9000000301' }), token: manager() });
    expect(takeover.statusCode).toBe(409);
    expect((await callHandler(authHandler, { body: body({ employeeId: 'EMP-301' }), token: guard() })).statusCode).toBe(403);
  });
});

describe('family mode', () => {
  const family = (token: string | undefined, body: Record<string, any>) => callHandler(familyHandler, { body, token });

  it('needs sign-in; only the two members can read or change the room', async () => {
    expect((await family(undefined, { action: 'create' })).statusCode).toBe(401);

    const created = await family(shopperToken(ALICE, 'Alice'), {
      action: 'create',
      hostPhone: CAROL, // ignored: the host is whoever is signed in
      pinCode: '1234', // ignored: the server picks the PIN
      cart1Items: [{ barcode: 'a', quantity: 1 }],
    });
    expect(created.statusCode).toBe(200);
    const pin = created.payload.room.session.pinCode;
    expect(created.payload.room.session.hostPhone).toBe(ALICE);

    expect((await family(shopperToken(BOB), { action: 'join', pinCode: pin })).statusCode).toBe(200);
    expect((await family(shopperToken(CAROL), { action: 'join', pinCode: pin })).payload.code).toBe('FAMILY_FULL');

    const outsiderRead = await callHandler(familyHandler, { method: 'GET', query: { pinCode: pin }, token: shopperToken(CAROL) });
    expect(outsiderRead.statusCode).toBe(404);
    expect((await family(shopperToken(CAROL), { action: 'close', pinCode: pin })).statusCode).toBe(404);

    // Bob (cart #2) cannot overwrite Alice's cart #1
    await family(shopperToken(BOB), { action: 'sync', pinCode: pin, cart1Items: [], cart2Items: [{ barcode: 'b', quantity: 2 }] });
    const read = await callHandler(familyHandler, { method: 'GET', query: { pinCode: pin }, token: shopperToken(ALICE) });
    expect(read.payload.room.cart1Items).toEqual([{ barcode: 'a', quantity: 1 }]);
    expect(read.payload.room.cart2Items).toEqual([{ barcode: 'b', quantity: 2 }]);
  });

  it('PIN guessing is rate-limited per shopper', async () => {
    const codes: number[] = [];
    for (let i = 0; i < 11; i += 1) {
      codes.push((await family(shopperToken(CAROL), { action: 'join', pinCode: String(1000 + i) })).statusCode);
    }
    expect(codes.slice(0, 10).every((c) => c === 404)).toBe(true);
    expect(codes[10]).toBe(429);
  });
});

describe('order-status', () => {
  it('needs a session and refuses other shoppers before contacting Razorpay', async () => {
    await saveOrder({ razorpayOrderId: 'order_STATUS1' });
    const call = (token?: string) =>
      callHandler(orderStatusHandler, { method: 'GET', query: { order_id: 'order_STATUS1' }, token });
    expect((await call()).statusCode).toBe(401);
    expect((await call(shopperToken(BOB))).statusCode).toBe(404);
  });
});
