/** Shared helpers for the admin command-line scripts. */
import { neon } from '@neondatabase/serverless';
import { getDatabaseUrl } from '../db/database';

export function readArgs(argv: string[]): Record<string, string | boolean> {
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

export function fail(message: string): never {
  console.error(`\n✗ ${message}\n`);
  process.exit(1);
}

/** Connects once before doing anything, and explains failures without printing the password. */
export async function checkDatabase(url: string) {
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

/**
 * Checks the database the backend will really use (DATABASE_URL, POSTGRES_URL,
 * or .env.local in the current folder) before a script touches anything.
 */
export async function connectOrWarn(): Promise<void> {
  const fromEnv = (process.env.DATABASE_URL || process.env.POSTGRES_URL || '').trim();
  const dbUrl = (getDatabaseUrl() || '').trim();
  if (!dbUrl) {
    console.warn('! No database configured: using the local development database only.');
    return;
  }
  if (!fromEnv) {
    console.warn('! DATABASE_URL is not set in this window: using the one in .env.local.');
  }
  await checkDatabase(dbUrl);
}
