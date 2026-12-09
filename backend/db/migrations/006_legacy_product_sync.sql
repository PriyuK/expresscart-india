-- 006: keep each store's copy of the shared (legacy) product list in step (Phase 2c-2).
--
-- From 2c-2 the shopper app, barcode lookups and the bill read the store's own
-- branch_products. Rows copied from the shared list have source = 'LEGACY'.
-- Rows a manager has edited (source MANUAL / CSV / EXCEL / POS_API) belong to
-- that store and are never touched here.
--
-- expresscart_sync_legacy_products(barcodes) copies the given barcodes (NULL =
-- all) from products into every legacy branch:
--   * new or changed products are upserted into LEGACY rows (and re-activated);
--   * LEGACY rows whose product was removed from the shared list are deactivated
--     (never deleted: order lines may point at them);
--   * LEGACY-* offer links follow products.offer_type.
-- Returns the number of branch rows written.

CREATE OR REPLACE FUNCTION expresscart_sync_legacy_products(only_barcodes TEXT[] DEFAULT NULL)
RETURNS INTEGER
LANGUAGE plpgsql AS $$
DECLARE
  written INTEGER := 0;
BEGIN
  -- Products into every branch that came from a legacy store
  INSERT INTO branch_products (branch_id, barcode, name, brand, unit, category, mrp_paise, price_paise,
                               gst_percent, weight_grams, aisle, image_url, display,
                               is_high_value_audit, is_active, source, price_source)
  SELECT b.id, p.barcode, p.name, p.brand, p.unit, p.category,
         p.mrp::bigint * 100, p.store_price::bigint * 100,
         p.gst_percent, p.weight_grams, p.aisle, p.image_url,
         jsonb_build_object(
           'emoji', p.emoji, 'bgColor', p.bg_color, 'accentColor', p.accent_color,
           'packageColorHex', p.package_color_hex, 'packageColorName', p.package_color_name,
           'isQuickTest', p.is_quick_test, 'offerTag', p.offer_tag
         ),
         p.is_high_value_audit, TRUE, 'LEGACY', p.price_source
  FROM products p
  CROSS JOIN branches b
  WHERE b.legacy_store_id IS NOT NULL
    AND (only_barcodes IS NULL OR p.barcode = ANY (only_barcodes))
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
    image_url = COALESCE(EXCLUDED.image_url, branch_products.image_url),
    display = EXCLUDED.display,
    is_high_value_audit = EXCLUDED.is_high_value_audit,
    is_active = TRUE,
    price_source = EXCLUDED.price_source,
    updated_at = NOW()
  WHERE branch_products.source = 'LEGACY';
  GET DIAGNOSTICS written = ROW_COUNT;

  -- Removed from the shared list: deactivate the store copies
  UPDATE branch_products bp SET is_active = FALSE, updated_at = NOW()
  WHERE bp.source = 'LEGACY'
    AND bp.is_active
    AND (only_barcodes IS NULL OR bp.barcode = ANY (only_barcodes))
    AND NOT EXISTS (SELECT 1 FROM products p WHERE p.barcode = bp.barcode);

  -- Every chain with legacy branches has all three legacy offers available
  INSERT INTO offers (org_id, code, name, label, type, rule, priority)
  SELECT lo.org_id, 'LEGACY-' || t.legacy, t.name, t.label, t.type, t.rule::jsonb, 100
  FROM (SELECT DISTINCT org_id FROM branches WHERE legacy_store_id IS NOT NULL) lo
  CROSS JOIN (VALUES
    ('BOGO', 'Buy 1 Get 1 Free', 'BUY 1 GET 1', 'BUY_X_GET_Y',
     '{"buyQty": 1, "getQty": 1, "getPercentOff": 100}'),
    ('BUY_2_EXTRA_10_OFF', 'Buy 2+ get extra 10% off', 'Buy 2+ get extra 10% off', 'BUY_N_PERCENT_OFF',
     '{"minQty": 2, "percentOff": 10}'),
    ('BUY_3_GET_15_OFF', 'Buy 3+ get 15% off', 'Buy 3+ get 15% off', 'BUY_N_PERCENT_OFF',
     '{"minQty": 3, "percentOff": 15}')
  ) AS t(legacy, name, label, type, rule)
  ON CONFLICT (org_id, code) DO NOTHING;

  -- Offer links of LEGACY rows follow products.offer_type
  DELETE FROM offer_products op
  USING offers f, branch_products bp
  WHERE op.offer_id = f.id
    AND f.code LIKE 'LEGACY-%'
    AND bp.id = op.branch_product_id
    AND bp.source = 'LEGACY'
    AND (only_barcodes IS NULL OR bp.barcode = ANY (only_barcodes))
    AND NOT EXISTS (
      SELECT 1 FROM products p WHERE p.barcode = bp.barcode AND f.code = 'LEGACY-' || p.offer_type
    );

  INSERT INTO offer_products (offer_id, branch_product_id)
  SELECT f.id, bp.id
  FROM branch_products bp
  JOIN branches b ON b.id = bp.branch_id
  JOIN products p ON p.barcode = bp.barcode
  JOIN offers f ON f.org_id = b.org_id AND f.code = 'LEGACY-' || p.offer_type
  WHERE bp.source = 'LEGACY'
    AND (only_barcodes IS NULL OR bp.barcode = ANY (only_barcodes))
  ON CONFLICT DO NOTHING;

  RETURN written;
END;
$$;

-- Bring every store copy up to date with the shared list once, now.
SELECT expresscart_sync_legacy_products(NULL);
