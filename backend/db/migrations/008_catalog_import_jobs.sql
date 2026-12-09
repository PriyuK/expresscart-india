-- 008: catalogue file imports with preview, apply and undo (Phase 3a).
--
-- A manager uploads a CSV/Excel file; the server validates it and stores the
-- clean rows in import_jobs.payload with status PREVIEW. Applying and undoing
-- are single function calls, so each is all-or-nothing:
--   expresscart_apply_import(job)    snapshot the rows it will touch, upsert,
--                                    offer links, stock movements, "replace all"
--   expresscart_rollback_import(job) restore the snapshot (latest import only)
-- Payload rows: barcode, name, brand, unit, category, mrp_paise, price_paise,
-- gst_percent, weight_grams, aisle, offer_type, stock_qty, plu_code, pos_item_id.

ALTER TABLE import_jobs ADD COLUMN IF NOT EXISTS payload JSONB;
ALTER TABLE import_jobs ADD COLUMN IF NOT EXISTS replace_all BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE import_jobs ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'CSV'
  CHECK (source IN ('CSV', 'EXCEL', 'POS_API'));
ALTER TABLE import_jobs ADD COLUMN IF NOT EXISTS mapping JSONB;

CREATE OR REPLACE FUNCTION expresscart_apply_import(p_job UUID)
RETURNS JSONB
LANGUAGE plpgsql AS $$
DECLARE
  j import_jobs%ROWTYPE;
  v_org UUID;
  v_barcodes TEXT[];
  v_new TEXT[];
  v_snapshot JSONB;
  v_written INTEGER;
  v_removed INTEGER := 0;
BEGIN
  SELECT * INTO j FROM import_jobs WHERE id = p_job FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'IMPORT_NOT_FOUND'; END IF;
  IF j.status <> 'PREVIEW' THEN RAISE EXCEPTION 'IMPORT_NOT_PREVIEW'; END IF;
  IF j.created_at < NOW() - INTERVAL '24 hours' THEN RAISE EXCEPTION 'IMPORT_EXPIRED'; END IF;
  SELECT org_id INTO v_org FROM branches WHERE id = j.branch_id;

  -- One import at a time per store
  PERFORM pg_advisory_xact_lock(hashtext('expresscart_import:' || j.branch_id::text));

  SELECT COALESCE(array_agg(x->>'barcode'), '{}') INTO v_barcodes
  FROM jsonb_array_elements(COALESCE(j.payload, '[]'::jsonb)) x;

  SELECT COALESCE(array_agg(b), '{}') INTO v_new
  FROM unnest(v_barcodes) b
  WHERE NOT EXISTS (SELECT 1 FROM branch_products bp WHERE bp.branch_id = j.branch_id AND bp.barcode = b);

  -- Snapshot every row this import can change, and its offer links
  WITH touched AS (
    SELECT bp.* FROM branch_products bp
    WHERE bp.branch_id = j.branch_id
      AND (bp.barcode = ANY (v_barcodes) OR (j.replace_all AND bp.is_active))
  )
  SELECT jsonb_build_object(
    'rows', COALESCE((SELECT jsonb_agg(to_jsonb(t)) FROM touched t), '[]'::jsonb),
    'links', COALESCE((SELECT jsonb_agg(jsonb_build_object('offer_id', op.offer_id, 'branch_product_id', op.branch_product_id))
                       FROM offer_products op JOIN touched t ON t.id = op.branch_product_id), '[]'::jsonb),
    'new_barcodes', to_jsonb(v_new)
  ) INTO v_snapshot;

  -- Upsert the file's rows; they now belong to the store
  INSERT INTO branch_products (branch_id, barcode, name, brand, unit, category, mrp_paise, price_paise,
                               gst_percent, weight_grams, aisle, stock_qty, plu_code, pos_item_id,
                               is_high_value_audit, is_active, source, price_source)
  SELECT j.branch_id, i.barcode, i.name, i.brand, i.unit, i.category, i.mrp_paise, i.price_paise,
         COALESCE(i.gst_percent, 0), i.weight_grams, i.aisle, i.stock_qty, i.plu_code, i.pos_item_id,
         i.price_paise >= 30000, TRUE, j.source, 'STORE_POS'
  FROM jsonb_to_recordset(j.payload) AS i(
    barcode TEXT, name TEXT, brand TEXT, unit TEXT, category TEXT, mrp_paise BIGINT, price_paise BIGINT,
    gst_percent NUMERIC, weight_grams INT, aisle TEXT, offer_type TEXT, stock_qty INT, plu_code TEXT, pos_item_id TEXT)
  ON CONFLICT (branch_id, barcode) DO UPDATE SET
    name = EXCLUDED.name,
    brand = COALESCE(EXCLUDED.brand, branch_products.brand),
    unit = COALESCE(EXCLUDED.unit, branch_products.unit),
    category = COALESCE(EXCLUDED.category, branch_products.category),
    mrp_paise = EXCLUDED.mrp_paise,
    price_paise = EXCLUDED.price_paise,
    gst_percent = EXCLUDED.gst_percent,
    weight_grams = COALESCE(EXCLUDED.weight_grams, branch_products.weight_grams),
    aisle = COALESCE(EXCLUDED.aisle, branch_products.aisle),
    stock_qty = COALESCE(EXCLUDED.stock_qty, branch_products.stock_qty),
    plu_code = COALESCE(EXCLUDED.plu_code, branch_products.plu_code),
    pos_item_id = COALESCE(EXCLUDED.pos_item_id, branch_products.pos_item_id),
    is_high_value_audit = EXCLUDED.is_high_value_audit,
    is_active = TRUE,
    source = EXCLUDED.source,
    price_source = 'STORE_POS',
    updated_at = NOW();
  GET DIAGNOSTICS v_written = ROW_COUNT;

  -- A blank GST cell keeps the product's current rate (new products get 0)
  UPDATE branch_products bp SET gst_percent = (r->>'gst_percent')::numeric
  FROM jsonb_array_elements(v_snapshot->'rows') r,
       jsonb_to_recordset(j.payload) AS i(barcode TEXT, gst_percent NUMERIC)
  WHERE bp.id = (r->>'id')::uuid AND i.barcode = bp.barcode AND i.gst_percent IS NULL;

  -- Offers: rows that name an offer get exactly that legacy offer
  INSERT INTO offers (org_id, code, name, label, type, rule, priority)
  SELECT v_org, 'LEGACY-' || t.legacy, t.name, t.label, t.type, t.rule::jsonb, 100
  FROM (VALUES
    ('BOGO', 'Buy 1 Get 1 Free', 'BUY 1 GET 1', 'BUY_X_GET_Y', '{"buyQty": 1, "getQty": 1, "getPercentOff": 100}'),
    ('BUY_2_EXTRA_10_OFF', 'Buy 2+ get extra 10% off', 'Buy 2+ get extra 10% off', 'BUY_N_PERCENT_OFF', '{"minQty": 2, "percentOff": 10}'),
    ('BUY_3_GET_15_OFF', 'Buy 3+ get 15% off', 'Buy 3+ get 15% off', 'BUY_N_PERCENT_OFF', '{"minQty": 3, "percentOff": 15}')
  ) AS t(legacy, name, label, type, rule)
  ON CONFLICT (org_id, code) DO NOTHING;

  DELETE FROM offer_products op
  USING offers f, branch_products bp,
        jsonb_to_recordset(j.payload) AS i(barcode TEXT, offer_type TEXT)
  WHERE op.offer_id = f.id AND f.code LIKE 'LEGACY-%'
    AND bp.id = op.branch_product_id AND bp.branch_id = j.branch_id AND bp.barcode = i.barcode
    AND i.offer_type IS NOT NULL
    AND f.code IS DISTINCT FROM 'LEGACY-' || i.offer_type;

  INSERT INTO offer_products (offer_id, branch_product_id)
  SELECT f.id, bp.id
  FROM jsonb_to_recordset(j.payload) AS i(barcode TEXT, offer_type TEXT)
  JOIN branch_products bp ON bp.branch_id = j.branch_id AND bp.barcode = i.barcode
  JOIN offers f ON f.org_id = v_org AND f.code = 'LEGACY-' || i.offer_type
  WHERE i.offer_type IS NOT NULL AND i.offer_type <> 'NONE'
  ON CONFLICT DO NOTHING;

  -- "Replace all": everything else in the store is switched off (kept for history)
  IF j.replace_all THEN
    UPDATE branch_products SET is_active = FALSE,
           source = CASE WHEN source = 'LEGACY' THEN 'MANUAL' ELSE source END,
           updated_at = NOW()
    WHERE branch_id = j.branch_id AND is_active AND NOT (barcode = ANY (v_barcodes));
    GET DIAGNOSTICS v_removed = ROW_COUNT;
  END IF;

  -- Stock changes the file brought in
  INSERT INTO stock_movements (branch_product_id, delta, reason, ref_type, ref_id, staff_id)
  SELECT bp.id, bp.stock_qty - COALESCE((r->>'stock_qty')::int, 0), 'IMPORT', 'import_job', p_job::text, j.created_by
  FROM branch_products bp
  JOIN jsonb_to_recordset(j.payload) AS i(barcode TEXT, stock_qty INT) ON i.barcode = bp.barcode
  LEFT JOIN jsonb_array_elements(v_snapshot->'rows') r ON (r->>'id')::uuid = bp.id
  WHERE bp.branch_id = j.branch_id AND i.stock_qty IS NOT NULL
    AND bp.stock_qty IS DISTINCT FROM (r->>'stock_qty')::int;

  UPDATE import_jobs SET status = 'APPLIED', applied_at = NOW(), snapshot = v_snapshot
  WHERE id = p_job;

  RETURN jsonb_build_object('written', v_written, 'removed', v_removed, 'new', COALESCE(array_length(v_new, 1), 0));
END;
$$;

CREATE OR REPLACE FUNCTION expresscart_rollback_import(p_job UUID)
RETURNS JSONB
LANGUAGE plpgsql AS $$
DECLARE
  j import_jobs%ROWTYPE;
  v_latest UUID;
  v_restored INTEGER;
  v_new TEXT[];
BEGIN
  SELECT * INTO j FROM import_jobs WHERE id = p_job FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'IMPORT_NOT_FOUND'; END IF;
  IF j.status <> 'APPLIED' THEN RAISE EXCEPTION 'IMPORT_NOT_APPLIED'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('expresscart_import:' || j.branch_id::text));

  -- Only the store's most recent import can be undone; older ones would wipe later changes
  SELECT id INTO v_latest FROM import_jobs
   WHERE branch_id = j.branch_id AND status = 'APPLIED' AND kind = 'CATALOG'
   ORDER BY applied_at DESC, created_at DESC LIMIT 1;
  IF v_latest IS DISTINCT FROM p_job THEN RAISE EXCEPTION 'IMPORT_NOT_LATEST'; END IF;

  -- Stock goes back too: reverse exactly what this import recorded
  INSERT INTO stock_movements (branch_product_id, delta, reason, ref_type, ref_id)
  SELECT branch_product_id, -SUM(delta), 'IMPORT', 'import_rollback', p_job::text
  FROM stock_movements
  WHERE ref_type = 'import_job' AND ref_id = p_job::text
  GROUP BY branch_product_id
  HAVING SUM(delta) <> 0;

  UPDATE branch_products bp SET
    name = r.name, brand = r.brand, unit = r.unit, category = r.category,
    mrp_paise = r.mrp_paise, price_paise = r.price_paise, gst_percent = r.gst_percent,
    weight_grams = r.weight_grams, aisle = r.aisle, image_url = r.image_url, display = r.display,
    is_high_value_audit = r.is_high_value_audit, stock_qty = r.stock_qty, reorder_level = r.reorder_level,
    plu_code = r.plu_code, pos_item_id = r.pos_item_id, sold_by_weight = r.sold_by_weight,
    is_active = r.is_active, source = r.source, price_source = r.price_source, updated_at = NOW()
  FROM jsonb_populate_recordset(NULL::branch_products, j.snapshot->'rows') r
  WHERE bp.id = r.id;
  GET DIAGNOSTICS v_restored = ROW_COUNT;

  -- Products this import added are switched off (order lines may already point at them)
  SELECT COALESCE(array_agg(x), '{}') INTO v_new FROM jsonb_array_elements_text(j.snapshot->'new_barcodes') x;
  UPDATE branch_products SET is_active = FALSE, stock_qty = NULL, updated_at = NOW()
  WHERE branch_id = j.branch_id AND barcode = ANY (v_new);

  -- Offer links back as they were
  DELETE FROM offer_products op
  USING branch_products bp
  WHERE bp.id = op.branch_product_id AND bp.branch_id = j.branch_id
    AND (bp.id IN (SELECT (r->>'id')::uuid FROM jsonb_array_elements(j.snapshot->'rows') r)
         OR bp.barcode = ANY (v_new));
  INSERT INTO offer_products (offer_id, branch_product_id)
  SELECT (l->>'offer_id')::uuid, (l->>'branch_product_id')::uuid
  FROM jsonb_array_elements(j.snapshot->'links') l
  ON CONFLICT DO NOTHING;

  UPDATE import_jobs SET status = 'ROLLED_BACK', rolled_back_at = NOW() WHERE id = p_job;
  RETURN jsonb_build_object('restored', v_restored, 'deactivated', COALESCE(array_length(v_new, 1), 0));
END;
$$;
