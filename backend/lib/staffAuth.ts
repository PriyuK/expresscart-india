/**
 * Manager approval for sensitive staff actions (expired-pass override, counter
 * refunds, large trust changes). A signed-in manager is approved directly; any
 * other staff member must enter a manager's employee ID and PIN on their device.
 */
import { BackendStaffAccount, dbGetStaffByEmployeeId } from '../db/database';
import { MANAGER_ROLES, SessionPayload, staffRoleOf, verifySecret } from './auth';
import { clientIp, enforceRateLimits, rule } from './rateLimit';

export interface ManagerApproval {
  approvedBy: string;
  viaPin: boolean;
}

export async function authorizeManagerAction(
  req: any,
  res: any,
  staffSession: SessionPayload,
  body: Record<string, any>,
  actionLabel: string
): Promise<ManagerApproval | null> {
  if (MANAGER_ROLES.includes(staffRoleOf(staffSession)) && staffSession.employeeId) {
    return { approvedBy: staffSession.employeeId, viaPin: false };
  }

  const managerId = String(body?.managerEmployeeId || '').trim().toUpperCase();
  const managerPin = String(body?.managerPin || '').trim();
  if (!managerId || !managerPin) {
    res.status(403).json({
      ok: false,
      code: 'MANAGER_APPROVAL_REQUIRED',
      error: `${actionLabel} needs a store manager. Ask a manager to enter their ID and PIN.`,
    });
    return null;
  }

  const blocked = await enforceRateLimits(
    res,
    [rule('staffPinPerEmployee', managerId), rule('staffPinPerIp', clientIp(req))],
    'Too many manager PIN attempts.'
  );
  if (blocked) return null;

  const manager = await dbGetStaffByEmployeeId(managerId);
  if (
    !manager ||
    !manager.isActive ||
    !manager.isManager ||
    !managesSameBranch(manager, staffSession) ||
    !/^\d{4,6}$/.test(managerPin) ||
    !verifySecret(managerPin, manager.pinHash, manager.pinSalt)
  ) {
    res.status(401).json({
      ok: false,
      code: 'MANAGER_APPROVAL_INVALID',
      error: 'Manager ID or PIN is incorrect.',
    });
    return null;
  }
  return { approvedBy: manager.employeeId, viaPin: true };
}

/**
 * A manager can only approve for staff of their own branch; an org admin for
 * any branch of their chain. Older sessions without branch IDs compare the
 * store name.
 */
function managesSameBranch(manager: BackendStaffAccount, staffSession: SessionPayload): boolean {
  if (manager.role === 'ORG_ADMIN') {
    return !manager.orgId || !staffSession.orgId || manager.orgId === staffSession.orgId;
  }
  if (manager.branchId && staffSession.branchId) return manager.branchId === staffSession.branchId;
  return (
    String(manager.assignedStore || '').trim().toLowerCase() ===
    String(staffSession.assignedStore || '').trim().toLowerCase()
  );
}

/**
 * Whether a staff member may see or act on an order: their own branch only
 * (an org admin: any branch of their chain). Sessions or orders without branch
 * IDs (older tokens, local development) compare the store name instead.
 */
export function staffCanAccessOrder(
  staffSession: SessionPayload,
  order: { branchId?: string; orgId?: string; storeName?: string }
): boolean {
  if (staffSession.role !== 'STORE_STAFF') return false;
  if (staffRoleOf(staffSession) === 'ORG_ADMIN') {
    return !staffSession.orgId || !order.orgId || staffSession.orgId === order.orgId;
  }
  if (staffSession.branchId && order.branchId) return staffSession.branchId === order.branchId;
  const mine = String(staffSession.assignedStore || '').trim().toLowerCase();
  return Boolean(mine) && mine === String(order.storeName || '').trim().toLowerCase();
}
