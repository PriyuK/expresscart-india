import { describe, expect, it } from 'vitest';
import {
  evaluateCartOffers,
  evaluateLegacyLine,
  evaluateLineOffers,
  type OfferDefinition,
} from './offers';
import { rupeesToPaise } from './money';

/** The offer maths as it was before the engine (copied verbatim, rupees). */
function legacyDiscount(storePrice: number, offer: string, quantity: number): number {
  if (offer === 'BOGO') return Math.floor(quantity / 2) * storePrice;
  if (offer === 'BUY_2_EXTRA_10_OFF' && quantity >= 2) return Math.round(storePrice * quantity * 0.1);
  if (offer === 'BUY_3_GET_15_OFF' && quantity >= 3) return Math.round(storePrice * quantity * 0.15);
  return 0;
}

function legacyHint(offer: string, quantity: number): string | null {
  if (offer === 'BOGO') return quantity % 2 === 1 ? 'Add 1 more to get it free' : null;
  if (offer === 'BUY_2_EXTRA_10_OFF') return quantity === 1 ? 'Add 1 more to save 10%' : null;
  if (offer === 'BUY_3_GET_15_OFF') return quantity > 0 && quantity < 3 ? `Add ${3 - quantity} more to save 15%` : null;
  return null;
}

const LEGACY_TYPES = ['NONE', 'BOGO', 'BUY_2_EXTRA_10_OFF', 'BUY_3_GET_15_OFF'];

describe('legacy parity', () => {
  it('gives the same discount as the old maths for whole-rupee prices', () => {
    const mismatches: string[] = [];
    for (const offer of LEGACY_TYPES) {
      for (let price = 1; price <= 600; price++) {
        for (let qty = 0; qty <= 12; qty++) {
          const expected = legacyDiscount(price, offer, qty);
          const actual = evaluateLegacyLine(price * 100, qty, offer).discountPaise / 100;
          if (actual !== expected) mismatches.push(`${offer} ₹${price} x${qty}: ${actual} vs ${expected}`);
        }
      }
    }
    expect(mismatches.length, mismatches.slice(0, 10).join("\n")).toBe(0);
  });

  it('gives the same discount for prices with paise', () => {
    const mismatches: string[] = [];
    for (const offer of LEGACY_TYPES) {
      for (let p = 1; p <= 60000; p += 7) {
        const price = p / 100;
        for (let qty = 1; qty <= 6; qty++) {
          const expected = legacyDiscount(price, offer, qty);
          const actual = evaluateLegacyLine(rupeesToPaise(price), qty, offer).discountPaise / 100;
          if (Math.abs(actual - expected) > 1e-9) mismatches.push(`${offer} ₹${price} x${qty}: ${actual} vs ${expected}`);
        }
      }
    }
    expect(mismatches.length, mismatches.slice(0, 10).join("\n")).toBe(0);
  });

  it('gives the same upsell hints', () => {
    for (const offer of LEGACY_TYPES) {
      for (let qty = 0; qty <= 8; qty++) {
        expect(evaluateLegacyLine(5000, qty, offer).upsellHint, `${offer} x${qty}`).toBe(legacyHint(offer, qty));
      }
    }
  });

  it('keeps the shopper-facing text', () => {
    expect(evaluateLegacyLine(4000, 2, 'BOGO').applied[0].text).toBe('Buy 1 get 1 free applied (-₹40)');
    expect(evaluateLegacyLine(5000, 2, 'BUY_2_EXTRA_10_OFF').applied[0].text).toBe('10% deal applied (-₹10)');
    expect(evaluateLegacyLine(10000, 3, 'BUY_3_GET_15_OFF').applied[0].text).toBe('15% deal applied (-₹45)');
    expect(evaluateLegacyLine(10000, 3, 'NONE').applied).toEqual([]);
    expect(evaluateLegacyLine(10000, 3, 'SOMETHING_ELSE').discountPaise).toBe(0);
  });
});

const line = (barcode: string, rupees: number, quantity: number) => ({
  barcode,
  unitPricePaise: rupees * 100,
  quantity,
});

describe('item offers', () => {
  it('PERCENT_OFF and FLAT_OFF', () => {
    const pct: OfferDefinition = { id: 'p', name: '20% off', rule: { type: 'PERCENT_OFF', percentOff: 20 } };
    expect(evaluateLineOffers(line('a', 99, 3), [pct], { rounding: 'PAISE' }).discountPaise).toBe(5940);
    const flat: OfferDefinition = { id: 'f', name: '₹5 off', rule: { type: 'FLAT_OFF', amountPaise: 500 } };
    expect(evaluateLineOffers(line('a', 30, 4), [flat]).discountPaise).toBe(2000);
    // capped at the unit price
    const big: OfferDefinition = { id: 'f', name: 'big', rule: { type: 'FLAT_OFF', amountPaise: 99999 } };
    expect(evaluateLineOffers(line('a', 30, 2), [big]).netPaise).toBe(0);
  });

  it('BUY_X_GET_Y variants', () => {
    const b2g1: OfferDefinition = { id: 'x', name: 'B2G1', rule: { type: 'BUY_X_GET_Y', buyQty: 2, getQty: 1, getPercentOff: 100 } };
    expect(evaluateLineOffers(line('a', 10, 2), [b2g1]).discountPaise).toBe(0);
    expect(evaluateLineOffers(line('a', 10, 2), [b2g1]).upsellHint).toBe('Add 1 more to get it free');
    expect(evaluateLineOffers(line('a', 10, 3), [b2g1]).discountPaise).toBe(1000);
    expect(evaluateLineOffers(line('a', 10, 7), [b2g1]).discountPaise).toBe(2000);
    const half: OfferDefinition = { id: 'h', name: 'half', rule: { type: 'BUY_X_GET_Y', buyQty: 1, getQty: 1, getPercentOff: 50 } };
    expect(evaluateLineOffers(line('a', 10, 4), [half]).discountPaise).toBe(1000);
  });

  it('ignores inactive and out-of-window offers', () => {
    const now = new Date('2026-12-09T10:00:00Z');
    const base = { name: 'x', rule: { type: 'PERCENT_OFF', percentOff: 10 } as const };
    const offers: OfferDefinition[] = [
      { id: '1', ...base, isActive: false },
      { id: '2', ...base, startsAt: '2026-12-10T00:00:00Z' },
      { id: '3', ...base, endsAt: '2026-12-09T10:00:00Z' },
    ];
    expect(evaluateLineOffers(line('a', 100, 1), offers, { now }).discountPaise).toBe(0);
    offers.push({ id: '4', ...base, startsAt: '2026-12-01T00:00:00Z', endsAt: '2026-12-31T00:00:00Z' });
    expect(evaluateLineOffers(line('a', 100, 1), offers, { now }).discountPaise).toBe(1000);
  });

  it('applies the highest priority first and stacks only stackable offers', () => {
    const a: OfferDefinition = { id: 'a', name: 'A', priority: 1, rule: { type: 'PERCENT_OFF', percentOff: 10 } };
    const b: OfferDefinition = { id: 'b', name: 'B', priority: 5, rule: { type: 'FLAT_OFF', amountPaise: 500 } };
    let r = evaluateLineOffers(line('x', 100, 1), [a, b]);
    expect(r.applied.map((o) => o.offerId)).toEqual(['b']);
    r = evaluateLineOffers(line('x', 100, 1), [{ ...a, stackable: true }, { ...b, stackable: true }]);
    expect(r.applied.map((o) => o.offerId)).toEqual(['b', 'a']);
    expect(r.discountPaise).toBe(1500);
  });
});

describe('cart offers', () => {
  it('matches item offers by barcode and adds COMBO and BASKET', () => {
    const offers: OfferDefinition[] = [
      { id: 'bogo', name: 'BOGO', barcodes: ['milk'], rule: { type: 'BUY_X_GET_Y', buyQty: 1, getQty: 1, getPercentOff: 100 } },
      { id: 'combo', name: 'Bread + jam', rule: { type: 'COMBO', items: [{ barcode: 'bread', qty: 1 }, { barcode: 'jam', qty: 1 }], comboPricePaise: 10000 } },
      { id: 'basket', name: '5% over ₹300', rule: { type: 'BASKET', minBasketPaise: 30000, percentOff: 5, maxDiscountPaise: 5000 } },
    ];
    const r = evaluateCartOffers(
      [line('milk', 30, 2), line('bread', 45, 2), line('jam', 80, 1), line('rice', 200, 1)],
      offers
    );
    expect(r.grossPaise).toBe(6000 + 9000 + 8000 + 20000);
    expect(r.itemDiscountPaise).toBe(3000); // one free milk
    expect(r.cartOffers.map((o) => [o.offerId, o.discountPaise])).toEqual([
      ['combo', 2500], // one set: 45 + 80 - 100
      ['basket', 1900], // 5% of ₹375 = ₹18.75, rounded to ₹19
    ]);
    expect(r.netPaise).toBe(r.grossPaise - 3000 - 2500 - 1900);
  });

  it('skips the basket offer below the minimum', () => {
    const offers: OfferDefinition[] = [
      { id: 'basket', name: '₹50 off over ₹500', rule: { type: 'BASKET', minBasketPaise: 50000, amountOffPaise: 5000 } },
    ];
    expect(evaluateCartOffers([line('a', 499, 1)], offers).totalDiscountPaise).toBe(0);
    expect(evaluateCartOffers([line('a', 500, 1)], offers).totalDiscountPaise).toBe(5000);
  });
});
