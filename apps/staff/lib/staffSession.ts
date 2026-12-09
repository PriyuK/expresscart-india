import { useEffect, useState } from 'react';
import { StaffRoleName, useCartStore } from '../../../store/useCartStore';

export { ROLE_LABEL, ROLE_TILES } from './roles';
export type { HomeTile } from './roles';

/** The saved sign-in loads asynchronously; wait for it before deciding where to go. */
export function useSessionLoaded(): boolean {
  const [loaded, setLoaded] = useState(() => useCartStore.persist.hasHydrated());
  useEffect(() => {
    if (loaded) return;
    const unsubscribe = useCartStore.persist.onFinishHydration(() => setLoaded(true));
    if (useCartStore.persist.hasHydrated()) setLoaded(true);
    return unsubscribe;
  }, [loaded]);
  return loaded;
}

/** The signed-in staff member, or null. Sign-ins from before roles existed count as guard/manager. */
export function useStaff() {
  const { userProfile, sessionToken, staffRole, staffBranchName, isManager } = useCartStore();
  if (!sessionToken || userProfile?.role !== 'STORE_STAFF') return null;
  const role: StaffRoleName = staffRole || (isManager ? 'BRANCH_MANAGER' : 'GUARD');
  return {
    name: userProfile.name || '',
    employeeId: userProfile.employeeId || '',
    role,
    branchName: staffBranchName || userProfile.assignedStore || '',
  };
}
