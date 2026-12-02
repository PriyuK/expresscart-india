import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import Razorpay from 'razorpay';

export interface RazorpayCredentials {
  keyId: string;
  keySecret: string;
}

export class PaymentConfigError extends Error {
  public readonly missingVars: string[];

  constructor(missingVars: string[]) {
    super(`payment provider misconfigured: missing ${missingVars.join(', ')}`);
    this.name = 'PaymentConfigError';
    this.missingVars = missingVars;
  }
}

function readEnvFileValue(key: string): string {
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
    } catch {
      // Ignore unreadable env file
    }
  }
  return '';
}

export function getRazorpayCredentials(): RazorpayCredentials {
  const keyId = String(
    process.env.RAZORPAY_KEY_ID || readEnvFileValue('RAZORPAY_KEY_ID') || ''
  ).trim();
  const keySecret = String(
    process.env.RAZORPAY_KEY_SECRET || readEnvFileValue('RAZORPAY_KEY_SECRET') || ''
  ).trim();

  const missing: string[] = [];
  if (!keyId) missing.push('RAZORPAY_KEY_ID');
  if (!keySecret) missing.push('RAZORPAY_KEY_SECRET');

  if (missing.length > 0) {
    console.error(
      `[Razorpay] Configuration error: missing environment variable(s): ${missing.join(', ')}`
    );
    throw new PaymentConfigError(missing);
  }

  return { keyId, keySecret };
}

export function getRazorpayWebhookSecret(): string {
  const webhookSecret = String(
    process.env.RAZORPAY_WEBHOOK_SECRET ||
      readEnvFileValue('RAZORPAY_WEBHOOK_SECRET') ||
      ''
  ).trim();
  if (!webhookSecret) {
    console.error(
      '[Razorpay] Configuration error: missing environment variable(s): RAZORPAY_WEBHOOK_SECRET'
    );
    throw new PaymentConfigError(['RAZORPAY_WEBHOOK_SECRET']);
  }
  return webhookSecret;
}

export function verifyRazorpayWebhookSignature(params: {
  rawBody: string;
  signature: string;
  webhookSecret: string;
}): boolean {
  const expectedHex = crypto
    .createHmac('sha256', params.webhookSecret)
    .update(params.rawBody)
    .digest('hex');

  const receivedBytes = new TextEncoder().encode(params.signature);
  const expectedBytes = new TextEncoder().encode(expectedHex);

  if (receivedBytes.length !== expectedBytes.length) {
    return false;
  }
  return crypto.timingSafeEqual(receivedBytes, expectedBytes);
}

export function createRazorpayClient(): {
  client: Razorpay;
  keyId: string;
  keySecret: string;
} {
  const { keyId, keySecret } = getRazorpayCredentials();
  const client = new Razorpay({
    key_id: keyId,
    key_secret: keySecret,
  });
  return { client, keyId, keySecret };
}

export function verifyRazorpaySignature(params: {
  razorpayOrderId: string;
  razorpayPaymentId: string;
  razorpaySignature: string;
  keySecret: string;
}): boolean {
  const payload = `${params.razorpayOrderId}|${params.razorpayPaymentId}`;
  const expectedHex = crypto
    .createHmac('sha256', params.keySecret)
    .update(payload)
    .digest('hex');

  const encoder = new TextEncoder();
  const receivedBytes = encoder.encode(params.razorpaySignature);
  const expectedBytes = encoder.encode(expectedHex);

  if (receivedBytes.length !== expectedBytes.length) {
    return false;
  }
  return crypto.timingSafeEqual(receivedBytes, expectedBytes);
}

function getRazorpayStatusCode(err: any): number | undefined {
  if (typeof err?.statusCode === 'number') return err.statusCode;
  if (typeof err?.status === 'number') return err.status;
  return undefined;
}

function isRetryableRazorpayError(err: any): boolean {
  const status = getRazorpayStatusCode(err);
  if (status !== undefined) {
    return status >= 500;
  }
  const code = String(err?.code || '').toUpperCase();
  return (
    code === 'ETIMEDOUT' ||
    code === 'ECONNRESET' ||
    code === 'ECONNREFUSED' ||
    code === 'ENOTFOUND' ||
    code === 'EAI_AGAIN' ||
    code === 'UND_ERR_CONNECT_TIMEOUT'
  );
}

export async function withRazorpayRetry<T>(
  operation: () => Promise<T>,
  maxRetries = 2
): Promise<T> {
  let attempt = 0;
  while (true) {
    try {
      return await operation();
    } catch (err: any) {
      if (attempt >= maxRetries || !isRetryableRazorpayError(err)) {
        throw err;
      }
      const delayMs = 250 * Math.pow(2, attempt);
      attempt += 1;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

export function mapRazorpayApiError(err: any): {
  status: number;
  message: string;
} {
  if (err instanceof PaymentConfigError) {
    return { status: 500, message: 'payment provider misconfigured' };
  }

  const statusCode = getRazorpayStatusCode(err);
  const errorCode = err?.error?.code || err?.code || 'RAZORPAY_ERROR';
  const description =
    err?.error?.description ||
    err?.description ||
    err?.message ||
    'Payment provider error';

  if (statusCode === 401) {
    console.error(
      `[Razorpay] 401 Unauthorized (${errorCode}): verify RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET`
    );
    return { status: 500, message: 'payment provider misconfigured' };
  }

  if (statusCode === 400) {
    console.warn(`[Razorpay] 400 ${errorCode}: ${description}`);
    return { status: 400, message: description };
  }

  if (statusCode !== undefined && statusCode >= 400 && statusCode < 500) {
    console.warn(`[Razorpay] ${statusCode} ${errorCode}: ${description}`);
    return { status: statusCode, message: description };
  }

  console.error(`[Razorpay] Upstream error (${errorCode}): ${description}`);
  return { status: 503, message: 'Payment provider temporarily unavailable' };
}

export async function issueRazorpayRefund(params: {
  paymentId: string;
  amountInRupees: number;
  orderId: string;
  physicalBillRef: string;
  staffId: string;
}): Promise<{ refundId: string; status: string; amountPaise: number }> {
  const { client } = createRazorpayClient();
  const amountPaise = Math.max(100, Math.round(params.amountInRupees * 100));
  const refund: any = await withRazorpayRetry(() =>
    (client as any).payments.refund(params.paymentId, {
      amount: amountPaise,
      speed: 'normal',
      receipt: params.orderId,
      notes: {
        orderId: params.orderId,
        physicalBillRef: params.physicalBillRef,
        staffId: params.staffId,
        reason: 'Counter full rebill refund',
      },
    })
  );
  return {
    refundId: String(refund?.id || ''),
    status: String(refund?.status || 'processed'),
    amountPaise: Number(refund?.amount) || amountPaise,
  };
}
