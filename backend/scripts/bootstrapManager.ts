/**
 * Creates (or resets) a store manager account and prints a one-time PIN.
 * Optionally deactivates the old demo staff accounts (EMP-101, EMP-102),
 * whose PINs were public in the repository.
 *
 * Usage (DATABASE_URL must point at the target database):
 *   npm run bootstrap:manager -- --employee-id MGR-001 --name "Branch Manager" \
 *     --phone 9876543210 --store "Pilot Store #01" [--deactivate-demo]
 */
import * as crypto from 'crypto';
import { neon } from '@neondatabase/serverless';
import { hashSecret } from '../lib/auth';
import { dbGetStaffByEmployeeId, dbUpsertStaffAccount } from '../db/database';

const DEMO_EMPLOYEE_IDS = ['EMP-101', 'EMP-102'];

function readArgs(argv: string[]): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) continue;
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) {
      out[key] = true;
    } else {
      out[key] = next;
      i += 1;
    }
  }
  return out;
}

function fail(message: string): never {
  console.error(`\n✗ ${message}\n`);
  process.exit(1);
}

/** Connects once before doing anything, and explains failures without printing the password. */
async function checkDatabase(url: string) {
  let host = '(unreadable)';
  try {
    const parsed = new URL(url);
    if (!/^postgres(ql)?:$/.test(parsed.protocol)) {
      fail(
        `DATABASE_URL must start with postgresql:// (it starts with "${url.slice(0, 12)}..."). ` +
          'Copy the full connection string from Vercel or Neon.'
      );
    }
    host = parsed.host;
  } catch {
    fail(
      `DATABASE_URL is not a valid connection string (it starts with "${url.slice(0, 12)}..."). ` +
        'Copy the full postgresql://... value from Vercel or Neon.'
    );
  }
  console.log(`Connecting to ${host} ...`);
  try {
    const sql = neon(url);
    await sql`SELECT 1`;
    console.log('✓ Database reachable');
  } catch (err: any) {
    fail(`Could not connect to ${host}: ${err?.message || String(err)}`);
  }
}

async function main() {
  const args = readArgs(process.argv.slice(2));
  const employeeId = String(args['employee-id'] || '').trim().toUpperCase();
  const name = String(args.name || '').trim();
  const phone = String(args.phone || '').replace(/\D/g, '').slice(-10);
  const store = String(args.store || '').trim();

  if (!employeeId || !name || phone.length !== 10 || !store) {
    fail(
      'Required: --employee-id <ID> --name "<Name>" --phone <10 digits> --store "<Store name>"'
    );
  }
  if (DEMO_EMPLOYEE_IDS.includes(employeeId)) {
    fail(`${employeeId} is a retired demo ID. Choose a new employee ID.`);
  }
  const dbUrl = (process.env.DATABASE_URL || process.env.POSTGRES_URL || '').trim();
  if (!dbUrl) {
    console.warn('! DATABASE_URL is not set: writing to the local development database only.');
  } else {
    await checkDatabase(dbUrl);
  }

  const pin = crypto.randomInt(100000, 1000000).toString();
  const { hash, salt } = hashSecret(pin);
  await dbUpsertStaffAccount({
    employeeId,
    phone,
    name,
    assignedStore: store,
    pinHash: hash,
    pinSalt: salt,
    isActive: true,
    isManager: true,
  });

  if (args['deactivate-demo']) {
    for (const demoId of DEMO_EMPLOYEE_IDS) {
      const demo = await dbGetStaffByEmployeeId(demoId);
      if (!demo) continue;
      // Also rotate the PIN so the public demo PIN can never work again
      const rotated = hashSecret(crypto.randomBytes(16).toString('hex'));
      await dbUpsertStaffAccount({
        ...demo,
        pinHash: rotated.hash,
        pinSalt: rotated.salt,
        isActive: false,
        isManager: false,
      });
      console.log(`✓ Deactivated demo account ${demoId}`);
    }
  }

  console.log(`\n✓ Manager ${employeeId} (${name}) is ready for "${store}".`);
  console.log(`  One-time PIN: ${pin}`);
  console.log('  Share it privately. It is not stored anywhere in plain text.\n');
}

main().catch((err) => fail(err?.message || String(err)));
