/**
 * Floor tasks for one store (Phase 4b). Served through /api/store-tools.
 *
 * GET                                           staff: the store's task list
 *                                               (restock tasks for low stock are opened automatically)
 * POST { action: 'create', type, barcode?, note? }   staff: report a task (e.g. wrong shelf tag)
 * POST { action: 'claim' | 'done' | 'cancel', taskId, restockQty? }
 *        claim/done: floor staff and managers; cancel: managers
 * POST { action: 'help', store, note? }        shopper: ask for help in the aisles
 */
import { resolveConfig } from '../../shared/config';
import {
  BranchRef,
  dbCreateFloorTask,
  dbGetBranchConfigSource,
  dbListFloorTasks,
  dbResolveBranch,
  dbSyncRestockTasks,
  dbUpdateFloorTask,
  FloorTaskError,
  FloorTaskType,
  StaffRole,
} from '../db/database';
import { getSessionFromRequest, MANAGER_ROLES, requireRole, staffRoleOf } from '../lib/auth';
import { clientIp, enforceRateLimits, rule } from '../lib/rateLimit';

const ALL_STAFF: StaffRole[] = ['ORG_ADMIN', 'BRANCH_MANAGER', 'GUARD', 'FLOOR_STAFF', 'CASHIER'];
const DOERS: StaffRole[] = ['ORG_ADMIN', 'BRANCH_MANAGER', 'FLOOR_STAFF'];
const STAFF_CREATABLE: FloorTaskType[] = ['RESTOCK', 'PRICE_TAG', 'SPILL', 'OTHER'];
const NEEDS_PRODUCT: FloorTaskType[] = ['RESTOCK', 'PRICE_TAG'];

async function storeSettings(branch: BranchRef) {
  const source = await dbGetBranchConfigSource(branch.id);
  return resolveConfig(
    source
      ? { orgSettings: source.org.settings, orgBranding: source.org.branding, branchSettings: source.branch.settings }
      : {}
  ).config;
}

const STATUS_FOR: Record<FloorTaskError['code'], number> = { NOT_FOUND: 404, CLOSED: 409, PRODUCT_NOT_FOUND: 404 };

export default async function handler(req: any, res: any) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') return res.status(200).end();

  const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};

  try {
    // Shoppers: "call staff"
    if (req.method === 'POST' && body.action === 'help') {
      const session = getSessionFromRequest(req);
      if (!session || session.role !== 'SHOPPER' || !session.phone) {
        return res.status(401).json({ ok: false, error: 'Sign in to ask for help.' });
      }
      const blocked = await enforceRateLimits(
        res,
        [rule('helpRequestPerPhone', session.phone), rule('helpRequestPerIp', clientIp(req))],
        'Help is already on the way. Please wait a few minutes before asking again.'
      );
      if (blocked) return;
      const branch = await dbResolveBranch(String(body.store || '').slice(0, 200));
      if (!branch) return res.status(404).json({ ok: false, error: 'Store not found.' });
      if (!(await storeSettings(branch)).modules.floorTasks) {
        return res.status(409).json({ ok: false, code: 'DISABLED', error: 'This store does not take help requests in the app.' });
      }
      const note = String(body.note || '').trim().slice(0, 200);
      const task = await dbCreateFloorTask({
        branchId: branch.id,
        type: 'CUSTOMER_HELP',
        priority: 1,
        note: note || 'A shopper asked for help',
        createdByType: 'SHOPPER',
        createdBy: `shopper ••${session.phone.slice(-4)}`,
      });
      return res.status(200).json({ ok: true, taskId: task.id });
    }

    const session = requireRole(req, res, ALL_STAFF, 'Staff sign-in needed.');
    if (!session) return;
    const branch = await dbResolveBranch(session.branchId || session.assignedStore);
    if (branch === undefined) {
      return res.status(503).json({ ok: false, code: 'MULTISTORE_REQUIRED', error: 'Run "npm run db:migrate" first.' });
    }
    if (!branch) return res.status(409).json({ ok: false, code: 'NO_BRANCH', error: 'Your account is not linked to a store.' });
    const role = staffRoleOf(session);

    if (req.method === 'GET') {
      const settings = await storeSettings(branch);
      if (!settings.modules.floorTasks) return res.status(200).json({ ok: true, enabled: false, tasks: [] });
      await dbSyncRestockTasks(branch.id, settings.floor.restockAtOrBelow);
      return res.status(200).json({ ok: true, enabled: true, branch: branch.name, tasks: await dbListFloorTasks(branch.id) });
    }

    if (req.method !== 'POST') return res.status(405).json({ ok: false, error: 'Method not allowed' });

    if (body.action === 'create') {
      const type = String(body.type || '') as FloorTaskType;
      if (!STAFF_CREATABLE.includes(type)) return res.status(400).json({ ok: false, error: 'Unknown task type.' });
      const barcode = String(body.barcode || '').replace(/\s/g, '').slice(0, 64);
      if (NEEDS_PRODUCT.includes(type) && !barcode) {
        return res.status(400).json({ ok: false, error: 'Scan or type the product barcode.' });
      }
      const task = await dbCreateFloorTask({
        branchId: branch.id,
        type,
        barcode: barcode || undefined,
        note: String(body.note || '').trim().slice(0, 300) || undefined,
        createdByType: 'STAFF',
        createdBy: session.employeeId,
      });
      return res.status(200).json({ ok: true, task });
    }

    if (['claim', 'done', 'cancel'].includes(body.action)) {
      const allowed = body.action === 'cancel' ? MANAGER_ROLES : DOERS;
      if (!allowed.includes(role)) {
        return res.status(403).json({
          ok: false,
          error: body.action === 'cancel' ? 'Only a manager can cancel a task.' : 'Floor staff or a manager can do this.',
        });
      }
      const task = await dbUpdateFloorTask({
        id: String(body.taskId || ''),
        branchId: branch.id,
        action: body.action,
        staffId: session.staffId ?? null,
        restockQty: body.restockQty,
      });
      return res.status(200).json({ ok: true, task });
    }

    return res.status(400).json({ ok: false, error: 'Unknown action' });
  } catch (err) {
    if (err instanceof FloorTaskError) return res.status(STATUS_FOR[err.code]).json({ ok: false, code: err.code, error: err.message });
    if (err && typeof err === 'object' && /invalid input syntax for type uuid/i.test(String((err as Error).message))) {
      return res.status(404).json({ ok: false, error: 'Task not found.' });
    }
    throw err;
  }
}
