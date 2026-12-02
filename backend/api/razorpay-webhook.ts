import {
  dbRecordRazorpayPaymentEvent,
  dbUpdateOrderRefundStatus,
} from '../db/database';
import {
  getRazorpayWebhookSecret,
  mapRazorpayApiError,
  verifyRazorpayWebhookSignature,
} from '../lib/razorpay';

export const config = {
  api: {
    bodyParser: false,
  },
};

async function readRawBody(req: any): Promise<string> {
  if (typeof req.body === 'string') return req.body;
  if (req.body && typeof req.body === 'object') return JSON.stringify(req.body);
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk: any) => {
      data += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

export default async function handler(req: any, res: any) {
  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Method not allowed' });
  }

  let webhookSecret: string;
  try {
    webhookSecret = getRazorpayWebhookSecret();
  } catch (err: any) {
    const mapped = mapRazorpayApiError(err);
    return res.status(mapped.status).json({ ok: false, error: mapped.message });
  }

  const signature = String(req.headers?.['x-razorpay-signature'] || '').trim();
  if (!signature) {
    return res.status(400).json({ ok: false, error: 'Missing webhook signature' });
  }

  const rawBody = await readRawBody(req);
  const valid = verifyRazorpayWebhookSignature({
    rawBody,
    signature,
    webhookSecret,
  });

  if (!valid) {
    return res.status(400).json({ ok: false, error: 'Invalid webhook signature' });
  }

  let eventPayload: any;
  try {
    eventPayload = JSON.parse(rawBody || '{}');
  } catch {
    return res.status(400).json({ ok: false, error: 'Invalid JSON payload' });
  }

  const eventName = String(eventPayload?.event || '').trim();
  const headerEventId = String(req.headers?.['x-razorpay-event-id'] || '').trim();

  if (eventName === 'refund.processed' || eventName === 'refund.failed') {
    const refundEntity = eventPayload?.payload?.refund?.entity;
    const paymentId = String(refundEntity?.payment_id || '').trim();
    const refundId = String(refundEntity?.id || '').trim();
    const amountRupees =
      typeof refundEntity?.amount === 'number'
        ? Math.round(refundEntity.amount / 100)
        : undefined;
    const eventId = headerEventId || (refundId ? `${eventName}:${refundId}` : undefined);

    if (paymentId && refundId) {
      const nextRefundStatus = eventName === 'refund.processed' ? 'PROCESSED' : 'FAILED';
      const updated = await dbUpdateOrderRefundStatus({
        razorpayPaymentId: paymentId,
        razorpayRefundId: refundId,
        refundStatus: nextRefundStatus,
        refundAmount: amountRupees,
        eventEntry: {
          event: eventName,
          status: nextRefundStatus,
          paymentId: refundId,
          eventId,
          description:
            eventName === 'refund.processed'
              ? `Razorpay refund ${refundId} settled`
              : `Razorpay refund ${refundId} failed`,
          timestamp: new Date().toISOString(),
        },
      });
      return res.status(200).json({
        ok: true,
        event: eventName,
        updated: Boolean(updated),
      });
    }
    return res.status(200).json({ ok: true, ignored: true, event: eventName });
  }

  const paymentEntity = eventPayload?.payload?.payment?.entity;
  const razorpayOrderId = String(paymentEntity?.order_id || '').trim();
  const razorpayPaymentId = String(paymentEntity?.id || '').trim();
  const eventId =
    headerEventId ||
    (eventName && razorpayPaymentId ? `${eventName}:${razorpayPaymentId}` : undefined);

  if (!razorpayOrderId) {
    return res.status(200).json({ ok: true, ignored: true, event: eventName });
  }

  if (eventName === 'payment.captured') {
    const updated = await dbRecordRazorpayPaymentEvent({
      razorpayOrderId,
      razorpayPaymentId: razorpayPaymentId || undefined,
      nextStatus: 'PAID',
      eventEntry: {
        event: 'payment.captured',
        status: 'PAID',
        paymentId: razorpayPaymentId || undefined,
        eventId,
        timestamp: new Date().toISOString(),
      },
    });
    return res.status(200).json({
      ok: true,
      event: eventName,
      updated: Boolean(updated),
    });
  }

  if (eventName === 'payment.failed') {
    const description =
      paymentEntity?.error_description ||
      paymentEntity?.error_reason ||
      'Payment failed';
    const updated = await dbRecordRazorpayPaymentEvent({
      razorpayOrderId,
      razorpayPaymentId: razorpayPaymentId || undefined,
      nextStatus: 'FAILED',
      eventEntry: {
        event: 'payment.failed',
        status: 'FAILED',
        paymentId: razorpayPaymentId || undefined,
        eventId,
        description: String(description),
        timestamp: new Date().toISOString(),
      },
    });
    return res.status(200).json({
      ok: true,
      event: eventName,
      updated: Boolean(updated),
    });
  }

  return res.status(200).json({ ok: true, ignored: true, event: eventName });
}
