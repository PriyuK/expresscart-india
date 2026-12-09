import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

// Run from an empty temp folder so the backend's .env / .env.local readers
// never pick up real credentials or the real DATABASE_URL during tests.
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'expresscart-tests-'));
process.chdir(sandbox);
// The local JSON fallback database lives in os.tmpdir(): give each test file its own
process.env.TMPDIR = sandbox;
process.env.TMP = sandbox;
process.env.TEMP = sandbox;

for (const key of [
  'DATABASE_URL',
  'POSTGRES_URL',
  'VERCEL_ENV',
  'RAZORPAY_KEY_ID',
  'RAZORPAY_KEY_SECRET',
  'RAZORPAY_WEBHOOK_SECRET',
  'TWILIO_ACCOUNT_SID',
  'TWILIO_AUTH_TOKEN',
  'TWILIO_FROM_NUMBER',
  'FAST2SMS_API_KEY',
  'MSG91_AUTH_KEY',
  'SMS_OTP_PROVIDER',
]) {
  delete process.env[key];
}
process.env.NODE_ENV = 'test';
process.env.EXPRESSCART_HMAC_SECRET = 'test-secret-0123456789abcdef0123456789abcdef';
