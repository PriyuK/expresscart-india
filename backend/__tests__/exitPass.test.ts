import { describe, expect, it } from 'vitest';
import {
  computeBackendPromoDiscount,
  signExitPassPayload,
  verifyExitPassSignature,
} from '../db/database';

function makePass(overrides: Record<string, any> = {}) {
  const base = {
    orderId: 'EXP-IN-123456',
    storeName: 'Pilot Store #01',
    totalPrice: 540,
    totalItemCount: 4,
    cartWeightGrams: 2300,
    customerPhone: '9000000001',
  };
  const pass: any = { ...base, ...overrides };
  if (!('signature' in overrides)) {
    pass.signature = signExitPassPayload(base);
  }
  return pass;
}

describe('exit pass signatures', () => {
  it('accepts a server-signed pass', () => {
    expect(verifyExitPassSignature(makePass())).toBe(true);
  });

  it.each([
    ['total price lowered', { totalPrice: 1 }],
    ['item count changed', { totalItemCount: 1 }],
    ['cart weight changed', { cartWeightGrams: 100 }],
    ['different customer', { customerPhone: '9000000002' }],
    ['different order', { orderId: 'EXP-IN-999999' }],
  ])('rejects a pass with %s', (_label, change) => {
    const pass = makePass();
    Object.assign(pass, change);
    expect(verifyExitPassSignature(pass)).toBe(false);
  });

  it('rejects client-built SIG- passes', () => {
    expect(
      verifyExitPassSignature(makePass({ signature: 'SIG-EXP-IN-123456-540-4-2300' }))
    ).toBe(false);
  });

  it('rejects a missing or made-up HMAC signature', () => {
    expect(verifyExitPassSignature(makePass({ signature: '' }))).toBe(false);
    expect(
      verifyExitPassSignature(makePass({ signature: 'HMAC-SHA256-0000000000000000' }))
    ).toBe(false);
  });
});

describe('promo discounts', () => {
  it.each([
    ['NONE', 100, 5, 0],
    ['BOGO', 100, 1, 0],
    ['BOGO', 100, 2, 100],
    ['BOGO', 100, 5, 200],
    ['BUY_2_EXTRA_10_OFF', 100, 1, 0],
    ['BUY_2_EXTRA_10_OFF', 100, 2, 20],
    ['BUY_3_GET_15_OFF', 100, 2, 0],
    ['BUY_3_GET_15_OFF', 100, 3, 45],
  ] as const)('%s at ₹%i × %i saves ₹%i', (offerType, storePrice, qty, expected) => {
    expect(computeBackendPromoDiscount({ storePrice, offerType }, qty)).toBe(expected);
  });
});
