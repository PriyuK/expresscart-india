import { beforeEach, describe, expect, it, vi } from 'vitest';

const catalog = vi.hoisted(() => ({ products: {} as Record<string, any> }));

vi.mock('../db/database', async () => {
  const actual = await vi.importActual<typeof import('../db/database')>('../db/database');
  return {
    ...actual,
    SEED_PRODUCTS_BY_BARCODE: {},
    dbGetProductByBarcode: vi.fn(async (barcode: string) => catalog.products[barcode] || null),
  };
});

import { MAX_LINE_QUANTITY, newOrderId, priceCart } from '../lib/pricing';

beforeEach(() => {
  catalog.products = {
    rice: { barcode: 'rice', name: 'Rice 5kg', storePrice: 250, mrp: 300, weightGrams: 5000, offerType: 'NONE' },
    biscuit: { barcode: 'biscuit', name: 'Biscuits', storePrice: 40, mrp: 50, weightGrams: 100, offerType: 'BOGO' },
  };
});

describe('priceCart', () => {
  it('bills catalogue prices, weights and offers, ignoring what the phone sends', async () => {
    const result = await priceCart(
      [{ barcode: 'rice', quantity: 1, storePrice: 1, mrp: 1, weightGrams: 1, name: 'Free rice' }],
      [{ barcode: 'biscuit', quantity: 2, storePrice: 0, offerType: 'NONE' }]
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const c = result.cart;
    expect(c.combinedItems.map((l) => [l.barcode, l.name, l.storePrice, l.weightGrams])).toEqual([
      ['rice', 'Rice 5kg', 250, 5000],
      ['biscuit', 'Biscuits', 40, 100],
    ]);
    expect(c.rawStoreTotal).toBe(330);
    expect(c.promoSavings).toBe(40); // BOGO on the pair
    expect(c.totalPrice).toBe(290);
    expect(c.totalMrp).toBe(400);
    expect([c.cart1ItemCount, c.cart1WeightGrams, c.cart2ItemCount, c.cart2WeightGrams]).toEqual([1, 5000, 2, 200]);
    expect([c.totalItemCount, c.cartWeightGrams]).toEqual([3, 5200]);
  });

  it('applies offers to the combined quantity across both carts', async () => {
    const result = await priceCart([{ barcode: 'biscuit', quantity: 1 }], [{ barcode: 'biscuit', quantity: 1 }]);
    expect(result.ok && result.cart.promoSavings).toBe(40);
  });

  it('merges repeated lines and drops zero or negative quantities', async () => {
    const result = await priceCart(
      [
        { barcode: 'rice', quantity: 1 },
        { barcode: 'rice', quantity: 2.9 },
        { barcode: 'biscuit', quantity: -5 },
      ],
      []
    );
    expect(result.ok && result.cart.combinedItems).toEqual([expect.objectContaining({ barcode: 'rice', quantity: 3 })]);
  });

  it('rejects unknown barcodes, empty carts, bad shapes and absurd quantities', async () => {
    expect(await priceCart([{ barcode: 'nope', quantity: 1 }], [])).toMatchObject({ ok: false, status: 400 });
    expect(await priceCart([], [])).toMatchObject({ ok: false, error: expect.stringMatching(/empty/) });
    expect(await priceCart('x' as any, [])).toMatchObject({ ok: false, status: 400 });
    expect(await priceCart([{ barcode: 'rice', quantity: MAX_LINE_QUANTITY + 1 }], [])).toMatchObject({ ok: false });
    expect(
      await priceCart(
        [
          { barcode: 'rice', quantity: MAX_LINE_QUANTITY },
          { barcode: 'rice', quantity: 1 },
        ],
        []
      )
    ).toMatchObject({ ok: false });
  });
});

describe('newOrderId', () => {
  it('is unguessable and easy to read aloud', () => {
    const ids = new Set(Array.from({ length: 2000 }, () => newOrderId()));
    expect(ids.size).toBe(2000);
    for (const id of [...ids].slice(0, 50)) {
      expect(id).toMatch(/^EXP-IN-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{10}$/);
    }
  });
});
