import {
  dbGetCatalogAndStores,
  dbGetProductByBarcode,
  dbUpsertProduct,
  dbBulkUpsertProducts,
  dbDeleteProduct,
  dbUpsertStore,
  dbWriteAudit,
  dbResolveBranch,
  dbGetBranchCatalog,
  dbGetBranchProduct,
  dbUpsertBranchProducts,
  dbDeactivateBranchProduct,
  BranchRef,
} from '../db/database';
import {
  BackendCatalogItem,
  BackendStoreBranch,
  OfferType,
} from '../db/seedData';
import {
  fetchRealIndiaHypermarketCatalog,
  lookupRealBarcodeLive,
  fetchLiveInrPriceForProduct,
  IndiaCatalogSyncBatch,
} from '../lib/openSourceCatalog';
import { requireStaffSession } from '../lib/auth';
import { clientIp } from '../lib/rateLimit';

const VALID_OFFER_TYPES = new Set<OfferType>([
  'NONE',
  'BOGO',
  'BUY_2_EXTRA_10_OFF',
  'BUY_3_GET_15_OFF',
]);

const VALID_GST_SLABS = new Set([0, 5, 12, 18, 28]);

const OFFER_TAG_MAP: Record<OfferType, string | undefined> = {
  NONE: undefined,
  BOGO: 'Buy 1 Get 1 Free',
  BUY_2_EXTRA_10_OFF: 'Buy 2+ get extra 10% off',
  BUY_3_GET_15_OFF: 'Buy 3+ get 15% off',
};

function normalizeCatalogProduct(product: any): BackendCatalogItem | null {
  const cleanBarcode = String(product?.barcode || '').trim();
  const cleanName = String(product?.name || '').trim();
  if (!cleanBarcode || !cleanName) return null;

  const mrp = Math.max(1, Math.round(Number(product.mrp) || 100));
  const storePrice = Math.min(
    mrp,
    Math.max(1, Math.round(Number(product.storePrice) || mrp))
  );
  const weightGrams = Math.max(1, Math.round(Number(product.weightGrams) || 250));
  const rawOffer = String(product.offerType || 'NONE').trim() as OfferType;
  const offerType: OfferType = VALID_OFFER_TYPES.has(rawOffer) ? rawOffer : 'NONE';
  const rawGst = Number(product.gstPercent);
  const gstPercent = VALID_GST_SLABS.has(rawGst) ? rawGst : 12;

  return {
    barcode: cleanBarcode,
    name: cleanName,
    brand: String(product.brand || 'Store Brand').trim(),
    unit: String(product.unit || `${weightGrams} g`).trim(),
    category: String(product.category || 'Staples & Grains').trim(),
    mrp,
    storePrice,
    weightGrams,
    emoji:
      String(product.brand || cleanName || 'SK')
        .replace(/[^a-zA-Z0-9]/g, '')
        .slice(0, 2)
        .toUpperCase() || 'SK',
    bgColor: product.bgColor || '#F4F4F5',
    accentColor: product.accentColor || '#18181B',
    aisle: String(product.aisle || 'Aisle 01').trim(),
    gstPercent,
    offerType,
    offerTag: product.offerTag || OFFER_TAG_MAP[offerType],
    packageColorHex: product.packageColorHex || '#10B981',
    packageColorName: String(
      product.packageColorName || 'Standard Retail Pack'
    ).trim(),
    isQuickTest: Boolean(product.isQuickTest),
    isHighValueAudit: storePrice >= 300,
    imageUrl:
      typeof product.imageUrl === 'string' && product.imageUrl.trim()
        ? product.imageUrl.trim()
        : undefined,
    priceSource: product.priceSource || 'STORE_POS',
  };
}

function buildStoreSlugId(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);
  const suffix = Math.floor(1000 + Math.random() * 9000);
  return `store-${slug || 'branch'}-${suffix}`;
}

function haversineDistanceKm(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export default async function handler(req: any, res: any) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method === 'POST' || req.method === 'PUT') {
    const staffSession = requireStaffSession(req, res);
    if (!staffSession) return;
    // Prices, products and store details are a manager's job, not the gate's
    if (!staffSession.isManager) {
      return res.status(403).json({
        ok: false,
        code: 'MANAGER_REQUIRED',
        error: 'Only a store manager can change products, prices or store details.',
      });
    }
    const audit = (action: string, entity: string, entityId: string | null, after?: unknown) =>
      dbWriteAudit({
        orgId: staffSession.orgId,
        branchId: staffSession.branchId,
        actorType: 'STAFF',
        actorId: staffSession.employeeId,
        action,
        entity,
        entityId,
        after,
        ip: clientIp(req),
      });

    // From Phase 2c-2 a manager's catalogue changes apply to their own store
    // only. Without the multi-store tables (local development) the shared list
    // is changed instead, as before.
    const branch: BranchRef | null | undefined = await dbResolveBranch(
      staffSession.branchId || staffSession.assignedStore
    );
    if (branch === null) {
      return res.status(409).json({
        ok: false,
        code: 'NO_BRANCH',
        error: 'Your account is not linked to a store. Ask an admin to assign you to one.',
      });
    }
    const currentCatalog = async () =>
      branch ? dbGetBranchCatalog(branch.id) : (await dbGetCatalogAndStores()).products;
    const scope = branch ? { scope: 'BRANCH', branch: branch.name } : { scope: 'SHARED' };

    const body =
      typeof req.body === 'string'
        ? JSON.parse(req.body || '{}')
        : req.body || {};
    const { action, product, replaceAll, batch } = body;

    if (
      action === 'sync-open-india-catalog' ||
      action === 'import-open-source'
    ) {
      const validBatches = new Set<IndiaCatalogSyncBatch>([
        'essentials',
        'groceries',
        'personal_household',
        'open_prices_inr',
        'all',
      ]);
      const resolvedBatch: IndiaCatalogSyncBatch = validBatches.has(batch)
        ? batch
        : 'all';
      try {
        const imported = await fetchRealIndiaHypermarketCatalog(resolvedBatch);
        if (branch) {
          await dbUpsertBranchProducts(branch, imported, { source: 'MANUAL', replaceAll: Boolean(replaceAll) });
        } else {
          await dbBulkUpsertProducts(imported, Boolean(replaceAll));
        }
        await audit('CATALOG_IMPORT', 'product', null, {
          ...scope,
          source: 'OPEN_FACTS_INDIA',
          batch: resolvedBatch,
          count: imported.length,
          replaceAll: Boolean(replaceAll),
        });
        const products = await currentCatalog();
        return res.status(200).json({
          ok: true,
          batch: resolvedBatch,
          source: 'OPEN_FACTS_INDIA_MULTI',
          importedCount: imported.length,
          skuCount: products.length,
          catalog: products,
        });
      } catch (err: any) {
        return res.status(502).json({
          ok: false,
          error:
            err?.message ||
            'Failed to fetch live products from Open Food / Beauty / Products Facts India',
        });
      }
    }

    if (action === 'bulk-upsert-products') {
      if (!Array.isArray(body.products)) {
        return res.status(400).json({
          ok: false,
          error: 'products array is required',
        });
      }
      if (body.products.length > 1000) {
        return res.status(400).json({
          ok: false,
          error: 'Maximum 1000 items allowed per CSV import.',
        });
      }
      const validItems: BackendCatalogItem[] = [];
      let skippedCount = 0;
      for (const rawItem of body.products) {
        const normalized = normalizeCatalogProduct(rawItem);
        if (normalized) {
          validItems.push(normalized);
        } else {
          skippedCount += 1;
        }
      }
      if (validItems.length === 0) {
        return res.status(400).json({
          ok: false,
          error: 'No valid products found (each row needs a barcode and name).',
        });
      }
      const importedCount = branch
        ? await dbUpsertBranchProducts(branch, validItems, {
            source: 'CSV',
            replaceAll: Boolean(body.replaceAll),
          })
        : await dbBulkUpsertProducts(validItems, Boolean(body.replaceAll));
      await audit('CATALOG_BULK_UPSERT', 'product', null, {
        ...scope,
        count: importedCount,
        skipped: skippedCount,
        replaceAll: Boolean(body.replaceAll),
      });
      const products = await currentCatalog();
      return res.status(200).json({
        ok: true,
        importedCount,
        skippedCount,
        skuCount: products.length,
        catalog: products,
      });
    }

    if (action === 'delete-product') {
      const barcode = String(body.barcode || '').trim();
      if (!barcode) {
        return res.status(400).json({ ok: false, error: 'Barcode is required' });
      }
      if (branch) {
        await dbDeactivateBranchProduct(branch, barcode);
      } else {
        await dbDeleteProduct(barcode);
      }
      await audit('PRODUCT_DELETE', 'product', barcode, scope);
      const products = await currentCatalog();
      return res.status(200).json({
        ok: true,
        skuCount: products.length,
        catalog: products,
      });
    }

    if (action === 'upsert-store' && body.store) {
      const rawStore = body.store;
      const cleanName = String(rawStore.name || '').trim();
      const cleanCity = String(rawStore.city || '').trim();
      const latitude = Number(rawStore.latitude);
      const longitude = Number(rawStore.longitude);
      if (!cleanName || !cleanCity) {
        return res.status(400).json({
          ok: false,
          error: 'Store name and city are required.',
        });
      }
      if (
        !Number.isFinite(latitude) ||
        !Number.isFinite(longitude) ||
        latitude < -90 ||
        latitude > 90 ||
        longitude < -180 ||
        longitude > 180
      ) {
        return res.status(400).json({
          ok: false,
          error: 'Valid store latitude and longitude are required.',
        });
      }
      const cleanGstin = String(rawStore.gstin || '')
        .trim()
        .toUpperCase();
      if (
        cleanGstin &&
        !/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(cleanGstin)
      ) {
        return res.status(400).json({
          ok: false,
          error:
            'Invalid GSTIN format. Must be a 15-character Indian GSTIN (e.g. 27AADCD1234F1Z5).',
        });
      }
      const storeToSave: BackendStoreBranch = {
        id: String(rawStore.id || '').trim() || buildStoreSlugId(cleanName),
        name: cleanName,
        shortName: String(rawStore.shortName || cleanName).trim(),
        chain: String(rawStore.chain || 'Express Mart').trim(),
        city: cleanCity,
        lane: String(rawStore.lane || 'Express Gate A').trim(),
        latitude,
        longitude,
        gstin: cleanGstin || undefined,
        catalogVersion:
          String(rawStore.catalogVersion || '').trim() ||
          `v${new Date().toISOString().slice(0, 10)}`,
        catalogSizeKb: Math.max(1, Number(rawStore.catalogSizeKb) || 412),
      };
      if (branch && (!branch.legacyStoreId || storeToSave.id !== branch.legacyStoreId)) {
        return res.status(403).json({
          ok: false,
          code: 'OWN_STORE_ONLY',
          error: 'You can only edit your own store. New stores are added by the chain admin.',
        });
      }
      const savedStore = await dbUpsertStore(storeToSave);
      await audit('STORE_UPSERT', 'store', savedStore.id, { name: savedStore.name });
      const { stores } = await dbGetCatalogAndStores();
      return res.status(200).json({
        ok: true,
        store: savedStore,
        allStores: stores,
      });
    }

    if (action === 'upsert-product' && product) {
      const itemToSave = normalizeCatalogProduct(product);
      if (!itemToSave) {
        return res.status(400).json({
          ok: false,
          error: 'Barcode and product name are required.',
        });
      }
      let savedProduct = itemToSave;
      if (branch) {
        await dbUpsertBranchProducts(branch, [itemToSave], { source: 'MANUAL' });
        savedProduct = (await dbGetBranchProduct(branch.id, itemToSave.barcode)) || itemToSave;
      } else {
        savedProduct = await dbUpsertProduct(itemToSave);
      }
      await audit('PRODUCT_UPSERT', 'product', savedProduct.barcode, {
        ...scope,
        name: savedProduct.name,
        mrp: savedProduct.mrp,
        storePrice: savedProduct.storePrice,
        offerType: savedProduct.offerType,
      });
      const products = await currentCatalog();
      return res.status(200).json({
        ok: true,
        product: savedProduct,
        catalog: products,
      });
    }

    return res.status(400).json({ ok: false, error: 'Invalid catalog mutation' });
  }

  const { store, lat, lng, barcode } = req.query || {};

  // Live single-barcode resolution (Store DB -> Live INR Price Refresh if ESTIMATED -> Open Facts + Live INR Price)
  if (barcode !== undefined && String(barcode).trim() !== '') {
    const cleanBarcode = String(barcode).trim();
    // The store's own list wins; the shared list and live lookups fill gaps.
    const lookupBranch = store ? await dbResolveBranch(String(store)) : undefined;
    const branchId = lookupBranch ? lookupBranch.id : null;
    if (branchId) {
      const own = await dbGetBranchProduct(branchId, cleanBarcode);
      if (own === null) {
        return res.status(404).json({
          ok: false,
          found: false,
          error: 'This item is not sold at this store.',
        });
      }
      if (own && own.priceSource && own.priceSource !== 'ESTIMATED') {
        return res.status(200).json({ ok: true, found: true, source: own.priceSource, product: own });
      }
    }
    const asSold = async (p: BackendCatalogItem) =>
      branchId ? ((await dbGetBranchProduct(branchId, p.barcode)) ?? p) : p;
    const existing = await dbGetProductByBarcode(cleanBarcode);
    if (existing) {
      if (!existing.priceSource || existing.priceSource === 'ESTIMATED') {
        const refreshedPrice = await fetchLiveInrPriceForProduct({
          barcode: existing.barcode,
          name: existing.name,
          brand: existing.brand,
          unit: existing.unit,
        });
        if (refreshedPrice) {
          const upgraded = await dbUpsertProduct({
            ...existing,
            mrp: refreshedPrice.mrp,
            storePrice: refreshedPrice.storePrice,
            priceSource: refreshedPrice.priceSource,
            isHighValueAudit: refreshedPrice.storePrice >= 300,
          });
          return res.status(200).json({
            ok: true,
            found: true,
            source: refreshedPrice.priceSource,
            product: await asSold(upgraded),
          });
        }
      }
      return res.status(200).json({
        ok: true,
        found: true,
        source: existing.priceSource || 'STORE_DB',
        product: await asSold(existing),
      });
    }

    const liveProduct = await lookupRealBarcodeLive(cleanBarcode);
    if (liveProduct) {
      const saved = await dbUpsertProduct(liveProduct);
      return res.status(200).json({
        ok: true,
        found: true,
        source: 'OPEN_FACTS_LIVE',
        product: await asSold(saved),
      });
    }

    return res.status(404).json({
      ok: false,
      found: false,
      error:
        'Barcode not found in store catalog or public Indian product registry. Ask store staff to add it.',
    });
  }

  const { stores, products: initialProducts, source } = await dbGetCatalogAndStores();
  let products = initialProducts;
  if (products.length === 0) {
    try {
      const imported = await fetchRealIndiaHypermarketCatalog();
      await dbBulkUpsertProducts(imported, false);
      const refreshed = await dbGetCatalogAndStores();
      products = refreshed.products;
    } catch {
      // Return empty catalog if external fetch fails offline
    }
  }

  let matchedStore = stores[0];
  let matchedDistanceKm: number | undefined;
  let allStoresWithDistance: Array<BackendStoreBranch & { distanceKm?: number }> = stores;

  if (lat !== undefined && lng !== undefined && String(lat) !== '' && String(lng) !== '') {
    const userLat = parseFloat(String(lat));
    const userLng = parseFloat(String(lng));
    if (!Number.isNaN(userLat) && !Number.isNaN(userLng)) {
      allStoresWithDistance = stores
        .map((branch) => ({
          ...branch,
          distanceKm:
            Math.round(
              haversineDistanceKm(
                userLat,
                userLng,
                branch.latitude,
                branch.longitude
              ) * 100
            ) / 100,
        }))
        .sort((a, b) => a.distanceKm - b.distanceKm);
      if (allStoresWithDistance.length > 0) {
        matchedStore = allStoresWithDistance[0];
        matchedDistanceKm = allStoresWithDistance[0].distanceKm;
      }
    }
  } else if (store) {
    const found = stores.find(
      (b) => b.name === store || b.id === store || b.shortName === store
    );
    if (found) matchedStore = found;
  }

  // The matched store's own product list (shared list without the new tables)
  const listBranch = matchedStore ? await dbResolveBranch(matchedStore.id) : undefined;
  if (listBranch) {
    products = await dbGetBranchCatalog(listBranch.id);
  }

  return res.status(200).json({
    ok: true,
    dbSource: source,
    syncedAt: new Date().toISOString(),
    livePricingCapabilities: {
      openPricesInr: true,
      googleShoppingInr: Boolean(process.env.SERPER_API_KEY || process.env.SERPAPI_KEY),
      storePosApi: Boolean(process.env.STORE_POS_API_URL),
    },
    store: matchedStore,
    matchedDistanceKm,
    allStores: allStoresWithDistance,
    skuCount: products.length,
    catalog: products,
  });
}
