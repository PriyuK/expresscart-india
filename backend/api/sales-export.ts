/**
 * Daily sales export for the POS (Phase 3b).
 *
 * GET /api/sales-export?date=YYYY-MM-DD&format=xlsx|csv|json
 *   date   — India calendar day; default yesterday
 *   format — xlsx (default): summary, sales lines, orders and GST sheets
 *            csv: the sales lines only
 *            json: the same data, for the dashboard
 *   branch — org admins only: another store in their chain
 *
 * Store managers get their own store; org admins any store in their chain.
 */
import { dbResolveBranch, dbWriteAudit } from '../db/database';
import { MANAGER_ROLES, requireRole, staffRoleOf } from '../lib/auth';
import { clientIp } from '../lib/rateLimit';
import {
  buildSalesExport,
  defaultExportDay,
  salesExportCsv,
  salesExportFileName,
  salesExportXlsx,
  validExportDay,
} from '../lib/salesExport';

export default async function handler(req: any, res: any) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'GET') return res.status(405).json({ ok: false, error: 'Method not allowed' });

  const session = requireRole(req, res, MANAGER_ROLES, 'Only a store manager can download sales.');
  if (!session) return;

  const q = req.query || {};
  const day = q.date ? validExportDay(String(q.date)) : defaultExportDay();
  if (!day) return res.status(400).json({ ok: false, error: 'Use a date like 2026-12-08, not in the future.' });
  const format = String(q.format || 'xlsx').toLowerCase();
  if (!['xlsx', 'csv', 'json'].includes(format)) {
    return res.status(400).json({ ok: false, error: 'format must be xlsx, csv or json.' });
  }

  const own = await dbResolveBranch(session.branchId || session.assignedStore);
  if (own === undefined) {
    return res.status(503).json({
      ok: false,
      code: 'MULTISTORE_REQUIRED',
      error: 'Sales exports need the multi-store database. Run "npm run db:migrate" first.',
    });
  }
  let branch = own;
  if (q.branch && staffRoleOf(session) === 'ORG_ADMIN') {
    const other = await dbResolveBranch(String(q.branch));
    if (!other || other.orgId !== session.orgId) return res.status(404).json({ ok: false, error: 'Store not found.' });
    branch = other;
  }
  if (!branch) return res.status(409).json({ ok: false, code: 'NO_BRANCH', error: 'Your account is not linked to a store.' });

  const data = await buildSalesExport(branch, day);
  await dbWriteAudit({
    orgId: branch.orgId,
    branchId: branch.id,
    actorType: 'STAFF',
    actorId: session.employeeId,
    action: 'SALES_EXPORT',
    entity: 'branch',
    entityId: branch.id,
    after: { day, format, orders: data.totals.ordersExported, netPaise: data.totals.netPaise },
    ip: clientIp(req),
  });

  res.setHeader('Cache-Control', 'no-store');
  if (format === 'json') return res.status(200).json({ ok: true, ...data });

  const ext = format as 'xlsx' | 'csv';
  res.setHeader('Content-Disposition', `attachment; filename="${salesExportFileName(data, ext)}"`);
  if (ext === 'csv') {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    return res.status(200).send(salesExportCsv(data));
  }
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  return res.status(200).send(Buffer.from(salesExportXlsx(data)));
}
