import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  hashSecret,
  sendSmsOtp,
  signSessionToken,
  verifySecret,
  verifySessionToken,
} from '../lib/auth';

const staff = {
  role: 'STORE_STAFF' as const,
  phone: '9000000001',
  name: 'Test Guard',
  employeeId: 'EMP-T1',
  isManager: false,
};

afterEach(() => {
  vi.useRealTimers();
  delete process.env.VERCEL_ENV;
});

describe('session tokens', () => {
  it('round-trips a valid token', () => {
    const token = signSessionToken(staff);
    const session = verifySessionToken(token);
    expect(session?.role).toBe('STORE_STAFF');
    expect(session?.employeeId).toBe('EMP-T1');
  });

  it('rejects a token whose payload was edited (e.g. promoted to manager)', () => {
    const [h, , s] = signSessionToken(staff).split('.');
    const forged = Buffer.from(
      JSON.stringify({ ...staff, isManager: true, iat: 1, exp: 9999999999 })
    )
      .toString('base64')
      .replace(/=/g, '')
      .replace(/\+/g, '-')
      .replace(/\//g, '_');
    expect(verifySessionToken(`${h}.${forged}.${s}`)).toBeNull();
  });

  it('rejects a token signed with another secret', () => {
    const token = signSessionToken(staff);
    const original = process.env.EXPRESSCART_HMAC_SECRET;
    process.env.EXPRESSCART_HMAC_SECRET = 'another-secret-0123456789abcdef0123456789';
    try {
      expect(verifySessionToken(token)).toBeNull();
    } finally {
      process.env.EXPRESSCART_HMAC_SECRET = original;
    }
  });

  it('rejects an expired token', () => {
    const token = signSessionToken(staff, 60);
    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + 61_000);
    expect(verifySessionToken(token)).toBeNull();
  });

  it('rejects garbage', () => {
    expect(verifySessionToken('')).toBeNull();
    expect(verifySessionToken('a.b')).toBeNull();
    expect(verifySessionToken('a.b.c')).toBeNull();
  });
});

describe('PIN hashing', () => {
  it('verifies the right PIN and rejects a wrong one', () => {
    const { hash, salt } = hashSecret('482913');
    expect(verifySecret('482913', hash, salt)).toBe(true);
    expect(verifySecret('482914', hash, salt)).toBe(false);
    expect(verifySecret('', hash, salt)).toBe(false);
  });

  it('salts each hash differently', () => {
    expect(hashSecret('1234').hash).not.toBe(hashSecret('1234').hash);
  });
});

describe('OTP delivery without an SMS provider', () => {
  it('returns the dev fallback locally', async () => {
    const result = await sendSmsOtp('9000000001', '123456');
    expect(result.deliveryMode).toBe('PILOT_FALLBACK');
  });

  it('refuses on a deployed environment', async () => {
    process.env.VERCEL_ENV = 'production';
    const result = await sendSmsOtp('9000000001', '123456');
    expect(result.deliveryMode).toBe('NOT_CONFIGURED');
    expect(result.delivered).toBe(false);
  });
});
