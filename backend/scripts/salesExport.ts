/**
 * Daily sales export from the command line (until the manager dashboard exists).
 * DATABASE_URL must point at the target database.
 *
 *   npm run sales:export -- --branch "<store name>" [--date 2026-12-08] [--format xlsx|csv] [--out <file>]
 *
 * --date defaults to yesterday (India time); --format to xlsx; --out to a file
 * named after the store and day in the current folder.
 */
import { writeFileSync } from 'node:fs';
import { dbListBranches, dbResolveBranch, dbWriteAudit } from '../db/database';
import { formatINR } from '../../shared/money';
import {
  buildSalesExport,
  defaultExportDay,
  salesExportCsv,
  salesExportFileName,
  salesExportXlsx,
  validExportDay,
} from '../lib/salesExport';
import { connectOrWarn, fail, readArgs } from './cliUtils';

async function main() {
  const args = readArgs(process.argv.slice(2));
  const branchArg = String(args.branch || '').trim();
  if (!branchArg) fail('Required: --branch "<store name>". "npm run staff -- branches" lists them.');
  const day = args.date ? validExportDay(String(args.date)) : defaultExportDay();
  if (!day) fail('--date must look like 2026-12-08 and not be in the future.');
  const format = String(args.format || 'xlsx').toLowerCase();
  if (format !== 'xlsx' && format !== 'csv') fail('--format must be xlsx or csv.');

  await connectOrWarn();
  const branch = await dbResolveBranch(branchArg);
  if (branch === undefined) fail('This database has no multi-store tables. Run "npm run db:migrate" first.');
  if (!branch) {
    const names = (await dbListBranches()).map((b) => `  ${b.name}`).join('\n');
    fail(`No store called "${branchArg}". Stores:\n${names}`);
  }

  const data = await buildSalesExport(branch, day);
  const out = String(args.out || salesExportFileName(data, format));
  if (format === 'csv') writeFileSync(out, salesExportCsv(data), 'utf8');
  else writeFileSync(out, salesExportXlsx(data));
  await dbWriteAudit({
    orgId: branch.orgId,
    branchId: branch.id,
    actorType: 'SYSTEM',
    actorId: 'cli',
    action: 'SALES_EXPORT',
    entity: 'branch',
    entityId: branch.id,
    after: { day, format, orders: data.totals.ordersExported, netPaise: data.totals.netPaise },
  });

  const t = data.totals;
  console.log(`\n✓ ${branch.name} · ${day} (India time)`);
  console.log(`  ${t.ordersExported} orders, ${t.units} units, net ${formatINR(t.netPaise)} (GST ${formatINR(t.gstPaise)})`);
  if (t.ordersCounterBilled) console.log(`  ${t.ordersCounterBilled} billed on the store till: left out (already in the POS)`);
  if (t.ordersUnpaid) console.log(`  ${t.ordersUnpaid} not paid: left out`);
  console.log(`  Saved to ${out}\n`);
}

main().catch((err) => fail(err instanceof Error ? err.message : String(err)));
