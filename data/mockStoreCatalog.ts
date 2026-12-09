import { evaluateLegacyLine } from '../shared/offers';
import { paiseToRupees, rupeesToPaise } from '../shared/money';
export type OfferType = 'NONE' | 'BOGO' | 'BUY_2_EXTRA_10_OFF' | 'BUY_3_GET_15_OFF';

export type PriceSource =
  | 'STORE_POS'
  | 'OPEN_PRICES_INR'
  | 'LIVE_SHOPPING_INR'
  | 'ESTIMATED';

export interface CatalogItem {
  barcode: string;
  name: string;
  brand: string;
  unit: string;
  category: string;
  mrp: number;
  storePrice: number;
  weightGrams: number;
  emoji: string;
  bgColor: string;
  accentColor: string;
  aisle: string;
  gstPercent: number;
  isQuickTest?: boolean;
  // Offline Mart Offer Engine fields
  offerType?: OfferType;
  offerTag?: string;
  // Scan-to-Drop Visual Signature fields for Anti-Swap detection
  packageColorHex: string;
  packageColorName: string;
  isHighValueAudit?: boolean;
  imageUrl?: string;
  priceSource?: PriceSource;
}

export interface StoreBranch {
  id: string;
  name: string;
  shortName: string;
  chain: string;
  city: string;
  lane: string;
  latitude: number;
  longitude: number;
  gstin?: string;
  catalogVersion: string;
  catalogSizeKb: number;
}

export const PILOT_STORE_BRANCHES: StoreBranch[] = [
  {
    id: 'store-mumbai-01',
    name: 'Reliance/DMart Express Pilot - Store #01',
    shortName: 'DMart Express · Lower Parel',
    chain: 'DMart',
    city: 'Lower Parel, Mumbai',
    lane: 'Express Gate A',
    latitude: 18.9952,
    longitude: 72.8291,
    catalogVersion: 'v2026.11.04-LP',
    catalogSizeKb: 412,
  },
  {
    id: 'store-powai-04',
    name: 'DMart Ready Express - Powai #04',
    shortName: 'DMart Ready · Powai',
    chain: 'DMart',
    city: 'Hiranandani, Powai',
    lane: 'Express Gate B',
    latitude: 19.1176,
    longitude: 72.906,
    catalogVersion: 'v2026.11.04-PW',
    catalogSizeKb: 388,
  },
  {
    id: 'store-blr-09',
    name: 'Reliance Smart Point - Indiranagar #09',
    shortName: 'Reliance Smart · Indiranagar',
    chain: 'Reliance Smart',
    city: '100 Ft Rd, Bengaluru',
    lane: 'Express Gate A',
    latitude: 12.9784,
    longitude: 77.6408,
    catalogVersion: 'v2026.11.04-BLR',
    catalogSizeKb: 445,
  },
];

export const STORE_CATEGORIES = [
  'All',
  'Staples & Grains',
  'Dairy & Bakery',
  'Cooking Essentials',
  'Instant Food',
  'Biscuits & Snacks',
  'Beverages',
  'Personal Care & Beauty',
  'Household & Cleaning',
  'Health & Wellness',
  'Home & General',
];

// Populated live from store POS PostgreSQL catalog & Open Food / Beauty / Products Facts India via /api/catalog
export const STORE_CATALOG: CatalogItem[] = [];

// Pre-indexed O(1) lookup dictionary for <1ms offline barcode resolution
export const CATALOG_BY_BARCODE: Record<string, CatalogItem> = STORE_CATALOG.reduce(
  (acc, item) => {
    acc[item.barcode] = item;
    return acc;
  },
  {} as Record<string, CatalogItem>
);

export const QUICK_TEST_ITEMS: CatalogItem[] = STORE_CATALOG.filter(
  (item) => item.isQuickTest
);

/**
 * Offline offer preview for one cart line, priced by the shared offers engine
 * (the server re-prices the bill and its result wins).
 */
export function calculateOfflinePromoDiscount(
  item: { storePrice: number; offerType?: OfferType },
  quantity: number
): { promoDiscount: number; promoAppliedText: string | null; upsellHint: string | null } {
  const line = evaluateLegacyLine(
    Number.isFinite(item.storePrice) ? rupeesToPaise(item.storePrice) : 0,
    quantity,
    item.offerType
  );
  return {
    promoDiscount: paiseToRupees(line.discountPaise),
    promoAppliedText: line.applied[0]?.text ?? null,
    upsellHint: line.upsellHint,
  };
}
