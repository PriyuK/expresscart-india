import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

/**
 * Regression test: when Postgres is configured, no database function may fall
 * through to the local JSON file (which refuses to run when deployed or when a
 * DATABASE_URL is set). A fake Postgres returns empty results for everything,
 * so every "not found" and "after write" path is exercised.
 */
const queries: string[] = [];
vi.mock('@neondatabase/serverless', () => ({
  neon: () => {
    const sql = (strings: TemplateStringsArray) => {
      queries.push(strings.join('?'));
      return Promise.resolve([]);
    };
    return sql;
  },
}));

const saved = { DATABASE_URL: process.env.DATABASE_URL, VERCEL_ENV: process.env.VERCEL_ENV };
let db: typeof import('../db/database');

beforeAll(async () => {
  process.env.DATABASE_URL = 'postgresql://user:pass@fake-host.example/neondb';
  process.env.VERCEL_ENV = 'production';
  vi.resetModules();
  db = await import('../db/database');
});

afterAll(() => {
  process.env.DATABASE_URL = saved.DATABASE_URL;
  process.env.VERCEL_ENV = saved.VERCEL_ENV;
  if (saved.DATABASE_URL === undefined) delete process.env.DATABASE_URL;
  if (saved.VERCEL_ENV === undefined) delete process.env.VERCEL_ENV;
});

const order: any = {
  orderId: 'ORD-1',
  customerPhone: '9876543210',
  customerName: 'Test',
  storeId: 'S1',
  items: [],
  totalAmount: 100,
  createdAt: new Date().toISOString(),
  paymentEvents: [],
};
const event: any = { event: 'payment.captured', at: new Date().toISOString() };

const calls: Array<[string, () => Promise<unknown>]> = [
  ['getDatabaseHealth', () => db.getDatabaseHealth()],
  ['dbGetCatalogAndStores', () => db.dbGetCatalogAndStores()],
  ['dbUpsertStore', () => db.dbUpsertStore({ id: 'S1', name: 'Store' } as any)],
  ['dbBulkUpsertProducts', () => db.dbBulkUpsertProducts([{ barcode: '1', name: 'P' } as any])],
  ['dbDeleteProduct', () => db.dbDeleteProduct('1')],
  ['dbUpsertProduct', () => db.dbUpsertProduct({ barcode: '1', name: 'P' } as any)],
  ['dbGetProductByBarcode', () => db.dbGetProductByBarcode('1')],
  ['dbGetUser', () => db.dbGetUser('9876543210')],
  ['dbUpsertUser', () => db.dbUpsertUser({ phone: '9876543210', name: 'T' } as any)],
  ['dbDeleteShopperAccount', () => db.dbDeleteShopperAccount('9876543210')],
  ['dbGetFamilyRoom', () => db.dbGetFamilyRoom('1234')],
  ['dbUpsertFamilyRoom', () => db.dbUpsertFamilyRoom('1234', { session: { sessionId: 'F1', hostName: 'H', hostPhone: '9876543210', memberName: 'M', isActive: true }, cart1Items: [], cart2Items: [], updatedAt: new Date().toISOString() } as any)],
  ['dbMarkFamilyRoomPaid', () => db.dbMarkFamilyRoomPaid('1234', order)],
  ['dbSaveOrder', () => db.dbSaveOrder(order)],
  ['dbGetOrder', () => db.dbGetOrder('ORD-1')],
  ['dbGetOrderByRazorpayId', () => db.dbGetOrderByRazorpayId('order_1')],
  ['dbMarkOrderPaidByRazorpayId', () => db.dbMarkOrderPaidByRazorpayId({ razorpayOrderId: 'order_1', razorpayPaymentId: 'pay_1' })],
  ['dbRecordRazorpayPaymentEvent', () => db.dbRecordRazorpayPaymentEvent({ razorpayOrderId: 'order_1', eventEntry: event })],
  ['dbMarkOrderVerified', () => db.dbMarkOrderVerified('ORD-1', 'MGR-001')],
  ['dbSendOrderToCounter', () => db.dbSendOrderToCounter('ORD-1')],
  ['dbGetOrderByRazorpayPaymentId', () => db.dbGetOrderByRazorpayPaymentId('pay_1')],
  ['dbUpdateOrderRefundStatus', () => db.dbUpdateOrderRefundStatus({ razorpayPaymentId: 'pay_1', refundStatus: 'PROCESSED' } as any)],
  ['dbVerifyOrderWithPhysicalBill', () => db.dbVerifyOrderWithPhysicalBill({ orderId: 'ORD-1', physicalBillRef: 'B1', resolutionType: 'COUNTER_HANDOFF_PAID', staffId: 'MGR-001' })],
  ['dbGetRecentOrders', () => db.dbGetRecentOrders()],
  ['dbSaveOtpChallenge', () => db.dbSaveOtpChallenge('9876543210', 'h', 's', new Date().toISOString())],
  ['dbGetOtpChallenge', () => db.dbGetOtpChallenge('9876543210')],
  ['dbIncrementOtpAttempts', () => db.dbIncrementOtpAttempts('9876543210')],
  ['dbDeleteOtpChallenge', () => db.dbDeleteOtpChallenge('9876543210')],
  ['dbGetStaffByEmployeeId', () => db.dbGetStaffByEmployeeId('MGR-001')],
  ['dbUpsertStaffAccount', () => db.dbUpsertStaffAccount({ employeeId: 'MGR-001', phone: '9876543210', name: 'M', assignedStore: 'S', pinHash: 'h', pinSalt: 's', isActive: true, isManager: true })],
  ['dbRecordStaffLogin', () => db.dbRecordStaffLogin('00000000-0000-0000-0000-000000000000')],
  ['dbListBranches', () => db.dbListBranches()],
  ['dbWriteAudit', () => db.dbWriteAudit({ actorType: 'STAFF', action: 'TEST', entity: 'test' })],
  ['dbListAuditLog', () => db.dbListAuditLog()],
  ['dbGetBranchConfigSource', () => db.dbGetBranchConfigSource('S1')],
  ['dbResolveBranch', () => db.dbResolveBranch('S1')],
  ['dbRecordTrustEvent', () => db.dbRecordTrustEvent({ phone: '9876543210', delta: -5, scoreAfter: 90, reason: 'TEST' })],
  ['dbListTrustEvents', () => db.dbListTrustEvents('9876543210')],
];

describe('database functions with Postgres configured', () => {
  it.each(calls)('%s never falls back to the local JSON file', async (_name, call) => {
    await expect(call()).resolves.not.toThrow();
  });

  it('actually talked to Postgres', () => {
    expect(queries.some((q) => q.includes('staff_accounts'))).toBe(true);
  });
});
