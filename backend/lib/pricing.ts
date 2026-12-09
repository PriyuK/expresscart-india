/**
 * Server-side cart pricing. The phone only says *which* barcodes and *how many*;
 * names, prices, weights and offers always come from the store catalogue. Used by
 * online payment (create-order) and the counter checkout so both bill the same.
 */
import * as crypto from 'crypto';
import {
  computeBackendPromoDiscount,
  dbGetBranchProduct,
  dbGetProductByBarcode,
  dbResolveBranch,
  SEED_PRODUCTS_BY_BARCODE,
} from '../db/database';

export const MAX_LINE_QUANTITY = 99;
export const MAX_CART_LINES = 200;

export interface PricedLine {
  barcode: string;
  name: string;
  brand?: string;
  unit?: string;
  storePrice: number;
  mrp: number;
  weightGrams: number;
  gstPercent?: number;
  offerType: string;
  offerTag?: string;
  emoji?: string;
  bgColor?: string;
  accentColor?: string;
  aisle?: string;
  packageColorHex?: string;
  packageColorName?: string;
  imageUrl?: string;
  quantity: number;
  cartSlot?: 1 | 2;
}

export interface PricedCart {
  /** One line per barcode across both carts (what is billed). */
  combinedItems: PricedLine[];
  cart1Items: PricedLine[];
  cart2Items: PricedLine[];
  cart1ItemCount: number;
  cart1WeightGrams: number;
  cart2ItemCount: number;
  cart2WeightGrams: number;
  totalItemCount: number;
  cartWeightGrams: number;
  rawStoreTotal: number;
  totalMrp: number;
  promoSavings: number;
  totalPrice: number;
  totalSavings: number;
}

export type PriceCartResult = { ok: true; cart: PricedCart } | { ok: false; status: number; error: string };

/**
 * The product as the given store sells it: the store's own list first (null
 * when the store has switched it off), else the shared list.
 */
export async function lookupStoreProduct(barcode: string, branchId?: string | null) {
  if (branchId) {
    const own = await dbGetBranchProduct(branchId, barcode);
    if (own !== undefined) return own;
  }
  return (await dbGetProductByBarcode(barcode)) || SEED_PRODUCTS_BY_BARCODE[barcode] || null;
}

/** The branch ID for a store name / ID, or null (shared list) when unknown. */
export async function branchIdForStore(store: string | null | undefined): Promise<string | null> {
  const branch = await dbResolveBranch(store);
  return branch ? branch.id : null;
}

export async function priceCart(
  rawCart1: unknown,
  rawCart2: unknown,
  options: { store?: string | null } = {}
): Promise<PriceCartResult> {
  if (!Array.isArray(rawCart1) || !Array.isArray(rawCart2 ?? [])) {
    return { ok: false, status: 400, error: 'cart1Items and cart2Items must be arrays' };
  }
  const slots: Array<[1 | 2, any[]]> = [
    [1, rawCart1],
    [2, (rawCart2 as any[]) ?? []],
  ];
  if (rawCart1.length + ((rawCart2 as any[]) ?? []).length > MAX_CART_LINES) {
    return { ok: false, status: 400, error: `A cart can have at most ${MAX_CART_LINES} lines.` };
  }

  const bySlot: Record<1 | 2, Map<string, PricedLine>> = { 1: new Map(), 2: new Map() };
  const cache = new Map<string, any>();
  const branchId = await branchIdForStore(options.store);

  for (const [slot, items] of slots) {
    for (const raw of items) {
      const barcode = String(raw?.barcode || '').trim();
      const qty = Math.floor(Number(raw?.quantity) || 0);
      if (!barcode || qty <= 0) continue;
      if (qty > MAX_LINE_QUANTITY) {
        return { ok: false, status: 400, error: `Quantity for ${barcode} is above ${MAX_LINE_QUANTITY}.` };
      }
      if (!cache.has(barcode)) cache.set(barcode, await lookupStoreProduct(barcode, branchId));
      const product = cache.get(barcode);
      if (!product) {
        return {
          ok: false,
          status: 400,
          error: `Unknown item barcode "${barcode}". Please resync store catalog.`,
        };
      }
      const existing = bySlot[slot].get(barcode);
      if (existing) {
        existing.quantity += qty;
        if (existing.quantity > MAX_LINE_QUANTITY) {
          return { ok: false, status: 400, error: `Quantity for ${barcode} is above ${MAX_LINE_QUANTITY}.` };
        }
        continue;
      }
      bySlot[slot].set(barcode, {
        barcode,
        name: product.name,
        brand: product.brand,
        unit: product.unit,
        storePrice: Number(product.storePrice) || 0,
        mrp: Number(product.mrp) || Number(product.storePrice) || 0,
        weightGrams: Number(product.weightGrams) || 0,
        gstPercent: product.gstPercent,
        offerType: product.offerType || 'NONE',
        offerTag: product.offerTag,
        emoji: product.emoji,
        bgColor: product.bgColor,
        accentColor: product.accentColor,
        aisle: product.aisle,
        packageColorHex: product.packageColorHex,
        packageColorName: product.packageColorName,
        imageUrl: product.imageUrl,
        quantity: qty,
        cartSlot: slot,
      });
    }
  }

  const cart1Items = [...bySlot[1].values()];
  const cart2Items = [...bySlot[2].values()];
  const combined = new Map<string, PricedLine>();
  for (const line of [...cart1Items, ...cart2Items]) {
    const existing = combined.get(line.barcode);
    if (existing) existing.quantity += line.quantity;
    else combined.set(line.barcode, { ...line });
  }
  const combinedItems = [...combined.values()];
  if (combinedItems.length === 0) {
    return { ok: false, status: 400, error: 'Cart is empty: add at least one item before checking out' };
  }

  const count = (lines: PricedLine[]) => lines.reduce((s, l) => s + l.quantity, 0);
  const weight = (lines: PricedLine[]) => lines.reduce((s, l) => s + l.weightGrams * l.quantity, 0);
  const rawStoreTotal = combinedItems.reduce((s, l) => s + l.storePrice * l.quantity, 0);
  const totalMrp = combinedItems.reduce((s, l) => s + l.mrp * l.quantity, 0);
  // Offers apply to the combined quantity, as on the shared bill
  const promoSavings = combinedItems.reduce(
    (s, l) => s + computeBackendPromoDiscount({ storePrice: l.storePrice, offerType: l.offerType as any }, l.quantity),
    0
  );
  const totalPrice = Math.max(0, rawStoreTotal - promoSavings);

  return {
    ok: true,
    cart: {
      combinedItems,
      cart1Items,
      cart2Items,
      cart1ItemCount: count(cart1Items),
      cart1WeightGrams: weight(cart1Items),
      cart2ItemCount: count(cart2Items),
      cart2WeightGrams: weight(cart2Items),
      totalItemCount: count(combinedItems),
      cartWeightGrams: weight(combinedItems),
      rawStoreTotal,
      totalMrp,
      promoSavings,
      totalPrice,
      totalSavings: totalMrp - totalPrice,
    },
  };
}

/** Unguessable order ID, e.g. EXP-IN-7K3QX9M2PD (≈50 bits). */
export function newOrderId(): string {
  const alphabet = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'; // no 0/O/1/I/L: easy to read aloud
  const bytes = crypto.randomBytes(10);
  let id = '';
  for (const b of bytes) id += alphabet[b % alphabet.length];
  return `EXP-IN-${id}`;
}
