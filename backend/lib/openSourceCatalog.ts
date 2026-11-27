import { BackendCatalogItem } from '../db/seedData';

const PALETTE = [
  { bg: '#FEF3C7', accent: '#92400E', pkg: '#D97706', pkgName: 'Amber Retail Pack' },
  { bg: '#DBEAFE', accent: '#1E40AF', pkg: '#2563EB', pkgName: 'Blue Retail Pack' },
  { bg: '#D1FAE5', accent: '#065F46', pkg: '#059669', pkgName: 'Green Retail Pack' },
  { bg: '#FCE7F3', accent: '#9D174D', pkg: '#DB2777', pkgName: 'Berry Retail Pack' },
  { bg: '#EDE9FE', accent: '#5B21B6', pkg: '#7C3AED', pkgName: 'Violet Retail Pack' },
];

function mapToStoreCategory(raw: string): string {
  const lower = raw.toLowerCase();
  if (lower.includes('milk') || lower.includes('dairy') || lower.includes('egg') || lower.includes('cheese') || lower.includes('bread')) {
    return 'Dairy & Bakery';
  }
  if (lower.includes('oil') || lower.includes('spice') || lower.includes('condiment') || lower.includes('sauce')) {
    return 'Cooking Essentials';
  }
  if (lower.includes('beverage') || lower.includes('drink') || lower.includes('juice') || lower.includes('tea') || lower.includes('coffee')) {
    return 'Beverages';
  }
  if (lower.includes('snack') || lower.includes('biscuit') || lower.includes('cookie') || lower.includes('chip') || lower.includes('chocolate')) {
    return 'Biscuits & Snacks';
  }
  if (lower.includes('noodle') || lower.includes('pasta') || lower.includes('instant') || lower.includes('soup')) {
    return 'Instant Food';
  }
  if (lower.includes('clean') || lower.includes('soap') || lower.includes('detergent') || lower.includes('tissue')) {
    return 'Household & Care';
  }
  return 'Staples & Grains';
}

function buildEmoji(brand: string, name: string): string {
  const clean = (brand || name || 'OS').replace(/[^a-zA-Z0-9]/g, '').slice(0, 2).toUpperCase();
  return clean || 'OS';
}

export async function fetchOpenSourceDummyProducts(
  source: 'dummyjson' | 'openfoodfacts' = 'dummyjson'
): Promise<BackendCatalogItem[]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);

  try {
    if (source === 'openfoodfacts') {
      const url =
        'https://world.openfoodfacts.org/api/v2/search?countries_tags_en=india&page_size=18&fields=code,product_name,brands,quantity,product_quantity,categories_tags,image_front_small_url';
      const res = await fetch(url, {
        headers: { Accept: 'application/json', 'User-Agent': 'ExpressCartIndia/1.0' },
        signal: controller.signal,
      });
      if (!res.ok) {
        throw new Error(`Open Food Facts API returned ${res.status}`);
      }
      const data: any = await res.json();
      const rawProducts: any[] = Array.isArray(data?.products) ? data.products : [];

      return rawProducts
        .filter((p) => p?.code && p?.product_name)
        .slice(0, 15)
        .map((p, idx) => {
          const palette = PALETTE[idx % PALETTE.length];
          const weightGrams = Math.max(50, Math.round(Number(p.product_quantity) || 250));
          const storePrice = 40 + ((idx * 35) % 260);
          const mrp = Math.round(storePrice * 1.12);
          const brand = String(p.brands || 'Store Select').split(',')[0].trim();
          const name = String(p.product_name).trim();
          const rawCat = Array.isArray(p.categories_tags) ? p.categories_tags.join(' ') : '';
          return {
            barcode: String(p.code).trim(),
            name,
            brand,
            unit: String(p.quantity || `${weightGrams} g`).trim(),
            category: mapToStoreCategory(`${rawCat} ${name}`),
            mrp,
            storePrice,
            weightGrams,
            emoji: buildEmoji(brand, name),
            bgColor: palette.bg,
            accentColor: palette.accent,
            aisle: `Aisle 0${(idx % 6) + 1}`,
            gstPercent: 5,
            offerType: idx % 4 === 0 ? 'BUY_2_EXTRA_10_OFF' : 'NONE',
            offerTag: idx % 4 === 0 ? 'Buy 2+ get extra 10% off' : undefined,
            packageColorHex: palette.pkg,
            packageColorName: palette.pkgName,
            isHighValueAudit: storePrice >= 300,
            imageUrl: p.image_front_small_url || undefined,
          };
        });
    }

    // Default: DummyJSON Open-Source Products API (MIT) — 100 items
    const url = 'https://dummyjson.com/products?limit=100';
    const res = await fetch(url, {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`DummyJSON API returned ${res.status}`);
    }
    const data: any = await res.json();
    const rawProducts: any[] = Array.isArray(data?.products) ? data.products : [];

    return rawProducts.map((p, idx) => {
      const palette = PALETTE[idx % PALETTE.length];
      const barcode =
        String(p?.meta?.barcode || '').trim() ||
        `8909900${String(p.id || idx + 1).padStart(6, '0')}`;
      const usdPrice = Number(p.price) || 2.5;
      const storePrice = Math.max(20, Math.round(usdPrice * 45));
      const discountPct = Number(p.discountPercentage) || 10;
      const mrp = Math.max(storePrice, Math.round(storePrice / (1 - Math.min(0.4, discountPct / 100))));
      const weightGrams = Math.max(50, Math.round((Number(p.weight) || 1) * 150));
      const brand = String(p.brand || 'FreshMart').trim();
      const name = String(p.title || 'Grocery Item').trim();
      const category = mapToStoreCategory(`${p.category || ''} ${name} ${(p.tags || []).join(' ')}`);

      return {
        barcode,
        name,
        brand,
        unit: `${weightGrams} g`,
        category,
        mrp,
        storePrice,
        weightGrams,
        emoji: buildEmoji(brand, name),
        bgColor: palette.bg,
        accentColor: palette.accent,
        aisle: `Aisle 0${(idx % 6) + 1}`,
        gstPercent: category === 'Staples & Grains' || category === 'Dairy & Bakery' ? 5 : 12,
        offerType: idx % 3 === 0 ? 'BUY_2_EXTRA_10_OFF' : 'NONE',
        offerTag: idx % 3 === 0 ? 'Buy 2+ get extra 10% off' : undefined,
        packageColorHex: palette.pkg,
        packageColorName: palette.pkgName,
        isHighValueAudit: storePrice >= 300,
        imageUrl: p.thumbnail || (Array.isArray(p.images) ? p.images[0] : undefined),
      };
    });
  } finally {
    clearTimeout(timer);
  }
}
