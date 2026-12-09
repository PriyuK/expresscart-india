import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

// Run from an empty temp folder so the backend's .env / .env.local readers
// never pick up real credentials or the real DATABASE_URL during tests.
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'expresscart-tests-'));
process.chdir(sandbox);

for (const key of [
  'DATABASE_URL',
  'POSTGRES_URL',
  'VERCEL_ENV',
  'RAZORPAY_KEY_ID',
  'RAZORPAY_KEY_SECRET',
  'RAZORPAY_WEBHOOK_SECRET',
]) {
  delete process.env[key];
}
process.env.NODE_ENV = 'test';
process.env.EXPRESSCART_HMAC_SECRET = 'test-secret-0123456789abcdef0123456789abcdef';
