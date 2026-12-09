-- 007: live orders and shoppers into the multi-store tables (Phase 2c-3).
--
-- The legacy orders row stays the record the app reads and writes. After every
-- change the app calls expresscart_sync_order(order_id), which applies the same
-- rules as the one-off backfill (003/005, steps 7-10) to that one order:
--   branch / org / shopper, money in paise, per-branch order number,
--   order lines (written once), the payment mirror and the exit-check mirror.
-- expresscart_sync_shopper(phone) keeps the global shopper row (and its trust
-- score) in step with users, and returns the shopper id.

CREATE OR REPLACE FUNCTION expresscart_sync_shopper(p_phone TEXT)
RETURNS UUID
LANGUAGE plpgsql AS $$
DECLARE
  sid UUID;
BEGIN
  INSERT INTO shoppers (phone, name, trust_score, wallet_balance_paise, is_verified, verified_at,
                        legal_accepted_at, policy_version)
  SELECT u.phone, u.name, LEAST(100, GREATEST(0, u.trust_score)), u.wallet_balance::bigint * 100,
         u.is_verified, u.verified_at, u.legal_accepted_at, u.legal_policy_version
  FROM users u
  WHERE u.phone = p_phone AND u.role = 'SHOPPER' AND u.phone ~ '^[0-9]{10}$'
  ON CONFLICT (phone) DO UPDATE SET
    name = EXCLUDED.name,
    trust_score = EXCLUDED.trust_score,
    wallet_balance_paise = EXCLUDED.wallet_balance_paise,
    is_verified = EXCLUDED.is_verified,
    verified_at = EXCLUDED.verified_at,
    legal_accepted_at = EXCLUDED.legal_accepted_at,
    policy_version = EXCLUDED.policy_version,
    updated_at = NOW();
  SELECT id INTO sid FROM shoppers WHERE phone = p_phone;
  RETURN sid;
END;
$$;

CREATE OR REPLACE FUNCTION expresscart_sync_order(p_order_id TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql AS $$
DECLARE
  o RECORD;
  fallback_branch UUID;
  v_branch UUID;
  v_shopper UUID;
BEGIN
  SELECT * INTO o FROM orders WHERE order_id = p_order_id;
  IF NOT FOUND THEN
    RETURN FALSE;
  END IF;

  -- 7. Branch (store name, else the oldest legacy branch, as in the backfill)
  v_branch := o.branch_id;
  IF v_branch IS NULL THEN
    SELECT id INTO fallback_branch FROM branches
     WHERE legacy_store_id IS NOT NULL ORDER BY created_at, id LIMIT 1;
    SELECT COALESCE(
      (SELECT x.id FROM branches x
        WHERE lower(trim(x.name)) = lower(trim(o.store_name))
           OR lower(trim(x.short_name)) = lower(trim(o.store_name))
        ORDER BY x.created_at LIMIT 1),
      fallback_branch) INTO v_branch;
  END IF;
  IF v_branch IS NULL THEN
    RETURN FALSE;   -- no branches yet (migrations not backfilled)
  END IF;

  IF o.customer_phone ~ '^[0-9]{10}$' THEN
    v_shopper := expresscart_sync_shopper(o.customer_phone);
  END IF;

  -- Order numbers are per branch: serialise numbering within one branch
  PERFORM pg_advisory_xact_lock(hashtext('expresscart_order_no:' || v_branch::text));

  UPDATE orders SET
    branch_id = v_branch,
    org_id = (SELECT org_id FROM branches WHERE id = v_branch),
    shopper_id = COALESCE(v_shopper, orders.shopper_id),
    total_paise = total_price::bigint * 100,
    discount_paise = promo_savings::bigint * 100,
    subtotal_paise = (total_price::bigint + promo_savings::bigint) * 100,
    mrp_paise = total_mrp::bigint * 100,
    refund_amount_paise = refund_amount::bigint * 100,
    order_no = COALESCE(orders.order_no,
      (SELECT COALESCE(MAX(x.order_no), 0) + 1 FROM orders x WHERE x.branch_id = v_branch))
  WHERE order_id = p_order_id;

  SELECT * INTO o FROM orders WHERE order_id = p_order_id;

  -- 8. Order lines (the bill does not change after it is issued)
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
  FROM jsonb_array_elements(
    CASE WHEN jsonb_typeof(o.all_paid_items) = 'array' THEN o.all_paid_items ELSE '[]'::jsonb END
  ) WITH ORDINALITY AS e(item, ord)
  LEFT JOIN branch_products bp ON bp.branch_id = o.branch_id AND bp.barcode = e.item->>'barcode'
  WHERE jsonb_typeof(e.item) = 'object' AND COALESCE(e.item->>'barcode', '') <> ''
  ON CONFLICT (order_id, line_no) DO NOTHING;

  -- 9. Payment mirror (one row per order, kept current)
  INSERT INTO payments (order_id, provider, method, provider_order_id, provider_payment_id, status,
                        amount_paise, refund_id, refund_status, refund_amount_paise, events,
                        is_legacy, created_at)
  VALUES (o.order_id,
          CASE WHEN o.razorpay_order_id IS NOT NULL THEN 'RAZORPAY' ELSE 'OTHER' END,
          o.payment_method, o.razorpay_order_id, o.razorpay_payment_id, o.payment_status,
          GREATEST(0, o.total_price)::bigint * 100, o.razorpay_refund_id, o.refund_status,
          o.refund_amount::bigint * 100, o.payment_events, TRUE, o.created_at)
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

  -- 10. Exit-check mirror once the gate or counter has verified it
  IF o.exit_verified THEN
    INSERT INTO exit_checks (order_id, branch_id, guard_staff_id, guard_employee_id, result,
                             is_legacy, created_at)
    SELECT o.order_id, o.branch_id, st.id, o.verified_by_staff_id,
           CASE WHEN o.verification_mode = 'PHYSICAL_COUNTER_BILL' THEN 'COUNTER' ELSE 'PASS' END,
           TRUE, COALESCE(o.verified_at, NOW())
    FROM (SELECT 1) one
    LEFT JOIN staff st ON st.org_id = o.org_id AND st.employee_id = upper(o.verified_by_staff_id)
    ON CONFLICT (order_id) WHERE is_legacy DO UPDATE SET
      branch_id = EXCLUDED.branch_id,
      guard_staff_id = EXCLUDED.guard_staff_id,
      guard_employee_id = EXCLUDED.guard_employee_id,
      result = EXCLUDED.result,
      created_at = EXCLUDED.created_at;
  END IF;

  RETURN TRUE;
END;
$$;
