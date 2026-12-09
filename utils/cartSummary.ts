import type { CartItem } from '../store/useCartStore';
import { CATALOG_BY_BARCODE, CatalogItem, calculateOfflinePromoDiscount } from '../data/mockStoreCatalog';

export interface CartSummary {
  count: number;
  /** What the shopper pays, after store prices and offers (rupees). */
  total: number;
  /** Price on the packs (rupees). */
  mrpTotal: number;
  /** mrpTotal − total. */
  saved: number;
  /** Savings from offers alone, e.g. Buy 1 Get 1 (rupees). */
  offerSavings: number;
}

/**
 * Totals for the cart as the shopper sees them. The server re-prices the bill
 * at checkout; this is the same offer maths for the preview.
 */
export function summariseCart(items: CartItem[], catalog: CatalogItem[] = []): CartSummary {
  let count = 0;
  let total = 0;
  let mrpTotal = 0;
  let offerSavings = 0;
  for (const item of items) {
    const cat = catalog.find((c) => c.barcode === item.barcode) || CATALOG_BY_BARCODE[item.barcode];
    const { promoDiscount } = calculateOfflinePromoDiscount(
      { storePrice: item.storePrice, offerType: item.offerType || cat?.offerType },
      item.quantity
    );
    count += item.quantity;
    total += item.storePrice * item.quantity - promoDiscount;
    mrpTotal += Math.max(item.mrp, item.storePrice) * item.quantity;
    offerSavings += promoDiscount;
  }
  const round = (n: number) => Math.round(n * 100) / 100;
  return { count, total: round(total), mrpTotal: round(mrpTotal), saved: round(mrpTotal - total), offerSavings: round(offerSavings) };
}

/** Product name for display: imported names sometimes start with a barcode ("17000725 Oreo …"). */
export function displayName(name: string): string {
  return String(name || '').replace(/^\d{5,}\s+/, '').trim() || name;
}
