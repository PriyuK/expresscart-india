/**
 * Runtime configuration guards.
 *
 * On a deployed environment (Vercel production/preview, or NODE_ENV=production)
 * the backend must fail closed: no fallback secrets, no temp-file database,
 * no OTP codes echoed back to the client.
 *
 * Local development keeps the convenient fallbacks.
 */

/** Secrets that were ever committed to the repo. They must never be accepted. */
const KNOWN_PUBLIC_SECRETS = new Set([
  'expresscart-india-hmac-secret-2026',
  'expresscart-india-prod-hmac-secret-2026',
]);

export const MIN_SECRET_LENGTH = 32;

/**
 * Local development only. Never accepted when deployed
 * (and, because it is public, never accepted when set explicitly either).
 */
export const LOCAL_DEV_SECRET = 'expresscart-local-dev-only-secret-not-for-deploy';

export function isDeployedEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  const vercelEnv = String(env.VERCEL_ENV || '').toLowerCase();
  if (vercelEnv === 'production' || vercelEnv === 'preview') return true;
  return String(env.NODE_ENV || '').toLowerCase() === 'production';
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

/** Returns null when the secret is acceptable, otherwise the reason it is not. */
export function weakSecretReason(secret: string): string | null {
  if (!secret) return 'missing';
  if (KNOWN_PUBLIC_SECRETS.has(secret) || secret === LOCAL_DEV_SECRET) {
    return 'uses a value that is public in the repository';
  }
  if (secret.length < MIN_SECRET_LENGTH) {
    return `shorter than ${MIN_SECRET_LENGTH} characters`;
  }
  return null;
}

/**
 * Resolves the HMAC secret used for session tokens and exit passes.
 * Deployed: throws unless a strong, non-public secret is configured.
 * Local dev: falls back to a clearly-labelled dev secret.
 */
export function resolveHmacSecret(
  configured: string,
  env: NodeJS.ProcessEnv = process.env
): string {
  const reason = weakSecretReason(configured);
  if (!reason) return configured;
  if (isDeployedEnv(env)) {
    throw new ConfigError(
      `EXPRESSCART_HMAC_SECRET is ${reason}. Set a random value of at least ${MIN_SECRET_LENGTH} characters in the deployment environment.`
    );
  }
  return configured && !KNOWN_PUBLIC_SECRETS.has(configured)
    ? configured
    : LOCAL_DEV_SECRET;
}

export interface ConfigCheck {
  key: string;
  ok: boolean;
  problem?: string;
}

/**
 * Lists every required setting and whether it is present.
 * Only names and problems are reported, never values.
 */
export function checkRequiredConfig(
  getValue: (key: string) => string
): ConfigCheck[] {
  const has = (k: string) => Boolean(getValue(k));
  const checks: ConfigCheck[] = [];

  const secretProblem = weakSecretReason(getValue('EXPRESSCART_HMAC_SECRET'));
  checks.push({
    key: 'EXPRESSCART_HMAC_SECRET',
    ok: !secretProblem,
    problem: secretProblem || undefined,
  });

  const dbOk = has('DATABASE_URL') || has('POSTGRES_URL');
  checks.push({
    key: 'DATABASE_URL',
    ok: dbOk,
    problem: dbOk ? undefined : 'missing (DATABASE_URL or POSTGRES_URL)',
  });

  for (const key of ['RAZORPAY_KEY_ID', 'RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET']) {
    checks.push({ key, ok: has(key), problem: has(key) ? undefined : 'missing' });
  }

  const smsOk =
    has('MSG91_AUTH_KEY') ||
    has('FIREBASE_WEB_API_KEY') ||
    has('EXPO_PUBLIC_FIREBASE_API_KEY') ||
    (has('TWILIO_ACCOUNT_SID') && has('TWILIO_AUTH_TOKEN')) ||
    has('FAST2SMS_API_KEY');
  checks.push({
    key: 'SMS_OTP_PROVIDER',
    ok: smsOk,
    problem: smsOk
      ? undefined
      : 'no OTP provider configured (MSG91_AUTH_KEY, Firebase, Twilio or FAST2SMS_API_KEY)',
  });

  return checks;
}
