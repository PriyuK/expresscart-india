/**
 * Manager approval for sensitive staff actions (expired-pass override, counter
 * refunds, large trust changes). A signed-in manager is approved directly; any
 * other staff member must enter a manager's employee ID and PIN on their device.
 */
import { dbGetStaffByEmployeeId } from '../db/database';
import { SessionPayload, verifySecret } from './auth';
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
  if (staffSession.isManager && staffSession.employeeId) {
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
