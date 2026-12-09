import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { _resetMemoryRateLimits } from '../db/database';
import { checkRateLimits, clientIp, enforceRateLimits } from '../lib/rateLimit';
import { callHandler } from './helpers';

beforeEach(() => _resetMemoryRateLimits());
afterEach(() => vi.useRealTimers());

describe('rate limits', () => {
  it('allows up to the limit, then blocks until the window ends', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-09T10:00:00Z'));
    const rules = [{ key: 't:a', limit: 3, windowSec: 60 }];
    for (let i = 0; i < 3; i += 1) expect(await checkRateLimits(rules)).toEqual({ ok: true });
    expect(await checkRateLimits(rules)).toEqual({ ok: false, retryAfterSec: 60 });

    vi.setSystemTime(new Date('2026-12-09T10:00:45Z'));
    expect(await checkRateLimits(rules)).toEqual({ ok: false, retryAfterSec: 15 });

    vi.setSystemTime(new Date('2026-12-09T10:01:01Z'));
    expect(await checkRateLimits(rules)).toEqual({ ok: true });
  });

  it('blocks when any one of several rules is exceeded', async () => {
    const perPhone = { key: 't:phone', limit: 1, windowSec: 60 };
    const perIp = { key: 't:ip', limit: 10, windowSec: 60 };
    expect((await checkRateLimits([perPhone, perIp])).ok).toBe(true);
    expect((await checkRateLimits([perPhone, perIp])).ok).toBe(false);
  });

  it('answers 429 with Retry-After', async () => {
    const rules = [{ key: 't:429', limit: 0, windowSec: 120 }];
    const res = await callHandler(async (_req, r) => {
      await enforceRateLimits(r, rules, 'Slow down.');
    });
    expect(res.statusCode).toBe(429);
    expect(res.headers['retry-after']).toBe('120');
    expect(res.payload).toMatchObject({ code: 'RATE_LIMITED', error: 'Slow down. Try again in 2 minutes.' });
  });

  it('reads the client IP from proxy headers', () => {
    expect(clientIp({ headers: { 'x-vercel-forwarded-for': '1.2.3.4' } })).toBe('1.2.3.4');
    expect(clientIp({ headers: { 'x-forwarded-for': '5.6.7.8, 10.0.0.1' } })).toBe('5.6.7.8');
    expect(clientIp({ headers: {}, socket: { remoteAddress: '::1' } })).toBe('::1');
  });
});
