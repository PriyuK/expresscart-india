-- 003: Copy today's single-store data into the multi-store tables.
--
-- expresscart_backfill_legacy() is idempotent: run it as often as needed
-- (`npm run db:backfill`). Until the Phase 2 cutover the legacy tables stay the
-- source of truth, so each run refreshes the copies. After the cutover it must
-- not be run again.
--
-- Mapping:
--   stores.chain                -> organizations (one per chain)
--   stores                      -> branches
--   products (global)           -> branch_products for every legacy branch
--                                  (+ product_master for names/images)
--   products.offer_type         -> one org-wide LEGACY-* offer per type + offer_products
--   users (SHOPPER)             -> shoppers (trust score is global)
--   staff_accounts              -> staff (is_manager -> BRANCH_MANAGER, else GUARD)
--   orders                      -> org_id / branch_id / shopper_id / order_no / *_paise
--   orders.all_paid_items       -> order_items
--   orders payment fields       -> payments (one legacy row per order)
--   orders.exit_verified        -> exit_checks (one legacy row per order)
-- Rows whose store name matches no branch go to the fallback branch (the oldest
-- legacy branch); the result reports how many, so they can be fixed by hand.

CREATE OR REPLACE FUNCTION expresscart_slugify(input TEXT) RETURNS TEXT
LANGUAGE sql IMMUTABLE AS $$
  SELECT COALESCE(
    NULLIF(trim(BOTH '-' FROM regexp_replace(lower(COALESCE(input, '')), '[^a-z0-9]+', '-', 'g')), ''),
    'store'
  )
$$;

-- Numeric value of a JSON/text field, or NULL when it is not a plain number.
CREATE OR REPLACE FUNCTION expresscart_num(input TEXT) RETURNS NUMERIC
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN input ~ '^\s*-?[0-9]+(\.[0-9]+)?\s*$' THEN input::numeric END
$$;

-- Same maths as computeBackendPromoDiscount() in backend/db/seedData.ts (rupees).
CREATE OR REPLACE FUNCTION expresscart_legacy_promo_rupees(offer TEXT, price NUMERIC, qty INTEGER)
RETURNS NUMERIC LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN offer = 'BOGO' THEN floor(qty / 2.0) * price
    WHEN offer = 'BUY_2_EXTRA_10_OFF' AND qty >= 2 THEN round(price * qty * 0.10)
    WHEN offer = 'BUY_3_GET_15_OFF' AND qty >= 3 THEN round(price * qty * 0.15)
    ELSE 0
  END
$$;

CREATE OR REPLACE FUNCTION expresscart_backfill_legacy() RETURNS JSONB
LANGUAGE plpgsql AS $$
DECLARE
  fallback_branch UUID;
BEGIN
  -- 1. Organizations: one per chain ------------------------------------------------
  INSERT INTO organizations (slug, name)
  SELECT DISTINCT ON (expresscart_slugify(s.chain)) expresscart_slugify(s.chain), s.chain
  FROM stores s
  ORDER BY expresscart_slugify(s.chain), s.created_at
  ON CONFLICT (slug) DO NOTHING;

  IF NOT EXISTS (SELECT 1 FROM stores) THEN
    INSERT INTO organizations (slug, name) VALUES ('default', 'Default Store')
    ON CONFLICT (slug) DO NOTHING;
    INSERT INTO branches (org_id, code, name)
    SELECT id, 'main', 'Main Branch' FROM organizations WHERE slug = 'default'
    ON CONFLICT (org_id, code) DO NOTHING;
  END IF;

  -- 2. Branches: one per legacy store ----------------------------------------------
  INSERT INTO branches (org_id, code, name, short_name, address, city, latitude, longitude, gstin,
                        legacy_store_id, created_at)
  SELECT o.id, s.id, s.name, s.short_name, s.lane, s.city, s.latitude, s.longitude, s.gstin,
         s.id, s.created_at
  FROM stores s
  JOIN organizations o ON o.slug = expresscart_slugify(s.chain)
  ON CONFLICT (legacy_store_id) DO UPDATE SET
    name = EXCLUDED.name,
    short_name = EXCLUDED.short_name,
    address = EXCLUDED.address,
    city = EXCLUDED.city,
    latitude = EXCLUDED.latitude,
    longitude = EXCLUDED.longitude,
    gstin = EXCLUDED.gstin,
    updated_at = NOW();

  SELECT b.id INTO fallback_branch
  FROM branches b
  LEFT JOIN organizations o ON o.id = b.org_id
  WHERE b.legacy_store_id IS NOT NULL OR (o.slug = 'default' AND b.code = 'main')
  ORDER BY (b.legacy_store_id IS NULL), b.created_at, b.id
  LIMIT 1;

  CREATE TEMP TABLE IF NOT EXISTS _legacy_branches (id UUID PRIMARY KEY, org_id UUID) ON COMMIT DROP;
  TRUNCATE _legacy_branches;
  INSERT INTO _legacy_branches
  SELECT id, org_id FROM branches WHERE legacy_store_id IS NOT NULL OR id = fallback_branch;

  -- 3. Products: the legacy catalogue was global, so every legacy branch gets it.
  --    Rows later replaced by a POS/Excel import (source <> 'LEGACY') are left alone.
  INSERT INTO product_master (barcode, name, brand, category, unit, image_url)
  SELECT barcode, name, brand, category, unit, image_url FROM products
  ON CONFLICT (barcode) DO UPDATE SET
    name = EXCLUDED.name,
    brand = EXCLUDED.brand,
    category = EXCLUDED.category,
    unit = EXCLUDED.unit,
    image_url = COALESCE(EXCLUDED.image_url, product_master.image_url),
    updated_at = NOW();

  INSERT INTO branch_products (branch_id, barcode, name, brand, unit, category, mrp_paise, price_paise,
                               gst_percent, weight_grams, aisle, image_url, display,
                               is_high_value_audit, source, price_source)
  SELECT lb.id, p.barcode, p.name, p.brand, p.unit, p.category,
         p.mrp::bigint * 100, p.store_price::bigint * 100,
         p.gst_percent, p.weight_grams, p.aisle, p.image_url,
         jsonb_build_object(
           'emoji', p.emoji, 'bgColor', p.bg_color, 'accentColor', p.accent_color,
           'packageColorHex', p.package_color_hex, 'packageColorName', p.package_color_name,
           'isQuickTest', p.is_quick_test, 'offerTag', p.offer_tag
         ),
         p.is_high_value_audit, 'LEGACY', p.price_source
  FROM products p
  CROSS JOIN _legacy_branches lb
  ON CONFLICT (branch_id, barcode) DO UPDATE SET
    name = EXCLUDED.name,
    brand = EXCLUDED.brand,
    unit = EXCLUDED.unit,
    category = EXCLUDED.category,
    mrp_paise = EXCLUDED.mrp_paise,
    price_paise = EXCLUDED.price_paise,
    gst_percent = EXCLUDED.gst_percent,
    weight_grams = EXCLUDED.weight_grams,
    aisle = EXCLUDED.aisle,
    image_url = EXCLUDED.image_url,
    display = EXCLUDED.display,
    is_high_value_audit = EXCLUDED.is_high_value_audit,
    price_source = EXCLUDED.price_source,
    updated_at = NOW()
  WHERE branch_products.source = 'LEGACY';

  -- 4. Offers: the per-product legacy offer types become org-wide offers ---------------
  INSERT INTO offers (org_id, code, name, label, type, rule, priority)
  SELECT lo.org_id, 'LEGACY-' || t.legacy, t.name, t.label, t.type, t.rule::jsonb, 100
  FROM (SELECT DISTINCT org_id FROM _legacy_branches) lo
  CROSS JOIN (VALUES
    ('BOGO', 'Buy 1 Get 1 Free', 'BUY 1 GET 1', 'BUY_X_GET_Y',
     '{"buyQty": 1, "getQty": 1, "getPercentOff": 100}'),
    ('BUY_2_EXTRA_10_OFF', 'Buy 2+ get extra 10% off', 'Buy 2+ get extra 10% off', 'BUY_N_PERCENT_OFF',
     '{"minQty": 2, "percentOff": 10}'),
    ('BUY_3_GET_15_OFF', 'Buy 3+ get 15% off', 'Buy 3+ get 15% off', 'BUY_N_PERCENT_OFF',
     '{"minQty": 3, "percentOff": 15}')
  ) AS t(legacy, name, label, type, rule)
  WHERE EXISTS (SELECT 1 FROM products p WHERE p.offer_type = t.legacy)
  ON CONFLICT (org_id, code) DO NOTHING;

  -- Drop links whose legacy product no longer has that offer type
  DELETE FROM offer_products op
  USING offers f, branch_products bp, products p
  WHERE op.offer_id = f.id
    AND f.code LIKE 'LEGACY-%'
    AND bp.id = op.branch_product_id
    AND bp.source = 'LEGACY'
    AND p.barcode = bp.barcode
    AND f.code <> 'LEGACY-' || p.offer_type;

  INSERT INTO offer_products (offer_id, branch_product_id)
  SELECT f.id, bp.id
  FROM branch_products bp
  JOIN branches b ON b.id = bp.branch_id
  JOIN products p ON p.barcode = bp.barcode
  JOIN offers f ON f.org_id = b.org_id AND f.code = 'LEGACY-' || p.offer_type
  WHERE bp.source = 'LEGACY'
  ON CONFLICT DO NOTHING;

  -- 5. Shoppers (trust score is global) ----------------------------------------------
  INSERT INTO shoppers (phone, name, trust_score, wallet_balance_paise, is_verified, verified_at,
                        legal_accepted_at, policy_version)
  SELECT u.phone, u.name, LEAST(100, GREATEST(0, u.trust_score)), u.wallet_balance::bigint * 100,
         u.is_verified, u.verified_at, u.legal_accepted_at, u.legal_policy_version
  FROM users u
  WHERE u.role = 'SHOPPER' AND u.phone ~ '^[0-9]{10}$'
  ON CONFLICT (phone) DO UPDATE SET
    name = EXCLUDED.name,
    trust_score = EXCLUDED.trust_score,
    wallet_balance_paise = EXCLUDED.wallet_balance_paise,
    is_verified = EXCLUDED.is_verified,
    verified_at = EXCLUDED.verified_at,
    legal_accepted_at = EXCLUDED.legal_accepted_at,
    policy_version = EXCLUDED.policy_version,
    updated_at = NOW();

  -- 6. Staff ------------------------------------------------------------------------------
  INSERT INTO staff (org_id, branch_id, employee_id, name, phone, role, pin_hash, pin_salt,
                     is_active, created_at)
  SELECT b.org_id, b.id, upper(sa.employee_id), sa.name, sa.phone,
         CASE WHEN sa.is_manager THEN 'BRANCH_MANAGER' ELSE 'GUARD' END,
         sa.pin_hash, sa.pin_salt, sa.is_active, sa.created_at
  FROM staff_accounts sa
  JOIN branches b ON b.id = COALESCE(
    (SELECT x.id FROM branches x
      WHERE lower(trim(x.name)) = lower(trim(sa.assigned_store))
         OR lower(trim(x.short_name)) = lower(trim(sa.assigned_store))
      ORDER BY x.created_at LIMIT 1),
    fallback_branch)
  ON CONFLICT (org_id, employee_id) DO UPDATE SET
    branch_id = EXCLUDED.branch_id,
    name = EXCLUDED.name,
    phone = EXCLUDED.phone,
    role = EXCLUDED.role,
    pin_hash = EXCLUDED.pin_hash,
    pin_salt = EXCLUDED.pin_salt,
    is_active = EXCLUDED.is_active,
    updated_at = NOW();

  -- 7. Orders: tenancy, shopper, money in paise, per-branch order numbers ---------------
  UPDATE orders o SET branch_id = COALESCE(
    (SELECT x.id FROM branches x
      WHERE lower(trim(x.name)) = lower(trim(o.store_name))
         OR lower(trim(x.short_name)) = lower(trim(o.store_name))
      ORDER BY x.created_at LIMIT 1),
    fallback_branch)
  WHERE o.branch_id IS NULL;

  UPDATE orders o SET org_id = b.org_id
  FROM branches b
  WHERE b.id = o.branch_id AND o.org_id IS DISTINCT FROM b.org_id;

  UPDATE orders o SET shopper_id = s.id
  FROM shoppers s
  WHERE s.phone = o.customer_phone AND o.shopper_id IS NULL;

  UPDATE orders SET
    total_paise = total_price::bigint * 100,
    discount_paise = promo_savings::bigint * 100,
    subtotal_paise = (total_price::bigint + promo_savings::bigint) * 100,
    mrp_paise = total_mrp::bigint * 100,
    refund_amount_paise = refund_amount::bigint * 100
  WHERE total_paise IS DISTINCT FROM total_price::bigint * 100
     OR discount_paise IS DISTINCT FROM promo_savings::bigint * 100
     OR mrp_paise IS DISTINCT FROM total_mrp::bigint * 100
     OR refund_amount_paise IS DISTINCT FROM refund_amount::bigint * 100;

  WITH numbered AS (
    SELECT o.order_id,
           COALESCE((SELECT MAX(x.order_no) FROM orders x WHERE x.branch_id = o.branch_id), 0)
             + row_number() OVER (PARTITION BY o.branch_id ORDER BY o.created_at, o.order_id) AS n
    FROM orders o
    WHERE o.order_no IS NULL AND o.branch_id IS NOT NULL
  )
  UPDATE orders SET order_no = numbered.n
  FROM numbered
  WHERE orders.order_id = numbered.order_id;

  -- 8. Order lines ------------------------------------------------------------------------------
  INSERT INTO order_items (order_id, line_no, branch_product_id, barcode, name, qty,
                           unit_price_paise, mrp_paise, discount_paise, gst_percent, cart_slot)
  SELECT o.order_id,
         e.ord::int,
         bp.id,
         e.item->>'barcode',
         COALESCE(NULLIF(e.item->>'name', ''), e.item->>'barcode'),
         GREATEST(1, COALESCE(round(expresscart_num(e.item->>'quantity')), 1))::int,
         GREATEST(0, round(COALESCE(expresscart_num(e.item->>'storePrice'), 0) * 100))::bigint,
         round(expresscart_num(e.item->>'mrp') * 100)::bigint,
         (expresscart_legacy_promo_rupees(
            e.item->>'offerType',
            COALESCE(expresscart_num(e.item->>'storePrice'), 0),
            GREATEST(1, COALESCE(round(expresscart_num(e.item->>'quantity')), 1))::int
          ) * 100)::bigint,
         expresscart_num(e.item->>'gstPercent'),
         CASE WHEN e.item->>'cartSlot' IN ('1', '2') THEN (e.item->>'cartSlot')::smallint END
  FROM orders o
  CROSS JOIN LATERAL jsonb_array_elements(
    CASE WHEN jsonb_typeof(o.all_paid_items) = 'array' THEN o.all_paid_items ELSE '[]'::jsonb END
  ) WITH ORDINALITY AS e(item, ord)
  LEFT JOIN branch_products bp ON bp.branch_id = o.branch_id AND bp.barcode = e.item->>'barcode'
  WHERE jsonb_typeof(e.item) = 'object' AND COALESCE(e.item->>'barcode', '') <> ''
  ON CONFLICT (order_id, line_no) DO NOTHING;

  -- 9. Payments: one legacy row per order --------------------------------------------------------
  INSERT INTO payments (order_id, provider, method, provider_order_id, provider_payment_id, status,
                        amount_paise, refund_id, refund_status, refund_amount_paise, events,
                        is_legacy, created_at)
  SELECT o.order_id,
         CASE WHEN o.razorpay_order_id IS NOT NULL THEN 'RAZORPAY' ELSE 'OTHER' END,
         o.payment_method, o.razorpay_order_id, o.razorpay_payment_id, o.payment_status,
         GREATEST(0, o.total_price)::bigint * 100, o.razorpay_refund_id, o.refund_status,
         o.refund_amount::bigint * 100, o.payment_events, TRUE, o.created_at
  FROM orders o
  ON CONFLICT (order_id) WHERE is_legacy DO UPDATE SET
    provider = EXCLUDED.provider,
    method = EXCLUDED.method,
    provider_order_id = EXCLUDED.provider_order_id,
    provider_payment_id = EXCLUDED.provider_payment_id,
    status = EXCLUDED.status,
    amount_paise = EXCLUDED.amount_paise,
    refund_id = EXCLUDED.refund_id,
    refund_status = EXCLUDED.refund_status,
    refund_amount_paise = EXCLUDED.refund_amount_paise,
    events = EXCLUDED.events,
    updated_at = NOW();

  -- 10. Exit checks for orders the gate already verified ------------------------------------------
  INSERT INTO exit_checks (order_id, branch_id, guard_staff_id, guard_employee_id, result,
                           is_legacy, created_at)
  SELECT o.order_id, o.branch_id, st.id, o.verified_by_staff_id,
         CASE WHEN o.verification_mode = 'PHYSICAL_COUNTER_BILL' THEN 'COUNTER' ELSE 'PASS' END,
         TRUE, COALESCE(o.verified_at, o.created_at)
  FROM orders o
  LEFT JOIN staff st ON st.org_id = o.org_id AND st.employee_id = upper(o.verified_by_staff_id)
  WHERE o.exit_verified
  ON CONFLICT (order_id) WHERE is_legacy DO UPDATE SET
    branch_id = EXCLUDED.branch_id,
    guard_staff_id = EXCLUDED.guard_staff_id,
    guard_employee_id = EXCLUDED.guard_employee_id,
    result = EXCLUDED.result,
    created_at = EXCLUDED.created_at;

  RETURN jsonb_build_object(
    'organizations', (SELECT COUNT(*) FROM organizations),
    'branches', (SELECT COUNT(*) FROM branches),
    'branch_products', (SELECT COUNT(*) FROM branch_products),
    'offers', (SELECT COUNT(*) FROM offers),
    'offer_products', (SELECT COUNT(*) FROM offer_products),
    'shoppers', (SELECT COUNT(*) FROM shoppers),
    'staff', (SELECT COUNT(*) FROM staff),
    'orders', (SELECT COUNT(*) FROM orders),
    'order_items', (SELECT COUNT(*) FROM order_items),
    'payments', (SELECT COUNT(*) FROM payments),
    'exit_checks', (SELECT COUNT(*) FROM exit_checks),
    'staff_on_fallback_branch', (
      SELECT COUNT(*) FROM staff_accounts sa
      WHERE NOT EXISTS (
        SELECT 1 FROM branches x
        WHERE lower(trim(x.name)) = lower(trim(sa.assigned_store))
           OR lower(trim(x.short_name)) = lower(trim(sa.assigned_store)))),
    'orders_on_fallback_branch', (
      SELECT COUNT(*) FROM orders o
      WHERE NOT EXISTS (
        SELECT 1 FROM branches x
        WHERE lower(trim(x.name)) = lower(trim(o.store_name))
           OR lower(trim(x.short_name)) = lower(trim(o.store_name)))),
    'shoppers_skipped_bad_phone', (
      SELECT COUNT(*) FROM users u WHERE u.role = 'SHOPPER' AND u.phone !~ '^[0-9]{10}$')
  );
END;
$$;

SELECT expresscart_backfill_legacy();
