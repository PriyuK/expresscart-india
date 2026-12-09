import Razorpay from 'razorpay';
import {
  dbGetCatalogAndStores,
  dbGetFamilyRoom,
  dbGetUser,
  dbSaveOrder,
  signExitPassPayload,
  BackendExitPass,
} from '../db/database';
import { newOrderId, priceCart } from '../lib/pricing';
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
  if (!session || session.role !== 'SHOPPER') {
    return res.status(401).json({
      ok: false,
      error: 'Please sign in with your mobile number before paying.',
    });
  }
  const body = parseBody(req);
  const {
    storeName,
    paymentMethod = 'Razorpay Checkout',
    cart1Items = [],
    cart2Items = [],
    isFamilyOrder = false,
    familySessionCode,
    securityFlags = [],
    swappedUnpaidBarcodesInBasket = [],
    currency = 'INR',
  } = body;

  // The phone number on the order always comes from the signed-in session
  const cleanPhone = session.phone;
  const resolvedCustomerName = session.name;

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

  // Prices, weights, counts and offers all come from the catalogue, not the phone
  const priced = await priceCart(cart1Items, cart2Items, {
    store: storeName || 'Reliance/DMart Express Pilot - Store #01',
  });
  if (!priced.ok) {
    return res.status(priced.status).json({ ok: false, error: priced.error });
  }
  const {
    combinedItems,
    totalMrp,
    promoSavings,
    totalPrice,
    totalSavings,
    cart1ItemCount,
    cart1WeightGrams,
    cart2ItemCount,
    cart2WeightGrams,
    totalItemCount,
    cartWeightGrams,
  } = priced.cart;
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

  const internalOrderId = newOrderId();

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
