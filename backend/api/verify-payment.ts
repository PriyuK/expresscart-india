import {
  dbGetOrderByRazorpayId,
  dbMarkOrderPaidByRazorpayId,
} from '../db/database';
import {
  getRazorpayCredentials,
  mapRazorpayApiError,
  verifyRazorpaySignature,
} from '../lib/razorpay';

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

  let keySecret: string;
  try {
    keySecret = getRazorpayCredentials().keySecret;
  } catch (err: any) {
    const mapped = mapRazorpayApiError(err);
    return res.status(mapped.status).json({ ok: false, error: mapped.message });
  }

  const body = parseBody(req);
  const razorpayPaymentId = String(body.razorpay_payment_id || '').trim();
  const razorpayOrderId = String(body.razorpay_order_id || '').trim();
  const razorpaySignature = String(body.razorpay_signature || '').trim();

  if (!razorpayPaymentId || !razorpayOrderId || !razorpaySignature) {
    return res.status(400).json({
      ok: false,
      error:
        'Missing required fields: razorpay_payment_id, razorpay_order_id, razorpay_signature',
    });
  }

  const isSignatureValid = verifyRazorpaySignature({
    razorpayOrderId,
    razorpayPaymentId,
    razorpaySignature,
    keySecret,
  });

  if (!isSignatureValid) {
    return res.status(400).json({
      ok: false,
      error: 'Invalid payment signature',
    });
  }

  const existingOrder = await dbGetOrderByRazorpayId(razorpayOrderId);
  if (!existingOrder) {
    return res.status(404).json({
      ok: false,
      error: 'Order not found for Razorpay order ID',
    });
  }

  if (existingOrder.paymentStatus === 'PAID') {
    return res.status(200).json({
      ok: true,
      verified: true,
      alreadyPaid: true,
      exitPass: existingOrder,
    });
  }

  const updatedOrder = await dbMarkOrderPaidByRazorpayId({
    razorpayOrderId,
    razorpayPaymentId,
  });

  return res.status(200).json({
    ok: true,
    verified: true,
    exitPass: updatedOrder || existingOrder,
  });
}
