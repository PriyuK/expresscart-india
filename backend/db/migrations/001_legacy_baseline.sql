-- 001: Baseline of the single-store schema that the app uses today.
-- Mirrors ensurePostgresSchemaAndSeed() in backend/db/database.ts so a fresh
-- database ends up identical to one created by the app. Every statement is
-- idempotent: on an existing production database this is a no-op.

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
);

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
);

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
);

CREATE TABLE IF NOT EXISTS otp_challenges (
  phone TEXT PRIMARY KEY,
  otp_hash TEXT NOT NULL,
  otp_salt TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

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
);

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
);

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
);

-- Columns added by later versions of the single-store schema
ALTER TABLE users ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'SHOPPER';
ALTER TABLE users ADD COLUMN IF NOT EXISTS employee_id TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS assigned_store TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS legal_accepted_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS legal_policy_version TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS store_gstin TEXT;
ALTER TABLE stores ADD COLUMN IF NOT EXISTS gstin TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS image_url TEXT;
ALTER TABLE products ADD COLUMN IF NOT EXISTS price_source TEXT NOT NULL DEFAULT 'ESTIMATED';
ALTER TABLE family_sessions ADD COLUMN IF NOT EXISTS paid_order_id TEXT;
ALTER TABLE family_sessions ADD COLUMN IF NOT EXISTS paid_by_name TEXT;
ALTER TABLE family_sessions ADD COLUMN IF NOT EXISTS paid_at TIMESTAMPTZ;
ALTER TABLE family_sessions ADD COLUMN IF NOT EXISTS paid_exit_pass JSONB;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS verified_by_staff_id TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS verified_at TIMESTAMPTZ;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS requires_counter_checkout BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS verification_mode TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS counter_status TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS physical_bill_ref TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS counter_resolution_type TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS razorpay_order_id TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS razorpay_payment_id TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_status TEXT NOT NULL DEFAULT 'PAID';
ALTER TABLE orders ADD COLUMN IF NOT EXISTS razorpay_refund_id TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS refund_status TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS refund_amount INTEGER;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS payment_events JSONB NOT NULL DEFAULT '[]'::jsonb;
