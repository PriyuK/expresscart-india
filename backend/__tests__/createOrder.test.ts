import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({
  products: {} as Record<string, any>,
  users: {} as Record<string, any>,
  familyRooms: {} as Record<string, any>,
  savedOrders: [] as any[],
}));

const rzp = vi.hoisted(() => ({ created: [] as any[] }));

vi.mock('../db/database', async () => {
  const actual = await vi.importActual<typeof import('../db/database')>('../db/database');
  return {
    ...actual,
    SEED_PRODUCTS_BY_BARCODE: {},
    dbGetProductByBarcode: vi.fn(async (barcode: string) => db.products[barcode] || null),
    dbGetUser: vi.fn(async (phone: string) => db.users[phone] || null),
    dbGetFamilyRoom: vi.fn(async (pin: string) => db.familyRooms[pin] || null),
    dbGetCatalogAndStores: vi.fn(async () => ({ stores: [], products: [] })),
    dbSaveOrder: vi.fn(async (pass: any) => {
      db.savedOrders.push(pass);
      return pass;
    }),
  };
});

vi.mock('../lib/razorpay', async () => {
  const actual = await vi.importActual<typeof import('../lib/razorpay')>('../lib/razorpay');
  return {
    ...actual,
    createRazorpayClient: () => ({
      keyId: 'rzp_test_key',
      keySecret: 'unused',
      client: {
        orders: {
          create: async (params: any) => {
            rzp.created.push(params);
            return { id: 'order_TEST123', amount: params.amount, currency: params.currency };
          },
        },
      },
    }),
    withRazorpayRetry: (op: () => Promise<any>) => op(),
  };
});

import handler from '../api/create-order';
import { signSessionToken } from '../lib/auth';
import { verifyExitPassSignature } from '../db/database';

function call(body: Record<string, any>, token?: string) {
  const req: any = {
    method: 'POST',
    headers: token ? { authorization: `Bearer ${token}` } : {},
    body,
  };
  const res: any = {
    statusCode: 0,
    payload: undefined,
    setHeader: () => res,
    status(code: number) {
      res.statusCode = code;
      return res;
    },
    json(payload: unknown) {
      res.payload = payload;
      return res;
    },
    end: () => res,
  };
  return Promise.resolve(handler(req, res)).then(() => res);
}

const shopperToken = () =>
  signSessionToken({ role: 'SHOPPER', phone: '9000000001', name: 'Test Shopper' });

beforeEach(() => {
  db.products = {
    '8900000000017': {
      barcode: '8900000000017',
      name: 'Atta 5 kg',
      storePrice: 250,
      mrp: 300,
      weightGrams: 5000,
      offerType: 'NONE',
    },
    '8900000000024': {
      barcode: '8900000000024',
      name: 'Biscuits',
      storePrice: 40,
      mrp: 45,
      weightGrams: 200,
      offerType: 'BOGO',
    },
  };
  db.users = {};
  db.familyRooms = {};
  db.savedOrders = [];
  rzp.created = [];
});

describe('POST /api/create-order', () => {
  it('charges the database price, ignoring prices sent by the phone', async () => {
    const res = await call(
      {
        cart1Items: [
          { barcode: '8900000000017', quantity: 1, storePrice: 1, mrp: 1 },
          { barcode: '8900000000024', quantity: 2, storePrice: 1 },
        ],
      },
      shopperToken()
    );

    expect(res.statusCode).toBe(200);
    // 250 + (2 × 40 with BOGO → 40) = 290 rupees = 29000 paise
    expect(rzp.created[0].amount).toBe(29000);
    const saved = db.savedOrders[0];
    expect(saved.totalPrice).toBe(290);
    expect(saved.paymentStatus).toBe('PENDING');
    expect(verifyExitPassSignature(saved)).toBe(true);
  });

  it('rejects unknown barcodes', async () => {
    const res = await call(
      { cart1Items: [{ barcode: '0000000000000', quantity: 1, storePrice: 10 }] },
      shopperToken()
    );
    expect(res.statusCode).toBe(400);
    expect(rzp.created).toHaveLength(0);
  });

  it('requires a phone number or session', async () => {
    const res = await call({ cart1Items: [{ barcode: '8900000000017', quantity: 1 }] });
    expect(res.statusCode).toBe(401);
  });

  it('sends low-trust shoppers to the counter', async () => {
    db.users['9000000001'] = { phone: '9000000001', name: 'Low Trust', trustScore: 20 };
    const res = await call(
      { cart1Items: [{ barcode: '8900000000017', quantity: 1 }] },
      shopperToken()
    );
    expect(res.statusCode).toBe(403);
    expect(rzp.created).toHaveLength(0);
  });

  it('refuses to charge a family cart twice', async () => {
    db.familyRooms['4321'] = { paidOrderId: 'EXP-IN-111111', paidByName: 'Parent' };
    const res = await call(
      {
        familySessionCode: '4321',
        cart1Items: [{ barcode: '8900000000017', quantity: 1 }],
      },
      shopperToken()
    );
    expect(res.statusCode).toBe(409);
    expect(res.payload.code).toBe('FAMILY_ALREADY_PAID');
    expect(rzp.created).toHaveLength(0);
  });

  it('rejects an empty cart', async () => {
    const res = await call({ cart1Items: [] }, shopperToken());
    expect(res.statusCode).toBe(400);
  });
});
