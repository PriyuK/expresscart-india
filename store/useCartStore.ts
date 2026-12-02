import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  CATALOG_BY_BARCODE,
  CatalogItem,
  OfferType,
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
}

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
}

export interface ExitPassPayload {
  type: 'EXPRESSCART_EXIT_PASS';
  orderId: string;
  storeName: string;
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
  // Theme State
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
  logoutUser: () => void;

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
  importOpenSourceProducts: (
    source?: 'dummyjson' | 'openfoodfacts'
  ) => Promise<{ ok: boolean; importedCount: number; error?: string }>;
  toggleOfflineDeadZone: () => void;

  // Cart & Family Multi-Cart State
  items: CartItem[]; // Primary Cart #1
  familySecondaryItems: CartItem[]; // Family Cart #2
  activeCartSlot: 1 | 2;
  familySession: FamilySession | null;
  lastScannedItem: CartItem | null;
  duplicateFamilyAlert: string | null;
  setActiveCartSlot: (slot: 1 | 2) => void;
  startFamilySession: (memberName?: string) => FamilySession;
  joinFamilySession: (pinCode: string, memberName?: string) => FamilySession;
  syncFamilyRoomWithBackend: () => Promise<void>;
  leaveFamilySession: () => void;
  simulateFamilyMemberScan: (barcode?: string) => CartItem | null;
  clearDuplicateFamilyAlert: () => void;

  // Security & Anti-Theft "Cart Watch" State
  securityFlags: SecurityFlag[];
  unscannedDropAlert: boolean;
  swappedUnpaidBarcodesInBasket: string[];
  triggerUnscannedDropAlert: () => void;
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
  markOrderExitVerified: (orderId: string, staffId?: string) => Promise<void>;
  sendOrderToCounter: (orderId: string, staffId?: string) => Promise<void>;
  verifyOrderWithPhysicalBill: (params: {
    orderId: string;
    physicalBillRef?: string;
    resolutionType?:
      | 'COUNTER_HANDOFF_PAID'
      | 'COUNTER_ADDON_PAID'
      | 'COUNTER_FULL_REBILL_REFUND';
    staffId?: string;
  }) => Promise<{ ok: boolean; exitPass?: ExitPassPayload; error?: string }>;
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
    quantity,
  };
}

export const useCartStore = create<CartState>()(
  persist(
    (set, get) => ({
      isDarkMode: false,
      toggleDarkMode: () => set((state) => ({ isDarkMode: !state.isDarkMode })),
      legalAccepted: true,
      legalAcceptedAt: undefined,
      setLegalAccepted: (accepted: boolean) =>
        set({
          legalAccepted: accepted,
          legalAcceptedAt: accepted ? new Date().toISOString() : undefined,
        }),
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
          error?: string;
        }>({
          method: 'POST',
          body: {
            action: 'staff-login',
            employeeId: cleanEmp,
            staffPin: cleanPin,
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
          backendConnected: true,
        });
        return { ok: true };
      },

      logoutUser: () => {
        setApiAuthToken(null);
        set({
          userProfile: null,
          sessionToken: null,
          isManager: false,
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
          BUY_3_GET_15_OFF: 'Buy 3+ get ₹15 off',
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

      importOpenSourceProducts: async (source = 'dummyjson') => {
        const state = get();
        const res = await callBackendApi('/api/catalog', {
          method: 'POST',
          body: {
            action: 'import-open-source',
            source,
          },
          isOfflineDeadZone: state.isOfflineDeadZone,
        });

        if (!res?.ok) {
          return {
            ok: false,
            importedCount: 0,
            error: res?.error || 'Unable to import open-source products',
          };
        }

        if (Array.isArray(res.catalog)) {
          set({
            catalogCache: res.catalog,
            backendConnected: true,
            lastCatalogSyncTime: new Date().toLocaleTimeString(),
          });
        } else if (Array.isArray(res.customProducts)) {
          set({
            catalogCache: res.customProducts,
            backendConnected: true,
            lastCatalogSyncTime: new Date().toLocaleTimeString(),
          });
        }

        return {
          ok: true,
          importedCount: Number(res.importedCount) || 0,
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

      startFamilySession: (memberName = 'Family Cart #2'): FamilySession => {
        const state = get();
        const profile = state.userProfile;
        const pinCode = String(Math.floor(1000 + Math.random() * 9000));
        const session: FamilySession = {
          sessionId: `FAM-${pinCode}`,
          pinCode,
          hostName: profile?.name || 'Primary Shopper (Cart #1)',
          hostPhone: profile?.phone || '9820411290',
          memberName,
          isActive: true,
          createdAt: new Date().toLocaleTimeString(),
        };
        set({ familySession: session });

        callBackendApi('/api/family', {
          method: 'POST',
          body: {
            action: 'create',
            pinCode,
            hostName: session.hostName,
            hostPhone: session.hostPhone,
            memberName,
            cart1Items: state.items,
            cart2Items: state.familySecondaryItems,
          },
          isOfflineDeadZone: state.isOfflineDeadZone,
        }).then((res) => {
          if (res?.ok && res.room?.session) {
            set({ familySession: res.room.session, backendConnected: true });
          }
        });

        return session;
      },

      joinFamilySession: (
        pinCode: string,
        memberName = 'Family Member (Cart #2)'
      ): FamilySession => {
        const state = get();
        const profile = state.userProfile;
        const cleanPin = pinCode.replace(/\D/g, '').slice(0, 4) || '4829';
        const session: FamilySession = {
          sessionId: `FAM-${cleanPin}`,
          pinCode: cleanPin,
          hostName: profile?.name || 'Primary Host (Cart #1)',
          hostPhone: profile?.phone || '9820411290',
          memberName,
          isActive: true,
          createdAt: new Date().toLocaleTimeString(),
        };
        set({ familySession: session });

        callBackendApi('/api/family', {
          method: 'POST',
          body: {
            action: 'join',
            pinCode: cleanPin,
            hostName: session.hostName,
            hostPhone: session.hostPhone,
            memberName,
          },
          isOfflineDeadZone: state.isOfflineDeadZone,
        }).then((res) => {
          if (res?.ok && res.room) {
            set({
              familySession: res.room.session,
              items:
                Array.isArray(res.room.cart1Items) && res.room.cart1Items.length > 0
                  ? res.room.cart1Items
                  : get().items,
              familySecondaryItems:
                Array.isArray(res.room.cart2Items) && res.room.cart2Items.length > 0
                  ? res.room.cart2Items
                  : get().familySecondaryItems,
              backendConnected: true,
            });
          }
        });

        return session;
      },

      syncFamilyRoomWithBackend: async () => {
        const state = get();
        if (!state.familySession?.pinCode || state.isOfflineDeadZone) return;
        const res = await callBackendApi('/api/family', {
          method: 'POST',
          body: {
            action: 'sync',
            pinCode: state.familySession.pinCode,
            cart1Items: state.items,
            cart2Items: state.familySecondaryItems,
          },
          isOfflineDeadZone: state.isOfflineDeadZone,
        });
        if (res?.ok && res.room) {
          set({
            items: res.room.cart1Items || state.items,
            familySecondaryItems: res.room.cart2Items || state.familySecondaryItems,
            backendConnected: true,
          });
        }
      },

      leaveFamilySession: () =>
        set({
          familySession: null,
          activeCartSlot: 1,
          familySecondaryItems: [],
          duplicateFamilyAlert: null,
        }),

      clearDuplicateFamilyAlert: () => set({ duplicateFamilyAlert: null }),

      simulateFamilyMemberScan: (barcode?: string): CartItem | null => {
        const state = get();
        if (!state.familySession) {
          state.startFamilySession('Family Cart #2');
        }
        const sampleBarcodes = [
          '8901052014019',
          '8901088062152',
          '8904004400236',
          '8901063014329',
        ];
        const chosenBarcode =
          barcode || sampleBarcodes[Math.floor(Math.random() * sampleBarcodes.length)];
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
          set({
            items: updatedList,
            lastScannedItem: updatedItem!,
            duplicateFamilyAlert: duplicateMsg,
          });
        } else {
          set({
            familySecondaryItems: updatedList,
            lastScannedItem: updatedItem!,
            duplicateFamilyAlert: duplicateMsg,
          });
        }

        if (get().familySession?.isActive) {
          get().syncFamilyRoomWithBackend();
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
          get().syncFamilyRoomWithBackend();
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
          get().syncFamilyRoomWithBackend();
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
          get().syncFamilyRoomWithBackend();
        }
      },

      clearCart: () => {
        set({
          items: [],
          familySecondaryItems: [],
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

      markOrderExitVerified: async (orderId: string, staffId = 'EMP-101') => {
        const nowIso = new Date().toISOString();
        set((state) => ({
          lastExitPass:
            state.lastExitPass?.orderId === orderId
              ? {
                  ...state.lastExitPass,
                  exitVerified: true,
                  verificationMode:
                    state.lastExitPass.verificationMode === 'PHYSICAL_COUNTER_BILL'
                      ? 'PHYSICAL_COUNTER_BILL'
                      : 'QR_GATE_SCAN',
                  verifiedByStaffId: staffId,
                  verifiedAt: nowIso,
                }
              : state.lastExitPass,
          orderHistory: (state.orderHistory || []).map((o) =>
            o.orderId === orderId
              ? {
                  ...o,
                  exitVerified: true,
                  verificationMode:
                    o.verificationMode === 'PHYSICAL_COUNTER_BILL'
                      ? 'PHYSICAL_COUNTER_BILL'
                      : 'QR_GATE_SCAN',
                  verifiedByStaffId: staffId,
                  verifiedAt: nowIso,
                }
              : o
          ),
        }));

        await callBackendApi('/api/orders', {
          method: 'POST',
          body: {
            action: 'approve-exit',
            orderId,
            staffId,
          },
          isOfflineDeadZone: get().isOfflineDeadZone,
        });
      },

      sendOrderToCounter: async (orderId: string, staffId = 'EMP-101') => {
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
        staffId = 'EMP-101',
      }) => {
        const cleanBillRef =
          physicalBillRef?.trim() || `POS-${Date.now().toString().slice(-4)}`;

        const res = await callBackendApiWithResult<{
          ok: boolean;
          exitPass?: ExitPassPayload;
        }>('/api/orders', {
          method: 'POST',
          body: {
            action: 'verify-physical-bill',
            orderId,
            physicalBillRef: cleanBillRef,
            resolutionType,
            staffId,
          },
          isOfflineDeadZone: get().isOfflineDeadZone,
        });

        if (!res.ok || !res.data?.ok || !res.data.exitPass) {
          return {
            ok: false,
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
      name: 'expresscart-india-storage',
      storage: createJSONStorage(() => AsyncStorage),
      onRehydrateStorage: () => (state) => {
        setApiAuthToken(state?.sessionToken || null);
      },
    }
  )
);
