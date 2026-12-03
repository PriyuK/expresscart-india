import { BackendCatalogItem } from '../db/seedData';

export type IndiaCatalogSyncBatch =
  | 'essentials'
  | 'groceries'
  | 'personal_household'
  | 'all';

type OpenFactsSourceKind = 'food' | 'beauty' | 'products';

const PALETTE = [
  { bg: '#FEF3C7', accent: '#92400E', pkg: '#D97706', pkgName: 'Amber Retail Pack' },
  { bg: '#DBEAFE', accent: '#1E40AF', pkg: '#2563EB', pkgName: 'Blue Retail Pack' },
  { bg: '#D1FAE5', accent: '#065F46', pkg: '#059669', pkgName: 'Green Retail Pack' },
  { bg: '#FCE7F3', accent: '#9D174D', pkg: '#DB2777', pkgName: 'Berry Retail Pack' },
  { bg: '#EDE9FE', accent: '#5B21B6', pkg: '#7C3AED', pkgName: 'Violet Retail Pack' },
];

const CATEGORY_AISLE_MAP: Record<string, string> = {
  'Staples & Grains': 'Aisle 01',
  'Dairy & Bakery': 'Aisle 02',
  'Cooking Essentials': 'Aisle 03',
  'Instant Food': 'Aisle 04',
  'Biscuits & Snacks': 'Aisle 05',
  Beverages: 'Aisle 06',
  'Personal Care & Beauty': 'Aisle 07',
  'Household & Cleaning': 'Aisle 08',
  'Health & Wellness': 'Aisle 09',
  'Home & General': 'Aisle 10',
};

const USER_AGENT = 'ExpressCartIndia/1.0 (https://expresscart-india.vercel.app)';

function mapToHypermarketCategory(
  sourceKind: OpenFactsSourceKind,
  rawTags: string,
  name: string
): string {
  const lower = `${rawTags} ${name}`.toLowerCase();

  if (sourceKind === 'beauty') {
    if (
      lower.includes('detergent') ||
      lower.includes('dish') ||
      lower.includes('floor') ||
      lower.includes('toilet') ||
      lower.includes('cleaner')
    ) {
      return 'Household & Cleaning';
    }
    if (
      lower.includes('eno') ||
      lower.includes('balm') ||
      lower.includes('vaporub') ||
      lower.includes('bandage') ||
      lower.includes('antiseptic') ||
      lower.includes('supplement')
    ) {
      return 'Health & Wellness';
    }
    return 'Personal Care & Beauty';
  }

  if (sourceKind === 'products') {
    if (
      lower.includes('detergent') ||
      lower.includes('surf') ||
      lower.includes('rin') ||
      lower.includes('harpic') ||
      lower.includes('lizol') ||
      lower.includes('vim') ||
      lower.includes('clean') ||
      lower.includes('flush') ||
      lower.includes('tissue') ||
      lower.includes('paper') ||
      lower.includes('foil') ||
      lower.includes('brush')
    ) {
      return 'Household & Cleaning';
    }
    if (
      lower.includes('vicks') ||
      lower.includes('medicine') ||
      lower.includes('protein') ||
      lower.includes('creatine') ||
      lower.includes('vitamin') ||
      lower.includes('supplement') ||
      lower.includes('health') ||
      lower.includes('balm')
    ) {
      return 'Health & Wellness';
    }
    if (
      lower.includes('shampoo') ||
      lower.includes('soap') ||
      lower.includes('toothpaste') ||
      lower.includes('cream') ||
      lower.includes('lotion') ||
      lower.includes('deodorant')
    ) {
      return 'Personal Care & Beauty';
    }
    return 'Home & General';
  }

  // Open Food Facts India mapping
  if (
    lower.includes('milk') ||
    lower.includes('dairy') ||
    lower.includes('curd') ||
    lower.includes('yogurt') ||
    lower.includes('butter') ||
    lower.includes('cheese') ||
    lower.includes('paneer') ||
    lower.includes('bread') ||
    lower.includes('bun')
  ) {
    return 'Dairy & Bakery';
  }
  if (
    lower.includes('oil') ||
    lower.includes('ghee') ||
    lower.includes('masala') ||
    lower.includes('spice') ||
    lower.includes('condiment') ||
    lower.includes('sauce') ||
    lower.includes('ketchup') ||
    lower.includes('vinegar') ||
    lower.includes('salt')
  ) {
    return 'Cooking Essentials';
  }
  if (
    lower.includes('cola') ||
    lower.includes('pepsi') ||
    lower.includes('sprite') ||
    lower.includes('beverage') ||
    lower.includes('drink') ||
    lower.includes('juice') ||
    lower.includes('tea') ||
    lower.includes('coffee') ||
    lower.includes('water') ||
    lower.includes('lassi') ||
    lower.includes('horlicks') ||
    lower.includes('bournvita')
  ) {
    return 'Beverages';
  }
  if (
    lower.includes('noodle') ||
    lower.includes('maggi') ||
    lower.includes('yippee') ||
    lower.includes('pasta') ||
    lower.includes('vermicelli') ||
    lower.includes('instant') ||
    lower.includes('soup') ||
    lower.includes('oats') ||
    lower.includes('muesli') ||
    lower.includes('cornflakes') ||
    lower.includes('upma') ||
    lower.includes('idli') ||
    lower.includes('ready')
  ) {
    return 'Instant Food';
  }
  if (
    lower.includes('atta') ||
    lower.includes('flour') ||
    lower.includes('wheat') ||
    lower.includes('rice') ||
    lower.includes('basmati') ||
    lower.includes('dal') ||
    lower.includes('lentil') ||
    lower.includes('pulses') ||
    lower.includes('besan') ||
    lower.includes('poha') ||
    lower.includes('suji') ||
    lower.includes('sooji') ||
    lower.includes('maida') ||
    lower.includes('sugar') ||
    lower.includes('jaggery') ||
    lower.includes('chana') ||
    lower.includes('rajma')
  ) {
    return 'Staples & Grains';
  }
  if (
    lower.includes('biscuit') ||
    lower.includes('cookie') ||
    lower.includes('parle') ||
    lower.includes('britannia') ||
    lower.includes('oreo') ||
    lower.includes('chip') ||
    lower.includes('lays') ||
    lower.includes('kurkure') ||
    lower.includes('namkeen') ||
    lower.includes('bhujia') ||
    lower.includes('snack') ||
    lower.includes('chocolate') ||
    lower.includes('cadbury') ||
    lower.includes('nutella')
  ) {
    return 'Biscuits & Snacks';
  }
  if (
    lower.includes('soap') ||
    lower.includes('shampoo') ||
    lower.includes('detergent') ||
    lower.includes('clean') ||
    lower.includes('tissue')
  ) {
    return 'Household & Cleaning';
  }
  return 'Staples & Grains';
}

function buildEmoji(brand: string, name: string): string {
  const clean = (brand || name || 'EC')
    .replace(/[^a-zA-Z0-9]/g, '')
    .slice(0, 2)
    .toUpperCase();
  return clean || 'EC';
}

function parseWeightGrams(
  productQuantity: any,
  quantityText: any,
  category: string
): number {
  const directNum = Number(productQuantity);
  const rawText = String(quantityText || '').toLowerCase();

  if (Number.isFinite(directNum) && directNum > 0) {
    if (/\bkg\b/.test(rawText) && directNum < 50) {
      return Math.min(25000, Math.max(10, Math.round(directNum * 1000)));
    }
    if ((/\bl\b/.test(rawText) || /\bltr\b/.test(rawText) || /\blitre/.test(rawText)) && directNum < 25) {
      return Math.min(25000, Math.max(10, Math.round(directNum * 1000)));
    }
    return Math.min(25000, Math.max(10, Math.round(directNum)));
  }

  const match = rawText.match(/(\d+(?:\.\d+)?)\s*(kg|g|gm|gms|ml|l|ltr|litre|litres)/i);
  if (match) {
    const val = parseFloat(match[1]);
    const unit = match[2].toLowerCase();
    if (unit === 'kg' || unit === 'l' || unit === 'ltr' || unit.startsWith('litre')) {
      return Math.min(25000, Math.max(10, Math.round(val * 1000)));
    }
    return Math.min(25000, Math.max(10, Math.round(val)));
  }

  if (category === 'Household & Cleaning' || category === 'Staples & Grains') return 500;
  if (category === 'Personal Care & Beauty') return 150;
  return 200;
}

function inferIndianGstPercent(category: string, name: string): number {
  const lower = name.toLowerCase();
  if (
    lower.includes('coca-cola') ||
    lower.includes('coca cola') ||
    lower.includes('pepsi') ||
    lower.includes('sprite') ||
    lower.includes('fanta') ||
    lower.includes('thums up') ||
    lower.includes('limca') ||
    lower.includes('mountain dew') ||
    lower.includes('soda')
  ) {
    return 28;
  }
  if (
    category === 'Personal Care & Beauty' ||
    category === 'Household & Cleaning' ||
    category === 'Home & General' ||
    lower.includes('chocolate') ||
    lower.includes('cadbury') ||
    lower.includes('nutella') ||
    lower.includes('biscuit') ||
    lower.includes('cake') ||
    lower.includes('cornflakes') ||
    lower.includes('pasta')
  ) {
    return 18;
  }
  if (
    category === 'Health & Wellness' ||
    lower.includes('butter') ||
    lower.includes('ghee') ||
    lower.includes('cheese') ||
    lower.includes('juice') ||
    lower.includes('chips') ||
    lower.includes('namkeen') ||
    lower.includes('bhujia') ||
    lower.includes('noodle') ||
    lower.includes('sauce') ||
    lower.includes('ketchup')
  ) {
    return 12;
  }
  return 5;
}

function stableHash(input: string): number {
  let h = 0;
  for (let i = 0; i < input.length; i++) {
    h = (h * 31 + input.charCodeAt(i)) >>> 0;
  }
  return h;
}

function estimateIndianRetailPrice(
  category: string,
  weightGrams: number,
  barcode: string
): { mrp: number; storePrice: number } {
  const hash = stableHash(barcode);
  let ratePer100g = 24;
  switch (category) {
    case 'Personal Care & Beauty':
      ratePer100g = 68;
      break;
    case 'Health & Wellness':
      ratePer100g = 95;
      break;
    case 'Home & General':
      ratePer100g = 52;
      break;
    case 'Household & Cleaning':
      ratePer100g = 30;
      break;
    case 'Biscuits & Snacks':
      ratePer100g = 32;
      break;
    case 'Instant Food':
      ratePer100g = 36;
      break;
    case 'Cooking Essentials':
      ratePer100g = 28;
      break;
    case 'Dairy & Bakery':
      ratePer100g = 26;
      break;
    case 'Beverages':
      ratePer100g = 18;
      break;
    default:
      ratePer100g = 22;
      break;
  }

  const scaled = (weightGrams / 100) * ratePer100g;
  const jitter = 0.9 + ((hash % 25) / 100);
  const rawMrp = Math.round(scaled * jitter);
  const mrp = Math.max(10, Math.min(2499, Math.round(rawMrp / 5) * 5 || rawMrp));
  const discountPct = 4 + (hash % 9); // 4% - 12% mart discount
  const storePrice = Math.max(10, Math.min(mrp, Math.round(mrp * (1 - discountPct / 100))));
  return { mrp, storePrice };
}

function mapOpenFactsProductToCatalogItem(
  raw: any,
  sourceKind: OpenFactsSourceKind,
  idx: number
): BackendCatalogItem | null {
  const barcode = String(raw?.code || '').replace(/\D/g, '').trim();
  const rawName = String(raw?.product_name || raw?.product_name_en || '').trim();
  if (
    !/^\d{8,14}$/.test(barcode) ||
    rawName.length < 3 ||
    rawName === barcode ||
    !/[a-zA-Z]{2,}/.test(rawName)
  ) {
    return null;
  }

  const rawBrand = String(raw?.brands || '')
    .split(',')[0]
    .trim();
  const brand = rawBrand || 'Retail Brand';
  const rawTags = Array.isArray(raw?.categories_tags)
    ? raw.categories_tags.join(' ')
    : '';
  const category = mapToHypermarketCategory(sourceKind, rawTags, rawName);
  const weightGrams = parseWeightGrams(raw?.product_quantity, raw?.quantity, category);
  const unitText = String(raw?.quantity || '').trim();
  const unit =
    unitText ||
    (weightGrams >= 1000
      ? `${(weightGrams / 1000).toFixed(weightGrams % 1000 === 0 ? 0 : 1)} kg`
      : `${weightGrams} g`);

  const { mrp, storePrice } = estimateIndianRetailPrice(category, weightGrams, barcode);
  const palette = PALETTE[(stableHash(barcode) + idx) % PALETTE.length];
  const imageUrl =
    String(raw?.image_front_small_url || raw?.image_url || '').trim() || undefined;
  const gstPercent = inferIndianGstPercent(category, rawName);
  const hasPromo = stableHash(barcode) % 5 === 0 && storePrice >= 35;

  return {
    barcode,
    name: rawName.slice(0, 100),
    brand: brand.slice(0, 50),
    unit: unit.slice(0, 32),
    category,
    mrp,
    storePrice,
    weightGrams,
    emoji: buildEmoji(brand, rawName),
    bgColor: palette.bg,
    accentColor: palette.accent,
    aisle: CATEGORY_AISLE_MAP[category] || 'Aisle 01',
    gstPercent,
    offerType: hasPromo ? 'BUY_2_EXTRA_10_OFF' : 'NONE',
    offerTag: hasPromo ? 'Buy 2+ get extra 10% off' : undefined,
    packageColorHex: palette.pkg,
    packageColorName: palette.pkgName,
    isHighValueAudit: storePrice >= 300,
    imageUrl,
  };
}

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchJsonWithRetry(
  url: string,
  timeoutMs: number,
  retries = 1
): Promise<any> {
  let lastError: any;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        headers: {
          Accept: 'application/json',
          'User-Agent': USER_AGENT,
        },
        signal: controller.signal,
      });
      if ((res.status === 503 || res.status === 429) && attempt < retries) {
        clearTimeout(timer);
        await sleepMs(600);
        continue;
      }
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} from ${url}`);
      }
      return await res.json();
    } catch (err) {
      lastError = err;
      if (attempt < retries) {
        await sleepMs(400);
      }
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastError || new Error(`Failed to fetch ${url}`);
}

async function fetchFirstWorkingJson(
  urls: string[],
  timeoutMs: number
): Promise<any> {
  let lastError: any;
  for (const url of urls) {
    try {
      return await fetchJsonWithRetry(url, timeoutMs, 1);
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError || new Error('All catalog endpoints failed');
}

async function runPacedRequests(
  tasks: Array<{ kind: OpenFactsSourceKind; urls: string[] }>,
  concurrency = 2,
  timeoutMs = 9000
): Promise<Array<{ kind: OpenFactsSourceKind; data: any }>> {
  const results: Array<{ kind: OpenFactsSourceKind; data: any }> = [];
  for (let i = 0; i < tasks.length; i += concurrency) {
    const chunk = tasks.slice(i, i + concurrency);
    const settled = await Promise.allSettled(
      chunk.map(async (t) => ({
        kind: t.kind,
        data: await fetchFirstWorkingJson(t.urls, timeoutMs),
      }))
    );
    for (const outcome of settled) {
      if (outcome.status === 'fulfilled') {
        results.push(outcome.value);
      }
    }
    if (i + concurrency < tasks.length) {
      await sleepMs(220);
    }
  }
  return results;
}

/**
 * Fetches real multi-category Indian retail products (Food, Staples, Dairy, Beverages,
 * Snacks, Personal Care, Household Cleaning, Health & Wellness, Home & General)
 * directly from Open Food Facts India, Open Beauty Facts India, and Open Products Facts India.
 */
export async function fetchRealIndiaHypermarketCatalog(
  batch: IndiaCatalogSyncBatch = 'all'
): Promise<BackendCatalogItem[]> {
  const fields =
    'code,product_name,brands,quantity,product_quantity,categories_tags,image_front_small_url';

  const essentialTerms = [
    'tata salt',
    'aashirvaad',
    'amul',
    'maggi',
    'fortune',
    'britannia',
    'parle',
    'haldiram',
    'dabur',
    'kissan',
    'mdh',
    'saffola',
    'cadbury',
    'tata tea',
    'surf excel',
    'colgate',
  ];

  const essentialTasks: Array<{ kind: OpenFactsSourceKind; urls: string[] }> =
    essentialTerms.map((term) => ({
      kind: term === 'surf excel' || term === 'colgate' ? 'products' : 'food',
      urls: [
        `https://in.openfoodfacts.org/cgi/search.pl?search_terms=${encodeURIComponent(term)}&search_simple=1&action=process&json=1&page_size=20&fields=${fields}`,
        `https://world.openfoodfacts.org/cgi/search.pl?search_terms=${encodeURIComponent(term)}&countries_tags_en=india&search_simple=1&action=process&json=1&page_size=20&fields=${fields}`,
      ],
    }));

  const groceryTasks: Array<{ kind: OpenFactsSourceKind; urls: string[] }> = [
    1, 2, 3, 4,
  ].map((page) => ({
    kind: 'food' as OpenFactsSourceKind,
    urls: [
      `https://in.openfoodfacts.org/api/v2/search?page=${page}&page_size=100&sort_by=unique_scans_n&fields=${fields}`,
      `https://world.openfoodfacts.org/api/v2/search?countries_tags_en=india&page=${page}&page_size=60&sort_by=unique_scans_n&fields=${fields}`,
    ],
  }));

  const personalHouseholdTasks: Array<{ kind: OpenFactsSourceKind; urls: string[] }> = [
    ...[1, 2, 3].map((page) => ({
      kind: 'beauty' as OpenFactsSourceKind,
      urls: [
        `https://world.openbeautyfacts.org/api/v2/search?countries_tags_en=india&page=${page}&page_size=50&sort_by=unique_scans_n&fields=${fields}`,
        `https://in.openbeautyfacts.org/api/v2/search?page=${page}&page_size=50&sort_by=unique_scans_n&fields=${fields}`,
      ],
    })),
    ...[1, 2, 3].map((page) => ({
      kind: 'products' as OpenFactsSourceKind,
      urls: [
        `https://world.openproductsfacts.org/api/v2/search?countries_tags_en=india&page=${page}&page_size=50&sort_by=unique_scans_n&fields=${fields}`,
        `https://in.openproductsfacts.org/api/v2/search?page=${page}&page_size=50&sort_by=unique_scans_n&fields=${fields}`,
      ],
    })),
  ];

  let tasks: Array<{ kind: OpenFactsSourceKind; urls: string[] }> = [];
  if (batch === 'essentials') {
    tasks = essentialTasks;
  } else if (batch === 'groceries') {
    tasks = groceryTasks;
  } else if (batch === 'personal_household') {
    tasks = personalHouseholdTasks;
  } else {
    tasks = [
      ...essentialTasks.slice(0, 6),
      ...groceryTasks.slice(0, 2),
      ...personalHouseholdTasks.slice(0, 4),
    ];
  }

  const responses = await runPacedRequests(
    tasks,
    batch === 'essentials' ? 3 : 2,
    8500
  );

  const byBarcode = new Map<string, BackendCatalogItem>();
  let idx = 0;

  for (const response of responses) {
    const rawList: any[] = Array.isArray(response.data?.products)
      ? response.data.products
      : [];

    for (const raw of rawList) {
      const mapped = mapOpenFactsProductToCatalogItem(raw, response.kind, idx++);
      if (!mapped) continue;

      const existing = byBarcode.get(mapped.barcode);
      if (!existing || (!existing.imageUrl && mapped.imageUrl)) {
        byBarcode.set(mapped.barcode, mapped);
      }
    }
  }

  const allItems = Array.from(byBarcode.values());
  if (allItems.length === 0) {
    throw new Error(
      'Unable to reach Open Food / Beauty / Products Facts India right now.'
    );
  }

  // Prioritize items with real product photos & Indian 890 EAN barcodes first
  allItems.sort((a, b) => {
    const scoreA =
      (a.imageUrl ? 4 : 0) +
      (a.barcode.startsWith('890') ? 2 : 0) +
      (a.brand !== 'Retail Brand' ? 1 : 0);
    const scoreB =
      (b.imageUrl ? 4 : 0) +
      (b.barcode.startsWith('890') ? 2 : 0) +
      (b.brand !== 'Retail Brand' ? 1 : 0);
    return scoreB - scoreA;
  });

  return allItems.slice(0, 500);
}

/**
 * Looks up any physical EAN-13 / EAN-8 / UPC barcode live across Open Food Facts,
 * Open Beauty Facts, and Open Products Facts in parallel with dual-host fallback.
 */
export async function lookupRealBarcodeLive(
  barcode: string
): Promise<BackendCatalogItem | null> {
  const clean = String(barcode || '').replace(/\D/g, '').trim();
  if (!/^\d{8,14}$/.test(clean)) {
    return null;
  }

  const fields =
    'code,product_name,product_name_en,brands,quantity,product_quantity,categories_tags,image_front_small_url,image_url';

  const targets: Array<{ kind: OpenFactsSourceKind; url: string }> = [
    {
      kind: 'food',
      url: `https://in.openfoodfacts.org/api/v2/product/${clean}.json?fields=${fields}`,
    },
    {
      kind: 'food',
      url: `https://world.openfoodfacts.org/api/v2/product/${clean}.json?fields=${fields}`,
    },
    {
      kind: 'beauty',
      url: `https://world.openbeautyfacts.org/api/v2/product/${clean}.json?fields=${fields}`,
    },
    {
      kind: 'products',
      url: `https://world.openproductsfacts.org/api/v2/product/${clean}.json?fields=${fields}`,
    },
  ];

  const settled = await Promise.allSettled(
    targets.map(async (t) => ({
      kind: t.kind,
      data: await fetchJsonWithRetry(t.url, 6000, 1),
    }))
  );

  for (const outcome of settled) {
    if (outcome.status !== 'fulfilled') continue;
    const payload = outcome.value.data;
    if (payload?.status === 1 && payload?.product) {
      const mapped = mapOpenFactsProductToCatalogItem(
        payload.product,
        outcome.value.kind,
        0
      );
      if (mapped) return mapped;
    }
  }

  return null;
}
