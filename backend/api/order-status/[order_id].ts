import Razorpay from 'razorpay';
import {
  dbGetOrderByRazorpayId,
  dbRecordRazorpayPaymentEvent,
} from '../../db/database';
import {
  createRazorpayClient,
  mapRazorpayApiError,
  withRazorpayRetry,
} from '../../lib/razorpay';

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
    let reconciledOrder = await dbGetOrderByRazorpayId(orderId);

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
      payments: items,
      exitPass: reconciledOrder || undefined,
    });
  } catch (err: any) {
    const mapped = mapRazorpayApiError(err);
    return res.status(mapped.status).json({ ok: false, error: mapped.message });
  }
}
