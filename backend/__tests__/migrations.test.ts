import { PGlite } from '@electric-sql/pglite';
import { describe, expect, it } from 'vitest';
import { loadMigrations, runLegacyBackfill, runMigrations, type SqlRunner } from '../db/migrate';

function runnerFor(pg: PGlite): SqlRunner {
  return {
    query: async (text, params) => (await pg.query(text, params as any[])).rows as any[],
    exec: async (text) => {
      await pg.exec(text);
    },
  };
}

async function freshDb() {
  const pg = new PGlite();
  return { pg, db: runnerFor(pg) };
}

const one = async <T = any>(db: SqlRunner, text: string, params?: unknown[]) =>
  (await db.query<T>(text, params))[0];
const count = async (db: SqlRunner, table: string, where = 'TRUE') =>
  Number((await one<{ n: number }>(db, `SELECT COUNT(*)::int AS n FROM ${table} WHERE ${where}`)).n);

/** A small copy of what production looks like today, in the legacy tables. */
async function seedLegacy(db: SqlRunner) {
  await db.exec(`
    INSERT INTO stores (id, name, short_name, chain, city, lane, latitude, longitude, catalog_version, created_at) VALUES
      ('dmart-parel', 'DMart Parel', 'Parel', 'DMart', 'Mumbai', 'Lane 1', 19.0, 72.8, 'v1', '2026-01-01'),
      ('dmart-thane', 'DMart Thane', 'Thane', 'DMart', 'Thane', 'Lane 2', 19.2, 72.9, 'v1', '2026-01-02'),
      ('reliance-bkc', 'Reliance Smart BKC', 'BKC', 'Reliance Smart', 'Mumbai', 'Lane 3', 19.06, 72.86, 'v1', '2026-01-03');

    INSERT INTO products (barcode, name, brand, unit, category, mrp, store_price, weight_grams, emoji,
                          bg_color, accent_color, aisle, gst_percent, offer_type, package_color_hex, package_color_name) VALUES
      ('111', 'Biscuits', 'Brand', '100g', 'Snacks', 50, 40, 100, 'x', '#fff', '#000', 'A1', 18, 'BOGO', '#f00', 'red'),
      ('222', 'Rice', 'Brand', '5kg', 'Staples', 300, 250, 5000, 'x', '#fff', '#000', 'B2', 5, 'NONE', '#0f0', 'green'),
      ('333', 'Soap', 'Brand', '1pc', 'Care', 60, 55, 120, 'x', '#fff', '#000', 'C3', 18, 'BUY_3_GET_15_OFF', '#00f', 'blue');

    INSERT INTO users (phone, name, role, trust_score, wallet_balance) VALUES
      ('9876543210', 'Asha', 'SHOPPER', 95, 20),
      ('9876500000', 'Ravi', 'SHOPPER', 140, 0),
      ('12345', 'Broken', 'SHOPPER', 50, 0),
      ('9820000000', 'Staff shadow', 'STORE_STAFF', 95, 0);

    INSERT INTO staff_accounts (employee_id, phone, name, assigned_store, pin_hash, pin_salt, is_active, is_manager) VALUES
      ('MGR-001', '9833900000', 'Manager', 'Dmart', 'h1', 's1', TRUE, TRUE),
      ('emp-201', '9833900001', 'Guard', 'DMart Thane', 'h2', 's2', TRUE, FALSE),
      ('EMP-101', '9833900002', 'Old demo', 'DMart Parel', 'h3', 's3', FALSE, FALSE);

    INSERT INTO orders (order_id, store_name, customer_name, customer_phone, payment_method, upi_ref, signature,
                        total_price, total_mrp, total_savings, promo_savings, total_item_count, cart_weight_grams,
                        all_paid_items, exit_verified, verified_by_staff_id, verified_at, razorpay_order_id,
                        razorpay_payment_id, payment_status, created_at) VALUES
      ('ORD-1', 'DMart Thane', 'Asha', '9876543210', 'UPI', 'u1', 'HMAC-SHA256-x', 290, 400, 110, 40, 4, 5200,
       '[{"barcode":"111","name":"Biscuits","storePrice":40,"mrp":50,"quantity":3,"offerType":"BOGO","gstPercent":18,"cartSlot":1},
         {"barcode":"222","name":"Rice","storePrice":250,"mrp":300,"quantity":1,"offerType":"NONE","gstPercent":5}]',
       TRUE, 'emp-201', '2026-02-01T10:05:00Z', 'order_rz1', 'pay_1', 'PAID', '2026-02-01T10:00:00Z'),
      ('ORD-2', 'DMart Thane', 'Ravi', '9876500000', 'UPI', 'u2', 'HMAC-SHA256-y', 55, 60, 5, 0, 1, 120,
       '[{"barcode":"333","name":"Soap","storePrice":55,"mrp":60,"quantity":1}]',
       FALSE, NULL, NULL, 'order_rz2', NULL, 'PENDING', '2026-02-02T10:00:00Z'),
      ('ORD-3', 'Somewhere Unknown', 'Walk-in', '9000000000', 'COUNTER', 'u3', 'HMAC-SHA256-z', 100, 120, 20, 0, 1, 500,
       '"not-an-array"', FALSE, NULL, NULL, NULL, NULL, 'PAID', '2026-02-03T10:00:00Z');
  `);
}

describe('migrations', () => {
  it('apply cleanly to an empty database and are idempotent', async () => {
    const { db } = await freshDb();
    const first = await runMigrations(db);
    expect(first.applied).toEqual(loadMigrations().map((m) => m.id));

    const second = await runMigrations(db);
    expect(second.applied).toEqual([]);
    expect((await runMigrations(db, { dryRun: true })).pending).toEqual([]);

    // With no legacy stores, a default organization and branch are created
    expect(await one(db, `SELECT o.slug, b.code FROM branches b JOIN organizations o ON o.id = b.org_id`)).toEqual({
      slug: 'default',
      code: 'main',
    });
  });

  it('refuse to run when an applied migration was edited', async () => {
    const { db } = await freshDb();
    const migrations = loadMigrations();
    await runMigrations(db, { migrations });
    const edited = migrations.map((m, i) => (i === 0 ? { ...m, checksum: 'different' } : m));
    await expect(runMigrations(db, { migrations: edited })).rejects.toThrow(/was changed after it was applied/);
  });

  it('roll back a failing migration completely', async () => {
    const { db } = await freshDb();
    const bad = [{ id: '900_bad', checksum: 'x', sql: 'CREATE TABLE t_ok (id INT); SELECT nonsense_fn();' }];
    await expect(runMigrations(db, { migrations: bad })).rejects.toThrow(/900_bad failed and was rolled back/);
    expect(await count(db, 'pg_tables', `tablename = 't_ok'`)).toBe(0);
    expect(await count(db, 'schema_migrations')).toBe(0);
  });
});

describe('legacy backfill', () => {
  async function migratedWithLegacyData() {
    const { db } = await freshDb();
    const all = loadMigrations();
    await runMigrations(db, { migrations: all.filter((m) => m.id.startsWith('001_')) });
    await seedLegacy(db);
    await runMigrations(db, { migrations: all });
    return db;
  }

  it('creates one organization per chain and one branch per store', async () => {
    const db = await migratedWithLegacyData();
    const orgs = await db.query(`SELECT slug, name FROM organizations ORDER BY slug`);
    expect(orgs).toEqual([
      { slug: 'dmart', name: 'DMart' },
      { slug: 'reliance-smart', name: 'Reliance Smart' },
    ]);
    const branches = await db.query(
      `SELECT b.code, o.slug FROM branches b JOIN organizations o ON o.id = b.org_id ORDER BY b.code`
    );
    expect(branches).toEqual([
      { code: 'dmart-parel', slug: 'dmart' },
      { code: 'dmart-thane', slug: 'dmart' },
      { code: 'reliance-bkc', slug: 'reliance-smart' },
    ]);
  });

  it('gives every branch its own copy of the catalogue, in paise', async () => {
    const db = await migratedWithLegacyData();
    expect(await count(db, 'branch_products')).toBe(9);
    const rice = await one(
      db,
      `SELECT bp.price_paise::int AS price, bp.mrp_paise::int AS mrp, bp.source, bp.display->>'packageColorName' AS colour
       FROM branch_products bp JOIN branches b ON b.id = bp.branch_id
       WHERE b.code = 'dmart-parel' AND bp.barcode = '222'`
    );
    expect(rice).toEqual({ price: 25000, mrp: 30000, source: 'LEGACY', colour: 'green' });
  });

  it('turns legacy offer types into org-wide offers linked to products', async () => {
    const db = await migratedWithLegacyData();
    const dmartOffers = await db.query(
      `SELECT f.code, f.type, f.rule FROM offers f JOIN organizations o ON o.id = f.org_id
       WHERE o.slug = 'dmart' ORDER BY f.code`
    );
    expect(dmartOffers).toEqual([
      { code: 'LEGACY-BOGO', type: 'BUY_X_GET_Y', rule: { buyQty: 1, getQty: 1, getPercentOff: 100 } },
      // From migration 006 every chain has all three legacy offers ready to link
      { code: 'LEGACY-BUY_2_EXTRA_10_OFF', type: 'BUY_N_PERCENT_OFF', rule: { minQty: 2, percentOff: 10 } },
      { code: 'LEGACY-BUY_3_GET_15_OFF', type: 'BUY_N_PERCENT_OFF', rule: { minQty: 3, percentOff: 15 } },
    ]);
    // 2 products with offers × 3 branches
    expect(await count(db, 'offer_products')).toBe(6);
  });

  it('copies shoppers with one global trust score and skips bad phone numbers', async () => {
    const db = await migratedWithLegacyData();
    const shoppers = await db.query(`SELECT phone, trust_score, wallet_balance_paise::int AS wallet FROM shoppers ORDER BY phone`);
    expect(shoppers).toEqual([
      { phone: '9876500000', trust_score: 100, wallet: 0 },
      { phone: '9876543210', trust_score: 95, wallet: 2000 },
    ]);
    const report = await runLegacyBackfill(db);
    expect(report.shoppers_skipped_bad_phone).toBe(1);
  });

  it('maps staff to branches and roles, using the fallback branch when the store name does not match', async () => {
    const db = await migratedWithLegacyData();
    const staff = await db.query(
      `SELECT s.employee_id, s.role, s.is_active, b.code AS branch
       FROM staff s JOIN branches b ON b.id = s.branch_id ORDER BY s.employee_id`
    );
    expect(staff).toEqual([
      { employee_id: 'EMP-101', role: 'GUARD', is_active: false, branch: 'dmart-parel' },
      { employee_id: 'EMP-201', role: 'GUARD', is_active: true, branch: 'dmart-thane' },
      // "Dmart" matches no branch name, so the oldest branch is used and reported
      { employee_id: 'MGR-001', role: 'BRANCH_MANAGER', is_active: true, branch: 'dmart-parel' },
    ]);
    expect((await runLegacyBackfill(db)).staff_on_fallback_branch).toBe(1);
  });

  it('links orders to branch, organization and shopper, with paise totals and per-branch numbers', async () => {
    const db = await migratedWithLegacyData();
    const orders = await db.query(
      `SELECT o.order_id, b.code AS branch, (o.org_id = b.org_id) AS org_ok, s.phone AS shopper,
              o.order_no::int AS no, o.total_paise::int AS total, o.subtotal_paise::int AS subtotal,
              o.discount_paise::int AS discount, o.mrp_paise::int AS mrp
       FROM orders o JOIN branches b ON b.id = o.branch_id LEFT JOIN shoppers s ON s.id = o.shopper_id
       ORDER BY o.order_id`
    );
    expect(orders).toEqual([
      { order_id: 'ORD-1', branch: 'dmart-thane', org_ok: true, shopper: '9876543210', no: 1, total: 29000, subtotal: 33000, discount: 4000, mrp: 40000 },
      { order_id: 'ORD-2', branch: 'dmart-thane', org_ok: true, shopper: '9876500000', no: 2, total: 5500, subtotal: 5500, discount: 0, mrp: 6000 },
      { order_id: 'ORD-3', branch: 'dmart-parel', org_ok: true, shopper: null, no: 1, total: 10000, subtotal: 10000, discount: 0, mrp: 12000 },
    ]);
  });

  it('splits paid items into order lines with the same offer maths as checkout', async () => {
    const db = await migratedWithLegacyData();
    const lines = await db.query(
      `SELECT oi.order_id, oi.line_no, oi.barcode, oi.qty, oi.unit_price_paise::int AS price,
              oi.discount_paise::int AS discount, oi.cart_slot, (oi.branch_product_id IS NOT NULL) AS linked
       FROM order_items oi ORDER BY oi.order_id, oi.line_no`
    );
    expect(lines).toEqual([
      { order_id: 'ORD-1', line_no: 1, barcode: '111', qty: 3, price: 4000, discount: 4000, cart_slot: 1, linked: true },
      { order_id: 'ORD-1', line_no: 2, barcode: '222', qty: 1, price: 25000, discount: 0, cart_slot: null, linked: true },
      { order_id: 'ORD-2', line_no: 1, barcode: '333', qty: 1, price: 5500, discount: 0, cart_slot: null, linked: true },
    ]);
  });

  it('records one payment per order and an exit check for verified orders', async () => {
    const db = await migratedWithLegacyData();
    const payments = await db.query(
      `SELECT order_id, provider, status, amount_paise::int AS amount FROM payments ORDER BY order_id`
    );
    expect(payments).toEqual([
      { order_id: 'ORD-1', provider: 'RAZORPAY', status: 'PAID', amount: 29000 },
      { order_id: 'ORD-2', provider: 'RAZORPAY', status: 'PENDING', amount: 5500 },
      { order_id: 'ORD-3', provider: 'OTHER', status: 'PAID', amount: 10000 },
    ]);
    const checks = await db.query(
      `SELECT ec.order_id, ec.result, st.employee_id AS guard FROM exit_checks ec
       LEFT JOIN staff st ON st.id = ec.guard_staff_id`
    );
    expect(checks).toEqual([{ order_id: 'ORD-1', result: 'PASS', guard: 'EMP-201' }]);
  });

  it('can be re-run: no duplicates, picks up new legacy data, keeps imported prices', async () => {
    const db = await migratedWithLegacyData();
    const before = await runLegacyBackfill(db);
    const again = await runLegacyBackfill(db);
    expect(again).toEqual(before);

    // A branch price replaced by a POS import must survive a re-run
    await db.exec(`
      UPDATE branch_products SET price_paise = 23900, source = 'EXCEL'
      WHERE barcode = '222' AND branch_id = (SELECT id FROM branches WHERE code = 'dmart-thane');
      UPDATE products SET store_price = 260 WHERE barcode = '222';
      UPDATE products SET offer_type = 'NONE' WHERE barcode = '111';
      UPDATE orders SET payment_status = 'PAID', razorpay_payment_id = 'pay_2' WHERE order_id = 'ORD-2';
      INSERT INTO orders (order_id, store_name, customer_name, customer_phone, payment_method, upi_ref, signature,
                          total_price, total_mrp, total_savings, total_item_count, cart_weight_grams, created_at)
      VALUES ('ORD-4', 'DMart Thane', 'Asha', '9876543210', 'UPI', 'u4', 'HMAC-SHA256-w', 10, 12, 2, 1, 50, '2026-03-01');
    `);
    await runLegacyBackfill(db);

    const prices = await db.query(
      `SELECT b.code, bp.price_paise::int AS price FROM branch_products bp JOIN branches b ON b.id = bp.branch_id
       WHERE bp.barcode = '222' ORDER BY b.code`
    );
    expect(prices).toEqual([
      { code: 'dmart-parel', price: 26000 },
      { code: 'dmart-thane', price: 23900 },
      { code: 'reliance-bkc', price: 26000 },
    ]);
    // Biscuits lost their BOGO offer: only the soap links remain
    expect(await count(db, 'offer_products')).toBe(3);
    expect(await one(db, `SELECT status, provider_payment_id FROM payments WHERE order_id = 'ORD-2'`)).toEqual({
      status: 'PAID',
      provider_payment_id: 'pay_2',
    });
    expect(Number((await one(db, `SELECT order_no FROM orders WHERE order_id = 'ORD-4'`)).order_no)).toBe(3);
    expect(await count(db, 'payments')).toBe(4);
  });
});

describe('rate-limit counter SQL', () => {
  it('counts hits in a window and restarts after it', async () => {
    const { RATE_LIMIT_HIT_SQL } = await import('../db/database');
    const { db } = await freshDb();
    await runMigrations(db);
    const hit = async () => Number((await one<{ hits: number }>(db, RATE_LIMIT_HIT_SQL, ['k1', 60])).hits);
    expect([await hit(), await hit(), await hit()]).toEqual([1, 2, 3]);
    await db.query(`UPDATE rate_limits SET window_start = NOW() - INTERVAL '61 seconds' WHERE key = 'k1'`);
    expect(await hit()).toBe(1);
    expect(Number((await one<{ hits: number }>(db, RATE_LIMIT_HIT_SQL, ['k2', 60])).hits)).toBe(1);
  });
});
