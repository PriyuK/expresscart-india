/**
 * Fixed-window rate limits for brute-forceable actions (OTP, staff PIN,
 * family PIN). Counters live in Postgres (`rate_limits`), so they hold across
 * serverless instances.
 */
import { dbHitRateLimit } from '../db/database';

export interface RateRule {
  /** Bucket name, e.g. `otp-send:phone:9876543210`. */
  key: string;
  limit: number;
  windowSec: number;
}

export type RateResult = { ok: true } | { ok: false; retryAfterSec: number };

/** Preset limits. Keep them generous enough for a real shopper on bad network. */
export const RATE_LIMITS = {
  otpSendPerPhone: { limit: 5, windowSec: 3600 },
  otpSendPerIp: { limit: 20, windowSec: 3600 },
  otpVerifyPerPhone: { limit: 10, windowSec: 900 },
  otpVerifyPerIp: { limit: 50, windowSec: 900 },
  tokenLoginPerIp: { limit: 30, windowSec: 900 },
  staffPinPerEmployee: { limit: 5, windowSec: 900 },
  staffPinPerIp: { limit: 20, windowSec: 900 },
  familyJoinPerPhone: { limit: 10, windowSec: 600 },
  familyJoinPerIp: { limit: 30, windowSec: 600 },
  helpRequestPerPhone: { limit: 3, windowSec: 600 },
  helpRequestPerIp: { limit: 20, windowSec: 600 },
} as const;

export function rule(name: keyof typeof RATE_LIMITS, id: string): RateRule {
  return { key: `${name}:${id}`, ...RATE_LIMITS[name] };
}

/** Client IP as seen by Vercel (its proxy sets these headers; clients cannot override them). */
export function clientIp(req: any): string {
  const h = req?.headers || {};
  const first = (v: unknown) => String(Array.isArray(v) ? v[0] : v || '').split(',')[0].trim();
  return (
    first(h['x-vercel-forwarded-for']) ||
    first(h['x-real-ip']) ||
    first(h['x-forwarded-for']) ||
    String(req?.socket?.remoteAddress || 'unknown')
  );
}

/** Counts a hit against every rule; blocked if any rule is over its limit. */
export async function checkRateLimits(rules: RateRule[]): Promise<RateResult> {
  let retryAfterSec = 0;
  for (const r of rules) {
    const { hits, resetAt } = await dbHitRateLimit(r.key, r.windowSec);
    if (hits > r.limit) {
      retryAfterSec = Math.max(retryAfterSec, Math.ceil((resetAt - Date.now()) / 1000));
    }
  }
  return retryAfterSec > 0 ? { ok: false, retryAfterSec } : { ok: true };
}

/** Sends a 429 with Retry-After. Returns true when the request was blocked. */
export async function enforceRateLimits(res: any, rules: RateRule[], message: string): Promise<boolean> {
  const result = await checkRateLimits(rules);
  if (result.ok) return false;
  const minutes = Math.max(1, Math.ceil(result.retryAfterSec / 60));
  res.setHeader?.('Retry-After', String(result.retryAfterSec));
  res.status(429).json({
    ok: false,
    code: 'RATE_LIMITED',
    retryAfterSec: result.retryAfterSec,
    error: `${message} Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.`,
  });
  return true;
}
