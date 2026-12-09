import { describe, expect, it } from 'vitest';
import {
  ConfigError,
  LOCAL_DEV_SECRET,
  checkRequiredConfig,
  isDeployedEnv,
  resolveHmacSecret,
} from '../lib/runtimeConfig';

const STRONG = 'a'.repeat(16) + 'B9'.repeat(10);
const env = (vars: Record<string, string>) => vars as unknown as NodeJS.ProcessEnv;
const prod = env({ VERCEL_ENV: 'production' });
const preview = env({ VERCEL_ENV: 'preview' });
const local = env({ VERCEL_ENV: 'development' });

describe('isDeployedEnv', () => {
  it('treats Vercel production and preview as deployed', () => {
    expect(isDeployedEnv(prod)).toBe(true);
    expect(isDeployedEnv(preview)).toBe(true);
    expect(isDeployedEnv({ NODE_ENV: 'production' } as NodeJS.ProcessEnv)).toBe(true);
  });
  it('treats local development as not deployed', () => {
    expect(isDeployedEnv(local)).toBe(false);
    expect(isDeployedEnv({} as NodeJS.ProcessEnv)).toBe(false);
  });
});

describe('resolveHmacSecret', () => {
  it('accepts a strong secret everywhere', () => {
    expect(resolveHmacSecret(STRONG, prod)).toBe(STRONG);
    expect(resolveHmacSecret(STRONG, local)).toBe(STRONG);
  });

  it.each([
    ['missing', ''],
    ['the old committed secret', 'expresscart-india-hmac-secret-2026'],
    ['the .env.example secret', 'expresscart-india-prod-hmac-secret-2026'],
    ['the local dev secret', LOCAL_DEV_SECRET],
    ['too short', 'short-secret'],
  ])('refuses a secret that is %s when deployed', (_label, secret) => {
    expect(() => resolveHmacSecret(secret, prod)).toThrow(ConfigError);
    expect(() => resolveHmacSecret(secret, preview)).toThrow(ConfigError);
  });

  it('falls back to the dev secret locally instead of the public ones', () => {
    expect(resolveHmacSecret('', local)).toBe(LOCAL_DEV_SECRET);
    expect(resolveHmacSecret('expresscart-india-hmac-secret-2026', local)).toBe(LOCAL_DEV_SECRET);
  });
});

describe('checkRequiredConfig', () => {
  it('reports every missing setting by name only', () => {
    const checks = checkRequiredConfig(() => '');
    expect(checks.every((c) => !c.ok)).toBe(true);
    expect(checks.map((c) => c.key)).toEqual([
      'EXPRESSCART_HMAC_SECRET',
      'DATABASE_URL',
      'RAZORPAY_KEY_ID',
      'RAZORPAY_KEY_SECRET',
      'RAZORPAY_WEBHOOK_SECRET',
      'SMS_OTP_PROVIDER',
    ]);
  });

  it('passes with a complete configuration', () => {
    const values: Record<string, string> = {
      EXPRESSCART_HMAC_SECRET: STRONG,
      DATABASE_URL: 'postgres://example',
      RAZORPAY_KEY_ID: 'id',
      RAZORPAY_KEY_SECRET: 'secret',
      RAZORPAY_WEBHOOK_SECRET: 'whsec',
      MSG91_AUTH_KEY: 'key',
    };
    const checks = checkRequiredConfig((k) => values[k] || '');
    expect(checks.filter((c) => !c.ok)).toEqual([]);
    expect(JSON.stringify(checks)).not.toContain(STRONG);
  });
});
