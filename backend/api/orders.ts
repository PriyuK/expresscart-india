import {
  dbGetOrder,
  dbGetRecentOrders,
  dbSaveOrder,
  dbMarkOrderVerified,
  dbRecordExitOverride,
  dbSendOrderToCounter,
  dbVerifyOrderWithPhysicalBill,
  dbGetProductByBarcode,
  dbGetCatalogAndStores,
  dbGetUser,
  dbUpsertUser,
  dbWriteAudit,
  dbRecordTrustEvent,
  dbHitRateLimit,
  signExitPassPayload,
  verifyExitPassSignature,
  BackendExitPass,
  PaymentEventEntry,
} from '../db/database';
import { getSessionFromRequest, requireStaffSession } from '../lib/auth';
import { issueRazorpayRefund, mapRazorpayApiError } from '../lib/razorpay';
import { branchIdForStore, lookupStoreProduct, newOrderId, priceCart } from '../lib/pricing';
import { authorizeManagerAction, staffCanAccessOrder } from '../lib/staffAuth';
import { clientIp } from '../lib/rateLimit';

export const EXIT_PASS_EXPIRY_MINUTES = 45;

export function evaluateExitPassValidity(pass: BackendExitPass): {
  gateStatus:
    | 'ALREADY_USED'
    | 'EXPIRED'
    | 'COUNTER_REQUIRED'
    | 'PAYMENT_UNCONFIRMED'
    | 'VALID';
  alreadyUsed: boolean;
  isExpired: boolean;
  expiresAt: string;
  expiredMinutesAgo: number;
} {
  const createdMs = new Date(pass.timestamp).getTime();
  const safeCreatedMs = Number.isFinite(createdMs) ? createdMs : Date.now();
  const expiryMs = EXIT_PASS_EXPIRY_MINUTES * 60 * 1000;
  const expiresAt = new Date(safeCreatedMs + expiryMs).toISOString();
  const ageMs = Math.max(0, Date.now() - safeCreatedMs);
  const alreadyUsed = Boolean(pass.exitVerified);
  const isPaymentUnconfirmed =
    pass.paymentStatus === 'PENDING' || pass.paymentStatus === 'FAILED';
  const isExpired = !alreadyUsed && !isPaymentUnconfirmed && ageMs > expiryMs;
  const expiredMinutesAgo = isExpired
    ? Math.max(1, Math.floor((ageMs - expiryMs) / 60000))
    : 0;

  let gateStatus:
    | 'ALREADY_USED'
    | 'EXPIRED'
    | 'COUNTER_REQUIRED'
    | 'PAYMENT_UNCONFIRMED'
    | 'VALID' = 'VALID';

  if (alreadyUsed) {
    gateStatus = 'ALREADY_USED';
  } else if (isPaymentUnconfirmed) {
    gateStatus = 'PAYMENT_UNCONFIRMED';
  } else if (isExpired) {
    gateStatus = 'EXPIRED';
  } else if (pass.requiresCounterCheckout || pass.counterStatus === 'SENT_TO_COUNTER') {
    gateStatus = 'COUNTER_REQUIRED';
  }

  return {
    gateStatus,
    alreadyUsed,
    isExpired,
    expiresAt,
    expiredMinutesAgo,
  };
}

function computeCheckoutTrustDelta(
  securityFlags: any[] = [],
  swappedUnpaidCount = 0
): number {
  if (securityFlags.length === 0 && swappedUnpaidCount === 0) {
    return 2;
  }
  let delta = 0;
  for (const flag of securityFlags) {
    if (flag?.type === 'BARCODE_SWAP_SUSPECTED') {
      delta -= 15;
    } else if (flag?.type === 'UNSCANNED_DROP_DETECTED') {
      delta -= flag?.resolved ? 2 : 10;
    }
  }
  delta -= swappedUnpaidCount * 10;
  return delta;
}

export default async function handler(req: any, res: any) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PATCH,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method === 'GET') {
    const orderId = String(req.query?.orderId || '').trim();
    const phone = String(req.query?.phone || '').replace(/\D/g, '').slice(-10);

    if (orderId) {
      // Staff open orders of their own store; a shopper only their own
      const session = getSessionFromRequest(req);
      if (!session) {
        return res.status(401).json({ ok: false, error: 'Authentication required. Please sign in.' });
      }
      const pass = await dbGetOrder(orderId);
      const allowed =
        pass &&
        (session.role === 'STORE_STAFF'
          ? staffCanAccessOrder(session, pass)
          : pass.customerPhone === session.phone);
      if (pass && !allowed) {
        return res.status(404).json({ ok: false, error: 'Order not found' });
      }
      if (pass) {
        return res.status(200).json({
          ok: true,
          signatureValid: verifyExitPassSignature(pass),
          exitPass: pass,
          gateValidity: evaluateExitPassValidity(pass),
        });
      }
      return res.status(404).json({ ok: false, error: 'Order not found' });
    }

    if (!phone) {
      const staffSession = requireStaffSession(req, res);
      if (!staffSession) return;
      const recentOrders = (await dbGetRecentOrders()).filter((o) => staffCanAccessOrder(staffSession, o));
      return res.status(200).json({ ok: true, orders: recentOrders });
    }

    const session = getSessionFromRequest(req);
    if (!session) {
      return res.status(401).json({
        ok: false,
        error: 'Authentication required to view order history.',
      });
    }
    if (session.role !== 'STORE_STAFF' && session.phone !== phone) {
      return res.status(403).json({ ok: false, error: 'Access denied' });
    }

    const recentOrders = await dbGetRecentOrders(phone);
    return res.status(200).json({ ok: true, orders: recentOrders });
  }

  const body =
    typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
  const { action } = body;

  if (action === 'checkout') {
    // Counter checkout (low trust or shopper's choice). Billed at the counter, but
    // the exit pass must still carry server-side prices, counts and weights.
    const session = getSessionFromRequest(req);
    if (!session || session.role !== 'SHOPPER') {
      return res.status(401).json({ ok: false, error: 'Please sign in with your mobile number first.' });
    }
    const {
      storeName,
      cart1Items = [],
      cart2Items = [],
      isFamilyOrder = false,
      familySessionCode,
      securityFlags = [],
      swappedUnpaidBarcodesInBasket = [],
    } = body;

    const cleanPhone = session.phone;
    const priced = await priceCart(cart1Items, cart2Items, {
      store: String(storeName || '').trim() || 'Reliance/DMart Express Pilot - Store #01',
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

    const user = await dbGetUser(cleanPhone);

    const flagsList = Array.isArray(securityFlags) ? securityFlags.slice(0, 50) : [];
    const swappedList = Array.isArray(swappedUnpaidBarcodesInBasket)
      ? swappedUnpaidBarcodesInBasket.slice(0, 50).map((b: any) => String(b))
      : [];
    // Phone-reported flags can only lower the shopper's own score here; trust is
    // earned through verified exits, not by repeating counter checkouts.
    const trustDelta = Math.min(0, computeCheckoutTrustDelta(flagsList, swappedList.length));
    const updatedTrustScore = Math.max(
      0,
      Math.min(100, (user?.trustScore ?? 95) + trustDelta)
    );
    const forceCounter = Boolean(
      body.requiresCounterCheckout || updatedTrustScore < 40
    );

    if (!forceCounter) {
      return res.status(400).json({
        ok: false,
        error: 'Direct checkout disabled. Complete payment via Razorpay.',
      });
    }

    const resolvedPaymentMethod = 'Pay at Counter';

    if (user && updatedTrustScore !== user.trustScore) {
      const before = user.trustScore;
      user.trustScore = updatedTrustScore;
      await dbUpsertUser(user);
      await dbRecordTrustEvent({
        phone: user.phone,
        delta: updatedTrustScore - before,
        scoreAfter: updatedTrustScore,
        reason: 'CHECKOUT_FLAGS',
        branchId: await branchIdForStore(String(storeName || '').trim() || 'Reliance/DMart Express Pilot - Store #01'),
      });
    }

    const hasUnresolvedFlag = flagsList.some((f: any) => !f?.resolved);
    let auditLimit = 3;
    if (hasUnresolvedFlag || updatedTrustScore < 70) {
      auditLimit = 5;
    } else if (updatedTrustScore >= 90 && flagsList.length === 0) {
      auditLimit = 2;
    }

    const sortedByPrice = [...combinedItems].sort((a, b) => {
      if (b.storePrice !== a.storePrice) return b.storePrice - a.storePrice;
      return b.storePrice * b.quantity - a.storePrice * a.quantity;
    });
    let auditItems = sortedByPrice;
    if (sortedByPrice.length > auditLimit) {
      const topFixed = sortedByPrice.slice(0, auditLimit - 1);
      const rest = sortedByPrice.slice(auditLimit - 1);
      const randPick = rest[Math.floor(Math.random() * rest.length)];
      auditItems = [...topFixed, randPick];
    }

    const orderId = newOrderId();
    const upiRef = `PAYATCOUNTER-${Date.now().toString().slice(-6)}`;
    const timestamp = new Date().toISOString();

    const resolvedStoreName = String(storeName || '').trim() || 'Reliance/DMart Express Pilot - Store #01';
    const signature = signExitPassPayload({
      orderId,
      storeName: resolvedStoreName,
      totalPrice,
      totalItemCount,
      cartWeightGrams,
      customerPhone: cleanPhone,
    });

    const { stores: catalogStores } = await dbGetCatalogAndStores();
    const matchedStore = catalogStores.find(
      (b) => b.name === resolvedStoreName || b.shortName === resolvedStoreName
    );

    const exitPass: BackendExitPass = {
      type: 'EXPRESSCART_EXIT_PASS',
      orderId,
      storeName: resolvedStoreName,
      storeGstin: matchedStore?.gstin,
      timestamp,
      upiRef,
      paymentMethod: resolvedPaymentMethod,
      customerName: user?.name || session.name,
      customerPhone: cleanPhone,
      customerTrustScore: updatedTrustScore,
      signature,
      totalPrice,
      totalMrp,
      totalSavings,
      promoSavings,
      totalItemCount,
      cartWeightGrams,
      isFamilyOrder: Boolean(isFamilyOrder && cart2ItemCount > 0),
      familySessionCode,
      cart1ItemCount,
      cart1WeightGrams,
      cart2ItemCount,
      cart2WeightGrams,
      auditItems,
      allPaidItems: combinedItems,
      securityFlags: flagsList,
      actualPhysicalItemsInCart: [
        ...combinedItems.map((i) => i.barcode),
        ...swappedList,
      ],
      exitVerified: false,
      requiresCounterCheckout: true,
      verificationMode: 'COUNTER_HANDOFF',
      counterStatus: 'SENT_TO_COUNTER',
    };

    await dbSaveOrder(exitPass);

    return res.status(200).json({
      ok: true,
      exitPass,
      walletBalance: user?.walletBalance,
    });
  }

  if (action === 'approve-exit') {
    const staffSession = requireStaffSession(req, res);
    if (!staffSession) return;
    const { orderId, overrideExpired } = body;
    const cleanOrderId = String(orderId || '').trim();
    const existing = await dbGetOrder(cleanOrderId);
    if (!existing || !staffCanAccessOrder(staffSession, existing)) {
      return res.status(404).json({ ok: false, error: 'Order not found' });
    }

    if (existing.exitVerified) {
      const usedTime = existing.verifiedAt
        ? ` at ${new Date(existing.verifiedAt).toLocaleTimeString('en-IN')}`
        : '';
      const byStaff = existing.verifiedByStaffId
        ? ` by ${existing.verifiedByStaffId}`
        : '';
      return res.status(409).json({
        ok: false,
        code: 'ALREADY_USED',
        error: `EXIT PASS ALREADY USED${byStaff}${usedTime}.`,
        exitPass: existing,
      });
    }

    if (
      existing.paymentStatus === 'PENDING' ||
      existing.paymentStatus === 'FAILED'
    ) {
      return res.status(400).json({
        ok: false,
        code: 'PAYMENT_UNCONFIRMED',
        error: `Payment ${existing.paymentStatus} — settle payment before approving exit.`,
        exitPass: existing,
      });
    }

    const validity = evaluateExitPassValidity(existing);
    if (validity.isExpired && !overrideExpired) {
      return res.status(410).json({
        ok: false,
        code: 'EXPIRED',
        error: `EXIT PASS EXPIRED (${validity.expiredMinutesAgo} min past the ${EXIT_PASS_EXPIRY_MINUTES}-min window). Verify items manually or use manager override.`,
        exitPass: existing,
      });
    }
    let override: { approvedBy: string; reason: string } | null = null;
    if (validity.isExpired && overrideExpired) {
      const reason = String(body.overrideReason || '').trim().slice(0, 300);
      if (reason.length < 3) {
        return res.status(400).json({
          ok: false,
          code: 'OVERRIDE_REASON_REQUIRED',
          error: 'Say why the expired pass is being approved (for example: shopper was waiting at the counter).',
          exitPass: existing,
        });
      }
      const approval = await authorizeManagerAction(req, res, staffSession, body, 'Approving an expired pass');
      if (!approval) return;
      override = { approvedBy: approval.approvedBy, reason };
      await dbWriteAudit({
        orgId: staffSession.orgId,
        branchId: staffSession.branchId,
        actorType: 'STAFF',
        actorId: staffSession.employeeId,
        action: 'EXIT_PASS_OVERRIDE',
        entity: 'order',
        entityId: cleanOrderId,
        after: {
          approvedBy: approval.approvedBy,
          viaManagerPin: approval.viaPin,
          expiredMinutesAgo: validity.expiredMinutesAgo,
          reason,
        },
        ip: clientIp(req),
      });
    }

    const staffId = staffSession.employeeId;
    if (!staffId) {
      return res.status(401).json({ ok: false, error: 'Staff session is missing an employee ID. Please sign in again.' });
    }
    const updated = await dbMarkOrderVerified(cleanOrderId, String(staffId));
    if (!updated) {
      return res.status(404).json({ ok: false, error: 'Order not found' });
    }
    if (override) await dbRecordExitOverride(cleanOrderId, override.approvedBy, override.reason);
    return res.status(200).json({ ok: true, exitPass: updated });
  }

  if (action === 'send-to-counter') {
    const staffSession = requireStaffSession(req, res);
    if (!staffSession) return;
    const { orderId } = body;
    const target = await dbGetOrder(String(orderId || '').trim());
    if (!target || !staffCanAccessOrder(staffSession, target)) {
      return res.status(404).json({ ok: false, error: 'Order not found' });
    }
    const updated = await dbSendOrderToCounter(String(orderId || ''));
    if (!updated) {
      return res.status(404).json({ ok: false, error: 'Order not found' });
    }
    return res.status(200).json({ ok: true, exitPass: updated });
  }

  if (action === 'verify-physical-bill') {
    const staffSession = requireStaffSession(req, res);
    if (!staffSession) return;
    const {
      orderId,
      physicalBillRef,
      resolutionType = 'COUNTER_HANDOFF_PAID',
    } = body;
    const cleanOrderId = String(orderId || '').trim();
    const existing = await dbGetOrder(cleanOrderId);
    if (!existing || !staffCanAccessOrder(staffSession, existing)) {
      return res.status(404).json({ ok: false, error: 'Order not found' });
    }

    const staffId = String(staffSession.employeeId || '');
    if (!staffId) {
      return res.status(401).json({ ok: false, error: 'Staff session is missing an employee ID. Please sign in again.' });
    }
    if (
      resolutionType !== 'COUNTER_HANDOFF_PAID' &&
      resolutionType !== 'COUNTER_ADDON_PAID' &&
      resolutionType !== 'COUNTER_FULL_REBILL_REFUND'
    ) {
      return res.status(400).json({ ok: false, error: 'Unknown counter resolution type.' });
    }
    if (resolutionType === 'COUNTER_FULL_REBILL_REFUND' && !existing.razorpayRefundId) {
      const approval = await authorizeManagerAction(req, res, staffSession, body, 'A refund');
      if (!approval) return;
      await dbWriteAudit({
        orgId: staffSession.orgId,
        branchId: staffSession.branchId,
        actorType: 'STAFF',
        actorId: staffSession.employeeId,
        action: 'REFUND_APPROVED',
        entity: 'order',
        entityId: existing.orderId,
        after: {
          approvedBy: approval.approvedBy,
          viaManagerPin: approval.viaPin,
          amountRupees: existing.totalPrice,
          physicalBillRef: String(physicalBillRef || '').trim() || null,
        },
        ip: clientIp(req),
      });
    }
    const cleanBillRef =
      String(physicalBillRef || '').trim() ||
      `POS-${Date.now().toString().slice(-4)}`;

    let razorpayRefundId: string | undefined = existing.razorpayRefundId;
    let refundStatus: 'PROCESSED' | 'INITIATED' | 'FAILED' | 'NOT_APPLICABLE' | undefined =
      existing.refundStatus;
    let refundAmount: number | undefined = existing.refundAmount;
    let paymentEvent: PaymentEventEntry | undefined;

    if (resolutionType === 'COUNTER_FULL_REBILL_REFUND') {
      if (existing.razorpayRefundId) {
        razorpayRefundId = existing.razorpayRefundId;
        refundStatus = existing.refundStatus || 'PROCESSED';
        refundAmount = existing.refundAmount ?? existing.totalPrice;
      } else if (existing.paymentStatus === 'PAID' && existing.razorpayPaymentId) {
        try {
          const refund = await issueRazorpayRefund({
            paymentId: existing.razorpayPaymentId,
            amountInRupees: existing.totalPrice,
            orderId: existing.orderId,
            physicalBillRef: cleanBillRef,
            staffId,
          });
          razorpayRefundId = refund.refundId;
          refundStatus = refund.status === 'processed' ? 'PROCESSED' : 'INITIATED';
          refundAmount = existing.totalPrice;
          paymentEvent = {
            event: 'refund.created',
            status: refundStatus,
            paymentId: refund.refundId,
            description: `Razorpay refund of ₹${existing.totalPrice} initiated for counter rebill ${cleanBillRef}`,
            timestamp: new Date().toISOString(),
          };
        } catch (err: any) {
          const mapped = mapRazorpayApiError(err);
          return res.status(mapped.status).json({
            ok: false,
            error: `Razorpay refund failed: ${mapped.message}`,
          });
        }
      } else {
        refundStatus = 'NOT_APPLICABLE';
        refundAmount = 0;
      }
    }

    const updated = await dbVerifyOrderWithPhysicalBill({
      orderId: cleanOrderId,
      physicalBillRef: cleanBillRef,
      resolutionType,
      staffId,
      razorpayRefundId,
      refundStatus,
      refundAmount,
      paymentEvent,
    });
    if (!updated) {
      return res.status(404).json({ ok: false, error: 'Order not found' });
    }
    return res.status(200).json({ ok: true, exitPass: updated });
  }

  if (action === 'reverse-spot-scan') {
    const staffSession = requireStaffSession(req, res);
    if (!staffSession) return;
    const { orderId, scannedBarcode } = body;
    const pass = await dbGetOrder(String(orderId || '').trim());
    const catItem = await lookupStoreProduct(
      String(scannedBarcode || '').trim(),
      await branchIdForStore(pass?.storeName)
    );

    if (!pass || !catItem || !staffCanAccessOrder(staffSession, pass)) {
      return res
        .status(404)
        .json({ ok: false, error: 'Order or product barcode not found in store catalog' });
    }

    const signatureValid = verifyExitPassSignature(pass);
    const paidList = pass.allPaidItems || pass.auditItems || [];
    const paidMatch = paidList.find((i: any) => i.barcode === catItem.barcode);

    if (paidMatch) {
      return res.status(200).json({
        ok: true,
        signatureValid,
        status: 'PAID_OK',
        barcode: catItem.barcode,
        name: catItem.name,
        price: catItem.storePrice,
        weightGrams: catItem.weightGrams,
        detail: `Verified on Bill ${pass.orderId} (Qty: ${paidMatch.quantity} paid · ₹${paidMatch.storePrice})`,
      });
    } else {
      // One penalty per unpaid item per order, however often it is scanned
      const repeat = await dbHitRateLimit(`spotscan:${pass.orderId}:${catItem.barcode}`, 30 * 24 * 3600);
      if (pass.customerPhone && repeat.hits === 1) {
        const user = await dbGetUser(pass.customerPhone);
        if (user) {
          const before = user.trustScore;
          user.trustScore = Math.max(0, user.trustScore - 15);
          await dbUpsertUser(user);
          await dbRecordTrustEvent({
            phone: user.phone,
            delta: user.trustScore - before,
            scoreAfter: user.trustScore,
            reason: 'SPOT_SCAN_UNPAID',
            orderId: pass.orderId,
            orgId: staffSession.orgId,
            branchId: pass.branchId || staffSession.branchId,
            staffId: staffSession.staffId,
          });
        }
      }
      return res.status(200).json({
        ok: true,
        signatureValid,
        status: 'UNPAID_THEFT_CAUGHT',
        barcode: catItem.barcode,
        name: catItem.name,
        price: catItem.storePrice,
        weightGrams: catItem.weightGrams,
        detail: `ALERT! ${catItem.name} (₹${catItem.storePrice}, ${catItem.weightGrams}g) is physically in the cart but was NOT paid on Bill ${pass.orderId}!`,
      });
    }
  }

  return res.status(400).json({ ok: false, error: 'Unsupported order action' });
}
