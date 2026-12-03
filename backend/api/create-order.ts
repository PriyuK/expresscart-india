import Razorpay from 'razorpay';
import {
  dbGetProductByBarcode,
  dbGetCatalogAndStores,
  dbGetFamilyRoom,
  dbGetUser,
  dbSaveOrder,
  signExitPassPayload,
  SEED_PRODUCTS_BY_BARCODE,
  computeBackendPromoDiscount,
  BackendExitPass,
} from '../db/database';
import {
  createRazorpayClient,
  mapRazorpayApiError,
  withRazorpayRetry,
} from '../lib/razorpay';
import { getSessionFromRequest } from '../lib/auth';

function parseBody(req: any): Record<string, any> {
  if (!req.body) return {};
  if (typeof req.body === 'string') {
    try {
      return JSON.parse(req.body || '{}');
    } catch {
      return {};
    }
  }
  return req.body;
}

export default async function handler(req: any, res: any) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Method not allowed' });
  }

  const session = getSessionFromRequest(req);
  const body = parseBody(req);
  const {
    storeName,
    paymentMethod = 'Razorpay Checkout',
    customerName = 'Verified Shopper',
    customerPhone = '',
    cart1Items = [],
    cart2Items = [],
    isFamilyOrder = false,
    familySessionCode,
    securityFlags = [],
    swappedUnpaidBarcodesInBasket = [],
    currency = 'INR',
  } = body;

  const cleanPhone =
    session?.phone || String(customerPhone || '').replace(/\D/g, '').slice(-10);
  const resolvedCustomerName = session?.name || customerName;

  if (!cleanPhone || cleanPhone.length !== 10) {
    return res.status(401).json({
      ok: false,
      error: 'Please sign in with your mobile number before paying.',
    });
  }

  const user = await dbGetUser(cleanPhone);
  if (user && user.trustScore < 40) {
    return res.status(403).json({
      ok: false,
      error: 'Assisted counter checkout required for this order.',
    });
  }

  const normalizedCurrency = String(currency || 'INR').trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(normalizedCurrency)) {
    return res.status(400).json({
      ok: false,
      error: 'Invalid currency: must be a 3-letter ISO 4217 code',
    });
  }

  if (!Array.isArray(cart1Items) || !Array.isArray(cart2Items)) {
    return res.status(400).json({
      ok: false,
      error: 'cart1Items and cart2Items must be arrays',
    });
  }

  const familyPin = String(familySessionCode || '')
    .replace(/\D/g, '')
    .slice(-4);
  if (/^\d{4}$/.test(familyPin)) {
    const familyRoom = await dbGetFamilyRoom(familyPin);
    if (familyRoom?.paidExitPass || familyRoom?.paidOrderId) {
      return res.status(409).json({
        ok: false,
        code: 'FAMILY_ALREADY_PAID',
        error: `This family cart was already paid by ${
          familyRoom.paidByName || 'your family member'
        }. Showing your shared Exit Pass.`,
        exitPass: familyRoom.paidExitPass,
      });
    }
  }

  const combinedMap: Record<string, any> = {};
  for (const rawItem of [...cart1Items, ...cart2Items]) {
    const barcode = String(rawItem?.barcode || '').trim();
    const qty = Math.floor(Number(rawItem?.quantity) || 0);
    if (!barcode || qty <= 0) continue;

    const catalogItem =
      SEED_PRODUCTS_BY_BARCODE[barcode] || (await dbGetProductByBarcode(barcode));
    if (!catalogItem) {
      return res.status(400).json({
        ok: false,
        error: `Unknown item barcode "${barcode}". Please resync store catalog.`,
      });
    }

    const authoritativePrice = catalogItem.storePrice;
    const authoritativeMrp = catalogItem.mrp || authoritativePrice;
    const authoritativeWeight = catalogItem.weightGrams || 0;
    const offerType = catalogItem.offerType || 'NONE';

    if (combinedMap[barcode]) {
      combinedMap[barcode] = {
        ...combinedMap[barcode],
        quantity: combinedMap[barcode].quantity + qty,
      };
    } else {
      combinedMap[barcode] = {
        ...rawItem,
        barcode,
        name: catalogItem.name,
        storePrice: authoritativePrice,
        mrp: authoritativeMrp,
        weightGrams: authoritativeWeight,
        offerType,
        quantity: qty,
      };
    }
  }

  const combinedItems = Object.values(combinedMap);
  if (combinedItems.length === 0) {
    return res.status(400).json({
      ok: false,
      error: 'Cart is empty: add at least one item before creating an order',
    });
  }

  const rawStoreTotal = combinedItems.reduce(
    (s: number, i: any) => s + i.storePrice * i.quantity,
    0
  );
  const totalMrp = combinedItems.reduce(
    (s: number, i: any) => s + i.mrp * i.quantity,
    0
  );
  const promoSavings = combinedItems.reduce((s: number, i: any) => {
    return (
      s +
      computeBackendPromoDiscount(
        { storePrice: i.storePrice, offerType: i.offerType },
        i.quantity
      )
    );
  }, 0);

  const totalPrice = Math.max(0, rawStoreTotal - promoSavings);
  const amountSubunits = Math.round(totalPrice * 100);

  if (!Number.isInteger(amountSubunits) || amountSubunits < 100) {
    return res.status(400).json({
      ok: false,
      error: 'Invalid order amount: must be at least 100 subunits',
    });
  }

  let rzpClient: Razorpay;
  let keyId: string;
  try {
    const initialized = createRazorpayClient();
    rzpClient = initialized.client;
    keyId = initialized.keyId;
  } catch (err: any) {
    const mapped = mapRazorpayApiError(err);
    return res.status(mapped.status).json({ ok: false, error: mapped.message });
  }

  const internalOrderId = `EXP-IN-${Math.floor(100000 + Math.random() * 900000)}`;

  let rzpOrder: any;
  try {
    rzpOrder = await withRazorpayRetry(() =>
      rzpClient.orders.create({
        amount: amountSubunits,
        currency: normalizedCurrency,
        receipt: internalOrderId.slice(0, 40),
        notes: {
          order_id: internalOrderId,
        },
      })
    );
  } catch (err: any) {
    const mapped = mapRazorpayApiError(err);
    return res.status(mapped.status).json({ ok: false, error: mapped.message });
  }

  if (!rzpOrder || typeof rzpOrder.id !== 'string' || !rzpOrder.id) {
    console.error('[Razorpay] Response contract mismatch: missing order id');
    return res.status(502).json({
      ok: false,
      error: 'Invalid response from payment provider',
    });
  }

  const cart1ItemCount = cart1Items.reduce(
    (s: number, i: any) => s + (Number(i?.quantity) || 0),
    0
  );
  const cart1WeightGrams = cart1Items.reduce(
    (s: number, i: any) =>
      s + (Number(i?.weightGrams) || 0) * (Number(i?.quantity) || 0),
    0
  );
  const cart2ItemCount = cart2Items.reduce(
    (s: number, i: any) => s + (Number(i?.quantity) || 0),
    0
  );
  const cart2WeightGrams = cart2Items.reduce(
    (s: number, i: any) =>
      s + (Number(i?.weightGrams) || 0) * (Number(i?.quantity) || 0),
    0
  );
  const totalItemCount = cart1ItemCount + cart2ItemCount;
  const cartWeightGrams = cart1WeightGrams + cart2WeightGrams;
  const totalSavings = totalMrp - totalPrice;

  const sortedByPrice = [...combinedItems].sort((a, b) => {
    if (b.storePrice !== a.storePrice) return b.storePrice - a.storePrice;
    return b.storePrice * b.quantity - a.storePrice * a.quantity;
  });
  const auditItems = sortedByPrice.slice(0, 3);

  const resolvedStoreName =
    storeName || 'Reliance/DMart Express Pilot - Store #01';
  const { stores: catalogStores } = await dbGetCatalogAndStores();
  const matchedStore = catalogStores.find(
    (b) => b.name === resolvedStoreName || b.shortName === resolvedStoreName
  );
  const signature = signExitPassPayload({
    orderId: internalOrderId,
    storeName: resolvedStoreName,
    totalPrice,
    totalItemCount,
    cartWeightGrams,
    customerPhone: cleanPhone,
  });

  const flagsList = Array.isArray(securityFlags) ? securityFlags : [];
  const swappedList = Array.isArray(swappedUnpaidBarcodesInBasket)
    ? swappedUnpaidBarcodesInBasket
    : [];

  const exitPass: BackendExitPass = {
    type: 'EXPRESSCART_EXIT_PASS',
    orderId: internalOrderId,
    storeName: resolvedStoreName,
    storeGstin: matchedStore?.gstin,
    timestamp: new Date().toISOString(),
    upiRef: rzpOrder.id,
    paymentMethod,
    customerName: user?.name || resolvedCustomerName,
    customerPhone: cleanPhone,
    customerTrustScore: user?.trustScore ?? 95,
    signature,
    totalPrice,
    totalMrp,
    totalSavings,
    promoSavings,
    totalItemCount,
    cartWeightGrams,
    isFamilyOrder: Boolean(isFamilyOrder || /^\d{4}$/.test(familyPin)),
    familySessionCode,
    cart1ItemCount,
    cart1WeightGrams,
    cart2ItemCount,
    cart2WeightGrams,
    auditItems,
    allPaidItems: combinedItems,
    securityFlags: flagsList,
    actualPhysicalItemsInCart: [
      ...combinedItems.map((i: any) => i.barcode),
      ...swappedList,
    ],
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

  await dbSaveOrder(exitPass);

  return res.status(200).json({
    ok: true,
    order_id: rzpOrder.id,
    amount: rzpOrder.amount,
    currency: rzpOrder.currency,
    key_id: keyId,
    internal_order_id: internalOrderId,
  });
}
