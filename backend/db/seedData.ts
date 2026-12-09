import { evaluateLegacyLine } from '../../shared/offers';
import { paiseToRupees, rupeesToPaise } from '../../shared/money';
export type OfferType = 'NONE' | 'BOGO' | 'BUY_2_EXTRA_10_OFF' | 'BUY_3_GET_15_OFF';

export type PriceSource =
  | 'STORE_POS'
  | 'OPEN_PRICES_INR'
  | 'LIVE_SHOPPING_INR'
  | 'ESTIMATED';

export interface BackendCatalogItem {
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
  offerType?: OfferType;
  offerTag?: string;
  packageColorHex: string;
  packageColorName: string;
  isHighValueAudit?: boolean;
  imageUrl?: string;
  priceSource?: PriceSource;
  /** Units on hand at this store, when the store tracks stock. */
  stockQty?: number;
}

export interface BackendStoreBranch {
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

export const SEED_STORES: BackendStoreBranch[] = [
  {
    id: 'store-mumbai-01',
    name: 'Reliance/DMart Express Pilot - Store #01',
    shortName: 'DMart Express — Lower Parel #01',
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
    shortName: 'DMart Ready — Powai #04',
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
    shortName: 'Reliance Smart Point — Indiranagar #09',
    chain: 'Reliance Smart',
    city: '100 Ft Rd, Bengaluru',
    lane: 'Express Gate A',
    latitude: 12.9784,
    longitude: 77.6408,
    catalogVersion: 'v2026.11.04-BLR',
    catalogSizeKb: 445,
  },
];

// Populated dynamically from real Indian retail catalogs via /api/catalog
export const SEED_PRODUCTS: BackendCatalogItem[] = [];

export const SEED_PRODUCTS_BY_BARCODE: Record<string, BackendCatalogItem> =
  SEED_PRODUCTS.reduce((acc, item) => {
    acc[item.barcode] = item;
    return acc;
  }, {} as Record<string, BackendCatalogItem>);

/** Legacy per-product offer discount in rupees, priced by the shared offers engine. */
export function computeBackendPromoDiscount(
  item: { storePrice: number; offerType?: OfferType },
  quantity: number
): number {
  const line = evaluateLegacyLine(
    Number.isFinite(item.storePrice) ? rupeesToPaise(item.storePrice) : 0,
    quantity,
    item.offerType
  );
  return paiseToRupees(line.discountPaise);
}
