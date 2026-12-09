-- Phase 4b: floor tasks and recorded gate overrides.
--
-- 1. At most one open restock task and one open shelf-tag task per product,
--    so automatic and repeated reports never pile up duplicates.
-- 2. A gate override (expired pass approved by a manager, with a reason) is
--    written onto the order's exit check. The order mirror
--    (expresscart_sync_order) rewrites that row whenever the order changes;
--    this trigger keeps the override's result, approver and reason.

CREATE UNIQUE INDEX IF NOT EXISTS floor_tasks_one_open_restock
  ON floor_tasks (branch_product_id)
  WHERE type = 'RESTOCK' AND status IN ('OPEN', 'IN_PROGRESS');

CREATE UNIQUE INDEX IF NOT EXISTS floor_tasks_one_open_price_tag
  ON floor_tasks (branch_product_id)
  WHERE type = 'PRICE_TAG' AND status IN ('OPEN', 'IN_PROGRESS');

CREATE INDEX IF NOT EXISTS floor_tasks_branch_done_idx ON floor_tasks (branch_id, done_at DESC)
  WHERE status = 'DONE';

CREATE OR REPLACE FUNCTION expresscart_keep_exit_override()
RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.result = 'OVERRIDE' AND NEW.result IS DISTINCT FROM 'OVERRIDE' THEN
    NEW.result := OLD.result;
    NEW.override_by := OLD.override_by;
    NEW.reason := OLD.reason;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS exit_checks_keep_override ON exit_checks;
CREATE TRIGGER exit_checks_keep_override
  BEFORE UPDATE ON exit_checks
  FOR EACH ROW EXECUTE FUNCTION expresscart_keep_exit_override();
