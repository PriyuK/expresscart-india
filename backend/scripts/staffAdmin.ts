/**
 * Staff admin from the command line (until the manager dashboard exists).
 * DATABASE_URL must point at the target database.
 *
 *   npm run staff -- branches
 *       Lists every store (branch) and its chain.
 *   npm run staff -- show --employee-id MGR-001
 *       Shows one staff member's branch, role and status.
 *   npm run staff -- assign --employee-id MGR-001 --branch "DMart Parel" [--role BRANCH_MANAGER]
 *       Moves a staff member to another branch and/or changes their role.
 *       Their PIN is kept.
 *   npm run staff -- deactivate --employee-id EMP-101
 *       Blocks sign-in for a staff member.
 */
import {
  BackendStaffAccount,
  dbGetStaffByEmployeeId,
  dbListBranches,
  dbUpsertStaffAccount,
  dbWriteAudit,
  STAFF_ROLES,
  StaffRole,
} from '../db/database';
import { connectOrWarn, fail, readArgs } from './cliUtils';

function describe(s: BackendStaffAccount): string {
  return `${s.employeeId} · ${s.name} · ${s.role} · ${s.assignedStore || '(no branch)'} · ${s.isActive ? 'active' : 'INACTIVE'}`;
}

async function findStaff(args: Record<string, string | boolean>): Promise<BackendStaffAccount> {
  const employeeId = String(args['employee-id'] || '').trim().toUpperCase();
  if (!employeeId) fail('Required: --employee-id <ID>');
  const staff = await dbGetStaffByEmployeeId(employeeId);
  if (!staff) fail(`No staff member with employee ID ${employeeId}.`);
  return staff;
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const args = readArgs(rest);
  if (!command || !['branches', 'show', 'assign', 'deactivate'].includes(command)) {
    fail('Usage: npm run staff -- <branches | show | assign | deactivate> [options]. See backend/scripts/staffAdmin.ts.');
  }
  await connectOrWarn();

  const branches = await dbListBranches();
  if (branches.length === 0) {
    fail('No branches found. Run "npm run db:migrate" against this database first.');
  }

  if (command === 'branches') {
    console.log('\nStores (use the exact name with --branch):');
    for (const b of branches) {
      console.log(`  ${b.isActive ? ' ' : '✗'} ${b.name}${b.shortName ? ` [${b.shortName}]` : ''}  (${b.orgName})`);
    }
    console.log('');
    return;
  }

  const staff = await findStaff(args);

  if (command === 'show') {
    console.log(`\n${describe(staff)}\n`);
    return;
  }

  let next: BackendStaffAccount;
  let action: string;
  if (command === 'deactivate') {
    next = { ...staff, isActive: false };
    action = 'STAFF_DEACTIVATE';
  } else {
    const branchArg = String(args.branch || '').trim();
    const roleArg = String(args.role || '').trim().toUpperCase();
    if (!branchArg && !roleArg) fail('Give --branch "<store name>" and/or --role <ROLE>.');
    let branchId = staff.branchId ?? undefined;
    let branchName = staff.assignedStore;
    if (branchArg) {
      const needle = branchArg.toLowerCase();
      const matches = branches.filter(
        (b) => b.isActive && (b.name.toLowerCase() === needle || (b.shortName || '').toLowerCase() === needle)
      );
      if (matches.length !== 1) {
        fail(
          `${matches.length ? 'More than one' : 'No'} store matches "${branchArg}". Use one of these exact names:\n` +
            branches.filter((b) => b.isActive).map((b) => `    ${b.name}  (${b.orgName})`).join('\n')
        );
      }
      branchId = matches[0].id;
      branchName = matches[0].name;
    }
    if (roleArg && !STAFF_ROLES.includes(roleArg as StaffRole)) {
      fail(`Role must be one of: ${STAFF_ROLES.join(', ')}`);
    }
    const role = (roleArg || staff.role) as StaffRole;
    next = { ...staff, branchId, assignedStore: branchName, role, isManager: role === 'ORG_ADMIN' || role === 'BRANCH_MANAGER' };
    action = 'STAFF_ASSIGN';
  }

  const saved = await dbUpsertStaffAccount(next);
  await dbWriteAudit({
    orgId: saved.orgId,
    branchId: saved.branchId,
    actorType: 'PLATFORM',
    actorId: 'staff-admin-script',
    action,
    entity: 'staff',
    entityId: saved.employeeId,
    before: { role: staff.role, branch: staff.assignedStore, isActive: staff.isActive },
    after: { role: saved.role, branch: saved.assignedStore, isActive: saved.isActive },
  });
  console.log(`\nBefore: ${describe(staff)}`);
  console.log(`After:  ${describe(saved)}`);
  console.log('\nThey must sign in again for the change to apply to their session.\n');
}

main().catch((err) => fail(err?.message || String(err)));
