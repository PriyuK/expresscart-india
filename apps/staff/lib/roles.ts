/** What each staff role is called and what its home screen offers (no app code, so tests can load it). */
import type { StaffRoleName } from '../../../store/useCartStore';

export type HomeTile = 'gate' | 'tasks' | 'lookup' | 'sales';

export const ROLE_LABEL: Record<StaffRoleName, string> = {
  ORG_ADMIN: 'Chain admin',
  BRANCH_MANAGER: 'Store manager',
  GUARD: 'Exit guard',
  FLOOR_STAFF: 'Floor staff',
  CASHIER: 'Cashier',
};

/** What each role sees on the staff home screen. Managers can cover any shift. */
export const ROLE_TILES: Record<StaffRoleName, HomeTile[]> = {
  ORG_ADMIN: ['gate', 'tasks', 'lookup', 'sales'],
  BRANCH_MANAGER: ['gate', 'tasks', 'lookup', 'sales'],
  GUARD: ['gate', 'lookup'],
  CASHIER: ['gate', 'lookup'],
  FLOOR_STAFF: ['tasks', 'lookup'],
};
