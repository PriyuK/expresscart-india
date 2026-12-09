import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { neon } from '@neondatabase/serverless';
import {
  SEED_STORES,
  SEED_PRODUCTS,
  SEED_PRODUCTS_BY_BARCODE,
  computeBackendPromoDiscount,
  BackendCatalogItem,
  BackendStoreBranch,
  OfferType,
} from './seedData';
import { rupeesToPaise } from '../../shared/money';
import { getAuthSecret, hashSecret } from '../lib/auth';
import { ConfigError, isDeployedEnv } from '../lib/runtimeConfig';

export type UserRole = 'SHOPPER' | 'STORE_STAFF';

export interface BackendOtpChallenge {
  phone: string;
  otpHash: string;
  otpSalt: string;
  expiresAt: string;
  attempts: number;
  lastSentAt: string;
}

export type StaffRole = 'ORG_ADMIN' | 'BRANCH_MANAGER' | 'GUARD' | 'FLOOR_STAFF' | 'CASHIER';
export const STAFF_ROLES: StaffRole[] = ['ORG_ADMIN', 'BRANCH_MANAGER', 'GUARD', 'FLOOR_STAFF', 'CASHIER'];

export function isManagerRole(role: StaffRole | undefined | null): boolean {
  return role === 'ORG_ADMIN' || role === 'BRANCH_MANAGER';
}

export interface BackendStaffAccount {
  employeeId: string;
  phone: string;
  name: string;
  /** Branch name (legacy store name). */
  assignedStore: string;
  pinHash: string;
  pinSalt: string;
  isActive: boolean;
  /** Derived from role: ORG_ADMIN or BRANCH_MANAGER. */
  isManager: boolean;
  role?: StaffRole;
  /** Set when the multi-store tables are available. */
  id?: string;
  orgId?: string;
  orgSlug?: string;
  branchId?: string | null;
}

export interface BackendUserProfile {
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

export interface BackendFamilySession {
  sessionId: string;
  pinCode: string;
  hostName: string;
  hostPhone: string;
  memberName: string;
  /** Phone of the signed-in shopper who joined with the PIN (cart #2). */
  memberPhone?: string;
  isActive: boolean;
  createdAt: string;
}

export interface BackendFamilyRoom {
  session: BackendFamilySession;
  cart1Items: any[];
  cart2Items: any[];
  paidOrderId?: string;
  paidByName?: string;
  paidAt?: string;
  paidExitPass?: BackendExitPass;
  updatedAt: string;
}

export interface BackendExitPass {
  type: 'EXPRESSCART_EXIT_PASS';
  orderId: string;
  storeName: string;
  /** Set once the order is mirrored into the multi-store tables (2c-3). */
  branchId?: string;
  orgId?: string;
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
  auditItems: any[];
  allPaidItems?: any[];
  securityFlags?: any[];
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
  paymentEvents?: PaymentEventEntry[];
}

export interface PaymentEventEntry {
  event: string;
  status: string;
  paymentId?: string;
  eventId?: string;
  description?: string;
  timestamp: string;
}

let _pgInitialized = false;
let _pgInitPromise: Promise<boolean> | null = null;
let _pgLastInitError = '';

function readEnvLocalValue(keys: string[]): string | null {
  try {
    const envPath = path.join(process.cwd(), '.env.local');
    if (!fs.existsSync(envPath)) return null;
    const raw = fs.readFileSync(envPath, 'utf-8');
    const parsed: Record<string, string> = {};
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx <= 0) continue;
      const key = trimmed.slice(0, eqIdx).trim();
      let val = trimmed.slice(eqIdx + 1).trim();
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      parsed[key] = val;
    }
    for (const key of keys) {
      if (parsed[key]) return parsed[key];
    }
  } catch {}
  return null;
}

/** The database the backend will use: DATABASE_URL / POSTGRES_URL, else .env.local. */
export function getDatabaseUrl(): string | null {
  return (
    process.env.DATABASE_URL ||
    process.env.POSTGRES_URL ||
    readEnvLocalValue(['DATABASE_URL', 'POSTGRES_URL']) ||
    null
  );
}

function getSql() {
  const url = getDatabaseUrl();
  if (!url) return null;
  return neon(url);
}

/**
 * Automatically creates PostgreSQL tables and seeds the initial stores, products,
 * and default users on first connection.
 */
async function ensurePostgresSchemaAndSeed(): Promise<boolean> {
  const sql = getSql();
  if (!sql) return false;
  if (_pgInitialized) return true;
  if (_pgInitPromise) return _pgInitPromise;

  _pgInitPromise = (async () => {
    try {
      await Promise.all([
        sql`
          CREATE TABLE IF NOT EXISTS stores (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL UNIQUE,
            short_name TEXT NOT NULL,
            chain TEXT NOT NULL,
            city TEXT NOT NULL,
            lane TEXT NOT NULL,
            latitude DOUBLE PRECISION NOT NULL,
            longitude DOUBLE PRECISION NOT NULL,
            gstin TEXT,
            catalog_version TEXT NOT NULL,
            catalog_size_kb INTEGER NOT NULL DEFAULT 412,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          )
        `,
        sql`
          CREATE TABLE IF NOT EXISTS products (
            barcode TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            brand TEXT NOT NULL,
            unit TEXT NOT NULL,
            category TEXT NOT NULL,
            mrp INTEGER NOT NULL,
            store_price INTEGER NOT NULL,
            weight_grams INTEGER NOT NULL,
            emoji TEXT NOT NULL,
            bg_color TEXT NOT NULL,
            accent_color TEXT NOT NULL,
            aisle TEXT NOT NULL,
            gst_percent INTEGER NOT NULL DEFAULT 12,
            offer_type TEXT NOT NULL DEFAULT 'NONE',
            offer_tag TEXT,
            package_color_hex TEXT NOT NULL,
            package_color_name TEXT NOT NULL,
            is_quick_test BOOLEAN NOT NULL DEFAULT FALSE,
            is_high_value_audit BOOLEAN NOT NULL DEFAULT FALSE,
            image_url TEXT,
            price_source TEXT NOT NULL DEFAULT 'ESTIMATED'
          )
        `,
        sql`
          CREATE TABLE IF NOT EXISTS users (
            phone TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            role TEXT NOT NULL DEFAULT 'SHOPPER',
            employee_id TEXT,
            assigned_store TEXT,
            is_verified BOOLEAN NOT NULL DEFAULT TRUE,
            aadhaar_last4 TEXT,
            trust_score INTEGER NOT NULL DEFAULT 95,
            wallet_balance INTEGER NOT NULL DEFAULT 0,
            verified_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            legal_accepted_at TIMESTAMPTZ,
            legal_policy_version TEXT
          )
        `,
        sql`
          CREATE TABLE IF NOT EXISTS otp_challenges (
            phone TEXT PRIMARY KEY,
            otp_hash TEXT NOT NULL,
            otp_salt TEXT NOT NULL,
            expires_at TIMESTAMPTZ NOT NULL,
            attempts INTEGER NOT NULL DEFAULT 0,
            last_sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          )
        `,
        sql`
          CREATE TABLE IF NOT EXISTS staff_accounts (
            employee_id TEXT PRIMARY KEY,
            phone TEXT NOT NULL UNIQUE,
            name TEXT NOT NULL,
            assigned_store TEXT NOT NULL,
            pin_hash TEXT NOT NULL,
            pin_salt TEXT NOT NULL,
            is_active BOOLEAN NOT NULL DEFAULT TRUE,
            is_manager BOOLEAN NOT NULL DEFAULT FALSE,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          )
        `,
        sql`
          CREATE TABLE IF NOT EXISTS family_sessions (
            pin_code TEXT PRIMARY KEY,
            session_id TEXT NOT NULL,
            host_name TEXT NOT NULL,
            host_phone TEXT NOT NULL,
            member_name TEXT NOT NULL,
            is_active BOOLEAN NOT NULL DEFAULT TRUE,
            cart1_items JSONB NOT NULL DEFAULT '[]'::jsonb,
            cart2_items JSONB NOT NULL DEFAULT '[]'::jsonb,
            paid_order_id TEXT,
            paid_by_name TEXT,
            paid_at TIMESTAMPTZ,
            paid_exit_pass JSONB,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          )
        `,
        sql`
          CREATE TABLE IF NOT EXISTS orders (
            order_id TEXT PRIMARY KEY,
            store_name TEXT NOT NULL,
            store_gstin TEXT,
            customer_name TEXT NOT NULL,
            customer_phone TEXT NOT NULL,
            customer_trust_score INTEGER NOT NULL DEFAULT 95,
            payment_method TEXT NOT NULL,
            upi_ref TEXT NOT NULL,
            signature TEXT NOT NULL,
            total_price INTEGER NOT NULL,
            total_mrp INTEGER NOT NULL,
            total_savings INTEGER NOT NULL,
            promo_savings INTEGER NOT NULL DEFAULT 0,
            total_item_count INTEGER NOT NULL,
            cart_weight_grams INTEGER NOT NULL,
            is_family_order BOOLEAN NOT NULL DEFAULT FALSE,
            family_session_code TEXT,
            cart1_item_count INTEGER NOT NULL DEFAULT 0,
            cart1_weight_grams INTEGER NOT NULL DEFAULT 0,
            cart2_item_count INTEGER NOT NULL DEFAULT 0,
            cart2_weight_grams INTEGER NOT NULL DEFAULT 0,
            audit_items JSONB NOT NULL DEFAULT '[]'::jsonb,
            all_paid_items JSONB NOT NULL DEFAULT '[]'::jsonb,
            security_flags JSONB NOT NULL DEFAULT '[]'::jsonb,
            actual_physical_items JSONB NOT NULL DEFAULT '[]'::jsonb,
            exit_verified BOOLEAN NOT NULL DEFAULT FALSE,
            verified_by_staff_id TEXT,
            verified_at TIMESTAMPTZ,
            requires_counter_checkout BOOLEAN NOT NULL DEFAULT FALSE,
            verification_mode TEXT,
            counter_status TEXT,
            physical_bill_ref TEXT,
            counter_resolution_type TEXT,
            razorpay_order_id TEXT,
            razorpay_payment_id TEXT,
            payment_status TEXT NOT NULL DEFAULT 'PAID',
            razorpay_refund_id TEXT,
            refund_status TEXT,
            refund_amount INTEGER,
            payment_events JSONB NOT NULL DEFAULT '[]'::jsonb,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          )
        `,
      ]);

      // Ensure newer columns exist if tables were created by an earlier schema
      await Promise.allSettled([
        sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'SHOPPER'`,
        sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS employee_id TEXT`,
        sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS assigned_store TEXT`,
        sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS legal_accepted_at TIMESTAMPTZ`,
        sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS legal_policy_version TEXT`,
        sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS store_gstin TEXT`,
        sql`ALTER TABLE stores ADD COLUMN IF NOT EXISTS gstin TEXT`,
        sql`ALTER TABLE products ADD COLUMN IF NOT EXISTS image_url TEXT`,
        sql`ALTER TABLE products ADD COLUMN IF NOT EXISTS price_source TEXT NOT NULL DEFAULT 'ESTIMATED'`,
        sql`ALTER TABLE family_sessions ADD COLUMN IF NOT EXISTS paid_order_id TEXT`,
        sql`ALTER TABLE family_sessions ADD COLUMN IF NOT EXISTS paid_by_name TEXT`,
        sql`ALTER TABLE family_sessions ADD COLUMN IF NOT EXISTS paid_at TIMESTAMPTZ`,
        sql`ALTER TABLE family_sessions ADD COLUMN IF NOT EXISTS paid_exit_pass JSONB`,
        sql`ALTER TABLE family_sessions ADD COLUMN IF NOT EXISTS member_phone TEXT`,
        sql`CREATE TABLE IF NOT EXISTS rate_limits (key TEXT PRIMARY KEY, window_start TIMESTAMPTZ NOT NULL, hits INTEGER NOT NULL)`,
        sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS verified_by_staff_id TEXT`,
        sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS verified_at TIMESTAMPTZ`,
        sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS requires_counter_checkout BOOLEAN NOT NULL DEFAULT FALSE`,
        sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS verification_mode TEXT`,
        sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS counter_status TEXT`,
        sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS physical_bill_ref TEXT`,
        sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS counter_resolution_type TEXT`,
        sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS razorpay_order_id TEXT`,
        sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS razorpay_payment_id TEXT`,
        sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_status TEXT NOT NULL DEFAULT 'PAID'`,
        sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS razorpay_refund_id TEXT`,
        sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS refund_status TEXT`,
        sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS refund_amount INTEGER`,
        sql`ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_events JSONB NOT NULL DEFAULT '[]'::jsonb`,
      ]);

      // Staff accounts are never seeded into Postgres. Create the first manager
      // with `npm run bootstrap:manager` (see backend/scripts/bootstrapManager.ts).
      const [existingStores, existingProducts] = await Promise.all([
        sql`SELECT COUNT(*)::int AS cnt FROM stores`,
        sql`SELECT COUNT(*)::int AS cnt FROM products`,
      ]);

      const seedBatches: Promise<any>[] = [];

      if ((existingStores[0]?.cnt ?? 0) === 0) {
        seedBatches.push(
          ...SEED_STORES.map(
            (s) => sql`
              INSERT INTO stores (id, name, short_name, chain, city, lane, latitude, longitude, catalog_version, catalog_size_kb)
              VALUES (${s.id}, ${s.name}, ${s.shortName}, ${s.chain}, ${s.city}, ${s.lane}, ${s.latitude}, ${s.longitude}, ${s.catalogVersion}, ${s.catalogSizeKb})
              ON CONFLICT (id) DO NOTHING
            `
          )
        );
      }

      if ((existingProducts[0]?.cnt ?? 0) === 0) {
        seedBatches.push(
          ...SEED_PRODUCTS.map(
            (p) => sql`
              INSERT INTO products (
                barcode, name, brand, unit, category, mrp, store_price, weight_grams,
                emoji, bg_color, accent_color, aisle, gst_percent, offer_type, offer_tag,
                package_color_hex, package_color_name, is_quick_test, is_high_value_audit, image_url, price_source
              ) VALUES (
                ${p.barcode}, ${p.name}, ${p.brand}, ${p.unit}, ${p.category}, ${p.mrp}, ${p.storePrice}, ${p.weightGrams},
                ${p.emoji}, ${p.bgColor}, ${p.accentColor}, ${p.aisle}, ${p.gstPercent}, ${p.offerType || 'NONE'}, ${p.offerTag || null},
                ${p.packageColorHex}, ${p.packageColorName}, ${Boolean(p.isQuickTest)}, ${Boolean(p.isHighValueAudit)}, ${p.imageUrl || null}, ${p.priceSource || 'ESTIMATED'}
              )
              ON CONFLICT (barcode) DO NOTHING
            `
          )
        );
      }

      if (seedBatches.length > 0) {
        await Promise.all(seedBatches);
      }

      _pgInitialized = true;
      return true;
    } catch (err) {
      console.error('[ExpressCart DB] Postgres init error:', err);
      _pgLastInitError = (err as any)?.message || String(err);
      _pgInitPromise = null;
      return false;
    }
  })();

  return _pgInitPromise;
}

// --- Local JSON Fallback when DATABASE_URL is not set yet ---
const LOCAL_DB_FILE = path.join(os.tmpdir(), 'expresscart-india-backend-db.json');

interface LocalFallbackDb {
  usersByPhone: Record<string, BackendUserProfile>;
  productsByBarcode: Record<string, BackendCatalogItem>;
  storesById?: Record<string, BackendStoreBranch>;
  familyRoomsByPin: Record<string, BackendFamilyRoom>;
  ordersById: Record<string, BackendExitPass>;
  otpChallengesByPhone?: Record<string, BackendOtpChallenge>;
  staffByEmpId?: Record<string, BackendStaffAccount>;
  auditLog?: AuditEntry[];
}

function buildDefaultStaffByEmpId(): Record<string, BackendStaffAccount> {
  const emp101Pin = hashSecret('4819');
  const emp102Pin = hashSecret('2048');
  return {
    'EMP-101': {
      employeeId: 'EMP-101',
      phone: '9820099100',
      name: 'Rajesh Deshmukh',
      assignedStore: 'Reliance/DMart Express Pilot - Store #01',
      pinHash: emp101Pin.hash,
      pinSalt: emp101Pin.salt,
      isActive: true,
      isManager: true,
    },
    'EMP-102': {
      employeeId: 'EMP-102',
      phone: '9820099102',
      name: 'Priya Nair',
      assignedStore: 'Reliance/DMart Express Pilot - Store #01',
      pinHash: emp102Pin.hash,
      pinSalt: emp102Pin.salt,
      isActive: true,
      isManager: false,
    },
  };
}

function loadLocalDb(): LocalFallbackDb {
  // The temp-file database is for local development only. Deployed, or with a
  // configured Postgres that failed to initialise, fail instead of silently
  // writing to a per-instance temp file.
  if (isDeployedEnv()) {
    throw new ConfigError(
      'DATABASE_URL is not configured. The local JSON fallback database is disabled on deployed environments.'
    );
  }
  if (getDatabaseUrl()) {
    throw new Error(
      'PostgreSQL is configured but could not be initialised. Refusing to fall back to the local JSON database.' +
        (_pgLastInitError ? ` Cause: ${_pgLastInitError}` : '')
    );
  }
  try {
    if (fs.existsSync(LOCAL_DB_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(LOCAL_DB_FILE, 'utf-8'));
      if (parsed && parsed.usersByPhone) {
        if (!parsed.productsByBarcode) {
          parsed.productsByBarcode = { ...SEED_PRODUCTS_BY_BARCODE };
        }
        if (!parsed.storesById) {
          parsed.storesById = Object.fromEntries(
            SEED_STORES.map((s) => [s.id, s])
          );
        }
        if (!parsed.otpChallengesByPhone) {
          parsed.otpChallengesByPhone = {};
        }
        if (!parsed.staffByEmpId) {
          parsed.staffByEmpId = buildDefaultStaffByEmpId();
        }
        return parsed;
      }
    }
  } catch {}
  const initial: LocalFallbackDb = {
    usersByPhone: {
      '9820411290': {
        name: 'Aarav Sharma',
        phone: '9820411290',
        role: 'SHOPPER',
        isVerified: true,
        aadhaarLast4: '8492',
        trustScore: 98,
        walletBalance: 0,
        verifiedAt: new Date().toISOString(),
      },
      '9820099100': {
        name: 'Rajesh Deshmukh (Gate Staff)',
        phone: '9820099100',
        role: 'STORE_STAFF',
        employeeId: 'EMP-101',
        assignedStore: 'Reliance/DMart Express Pilot - Store #01',
        isVerified: true,
        trustScore: 100,
        walletBalance: 0,
        verifiedAt: new Date().toISOString(),
      },
    },
    productsByBarcode: { ...SEED_PRODUCTS_BY_BARCODE },
    storesById: Object.fromEntries(SEED_STORES.map((s) => [s.id, s])),
    familyRoomsByPin: {},
    ordersById: {},
    otpChallengesByPhone: {},
    staffByEmpId: buildDefaultStaffByEmpId(),
  };
  saveLocalDb(initial);
  return initial;
}

function saveLocalDb(db: LocalFallbackDb) {
  try {
    fs.writeFileSync(LOCAL_DB_FILE, JSON.stringify(db, null, 2), 'utf-8');
  } catch {}
}

// --- Public Database Repository Functions (Postgres-First, Local-Fallback) ---

export async function getDatabaseHealth() {
  const pgReady = await ensurePostgresSchemaAndSeed();
  if (pgReady) {
    const sql = getSql()!;
    const [u, o, p] = await Promise.all([
      sql`SELECT COUNT(*)::int AS cnt FROM users`,
      sql`SELECT COUNT(*)::int AS cnt FROM orders`,
      sql`SELECT COUNT(*)::int AS cnt FROM products`,
    ]);
    return {
      mode: 'POSTGRESQL_CLOUD',
      connected: true,
      usersCount: u[0]?.cnt ?? 0,
      ordersCount: o[0]?.cnt ?? 0,
      productsCount: p[0]?.cnt ?? 0,
    };
  }
  const local = loadLocalDb();
  return {
    mode: 'LOCAL_JSON_FALLBACK (Set DATABASE_URL for Cloud Postgres)',
    connected: true,
    usersCount: Object.keys(local.usersByPhone).length,
    ordersCount: Object.keys(local.ordersById).length,
    productsCount: Object.keys(local.productsByBarcode).length,
  };
}

function mapRowToStoreBranch(r: any): BackendStoreBranch {
  return {
    id: r.id,
    name: r.name,
    shortName: r.short_name,
    chain: r.chain,
    city: r.city,
    lane: r.lane,
    latitude: Number(r.latitude),
    longitude: Number(r.longitude),
    gstin: r.gstin || undefined,
    catalogVersion: r.catalog_version,
    catalogSizeKb: Number(r.catalog_size_kb) || 412,
  };
}

function mapRowToProduct(r: any): BackendCatalogItem {
  return {
    barcode: r.barcode,
    name: r.name,
    brand: r.brand,
    unit: r.unit,
    category: r.category,
    mrp: Number(r.mrp),
    storePrice: Number(r.store_price),
    weightGrams: Number(r.weight_grams),
    emoji: r.emoji,
    bgColor: r.bg_color,
    accentColor: r.accent_color,
    aisle: r.aisle,
    gstPercent: Number(r.gst_percent),
    offerType: r.offer_type,
    offerTag: r.offer_tag || undefined,
    packageColorHex: r.package_color_hex,
    packageColorName: r.package_color_name,
    isQuickTest: Boolean(r.is_quick_test),
    isHighValueAudit: Boolean(r.is_high_value_audit),
    imageUrl: r.image_url || undefined,
    priceSource: (r.price_source as any) || 'ESTIMATED',
  };
}

export async function dbGetCatalogAndStores(): Promise<{
  stores: BackendStoreBranch[];
  products: BackendCatalogItem[];
  source: 'POSTGRESQL' | 'SEED_CACHE';
}> {
  const pgReady = await ensurePostgresSchemaAndSeed();
  if (pgReady) {
    const sql = getSql()!;
    const [storeRows, productRows] = await Promise.all([
      sql`SELECT * FROM stores ORDER BY created_at ASC, name ASC`,
      sql`SELECT * FROM products ORDER BY category, name`,
    ]);
    const stores: BackendStoreBranch[] =
      storeRows.length > 0 ? storeRows.map(mapRowToStoreBranch) : SEED_STORES;
    if (productRows.length > 0) {
      return {
        stores,
        products: productRows.map(mapRowToProduct),
        source: 'POSTGRESQL',
      };
    }
    return { stores, products: [], source: 'POSTGRESQL' };
  }
  const local = loadLocalDb();
  const products = Object.values(local.productsByBarcode);
  const localStores = local.storesById ? Object.values(local.storesById) : [];
  return {
    stores: localStores.length > 0 ? localStores : SEED_STORES,
    products: products.length > 0 ? products : SEED_PRODUCTS,
    source: 'SEED_CACHE',
  };
}

export async function dbUpsertStore(
  store: BackendStoreBranch
): Promise<BackendStoreBranch> {
  const pgReady = await ensurePostgresSchemaAndSeed();
  if (pgReady) {
    const sql = getSql()!;
    await sql`
      INSERT INTO stores (
        id, name, short_name, chain, city, lane, latitude, longitude, gstin, catalog_version, catalog_size_kb
      ) VALUES (
        ${store.id},
        ${store.name},
        ${store.shortName},
        ${store.chain},
        ${store.city},
        ${store.lane},
        ${store.latitude},
        ${store.longitude},
        ${store.gstin || null},
        ${store.catalogVersion},
        ${store.catalogSizeKb}
      )
      ON CONFLICT (id) DO UPDATE SET
        name = EXCLUDED.name,
        short_name = EXCLUDED.short_name,
        chain = EXCLUDED.chain,
        city = EXCLUDED.city,
        lane = EXCLUDED.lane,
        latitude = EXCLUDED.latitude,
        longitude = EXCLUDED.longitude,
        gstin = EXCLUDED.gstin,
        catalog_version = EXCLUDED.catalog_version,
        catalog_size_kb = EXCLUDED.catalog_size_kb
    `;
    if (await multistoreTablesReady()) {
      await sql`
        UPDATE branches SET name = ${store.name}, short_name = ${store.shortName}, city = ${store.city},
               latitude = ${store.latitude}, longitude = ${store.longitude}, gstin = ${store.gstin || null},
               updated_at = NOW()
        WHERE legacy_store_id = ${store.id}`;
    }
  }
  if (pgReady) return store;
  const local = loadLocalDb();
  local.storesById = local.storesById || {};
  local.storesById[store.id] = store;
  saveLocalDb(local);
  return store;
}

export async function dbBulkUpsertProducts(
  products: BackendCatalogItem[],
  replaceAll = false
): Promise<number> {
  if (products.length === 0) return 0;
  const pgReady = await ensurePostgresSchemaAndSeed();
  if (pgReady) {
    const sql = getSql()!;
    if (replaceAll) {
      await sql`DELETE FROM products`;
    }
    const chunkSize = 25;
    for (let i = 0; i < products.length; i += chunkSize) {
      const chunk = products.slice(i, i + chunkSize);
      await Promise.all(
        chunk.map(
          (product) => sql`
            INSERT INTO products (
              barcode, name, brand, unit, category, mrp, store_price, weight_grams,
              emoji, bg_color, accent_color, aisle, gst_percent, offer_type, offer_tag,
              package_color_hex, package_color_name, is_quick_test, is_high_value_audit, image_url, price_source
            ) VALUES (
              ${product.barcode}, ${product.name}, ${product.brand}, ${product.unit}, ${product.category},
              ${product.mrp}, ${product.storePrice}, ${product.weightGrams},
              ${product.emoji || 'SK'}, ${product.bgColor || '#F4F4F5'}, ${product.accentColor || '#18181B'},
              ${product.aisle || 'Aisle 01'}, ${product.gstPercent ?? 12},
              ${product.offerType || 'NONE'}, ${product.offerTag || null},
              ${product.packageColorHex || '#10B981'}, ${product.packageColorName || 'Standard Pack'},
              ${Boolean(product.isQuickTest)}, ${Boolean(product.isHighValueAudit)}, ${product.imageUrl || null}, ${product.priceSource || 'ESTIMATED'}
            )
            ON CONFLICT (barcode) DO UPDATE SET
              name = EXCLUDED.name,
              brand = EXCLUDED.brand,
              unit = EXCLUDED.unit,
              category = EXCLUDED.category,
              mrp = CASE
                WHEN products.price_source = 'STORE_POS' AND EXCLUDED.price_source <> 'STORE_POS' THEN products.mrp
                WHEN products.price_source IN ('OPEN_PRICES_INR', 'LIVE_SHOPPING_INR') AND EXCLUDED.price_source = 'ESTIMATED' THEN products.mrp
                ELSE EXCLUDED.mrp
              END,
              store_price = CASE
                WHEN products.price_source = 'STORE_POS' AND EXCLUDED.price_source <> 'STORE_POS' THEN products.store_price
                WHEN products.price_source IN ('OPEN_PRICES_INR', 'LIVE_SHOPPING_INR') AND EXCLUDED.price_source = 'ESTIMATED' THEN products.store_price
                ELSE EXCLUDED.store_price
              END,
              price_source = CASE
                WHEN products.price_source = 'STORE_POS' AND EXCLUDED.price_source <> 'STORE_POS' THEN products.price_source
                WHEN products.price_source IN ('OPEN_PRICES_INR', 'LIVE_SHOPPING_INR') AND EXCLUDED.price_source = 'ESTIMATED' THEN products.price_source
                ELSE EXCLUDED.price_source
              END,
              weight_grams = EXCLUDED.weight_grams,
              aisle = EXCLUDED.aisle,
              gst_percent = EXCLUDED.gst_percent,
              offer_type = EXCLUDED.offer_type,
              offer_tag = EXCLUDED.offer_tag,
              package_color_hex = EXCLUDED.package_color_hex,
              package_color_name = EXCLUDED.package_color_name,
              is_high_value_audit = EXCLUDED.is_high_value_audit,
              image_url = COALESCE(EXCLUDED.image_url, products.image_url)
          `
        )
      );
    }
    await syncLegacyProducts(replaceAll ? null : products.map((p) => p.barcode));
  }
  if (pgReady) return products.length;
  const local = loadLocalDb();
  if (replaceAll) {
    local.productsByBarcode = {};
  }
  for (const product of products) {
    local.productsByBarcode[product.barcode] = product;
  }
  saveLocalDb(local);
  return products.length;
}

export async function dbDeleteProduct(barcode: string): Promise<boolean> {
  const clean = String(barcode || '').trim();
  if (!clean) return false;
  const pgReady = await ensurePostgresSchemaAndSeed();
  if (pgReady) {
    const sql = getSql()!;
    await sql`DELETE FROM products WHERE barcode = ${clean}`;
    await syncLegacyProducts([clean]);
  }
  if (pgReady) return true;
  const local = loadLocalDb();
  if (local.productsByBarcode[clean]) {
    delete local.productsByBarcode[clean];
    saveLocalDb(local);
  }
  return true;
}

export async function dbUpsertProduct(
  product: BackendCatalogItem
): Promise<BackendCatalogItem> {
  const pgReady = await ensurePostgresSchemaAndSeed();
  if (pgReady) {
    const sql = getSql()!;
    await sql`
      INSERT INTO products (
        barcode, name, brand, unit, category, mrp, store_price, weight_grams,
        emoji, bg_color, accent_color, aisle, gst_percent, offer_type, offer_tag,
        package_color_hex, package_color_name, is_quick_test, is_high_value_audit, image_url, price_source
      ) VALUES (
        ${product.barcode}, ${product.name}, ${product.brand}, ${product.unit}, ${product.category},
        ${product.mrp}, ${product.storePrice}, ${product.weightGrams},
        ${product.emoji || 'SK'}, ${product.bgColor || '#F4F4F5'}, ${product.accentColor || '#18181B'},
        ${product.aisle || 'Aisle 01'}, ${product.gstPercent ?? 12},
        ${product.offerType || 'NONE'}, ${product.offerTag || null},
        ${product.packageColorHex || '#10B981'}, ${product.packageColorName || 'Standard Pack'},
        ${Boolean(product.isQuickTest)}, ${Boolean(product.isHighValueAudit)}, ${product.imageUrl || null}, ${product.priceSource || 'ESTIMATED'}
      )
      ON CONFLICT (barcode) DO UPDATE SET
        name = EXCLUDED.name,
        brand = EXCLUDED.brand,
        unit = EXCLUDED.unit,
        category = EXCLUDED.category,
        mrp = CASE
          WHEN products.price_source = 'STORE_POS' AND EXCLUDED.price_source <> 'STORE_POS' THEN products.mrp
          WHEN products.price_source IN ('OPEN_PRICES_INR', 'LIVE_SHOPPING_INR') AND EXCLUDED.price_source = 'ESTIMATED' THEN products.mrp
          ELSE EXCLUDED.mrp
        END,
        store_price = CASE
          WHEN products.price_source = 'STORE_POS' AND EXCLUDED.price_source <> 'STORE_POS' THEN products.store_price
          WHEN products.price_source IN ('OPEN_PRICES_INR', 'LIVE_SHOPPING_INR') AND EXCLUDED.price_source = 'ESTIMATED' THEN products.store_price
          ELSE EXCLUDED.store_price
        END,
        price_source = CASE
          WHEN products.price_source = 'STORE_POS' AND EXCLUDED.price_source <> 'STORE_POS' THEN products.price_source
          WHEN products.price_source IN ('OPEN_PRICES_INR', 'LIVE_SHOPPING_INR') AND EXCLUDED.price_source = 'ESTIMATED' THEN products.price_source
          ELSE EXCLUDED.price_source
        END,
        weight_grams = EXCLUDED.weight_grams,
        aisle = EXCLUDED.aisle,
        gst_percent = EXCLUDED.gst_percent,
        offer_type = EXCLUDED.offer_type,
        offer_tag = EXCLUDED.offer_tag,
        package_color_hex = EXCLUDED.package_color_hex,
        package_color_name = EXCLUDED.package_color_name,
        is_high_value_audit = EXCLUDED.is_high_value_audit,
        image_url = COALESCE(EXCLUDED.image_url, products.image_url)
    `;
    await syncLegacyProducts([product.barcode]);
  }
  if (pgReady) return product;
  const local = loadLocalDb();
  local.productsByBarcode[product.barcode] = product;
  saveLocalDb(local);
  return product;
}

export async function dbGetProductByBarcode(
  barcode: string
): Promise<BackendCatalogItem | null> {
  const clean = String(barcode || '').trim();
  const pgReady = await ensurePostgresSchemaAndSeed();
  if (pgReady) {
    const sql = getSql()!;
    const rows = await sql`SELECT * FROM products WHERE barcode = ${clean} LIMIT 1`;
    if (rows.length > 0) {
      return mapRowToProduct(rows[0]);
    }
  }
  if (pgReady) return null;
  const local = loadLocalDb();
  return local.productsByBarcode[clean] || SEED_PRODUCTS_BY_BARCODE[clean] || null;
}

export async function dbGetUser(phone: string): Promise<BackendUserProfile | null> {
  const cleanPhone = phone.replace(/\D/g, '').slice(-10);
  const pgReady = await ensurePostgresSchemaAndSeed();
  if (pgReady) {
    const sql = getSql()!;
    const rows = await sql`SELECT * FROM users WHERE phone = ${cleanPhone} LIMIT 1`;
    if (rows.length > 0) {
      const r = rows[0];
      return {
        phone: r.phone,
        name: r.name,
        role: (r.role as UserRole) || 'SHOPPER',
        employeeId: r.employee_id || undefined,
        assignedStore: r.assigned_store || undefined,
        isVerified: Boolean(r.is_verified),
        aadhaarLast4: r.aadhaar_last4 || undefined,
        trustScore: Number(r.trust_score),
        walletBalance: Number(r.wallet_balance),
        verifiedAt: new Date(r.verified_at).toISOString(),
        legalAcceptedAt: r.legal_accepted_at
          ? new Date(r.legal_accepted_at).toISOString()
          : undefined,
        legalPolicyVersion: r.legal_policy_version || undefined,
      };
    }
    return null;
  }
  const local = loadLocalDb();
  return local.usersByPhone[cleanPhone] || null;
}

export async function dbUpsertUser(user: BackendUserProfile): Promise<BackendUserProfile> {
  const cleanPhone = user.phone.replace(/\D/g, '').slice(-10);
  const role = user.role || 'SHOPPER';
  const pgReady = await ensurePostgresSchemaAndSeed();
  if (pgReady) {
    const sql = getSql()!;
    await sql`
      INSERT INTO users (
        phone, name, role, employee_id, assigned_store, is_verified, aadhaar_last4,
        trust_score, wallet_balance, verified_at, legal_accepted_at, legal_policy_version
      )
      VALUES (
        ${cleanPhone},
        ${user.name},
        ${role},
        ${user.employeeId || null},
        ${user.assignedStore || null},
        ${user.isVerified},
        ${user.aadhaarLast4 || null},
        ${user.trustScore},
        ${user.walletBalance},
        NOW(),
        ${user.legalAcceptedAt || null},
        ${user.legalPolicyVersion || null}
      )
      ON CONFLICT (phone) DO UPDATE SET
        name = EXCLUDED.name,
        role = EXCLUDED.role,
        employee_id = COALESCE(EXCLUDED.employee_id, users.employee_id),
        assigned_store = COALESCE(EXCLUDED.assigned_store, users.assigned_store),
        is_verified = EXCLUDED.is_verified,
        aadhaar_last4 = COALESCE(EXCLUDED.aadhaar_last4, users.aadhaar_last4),
        trust_score = EXCLUDED.trust_score,
        wallet_balance = EXCLUDED.wallet_balance,
        legal_accepted_at = COALESCE(EXCLUDED.legal_accepted_at, users.legal_accepted_at),
        legal_policy_version = COALESCE(EXCLUDED.legal_policy_version, users.legal_policy_version)
    `;
  }
  if (pgReady) {
    if (role === 'SHOPPER') await syncShopper(cleanPhone);
    return { ...user, role };
  }
  const local = loadLocalDb();
  local.usersByPhone[cleanPhone] = { ...user, role };
  saveLocalDb(local);
  return { ...user, role };
}

export async function dbDeleteShopperAccount(
  phone: string
): Promise<{ deleted: boolean }> {
  const cleanPhone = phone.replace(/\D/g, '').slice(-10);
  if (cleanPhone.length !== 10) {
    return { deleted: false };
  }

  const pgReady = await ensurePostgresSchemaAndSeed();
  if (pgReady) {
    const sql = getSql()!;
    await Promise.all([
      sql`DELETE FROM otp_challenges WHERE phone = ${cleanPhone}`,
      sql`
        UPDATE orders
        SET customer_name = 'Deleted User', customer_phone = 'DELETED'
        WHERE customer_phone = ${cleanPhone}
      `,
      sql`DELETE FROM users WHERE phone = ${cleanPhone} AND role = 'SHOPPER'`,
    ]);
    // The global shopper record and its trust history go too (DPDP erasure);
    // orders keep their totals but lose the link to the person.
    if (await multistoreTablesReady()) {
      await sql`UPDATE orders SET shopper_id = NULL
                WHERE shopper_id IN (SELECT id FROM shoppers WHERE phone = ${cleanPhone})`;
      await sql`UPDATE security_events SET shopper_id = NULL
                WHERE shopper_id IN (SELECT id FROM shoppers WHERE phone = ${cleanPhone})`;
      await sql`DELETE FROM trust_events
                WHERE shopper_id IN (SELECT id FROM shoppers WHERE phone = ${cleanPhone})`;
      await sql`DELETE FROM shoppers WHERE phone = ${cleanPhone}`;
    }
  }

  if (pgReady) return { deleted: true };
  const local = loadLocalDb();
  if (local.usersByPhone[cleanPhone]?.role !== 'STORE_STAFF') {
    delete local.usersByPhone[cleanPhone];
  }
  if (local.otpChallengesByPhone?.[cleanPhone]) {
    delete local.otpChallengesByPhone[cleanPhone];
  }
  Object.values(local.ordersById).forEach((order) => {
    if (order.customerPhone === cleanPhone) {
      order.customerName = 'Deleted User';
      order.customerPhone = 'DELETED';
    }
  });
  saveLocalDb(local);
  return { deleted: true };
}

export async function dbGetFamilyRoom(pinCode: string): Promise<BackendFamilyRoom | null> {
  const cleanPin = pinCode.replace(/\D/g, '').slice(0, 4);
  const pgReady = await ensurePostgresSchemaAndSeed();
  if (pgReady) {
    const sql = getSql()!;
    const rows = await sql`SELECT * FROM family_sessions WHERE pin_code = ${cleanPin} LIMIT 1`;
    if (rows.length > 0) {
      const r = rows[0];
      return {
        session: {
          sessionId: r.session_id,
          pinCode: r.pin_code,
          hostName: r.host_name,
          hostPhone: r.host_phone,
          memberName: r.member_name,
          memberPhone: r.member_phone || undefined,
          isActive: Boolean(r.is_active),
          createdAt: new Date(r.updated_at).toLocaleTimeString(),
        },
        cart1Items: Array.isArray(r.cart1_items) ? r.cart1_items : [],
        cart2Items: Array.isArray(r.cart2_items) ? r.cart2_items : [],
        paidOrderId: r.paid_order_id || undefined,
        paidByName: r.paid_by_name || undefined,
        paidAt: r.paid_at ? new Date(r.paid_at).toISOString() : undefined,
        paidExitPass: r.paid_exit_pass || undefined,
        updatedAt: new Date(r.updated_at).toISOString(),
      };
    }
    return null;
  }
  const local = loadLocalDb();
  return local.familyRoomsByPin[cleanPin] || null;
}

export async function dbUpsertFamilyRoom(
  pinCode: string,
  room: BackendFamilyRoom
): Promise<BackendFamilyRoom> {
  const cleanPin = pinCode.replace(/\D/g, '').slice(0, 4);
  const pgReady = await ensurePostgresSchemaAndSeed();
  if (pgReady) {
    const sql = getSql()!;
    await sql`
      INSERT INTO family_sessions (
        pin_code, session_id, host_name, host_phone, member_name, member_phone, is_active,
        cart1_items, cart2_items, paid_order_id, paid_by_name, paid_at, paid_exit_pass, updated_at
      )
      VALUES (
        ${cleanPin},
        ${room.session.sessionId},
        ${room.session.hostName},
        ${room.session.hostPhone},
        ${room.session.memberName},
        ${room.session.memberPhone || null},
        ${room.session.isActive},
        ${JSON.stringify(room.cart1Items)}::jsonb,
        ${JSON.stringify(room.cart2Items)}::jsonb,
        ${room.paidOrderId || null},
        ${room.paidByName || null},
        ${room.paidAt || null},
        ${room.paidExitPass ? JSON.stringify(room.paidExitPass) : null}::jsonb,
        NOW()
      )
      ON CONFLICT (pin_code) DO UPDATE SET
        session_id = EXCLUDED.session_id,
        host_name = EXCLUDED.host_name,
        host_phone = EXCLUDED.host_phone,
        member_name = EXCLUDED.member_name,
        member_phone = EXCLUDED.member_phone,
        is_active = EXCLUDED.is_active,
        cart1_items = EXCLUDED.cart1_items,
        cart2_items = EXCLUDED.cart2_items,
        paid_order_id = EXCLUDED.paid_order_id,
        paid_by_name = EXCLUDED.paid_by_name,
        paid_at = EXCLUDED.paid_at,
        paid_exit_pass = EXCLUDED.paid_exit_pass,
        updated_at = NOW()
    `;
  }
  if (pgReady) return room;
  const local = loadLocalDb();
  local.familyRoomsByPin[cleanPin] = room;
  saveLocalDb(local);
  return room;
}

export async function dbMarkFamilyRoomPaid(
  familySessionCodeOrPin: string,
  exitPass: BackendExitPass
): Promise<void> {
  const cleanPin = String(familySessionCodeOrPin || '')
    .replace(/\D/g, '')
    .slice(-4);
  if (!/^\d{4}$/.test(cleanPin)) return;

  const paidByName = exitPass.customerName || 'Family Member';
  const paidAtIso = new Date().toISOString();
  const pgReady = await ensurePostgresSchemaAndSeed();
  if (pgReady) {
    const sql = getSql()!;
    await sql`
      UPDATE family_sessions
      SET
        paid_order_id = ${exitPass.orderId},
        paid_by_name = ${paidByName},
        paid_at = NOW(),
        paid_exit_pass = ${JSON.stringify(exitPass)}::jsonb,
        updated_at = NOW()
      WHERE pin_code = ${cleanPin}
    `;
  }
  if (pgReady) return;
  const local = loadLocalDb();
  const room = local.familyRoomsByPin?.[cleanPin];
  if (room) {
    room.paidOrderId = exitPass.orderId;
    room.paidByName = paidByName;
    room.paidAt = paidAtIso;
    room.paidExitPass = exitPass;
    room.updatedAt = paidAtIso;
    saveLocalDb(local);
  }
}

export async function dbSaveOrder(pass: BackendExitPass): Promise<BackendExitPass> {
  const pgReady = await ensurePostgresSchemaAndSeed();
  if (pgReady) {
    const sql = getSql()!;
    await sql`
      INSERT INTO orders (
        order_id, store_name, store_gstin, customer_name, customer_phone, customer_trust_score,
        payment_method, upi_ref, signature, total_price, total_mrp, total_savings, promo_savings,
        total_item_count, cart_weight_grams, is_family_order, family_session_code,
        cart1_item_count, cart1_weight_grams, cart2_item_count, cart2_weight_grams,
        audit_items, all_paid_items, security_flags, actual_physical_items, exit_verified,
        requires_counter_checkout, verification_mode, counter_status, physical_bill_ref, counter_resolution_type,
        razorpay_order_id, razorpay_payment_id, payment_status,
        razorpay_refund_id, refund_status, refund_amount, payment_events
      ) VALUES (
        ${pass.orderId},
        ${pass.storeName},
        ${pass.storeGstin || null},
        ${pass.customerName || 'Verified Shopper'},
        ${pass.customerPhone || '9820411290'},
        ${pass.customerTrustScore ?? 95},
        ${pass.paymentMethod || 'ExpressWallet'},
        ${pass.upiRef},
        ${pass.signature},
        ${pass.totalPrice},
        ${pass.totalMrp},
        ${pass.totalSavings},
        ${pass.promoSavings ?? 0},
        ${pass.totalItemCount},
        ${pass.cartWeightGrams},
        ${Boolean(pass.isFamilyOrder)},
        ${pass.familySessionCode || null},
        ${pass.cart1ItemCount ?? 0},
        ${pass.cart1WeightGrams ?? 0},
        ${pass.cart2ItemCount ?? 0},
        ${pass.cart2WeightGrams ?? 0},
        ${JSON.stringify(pass.auditItems)}::jsonb,
        ${JSON.stringify(pass.allPaidItems || [])}::jsonb,
        ${JSON.stringify(pass.securityFlags || [])}::jsonb,
        ${JSON.stringify(pass.actualPhysicalItemsInCart || [])}::jsonb,
        ${Boolean(pass.exitVerified)},
        ${Boolean(pass.requiresCounterCheckout)},
        ${pass.verificationMode || 'QR_GATE_SCAN'},
        ${pass.counterStatus || 'NONE'},
        ${pass.physicalBillRef || null},
        ${pass.counterResolutionType || null},
        ${pass.razorpayOrderId || null},
        ${pass.razorpayPaymentId || null},
        ${pass.paymentStatus || 'PAID'},
        ${pass.razorpayRefundId || null},
        ${pass.refundStatus || null},
        ${pass.refundAmount ?? null},
        ${JSON.stringify(pass.paymentEvents || [])}::jsonb
      )
      ON CONFLICT (order_id) DO UPDATE SET
        audit_items = EXCLUDED.audit_items,
        all_paid_items = EXCLUDED.all_paid_items,
        security_flags = EXCLUDED.security_flags,
        actual_physical_items = EXCLUDED.actual_physical_items,
        exit_verified = EXCLUDED.exit_verified,
        requires_counter_checkout = EXCLUDED.requires_counter_checkout,
        verification_mode = EXCLUDED.verification_mode,
        counter_status = EXCLUDED.counter_status,
        physical_bill_ref = EXCLUDED.physical_bill_ref,
        counter_resolution_type = EXCLUDED.counter_resolution_type,
        razorpay_order_id = COALESCE(EXCLUDED.razorpay_order_id, orders.razorpay_order_id),
        razorpay_payment_id = COALESCE(EXCLUDED.razorpay_payment_id, orders.razorpay_payment_id),
        payment_status = EXCLUDED.payment_status,
        razorpay_refund_id = COALESCE(EXCLUDED.razorpay_refund_id, orders.razorpay_refund_id),
        refund_status = COALESCE(EXCLUDED.refund_status, orders.refund_status),
        refund_amount = COALESCE(EXCLUDED.refund_amount, orders.refund_amount),
        payment_events = EXCLUDED.payment_events
    `;
  }
  if (pgReady) {
    await syncOrder(pass.orderId);
    return pass;
  }
  const local = loadLocalDb();
  local.ordersById[pass.orderId] = pass;
  saveLocalDb(local);
  return pass;
}

function mapRowToExitPass(r: any): BackendExitPass {
  return {
    type: 'EXPRESSCART_EXIT_PASS',
    orderId: r.order_id,
    storeName: r.store_name,
    branchId: r.branch_id || undefined,
    orgId: r.org_id || undefined,
    storeGstin: r.store_gstin || undefined,
    timestamp: new Date(r.created_at).toISOString(),
    upiRef: r.upi_ref,
    paymentMethod: r.payment_method,
    customerName: r.customer_name,
    customerPhone: r.customer_phone,
    customerTrustScore: Number(r.customer_trust_score),
    signature: r.signature,
    totalPrice: Number(r.total_price),
    totalMrp: Number(r.total_mrp),
    totalSavings: Number(r.total_savings),
    promoSavings: Number(r.promo_savings),
    totalItemCount: Number(r.total_item_count),
    cartWeightGrams: Number(r.cart_weight_grams),
    isFamilyOrder: Boolean(r.is_family_order),
    familySessionCode: r.family_session_code || undefined,
    cart1ItemCount: Number(r.cart1_item_count),
    cart1WeightGrams: Number(r.cart1_weight_grams),
    cart2ItemCount: Number(r.cart2_item_count),
    cart2WeightGrams: Number(r.cart2_weight_grams),
    auditItems: Array.isArray(r.audit_items) ? r.audit_items : [],
    allPaidItems: Array.isArray(r.all_paid_items) ? r.all_paid_items : [],
    securityFlags: Array.isArray(r.security_flags) ? r.security_flags : [],
    actualPhysicalItemsInCart: Array.isArray(r.actual_physical_items)
      ? r.actual_physical_items
      : [],
    exitVerified: Boolean(r.exit_verified),
    verifiedByStaffId: r.verified_by_staff_id || undefined,
    verifiedAt: r.verified_at ? new Date(r.verified_at).toISOString() : undefined,
    requiresCounterCheckout: Boolean(r.requires_counter_checkout),
    verificationMode: r.verification_mode || 'QR_GATE_SCAN',
    counterStatus: r.counter_status || 'NONE',
    physicalBillRef: r.physical_bill_ref || undefined,
    counterResolutionType: r.counter_resolution_type || undefined,
    razorpayOrderId: r.razorpay_order_id || undefined,
    razorpayPaymentId: r.razorpay_payment_id || undefined,
    paymentStatus: r.payment_status || 'PAID',
    razorpayRefundId: r.razorpay_refund_id || undefined,
    refundStatus: r.refund_status || undefined,
    refundAmount: r.refund_amount !== null && r.refund_amount !== undefined ? Number(r.refund_amount) : undefined,
    paymentEvents: Array.isArray(r.payment_events) ? r.payment_events : [],
  };
}

export async function dbGetOrder(orderId: string): Promise<BackendExitPass | null> {
  const pgReady = await ensurePostgresSchemaAndSeed();
  if (pgReady) {
    const sql = getSql()!;
    const rows = await sql`SELECT * FROM orders WHERE order_id = ${orderId} LIMIT 1`;
    if (rows.length > 0) {
      return mapRowToExitPass(rows[0]);
    }
  }
  if (pgReady) return null;
  const local = loadLocalDb();
  return local.ordersById[orderId] || null;
}

export async function dbGetOrderByRazorpayId(
  razorpayOrderId: string
): Promise<BackendExitPass | null> {
  const pgReady = await ensurePostgresSchemaAndSeed();
  if (pgReady) {
    const sql = getSql()!;
    const rows =
      await sql`SELECT * FROM orders WHERE razorpay_order_id = ${razorpayOrderId} LIMIT 1`;
    if (rows.length > 0) {
      return mapRowToExitPass(rows[0]);
    }
  }
  if (pgReady) return null;
  const local = loadLocalDb();
  const match = Object.values(local.ordersById).find(
    (o) => o.razorpayOrderId === razorpayOrderId
  );
  return match || null;
}

export async function dbMarkOrderPaidByRazorpayId(params: {
  razorpayOrderId: string;
  razorpayPaymentId: string;
  eventEntry?: PaymentEventEntry;
}): Promise<BackendExitPass | null> {
  return dbRecordRazorpayPaymentEvent({
    razorpayOrderId: params.razorpayOrderId,
    razorpayPaymentId: params.razorpayPaymentId,
    nextStatus: 'PAID',
    eventEntry: params.eventEntry || {
      event: 'payment.verified',
      status: 'PAID',
      paymentId: params.razorpayPaymentId,
      timestamp: new Date().toISOString(),
    },
  });
}

export async function dbRecordRazorpayPaymentEvent(params: {
  razorpayOrderId: string;
  razorpayPaymentId?: string;
  nextStatus?: 'PENDING' | 'PAID' | 'FAILED';
  eventEntry: PaymentEventEntry;
}): Promise<{ order: BackendExitPass; duplicate: boolean } extends never ? never : BackendExitPass | null> {
  const existing = await dbGetOrderByRazorpayId(params.razorpayOrderId);
  if (!existing) return null;

  const currentEvents = Array.isArray(existing.paymentEvents)
    ? existing.paymentEvents
    : [];
  const isDuplicate =
    Boolean(params.eventEntry.eventId) &&
    currentEvents.some((e) => e.eventId === params.eventEntry.eventId);

  if (isDuplicate) {
    return existing;
  }

  const nextEvents = [...currentEvents, params.eventEntry];
  // Never downgrade an already PAID order back to PENDING or FAILED
  const resolvedStatus =
    existing.paymentStatus === 'PAID'
      ? 'PAID'
      : params.nextStatus || existing.paymentStatus || 'PENDING';
  const resolvedPaymentId =
    params.razorpayPaymentId || existing.razorpayPaymentId;
  const resolvedUpiRef =
    resolvedStatus === 'PAID' && resolvedPaymentId
      ? resolvedPaymentId
      : existing.upiRef;

  const pgReady = await ensurePostgresSchemaAndSeed();
  if (pgReady) {
    const sql = getSql()!;
    const rows = await sql`
      UPDATE orders
      SET
        payment_status = ${resolvedStatus},
        razorpay_payment_id = COALESCE(${resolvedPaymentId || null}, razorpay_payment_id),
        upi_ref = ${resolvedUpiRef},
        payment_events = ${JSON.stringify(nextEvents)}::jsonb
      WHERE razorpay_order_id = ${params.razorpayOrderId}
      RETURNING *
    `;
    if (rows.length > 0) {
      const mapped = mapRowToExitPass(rows[0]);
      if (resolvedStatus === 'PAID' && mapped.familySessionCode) {
        await dbMarkFamilyRoomPaid(mapped.familySessionCode, mapped);
      }
      await syncOrder(mapped.orderId);
      return mapped;
    }
  }

  if (pgReady) return null;
  const local = loadLocalDb();
  const localExisting = Object.values(local.ordersById).find(
    (o) => o.razorpayOrderId === params.razorpayOrderId
  );
  if (localExisting) {
    localExisting.paymentStatus = resolvedStatus;
    if (resolvedPaymentId) localExisting.razorpayPaymentId = resolvedPaymentId;
    localExisting.upiRef = resolvedUpiRef;
    localExisting.paymentEvents = nextEvents;
    saveLocalDb(local);
    if (resolvedStatus === 'PAID' && localExisting.familySessionCode) {
      await dbMarkFamilyRoomPaid(localExisting.familySessionCode, localExisting);
    }
    return localExisting;
  }
  return null;
}

export async function dbMarkOrderVerified(
  orderId: string,
  staffId: string
): Promise<BackendExitPass | null> {
  const pgReady = await ensurePostgresSchemaAndSeed();
  if (pgReady) {
    const sql = getSql()!;
    const rows = await sql`
      UPDATE orders
      SET
        exit_verified = TRUE,
        verification_mode = COALESCE(verification_mode, 'QR_GATE_SCAN'),
        verified_by_staff_id = ${staffId},
        verified_at = NOW()
      WHERE order_id = ${orderId}
      RETURNING *
    `;
    if (rows.length > 0) {
      await syncOrder(rows[0].order_id);
      return mapRowToExitPass(rows[0]);
    }
  }
  if (pgReady) return null;
  const local = loadLocalDb();
  const existing = local.ordersById[orderId];
  if (existing) {
    existing.exitVerified = true;
    existing.verificationMode =
      existing.verificationMode === 'PHYSICAL_COUNTER_BILL'
        ? 'PHYSICAL_COUNTER_BILL'
        : 'QR_GATE_SCAN';
    existing.verifiedByStaffId = staffId;
    existing.verifiedAt = new Date().toISOString();
    saveLocalDb(local);
    return existing;
  }
  return null;
}

export async function dbSendOrderToCounter(
  orderId: string
): Promise<BackendExitPass | null> {
  const pgReady = await ensurePostgresSchemaAndSeed();
  if (pgReady) {
    const sql = getSql()!;
    const rows = await sql`
      UPDATE orders
      SET
        requires_counter_checkout = TRUE,
        verification_mode = 'COUNTER_HANDOFF',
        counter_status = 'SENT_TO_COUNTER'
      WHERE order_id = ${orderId}
      RETURNING *
    `;
    if (rows.length > 0) {
      await syncOrder(rows[0].order_id);
      return mapRowToExitPass(rows[0]);
    }
  }
  if (pgReady) return null;
  const local = loadLocalDb();
  const existing = local.ordersById[orderId];
  if (existing) {
    existing.requiresCounterCheckout = true;
    existing.verificationMode = 'COUNTER_HANDOFF';
    existing.counterStatus = 'SENT_TO_COUNTER';
    saveLocalDb(local);
    return existing;
  }
  return null;
}

export async function dbGetOrderByRazorpayPaymentId(
  razorpayPaymentId: string
): Promise<BackendExitPass | null> {
  const cleanId = String(razorpayPaymentId || '').trim();
  if (!cleanId) return null;
  const pgReady = await ensurePostgresSchemaAndSeed();
  if (pgReady) {
    const sql = getSql()!;
    const rows =
      await sql`SELECT * FROM orders WHERE razorpay_payment_id = ${cleanId} LIMIT 1`;
    if (rows.length > 0) {
      return mapRowToExitPass(rows[0]);
    }
  }
  if (pgReady) return null;
  const local = loadLocalDb();
  const match = Object.values(local.ordersById).find(
    (o) => o.razorpayPaymentId === cleanId
  );
  return match || null;
}

export async function dbUpdateOrderRefundStatus(params: {
  razorpayPaymentId: string;
  razorpayRefundId: string;
  refundStatus: 'PROCESSED' | 'FAILED';
  refundAmount?: number;
  eventEntry: PaymentEventEntry;
}): Promise<BackendExitPass | null> {
  const existing = await dbGetOrderByRazorpayPaymentId(params.razorpayPaymentId);
  if (!existing) return null;

  const currentEvents = Array.isArray(existing.paymentEvents)
    ? existing.paymentEvents
    : [];
  const isDuplicate =
    Boolean(params.eventEntry.eventId) &&
    currentEvents.some((e) => e.eventId === params.eventEntry.eventId);
  if (isDuplicate) {
    return existing;
  }

  const nextEvents = [...currentEvents, params.eventEntry];
  const resolvedAmount =
    params.refundAmount !== undefined ? params.refundAmount : existing.refundAmount;

  const pgReady = await ensurePostgresSchemaAndSeed();
  if (pgReady) {
    const sql = getSql()!;
    const rows = await sql`
      UPDATE orders
      SET
        razorpay_refund_id = COALESCE(${params.razorpayRefundId || null}, razorpay_refund_id),
        refund_status = ${params.refundStatus},
        refund_amount = COALESCE(${resolvedAmount ?? null}, refund_amount),
        payment_events = ${JSON.stringify(nextEvents)}::jsonb
      WHERE razorpay_payment_id = ${params.razorpayPaymentId}
      RETURNING *
    `;
    if (rows.length > 0) {
      const mapped = mapRowToExitPass(rows[0]);
      await syncOrder(mapped.orderId);
      return mapped;
    }
  }

  if (pgReady) return null;
  const local = loadLocalDb();
  const localExisting = Object.values(local.ordersById).find(
    (o) => o.razorpayPaymentId === params.razorpayPaymentId
  );
  if (localExisting) {
    localExisting.razorpayRefundId = params.razorpayRefundId;
    localExisting.refundStatus = params.refundStatus;
    if (resolvedAmount !== undefined) localExisting.refundAmount = resolvedAmount;
    localExisting.paymentEvents = nextEvents;
    saveLocalDb(local);
    return localExisting;
  }
  return null;
}

export async function dbVerifyOrderWithPhysicalBill(params: {
  orderId: string;
  physicalBillRef: string;
  resolutionType:
    | 'COUNTER_HANDOFF_PAID'
    | 'COUNTER_ADDON_PAID'
    | 'COUNTER_FULL_REBILL_REFUND';
  staffId: string;
  razorpayRefundId?: string;
  refundStatus?: 'PROCESSED' | 'INITIATED' | 'FAILED' | 'NOT_APPLICABLE';
  refundAmount?: number;
  paymentEvent?: PaymentEventEntry;
}): Promise<BackendExitPass | null> {
  const pgReady = await ensurePostgresSchemaAndSeed();
  if (pgReady) {
    const sql = getSql()!;
    const existingRows =
      await sql`SELECT * FROM orders WHERE order_id = ${params.orderId} LIMIT 1`;
    if (existingRows.length > 0) {
      const existing = mapRowToExitPass(existingRows[0]);
      const nextEvents = [...(existing.paymentEvents || [])];
      if (params.paymentEvent) {
        const alreadyLogged =
          params.paymentEvent.paymentId &&
          nextEvents.some(
            (e) =>
              e.event === params.paymentEvent!.event &&
              e.paymentId === params.paymentEvent!.paymentId
          );
        if (!alreadyLogged) {
          nextEvents.push(params.paymentEvent);
        }
      }
      const rows = await sql`
        UPDATE orders
        SET
          exit_verified = TRUE,
          requires_counter_checkout = TRUE,
          verification_mode = 'PHYSICAL_COUNTER_BILL',
          counter_status = 'CLEARED_PHYSICAL_BILL',
          physical_bill_ref = ${params.physicalBillRef},
          counter_resolution_type = ${params.resolutionType},
          verified_by_staff_id = ${params.staffId},
          verified_at = NOW(),
          razorpay_refund_id = COALESCE(${params.razorpayRefundId || null}, razorpay_refund_id),
          refund_status = COALESCE(${params.refundStatus || null}, refund_status),
          refund_amount = COALESCE(${params.refundAmount ?? null}, refund_amount),
          payment_events = ${JSON.stringify(nextEvents)}::jsonb
        WHERE order_id = ${params.orderId}
        RETURNING *
      `;
      if (rows.length > 0) {
        const mapped = mapRowToExitPass(rows[0]);
        await syncOrder(mapped.orderId);
        return mapped;
      }
    }
  }
  if (pgReady) return null;
  const local = loadLocalDb();
  const existing = local.ordersById[params.orderId];
  if (existing) {
    existing.exitVerified = true;
    existing.requiresCounterCheckout = true;
    existing.verificationMode = 'PHYSICAL_COUNTER_BILL';
    existing.counterStatus = 'CLEARED_PHYSICAL_BILL';
    existing.physicalBillRef = params.physicalBillRef;
    existing.counterResolutionType = params.resolutionType;
    existing.verifiedByStaffId = params.staffId;
    existing.verifiedAt = new Date().toISOString();
    if (params.razorpayRefundId) {
      existing.razorpayRefundId = params.razorpayRefundId;
    }
    if (params.refundStatus) {
      existing.refundStatus = params.refundStatus;
    }
    if (params.refundAmount !== undefined) {
      existing.refundAmount = params.refundAmount;
    }
    if (params.paymentEvent) {
      existing.paymentEvents = [...(existing.paymentEvents || []), params.paymentEvent];
    }
    saveLocalDb(local);
    return existing;
  }
  return null;
}

export async function dbGetRecentOrders(phone?: string): Promise<BackendExitPass[]> {
  const cleanPhone = phone ? phone.replace(/\D/g, '').slice(-10) : '';
  const pgReady = await ensurePostgresSchemaAndSeed();
  if (pgReady) {
    const sql = getSql()!;
    const rows = cleanPhone
      ? await sql`SELECT * FROM orders WHERE customer_phone = ${cleanPhone} ORDER BY created_at DESC LIMIT 25`
      : await sql`SELECT * FROM orders ORDER BY created_at DESC LIMIT 25`;
    return rows.map(mapRowToExitPass);
  }
  const local = loadLocalDb();
  const all = Object.values(local.ordersById).reverse();
  if (cleanPhone) {
    return all.filter((o) => o.customerPhone === cleanPhone).slice(0, 25);
  }
  return all.slice(0, 25);
}

export async function dbSaveOtpChallenge(
  phone: string,
  otpHash: string,
  otpSalt: string,
  expiresAtIso: string
): Promise<BackendOtpChallenge> {
  const cleanPhone = phone.replace(/\D/g, '').slice(-10);
  const challenge: BackendOtpChallenge = {
    phone: cleanPhone,
    otpHash,
    otpSalt,
    expiresAt: expiresAtIso,
    attempts: 0,
    lastSentAt: new Date().toISOString(),
  };

  const pgReady = await ensurePostgresSchemaAndSeed();
  if (pgReady) {
    const sql = getSql()!;
    await sql`
      INSERT INTO otp_challenges (phone, otp_hash, otp_salt, expires_at, attempts, last_sent_at)
      VALUES (${cleanPhone}, ${otpHash}, ${otpSalt}, ${expiresAtIso}::timestamptz, 0, NOW())
      ON CONFLICT (phone) DO UPDATE SET
        otp_hash = EXCLUDED.otp_hash,
        otp_salt = EXCLUDED.otp_salt,
        expires_at = EXCLUDED.expires_at,
        attempts = 0,
        last_sent_at = NOW()
    `;
  }

  if (pgReady) return challenge;
  const local = loadLocalDb();
  if (!local.otpChallengesByPhone) local.otpChallengesByPhone = {};
  local.otpChallengesByPhone[cleanPhone] = challenge;
  saveLocalDb(local);
  return challenge;
}

export async function dbGetOtpChallenge(
  phone: string
): Promise<BackendOtpChallenge | null> {
  const cleanPhone = phone.replace(/\D/g, '').slice(-10);
  const pgReady = await ensurePostgresSchemaAndSeed();
  if (pgReady) {
    const sql = getSql()!;
    const rows =
      await sql`SELECT * FROM otp_challenges WHERE phone = ${cleanPhone} LIMIT 1`;
    if (rows.length > 0) {
      const r = rows[0];
      return {
        phone: r.phone,
        otpHash: r.otp_hash,
        otpSalt: r.otp_salt,
        expiresAt: new Date(r.expires_at).toISOString(),
        attempts: Number(r.attempts) || 0,
        lastSentAt: new Date(r.last_sent_at).toISOString(),
      };
    }
    return null;
  }

  const local = loadLocalDb();
  return local.otpChallengesByPhone?.[cleanPhone] || null;
}

export async function dbIncrementOtpAttempts(phone: string): Promise<number> {
  const cleanPhone = phone.replace(/\D/g, '').slice(-10);
  const pgReady = await ensurePostgresSchemaAndSeed();
  if (pgReady) {
    const sql = getSql()!;
    const rows = await sql`
      UPDATE otp_challenges
      SET attempts = attempts + 1
      WHERE phone = ${cleanPhone}
      RETURNING attempts
    `;
    if (rows.length > 0) {
      return Number(rows[0].attempts) || 1;
    }
  }

  if (pgReady) return 0;
  const local = loadLocalDb();
  const existing = local.otpChallengesByPhone?.[cleanPhone];
  if (existing) {
    existing.attempts = (existing.attempts || 0) + 1;
    saveLocalDb(local);
    return existing.attempts;
  }
  return 0;
}

export async function dbDeleteOtpChallenge(phone: string): Promise<void> {
  const cleanPhone = phone.replace(/\D/g, '').slice(-10);
  const pgReady = await ensurePostgresSchemaAndSeed();
  if (pgReady) {
    const sql = getSql()!;
    await sql`DELETE FROM otp_challenges WHERE phone = ${cleanPhone}`;
  }

  if (pgReady) return;
  const local = loadLocalDb();
  if (local.otpChallengesByPhone?.[cleanPhone]) {
    delete local.otpChallengesByPhone[cleanPhone];
    saveLocalDb(local);
  }
}

// ---------------------------------------------------------------------------
// Staff. From Phase 2c the multi-store `staff` table (migration 002) is the
// source of truth for branch and role. The legacy `staff_accounts` row is
// kept in step so an older deploy can still sign staff in after a rollback.
// ---------------------------------------------------------------------------

let _multistoreReady = false;
let _multistoreCheckedAt = 0;

/** True once migrations 002+ have been applied (re-checked at most once a minute). */
async function multistoreTablesReady(): Promise<boolean> {
  if (_multistoreReady) return true;
  if (Date.now() - _multistoreCheckedAt < 60_000) return false;
  _multistoreCheckedAt = Date.now();
  const sql = getSql();
  if (!sql) return false;
  try {
    const rows = (await sql`
      SELECT (to_regclass('public.staff') IS NOT NULL
          AND to_regclass('public.branches') IS NOT NULL
          AND to_regclass('public.audit_log') IS NOT NULL) AS ok
    `) as any[];
    _multistoreReady = Boolean(rows[0]?.ok);
  } catch {
    _multistoreReady = false;
  }
  return _multistoreReady;
}

export class StaffWriteError extends Error {
  constructor(
    public code: 'BRANCH_NOT_FOUND' | 'PHONE_TAKEN' | 'INVALID_ROLE',
    message: string
  ) {
    super(message);
  }
}

function legacyRole(isManager: boolean | undefined): StaffRole {
  return isManager ? 'BRANCH_MANAGER' : 'GUARD';
}

function mapStaffRow(r: any): BackendStaffAccount {
  const role = (STAFF_ROLES.includes(r.role) ? r.role : 'GUARD') as StaffRole;
  return {
    id: r.id,
    orgId: r.org_id,
    orgSlug: r.org_slug,
    branchId: r.branch_id ?? null,
    role,
    employeeId: r.employee_id,
    phone: r.phone,
    name: r.name,
    assignedStore: r.branch_name || '',
    pinHash: r.pin_hash,
    pinSalt: r.pin_salt,
    isActive: Boolean(r.is_active),
    isManager: isManagerRole(role),
  };
}

export async function dbGetStaffByEmployeeId(
  employeeId: string
): Promise<BackendStaffAccount | null> {
  const cleanEmp = String(employeeId || '').trim().toUpperCase();
  if (!cleanEmp) return null;

  const pgReady = await ensurePostgresSchemaAndSeed();
  if (pgReady) {
    const sql = getSql()!;
    if (await multistoreTablesReady()) {
      const rows = (await sql`
        SELECT s.*, b.name AS branch_name, o.slug AS org_slug
        FROM staff s
        JOIN organizations o ON o.id = s.org_id
        LEFT JOIN branches b ON b.id = s.branch_id
        WHERE upper(s.employee_id) = ${cleanEmp}
        ORDER BY s.is_active DESC, s.updated_at DESC
        LIMIT 1
      `) as any[];
      if (rows.length > 0) return mapStaffRow(rows[0]);
    }
    // Not in the staff table yet (e.g. created by an older deploy): legacy row.
    const rows =
      await sql`SELECT * FROM staff_accounts WHERE UPPER(employee_id) = ${cleanEmp} LIMIT 1`;
    if (rows.length > 0) {
      const r = rows[0];
      return {
        employeeId: r.employee_id,
        phone: r.phone,
        name: r.name,
        assignedStore: r.assigned_store,
        pinHash: r.pin_hash,
        pinSalt: r.pin_salt,
        isActive: Boolean(r.is_active),
        isManager: Boolean(r.is_manager),
        role: legacyRole(Boolean(r.is_manager)),
      };
    }
    return null;
  }

  const local = loadLocalDb();
  const found = local.staffByEmpId?.[cleanEmp];
  if (!found) return null;
  const role = found.role ?? legacyRole(found.isManager);
  return { ...found, role, isManager: isManagerRole(role) };
}

/**
 * Creates or updates a staff account. The branch comes from `branchId`, or
 * else from `assignedStore` matched against branch names. Moving someone to
 * another chain deactivates their row in the old one.
 */
export async function dbUpsertStaffAccount(
  staff: BackendStaffAccount
): Promise<BackendStaffAccount> {
  const role: StaffRole = staff.role ?? legacyRole(staff.isManager);
  if (!STAFF_ROLES.includes(role)) {
    throw new StaffWriteError('INVALID_ROLE', `Unknown staff role: ${role}`);
  }
  const normalized: BackendStaffAccount = {
    ...staff,
    role,
    isManager: isManagerRole(role),
    employeeId: staff.employeeId.trim().toUpperCase(),
    phone: staff.phone.replace(/\D/g, '').slice(-10),
    name: staff.name.trim(),
    assignedStore: String(staff.assignedStore || '').trim(),
  };

  const pgReady = await ensurePostgresSchemaAndSeed();
  if (pgReady) {
    const sql = getSql()!;
    const multistore = await multistoreTablesReady();
    let branch: any = null;
    if (multistore) {
      const branchRows = (normalized.branchId
        ? await sql`
            SELECT b.id, b.org_id, b.name, o.slug AS org_slug FROM branches b
            JOIN organizations o ON o.id = b.org_id
            WHERE b.id::text = ${normalized.branchId}`
        : await sql`
            SELECT b.id, b.org_id, b.name, o.slug AS org_slug FROM branches b
            JOIN organizations o ON o.id = b.org_id
            WHERE b.is_active AND (lower(trim(b.name)) = lower(${normalized.assignedStore})
               OR lower(trim(b.short_name)) = lower(${normalized.assignedStore}))
            ORDER BY b.created_at LIMIT 1`) as any[];
      branch = branchRows[0];
      if (!branch) {
        throw new StaffWriteError(
          'BRANCH_NOT_FOUND',
          `No branch matches "${normalized.branchId || normalized.assignedStore}".`
        );
      }
      normalized.orgId = branch.org_id;
      normalized.orgSlug = branch.org_slug;
      normalized.branchId = branch.id;
      normalized.assignedStore = branch.name;
    }

    const phoneTaken = (err: any) =>
      err?.code === '23505' && /phone/i.test(String(err?.constraint || err?.detail || err?.message));
    try {
      // Legacy row first: its phone number is unique across all chains, so a
      // clash fails here before the staff table is touched.
      await sql`
        INSERT INTO staff_accounts (employee_id, phone, name, assigned_store, pin_hash, pin_salt, is_active, is_manager)
        VALUES (
          ${normalized.employeeId},
          ${normalized.phone},
          ${normalized.name},
          ${normalized.assignedStore},
          ${normalized.pinHash},
          ${normalized.pinSalt},
          ${normalized.isActive},
          ${normalized.isManager}
        )
        ON CONFLICT (employee_id) DO UPDATE SET
          phone = EXCLUDED.phone,
          name = EXCLUDED.name,
          assigned_store = EXCLUDED.assigned_store,
          pin_hash = EXCLUDED.pin_hash,
          pin_salt = EXCLUDED.pin_salt,
          is_active = EXCLUDED.is_active,
          is_manager = EXCLUDED.is_manager
      `;
      if (branch) {
        await sql`
          UPDATE staff SET is_active = FALSE, updated_at = NOW()
          WHERE upper(employee_id) = ${normalized.employeeId} AND org_id <> ${branch.org_id}`;
        const staffRows = (await sql`
          INSERT INTO staff (org_id, branch_id, employee_id, name, phone, role, pin_hash, pin_salt, is_active)
          VALUES (${branch.org_id}, ${branch.id}, ${normalized.employeeId}, ${normalized.name},
                  ${normalized.phone}, ${role}, ${normalized.pinHash}, ${normalized.pinSalt},
                  ${normalized.isActive})
          ON CONFLICT (org_id, employee_id) DO UPDATE SET
            branch_id = EXCLUDED.branch_id,
            name = EXCLUDED.name,
            phone = EXCLUDED.phone,
            role = EXCLUDED.role,
            pin_hash = EXCLUDED.pin_hash,
            pin_salt = EXCLUDED.pin_salt,
            is_active = EXCLUDED.is_active,
            updated_at = NOW()
          RETURNING id`) as any[];
        normalized.id = staffRows[0]?.id;
      }
    } catch (err: any) {
      if (phoneTaken(err)) {
        throw new StaffWriteError('PHONE_TAKEN', 'Another staff account already uses that phone number.');
      }
      throw err;
    }
    return normalized;
  }

  const local = loadLocalDb();
  if (!local.staffByEmpId) local.staffByEmpId = buildDefaultStaffByEmpId();
  local.staffByEmpId[normalized.employeeId] = normalized;
  saveLocalDb(local);
  return normalized;
}

/** Best effort: records the time of a successful staff sign-in. */
export async function dbRecordStaffLogin(staffId: string | undefined): Promise<void> {
  if (!staffId) return;
  const pgReady = await ensurePostgresSchemaAndSeed().catch(() => false);
  if (!pgReady || !(await multistoreTablesReady())) return;
  await getSql()!`UPDATE staff SET last_login_at = NOW() WHERE id::text = ${staffId}`.catch(() => {});
}

export interface BranchSummary {
  id: string;
  name: string;
  shortName: string | null;
  orgName: string;
  isActive: boolean;
}

/** All branches, for the staff admin CLI. Empty without the multi-store tables. */
export async function dbListBranches(): Promise<BranchSummary[]> {
  const pgReady = await ensurePostgresSchemaAndSeed();
  if (!pgReady || !(await multistoreTablesReady())) return [];
  const rows = (await getSql()!`
    SELECT b.id, b.name, b.short_name, b.is_active, o.name AS org_name
    FROM branches b JOIN organizations o ON o.id = b.org_id
    ORDER BY o.name, b.name`) as any[];
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    shortName: r.short_name,
    orgName: r.org_name,
    isActive: Boolean(r.is_active),
  }));
}

// ---------------------------------------------------------------------------
// Audit log
// ---------------------------------------------------------------------------

export interface AuditEntry {
  orgId?: string | null;
  branchId?: string | null;
  actorType: 'STAFF' | 'SHOPPER' | 'SYSTEM' | 'PLATFORM';
  actorId?: string | null;
  action: string;
  entity: string;
  entityId?: string | null;
  before?: unknown;
  after?: unknown;
  ip?: string | null;
  createdAt?: string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const asUuid = (v: unknown) => (typeof v === 'string' && UUID_RE.test(v) ? v : null);
const asJson = (v: unknown) => (v === undefined ? null : JSON.stringify(v));

/**
 * Records a sensitive action. Never throws: a failed audit write is logged
 * and must not fail the action itself.
 */
export async function dbWriteAudit(entry: AuditEntry): Promise<void> {
  try {
    const pgReady = await ensurePostgresSchemaAndSeed();
    if (pgReady) {
      if (!(await multistoreTablesReady())) return;
      await getSql()!`
        INSERT INTO audit_log (org_id, branch_id, actor_type, actor_id, action, entity, entity_id, before, after, ip)
        VALUES (${asUuid(entry.orgId)}, ${asUuid(entry.branchId)}, ${entry.actorType}, ${entry.actorId ?? null},
                ${entry.action}, ${entry.entity}, ${entry.entityId ?? null},
                ${asJson(entry.before)}::jsonb, ${asJson(entry.after)}::jsonb, ${entry.ip ?? null})`;
      return;
    }
    const local = loadLocalDb();
    local.auditLog = [...(local.auditLog || []), { ...entry, createdAt: new Date().toISOString() }].slice(-1000);
    saveLocalDb(local);
  } catch (err: any) {
    console.error('[audit] write failed:', entry.action, err?.message || err);
  }
}

/** Most recent audit entries first. */
export async function dbListAuditLog(filter: { branchId?: string; limit?: number } = {}): Promise<AuditEntry[]> {
  const limit = Math.min(Math.max(Number(filter.limit) || 50, 1), 500);
  const pgReady = await ensurePostgresSchemaAndSeed();
  if (pgReady) {
    if (!(await multistoreTablesReady())) return [];
    const rows = (await getSql()!`
      SELECT * FROM audit_log
      WHERE (${filter.branchId ?? null}::uuid IS NULL OR branch_id = ${filter.branchId ?? null}::uuid)
      ORDER BY created_at DESC LIMIT ${limit}`) as any[];
    return rows.map((r) => ({
      orgId: r.org_id,
      branchId: r.branch_id,
      actorType: r.actor_type,
      actorId: r.actor_id,
      action: r.action,
      entity: r.entity,
      entityId: r.entity_id,
      before: r.before,
      after: r.after,
      ip: r.ip,
      createdAt: new Date(r.created_at).toISOString(),
    }));
  }
  const local = loadLocalDb();
  return [...(local.auditLog || [])]
    .filter((e) => !filter.branchId || e.branchId === filter.branchId)
    .reverse()
    .slice(0, limit);
}

/** Test helper: forget the cached "multi-store tables exist" check. */
export function _resetMultistoreCheck(): void {
  _multistoreReady = false;
  _multistoreCheckedAt = 0;
}

export function signExitPassPayload(params: {
  orderId: string;
  storeName: string;
  totalPrice: number;
  totalItemCount: number;
  cartWeightGrams: number;
  customerPhone: string;
}): string {
  const canonical = `${params.orderId}|${params.storeName}|${params.totalPrice}|${params.totalItemCount}|${params.cartWeightGrams}|${params.customerPhone}`;
  const digest = crypto
    .createHmac('sha256', getAuthSecret())
    .update(canonical)
    .digest('hex')
    .slice(0, 16)
    .toUpperCase();
  return `HMAC-SHA256-${digest}`;
}

export function verifyExitPassSignature(pass: BackendExitPass): boolean {
  // Only server-issued HMAC signatures are valid. Client-built "SIG-..." passes
  // (offline/counter drafts made on the shopper's phone) are never trusted.
  if (!pass?.signature || !pass.signature.startsWith('HMAC-SHA256-')) return false;
  const expected = signExitPassPayload({
    orderId: pass.orderId,
    storeName: pass.storeName,
    totalPrice: pass.totalPrice,
    totalItemCount: pass.totalItemCount,
    cartWeightGrams: pass.cartWeightGrams,
    customerPhone: pass.customerPhone || '9820411290',
  });
  const a = Buffer.from(pass.signature);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export {
  SEED_STORES,
  SEED_PRODUCTS,
  SEED_PRODUCTS_BY_BARCODE,
  computeBackendPromoDiscount,
};

// --- Rate limiting -----------------------------------------------------------
const _memoryRateLimits = new Map<string, { windowStart: number; hits: number }>();

/** $1 = key, $2 = window in seconds. Exported so tests can run it on a real Postgres. */
export const RATE_LIMIT_HIT_SQL = `
  INSERT INTO rate_limits (key, window_start, hits) VALUES ($1, NOW(), 1)
  ON CONFLICT (key) DO UPDATE SET
    hits = CASE WHEN rate_limits.window_start <= NOW() - make_interval(secs => $2::int)
                THEN 1 ELSE rate_limits.hits + 1 END,
    window_start = CASE WHEN rate_limits.window_start <= NOW() - make_interval(secs => $2::int)
                THEN NOW() ELSE rate_limits.window_start END
  RETURNING hits, window_start`;

/**
 * Counts one hit for `key` in a fixed window and returns the hit count and when
 * the window resets. Stored in Postgres so limits hold across serverless
 * instances; kept in memory for local development without a database.
 */
export async function dbHitRateLimit(
  key: string,
  windowSec: number
): Promise<{ hits: number; resetAt: number }> {
  const pgReady = await ensurePostgresSchemaAndSeed();
  if (pgReady) {
    const sql = getSql()!;
    const rows = (await sql.query(RATE_LIMIT_HIT_SQL, [key, windowSec])) as any[];
    if (Math.random() < 0.01) {
      await sql`DELETE FROM rate_limits WHERE window_start < NOW() - INTERVAL '2 days'`.catch(() => {});
    }
    const row = rows[0] || { hits: 1, window_start: new Date() };
    return {
      hits: Number(row.hits) || 1,
      resetAt: new Date(row.window_start).getTime() + windowSec * 1000,
    };
  }
  const now = Date.now();
  const current = _memoryRateLimits.get(key);
  if (!current || current.windowStart + windowSec * 1000 <= now) {
    _memoryRateLimits.set(key, { windowStart: now, hits: 1 });
    return { hits: 1, resetAt: now + windowSec * 1000 };
  }
  current.hits += 1;
  return { hits: current.hits, resetAt: current.windowStart + windowSec * 1000 };
}

/** Test helper: forget in-memory rate-limit counters. */
export function _resetMemoryRateLimits(): void {
  _memoryRateLimits.clear();
}

// ---------------------------------------------------------------------------
// Per-store config source (new multi-store tables, migration 002)
// ---------------------------------------------------------------------------

export interface BranchConfigSource {
  org: { id: string; slug: string; name: string; branding: unknown; settings: unknown };
  branch: { id: string; code: string; name: string; shortName: string | null; settings: unknown };
}

/**
 * Finds an active branch by its UUID, legacy store ID, name or short name.
 * Returns null if no such branch, or undefined when the multi-store tables are
 * not available (local JSON database, or migrations not applied yet).
 */
export async function dbGetBranchConfigSource(ref: string): Promise<BranchConfigSource | null | undefined> {
  const key = String(ref || '').trim();
  if (!key) return null;
  const pgReady = await ensurePostgresSchemaAndSeed();
  if (!pgReady) return undefined;
  const sql = getSql()!;
  let rows: any[];
  try {
    rows = (await sql`
      SELECT o.id AS org_id, o.slug, o.name AS org_name, o.branding, o.settings AS org_settings,
             b.id AS branch_id, b.code, b.name AS branch_name, b.short_name, b.settings AS branch_settings
      FROM branches b
      JOIN organizations o ON o.id = b.org_id
      WHERE b.is_active AND o.is_active
        AND (b.id::text = ${key} OR b.legacy_store_id = ${key} OR b.name = ${key} OR b.short_name = ${key})
      ORDER BY (b.id::text = ${key}) DESC, (b.legacy_store_id = ${key}) DESC, b.created_at
      LIMIT 1
    `) as any[];
  } catch (err: any) {
    // 42P01 = table does not exist yet (migrations not applied)
    if (err?.code === '42P01') return undefined;
    throw err;
  }
  const r = rows[0];
  if (!r) return null;
  return {
    org: { id: r.org_id, slug: r.slug, name: r.org_name, branding: r.branding, settings: r.org_settings },
    branch: { id: r.branch_id, code: r.code, name: r.branch_name, shortName: r.short_name, settings: r.branch_settings },
  };
}

// ---------------------------------------------------------------------------
// Per-branch catalogue (Phase 2c-2). The shopper app, barcode lookups and the
// bill read branch_products. Rows with source LEGACY mirror the shared
// products table (kept in step by expresscart_sync_legacy_products, migration
// 006); rows a manager edited (MANUAL / CSV) belong to that branch only.
// ---------------------------------------------------------------------------

export interface BranchRef {
  id: string;
  orgId: string;
  name: string;
  legacyStoreId: string | null;
}

/**
 * A branch by UUID, legacy store ID, name or short name. null if there is no
 * such active branch; undefined when the multi-store tables are not available.
 */
export async function dbResolveBranch(ref: string | null | undefined): Promise<BranchRef | null | undefined> {
  const key = String(ref || '').trim();
  const pgReady = await ensurePostgresSchemaAndSeed();
  if (!pgReady || !(await multistoreTablesReady())) return undefined;
  if (!key) return null;
  const rows = (await getSql()!`
    SELECT b.id, b.org_id, b.name, b.legacy_store_id
    FROM branches b JOIN organizations o ON o.id = b.org_id
    WHERE b.is_active AND o.is_active
      AND (b.id::text = ${key} OR b.legacy_store_id = ${key}
           OR lower(trim(b.name)) = lower(${key}) OR lower(trim(b.short_name)) = lower(${key}))
    ORDER BY (b.id::text = ${key}) DESC, (b.legacy_store_id = ${key}) DESC, b.created_at
    LIMIT 1`) as any[];
  const r = rows[0];
  return r ? { id: r.id, orgId: r.org_id, name: r.name, legacyStoreId: r.legacy_store_id } : null;
}

const BRANCH_PRODUCT_SELECT = `
  SELECT bp.*,
    (SELECT substring(f.code FROM 8)
       FROM offer_products op JOIN offers f ON f.id = op.offer_id
      WHERE op.branch_product_id = bp.id
        AND f.code LIKE 'LEGACY-%' AND f.is_active
        AND (f.branch_id IS NULL OR f.branch_id = bp.branch_id)
        AND (f.starts_at IS NULL OR f.starts_at <= NOW())
        AND (f.ends_at IS NULL OR f.ends_at > NOW())
      ORDER BY f.priority DESC, f.code
      LIMIT 1) AS legacy_offer
  FROM branch_products bp`;

function mapBranchProductRow(r: any): BackendCatalogItem {
  const d = (r.display && typeof r.display === 'object' ? r.display : {}) as Record<string, any>;
  const offerType = (['BOGO', 'BUY_2_EXTRA_10_OFF', 'BUY_3_GET_15_OFF'].includes(r.legacy_offer)
    ? r.legacy_offer
    : 'NONE') as OfferType;
  return {
    barcode: r.barcode,
    name: r.name,
    brand: r.brand || '',
    unit: r.unit || '',
    category: r.category || '',
    mrp: Number(r.mrp_paise) / 100,
    storePrice: Number(r.price_paise) / 100,
    weightGrams: Number(r.weight_grams) || 0,
    emoji: d.emoji || 'SK',
    bgColor: d.bgColor || '#F4F4F5',
    accentColor: d.accentColor || '#18181B',
    aisle: r.aisle || '',
    gstPercent: Number(r.gst_percent) || 0,
    offerType,
    offerTag: d.offerTag || undefined,
    packageColorHex: d.packageColorHex || '#10B981',
    packageColorName: d.packageColorName || 'Standard Pack',
    isQuickTest: Boolean(d.isQuickTest),
    isHighValueAudit: Boolean(r.is_high_value_audit),
    imageUrl: r.image_url || undefined,
    priceSource: (r.price_source as any) || 'ESTIMATED',
    stockQty: r.stock_qty === null || r.stock_qty === undefined ? undefined : Number(r.stock_qty),
  };
}

/** Active products of one branch, in the app's catalogue shape (rupees). */
export async function dbGetBranchCatalog(branchId: string): Promise<BackendCatalogItem[]> {
  const rows = (await getSql()!.query(
    `${BRANCH_PRODUCT_SELECT} WHERE bp.branch_id = $1 AND bp.is_active ORDER BY bp.category, bp.name`,
    [branchId]
  )) as any[];
  return rows.map(mapBranchProductRow);
}

/**
 * One product of a branch: the item if the branch sells it, null if the
 * branch has it switched off, undefined if the branch has no row for it.
 */
export async function dbGetBranchProduct(
  branchId: string,
  barcode: string
): Promise<BackendCatalogItem | null | undefined> {
  const clean = String(barcode || '').trim();
  if (!clean) return undefined;
  const rows = (await getSql()!.query(
    `${BRANCH_PRODUCT_SELECT} WHERE bp.branch_id = $1 AND bp.barcode = $2 LIMIT 1`,
    [branchId, clean]
  )) as any[];
  if (rows.length === 0) return undefined;
  return rows[0].is_active ? mapBranchProductRow(rows[0]) : null;
}

const LEGACY_OFFERS_FOR_ORG_SQL = `
  INSERT INTO offers (org_id, code, name, label, type, rule, priority)
  SELECT $1::uuid, 'LEGACY-' || t.legacy, t.name, t.label, t.type, t.rule::jsonb, 100
  FROM (VALUES
    ('BOGO', 'Buy 1 Get 1 Free', 'BUY 1 GET 1', 'BUY_X_GET_Y', '{"buyQty": 1, "getQty": 1, "getPercentOff": 100}'),
    ('BUY_2_EXTRA_10_OFF', 'Buy 2+ get extra 10% off', 'Buy 2+ get extra 10% off', 'BUY_N_PERCENT_OFF', '{"minQty": 2, "percentOff": 10}'),
    ('BUY_3_GET_15_OFF', 'Buy 3+ get 15% off', 'Buy 3+ get 15% off', 'BUY_N_PERCENT_OFF', '{"minQty": 3, "percentOff": 15}')
  ) AS t(legacy, name, label, type, rule)
  ON CONFLICT (org_id, code) DO NOTHING`;

/**
 * Creates or updates products for one branch only. The rows become owned by
 * the branch (source MANUAL / CSV), so the shared list no longer changes them.
 * With replaceAll, every other product of the branch is switched off.
 */
export async function dbUpsertBranchProducts(
  branch: BranchRef,
  products: BackendCatalogItem[],
  options: { source?: 'MANUAL' | 'CSV' | 'EXCEL' | 'POS_API'; replaceAll?: boolean } = {}
): Promise<number> {
  const source = options.source ?? 'MANUAL';
  const byBarcode = new Map<string, BackendCatalogItem>();
  for (const p of products) {
    const code = String(p.barcode || '').trim();
    if (code) byBarcode.set(code, { ...p, barcode: code });
  }
  const items = [...byBarcode.values()].map((p) => ({
    barcode: p.barcode,
    name: p.name,
    brand: p.brand ?? null,
    unit: p.unit ?? null,
    category: p.category ?? null,
    mrp_paise: rupeesToPaise(Number(p.mrp) || 0),
    price_paise: rupeesToPaise(Number(p.storePrice) || 0),
    gst_percent: Number(p.gstPercent) || 0,
    weight_grams: Math.round(Number(p.weightGrams) || 0) || null,
    aisle: p.aisle ?? null,
    image_url: p.imageUrl ?? null,
    display: {
      emoji: p.emoji,
      bgColor: p.bgColor,
      accentColor: p.accentColor,
      packageColorHex: p.packageColorHex,
      packageColorName: p.packageColorName,
      isQuickTest: Boolean(p.isQuickTest),
      offerTag: p.offerTag ?? null,
    },
    is_high_value_audit: Boolean(p.isHighValueAudit),
    price_source: p.priceSource || 'STORE_POS',
    offer_type: p.offerType && p.offerType !== 'NONE' ? p.offerType : null,
  }));
  const sql = getSql()!;
  const input = JSON.stringify(items);
  const recordset = `jsonb_to_recordset($2::jsonb) AS i(
      barcode text, name text, brand text, unit text, category text, mrp_paise bigint, price_paise bigint,
      gst_percent numeric, weight_grams int, aisle text, image_url text, display jsonb,
      is_high_value_audit boolean, price_source text, offer_type text)`;

  if (items.length > 0) {
    await sql.query(
      `INSERT INTO branch_products (branch_id, barcode, name, brand, unit, category, mrp_paise, price_paise,
                                    gst_percent, weight_grams, aisle, image_url, display,
                                    is_high_value_audit, is_active, source, price_source)
       SELECT $1::uuid, i.barcode, i.name, i.brand, i.unit, i.category, i.mrp_paise, i.price_paise,
              i.gst_percent, i.weight_grams, i.aisle, i.image_url, i.display,
              i.is_high_value_audit, TRUE, $3, i.price_source
       FROM ${recordset}
       ON CONFLICT (branch_id, barcode) DO UPDATE SET
         name = EXCLUDED.name, brand = EXCLUDED.brand, unit = EXCLUDED.unit, category = EXCLUDED.category,
         mrp_paise = EXCLUDED.mrp_paise, price_paise = EXCLUDED.price_paise, gst_percent = EXCLUDED.gst_percent,
         weight_grams = EXCLUDED.weight_grams, aisle = EXCLUDED.aisle,
         image_url = COALESCE(EXCLUDED.image_url, branch_products.image_url),
         display = EXCLUDED.display, is_high_value_audit = EXCLUDED.is_high_value_audit,
         is_active = TRUE, source = EXCLUDED.source, price_source = EXCLUDED.price_source, updated_at = NOW()`,
      [branch.id, input, source]
    );
    await sql.query(LEGACY_OFFERS_FOR_ORG_SQL, [branch.orgId]);
    // Offer links follow each item's offerType
    await sql.query(
      `DELETE FROM offer_products op
       USING offers f, branch_products bp, ${recordset}
       WHERE op.offer_id = f.id AND f.code LIKE 'LEGACY-%'
         AND bp.id = op.branch_product_id AND bp.branch_id = $1::uuid AND bp.barcode = i.barcode
         AND f.code IS DISTINCT FROM 'LEGACY-' || i.offer_type`,
      [branch.id, input]
    );
    await sql.query(
      `INSERT INTO offer_products (offer_id, branch_product_id)
       SELECT f.id, bp.id
       FROM ${recordset}
       JOIN branch_products bp ON bp.branch_id = $1::uuid AND bp.barcode = i.barcode
       JOIN offers f ON f.org_id = $3::uuid AND f.code = 'LEGACY-' || i.offer_type
       WHERE i.offer_type IS NOT NULL
       ON CONFLICT DO NOTHING`,
      [branch.id, input, branch.orgId]
    );
  }
  if (options.replaceAll) {
    await sql.query(
      `UPDATE branch_products SET is_active = FALSE, source = CASE WHEN source = 'LEGACY' THEN 'MANUAL' ELSE source END,
              updated_at = NOW()
       WHERE branch_id = $1::uuid AND is_active AND NOT (barcode = ANY ($2::text[]))`,
      [branch.id, items.map((i) => i.barcode)]
    );
  }
  return items.length;
}

/** Stops one branch selling a product. The row is kept (order lines point at it). */
export async function dbDeactivateBranchProduct(branch: BranchRef, barcode: string): Promise<boolean> {
  const rows = (await getSql()!.query(
    `UPDATE branch_products SET is_active = FALSE, source = CASE WHEN source = 'LEGACY' THEN 'MANUAL' ELSE source END,
            updated_at = NOW()
     WHERE branch_id = $1::uuid AND barcode = $2 RETURNING id`,
    [branch.id, String(barcode || '').trim()]
  )) as any[];
  return rows.length > 0;
}

/**
 * After a change to the shared products table, refresh every branch's LEGACY
 * copies (null = all products). Best effort: without migration 006 it logs and
 * returns, and the shared table still holds the change.
 */
async function syncLegacyProducts(barcodes: string[] | null): Promise<void> {
  if (!(await multistoreTablesReady())) return;
  try {
    await getSql()!.query('SELECT expresscart_sync_legacy_products($1::text[])', [barcodes]);
  } catch (err: any) {
    console.warn('[catalog] could not refresh branch copies:', err?.code === '42883' ? 'migration 006 not applied' : err?.message || err);
  }
}

// ---------------------------------------------------------------------------
// Live orders and shoppers into the multi-store tables (Phase 2c-3, migration
// 007). The legacy orders / users rows stay the app's record; these mirror them.
// Best effort: a failed mirror is logged and never fails the order itself.
// ---------------------------------------------------------------------------

async function syncOrder(orderId: string | undefined | null): Promise<void> {
  if (!orderId || !(await multistoreTablesReady())) return;
  try {
    await getSql()!.query('SELECT expresscart_sync_order($1)', [orderId]);
  } catch (err: any) {
    console.warn('[orders] could not mirror order', orderId, err?.code === '42883' ? '(migration 007 not applied)' : err?.message || err);
  }
}

async function syncShopper(phone: string): Promise<string | null> {
  if (!/^\d{10}$/.test(phone) || !(await multistoreTablesReady())) return null;
  try {
    const rows = (await getSql()!.query('SELECT expresscart_sync_shopper($1) AS id', [phone])) as any[];
    return rows[0]?.id ?? null;
  } catch (err: any) {
    console.warn('[shoppers] could not mirror shopper', err?.code === '42883' ? '(migration 007 not applied)' : err?.message || err);
    return null;
  }
}

export interface TrustChange {
  phone: string;
  delta: number;
  scoreAfter: number;
  reason: 'STAFF_ADJUST' | 'CHECKOUT_FLAGS' | 'SPOT_SCAN_UNPAID' | 'CLEAN_EXIT' | string;
  orderId?: string | null;
  orgId?: string | null;
  branchId?: string | null;
  staffId?: string | null;
}

/**
 * Logs a trust-score change (score is global; this records where and why).
 * Call after the users row has been saved. Never throws.
 */
export async function dbRecordTrustEvent(change: TrustChange): Promise<void> {
  if (!change.delta) return;
  const pgReady = await ensurePostgresSchemaAndSeed().catch(() => false);
  if (!pgReady) return;
  const shopperId = await syncShopper(change.phone);
  if (!shopperId) return;
  try {
    await getSql()!.query(
      `INSERT INTO trust_events (shopper_id, org_id, branch_id, delta, score_after, reason, order_id, staff_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        shopperId,
        asUuid(change.orgId),
        asUuid(change.branchId),
        Math.trunc(change.delta),
        Math.max(0, Math.min(100, Math.round(change.scoreAfter))),
        change.reason,
        change.orderId ?? null,
        asUuid(change.staffId),
      ]
    );
  } catch (err: any) {
    console.warn('[trust] could not log trust change:', err?.message || err);
  }
}

/** Trust changes for one shopper, newest first (empty without the new tables). */
export async function dbListTrustEvents(phone: string, limit = 50): Promise<Array<Record<string, any>>> {
  const pgReady = await ensurePostgresSchemaAndSeed();
  if (!pgReady || !(await multistoreTablesReady())) return [];
  return (await getSql()!.query(
    `SELECT te.delta, te.score_after, te.reason, te.order_id, te.branch_id, te.staff_id, te.created_at
     FROM trust_events te JOIN shoppers s ON s.id = te.shopper_id
     WHERE s.phone = $1 ORDER BY te.created_at DESC LIMIT $2`,
    [phone, Math.min(Math.max(limit, 1), 500)]
  )) as any[];
}

// ---------------------------------------------------------------------------
// Catalogue file imports (Phase 3a, migration 008)
// ---------------------------------------------------------------------------

export interface ImportJobRow {
  id: string;
  branchId: string;
  status: 'PENDING' | 'PREVIEW' | 'APPLIED' | 'FAILED' | 'ROLLED_BACK';
  source: 'CSV' | 'EXCEL' | 'POS_API';
  fileName: string | null;
  rowsTotal: number;
  rowsOk: number;
  rowsFailed: number;
  replaceAll: boolean;
  diffSummary: any;
  errors: any[];
  mapping: Record<string, string> | null;
  createdBy: string | null;
  createdAt: string;
  appliedAt: string | null;
  rolledBackAt: string | null;
}

function mapImportJob(r: any): ImportJobRow {
  const iso = (v: any) => (v ? new Date(v).toISOString() : null);
  return {
    id: r.id,
    branchId: r.branch_id,
    status: r.status,
    source: r.source,
    fileName: r.file_name,
    rowsTotal: Number(r.rows_total) || 0,
    rowsOk: Number(r.rows_ok) || 0,
    rowsFailed: Number(r.rows_failed) || 0,
    replaceAll: Boolean(r.replace_all),
    diffSummary: r.diff_summary || {},
    errors: Array.isArray(r.errors) ? r.errors : [],
    mapping: r.mapping || null,
    createdBy: r.created_by,
    createdAt: iso(r.created_at)!,
    appliedAt: iso(r.applied_at),
    rolledBackAt: iso(r.rolled_back_at),
  };
}

const IMPORT_MAPPING_NAME = 'File import';

/** The chain's saved column mapping for file imports (field → header text). */
export async function dbGetImportMapping(orgId: string): Promise<Record<string, string>> {
  const rows = (await getSql()!.query(
    `SELECT field_mapping FROM pos_connectors
     WHERE org_id = $1::uuid AND branch_id IS NULL AND type = 'CSV' AND name = $2
     ORDER BY updated_at DESC LIMIT 1`,
    [orgId, IMPORT_MAPPING_NAME]
  )) as any[];
  return rows[0]?.field_mapping || {};
}

export async function dbSaveImportMapping(orgId: string, mapping: Record<string, string>): Promise<void> {
  const sql = getSql()!;
  const updated = (await sql.query(
    `UPDATE pos_connectors SET field_mapping = $3::jsonb, updated_at = NOW()
     WHERE org_id = $1::uuid AND branch_id IS NULL AND type = 'CSV' AND name = $2 RETURNING id`,
    [orgId, IMPORT_MAPPING_NAME, JSON.stringify(mapping)]
  )) as any[];
  if (updated.length === 0) {
    await sql.query(
      `INSERT INTO pos_connectors (org_id, name, type, field_mapping) VALUES ($1::uuid, $2, 'CSV', $3::jsonb)`,
      [orgId, IMPORT_MAPPING_NAME, JSON.stringify(mapping)]
    );
  }
}

/** Current rows of a store for the given barcodes (and every active row, for "replace all"). */
export async function dbGetBranchRowsForDiff(
  branchId: string,
  barcodes: string[],
  includeAllActive: boolean
): Promise<any[]> {
  return (await getSql()!.query(
    `${BRANCH_PRODUCT_SELECT}
     WHERE bp.branch_id = $1::uuid AND (bp.barcode = ANY ($2::text[]) OR ($3 AND bp.is_active))`,
    [branchId, barcodes, includeAllActive]
  )) as any[];
}

export async function dbCreateImportJob(job: {
  branchId: string;
  source: 'CSV' | 'EXCEL' | 'POS_API';
  fileName: string | null;
  rowsTotal: number;
  rowsOk: number;
  rowsFailed: number;
  replaceAll: boolean;
  diffSummary: unknown;
  errors: unknown[];
  payload: unknown[];
  mapping: Record<string, string> | null;
  createdBy: string | null;
}): Promise<ImportJobRow> {
  const rows = (await getSql()!.query(
    `INSERT INTO import_jobs (branch_id, kind, source, file_name, status, rows_total, rows_ok, rows_failed,
                              replace_all, diff_summary, errors, payload, mapping, created_by)
     VALUES ($1::uuid, 'CATALOG', $2, $3, 'PREVIEW', $4, $5, $6, $7, $8::jsonb, $9::jsonb, $10::jsonb, $11::jsonb, $12)
     RETURNING *`,
    [
      job.branchId,
      job.source,
      job.fileName,
      job.rowsTotal,
      job.rowsOk,
      job.rowsFailed,
      job.replaceAll,
      JSON.stringify(job.diffSummary),
      JSON.stringify(job.errors),
      JSON.stringify(job.payload),
      job.mapping ? JSON.stringify(job.mapping) : null,
      asUuid(job.createdBy),
    ]
  )) as any[];
  return mapImportJob(rows[0]);
}

export async function dbGetImportJob(id: string): Promise<ImportJobRow | null> {
  if (!asUuid(id)) return null;
  const rows = (await getSql()!.query(`SELECT * FROM import_jobs WHERE id = $1::uuid`, [id])) as any[];
  return rows[0] ? mapImportJob(rows[0]) : null;
}

export async function dbListImportJobs(branchId: string, limit = 20): Promise<ImportJobRow[]> {
  const rows = (await getSql()!.query(
    `SELECT * FROM import_jobs WHERE branch_id = $1::uuid AND kind = 'CATALOG'
     ORDER BY created_at DESC LIMIT $2`,
    [branchId, Math.min(Math.max(limit, 1), 100)]
  )) as any[];
  return rows.map(mapImportJob);
}

export class ImportJobError extends Error {
  constructor(public code: 'NOT_FOUND' | 'NOT_PREVIEW' | 'EXPIRED' | 'NOT_APPLIED' | 'NOT_LATEST', message: string) {
    super(message);
  }
}

function importError(err: any): never {
  const msg = String(err?.message || '');
  if (msg.includes('IMPORT_NOT_FOUND')) throw new ImportJobError('NOT_FOUND', 'Import not found.');
  if (msg.includes('IMPORT_NOT_PREVIEW')) throw new ImportJobError('NOT_PREVIEW', 'This import was already applied or cancelled.');
  if (msg.includes('IMPORT_EXPIRED')) throw new ImportJobError('EXPIRED', 'This preview is older than 24 hours. Upload the file again.');
  if (msg.includes('IMPORT_NOT_APPLIED')) throw new ImportJobError('NOT_APPLIED', 'Only an applied import can be undone.');
  if (msg.includes('IMPORT_NOT_LATEST')) {
    throw new ImportJobError('NOT_LATEST', 'Only the most recent import can be undone; a later import changed these products.');
  }
  throw err;
}

export async function dbApplyImportJob(id: string): Promise<{ written: number; removed: number; new: number }> {
  try {
    const rows = (await getSql()!.query(`SELECT expresscart_apply_import($1::uuid) AS r`, [id])) as any[];
    return rows[0].r;
  } catch (err) {
    importError(err);
  }
}

export async function dbRollbackImportJob(id: string): Promise<{ restored: number; deactivated: number }> {
  try {
    const rows = (await getSql()!.query(`SELECT expresscart_rollback_import($1::uuid) AS r`, [id])) as any[];
    return rows[0].r;
  } catch (err) {
    importError(err);
  }
}

// ---------------------------------------------------------------------------
// Daily sales export (Phase 3b)

export interface SalesOrderRow {
  orderId: string;
  orderNo: number | null;
  createdAt: string;
  paymentMethod: string;
  paymentStatus: string;
  paymentRef: string;
  itemCount: number;
  subtotalPaise: number;
  discountPaise: number;
  totalPaise: number;
  mrpPaise: number;
  exitVerified: boolean;
  counterStatus: string | null;
  counterResolution: string | null;
  physicalBillRef: string | null;
  refundStatus: string | null;
  refundPaise: number;
  isFamilyOrder: boolean;
}

export interface SalesLineRow {
  orderId: string;
  lineNo: number;
  barcode: string;
  posItemId: string | null;
  pluCode: string | null;
  name: string;
  qty: number;
  unitPricePaise: number;
  mrpPaise: number | null;
  discountPaise: number;
  gstPercent: number | null;
}

/**
 * One store's orders for one calendar day in India time (00:00–24:00 IST),
 * with their lines. Needs the multi-store tables.
 */
export async function dbGetBranchSalesDay(
  branchId: string,
  day: string
): Promise<{ orders: SalesOrderRow[]; lines: SalesLineRow[] }> {
  const sql = getSql()!;
  const window = `o.branch_id = $1
    AND o.created_at >= ($2::date::timestamp AT TIME ZONE 'Asia/Kolkata')
    AND o.created_at < (($2::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata')`;
  const orders = (await sql.query(
    `SELECT o.order_id, o.order_no, o.created_at, o.payment_method, o.payment_status, o.upi_ref,
            o.razorpay_payment_id, o.total_item_count, o.subtotal_paise, o.discount_paise, o.total_paise,
            o.mrp_paise, o.exit_verified, o.counter_status, o.counter_resolution_type, o.physical_bill_ref,
            o.refund_status, o.refund_amount_paise, o.is_family_order
     FROM orders o WHERE ${window}
     ORDER BY o.order_no NULLS LAST, o.created_at`,
    [branchId, day]
  )) as any[];
  const lines = (await sql.query(
    `SELECT oi.order_id, oi.line_no, oi.barcode, oi.name, oi.qty, oi.unit_price_paise, oi.mrp_paise,
            oi.discount_paise, oi.gst_percent, bp.pos_item_id, bp.plu_code
     FROM order_items oi
     JOIN orders o ON o.order_id = oi.order_id
     LEFT JOIN branch_products bp ON bp.id = oi.branch_product_id
     WHERE ${window}
     ORDER BY o.order_no NULLS LAST, o.created_at, oi.line_no`,
    [branchId, day]
  )) as any[];
  const num = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));
  return {
    orders: orders.map((r) => ({
      orderId: r.order_id,
      orderNo: r.order_no === null ? null : Number(r.order_no),
      createdAt: new Date(r.created_at).toISOString(),
      paymentMethod: r.payment_method,
      paymentStatus: r.payment_status,
      paymentRef: r.razorpay_payment_id || r.upi_ref || '',
      itemCount: num(r.total_item_count),
      subtotalPaise: num(r.subtotal_paise),
      discountPaise: num(r.discount_paise),
      totalPaise: num(r.total_paise),
      mrpPaise: num(r.mrp_paise),
      exitVerified: Boolean(r.exit_verified),
      counterStatus: r.counter_status || null,
      counterResolution: r.counter_resolution_type || null,
      physicalBillRef: r.physical_bill_ref || null,
      refundStatus: r.refund_status || null,
      refundPaise: num(r.refund_amount_paise),
      isFamilyOrder: Boolean(r.is_family_order),
    })),
    lines: lines.map((r) => ({
      orderId: r.order_id,
      lineNo: Number(r.line_no),
      barcode: r.barcode,
      posItemId: r.pos_item_id || null,
      pluCode: r.plu_code || null,
      name: r.name,
      qty: Number(r.qty),
      unitPricePaise: num(r.unit_price_paise),
      mrpPaise: r.mrp_paise === null ? null : Number(r.mrp_paise),
      discountPaise: num(r.discount_paise),
      gstPercent: r.gst_percent === null ? null : Number(r.gst_percent),
    })),
  };
}

// ---------------------------------------------------------------------------
// Floor tasks (Phase 4b)

export type FloorTaskType = 'RESTOCK' | 'PRICE_TAG' | 'CUSTOMER_HELP' | 'SPILL' | 'OTHER';
export type FloorTaskStatus = 'OPEN' | 'IN_PROGRESS' | 'DONE' | 'CANCELLED';

export interface FloorTask {
  id: string;
  type: FloorTaskType;
  status: FloorTaskStatus;
  priority: number;
  note: string | null;
  createdByType: 'STAFF' | 'SHOPPER' | 'SYSTEM';
  createdBy: string | null;
  createdAt: string;
  startedAt: string | null;
  doneAt: string | null;
  assignedTo: { employeeId: string; name: string } | null;
  product: { barcode: string; name: string; aisle: string; stockQty: number | null; reorderLevel: number | null } | null;
}

export class FloorTaskError extends Error {
  constructor(public code: 'NOT_FOUND' | 'CLOSED' | 'PRODUCT_NOT_FOUND', message: string) {
    super(message);
  }
}

const FLOOR_TASK_SELECT = `
  SELECT t.*, s.employee_id AS staff_employee_id, s.name AS staff_name,
         bp.barcode, bp.name AS product_name, bp.aisle, bp.stock_qty, bp.reorder_level
  FROM floor_tasks t
  LEFT JOIN staff s ON s.id = t.assigned_to
  LEFT JOIN branch_products bp ON bp.id = t.branch_product_id`;

const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);

function mapFloorTask(r: any): FloorTask {
  return {
    id: r.id,
    type: r.type,
    status: r.status,
    priority: Number(r.priority),
    note: r.note || null,
    createdByType: r.created_by_type,
    createdBy: r.created_by || null,
    createdAt: iso(r.created_at)!,
    startedAt: iso(r.started_at),
    doneAt: iso(r.done_at),
    assignedTo: r.staff_employee_id ? { employeeId: r.staff_employee_id, name: r.staff_name || '' } : null,
    product: r.barcode
      ? {
          barcode: r.barcode,
          name: r.product_name,
          aisle: r.aisle || '',
          stockQty: r.stock_qty === null ? null : Number(r.stock_qty),
          reorderLevel: r.reorder_level === null ? null : Number(r.reorder_level),
        }
      : null,
  };
}

/**
 * Opens a restock task for each tracked product at or below its reorder
 * level (or the store's threshold), and closes untouched automatic ones whose
 * stock has recovered. Safe to run on every list.
 */
export async function dbSyncRestockTasks(branchId: string, threshold: number): Promise<void> {
  const sql = getSql()!;
  await sql.query(
    `INSERT INTO floor_tasks (branch_id, type, branch_product_id, priority, created_by_type, created_by)
     SELECT bp.branch_id, 'RESTOCK', bp.id, 2, 'SYSTEM', 'low-stock'
     FROM branch_products bp
     WHERE bp.branch_id = $1 AND bp.is_active AND bp.stock_qty IS NOT NULL
       AND bp.stock_qty <= COALESCE(bp.reorder_level, $2)
     ON CONFLICT (branch_product_id) WHERE type = 'RESTOCK' AND status IN ('OPEN', 'IN_PROGRESS') DO NOTHING`,
    [branchId, threshold]
  );
  await sql.query(
    `UPDATE floor_tasks t SET status = 'CANCELLED', done_at = NOW(), note = 'Stock recovered'
     FROM branch_products bp
     WHERE bp.id = t.branch_product_id AND t.branch_id = $1 AND t.type = 'RESTOCK'
       AND t.status = 'OPEN' AND t.created_by_type = 'SYSTEM'
       AND (NOT bp.is_active OR bp.stock_qty IS NULL OR bp.stock_qty > COALESCE(bp.reorder_level, $2))`,
    [branchId, threshold]
  );
}

/** Open and in-progress tasks (most urgent first), plus ones finished in the last 12 hours. */
export async function dbListFloorTasks(branchId: string): Promise<FloorTask[]> {
  const rows = (await getSql()!.query(
    `${FLOOR_TASK_SELECT}
     WHERE t.branch_id = $1
       AND (t.status IN ('OPEN', 'IN_PROGRESS') OR (t.status = 'DONE' AND t.done_at > NOW() - INTERVAL '12 hours'))
     ORDER BY CASE WHEN t.status = 'DONE' THEN 1 ELSE 0 END, t.priority, t.created_at
     LIMIT 300`,
    [branchId]
  )) as any[];
  return rows.map(mapFloorTask);
}

async function getFloorTask(id: string, branchId: string): Promise<FloorTask | null> {
  const rows = (await getSql()!.query(`${FLOOR_TASK_SELECT} WHERE t.id = $1 AND t.branch_id = $2`, [
    id,
    branchId,
  ])) as any[];
  return rows[0] ? mapFloorTask(rows[0]) : null;
}

/** Creates a task. A repeat shelf-tag report for the same product returns the open one. */
export async function dbCreateFloorTask(task: {
  branchId: string;
  type: FloorTaskType;
  barcode?: string;
  note?: string;
  priority?: number;
  createdByType: 'STAFF' | 'SHOPPER' | 'SYSTEM';
  createdBy?: string;
}): Promise<FloorTask> {
  const sql = getSql()!;
  let productId: string | null = null;
  if (task.barcode) {
    const p = (await sql.query(`SELECT id FROM branch_products WHERE branch_id = $1 AND barcode = $2`, [
      task.branchId,
      task.barcode,
    ])) as any[];
    if (!p[0]) throw new FloorTaskError('PRODUCT_NOT_FOUND', 'That barcode is not in this store’s list.');
    productId = p[0].id;
  }
  const inserted = (await sql.query(
    `INSERT INTO floor_tasks (branch_id, type, branch_product_id, priority, note, created_by_type, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT DO NOTHING
     RETURNING id`,
    [
      task.branchId,
      task.type,
      productId,
      task.priority ?? 2,
      task.note ? task.note.slice(0, 300) : null,
      task.createdByType,
      task.createdBy ?? null,
    ]
  )) as any[];
  let id = inserted[0]?.id as string | undefined;
  if (!id && productId) {
    const open = (await sql.query(
      `SELECT id FROM floor_tasks WHERE branch_product_id = $1 AND type = $2 AND status IN ('OPEN', 'IN_PROGRESS')`,
      [productId, task.type]
    )) as any[];
    id = open[0]?.id;
  }
  const created = id ? await getFloorTask(id, task.branchId) : null;
  if (!created) throw new FloorTaskError('NOT_FOUND', 'Could not create the task.');
  return created;
}

/**
 * claim: take a task; done: finish it (a restock adds the counted units to
 * stock and records a RESTOCK movement, in one statement); cancel: drop it.
 */
export async function dbUpdateFloorTask(params: {
  id: string;
  branchId: string;
  action: 'claim' | 'done' | 'cancel';
  staffId: string | null;
  restockQty?: number;
}): Promise<FloorTask> {
  const sql = getSql()!;
  const qty = Math.max(0, Math.floor(Number(params.restockQty) || 0));
  let rows: any[];
  if (params.action === 'claim') {
    rows = (await sql.query(
      `UPDATE floor_tasks SET status = 'IN_PROGRESS', assigned_to = $3, started_at = COALESCE(started_at, NOW())
       WHERE id = $1 AND branch_id = $2 AND status IN ('OPEN', 'IN_PROGRESS') RETURNING id`,
      [params.id, params.branchId, params.staffId]
    )) as any[];
  } else if (params.action === 'cancel') {
    rows = (await sql.query(
      `UPDATE floor_tasks SET status = 'CANCELLED', done_at = NOW()
       WHERE id = $1 AND branch_id = $2 AND status IN ('OPEN', 'IN_PROGRESS') RETURNING id`,
      [params.id, params.branchId]
    )) as any[];
  } else {
    rows = (await sql.query(
      `WITH t AS (
         UPDATE floor_tasks SET status = 'DONE', done_at = NOW(),
           assigned_to = COALESCE(assigned_to, $3), started_at = COALESCE(started_at, NOW())
         WHERE id = $1 AND branch_id = $2 AND status IN ('OPEN', 'IN_PROGRESS')
         RETURNING id, type, branch_product_id
       ), stocked AS (
         UPDATE branch_products p SET stock_qty = COALESCE(p.stock_qty, 0) + $4, updated_at = NOW()
         FROM t WHERE p.id = t.branch_product_id AND t.type = 'RESTOCK' AND $4 > 0
         RETURNING p.id
       ), moved AS (
         INSERT INTO stock_movements (branch_product_id, delta, reason, ref_type, ref_id, staff_id)
         SELECT id, $4, 'RESTOCK', 'floor_task', $1::text, $3 FROM stocked
         RETURNING 1
       )
       SELECT id FROM t`,
      [params.id, params.branchId, params.staffId, qty]
    )) as any[];
  }
  if (!rows[0]) {
    const existing = await getFloorTask(params.id, params.branchId);
    if (!existing) throw new FloorTaskError('NOT_FOUND', 'Task not found.');
    throw new FloorTaskError('CLOSED', 'This task is already finished.');
  }
  return (await getFloorTask(params.id, params.branchId))!;
}

/**
 * Marks an order's exit check as a manager override with its reason. The
 * exit_checks_keep_override trigger (migration 009) keeps it there when the
 * order mirror runs again. No-op without the multi-store tables.
 */
export async function dbRecordExitOverride(orderId: string, approverEmployeeId: string, reason: string): Promise<void> {
  const pgReady = await ensurePostgresSchemaAndSeed();
  if (!pgReady || !(await multistoreTablesReady())) return;
  await getSql()!.query(
    `UPDATE exit_checks ec SET result = 'OVERRIDE', reason = $3,
       override_by = (SELECT s.id FROM staff s WHERE s.org_id = o.org_id AND s.employee_id = upper($2) LIMIT 1)
     FROM orders o
     WHERE ec.order_id = $1 AND o.order_id = ec.order_id`,
    [orderId, approverEmployeeId, reason.slice(0, 300)]
  );
}
