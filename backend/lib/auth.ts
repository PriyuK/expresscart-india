import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { isDeployedEnv, resolveHmacSecret } from './runtimeConfig';
import type { StaffRole } from '../db/database';

export interface SessionPayload {
  role: 'SHOPPER' | 'STORE_STAFF';
  phone: string;
  name: string;
  employeeId?: string;
  assignedStore?: string;
  isManager?: boolean;
  /** Staff only, from Phase 2c. Older tokens lack these; see staffRoleOf(). */
  staffId?: string;
  staffRole?: StaffRole;
  orgId?: string;
  branchId?: string | null;
  iat: number;
  exp: number;
}

export function readEnvFileVar(key: string): string {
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

function getEnv(key: string): string {
  return String(process.env[key] || readEnvFileVar(key) || '').trim();
}

export function getAuthSecret(): string {
  return resolveHmacSecret(getEnv('EXPRESSCART_HMAC_SECRET'));
}

export function hashSecret(plain: string): { hash: string; salt: string } {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(plain, salt, 32).toString('hex');
  return { hash, salt };
}

export function verifySecret(
  plain: string,
  expectedHash: string,
  salt: string
): boolean {
  if (!plain || !expectedHash || !salt) return false;
  try {
    const derived = crypto.scryptSync(plain, salt, 32);
    const expectedBuf = Buffer.from(expectedHash, 'hex');
    if (derived.length !== expectedBuf.length) return false;
    return crypto.timingSafeEqual(derived, expectedBuf);
  } catch {
    return false;
  }
}

export function generateSixDigitOtp(): string {
  return crypto.randomInt(100000, 1000000).toString();
}

function toBase64Url(input: Buffer | string): string {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
  return buf
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

function fromBase64Url(segment: string): Buffer {
  const normalized = segment.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (normalized.length % 4)) % 4;
  return Buffer.from(normalized + '='.repeat(padLen), 'base64');
}

export function signSessionToken(
  input: Omit<SessionPayload, 'iat' | 'exp'>,
  ttlSeconds?: number
): string {
  const iat = Math.floor(Date.now() / 1000);
  const defaultTtl =
    input.role === 'STORE_STAFF' ? 12 * 3600 : 7 * 24 * 3600;
  const payload: SessionPayload = {
    ...input,
    iat,
    exp: iat + (ttlSeconds ?? defaultTtl),
  };

  const headerSeg = toBase64Url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payloadSeg = toBase64Url(JSON.stringify(payload));
  const signingInput = `${headerSeg}.${payloadSeg}`;
  const sigHex = crypto
    .createHmac('sha256', getAuthSecret())
    .update(signingInput)
    .digest('hex');

  return `${signingInput}.${toBase64Url(Buffer.from(sigHex, 'hex'))}`;
}

export function verifySessionToken(token: string): SessionPayload | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;

  const [headerSeg, payloadSeg, sigSeg] = parts;
  if (!headerSeg || !payloadSeg || !sigSeg) return null;

  try {
    const expectedHex = crypto
      .createHmac('sha256', getAuthSecret())
      .update(`${headerSeg}.${payloadSeg}`)
      .digest('hex');
    const expectedSig = Buffer.from(expectedHex, 'hex');
    const receivedSig = fromBase64Url(sigSeg);

    if (receivedSig.length !== expectedSig.length) return null;
    if (!crypto.timingSafeEqual(receivedSig, expectedSig)) return null;

    const payload = JSON.parse(
      fromBase64Url(payloadSeg).toString('utf8')
    ) as SessionPayload;

    if (
      !payload ||
      (payload.role !== 'SHOPPER' && payload.role !== 'STORE_STAFF') ||
      !payload.phone ||
      typeof payload.exp !== 'number'
    ) {
      return null;
    }

    if (Math.floor(Date.now() / 1000) >= payload.exp) {
      return null;
    }

    return payload;
  } catch {
    return null;
  }
}

export function getSessionFromRequest(req: any): SessionPayload | null {
  const headers = req?.headers || {};
  const rawAuth = headers.authorization || headers.Authorization;
  const headerStr = Array.isArray(rawAuth) ? rawAuth[0] : rawAuth;
  if (!headerStr || typeof headerStr !== 'string') return null;

  const match = headerStr.match(/^Bearer\s+(.+)$/i);
  if (!match) return null;

  return verifySessionToken(match[1].trim());
}

export function requireStaffSession(req: any, res: any): SessionPayload | null {
  const session = getSessionFromRequest(req);
  if (!session) {
    res.status(401).json({
      ok: false,
      error: 'Authentication required. Please sign in.',
    });
    return null;
  }
  if (session.role !== 'STORE_STAFF') {
    res.status(403).json({
      ok: false,
      error: 'Store staff access required.',
    });
    return null;
  }
  return session;
}

/** The staff role of a session; tokens issued before Phase 2c only had isManager. */
export function staffRoleOf(session: SessionPayload): StaffRole {
  if (session.staffRole) return session.staffRole;
  return session.isManager ? 'BRANCH_MANAGER' : 'GUARD';
}

/**
 * A staff session whose role is one of `roles`. Responds 401/403 and returns
 * null otherwise. ORG_ADMIN passes every check.
 */
export function requireRole(
  req: any,
  res: any,
  roles: StaffRole[],
  message = 'Your role cannot do this.'
): SessionPayload | null {
  const session = requireStaffSession(req, res);
  if (!session) return null;
  const role = staffRoleOf(session);
  if (role !== 'ORG_ADMIN' && !roles.includes(role)) {
    res.status(403).json({ ok: false, code: 'ROLE_REQUIRED', error: message });
    return null;
  }
  return session;
}

export const MANAGER_ROLES: StaffRole[] = ['ORG_ADMIN', 'BRANCH_MANAGER'];

export type SmsDeliveryResult = {
  delivered: boolean;
  deliveryMode: 'TWILIO' | 'FAST2SMS' | 'MSG91' | 'PILOT_FALLBACK' | 'NOT_CONFIGURED';
  error?: string;
};

export async function sendSmsOtp(
  phone: string,
  otp: string
): Promise<SmsDeliveryResult> {
  const cleanPhone = phone.replace(/\D/g, '').slice(-10);

  // 1. Twilio SMS
  const twilioSid = getEnv('TWILIO_ACCOUNT_SID');
  const twilioToken = getEnv('TWILIO_AUTH_TOKEN');
  const twilioFrom = getEnv('TWILIO_FROM_NUMBER');
  if (twilioSid && twilioToken && twilioFrom) {
    try {
      const form = new URLSearchParams({
        To: `+91${cleanPhone}`,
        From: twilioFrom,
        Body: `Your ExpressCart India verification code is ${otp}. Valid for 5 minutes.`,
      });
      const authHeader = Buffer.from(`${twilioSid}:${twilioToken}`).toString(
        'base64'
      );
      const resp = await fetch(
        `https://api.twilio.com/2010-04-01/Accounts/${twilioSid}/Messages.json`,
        {
          method: 'POST',
          headers: {
            Authorization: `Basic ${authHeader}`,
            'Content-Type': 'application/x-www-form-urlencoded',
          },
          body: form.toString(),
        }
      );
      if (resp.ok) {
        return { delivered: true, deliveryMode: 'TWILIO' };
      }
      const errText = await resp.text();
      console.error('[SMS][Twilio] failed:', resp.status, errText);
      return {
        delivered: false,
        deliveryMode: 'TWILIO',
        error: 'Failed to send SMS via Twilio',
      };
    } catch (err: any) {
      console.error('[SMS][Twilio] error:', err?.message || err);
      return {
        delivered: false,
        deliveryMode: 'TWILIO',
        error: 'Twilio SMS request failed',
      };
    }
  }

  // 2. Fast2SMS (India)
  const fast2smsKey = getEnv('FAST2SMS_API_KEY');
  if (fast2smsKey) {
    try {
      const resp = await fetch('https://www.fast2sms.com/dev/bulkV2', {
        method: 'POST',
        headers: {
          authorization: fast2smsKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          route: 'otp',
          variables_values: otp,
          numbers: cleanPhone,
        }),
      });
      if (resp.ok) {
        return { delivered: true, deliveryMode: 'FAST2SMS' };
      }
      const errText = await resp.text();
      console.error('[SMS][Fast2SMS] failed:', resp.status, errText);
      return {
        delivered: false,
        deliveryMode: 'FAST2SMS',
        error: 'Failed to send SMS via Fast2SMS',
      };
    } catch (err: any) {
      console.error('[SMS][Fast2SMS] error:', err?.message || err);
      return {
        delivered: false,
        deliveryMode: 'FAST2SMS',
        error: 'Fast2SMS request failed',
      };
    }
  }

  // 3. MSG91 (India)
  const msg91Key = getEnv('MSG91_AUTH_KEY');
  const msg91TemplateId = getEnv('MSG91_TEMPLATE_ID');
  if (msg91Key && msg91TemplateId) {
    try {
      const resp = await fetch('https://control.msg91.com/api/v5/otp', {
        method: 'POST',
        headers: {
          authkey: msg91Key,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          template_id: msg91TemplateId,
          mobile: `91${cleanPhone}`,
          otp,
          otp_expiry: 5,
        }),
      });
      if (resp.ok) {
        return { delivered: true, deliveryMode: 'MSG91' };
      }
      const errText = await resp.text();
      console.error('[SMS][MSG91] failed:', resp.status, errText);
      return {
        delivered: false,
        deliveryMode: 'MSG91',
        error: 'Failed to send SMS via MSG91',
      };
    } catch (err: any) {
      console.error('[SMS][MSG91] error:', err?.message || err);
      return {
        delivered: false,
        deliveryMode: 'MSG91',
        error: 'MSG91 request failed',
      };
    }
  }

  // Deployed environments must never hand out OTP codes without an SMS provider
  if (isDeployedEnv()) {
    return {
      delivered: false,
      deliveryMode: 'NOT_CONFIGURED',
      error: 'SMS OTP is not configured on the server',
    };
  }

  // Local development only: the code is returned to the client for testing
  return { delivered: false, deliveryMode: 'PILOT_FALLBACK' };
}
