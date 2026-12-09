import { IS_STAFF_APP } from '../shared/appVariant';
import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  CATALOG_BY_BARCODE,
  CatalogItem,
  OfferType,
  PriceSource,
  PILOT_STORE_BRANCHES,
  STORE_CATALOG,
  StoreBranch,
  calculateOfflinePromoDiscount,
} from '../data/mockStoreCatalog';
import {
  callBackendApi,
  callBackendApiWithResult,
  callAuthApi,
  setApiAuthToken,
} from '../utils/apiClient';
import { haversineDistanceKm } from '../utils/geolocation';

export type UserRole = 'SHOPPER' | 'STORE_STAFF';
export type StaffRoleName = 'ORG_ADMIN' | 'BRANCH_MANAGER' | 'GUARD' | 'FLOOR_STAFF' | 'CASHIER';

export interface UserProfile {
  name: string;
  phone: string;
  role?: UserRole;
  employeeId?: string;
  assignedStore?: string;
  isVerified: boolean;
  aadhaarLast4?: string;
  trustScore: number;
  walletBalance: number;
  verifiedAt?: string;
  legalAcceptedAt?: string;
  legalPolicyVersion?: string;
}

export const CURRENT_LEGAL_POLICY_VERSION = '2.0';

export interface SecurityFlag {
  id: string;
  type: 'BARCODE_SWAP_SUSPECTED' | 'UNSCANNED_DROP_DETECTED' | 'CAMERA_COVERED';
  timestamp: string;
  scannedBarcode?: string;
  scannedName?: string;
  scannedPrice?: number;
  suspectedActualBarcode?: string;
  suspectedActualName?: string;
  suspectedActualPrice?: number;
  expectedColor?: string;
  detectedColor?: string;
  resolved: boolean;
  note: string;
}

export interface FamilySession {
  sessionId: string;
  pinCode: string;
  hostName: string;
  hostPhone: string;
  memberName: string;
  isActive: boolean;
  createdAt: string;
}

export interface CartItem {
  barcode: string;
  name: string;
  brand?: string;
  unit?: string;
  mrp: number;
  storePrice: number;
  weightGrams: number;
  quantity: number;
  emoji?: string;
  bgColor?: string;
  accentColor?: string;
  aisle?: string;
  gstPercent?: number;
  offerType?: OfferType;
  offerTag?: string;
  packageColorHex?: string;
  packageColorName?: string;
  cartSlot?: 1 | 2;
  addedBy?: string;
  dropVerifiedAt?: string;
  imageUrl?: string;
  priceSource?: PriceSource;
}

export interface ExitPassPayload {
  type: 'EXPRESSCART_EXIT_PASS';
  orderId: string;
  storeName: string;
  storeGstin?: string;
  timestamp: string;
  upiRef: string;
  paymentMethod?: string;
  customerName?: string;
  customerPhone?: string;
  customerTrustScore?: number;
  signature: string;
  totalPrice: number;
  totalMrp: number;
  totalSavings: number;
  promoSavings?: number;
  totalItemCount: number;
  cartWeightGrams: number;
  isFamilyOrder?: boolean;
  familySessionCode?: string;
  cart1ItemCount?: number;
  cart1WeightGrams?: number;
  cart2ItemCount?: number;
  cart2WeightGrams?: number;
  auditItems: CartItem[];
  allPaidItems?: CartItem[];
  securityFlags?: SecurityFlag[];
  actualPhysicalItemsInCart?: string[];
  exitVerified?: boolean;
  verifiedByStaffId?: string;
  verifiedAt?: string;
  requiresCounterCheckout?: boolean;
  verificationMode?: 'QR_GATE_SCAN' | 'PHYSICAL_COUNTER_BILL' | 'COUNTER_HANDOFF';
  counterStatus?: 'NONE' | 'SENT_TO_COUNTER' | 'CLEARED_PHYSICAL_BILL';
  physicalBillRef?: string;
  counterResolutionType?:
    | 'COUNTER_HANDOFF_PAID'
    | 'COUNTER_ADDON_PAID'
    | 'COUNTER_FULL_REBILL_REFUND';
  razorpayOrderId?: string;
  razorpayPaymentId?: string;
  paymentStatus?: 'PENDING' | 'PAID' | 'FAILED';
  razorpayRefundId?: string;
  refundStatus?: 'PROCESSED' | 'INITIATED' | 'FAILED' | 'NOT_APPLICABLE';
  refundAmount?: number;
  paymentEvents?: Array<{
    event: string;
    status: string;
    paymentId?: string;
    eventId?: string;
    description?: string;
    timestamp: string;
  }>;
}

export const COUNTER_CHECKOUT_TRUST_THRESHOLD = 40;

interface CartState {
  // Theme State. themeMode is the shopper's choice; isDarkMode is the resolved
  // result (kept up to date with the phone's setting when themeMode is 'system').
  themeMode: 'system' | 'light' | 'dark';
  setThemeMode: (mode: 'system' | 'light' | 'dark', systemIsDark?: boolean) => void;
  syncSystemTheme: (systemIsDark: boolean) => void;
  isDarkMode: boolean;
  toggleDarkMode: () => void;

  // Legal Consent State (DPDP Act 2023 & Store Exit Verification Terms)
  legalAccepted: boolean;
  legalAcceptedAt?: string;
  setLegalAccepted: (accepted: boolean) => void;

  // Backend Connectivity State
  backendConnected: boolean;

  // User Auth & Role State
  userProfile: UserProfile | null;
  sessionToken: string | null;
  isManager: boolean;
  requestShopperOtp: (phone: string) => Promise<{
    ok: boolean;
    deliveryMode?: string;
    pilotOtp?: string;
    error?: string;
  }>;
  loginWithOtp: (
    name: string,
    phone: string,
    otp: string
  ) => Promise<{ ok: boolean; error?: string }>;
  loginWithFirebaseToken: (
    name: string,
    idToken: string
  ) => Promise<{ ok: boolean; error?: string }>;
  loginWithMsg91Token: (
    name: string,
    accessToken: string,
    phone?: string
  ) => Promise<{ ok: boolean; error?: string }>;
  loginAsStaff: (params: {
    employeeId: string;
    staffPin: string;
  }) => Promise<{ ok: boolean; error?: string }>;
  deleteMyAccount: () => Promise<{ ok: boolean; error?: string }>;
  logoutUser: () => void;
  /** Staff only: role and store from the last staff sign-in. */
  staffRole: StaffRoleName | null;
  staffBranchName: string | null;

  // Store & Entrance Offline Sync State
  activeStore: string;
  stores: StoreBranch[];
  storeDistancesKm: Record<string, number>;
  nearestStoreDistanceKm: number | null;
  isCheckedIn: boolean;
  catalogCache: CatalogItem[];
  lastCatalogSyncTime: string;
  isOfflineDeadZone: boolean;
  gpsAutoDetected: boolean;
  setActiveStore: (storeName: string, gpsAuto?: boolean) => void;
  setCheckedIn: (checkedIn: boolean) => void;
  syncStoreCatalogApi: (coords?: { lat: number; lng: number }) => Promise<{
    ok: boolean;
    matchedStore?: StoreBranch;
    distanceKm?: number;
    error?: string;
  }>;
  upsertCatalogProduct: (
    product: Partial<CatalogItem> & { barcode: string }
  ) => Promise<CatalogItem>;
  bulkImportCsvProducts: (
    products: Array<Partial<CatalogItem> & { barcode: string; name: string }>,
    replaceAll?: boolean
  ) => Promise<{
    ok: boolean;
    importedCount: number;
    skippedCount: number;
    error?: string;
  }>;
  deleteCatalogProduct: (
    barcode: string
  ) => Promise<{ ok: boolean; error?: string }>;
  upsertStoreBranch: (
    store: Partial<StoreBranch> & {
      name: string;
      city: string;
      latitude: number;
      longitude: number;
    }
  ) => Promise<{ ok: boolean; store?: StoreBranch; error?: string }>;
  syncRealIndiaCatalog: (
    replaceAll?: boolean
  ) => Promise<{ ok: boolean; importedCount: number; error?: string }>;
  lookupAndAddBarcodeLive: (barcode: string) => Promise<{
    ok: boolean;
    product?: CatalogItem;
    source?: string;
    error?: string;
  }>;
  toggleOfflineDeadZone: () => void;

  // Cart & Family Multi-Cart State
  items: CartItem[]; // Primary Cart #1
  familySecondaryItems: CartItem[]; // Family Cart #2
  activeCartSlot: 1 | 2;
  familySession: FamilySession | null;
  familyPaidExitPass: ExitPassPayload | null;
  lastScannedItem: CartItem | null;
  duplicateFamilyAlert: string | null;
  clearFamilyPaidExitPass: () => void;
  setActiveCartSlot: (slot: 1 | 2) => void;
  startFamilySession: (memberName?: string) => Promise<{
    ok: boolean;
    session?: FamilySession;
    error?: string;
  }>;
  joinFamilySession: (
    pinCode: string,
    memberName?: string
  ) => Promise<{ ok: boolean; session?: FamilySession; error?: string }>;
  syncFamilyRoomWithBackend: (pushActiveSlot?: boolean) => Promise<void>;
  leaveFamilySession: () => void;
  simulateFamilyMemberScan: (barcode?: string) => CartItem | null;
  clearDuplicateFamilyAlert: () => void;

  // Security & Anti-Theft "Cart Watch" State
  securityFlags: SecurityFlag[];
  unscannedDropAlert: boolean;
  swappedUnpaidBarcodesInBasket: string[];
  triggerUnscannedDropAlert: () => void;
  recordCartWatchFlag: (flag: Omit<SecurityFlag, 'id' | 'timestamp'>) => void;
  resolveUnscannedDropAlert: (scanBarcode?: string) => void;
  simulateBarcodeSwapAttempt: (
    scannedBarcode: string,
    droppedBarcode: string
  ) => SecurityFlag | null;
  clearSecurityFlags: () => void;

  // Standard Cart Operations
  addItemByBarcode: (barcode: string, targetSlot?: 1 | 2) => boolean;
  incrementItem: (barcode: string, targetSlot?: 1 | 2) => void;
  decrementItem: (barcode: string, targetSlot?: 1 | 2) => void;
  removeItem: (barcode: string, targetSlot?: 1 | 2) => void;
  clearCart: () => void;

  // Exit Pass, Order History & Staff Verification
  lastExitPass: ExitPassPayload | null;
  orderHistory: ExitPassPayload[];
  fetchOrderHistory: () => Promise<void>;
  markOrderExitVerified: (
    orderId: string,
    staffId?: string,
    options?: { overrideExpired?: boolean; overrideReason?: string; managerEmployeeId?: string; managerPin?: string }
  ) => Promise<{
    ok: boolean;
    code?: string;
    exitPass?: ExitPassPayload;
    error?: string;
  }>;
  sendOrderToCounter: (orderId: string, staffId?: string) => Promise<void>;
  verifyOrderWithPhysicalBill: (params: {
    orderId: string;
    physicalBillRef?: string;
    resolutionType?:
      | 'COUNTER_HANDOFF_PAID'
      | 'COUNTER_ADDON_PAID'
      | 'COUNTER_FULL_REBILL_REFUND';
    staffId?: string;
    managerEmployeeId?: string;
    managerPin?: string;
  }) => Promise<{ ok: boolean; code?: string; exitPass?: ExitPassPayload; error?: string }>;
  getAuditItems: () => CartItem[];
  getCombinedCartItems: () => CartItem[];
  generateExitPass: (
    paymentMethod?: string,
    options?: { requiresCounterCheckout?: boolean }
  ) => ExitPassPayload;
  recordVerifiedExitPass: (pass: ExitPassPayload) => void;
}

export function computeInternalCheckoutTrustDelta(
  securityFlags: SecurityFlag[],
  swappedUnpaidCount: number
): number {
  if (securityFlags.length === 0 && swappedUnpaidCount === 0) {
    return 2;
  }

  let delta = 0;
  securityFlags.forEach((flag) => {
    if (flag.type === 'BARCODE_SWAP_SUSPECTED') {
      delta -= 15;
    } else if (flag.type === 'UNSCANNED_DROP_DETECTED') {
      delta -= flag.resolved ? 2 : 10;
    }
  });
  delta -= swappedUnpaidCount * 10;
  return delta;
}

function buildCartItemFromCatalog(
  catalogItem: CatalogItem,
  quantity: number,
  cartSlot: 1 | 2,
  addedBy: string
): CartItem {
  return {
    barcode: catalogItem.barcode,
    name: catalogItem.name,
    brand: catalogItem.brand,
    unit: catalogItem.unit,
    mrp: catalogItem.mrp,
    storePrice: catalogItem.storePrice,
    weightGrams: catalogItem.weightGrams,
    emoji: catalogItem.emoji,
    bgColor: catalogItem.bgColor,
    accentColor: catalogItem.accentColor,
    aisle: catalogItem.aisle,
    gstPercent: catalogItem.gstPercent,
    offerType: catalogItem.offerType,
    offerTag: catalogItem.offerTag,
    packageColorHex: catalogItem.packageColorHex,
    packageColorName: catalogItem.packageColorName,
    cartSlot,
    addedBy,
    dropVerifiedAt: new Date().toLocaleTimeString(),
    imageUrl: catalogItem.imageUrl,
    priceSource: catalogItem.priceSource,
    quantity,
  };
}

export const useCartStore = create<CartState>()(
  persist(
    (set, get) => ({
      themeMode: 'system',
      setThemeMode: (mode, systemIsDark = false) =>
        set({ themeMode: mode, isDarkMode: mode === 'system' ? systemIsDark : mode === 'dark' }),
      syncSystemTheme: (systemIsDark) =>
        set((state) => (state.themeMode === 'system' && state.isDarkMode !== systemIsDark ? { isDarkMode: systemIsDark } : {})),
      isDarkMode: false,
      toggleDarkMode: () =>
        set((state) => ({ isDarkMode: !state.isDarkMode, themeMode: state.isDarkMode ? 'light' : 'dark' })),
      legalAccepted: true,
      legalAcceptedAt: undefined,
      setLegalAccepted: (accepted: boolean) => {
        const nowIso = accepted ? new Date().toISOString() : undefined;
        set({
          legalAccepted: accepted,
          legalAcceptedAt: nowIso,
        });
        if (accepted && get().sessionToken) {
          callAuthApi({
            method: 'POST',
            body: {
              action: 'record-consent',
              legalPolicyVersion: CURRENT_LEGAL_POLICY_VERSION,
            },
          });
        }
      },
      backendConnected: true,
      userProfile: null,
      sessionToken: null,
      isManager: false,

      requestShopperOtp: async (phone: string) => {
        const cleanPhone = phone.replace(/\D/g, '').slice(-10);
        if (cleanPhone.length !== 10) {
          return {
            ok: false,
            error: 'Please enter a valid 10-digit mobile number.',
          };
        }

        const res = await callAuthApi<{
          ok: boolean;
          deliveryMode?: string;
          pilotOtp?: string;
          error?: string;
        }>({
          method: 'POST',
          body: {
            action: 'send-otp',
            phone: cleanPhone,
          },
        });

        if (!res.ok || !res.data?.ok) {
          return {
            ok: false,
            error: res.error || 'Could not send OTP. Please try again.',
          };
        }

        set({ backendConnected: true });
        return {
          ok: true,
          deliveryMode: res.data.deliveryMode,
          pilotOtp: res.data.pilotOtp,
        };
      },

      loginWithOtp: async (name: string, phone: string, otp: string) => {
        const cleanPhone = phone.replace(/\D/g, '').slice(-10);
        const cleanOtp = otp.trim();
        if (cleanPhone.length !== 10) {
          return {
            ok: false,
            error: 'Please enter a valid 10-digit mobile number.',
          };
        }
        if (!/^\d{6}$/.test(cleanOtp)) {
          return {
            ok: false,
            error: 'Please enter the 6-digit OTP code.',
          };
        }

        const res = await callAuthApi<{
          ok: boolean;
          userProfile?: UserProfile;
          sessionToken?: string;
          error?: string;
        }>({
          method: 'POST',
          body: {
            action: 'verify-otp',
            name: name.trim() || 'Express Shopper',
            phone: cleanPhone,
            otp: cleanOtp,
            legalAcceptedAt: get().legalAcceptedAt || new Date().toISOString(),
            legalPolicyVersion: CURRENT_LEGAL_POLICY_VERSION,
          },
        });

        if (!res.ok || !res.data?.ok || !res.data.userProfile || !res.data.sessionToken) {
          return {
            ok: false,
            error: res.error || 'OTP verification failed.',
          };
        }

        setApiAuthToken(res.data.sessionToken);
        set({
          userProfile: { ...res.data.userProfile, role: 'SHOPPER' },
          sessionToken: res.data.sessionToken,
          isManager: false,
          backendConnected: true,
        });
        return { ok: true };
      },

      loginWithFirebaseToken: async (name: string, idToken: string) => {
        if (!idToken) {
          return { ok: false, error: 'Missing Firebase verification token.' };
        }

        const res = await callAuthApi<{
          ok: boolean;
          userProfile?: UserProfile;
          sessionToken?: string;
          error?: string;
        }>({
          method: 'POST',
          body: {
            action: 'firebase-login',
            name: name.trim() || 'Express Shopper',
            idToken,
            legalAcceptedAt: get().legalAcceptedAt || new Date().toISOString(),
            legalPolicyVersion: CURRENT_LEGAL_POLICY_VERSION,
          },
        });

        if (!res.ok || !res.data?.ok || !res.data.userProfile || !res.data.sessionToken) {
          return {
            ok: false,
            error: res.error || 'Could not complete Firebase phone sign in.',
          };
        }

        setApiAuthToken(res.data.sessionToken);
        set({
          userProfile: { ...res.data.userProfile, role: 'SHOPPER' },
          sessionToken: res.data.sessionToken,
          isManager: false,
          backendConnected: true,
        });
        return { ok: true };
      },

      loginWithMsg91Token: async (
        name: string,
        accessToken: string,
        phone?: string
      ) => {
        if (!accessToken) {
          return { ok: false, error: 'Missing MSG91 verification token.' };
        }

        const res = await callAuthApi<{
          ok: boolean;
          userProfile?: UserProfile;
          sessionToken?: string;
          error?: string;
        }>({
          method: 'POST',
          body: {
            action: 'msg91-login',
            name: name.trim() || 'Express Shopper',
            phone,
            accessToken,
            legalAcceptedAt: get().legalAcceptedAt || new Date().toISOString(),
            legalPolicyVersion: CURRENT_LEGAL_POLICY_VERSION,
          },
        });

        if (!res.ok || !res.data?.ok || !res.data.userProfile || !res.data.sessionToken) {
          return {
            ok: false,
            error: res.error || 'Could not verify MSG91 OTP session.',
          };
        }

        setApiAuthToken(res.data.sessionToken);
        set({
          userProfile: { ...res.data.userProfile, role: 'SHOPPER' },
          sessionToken: res.data.sessionToken,
          isManager: false,
          backendConnected: true,
        });
        return { ok: true };
      },

      loginAsStaff: async ({ employeeId, staffPin }) => {
        const cleanEmp = employeeId.trim().toUpperCase();
        const cleanPin = staffPin.trim();

        if (!cleanEmp) {
          return { ok: false, error: 'Employee ID is required.' };
        }
        if (!/^\d{4,6}$/.test(cleanPin)) {
          return {
            ok: false,
            error: 'Enter your 4 to 6 digit Staff PIN.',
          };
        }

        const res = await callAuthApi<{
          ok: boolean;
          userProfile?: UserProfile;
          sessionToken?: string;
          isManager?: boolean;
          staff?: { role?: StaffRoleName; branchName?: string };
          error?: string;
        }>({
          method: 'POST',
          body: {
            action: 'staff-login',
            employeeId: cleanEmp,
            staffPin: cleanPin,
            legalAcceptedAt: get().legalAcceptedAt || new Date().toISOString(),
            legalPolicyVersion: CURRENT_LEGAL_POLICY_VERSION,
          },
        });

        if (!res.ok || !res.data?.ok || !res.data.userProfile || !res.data.sessionToken) {
          return {
            ok: false,
            error: res.error || 'Invalid Employee ID or Staff PIN.',
          };
        }

        setApiAuthToken(res.data.sessionToken);
        set({
          userProfile: { ...res.data.userProfile, role: 'STORE_STAFF' },
          sessionToken: res.data.sessionToken,
          isManager: Boolean(res.data.isManager),
          staffRole: res.data.staff?.role || (res.data.isManager ? 'BRANCH_MANAGER' : 'GUARD'),
          staffBranchName: res.data.staff?.branchName || null,
          backendConnected: true,
        });
        return { ok: true };
      },

      deleteMyAccount: async () => {
        const res = await callAuthApi<{ ok: boolean; deleted?: boolean }>({
          method: 'POST',
          body: { action: 'delete-account' },
        });
        if (!res.ok || !res.data?.ok) {
          return {
            ok: false,
            error: res.error || 'Could not delete your account right now.',
          };
        }
        setApiAuthToken(null);
        set({
          userProfile: null,
          sessionToken: null,
          isManager: false,
          items: [],
          familySecondaryItems: [],
          familySession: null,
          activeCartSlot: 1,
          lastExitPass: null,
          orderHistory: [],
        });
        return { ok: true };
      },

      staffRole: null,
      staffBranchName: null,

      logoutUser: () => {
        setApiAuthToken(null);
        set({
          userProfile: null,
          sessionToken: null,
          isManager: false,
          staffRole: null,
          staffBranchName: null,
          familySession: null,
          activeCartSlot: 1,
        });
      },

      activeStore: 'Reliance/DMart Express Pilot - Store #01',
      stores: PILOT_STORE_BRANCHES,
      storeDistancesKm: {},
      nearestStoreDistanceKm: null,
      isCheckedIn: true,
      catalogCache: STORE_CATALOG,
      lastCatalogSyncTime: new Date().toLocaleTimeString(),
      isOfflineDeadZone: false,
      gpsAutoDetected: false,

      setActiveStore: (storeName: string, gpsAuto = false) => {
        set({
          activeStore: storeName,
          gpsAutoDetected: gpsAuto,
          lastCatalogSyncTime: new Date().toLocaleTimeString(),
        });
        callBackendApi('/api/catalog', {
          method: 'GET',
          query: { store: storeName },
          isOfflineDeadZone: get().isOfflineDeadZone,
        }).then((res) => {
          if (res?.ok && Array.isArray(res.catalog)) {
            set((state) => ({
              catalogCache: res.catalog,
              stores:
                Array.isArray(res.allStores) && res.allStores.length > 0
                  ? res.allStores
                  : state.stores,
              backendConnected: true,
              lastCatalogSyncTime: new Date().toLocaleTimeString(),
            }));
          }
        });
      },

      setCheckedIn: (checkedIn: boolean) => set({ isCheckedIn: checkedIn }),

      syncStoreCatalogApi: async (coords?: { lat: number; lng: number }) => {
        const state = get();
        set({
          isCheckedIn: true,
          lastCatalogSyncTime: new Date().toLocaleTimeString(),
        });

        const res = await callBackendApiWithResult<{
          ok: boolean;
          store?: StoreBranch & { distanceKm?: number };
          matchedDistanceKm?: number;
          allStores?: Array<StoreBranch & { distanceKm?: number }>;
          catalog?: CatalogItem[];
        }>('/api/catalog', {
          method: 'GET',
          query: coords
            ? { lat: coords.lat, lng: coords.lng }
            : { store: state.activeStore },
          isOfflineDeadZone: state.isOfflineDeadZone,
        });

        if (res.ok && res.data?.ok && Array.isArray(res.data.catalog)) {
          const allStores =
            Array.isArray(res.data.allStores) && res.data.allStores.length > 0
              ? res.data.allStores
              : state.stores;

          const nextDistances: Record<string, number> = {
            ...state.storeDistancesKm,
          };
          if (coords) {
            for (const branch of allStores) {
              const dist =
                typeof (branch as any).distanceKm === 'number'
                  ? (branch as any).distanceKm
                  : Math.round(
                      haversineDistanceKm(
                        coords.lat,
                        coords.lng,
                        branch.latitude,
                        branch.longitude
                      ) * 100
                    ) / 100;
              nextDistances[branch.id] = dist;
            }
          }

          const matchedStore = res.data.store || allStores[0];
          const matchedDist =
            coords && matchedStore
              ? nextDistances[matchedStore.id] ?? res.data.matchedDistanceKm ?? null
              : state.nearestStoreDistanceKm;

          set({
            catalogCache: res.data.catalog,
            stores: allStores,
            storeDistancesKm: nextDistances,
            nearestStoreDistanceKm: matchedDist,
            activeStore: coords
              ? matchedStore?.name || state.activeStore
              : state.activeStore || matchedStore?.name || '',
            gpsAutoDetected: coords ? true : state.gpsAutoDetected,
            backendConnected: true,
            lastCatalogSyncTime: new Date().toLocaleTimeString(),
          });

          return {
            ok: true,
            matchedStore,
            distanceKm: matchedDist ?? undefined,
          };
        }

        return {
          ok: false,
          error: res.error || 'Could not sync store catalog.',
        };
      },

      upsertCatalogProduct: async (productInput) => {
        const state = get();
        const existing =
          state.catalogCache.find((p) => p.barcode === productInput.barcode) ||
          CATALOG_BY_BARCODE[productInput.barcode];

        const offerType: OfferType =
          (productInput.offerType as OfferType) || existing?.offerType || 'NONE';
        const offerTagMap: Record<OfferType, string | undefined> = {
          NONE: undefined,
          BOGO: 'Buy 1 Get 1 Free',
          BUY_2_EXTRA_10_OFF: 'Buy 2+ get extra 10% off',
          BUY_3_GET_15_OFF: 'Buy 3+ get 15% off',
        };

        const mrp = Math.max(1, Number(productInput.mrp ?? existing?.mrp ?? 100));
        const storePrice = Math.min(
          mrp,
          Math.max(1, Number(productInput.storePrice ?? existing?.storePrice ?? mrp))
        );
        const weightGrams = Math.max(
          1,
          Number(productInput.weightGrams ?? existing?.weightGrams ?? 250)
        );

        const newItem: CatalogItem = {
          barcode: productInput.barcode.trim(),
          name: (productInput.name || existing?.name || 'New Store Item').trim(),
          brand: (productInput.brand || existing?.brand || 'Store Brand').trim(),
          unit: (productInput.unit || existing?.unit || `${weightGrams} g`).trim(),
          category:
            productInput.category || existing?.category || 'Staples & Grains',
          mrp,
          storePrice,
          weightGrams,
          emoji:
            existing?.emoji ||
            (productInput.brand || productInput.name || 'SK')
              .replace(/[^a-zA-Z0-9]/g, '')
              .slice(0, 2)
              .toUpperCase(),
          bgColor: existing?.bgColor || '#F4F4F5',
          accentColor: existing?.accentColor || '#18181B',
          aisle: productInput.aisle || existing?.aisle || 'Aisle 01',
          gstPercent: Number(productInput.gstPercent ?? existing?.gstPercent ?? 12),
          offerType,
          offerTag: offerTagMap[offerType],
          packageColorHex:
            productInput.packageColorHex || existing?.packageColorHex || '#10B981',
          packageColorName:
            productInput.packageColorName ||
            existing?.packageColorName ||
            'Standard Pack',
          isQuickTest: existing?.isQuickTest ?? false,
          isHighValueAudit: storePrice >= 300,
        };

        const currentCatalog = state.catalogCache || STORE_CATALOG;
        const idx = currentCatalog.findIndex((i) => i.barcode === newItem.barcode);
        const updatedCatalog =
          idx > -1
            ? currentCatalog.map((i, k) => (k === idx ? newItem : i))
            : [newItem, ...currentCatalog];

        set({
          catalogCache: updatedCatalog,
          lastCatalogSyncTime: new Date().toLocaleTimeString(),
        });

        const res = await callBackendApi('/api/catalog', {
          method: 'POST',
          body: {
            action: 'upsert-product',
            product: newItem,
          },
          isOfflineDeadZone: state.isOfflineDeadZone,
        });

        if (res?.ok && Array.isArray(res.catalog)) {
          set({ catalogCache: res.catalog, backendConnected: true });
        }

        return newItem;
      },

      bulkImportCsvProducts: async (products, replaceAll = false) => {
        const state = get();
        const res = await callBackendApiWithResult<{
          ok: boolean;
          importedCount?: number;
          skippedCount?: number;
          catalog?: CatalogItem[];
        }>('/api/catalog', {
          method: 'POST',
          body: {
            action: 'bulk-upsert-products',
            products,
            replaceAll,
          },
          isOfflineDeadZone: state.isOfflineDeadZone,
        });

        if (!res.ok || !res.data?.ok) {
          return {
            ok: false,
            importedCount: 0,
            skippedCount: 0,
            error: res.error || 'Unable to import CSV catalog.',
          };
        }

        if (Array.isArray(res.data.catalog)) {
          set({
            catalogCache: res.data.catalog,
            backendConnected: true,
            lastCatalogSyncTime: new Date().toLocaleTimeString(),
          });
        }

        return {
          ok: true,
          importedCount: Number(res.data.importedCount) || products.length,
          skippedCount: Number(res.data.skippedCount) || 0,
        };
      },

      deleteCatalogProduct: async (barcode: string) => {
        const state = get();
        const res = await callBackendApiWithResult<{
          ok: boolean;
          catalog?: CatalogItem[];
        }>('/api/catalog', {
          method: 'POST',
          body: {
            action: 'delete-product',
            barcode,
          },
          isOfflineDeadZone: state.isOfflineDeadZone,
        });

        if (!res.ok || !res.data?.ok) {
          return {
            ok: false,
            error: res.error || 'Could not delete product.',
          };
        }

        if (Array.isArray(res.data.catalog)) {
          set({
            catalogCache: res.data.catalog,
            backendConnected: true,
            lastCatalogSyncTime: new Date().toLocaleTimeString(),
          });
        }

        return { ok: true };
      },

      upsertStoreBranch: async (store) => {
        const state = get();
        const res = await callBackendApiWithResult<{
          ok: boolean;
          store?: StoreBranch;
          allStores?: StoreBranch[];
        }>('/api/catalog', {
          method: 'POST',
          body: {
            action: 'upsert-store',
            store,
          },
          isOfflineDeadZone: state.isOfflineDeadZone,
        });

        if (!res.ok || !res.data?.ok) {
          return {
            ok: false,
            error: res.error || 'Could not save store branch.',
          };
        }

        if (Array.isArray(res.data.allStores)) {
          set({
            stores: res.data.allStores,
            backendConnected: true,
          });
        }

        return {
          ok: true,
          store: res.data.store,
        };
      },

      syncRealIndiaCatalog: async (replaceAll = false) => {
        const state = get();
        const res = await callBackendApi('/api/catalog', {
          method: 'POST',
          body: {
            action: 'sync-open-india-catalog',
            replaceAll: Boolean(replaceAll),
          },
          isOfflineDeadZone: state.isOfflineDeadZone,
        });

        if (!res?.ok) {
          return {
            ok: false,
            importedCount: 0,
            error: res?.error || 'Unable to sync live India retail catalog',
          };
        }

        if (Array.isArray(res.catalog)) {
          set({
            catalogCache: res.catalog,
            backendConnected: true,
            lastCatalogSyncTime: new Date().toLocaleTimeString(),
          });
        }

        return {
          ok: true,
          importedCount: Number(res.importedCount) || 0,
        };
      },

      lookupAndAddBarcodeLive: async (barcode: string) => {
        const cleanCode = String(barcode || '').trim();
        if (!cleanCode) {
          return { ok: false, error: 'Invalid barcode.' };
        }

        const state = get();
        const cachedItem = state.catalogCache.find((p) => p.barcode === cleanCode);
        const hasVerifiedCachedPrice =
          Boolean(cachedItem?.priceSource) &&
          cachedItem?.priceSource !== 'ESTIMATED';

        if (hasVerifiedCachedPrice && get().addItemByBarcode(cleanCode)) {
          return {
            ok: true,
            product: cachedItem,
            source: cachedItem?.priceSource || 'LOCAL_CACHE',
          };
        }

        if (state.isOfflineDeadZone) {
          if (get().addItemByBarcode(cleanCode)) {
            return { ok: true, product: cachedItem, source: 'LOCAL_CACHE' };
          }
          return {
            ok: false,
            error: `Offline — barcode ${cleanCode} is not in local store cache.`,
          };
        }

        const res = await callBackendApiWithResult<{
          ok: boolean;
          found?: boolean;
          source?: string;
          product?: CatalogItem;
          error?: string;
        }>('/api/catalog', {
          method: 'GET',
          // The store decides the price: send it so the server uses that store's list
          query: state.activeStore ? { barcode: cleanCode, store: state.activeStore } : { barcode: cleanCode },
          isOfflineDeadZone: state.isOfflineDeadZone,
        });

        if (!res.ok || !res.data?.ok || !res.data.product) {
          if (cachedItem && get().addItemByBarcode(cleanCode)) {
            return {
              ok: true,
              product: cachedItem,
              source: cachedItem.priceSource || 'LOCAL_CACHE',
            };
          }
          return {
            ok: false,
            error:
              res.error ||
              res.data?.error ||
              `Barcode ${cleanCode} not found in store catalog.`,
          };
        }

        const liveProduct = res.data.product;
        set((prev) => ({
          catalogCache: [
            liveProduct,
            ...prev.catalogCache.filter((p) => p.barcode !== liveProduct.barcode),
          ],
          backendConnected: true,
        }));
        get().addItemByBarcode(liveProduct.barcode);

        return {
          ok: true,
          product: liveProduct,
          source: res.data.source || liveProduct.priceSource || 'OPEN_FACTS_LIVE',
        };
      },

      toggleOfflineDeadZone: () =>
        set((state) => ({ isOfflineDeadZone: !state.isOfflineDeadZone })),

      items: [],
      familySecondaryItems: [],
      activeCartSlot: 1,
      familySession: null,
      lastScannedItem: null,
      duplicateFamilyAlert: null,

      setActiveCartSlot: (slot: 1 | 2) => set({ activeCartSlot: slot }),

      startFamilySession: async (memberName = 'Family Cart #2') => {
        const state = get();
        const profile = state.userProfile;
        if (state.isOfflineDeadZone) {
          return {
            ok: false,
            error: 'Connect to the network to create a shared family PIN.',
          };
        }
        const res = await callBackendApiWithResult<{
          ok: boolean;
          room?: { session: FamilySession };
        }>('/api/family', {
          method: 'POST',
          body: {
            action: 'create',
            hostName: profile?.name || 'Primary Shopper (Cart #1)',
            hostPhone: profile?.phone || '9820411290',
            memberName,
            cart1Items: state.items,
            cart2Items: state.familySecondaryItems,
          },
          isOfflineDeadZone: state.isOfflineDeadZone,
        });

        if (!res.ok || !res.data?.ok || !res.data.room?.session) {
          return {
            ok: false,
            error: res.error || 'Could not create family room. Try again.',
          };
        }

        const session = res.data.room.session;
        set({
          familySession: session,
          familyPaidExitPass: null,
          activeCartSlot: 1,
          backendConnected: true,
        });
        return { ok: true, session };
      },

      joinFamilySession: async (
        pinCode: string,
        memberName = 'Family Member (Cart #2)'
      ) => {
        const state = get();
        const profile = state.userProfile;
        const cleanPin = pinCode.replace(/\D/g, '').slice(0, 4);
        if (!/^\d{4}$/.test(cleanPin)) {
          return { ok: false, error: 'Enter a valid 4-digit PIN.' };
        }
        if (state.isOfflineDeadZone) {
          return {
            ok: false,
            error: 'Connect to the network to join a family cart.',
          };
        }

        const res = await callBackendApiWithResult<{
          ok: boolean;
          room?: {
            session: FamilySession;
            cart1Items?: CartItem[];
            cart2Items?: CartItem[];
          };
        }>('/api/family', {
          method: 'POST',
          body: {
            action: 'join',
            pinCode: cleanPin,
            memberName: profile?.name || memberName,
          },
          isOfflineDeadZone: state.isOfflineDeadZone,
        });

        if (!res.ok || !res.data?.ok || !res.data.room?.session) {
          return {
            ok: false,
            error:
              res.error ||
              'Invalid or expired 4-digit Family PIN. Check the PIN and try again.',
          };
        }

        const room = res.data.room;
        set({
          familySession: room.session,
          familyPaidExitPass: null,
          activeCartSlot: 2,
          items: Array.isArray(room.cart1Items) ? room.cart1Items : [],
          familySecondaryItems: Array.isArray(room.cart2Items)
            ? room.cart2Items
            : [],
          backendConnected: true,
        });

        return { ok: true, session: room.session };
      },

      familyPaidExitPass: null,
      clearFamilyPaidExitPass: () => set({ familyPaidExitPass: null }),

      syncFamilyRoomWithBackend: async (pushActiveSlot = false) => {
        const state = get();
        if (!state.familySession?.pinCode || state.isOfflineDeadZone) return;

        if (pushActiveSlot) {
          const slot = state.activeCartSlot || 1;
          const res = await callBackendApiWithResult<{
            ok: boolean;
            alreadyPaid?: boolean;
            room?: {
              session: FamilySession;
              cart1Items?: CartItem[];
              cart2Items?: CartItem[];
              paidExitPass?: ExitPassPayload;
            };
          }>('/api/family', {
            method: 'POST',
            body: {
              action: 'sync',
              pinCode: state.familySession.pinCode,
              activeSlot: slot,
              cart1Items: slot === 1 ? state.items : undefined,
              cart2Items: slot === 2 ? state.familySecondaryItems : undefined,
            },
            isOfflineDeadZone: state.isOfflineDeadZone,
          });
          if (res.status === 404) {
            set({ familySession: null, activeCartSlot: 1 });
            return;
          }
          if (res.ok && res.data?.room) {
            const room = res.data.room;
            if (room.paidExitPass) {
              get().recordVerifiedExitPass(room.paidExitPass);
              set({
                familySession: room.session,
                familyPaidExitPass: room.paidExitPass,
                items: [],
                familySecondaryItems: [],
                backendConnected: true,
              });
              return;
            }
            set({
              familySession: room.session,
              ...(slot === 1
                ? {
                    familySecondaryItems: Array.isArray(room.cart2Items)
                      ? room.cart2Items
                      : state.familySecondaryItems,
                  }
                : {
                    items: Array.isArray(room.cart1Items)
                      ? room.cart1Items
                      : state.items,
                  }),
              backendConnected: true,
            });
          }
          return;
        }

        const pullRes = await callBackendApiWithResult<{
          ok: boolean;
          room?: {
            session: FamilySession;
            cart1Items?: CartItem[];
            cart2Items?: CartItem[];
            paidExitPass?: ExitPassPayload;
          };
        }>('/api/family', {
          method: 'GET',
          query: { pinCode: state.familySession.pinCode },
          isOfflineDeadZone: state.isOfflineDeadZone,
        });

        if (pullRes.status === 404) {
          set({ familySession: null, activeCartSlot: 1 });
          return;
        }
        if (pullRes.ok && pullRes.data?.room) {
          const room = pullRes.data.room;
          if (room.paidExitPass) {
            get().recordVerifiedExitPass(room.paidExitPass);
            set({
              familySession: room.session,
              familyPaidExitPass: room.paidExitPass,
              items: [],
              familySecondaryItems: [],
              backendConnected: true,
            });
            return;
          }
          const slot = get().activeCartSlot || 1;
          set({
            familySession: room.session,
            ...(slot === 1
              ? {
                  familySecondaryItems: Array.isArray(room.cart2Items)
                    ? room.cart2Items
                    : get().familySecondaryItems,
                }
              : {
                  items: Array.isArray(room.cart1Items)
                    ? room.cart1Items
                    : get().items,
                }),
            backendConnected: true,
          });
        }
      },

      leaveFamilySession: () => {
        const state = get();
        const isCurrentFamilySessionPaid =
          Boolean(state.familyPaidExitPass) ||
          (state.lastExitPass?.paymentStatus === 'PAID' &&
            Boolean(state.familySession?.sessionId) &&
            state.lastExitPass?.familySessionCode ===
              state.familySession?.sessionId);
        if (
          state.familySession?.pinCode &&
          state.activeCartSlot === 1 &&
          !isCurrentFamilySessionPaid &&
          !state.isOfflineDeadZone
        ) {
          callBackendApi('/api/family', {
            method: 'POST',
            body: {
              action: 'close',
              pinCode: state.familySession.pinCode,
            },
          });
        }
        set({
          familySession: null,
          familyPaidExitPass: null,
          activeCartSlot: 1,
          familySecondaryItems: [],
          duplicateFamilyAlert: null,
        });
      },

      clearDuplicateFamilyAlert: () => set({ duplicateFamilyAlert: null }),

      simulateFamilyMemberScan: (barcode?: string): CartItem | null => {
        const state = get();
        if (!state.familySession?.isActive) {
          return null;
        }
        const liveBarcodes = state.catalogCache.map((p) => p.barcode);
        const chosenBarcode =
          barcode ||
          (liveBarcodes.length > 0
            ? liveBarcodes[Math.floor(Math.random() * liveBarcodes.length)]
            : undefined);
        if (!chosenBarcode) return null;
        get().addItemByBarcode(chosenBarcode, 2);
        return get().lastScannedItem;
      },

      securityFlags: [],
      unscannedDropAlert: false,
      swappedUnpaidBarcodesInBasket: [],

      triggerUnscannedDropAlert: () => {
        const flag: SecurityFlag = {
          id: `SEC-${Date.now().toString().slice(-5)}`,
          type: 'UNSCANNED_DROP_DETECTED',
          timestamp: new Date().toLocaleTimeString(),
          resolved: false,
          note: '1 FPS Basket-Watch detected an object entering the cart while rolling without a barcode scan.',
        };
        set((state) => ({
          unscannedDropAlert: true,
          securityFlags: [flag, ...state.securityFlags],
        }));
      },

      recordCartWatchFlag: (flagInput) => {
        const now = Date.now();
        const state = get();
        const duplicate = state.securityFlags.find(
          (f) =>
            !f.resolved &&
            f.type === flagInput.type &&
            (f.scannedBarcode || '') === (flagInput.scannedBarcode || '') &&
            f.id.startsWith('CV-') &&
            now - Number(f.id.split('-')[1] || 0) < 15000
        );
        if (duplicate) return;

        const flag: SecurityFlag = {
          ...flagInput,
          id: `CV-${now}`,
          timestamp: new Date().toLocaleTimeString(),
        };
        set((prev) => ({
          unscannedDropAlert:
            flagInput.type === 'UNSCANNED_DROP_DETECTED'
              ? true
              : prev.unscannedDropAlert,
          securityFlags: [flag, ...prev.securityFlags.slice(0, 19)],
        }));
      },

      resolveUnscannedDropAlert: (scanBarcode?: string) => {
        if (scanBarcode) {
          get().addItemByBarcode(scanBarcode);
        }
        set((state) => ({
          unscannedDropAlert: false,
          securityFlags: state.securityFlags.map((f) =>
            f.type === 'UNSCANNED_DROP_DETECTED' ? { ...f, resolved: true } : f
          ),
        }));
      },

      simulateBarcodeSwapAttempt: (
        scannedBarcode: string,
        droppedBarcode: string
      ): SecurityFlag | null => {
        const state = get();
        const scannedCat =
          state.catalogCache.find((i) => i.barcode === scannedBarcode) ||
          CATALOG_BY_BARCODE[scannedBarcode];
        const droppedCat =
          state.catalogCache.find((i) => i.barcode === droppedBarcode) ||
          CATALOG_BY_BARCODE[droppedBarcode];
        if (!scannedCat || !droppedCat) return null;

        get().addItemByBarcode(scannedBarcode);

        const flag: SecurityFlag = {
          id: `SWAP-${Date.now().toString().slice(-5)}`,
          type: 'BARCODE_SWAP_SUSPECTED',
          timestamp: new Date().toLocaleTimeString(),
          scannedBarcode: scannedCat.barcode,
          scannedName: scannedCat.name,
          scannedPrice: scannedCat.storePrice,
          suspectedActualBarcode: droppedCat.barcode,
          suspectedActualName: droppedCat.name,
          suspectedActualPrice: droppedCat.storePrice,
          expectedColor: `${scannedCat.packageColorName} (${scannedCat.packageColorHex})`,
          detectedColor: `${droppedCat.packageColorName} (${droppedCat.packageColorHex})`,
          resolved: false,
          note: `Scanned ${scannedCat.name} (₹${scannedCat.storePrice}, ${scannedCat.weightGrams}g) but camera drop-frame matched ${droppedCat.packageColorName} (${droppedCat.name}, ₹${droppedCat.storePrice}).`,
        };

        set((s) => ({
          securityFlags: [flag, ...s.securityFlags],
          swappedUnpaidBarcodesInBasket: [
            ...new Set([...s.swappedUnpaidBarcodesInBasket, droppedCat.barcode]),
          ],
        }));

        return flag;
      },

      clearSecurityFlags: () =>
        set({
          securityFlags: [],
          unscannedDropAlert: false,
          swappedUnpaidBarcodesInBasket: [],
        }),

      addItemByBarcode: (barcode: string, explicitSlot?: 1 | 2): boolean => {
        const cleanCode = barcode.trim();
        const state = get();
        const catalogItem =
          state.catalogCache.find((i) => i.barcode === cleanCode) ||
          CATALOG_BY_BARCODE[cleanCode];
        if (!catalogItem) {
          return false;
        }

        const slot = explicitSlot || state.activeCartSlot || 1;
        const addedBy =
          slot === 2
            ? state.familySession?.memberName || 'Family Cart #2'
            : state.userProfile?.name || 'Cart #1 (You)';

        let duplicateMsg: string | null = null;
        if (state.familySession?.isActive) {
          const otherCart = slot === 1 ? state.familySecondaryItems : state.items;
          const matchInOther = otherCart.find((i) => i.barcode === cleanCode);
          if (matchInOther) {
            duplicateMsg = `Heads up: ${matchInOther.quantity}x ${catalogItem.name} is already in Cart #${
              slot === 1 ? '2' : '1'
            } (${matchInOther.addedBy || 'Family Member'}).`;
          }
        }

        const targetList = slot === 1 ? state.items : state.familySecondaryItems;
        const existingIndex = targetList.findIndex((i) => i.barcode === cleanCode);

        let updatedList: CartItem[];
        let updatedItem: CartItem;

        if (existingIndex > -1) {
          updatedList = targetList.map((item, idx) => {
            if (idx === existingIndex) {
              updatedItem = buildCartItemFromCatalog(
                catalogItem,
                item.quantity + 1,
                slot,
                addedBy
              );
              return updatedItem;
            }
            return item;
          });
        } else {
          updatedItem = buildCartItemFromCatalog(catalogItem, 1, slot, addedBy);
          updatedList = [updatedItem, ...targetList];
        }

        if (slot === 1) {
          set((prev) => ({
            items: updatedList,
            lastScannedItem: updatedItem!,
            duplicateFamilyAlert: duplicateMsg,
            unscannedDropAlert: false,
            securityFlags: prev.unscannedDropAlert
              ? prev.securityFlags.map((f) =>
                  f.type === 'UNSCANNED_DROP_DETECTED'
                    ? { ...f, resolved: true }
                    : f
                )
              : prev.securityFlags,
          }));
        } else {
          set((prev) => ({
            familySecondaryItems: updatedList,
            lastScannedItem: updatedItem!,
            duplicateFamilyAlert: duplicateMsg,
            unscannedDropAlert: false,
            securityFlags: prev.unscannedDropAlert
              ? prev.securityFlags.map((f) =>
                  f.type === 'UNSCANNED_DROP_DETECTED'
                    ? { ...f, resolved: true }
                    : f
                )
              : prev.securityFlags,
          }));
        }

        if (get().familySession?.isActive) {
          get().syncFamilyRoomWithBackend(true);
        }

        return true;
      },

      incrementItem: (barcode: string, explicitSlot?: 1 | 2) => {
        const slot = explicitSlot || get().activeCartSlot || 1;
        if (slot === 1) {
          set((state) => ({
            items: state.items.map((item) =>
              item.barcode === barcode
                ? { ...item, quantity: item.quantity + 1 }
                : item
            ),
          }));
        } else {
          set((state) => ({
            familySecondaryItems: state.familySecondaryItems.map((item) =>
              item.barcode === barcode
                ? { ...item, quantity: item.quantity + 1 }
                : item
            ),
          }));
        }
        if (get().familySession?.isActive) {
          get().syncFamilyRoomWithBackend(true);
        }
      },

      decrementItem: (barcode: string, explicitSlot?: 1 | 2) => {
        const slot = explicitSlot || get().activeCartSlot || 1;
        if (slot === 1) {
          set((state) => ({
            items: state.items
              .map((item) =>
                item.barcode === barcode
                  ? { ...item, quantity: item.quantity - 1 }
                  : item
              )
              .filter((item) => item.quantity > 0),
          }));
        } else {
          set((state) => ({
            familySecondaryItems: state.familySecondaryItems
              .map((item) =>
                item.barcode === barcode
                  ? { ...item, quantity: item.quantity - 1 }
                  : item
              )
              .filter((item) => item.quantity > 0),
          }));
        }
        if (get().familySession?.isActive) {
          get().syncFamilyRoomWithBackend(true);
        }
      },

      removeItem: (barcode: string, explicitSlot?: 1 | 2) => {
        const slot = explicitSlot || get().activeCartSlot || 1;
        if (slot === 1) {
          set((state) => ({
            items: state.items.filter((item) => item.barcode !== barcode),
          }));
        } else {
          set((state) => ({
            familySecondaryItems: state.familySecondaryItems.filter(
              (item) => item.barcode !== barcode
            ),
          }));
        }
        if (get().familySession?.isActive) {
          get().syncFamilyRoomWithBackend(true);
        }
      },

      clearCart: () => {
        set({
          items: [],
          familySecondaryItems: [],
          familyPaidExitPass: null,
          lastScannedItem: null,
          duplicateFamilyAlert: null,
          securityFlags: [],
          unscannedDropAlert: false,
          swappedUnpaidBarcodesInBasket: [],
        });
      },

      lastExitPass: null,
      orderHistory: [],

      fetchOrderHistory: async () => {
        const state = get();
        if (!state.sessionToken || !state.userProfile) return;
        const phone = state.userProfile.phone;
        const res = await callBackendApi('/api/orders', {
          method: 'GET',
          query:
            state.userProfile.role === 'STORE_STAFF'
              ? {}
              : phone
              ? { phone }
              : {},
          isOfflineDeadZone: state.isOfflineDeadZone,
        });
        if (res?.ok && Array.isArray(res.orders)) {
          set({
            orderHistory: res.orders,
            backendConnected: true,
          });
        }
      },

      markOrderExitVerified: async (
        orderId: string,
        staffId = '',
        options?: { overrideExpired?: boolean; overrideReason?: string; managerEmployeeId?: string; managerPin?: string }
      ) => {
        const res = await callBackendApiWithResult<{
          ok: boolean;
          code?: string;
          exitPass?: ExitPassPayload;
        }>('/api/orders', {
          method: 'POST',
          body: {
            action: 'approve-exit',
            orderId,
            staffId,
            overrideExpired: Boolean(options?.overrideExpired),
            overrideReason: options?.overrideReason,
            managerEmployeeId: options?.managerEmployeeId,
            managerPin: options?.managerPin,
          },
          isOfflineDeadZone: get().isOfflineDeadZone,
        });

        if (res.data?.exitPass) {
          const authoritativePass = res.data.exitPass;
          set((state) => ({
            lastExitPass:
              state.lastExitPass?.orderId === orderId
                ? authoritativePass
                : state.lastExitPass,
            orderHistory: (state.orderHistory || []).map((o) =>
              o.orderId === orderId ? authoritativePass : o
            ),
            backendConnected: true,
          }));
        }

        if (!res.ok || !res.data?.ok || !res.data.exitPass) {
          return {
            ok: false,
            code: res.data?.code,
            exitPass: res.data?.exitPass,
            error: res.error || 'Could not approve exit pass.',
          };
        }

        return { ok: true, exitPass: res.data.exitPass };
      },

      sendOrderToCounter: async (orderId: string, staffId = '') => {
        set((state) => ({
          lastExitPass:
            state.lastExitPass?.orderId === orderId
              ? {
                  ...state.lastExitPass,
                  requiresCounterCheckout: true,
                  verificationMode: 'COUNTER_HANDOFF',
                  counterStatus: 'SENT_TO_COUNTER',
                }
              : state.lastExitPass,
          orderHistory: (state.orderHistory || []).map((o) =>
            o.orderId === orderId
              ? {
                  ...o,
                  requiresCounterCheckout: true,
                  verificationMode: 'COUNTER_HANDOFF',
                  counterStatus: 'SENT_TO_COUNTER',
                }
              : o
          ),
        }));

        const res = await callBackendApi('/api/orders', {
          method: 'POST',
          body: {
            action: 'send-to-counter',
            orderId,
            staffId,
          },
          isOfflineDeadZone: get().isOfflineDeadZone,
        });
        if (res?.ok && res.exitPass) {
          set((state) => ({
            lastExitPass:
              state.lastExitPass?.orderId === orderId
                ? res.exitPass
                : state.lastExitPass,
            orderHistory: (state.orderHistory || []).map((o) =>
              o.orderId === orderId ? res.exitPass : o
            ),
            backendConnected: true,
          }));
        }
      },

      verifyOrderWithPhysicalBill: async ({
        orderId,
        physicalBillRef,
        resolutionType = 'COUNTER_HANDOFF_PAID',
        staffId = '',
        managerEmployeeId,
        managerPin,
      }) => {
        const cleanBillRef =
          physicalBillRef?.trim() || `POS-${Date.now().toString().slice(-4)}`;

        const res = await callBackendApiWithResult<{
          ok: boolean;
          code?: string;
          exitPass?: ExitPassPayload;
        }>('/api/orders', {
          method: 'POST',
          body: {
            action: 'verify-physical-bill',
            orderId,
            physicalBillRef: cleanBillRef,
            resolutionType,
            staffId,
            managerEmployeeId,
            managerPin,
          },
          isOfflineDeadZone: get().isOfflineDeadZone,
        });

        if (!res.ok || !res.data?.ok || !res.data.exitPass) {
          return {
            ok: false,
            code: res.data?.code,
            error: res.error || 'Could not clear order with physical bill.',
          };
        }

        const updatedPass = res.data.exitPass;
        set((state) => ({
          lastExitPass:
            state.lastExitPass?.orderId === orderId
              ? updatedPass
              : state.lastExitPass,
          orderHistory: (state.orderHistory || []).map((o) =>
            o.orderId === orderId ? updatedPass : o
          ),
          backendConnected: true,
        }));

        return { ok: true, exitPass: updatedPass };
      },

      getCombinedCartItems: (): CartItem[] => {
        const state = get();
        const combinedMap: Record<string, CartItem> = {};
        [...state.items, ...state.familySecondaryItems].forEach((item) => {
          if (combinedMap[item.barcode]) {
            combinedMap[item.barcode] = {
              ...combinedMap[item.barcode],
              quantity: combinedMap[item.barcode].quantity + item.quantity,
            };
          } else {
            combinedMap[item.barcode] = { ...item };
          }
        });
        return Object.values(combinedMap);
      },

      getAuditItems: (): CartItem[] => {
        const state = get();
        const currentItems = state.getCombinedCartItems();
        if (currentItems.length === 0) return [];

        const trustScore = state.userProfile?.trustScore ?? 95;
        const hasUnresolvedFlag = state.securityFlags.some((f) => !f.resolved);
        let auditLimit = 3;
        if (hasUnresolvedFlag || trustScore < 70) {
          auditLimit = 5;
        } else if (trustScore >= 90 && state.securityFlags.length === 0) {
          auditLimit = 2;
        }

        const sortedByPrice = [...currentItems].sort((a, b) => {
          if (b.storePrice !== a.storePrice) {
            return b.storePrice - a.storePrice;
          }
          return b.storePrice * b.quantity - a.storePrice * a.quantity;
        });

        if (sortedByPrice.length <= auditLimit) {
          return sortedByPrice;
        }

        const topFixed = sortedByPrice.slice(0, auditLimit - 1);
        const remaining = sortedByPrice.slice(auditLimit - 1);
        const randomIndex = Math.floor(Math.random() * remaining.length);
        const randomPick = remaining[randomIndex];

        return [...topFixed, randomPick];
      },

      generateExitPass: (
        paymentMethod = 'UPI Instant',
        options?: { requiresCounterCheckout?: boolean }
      ): ExitPassPayload => {
        const state = get();
        const combinedItems = state.getCombinedCartItems();

        const cart1ItemCount = state.items.reduce((sum, i) => sum + i.quantity, 0);
        const cart1WeightGrams = state.items.reduce(
          (sum, i) => sum + i.weightGrams * i.quantity,
          0
        );
        const cart2ItemCount = state.familySecondaryItems.reduce(
          (sum, i) => sum + i.quantity,
          0
        );
        const cart2WeightGrams = state.familySecondaryItems.reduce(
          (sum, i) => sum + i.weightGrams * i.quantity,
          0
        );

        const totalItemCount = cart1ItemCount + cart2ItemCount;
        const rawStoreTotal = combinedItems.reduce(
          (sum, i) => sum + i.storePrice * i.quantity,
          0
        );
        const totalMrp = combinedItems.reduce(
          (sum, i) => sum + i.mrp * i.quantity,
          0
        );
        const promoSavings = combinedItems.reduce((sum, i) => {
          const cat =
            state.catalogCache.find((c) => c.barcode === i.barcode) ||
            CATALOG_BY_BARCODE[i.barcode];
          const { promoDiscount } = calculateOfflinePromoDiscount(
            { storePrice: i.storePrice, offerType: i.offerType || cat?.offerType },
            i.quantity
          );
          return sum + promoDiscount;
        }, 0);

        const totalPrice = Math.max(0, rawStoreTotal - promoSavings);
        const totalSavings = totalMrp - totalPrice;
        const cartWeightGrams = cart1WeightGrams + cart2WeightGrams;

        const trustDelta = computeInternalCheckoutTrustDelta(
          state.securityFlags,
          state.swappedUnpaidBarcodesInBasket.length
        );
        const updatedTrustScore = Math.max(
          0,
          Math.min(100, (state.userProfile?.trustScore ?? 95) + trustDelta)
        );
        if (state.userProfile) {
          set({
            userProfile: {
              ...state.userProfile,
              trustScore: updatedTrustScore,
            },
          });
        }

        const forceCounter = true;
        const resolvedPaymentMethod =
          options?.requiresCounterCheckout === false
            ? paymentMethod
            : 'Pay at Counter';

        const auditItems = get().getAuditItems();

        const randomSuffix = Math.floor(100000 + Math.random() * 900000);
        const orderId = `EXP-IN-${randomSuffix}`;
        const upiRef = `${resolvedPaymentMethod
          .replace(/\s+/g, '')
          .toUpperCase()}-${Date.now().toString().slice(-6)}`;
        const timestamp = new Date().toISOString();

        const signature = `SIG-${orderId}-${totalPrice}-${totalItemCount}-${cartWeightGrams}`;

        const actualPhysicalItemsInCart = [
          ...combinedItems.map((i) => i.barcode),
          ...state.swappedUnpaidBarcodesInBasket,
        ];

        const payload: ExitPassPayload = {
          type: 'EXPRESSCART_EXIT_PASS',
          orderId,
          storeName: state.activeStore,
          timestamp,
          upiRef,
          paymentMethod: resolvedPaymentMethod,
          customerName: state.userProfile?.name || 'Verified Shopper',
          customerPhone: state.userProfile?.phone || '9820411290',
          customerTrustScore: updatedTrustScore,
          signature,
          totalPrice,
          totalMrp,
          totalSavings,
          promoSavings,
          totalItemCount,
          cartWeightGrams,
          isFamilyOrder: !!state.familySession?.isActive && cart2ItemCount > 0,
          familySessionCode: state.familySession?.sessionId,
          cart1ItemCount,
          cart1WeightGrams,
          cart2ItemCount,
          cart2WeightGrams,
          auditItems,
          allPaidItems: combinedItems,
          securityFlags: state.securityFlags,
          actualPhysicalItemsInCart,
          exitVerified: false,
          requiresCounterCheckout: forceCounter,
          verificationMode: forceCounter ? 'COUNTER_HANDOFF' : 'QR_GATE_SCAN',
          counterStatus: forceCounter ? 'SENT_TO_COUNTER' : 'NONE',
        };

        set((prev) => ({
          lastExitPass: payload,
          orderHistory: [payload, ...(prev.orderHistory || []).slice(0, 19)],
        }));

        callBackendApi('/api/orders', {
          method: 'POST',
          body: {
            action: 'checkout',
            storeName: state.activeStore,
            paymentMethod: resolvedPaymentMethod,
            requiresCounterCheckout: forceCounter,
            customerName: payload.customerName,
            customerPhone: payload.customerPhone,
            cart1Items: state.items,
            cart2Items: state.familySecondaryItems,
            isFamilyOrder: payload.isFamilyOrder,
            familySessionCode: payload.familySessionCode,
            securityFlags: state.securityFlags,
            swappedUnpaidBarcodesInBasket: state.swappedUnpaidBarcodesInBasket,
          },
          isOfflineDeadZone: state.isOfflineDeadZone,
        }).then((res) => {
          if (res?.ok && res.exitPass) {
            set((prev) => ({
              lastExitPass: res.exitPass,
              orderHistory: [
                res.exitPass,
                ...(prev.orderHistory || []).filter(
                  (o) => o.orderId !== payload.orderId
                ),
              ].slice(0, 20),
              userProfile: prev.userProfile
                ? {
                    ...prev.userProfile,
                    trustScore:
                      res.exitPass.customerTrustScore ??
                      prev.userProfile.trustScore,
                  }
                : prev.userProfile,
              backendConnected: true,
            }));
          }
        });

        return payload;
      },

      recordVerifiedExitPass: (pass: ExitPassPayload) => {
        set((prev) => ({
          lastExitPass: pass,
          orderHistory: [
            pass,
            ...(prev.orderHistory || []).filter((o) => o.orderId !== pass.orderId).slice(0, 19),
          ],
        }));
      },
    }),
    {
      // The staff app keeps its own saved sign-in, separate from the shopper app's
      name: IS_STAFF_APP ? 'expresscart-staff-storage' : 'expresscart-india-storage',
      storage: createJSONStorage(() => AsyncStorage),
      partialize: (state) => ({
        ...state,
        catalogCache: Array.isArray(state.catalogCache)
          ? state.catalogCache.slice(0, 120)
          : [],
        orderHistory: Array.isArray(state.orderHistory)
          ? state.orderHistory.slice(0, 20)
          : [],
      }),
      onRehydrateStorage: () => (state) => {
        setApiAuthToken(state?.sessionToken || null);
      },
    }
  )
);
