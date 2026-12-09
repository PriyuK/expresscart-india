import Razorpay from 'razorpay';
import { staffCanAccessOrder } from '../../lib/staffAuth';
import {
  dbGetOrderByRazorpayId,
  dbRecordRazorpayPaymentEvent,
} from '../../db/database';
import {
  createRazorpayClient,
  mapRazorpayApiError,
  withRazorpayRetry,
} from '../../lib/razorpay';
import { getSessionFromRequest } from '../../lib/auth';

export default async function handler(req: any, res: any) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'GET') {
    return res.status(405).json({ ok: false, error: 'Method not allowed' });
  }

  const orderId = String(req.query?.order_id || '').trim();
  if (!orderId) {
    return res.status(400).json({
      ok: false,
      error: 'Missing order_id parameter',
    });
  }

  // Only the shopper who placed the order (or store staff) may check it
  const session = getSessionFromRequest(req);
  if (!session) {
    return res.status(401).json({ ok: false, error: 'Authentication required. Please sign in.' });
  }
  const knownOrder = await dbGetOrderByRazorpayId(orderId);
  const allowed =
    knownOrder &&
    (session.role === 'STORE_STAFF'
      ? staffCanAccessOrder(session, knownOrder)
      : knownOrder.customerPhone === session.phone);
  if (!knownOrder || !allowed) {
    return res.status(404).json({ ok: false, error: 'Order not found' });
  }

  let rzpClient: Razorpay;
  try {
    rzpClient = createRazorpayClient().client;
  } catch (err: any) {
    const mapped = mapRazorpayApiError(err);
    return res.status(mapped.status).json({ ok: false, error: mapped.message });
  }

  try {
    const payments = await withRazorpayRetry(() =>
      rzpClient.orders.fetchPayments(orderId)
    );
    const items = payments?.items || [];
    const captured = items.find((p: any) => p?.status === 'captured');
    let reconciledOrder: typeof knownOrder | null = knownOrder;

    if (captured && reconciledOrder && reconciledOrder.paymentStatus !== 'PAID') {
      reconciledOrder = await dbRecordRazorpayPaymentEvent({
        razorpayOrderId: orderId,
        razorpayPaymentId: String(captured.id || ''),
        nextStatus: 'PAID',
        eventEntry: {
          event: 'order.status_reconciled',
          status: 'PAID',
          paymentId: String(captured.id || ''),
          eventId: `reconcile:${String(captured.id || orderId)}`,
          timestamp: new Date().toISOString(),
        },
      });
    }

    return res.status(200).json({
      ok: true,
      order_id: orderId,
      // Status only: Razorpay payment objects include card, email and phone details
      payments: items.map((p: any) => ({
        id: p?.id,
        status: p?.status,
        method: p?.method,
        error_description: p?.error_description,
        amount: p?.amount,
        created_at: p?.created_at,
      })),
      exitPass: reconciledOrder || undefined,
    });
  } catch (err: any) {
    const mapped = mapRazorpayApiError(err);
    return res.status(mapped.status).json({ ok: false, error: mapped.message });
  }
}
