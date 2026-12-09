-- 002: Multi-store data model (docs/BUILD_PLAN.md §3).
-- Purely additive: new tables, plus nullable columns on the legacy `orders`
-- table. The running app keeps reading and writing the legacy tables until the
-- Phase 2 cutover, so nothing here changes current behaviour.
-- Money is stored in paise (BIGINT). IDs are UUIDs, except `orders.order_id`,
-- which keeps its existing text IDs so exit passes already issued stay valid.

-- Tenancy ---------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS organizations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  slug TEXT NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9][a-z0-9-]*$'),
  name TEXT NOT NULL,
  legal_name TEXT,
  gstin TEXT,
  branding JSONB NOT NULL DEFAULT '{}'::jsonb,   -- logo, colours, display name (customer app)
  settings JSONB NOT NULL DEFAULT '{}'::jsonb,   -- feature config overrides (§4)
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS branches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id),
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  short_name TEXT,
  address TEXT,
  city TEXT,
  latitude DOUBLE PRECISION,
  longitude DOUBLE PRECISION,
  gstin TEXT,
  timezone TEXT NOT NULL DEFAULT 'Asia/Kolkata',
  settings JSONB NOT NULL DEFAULT '{}'::jsonb,   -- branch overrides of org settings
  legacy_store_id TEXT UNIQUE,                   -- stores.id this branch was created from
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (org_id, code)
);
CREATE INDEX IF NOT EXISTS branches_org_idx ON branches (org_id);

-- Catalogue (one product list per branch) ---------------------------------------

CREATE TABLE IF NOT EXISTS product_master (
  barcode TEXT PRIMARY KEY,        -- optional enrichment only: never used for prices
  name TEXT NOT NULL,
  brand TEXT,
  category TEXT,
  unit TEXT,
  image_url TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS branch_products (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id UUID NOT NULL REFERENCES branches(id),
  barcode TEXT NOT NULL,
  plu_code TEXT,
  pos_item_id TEXT,
  name TEXT NOT NULL,
  brand TEXT,
  unit TEXT,
  category TEXT,
  mrp_paise BIGINT NOT NULL CHECK (mrp_paise >= 0),
  price_paise BIGINT NOT NULL CHECK (price_paise >= 0),
  gst_percent NUMERIC(5,2) NOT NULL DEFAULT 0 CHECK (gst_percent >= 0 AND gst_percent <= 100),
  weight_grams INTEGER,
  aisle TEXT,
  image_url TEXT,
  display JSONB NOT NULL DEFAULT '{}'::jsonb,    -- emoji, colours, package colour hints
  is_high_value_audit BOOLEAN NOT NULL DEFAULT FALSE,
  stock_qty INTEGER,
  reorder_level INTEGER,
  sold_by_weight BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  source TEXT NOT NULL DEFAULT 'MANUAL'
    CHECK (source IN ('POS_API', 'EXCEL', 'CSV', 'MANUAL', 'LEGACY')),
  price_source TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (branch_id, barcode)
);
CREATE INDEX IF NOT EXISTS branch_products_category_idx ON branch_products (branch_id, category);

CREATE TABLE IF NOT EXISTS offers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id),
  branch_id UUID REFERENCES branches(id),        -- NULL = every branch of the org
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  label TEXT,                                    -- short text shown to shoppers
  type TEXT NOT NULL
    CHECK (type IN ('PERCENT_OFF', 'FLAT_OFF', 'BUY_X_GET_Y', 'BUY_N_PERCENT_OFF', 'COMBO', 'BASKET')),
  rule JSONB NOT NULL DEFAULT '{}'::jsonb,
  starts_at TIMESTAMPTZ,
  ends_at TIMESTAMPTZ,
  priority INTEGER NOT NULL DEFAULT 100,
  stackable BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (org_id, code),
  CHECK (starts_at IS NULL OR ends_at IS NULL OR ends_at > starts_at)
);

CREATE TABLE IF NOT EXISTS offer_products (
  offer_id UUID NOT NULL REFERENCES offers(id) ON DELETE CASCADE,
  branch_product_id UUID NOT NULL REFERENCES branch_products(id) ON DELETE CASCADE,
  PRIMARY KEY (offer_id, branch_product_id)
);
CREATE INDEX IF NOT EXISTS offer_products_product_idx ON offer_products (branch_product_id);

-- People ------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS shoppers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  phone TEXT NOT NULL UNIQUE CHECK (phone ~ '^[0-9]{10}$'),
  name TEXT NOT NULL,
  trust_score INTEGER NOT NULL DEFAULT 95 CHECK (trust_score BETWEEN 0 AND 100),  -- global across chains
  wallet_balance_paise BIGINT NOT NULL DEFAULT 0,
  is_verified BOOLEAN NOT NULL DEFAULT TRUE,
  verified_at TIMESTAMPTZ,
  legal_accepted_at TIMESTAMPTZ,
  policy_version TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS staff (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id),
  branch_id UUID REFERENCES branches(id),        -- NULL only for org-level admins
  employee_id TEXT NOT NULL,
  name TEXT NOT NULL,
  phone TEXT NOT NULL,
  role TEXT NOT NULL
    CHECK (role IN ('ORG_ADMIN', 'BRANCH_MANAGER', 'GUARD', 'FLOOR_STAFF', 'CASHIER')),
  pin_hash TEXT NOT NULL,
  pin_salt TEXT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  last_login_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (org_id, employee_id),
  UNIQUE (org_id, phone),
  CHECK (role = 'ORG_ADMIN' OR branch_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS staff_branch_idx ON staff (branch_id);

CREATE TABLE IF NOT EXISTS trust_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  shopper_id UUID NOT NULL REFERENCES shoppers(id),
  org_id UUID REFERENCES organizations(id),      -- where it happened
  branch_id UUID REFERENCES branches(id),
  delta INTEGER NOT NULL,
  score_after INTEGER NOT NULL CHECK (score_after BETWEEN 0 AND 100),
  reason TEXT NOT NULL,
  order_id TEXT,
  staff_id UUID REFERENCES staff(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS trust_events_shopper_idx ON trust_events (shopper_id, created_at DESC);

-- Orders, payments, exit ------------------------------------------------------------

ALTER TABLE orders ADD COLUMN IF NOT EXISTS org_id UUID REFERENCES organizations(id);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS branch_id UUID REFERENCES branches(id);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS shopper_id UUID REFERENCES shoppers(id);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS order_no BIGINT;               -- per-branch running number
ALTER TABLE orders ADD COLUMN IF NOT EXISTS subtotal_paise BIGINT;         -- before offers
ALTER TABLE orders ADD COLUMN IF NOT EXISTS discount_paise BIGINT;         -- offers
ALTER TABLE orders ADD COLUMN IF NOT EXISTS total_paise BIGINT;            -- charged
ALTER TABLE orders ADD COLUMN IF NOT EXISTS mrp_paise BIGINT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS gst_paise BIGINT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS refund_amount_paise BIGINT;
CREATE INDEX IF NOT EXISTS orders_branch_created_idx ON orders (branch_id, created_at DESC);
CREATE INDEX IF NOT EXISTS orders_shopper_idx ON orders (shopper_id);
CREATE UNIQUE INDEX IF NOT EXISTS orders_branch_order_no_idx ON orders (branch_id, order_no);

CREATE TABLE IF NOT EXISTS order_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id TEXT NOT NULL REFERENCES orders(order_id) ON DELETE CASCADE,
  line_no INTEGER NOT NULL,
  branch_product_id UUID REFERENCES branch_products(id),
  barcode TEXT NOT NULL,
  name TEXT NOT NULL,
  qty INTEGER NOT NULL CHECK (qty > 0),
  unit_price_paise BIGINT NOT NULL CHECK (unit_price_paise >= 0),
  mrp_paise BIGINT,
  discount_paise BIGINT NOT NULL DEFAULT 0,
  gst_percent NUMERIC(5,2),
  offer_id UUID REFERENCES offers(id),
  cart_slot SMALLINT,
  UNIQUE (order_id, line_no)
);

CREATE TABLE IF NOT EXISTS payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id TEXT NOT NULL REFERENCES orders(order_id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('RAZORPAY', 'COUNTER', 'OTHER')),
  method TEXT,
  provider_order_id TEXT,
  provider_payment_id TEXT,
  status TEXT NOT NULL,
  amount_paise BIGINT NOT NULL CHECK (amount_paise >= 0),
  refund_id TEXT,
  refund_status TEXT,
  refund_amount_paise BIGINT,
  events JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_legacy BOOLEAN NOT NULL DEFAULT FALSE,      -- copied from the legacy orders row
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS payments_order_idx ON payments (order_id);
CREATE INDEX IF NOT EXISTS payments_provider_order_idx ON payments (provider, provider_order_id);
CREATE UNIQUE INDEX IF NOT EXISTS payments_legacy_one_per_order ON payments (order_id) WHERE is_legacy;

CREATE TABLE IF NOT EXISTS exit_checks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id TEXT NOT NULL REFERENCES orders(order_id) ON DELETE CASCADE,
  branch_id UUID REFERENCES branches(id),
  guard_staff_id UUID REFERENCES staff(id),
  guard_employee_id TEXT,
  result TEXT NOT NULL CHECK (result IN ('PASS', 'FAIL', 'OVERRIDE', 'COUNTER')),
  items_requested JSONB NOT NULL DEFAULT '[]'::jsonb,
  items_checked JSONB NOT NULL DEFAULT '[]'::jsonb,
  weight_grams INTEGER,
  override_by UUID REFERENCES staff(id),
  reason TEXT,
  is_legacy BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS exit_checks_branch_idx ON exit_checks (branch_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS exit_checks_legacy_one_per_order ON exit_checks (order_id) WHERE is_legacy;

-- Operations ----------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS security_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID REFERENCES organizations(id),
  branch_id UUID REFERENCES branches(id),
  order_id TEXT,
  shopper_id UUID REFERENCES shoppers(id),
  type TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('CLIENT_HINT', 'GUARD', 'SYSTEM')),
  severity TEXT NOT NULL DEFAULT 'INFO' CHECK (severity IN ('INFO', 'WARN', 'HIGH')),
  data JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS security_events_branch_idx ON security_events (branch_id, created_at DESC);

CREATE TABLE IF NOT EXISTS floor_tasks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id UUID NOT NULL REFERENCES branches(id),
  type TEXT NOT NULL CHECK (type IN ('RESTOCK', 'PRICE_TAG', 'CUSTOMER_HELP', 'SPILL', 'OTHER')),
  branch_product_id UUID REFERENCES branch_products(id),
  assigned_to UUID REFERENCES staff(id),
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'IN_PROGRESS', 'DONE', 'CANCELLED')),
  priority SMALLINT NOT NULL DEFAULT 2,
  note TEXT,
  created_by_type TEXT NOT NULL CHECK (created_by_type IN ('STAFF', 'SHOPPER', 'SYSTEM')),
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  started_at TIMESTAMPTZ,
  done_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS floor_tasks_open_idx ON floor_tasks (branch_id, status, created_at);

CREATE TABLE IF NOT EXISTS stock_movements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_product_id UUID NOT NULL REFERENCES branch_products(id),
  delta INTEGER NOT NULL,
  reason TEXT NOT NULL CHECK (reason IN ('SALE', 'RESTOCK', 'IMPORT', 'ADJUST', 'RETURN')),
  ref_type TEXT,
  ref_id TEXT,
  staff_id UUID REFERENCES staff(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS stock_movements_product_idx ON stock_movements (branch_product_id, created_at DESC);

-- POS integration -----------------------------------------------------------------

CREATE TABLE IF NOT EXISTS pos_connectors (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID NOT NULL REFERENCES organizations(id),
  branch_id UUID REFERENCES branches(id),        -- NULL = shared by all branches of the org
  name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('EXCEL', 'CSV', 'REST_API')),
  config JSONB NOT NULL DEFAULT '{}'::jsonb,
  field_mapping JSONB NOT NULL DEFAULT '{}'::jsonb,
  schedule TEXT,
  secrets_ref TEXT,                              -- name of an env var, never the secret itself
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  last_run_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS import_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  connector_id UUID REFERENCES pos_connectors(id),
  branch_id UUID NOT NULL REFERENCES branches(id),
  kind TEXT NOT NULL DEFAULT 'CATALOG' CHECK (kind IN ('CATALOG', 'SALES_EXPORT')),
  file_name TEXT,
  status TEXT NOT NULL DEFAULT 'PENDING'
    CHECK (status IN ('PENDING', 'PREVIEW', 'APPLIED', 'FAILED', 'ROLLED_BACK')),
  rows_total INTEGER NOT NULL DEFAULT 0,
  rows_ok INTEGER NOT NULL DEFAULT 0,
  rows_failed INTEGER NOT NULL DEFAULT 0,
  diff_summary JSONB NOT NULL DEFAULT '{}'::jsonb,
  errors JSONB NOT NULL DEFAULT '[]'::jsonb,
  snapshot JSONB,                                -- previous rows, for rollback
  created_by UUID REFERENCES staff(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  applied_at TIMESTAMPTZ,
  rolled_back_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS import_jobs_branch_idx ON import_jobs (branch_id, created_at DESC);

-- Audit -------------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS audit_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id UUID REFERENCES organizations(id),
  branch_id UUID REFERENCES branches(id),
  actor_type TEXT NOT NULL CHECK (actor_type IN ('STAFF', 'SHOPPER', 'SYSTEM', 'PLATFORM')),
  actor_id TEXT,
  action TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id TEXT,
  before JSONB,
  after JSONB,
  ip TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS audit_log_org_idx ON audit_log (org_id, created_at DESC);
CREATE INDEX IF NOT EXISTS audit_log_entity_idx ON audit_log (entity, entity_id);
