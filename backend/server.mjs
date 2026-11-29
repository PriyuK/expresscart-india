import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { URL } from 'node:url';
import Razorpay from 'razorpay';

const PORT = process.env.PORT || 4000;
const HMAC_SECRET =
  process.env.EXPRESSCART_HMAC_SECRET || 'expresscart-india-hmac-secret-2026';
const DB_FILE = path.join(os.tmpdir(), 'expresscart-india-backend-db.json');
const VALID_STORE_PASSCODES = ['1234', '2468', '9999'];

const PILOT_STORE_BRANCHES = [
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

function computeCheckoutTrustDelta(securityFlags = [], swappedUnpaidCount = 0) {
  if (securityFlags.length === 0 && swappedUnpaidCount === 0) {
    return 2;
  }
  let delta = 0;
  for (const flag of securityFlags) {
    if (flag.type === 'BARCODE_SWAP_SUSPECTED') {
      delta -= 15;
    } else if (flag.type === 'UNSCANNED_DROP_DETECTED') {
      delta -= flag.resolved ? 2 : 10;
    }
  }
  delta -= swappedUnpaidCount * 10;
  return delta;
}

function pickDynamicAuditItems(combinedItems, trustScore, securityFlags = []) {
  if (!Array.isArray(combinedItems) || combinedItems.length === 0) return [];
  const hasUnresolvedFlag = securityFlags.some((f) => !f.resolved);
  let auditLimit = 3;
  if (hasUnresolvedFlag || trustScore < 70) {
    auditLimit = 5;
  } else if (trustScore >= 90 && securityFlags.length === 0) {
    auditLimit = 2;
  }

  const sortedByPrice = [...combinedItems].sort((a, b) => {
    if (b.storePrice !== a.storePrice) return b.storePrice - a.storePrice;
    return b.storePrice * (b.quantity || 1) - a.storePrice * (a.quantity || 1);
  });

  if (sortedByPrice.length <= auditLimit) return sortedByPrice;
  const topFixed = sortedByPrice.slice(0, auditLimit - 1);
  const rest = sortedByPrice.slice(auditLimit - 1);
  const randomPick = rest[Math.floor(Math.random() * rest.length)];
  return [...topFixed, randomPick];
}

function signExitPass({
  orderId,
  storeName,
  totalPrice,
  totalItemCount,
  cartWeightGrams,
  customerPhone,
}) {
  const canonical = `${orderId}|${storeName}|${totalPrice}|${totalItemCount}|${cartWeightGrams}|${customerPhone}`;
  const digest = crypto
    .createHmac('sha256', HMAC_SECRET)
    .update(canonical)
    .digest('hex')
    .slice(0, 16)
    .toUpperCase();
  return `HMAC-SHA256-${digest}`;
}

function loadDb() {
  try {
    if (fs.existsSync(DB_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(DB_FILE, 'utf-8'));
      if (parsed && parsed.usersByPhone) {
        if (!parsed.productsByBarcode) parsed.productsByBarcode = {};
        return parsed;
      }
    }
  } catch {}
  const initial = {
    usersByPhone: {
      '9820411290': {
        name: 'Aarav Sharma',
        phone: '9820411290',
        role: 'SHOPPER',
        isVerified: true,
        aadhaarLast4: '8492',
        trustScore: 98,
        walletBalance: 1500,
        verifiedAt: new Date().toISOString(),
      },
      '9820099100': {
        name: 'Rajesh Deshmukh (Gate Staff)',
        phone: '9820099100',
        role: 'STORE_STAFF',
        employeeId: 'EMP-101',
        assignedStore: 'Reliance/DMart Express Pilot - Store #01',
        isVerified: true,
        trustScore: 100,
        walletBalance: 0,
        verifiedAt: new Date().toISOString(),
      },
    },
    productsByBarcode: {},
    familyRoomsByPin: {},
    ordersById: {},
    stores: PILOT_STORE_BRANCHES,
  };
  fs.writeFileSync(DB_FILE, JSON.stringify(initial, null, 2));
  return initial;
}

function saveDb(db) {
  try {
    fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
  } catch {}
}

function sendJson(res, status, payload) {
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  });
  res.end(JSON.stringify(payload));
}

function readEnvFileValue(key) {
  const candidates = [
    path.join(process.cwd(), '.env.local'),
    path.join(process.cwd(), '.env'),
    path.join(process.cwd(), 'backend', '.env.local'),
    path.join(process.cwd(), 'backend', '.env'),
  ];
  for (const envPath of candidates) {
    try {
      if (!fs.existsSync(envPath)) continue;
      const raw = fs.readFileSync(envPath, 'utf-8');
      for (const line of raw.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        const eqIdx = trimmed.indexOf('=');
        if (eqIdx <= 0) continue;
        const k = trimmed.slice(0, eqIdx).trim();
        if (k !== key) continue;
        let val = trimmed.slice(eqIdx + 1).trim();
        if (
          (val.startsWith('"') && val.endsWith('"')) ||
          (val.startsWith("'") && val.endsWith("'"))
        ) {
          val = val.slice(1, -1);
        }
        if (val) return val;
      }
    } catch {}
  }
  return '';
}

function getRazorpayCredentials() {
  const keyId = String(
    process.env.RAZORPAY_KEY_ID || readEnvFileValue('RAZORPAY_KEY_ID') || ''
  ).trim();
  const keySecret = String(
    process.env.RAZORPAY_KEY_SECRET || readEnvFileValue('RAZORPAY_KEY_SECRET') || ''
  ).trim();
  const missing = [];
  if (!keyId) missing.push('RAZORPAY_KEY_ID');
  if (!keySecret) missing.push('RAZORPAY_KEY_SECRET');
  if (missing.length > 0) {
    console.error(
      `[Razorpay] Configuration error: missing environment variable(s): ${missing.join(', ')}`
    );
    const err = new Error(`payment provider misconfigured: missing ${missing.join(', ')}`);
    err.isConfigError = true;
    throw err;
  }
  return { keyId, keySecret };
}

async function withRazorpayRetry(operation, maxRetries = 2) {
  let attempt = 0;
  while (true) {
    try {
      return await operation();
    } catch (err) {
      const status = typeof err?.statusCode === 'number' ? err.statusCode : err?.status;
      const code = String(err?.code || '').toUpperCase();
      const retryable =
        (status !== undefined && status >= 500) ||
        ['ETIMEDOUT', 'ECONNRESET', 'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN'].includes(code);
      if (attempt >= maxRetries || !retryable) {
        throw err;
      }
      const delayMs = 250 * Math.pow(2, attempt);
      attempt += 1;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

function mapRazorpayError(err) {
  if (err?.isConfigError) {
    return { status: 500, message: 'payment provider misconfigured' };
  }
  const status = typeof err?.statusCode === 'number' ? err.statusCode : err?.status;
  const errorCode = err?.error?.code || err?.code || 'RAZORPAY_ERROR';
  const description =
    err?.error?.description || err?.description || err?.message || 'Payment provider error';
  if (status === 401) {
    console.error(
      `[Razorpay] 401 Unauthorized (${errorCode}): verify RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET`
    );
    return { status: 500, message: 'payment provider misconfigured' };
  }
  if (status === 400) {
    console.warn(`[Razorpay] 400 ${errorCode}: ${description}`);
    return { status: 400, message: description };
  }
  if (status !== undefined && status >= 400 && status < 500) {
    return { status, message: description };
  }
  console.error(`[Razorpay] Upstream error (${errorCode}): ${description}`);
  return { status: 503, message: 'Payment provider temporarily unavailable' };
}

const server = http.createServer((req, res) => {
  if (req.method === 'OPTIONS') {
    return sendJson(res, 200, { ok: true });
  }

  const parsedUrl = new URL(req.url || '/', `http://localhost:${PORT}`);
  const pathname = parsedUrl.pathname;
  let bodyRaw = '';

  req.on('data', (chunk) => {
    bodyRaw += chunk;
  });

  req.on('end', async () => {
    let body = {};
    try {
      if (bodyRaw) body = JSON.parse(bodyRaw);
    } catch {}

    const db = loadDb();

    if (pathname === '/' || pathname === '/api/health') {
      return sendJson(res, 200, {
        ok: true,
        service: 'ExpressCart India Backend API',
        databaseMode: process.env.DATABASE_URL ? 'POSTGRESQL_CLOUD' : 'LOCAL_DISK_DB',
        usersCount: Object.keys(db.usersByPhone).length,
        ordersCount: Object.keys(db.ordersById).length,
      });
    }

    if (pathname === '/api/catalog') {
      const importFromOpenSource = async (source = 'dummyjson', replaceExisting = false) => {
        const url =
          source === 'openfoodfacts'
            ? 'https://world.openfoodfacts.org/api/v2/search?countries_tags_en=india&page_size=50&fields=code,product_name,brands,quantity,product_quantity,categories_tags,image_front_small_url'
            : 'https://dummyjson.com/products?limit=100';
        const apiRes = await fetch(url, {
          headers: { Accept: 'application/json', 'User-Agent': 'ExpressCartIndia/1.0' },
        });
        if (!apiRes.ok) {
          throw new Error(`Open-source API returned ${apiRes.status}`);
        }
        const data = await apiRes.json();
        const rawProducts = Array.isArray(data?.products) ? data.products : [];
        if (replaceExisting) {
          db.productsByBarcode = {};
        }
        let importedCount = 0;

        rawProducts.forEach((p, idx) => {
          const barcode =
            source === 'openfoodfacts'
              ? String(p?.code || '').trim()
              : String(p?.meta?.barcode || '').trim() ||
                `8909900${String(p.id || idx + 1).padStart(6, '0')}`;
          const name =
            source === 'openfoodfacts'
              ? String(p?.product_name || '').trim()
              : String(p?.title || '').trim();
          if (!barcode || !name) return;

          const brand =
            source === 'openfoodfacts'
              ? String(p.brands || 'Store Select').split(',')[0].trim()
              : String(p.brand || 'FreshMart').trim();
          const weightGrams =
            source === 'openfoodfacts'
              ? Math.max(50, Math.round(Number(p.product_quantity) || 250))
              : Math.max(50, Math.round((Number(p.weight) || 1) * 150));
          const storePrice =
            source === 'openfoodfacts'
              ? 40 + ((idx * 35) % 260)
              : Math.max(20, Math.round((Number(p.price) || 2.5) * 45));
          const mrp = Math.round(storePrice * 1.12);

          db.productsByBarcode[barcode] = {
            barcode,
            name,
            brand,
            unit: source === 'openfoodfacts' ? String(p.quantity || `${weightGrams} g`) : `${weightGrams} g`,
            category: 'Staples & Grains',
            mrp,
            storePrice,
            weightGrams,
            emoji: (brand || name).replace(/[^a-zA-Z0-9]/g, '').slice(0, 2).toUpperCase() || 'OS',
            bgColor: '#FEF3C7',
            accentColor: '#92400E',
            aisle: `Aisle 0${(idx % 6) + 1}`,
            gstPercent: 5,
            offerType: idx % 3 === 0 ? 'BUY_2_EXTRA_10_OFF' : 'NONE',
            offerTag: idx % 3 === 0 ? 'Buy 2+ get extra 10% off' : undefined,
            packageColorHex: '#D97706',
            packageColorName: 'Open-Source Retail Pack',
            imageUrl:
              source === 'openfoodfacts'
                ? p.image_front_small_url || undefined
                : p.thumbnail || undefined,
          };
          importedCount += 1;
        });

        saveDb(db);
        return importedCount;
      };

      if (req.method === 'POST' || req.method === 'PUT') {
        if (body.action === 'import-open-source') {
          const source = body.source === 'openfoodfacts' ? 'openfoodfacts' : 'dummyjson';
          try {
            const importedCount = await importFromOpenSource(source, true);
            const allProducts = Object.values(db.productsByBarcode);
            return sendJson(res, 200, {
              ok: true,
              source,
              importedCount,
              catalog: allProducts,
              customProducts: allProducts,
            });
          } catch (err) {
            return sendJson(res, 502, {
              ok: false,
              error: err?.message || 'Failed to fetch open-source products',
            });
          }
        }
        if (body.action === 'upsert-product' && body.product?.barcode) {
          db.productsByBarcode[body.product.barcode] = body.product;
          saveDb(db);
          const allProducts = Object.values(db.productsByBarcode);
          return sendJson(res, 200, {
            ok: true,
            product: body.product,
            catalog: allProducts,
            customProducts: allProducts,
          });
        }
        return sendJson(res, 400, { ok: false, error: 'Invalid product payload' });
      }

      if (Object.keys(db.productsByBarcode).length === 0) {
        try {
          await importFromOpenSource('dummyjson', true);
        } catch {}
      }
      const allProducts = Object.values(db.productsByBarcode);
      return sendJson(res, 200, {
        ok: true,
        syncedAt: new Date().toISOString(),
        store: PILOT_STORE_BRANCHES[0],
        allStores: PILOT_STORE_BRANCHES,
        skuCount: allProducts.length,
        catalog: allProducts,
        customProducts: allProducts,
      });
    }

    if (pathname === '/api/auth') {
      if (req.method === 'GET') {
        const phone = (parsedUrl.searchParams.get('phone') || '')
          .replace(/\D/g, '')
          .slice(-10);
        const user = db.usersByPhone[phone];
        return user
          ? sendJson(res, 200, { ok: true, userProfile: user })
          : sendJson(res, 404, { ok: false, error: 'Not found' });
      }
      const cleanPhone = String(body.phone || '9820411290')
        .replace(/\D/g, '')
        .slice(-10);
      if (body.action === 'verify-otp') {
        const requestedRole =
          body.role === 'STORE_STAFF' ? 'STORE_STAFF' : 'SHOPPER';
        if (requestedRole === 'STORE_STAFF') {
          if (!String(body.employeeId || '').trim()) {
            return sendJson(res, 400, {
              ok: false,
              error: 'Employee ID is required for Store Staff login',
            });
          }
          if (!VALID_STORE_PASSCODES.includes(String(body.storePasscode || '').trim())) {
            return sendJson(res, 401, {
              ok: false,
              error: 'Invalid Store Authorization Passcode',
            });
          }
        }
        const existing = db.usersByPhone[cleanPhone];
        const profile = {
          name: String(
            body.name ||
              existing?.name ||
              (requestedRole === 'STORE_STAFF'
                ? 'Store Staff Associate'
                : 'Express Shopper')
          ).trim(),
          phone: cleanPhone,
          role: requestedRole,
          employeeId:
            requestedRole === 'STORE_STAFF'
              ? String(body.employeeId || existing?.employeeId || 'EMP-101')
                  .trim()
                  .toUpperCase()
              : undefined,
          assignedStore:
            requestedRole === 'STORE_STAFF'
              ? body.assignedStore ||
                existing?.assignedStore ||
                PILOT_STORE_BRANCHES[0].name
              : undefined,
          isVerified: true,
          aadhaarLast4: body.aadhaarLast4 || existing?.aadhaarLast4,
          trustScore: requestedRole === 'STORE_STAFF' ? 100 : existing?.trustScore ?? 98,
          walletBalance: existing?.walletBalance ?? 1500,
          verifiedAt: new Date().toISOString(),
        };
        db.usersByPhone[cleanPhone] = profile;
        saveDb(db);
        return sendJson(res, 200, { ok: true, userProfile: profile });
      }
      if (body.action === 'topup-wallet') {
        const user = db.usersByPhone[cleanPhone];
        if (user) {
          user.walletBalance += Number(body.amount) || 0;
          saveDb(db);
        }
        return sendJson(res, 200, { ok: true, userProfile: user });
      }
      if (body.action === 'link-kyc') {
        const user = db.usersByPhone[cleanPhone];
        if (user) {
          user.aadhaarLast4 = String(body.aadhaarLast4 || '')
            .replace(/\D/g, '')
            .slice(-4);
          user.trustScore = Math.min(100, (user.trustScore ?? 95) + 4);
          saveDb(db);
        }
        return sendJson(res, 200, { ok: true, userProfile: user });
      }
      if (body.action === 'adjust-trust') {
        const user = db.usersByPhone[cleanPhone];
        if (user) {
          user.trustScore = Math.max(
            0,
            Math.min(100, (user.trustScore ?? 95) + (Number(body.trustDelta) || 0))
          );
          saveDb(db);
        }
        return sendJson(res, 200, { ok: true, userProfile: user });
      }
      return sendJson(res, 200, { ok: true });
    }

    if (pathname === '/api/family') {
      const cleanPin = String(
        body.pinCode || parsedUrl.searchParams.get('pinCode') || '4829'
      )
        .replace(/\D/g, '')
        .slice(0, 4);
      if (req.method === 'GET') {
        return sendJson(res, 200, {
          ok: true,
          room: db.familyRoomsByPin[cleanPin] || null,
        });
      }
      const existing = db.familyRoomsByPin[cleanPin] || {
        session: {
          sessionId: `FAM-${cleanPin}`,
          pinCode: cleanPin,
          hostName: body.hostName || 'Primary Shopper (Cart #1)',
          hostPhone: body.hostPhone || '9820411290',
          memberName: body.memberName || 'Family Member (Cart #2)',
          isActive: true,
          createdAt: new Date().toLocaleTimeString(),
        },
        cart1Items: [],
        cart2Items: [],
      };
      if (Array.isArray(body.cart1Items)) existing.cart1Items = body.cart1Items;
      if (Array.isArray(body.cart2Items)) existing.cart2Items = body.cart2Items;
      existing.updatedAt = new Date().toISOString();
      db.familyRoomsByPin[cleanPin] = existing;
      saveDb(db);
      return sendJson(res, 200, { ok: true, room: existing });
    }

    if (pathname === '/api/orders') {
      if (req.method === 'GET') {
        const orderId = parsedUrl.searchParams.get('orderId');
        const phone = parsedUrl.searchParams.get('phone');
        if (orderId) {
          const found = db.ordersById[orderId];
          return found
            ? sendJson(res, 200, { ok: true, signatureValid: true, exitPass: found })
            : sendJson(res, 404, { ok: false, error: 'Order not found' });
        }
        let orders = Object.values(db.ordersById).reverse();
        if (phone) {
          const clean = phone.replace(/\D/g, '').slice(-10);
          orders = orders.filter((o) => o.customerPhone === clean);
        }
        return sendJson(res, 200, { ok: true, orders });
      }
      if (body.action === 'approve-exit') {
        const order = db.ordersById[body.orderId];
        if (order) {
          order.exitVerified = true;
          order.verificationMode =
            order.verificationMode === 'PHYSICAL_COUNTER_BILL'
              ? 'PHYSICAL_COUNTER_BILL'
              : 'QR_GATE_SCAN';
          order.verifiedByStaffId = body.staffId || 'EMP-101';
          order.verifiedAt = new Date().toISOString();
          saveDb(db);
          return sendJson(res, 200, { ok: true, exitPass: order });
        }
        return sendJson(res, 404, { ok: false, error: 'Order not found' });
      }
      if (body.action === 'send-to-counter') {
        const order = db.ordersById[body.orderId];
        if (order) {
          order.requiresCounterCheckout = true;
          order.verificationMode = 'COUNTER_HANDOFF';
          order.counterStatus = 'SENT_TO_COUNTER';
          saveDb(db);
          return sendJson(res, 200, { ok: true, exitPass: order });
        }
        return sendJson(res, 404, { ok: false, error: 'Order not found' });
      }
      if (body.action === 'verify-physical-bill') {
        const order = db.ordersById[body.orderId];
        if (order) {
          const resolutionType = body.resolutionType || 'COUNTER_HANDOFF_PAID';
          const shouldRefund =
            resolutionType === 'COUNTER_FULL_REBILL_REFUND' &&
            !order.requiresCounterCheckout &&
            order.paymentMethod !== 'Pay at Counter' &&
            order.counterStatus !== 'CLEARED_PHYSICAL_BILL';
          if (shouldRefund && order.customerPhone && db.usersByPhone[order.customerPhone]) {
            db.usersByPhone[order.customerPhone].walletBalance += order.totalPrice || 0;
          }
          order.exitVerified = true;
          order.requiresCounterCheckout = true;
          order.verificationMode = 'PHYSICAL_COUNTER_BILL';
          order.counterStatus = 'CLEARED_PHYSICAL_BILL';
          order.physicalBillRef =
            String(body.physicalBillRef || '').trim() ||
            `POS-${Date.now().toString().slice(-4)}`;
          order.counterResolutionType = resolutionType;
          order.verifiedByStaffId = body.staffId || 'EMP-101';
          order.verifiedAt = new Date().toISOString();
          saveDb(db);
          return sendJson(res, 200, { ok: true, exitPass: order });
        }
        return sendJson(res, 404, { ok: false, error: 'Order not found' });
      }
      if (body.action === 'checkout') {
        const cart1 = body.cart1Items || [];
        const cart2 = body.cart2Items || [];
        const all = [...cart1, ...cart2];
        const securityFlags = Array.isArray(body.securityFlags)
          ? body.securityFlags
          : [];
        const swappedUnpaid = Array.isArray(body.swappedUnpaidBarcodesInBasket)
          ? body.swappedUnpaidBarcodesInBasket
          : [];
        const customerPhone = String(body.customerPhone || '9820411290')
          .replace(/\D/g, '')
          .slice(-10);

        const existingUser = db.usersByPhone[customerPhone];
        const baseTrust = existingUser?.trustScore ?? 95;
        const trustDelta = computeCheckoutTrustDelta(
          securityFlags,
          swappedUnpaid.length
        );
        const updatedTrustScore = Math.max(
          0,
          Math.min(100, baseTrust + trustDelta)
        );
        if (existingUser) {
          existingUser.trustScore = updatedTrustScore;
        }
        const forceCounter = Boolean(
          body.requiresCounterCheckout || updatedTrustScore < 40
        );
        const resolvedPaymentMethod = forceCounter
          ? 'Pay at Counter'
          : body.paymentMethod || 'ExpressWallet';

        const totalItemCount = all.reduce((s, i) => s + (i.quantity || 1), 0);
        const totalPrice = all.reduce(
          (s, i) => s + i.storePrice * (i.quantity || 1),
          0
        );
        const totalMrp = all.reduce((s, i) => s + i.mrp * (i.quantity || 1), 0);
        const cartWeightGrams = all.reduce(
          (s, i) => s + i.weightGrams * (i.quantity || 1),
          0
        );
        const orderId = `EXP-IN-${Math.floor(100000 + Math.random() * 900000)}`;
        const signature = signExitPass({
          orderId,
          storeName: body.storeName || 'Reliance/DMart Express Pilot - Store #01',
          totalPrice,
          totalItemCount,
          cartWeightGrams,
          customerPhone,
        });
        const auditItems = pickDynamicAuditItems(
          all,
          updatedTrustScore,
          securityFlags
        );
        const exitPass = {
          type: 'EXPRESSCART_EXIT_PASS',
          orderId,
          storeName: body.storeName || 'Reliance/DMart Express Pilot - Store #01',
          timestamp: new Date().toISOString(),
          upiRef: `SRV-${Date.now().toString().slice(-6)}`,
          paymentMethod: resolvedPaymentMethod,
          customerName: existingUser?.name || body.customerName || 'Verified Shopper',
          customerPhone,
          customerTrustScore: updatedTrustScore,
          signature,
          totalPrice,
          totalMrp,
          totalSavings: totalMrp - totalPrice,
          totalItemCount,
          cartWeightGrams,
          isFamilyOrder: Boolean(body.isFamilyOrder),
          cart1ItemCount: cart1.reduce((s, i) => s + (i.quantity || 1), 0),
          cart1WeightGrams: cart1.reduce(
            (s, i) => s + i.weightGrams * (i.quantity || 1),
            0
          ),
          cart2ItemCount: cart2.reduce((s, i) => s + (i.quantity || 1), 0),
          cart2WeightGrams: cart2.reduce(
            (s, i) => s + i.weightGrams * (i.quantity || 1),
            0
          ),
          auditItems,
          allPaidItems: all,
          securityFlags,
          actualPhysicalItemsInCart: [
            ...all.map((i) => i.barcode),
            ...swappedUnpaid,
          ],
          exitVerified: false,
          requiresCounterCheckout: forceCounter,
          verificationMode: forceCounter ? 'COUNTER_HANDOFF' : 'QR_GATE_SCAN',
          counterStatus: forceCounter ? 'SENT_TO_COUNTER' : 'NONE',
        };
        db.ordersById[orderId] = exitPass;
        saveDb(db);
        return sendJson(res, 200, { ok: true, exitPass });
      }
      return sendJson(res, 200, { ok: true });
    }

    if (pathname === '/api/create-order' && req.method === 'POST') {
      const currency = String(body.currency || 'INR').trim().toUpperCase();
      if (!/^[A-Z]{3}$/.test(currency)) {
        return sendJson(res, 400, {
          ok: false,
          error: 'Invalid currency: must be a 3-letter ISO 4217 code',
        });
      }
      const cart1 = Array.isArray(body.cart1Items) ? body.cart1Items : [];
      const cart2 = Array.isArray(body.cart2Items) ? body.cart2Items : [];
      const all = [...cart1, ...cart2].filter(
        (i) => i && i.barcode && Number(i.quantity) > 0
      );
      if (all.length === 0) {
        return sendJson(res, 400, {
          ok: false,
          error: 'Cart is empty: add at least one item before creating an order',
        });
      }

      const totalPrice = all.reduce(
        (s, i) => s + (Number(i.storePrice) || 0) * (Number(i.quantity) || 1),
        0
      );
      const amountSubunits = Math.round(totalPrice * 100);
      if (!Number.isInteger(amountSubunits) || amountSubunits < 100) {
        return sendJson(res, 400, {
          ok: false,
          error: 'Invalid order amount: must be at least 100 subunits',
        });
      }

      let creds;
      try {
        creds = getRazorpayCredentials();
      } catch (err) {
        const mapped = mapRazorpayError(err);
        return sendJson(res, mapped.status, { ok: false, error: mapped.message });
      }

      const client = new Razorpay({
        key_id: creds.keyId,
        key_secret: creds.keySecret,
      });
      const internalOrderId = `EXP-IN-${Math.floor(100000 + Math.random() * 900000)}`;

      let rzpOrder;
      try {
        rzpOrder = await withRazorpayRetry(() =>
          client.orders.create({
            amount: amountSubunits,
            currency,
            receipt: internalOrderId.slice(0, 40),
            notes: { order_id: internalOrderId },
          })
        );
      } catch (err) {
        const mapped = mapRazorpayError(err);
        return sendJson(res, mapped.status, { ok: false, error: mapped.message });
      }

      if (!rzpOrder || typeof rzpOrder.id !== 'string' || !rzpOrder.id) {
        console.error('[Razorpay] Response contract mismatch: missing order id');
        return sendJson(res, 502, {
          ok: false,
          error: 'Invalid response from payment provider',
        });
      }

      const customerPhone = String(body.customerPhone || '9820411290')
        .replace(/\D/g, '')
        .slice(-10);
      const existingUser = db.usersByPhone[customerPhone];
      const totalItemCount = all.reduce((s, i) => s + (Number(i.quantity) || 1), 0);
      const totalMrp = all.reduce(
        (s, i) => s + (Number(i.mrp) || Number(i.storePrice) || 0) * (Number(i.quantity) || 1),
        0
      );
      const cartWeightGrams = all.reduce(
        (s, i) => s + (Number(i.weightGrams) || 0) * (Number(i.quantity) || 1),
        0
      );
      const storeName = body.storeName || PILOT_STORE_BRANCHES[0].name;
      const exitPass = {
        type: 'EXPRESSCART_EXIT_PASS',
        orderId: internalOrderId,
        storeName,
        timestamp: new Date().toISOString(),
        upiRef: rzpOrder.id,
        paymentMethod: body.paymentMethod || 'Razorpay Checkout',
        customerName: existingUser?.name || body.customerName || 'Verified Shopper',
        customerPhone,
        customerTrustScore: existingUser?.trustScore ?? 95,
        signature: signExitPass({
          orderId: internalOrderId,
          storeName,
          totalPrice,
          totalItemCount,
          cartWeightGrams,
          customerPhone,
        }),
        totalPrice,
        totalMrp,
        totalSavings: totalMrp - totalPrice,
        totalItemCount,
        cartWeightGrams,
        isFamilyOrder: Boolean(body.isFamilyOrder),
        auditItems: all.slice(0, 3),
        allPaidItems: all,
        securityFlags: Array.isArray(body.securityFlags) ? body.securityFlags : [],
        actualPhysicalItemsInCart: all.map((i) => i.barcode),
        exitVerified: false,
        requiresCounterCheckout: false,
        verificationMode: 'QR_GATE_SCAN',
        counterStatus: 'NONE',
        razorpayOrderId: rzpOrder.id,
        paymentStatus: 'PENDING',
        paymentEvents: [
          {
            event: 'order.created',
            status: 'PENDING',
            timestamp: new Date().toISOString(),
          },
        ],
      };
      db.ordersById[internalOrderId] = exitPass;
      saveDb(db);

      return sendJson(res, 200, {
        ok: true,
        order_id: rzpOrder.id,
        amount: rzpOrder.amount,
        currency: rzpOrder.currency,
        key_id: creds.keyId,
        internal_order_id: internalOrderId,
      });
    }

    if (pathname === '/api/verify-payment' && req.method === 'POST') {
      let creds;
      try {
        creds = getRazorpayCredentials();
      } catch (err) {
        const mapped = mapRazorpayError(err);
        return sendJson(res, mapped.status, { ok: false, error: mapped.message });
      }

      const razorpayPaymentId = String(body.razorpay_payment_id || '').trim();
      const razorpayOrderId = String(body.razorpay_order_id || '').trim();
      const razorpaySignature = String(body.razorpay_signature || '').trim();
      if (!razorpayPaymentId || !razorpayOrderId || !razorpaySignature) {
        return sendJson(res, 400, {
          ok: false,
          error:
            'Missing required fields: razorpay_payment_id, razorpay_order_id, razorpay_signature',
        });
      }

      const expectedHex = crypto
        .createHmac('sha256', creds.keySecret)
        .update(`${razorpayOrderId}|${razorpayPaymentId}`)
        .digest('hex');
      const receivedBuf = Buffer.from(razorpaySignature, 'utf8');
      const expectedBuf = Buffer.from(expectedHex, 'utf8');
      const valid =
        receivedBuf.length === expectedBuf.length &&
        crypto.timingSafeEqual(receivedBuf, expectedBuf);

      if (!valid) {
        return sendJson(res, 400, { ok: false, error: 'Invalid payment signature' });
      }

      const existing = Object.values(db.ordersById).find(
        (o) => o.razorpayOrderId === razorpayOrderId
      );
      if (!existing) {
        return sendJson(res, 404, {
          ok: false,
          error: 'Order not found for Razorpay order ID',
        });
      }
      if (existing.paymentStatus === 'PAID') {
        return sendJson(res, 200, {
          ok: true,
          verified: true,
          alreadyPaid: true,
          exitPass: existing,
        });
      }
      existing.paymentStatus = 'PAID';
      existing.razorpayPaymentId = razorpayPaymentId;
      existing.upiRef = razorpayPaymentId;
      existing.paymentEvents = [
        ...(Array.isArray(existing.paymentEvents) ? existing.paymentEvents : []),
        {
          event: 'payment.verified',
          status: 'PAID',
          paymentId: razorpayPaymentId,
          timestamp: new Date().toISOString(),
        },
      ];
      saveDb(db);
      return sendJson(res, 200, {
        ok: true,
        verified: true,
        exitPass: existing,
      });
    }

    if (pathname.startsWith('/api/order-status/') && req.method === 'GET') {
      const orderId = decodeURIComponent(
        pathname.slice('/api/order-status/'.length)
      ).trim();
      if (!orderId) {
        return sendJson(res, 400, { ok: false, error: 'Missing order_id parameter' });
      }
      let creds;
      try {
        creds = getRazorpayCredentials();
      } catch (err) {
        const mapped = mapRazorpayError(err);
        return sendJson(res, mapped.status, { ok: false, error: mapped.message });
      }
      const client = new Razorpay({
        key_id: creds.keyId,
        key_secret: creds.keySecret,
      });
      try {
        const payments = await withRazorpayRetry(() =>
          client.orders.fetchPayments(orderId)
        );
        const items = payments?.items || [];
        const captured = items.find((p) => p?.status === 'captured');
        const existing = Object.values(db.ordersById).find(
          (o) => o.razorpayOrderId === orderId
        );
        if (captured && existing && existing.paymentStatus !== 'PAID') {
          existing.paymentStatus = 'PAID';
          existing.razorpayPaymentId = String(captured.id || '');
          existing.upiRef = String(captured.id || existing.upiRef);
          existing.paymentEvents = [
            ...(Array.isArray(existing.paymentEvents) ? existing.paymentEvents : []),
            {
              event: 'order.status_reconciled',
              status: 'PAID',
              paymentId: String(captured.id || ''),
              eventId: `reconcile:${String(captured.id || orderId)}`,
              timestamp: new Date().toISOString(),
            },
          ];
          saveDb(db);
        }
        return sendJson(res, 200, {
          ok: true,
          order_id: orderId,
          payments: items,
          exitPass: existing || undefined,
        });
      } catch (err) {
        const mapped = mapRazorpayError(err);
        return sendJson(res, mapped.status, { ok: false, error: mapped.message });
      }
    }

    if (pathname === '/api/razorpay-webhook' && req.method === 'POST') {
      const webhookSecret = String(
        process.env.RAZORPAY_WEBHOOK_SECRET ||
          readEnvFileValue('RAZORPAY_WEBHOOK_SECRET') ||
          ''
      ).trim();
      if (!webhookSecret) {
        console.error(
          '[Razorpay] Configuration error: missing environment variable(s): RAZORPAY_WEBHOOK_SECRET'
        );
        return sendJson(res, 500, { ok: false, error: 'payment provider misconfigured' });
      }
      const sig = String(req.headers['x-razorpay-signature'] || '').trim();
      if (!sig) {
        return sendJson(res, 400, { ok: false, error: 'Missing webhook signature' });
      }
      const expectedHex = crypto
        .createHmac('sha256', webhookSecret)
        .update(bodyRaw)
        .digest('hex');
      const receivedBuf = Buffer.from(sig, 'utf8');
      const expectedBuf = Buffer.from(expectedHex, 'utf8');
      if (
        receivedBuf.length !== expectedBuf.length ||
        !crypto.timingSafeEqual(receivedBuf, expectedBuf)
      ) {
        return sendJson(res, 400, { ok: false, error: 'Invalid webhook signature' });
      }

      const eventName = String(body?.event || '').trim();
      const paymentEntity = body?.payload?.payment?.entity;
      const razorpayOrderId = String(paymentEntity?.order_id || '').trim();
      const razorpayPaymentId = String(paymentEntity?.id || '').trim();
      const headerEventId = String(req.headers['x-razorpay-event-id'] || '').trim();
      const eventId =
        headerEventId ||
        (eventName && razorpayPaymentId ? `${eventName}:${razorpayPaymentId}` : undefined);

      const existing = razorpayOrderId
        ? Object.values(db.ordersById).find((o) => o.razorpayOrderId === razorpayOrderId)
        : null;
      if (!existing) {
        return sendJson(res, 200, { ok: true, ignored: true, event: eventName });
      }
      const events = Array.isArray(existing.paymentEvents) ? existing.paymentEvents : [];
      if (eventId && events.some((e) => e.eventId === eventId)) {
        return sendJson(res, 200, { ok: true, duplicate: true });
      }

      if (eventName === 'payment.captured') {
        existing.paymentStatus = 'PAID';
        if (razorpayPaymentId) {
          existing.razorpayPaymentId = razorpayPaymentId;
          existing.upiRef = razorpayPaymentId;
        }
        existing.paymentEvents = [
          ...events,
          {
            event: 'payment.captured',
            status: 'PAID',
            paymentId: razorpayPaymentId || undefined,
            eventId,
            timestamp: new Date().toISOString(),
          },
        ];
        saveDb(db);
        return sendJson(res, 200, { ok: true, event: eventName, updated: true });
      }

      if (eventName === 'payment.failed') {
        if (existing.paymentStatus !== 'PAID') {
          existing.paymentStatus = 'FAILED';
        }
        if (razorpayPaymentId) existing.razorpayPaymentId = razorpayPaymentId;
        existing.paymentEvents = [
          ...events,
          {
            event: 'payment.failed',
            status: 'FAILED',
            paymentId: razorpayPaymentId || undefined,
            eventId,
            description: String(
              paymentEntity?.error_description ||
                paymentEntity?.error_reason ||
                'Payment failed'
            ),
            timestamp: new Date().toISOString(),
          },
        ];
        saveDb(db);
        return sendJson(res, 200, { ok: true, event: eventName, updated: true });
      }

      return sendJson(res, 200, { ok: true, ignored: true, event: eventName });
    }

    if (pathname === '/api/checkout-page' && req.method === 'GET') {
      const q = parsedUrl.searchParams;
      const keyId = String(q.get('key_id') || '').trim();
      const orderId = String(q.get('order_id') || '').trim();
      const amount = Number(q.get('amount')) || 0;
      const currency = String(q.get('currency') || 'INR').trim();
      const redirectUri = String(q.get('redirect_uri') || '').trim();
      if (!keyId || !orderId || amount < 100 || !redirectUri) {
        res.writeHead(400, { 'Content-Type': 'text/plain' });
        return res.end('Missing required checkout parameters');
      }
      const safeConfig = JSON.stringify({
        key: keyId,
        order_id: orderId,
        amount,
        currency,
        name: q.get('name') || 'ExpressCart India Retail',
        description: q.get('description') || 'ExpressCart Store Checkout',
        prefill: {
          name: q.get('prefill_name') || 'ExpressCart Shopper',
          contact: q.get('prefill_contact') || '',
        },
        notes: { order_id: q.get('internal_order_id') || '' },
        theme: { color: '#042F2E' },
      });
      const safeRedirect = JSON.stringify(redirectUri);
      const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8" /><meta name="viewport" content="width=device-width, initial-scale=1.0" /><title>Razorpay Checkout</title><style>body{margin:0;font-family:sans-serif;background:#042F2E;color:#fff;display:flex;min-height:100vh;align-items:center;justify-content:center;text-align:center;padding:24px}</style><script src="https://checkout.razorpay.com/v1/checkout.js"></script></head><body><div><h3>Opening Razorpay Checkout…</h3><p>Complete your payment securely.</p></div><script>(function(){var redirectBase=${safeRedirect};var options=${safeConfig};function redirectWith(p){var sep=redirectBase.indexOf('?')===-1?'?':'&';var qs=Object.keys(p).map(function(k){return encodeURIComponent(k)+'='+encodeURIComponent(p[k]||'');}).join('&');window.location.href=redirectBase+sep+qs;}options.handler=function(r){redirectWith({status:'success',razorpay_payment_id:r.razorpay_payment_id,razorpay_order_id:r.razorpay_order_id,razorpay_signature:r.razorpay_signature});};options.modal={ondismiss:function(){redirectWith({status:'cancelled'});}};if(typeof window.Razorpay!=='function'){redirectWith({status:'failed',error:'Failed to load Razorpay Checkout'});return;}var rzp=new window.Razorpay(options);rzp.on('payment.failed',function(r){redirectWith({status:'failed',error:(r&&r.error&&r.error.description)||'Payment failed'});});rzp.open();})();</script></body></html>`;
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(html);
    }

    return sendJson(res, 404, { ok: false, error: 'Route not found' });
  });
});

server.listen(PORT, () => {
  console.log(`ExpressCart India Backend API running on http://localhost:${PORT}`);
});
