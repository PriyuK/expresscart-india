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
import { hashSecret } from '../lib/auth';
import {
  dbGetStaffByEmployeeId,
  dbListBranches,
  dbUpsertStaffAccount,
  dbWriteAudit,
  StaffWriteError,
} from '../db/database';
import { connectOrWarn, fail, readArgs } from './cliUtils';

const DEMO_EMPLOYEE_IDS = ['EMP-101', 'EMP-102'];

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
  await connectOrWarn();

  const pin = crypto.randomInt(100000, 1000000).toString();
  const { hash, salt } = hashSecret(pin);
  let saved;
  try {
    saved = await dbUpsertStaffAccount({
      employeeId,
      phone,
      name,
      assignedStore: store,
      pinHash: hash,
      pinSalt: salt,
      isActive: true,
      isManager: true,
      role: 'BRANCH_MANAGER',
    });
  } catch (err) {
    if (err instanceof StaffWriteError && err.code === 'BRANCH_NOT_FOUND') {
      const branches = await dbListBranches();
      fail(
        `No store is called "${store}". Use one of these exact names with --store:\n` +
          branches.filter((b) => b.isActive).map((b) => `    ${b.name}  (${b.orgName})`).join('\n')
      );
    }
    throw err;
  }
  await dbWriteAudit({
    orgId: saved.orgId,
    branchId: saved.branchId,
    actorType: 'PLATFORM',
    actorId: 'bootstrap-script',
    action: 'STAFF_BOOTSTRAP_MANAGER',
    entity: 'staff',
    entityId: employeeId,
    after: { role: 'BRANCH_MANAGER', branch: saved.assignedStore, pinReset: true },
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
      });
      console.log(`✓ Deactivated demo account ${demoId}`);
    }
  }

  console.log(`\n✓ Manager ${employeeId} (${name}) is ready for "${saved.assignedStore}".`);
  console.log(`  One-time PIN: ${pin}`);
  console.log('  Share it privately. It is not stored anywhere in plain text.\n');
}

main().catch((err) => fail(err?.message || String(err)));
