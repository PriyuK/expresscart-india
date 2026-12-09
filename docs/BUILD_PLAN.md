# ExpressCart India — Build Plan (v2, multi-store)

_Last updated: 2026-12-09. This is the source of truth for the restructure. Change it in a PR when a decision changes._

## 1. What we are building

A **scan-and-go platform** that many different retail stores (chains) can run, each with many branches.

- **Store / chain** (we call it an *Organization*): e.g. "Chain A", "Chain B". Each one can switch features on or off and has its own branding, POS setup and rules.
- **Branch**: one physical mart. **Each branch has its own product list, prices and offers**, even inside the same chain.
- **People**:

| Role | Who | Main job in the app |
|---|---|---|
| `PLATFORM_ADMIN` | Us (ExpressCart team) | Create organizations, enable modules, support |
| `ORG_ADMIN` | Chain HQ (optional) | Org-wide settings, offers, POS connectors, compare branches |
| `BRANCH_MANAGER` | Head of a branch | Dashboard, staff, catalog, offers, approvals, reports |
| `GUARD` | Exit gate staff | Scan exit pass, audit items, pass/fail, incidents |
| `FLOOR_STAFF` | Refills shelves, walks the floor | Restock tasks, shelf price/stock check, help shoppers, report issues |
| `SHOPPER` | Customer | Scan, cart, offers, pay, exit pass, receipts |

`CASHIER` stays available as an optional role only if a branch enables the *counter handoff* feature.

## 2. Decision: no restart — rebuild foundations in place

Keep: the Expo / React Native Web client, the barcode scanner (ZXing WASM + expo-camera), the Razorpay flow, the UI screens and the login providers (MSG91 / Firebase).

Rebuild: the database, the backend structure, roles/permissions and the large client files (`app/guard.tsx`, `store/useCartStore.ts`, `backend/db/database.ts`).

## 3. Data model (Postgres, all money in **paise**, all IDs UUID)

```
organizations      id, name, slug, legal_name, branding jsonb, settings jsonb, is_active
branches           id, org_id, code, name, address, city, lat, lng, gstin, settings jsonb, is_active
branch_products    id, branch_id, barcode, plu_code, pos_item_id, name, brand, unit, category,
                   mrp_paise, price_paise, gst_percent, weight_grams, aisle,
                   stock_qty, reorder_level, sold_by_weight, is_active,
                   source (POS_API | EXCEL | MANUAL), updated_at
                   UNIQUE (branch_id, barcode)
product_master     barcode, name, brand, image_url, category      -- optional enrichment only
offers             id, org_id, branch_id NULL(=all branches of org), name, type, rule jsonb,
                   starts_at, ends_at, priority, stackable, is_active
offer_products     offer_id, branch_product_id
shoppers           id, phone, name, created_at, legal_accepted_at, policy_version,
                   trust_score            -- GLOBAL across all chains (decided 2026-12-09)
trust_events       id, shopper_id, org_id, branch_id, delta, reason, order_id NULL,
                   staff_id NULL, created_at   -- every trust change, with where and why
staff              id, org_id, branch_id NULL(org-level), employee_id, name, phone, role,
                   pin_hash, pin_salt, is_active, last_login_at
                   UNIQUE (org_id, employee_id)
orders             id, branch_id, order_no (per-branch sequence), shopper_id, status,
                   subtotal_paise, discount_paise, total_paise, gst_paise,
                   payment_status, exit_status, family_group_id, created_at
order_items        id, order_id, branch_product_id, qty, unit_price_paise, discount_paise, gst_percent
payments           id, order_id, provider, provider_order_id, provider_payment_id, status, amount_paise, events jsonb
exit_checks        id, order_id, guard_id, result (PASS|FAIL|OVERRIDE), items_requested jsonb,
                   items_checked jsonb, weight_grams, override_by, reason, created_at
security_events    id, branch_id, order_id, shopper_id, type, source (CLIENT_HINT|GUARD|SYSTEM), severity, data jsonb
floor_tasks        id, branch_id, type (RESTOCK|PRICE_TAG|CUSTOMER_HELP|SPILL|OTHER),
                   branch_product_id, assigned_to, status, created_by, created_at, done_at
stock_movements    id, branch_product_id, delta, reason (SALE|RESTOCK|IMPORT|ADJUST), ref_id, created_at
pos_connectors     id, org_id, branch_id, type (EXCEL | CSV | REST_API), config jsonb,
                   field_mapping jsonb, schedule, secrets_ref, is_active
import_jobs        id, connector_id, branch_id, file_name, status, rows_total, rows_ok, rows_failed,
                   diff_summary jsonb, errors jsonb, created_by, created_at, rolled_back_at
audit_log          id, org_id, branch_id, actor_type, actor_id, action, entity, entity_id,
                   before jsonb, after jsonb, created_at
```

Rules:
- **Every staff/manager query is scoped by `org_id` + `branch_id` taken from the session token, never from the request body.**
- Billing prices come **only** from `branch_products`. Open Food Facts etc. may fill names/images, never prices.
- Migrations live in `backend/db/migrations/` as plain numbered SQL files, applied by `npm run db:migrate` (`backend/db/migrate.ts`). The cold-start `CREATE TABLE IF NOT EXISTS` in `database.ts` is removed at the Phase 2 cutover.
- Existing data is copied by `expresscart_backfill_legacy()` (migration `003`): one organization per legacy `stores.chain`, one branch per store, the global product list copied to every branch. It is idempotent and is re-run at the Phase 2 cutover.
- Deviation from the table above: `orders` keeps its existing text `order_id` (exit passes already issued reference it); the new columns (`org_id`, `branch_id`, `shopper_id`, `order_no`, `*_paise`) are added to it instead of creating a second orders table.

## 4. Per-store customization (feature config)

Each organization has a `settings` object; each branch can override what the org allows. Resolution order:

`platform defaults` → `organization.settings` → `branch.settings`

One typed schema (zod) in `shared/config.ts`, used by both backend and app:

| Key | Type / default | What it controls |
|---|---|---|
| `modules.familyMode` | bool / true | Two-phone family carts |
| `modules.counterHandoff` | bool / true | Low-trust shoppers sent to counter; enables `CASHIER` |
| `modules.weightCheck` | bool / false | Guard weighs the cart (USB/BLE scale) |
| `modules.cartWatchHints` | bool / true | On-phone camera hints (never lowers trust by itself) |
| `modules.trustScoring` | bool / true | Trust score affects audits / counter routing |
| `modules.floorTasks` | bool / true | Floor staff app + "call staff" button for shoppers |
| `audit.randomRate` | 0–1 / 0.1 | Share of orders with a random item audit |
| `audit.highValuePaise` | int / 30000 | Items above this always audited |
| `exitPass.expiryMinutes` | int / 45 | Exit QR validity |
| `checkout.maxItemsSelfCheckout` | int / 200 | Above this → counter |
| `checkout.minOrderPaise` | int / 100 | Razorpay minimum |
| `checkout.counterBelowTrust` | 0–100 / 40 | Shoppers below this trust score go to the counter |
| `checkout.blockedCategories` | string[] / [] | e.g. tobacco, alcohol → counter only |
| `payments.methods` | string[] / ["UPI","CARD"] | Shown in checkout |
| `branding` | logo, colors, display name | Shopper app look per org |

- Backend: `GET /api/config?branchId=` returns the resolved config. **Every rule is enforced on the server too.**
- App: `useFeature('familyMode')` hides or shows screens and buttons.
- Managers can only change keys the org/platform marks as `branchEditable` (platform default: weight check, floor tasks, audit rate and high-value line, exit-pass expiry, max self-checkout items).
- Defaults mirror how the pilot behaves today, so gating a feature by config never changes a live store by surprise. Invalid values and unknown keys are dropped and logged, never applied.

## 5. POS integration (both Excel and API)

One interface, several connectors, in `backend/src/pos/`:

```ts
interface PosConnector {
  pullCatalog(branchId: string): Promise<ImportPreview>; // products, prices, stock
  pushSales?(branchId: string, from: Date, to: Date): Promise<void>; // send scan-and-go sales back
}
```

1. **Excel / CSV upload** (works with any POS):
   - Manager uploads `.xlsx` or `.csv` (parsed on the server, e.g. with `exceljs`).
   - **Column mapping is saved per organization**, because every POS exports different column names (we already have header aliases in `utils/csvCatalog.ts`; reuse them as defaults).
   - Always show a **preview diff** before applying: new items, price changes, removed items, errors per row.
   - Each upload is an `import_job` that can be **rolled back**.
2. **REST API connector** (when the POS has one): URL, auth, field mapping and schedule stored in `pos_connectors`; runs on a Vercel Cron job, then goes through the same preview/apply/log path.
3. **Vendor-specific connectors** later, only if a client's POS needs it.
4. **Sales back to POS**: scan-and-go sales must reach the store's POS/accounts, otherwise stock and books drift. Start with a **daily Excel/CSV export** of sales per branch; add API push when available.

Also support **loose items sold by weight** (fruit/veg) with POS PLU or weight-embedded barcodes (EAN prefix 20–29) — very common in Indian marts.

## 6. Offers engine

Replace the hard-coded `OfferType` enum with rows in `offers`. Rule types:

- `PERCENT_OFF`, `FLAT_OFF` on items
- `BUY_X_GET_Y` (BOGO and variants)
- `BUY_N_PERCENT_OFF` (today's "buy 2 get 10% off")
- `COMBO` (bundle price for a set of items)
- `BASKET` (min basket value → discount)

The calculator lives in `shared/offers.ts` and runs on **both** sides: the app for a live preview, the server for the real bill. The server result always wins.

## 7. What each app gets

**Two separate apps (decided 2026-12-09).** The product ships as two apps that never mix:

| App | Who uses it | Contains |
|---|---|---|
| **ExpressCart** (customer app) | Shoppers only | Scan, cart, pay, exit QR, orders, family mode |
| **ExpressCart Staff** | Guard, floor staff, branch manager, org admin | Staff login → role-based home: guard gate, floor tasks, manager dashboard |

- Separate installs / URLs (e.g. `shop.<domain>` and `staff.<domain>`), separate icons and names.
- The customer app contains **no** staff screens or staff login; the staff app contains **no** shopper flow.
- Shopper sessions are rejected by staff endpoints and vice versa (session `aud` = `shopper` | `staff`).
- Both apps share one backend and one `shared/` package (types, money, offers engine, API client).

### Customer app

**Shopper**
- Branch auto-detect (GPS) → that branch's catalog, offers and branding.
- Scan, cart, offers preview, Razorpay pay, exit QR, receipts from the server.
- "Call staff" button (creates a `CUSTOMER_HELP` floor task) if `floorTasks` is on.
- Family mode only if enabled.

### Staff app

One login screen (employee ID + PIN). After login the app opens the home for that person's role; a manager can also open the guard and floor screens.

**Guard**
- Staff login (employee ID + PIN), branch-scoped.
- Scan exit QR → big PASS / FAIL screen.
- **Audit items chosen by the server** (random rate, high-value items, trust).
- Optional weight check.
- Override needs a manager PIN + reason (saved in `exit_checks` and `audit_log`).
- Report incident.

**Floor staff**
- Task list: low-stock restock tasks (auto-created from `stock_qty` ≤ `reorder_level`), help requests, price-tag fixes.
- Scan any shelf item → price, stock, active offers, aisle; flag a wrong shelf tag.
- Mark restock done (writes `stock_movements`).

**Branch manager** (in the staff app; works on phone, laid out for desktop)
- **Today**: sales, orders, average basket, self-checkout vs counter, live shoppers.
- **Exit gate**: pass/fail rate, overrides, flagged orders.
- **Orders**: search, detail, refunds.
- **Staff**: add/deactivate, reset PIN, roles, activity.
- **Catalog & offers**: Excel/API imports, price edits, offers, stock.
- **Floor**: open tasks, who did what, how fast.
- **Security**: incidents, low-trust shoppers, trust changes with reason.
- **Reports**: daily sales, GST summary, sales export for POS.
- **Settings**: the branch-editable config keys.

**Org admin**: same views across all branches + org settings, org-wide offers, POS connectors.

## 8. Code structure (target)

One repository (npm workspaces), three deployables: customer app, staff app, API.

```
apps/
  customer/             Expo app — shoppers only (home, shop, checkout, orders, family)
  staff/                Expo app — staff only
    app/login           employee ID + PIN
    app/guard/          gate, order review, audit, incident
    app/floor/          tasks, item lookup
    app/manager/        dashboard sections (§7)
shared/                 types, config schema, offers engine, money helpers, API client, UI kit
backend/
  api/                  thin Vercel handlers only (parse → auth → call service → respond)
  src/db/               schema + migrations
  src/middleware/       session (with aud), requireRole, tenancy scope, rate limit
  src/services/         auth, config, catalog, offers, orders, payments, exit, tasks, reports
  src/pos/              connectors (excel, csv, rest) + import jobs
```

`backend/server.mjs` is deleted; local dev uses `npm run api` (`backend/devServer.ts`).

## 9. Phases

Each phase = its own branch + PR. The app must still run after every PR. No new features inside a restructuring PR.

| # | Phase | Done when |
|---|---|---|
| 0 | **Safety net** (2–3 days) | CI (tsc + lint + tests) green; `server.mjs` removed; server refuses to start without secret / DB / Razorpay / SMS config in production; seeded PINs and `pilotOtp` removed; first-admin bootstrap script; tests for pricing, exit pass, auth |
| 1 | **Multi-store data foundation** (1–1.5 wk) | Schema above via migrations; existing data migrated into a default org + branch; money in paise. *Done on `phase-1-multistore`: migrations 001–003, runner + CLI, `shared/money.ts`, tests on an in-memory Postgres. App behaviour unchanged.* |
| 2a | **Security fixes on current tables** | *Done on `phase-2a-security`:* rate limits (OTP send/verify, staff PIN, manager PIN, family join) in Postgres; counter checkout and online payment priced by one server function (`backend/lib/pricing.ts`), phone and counts/weights never taken from the client; unguessable order IDs; orders, order-status and family need a session and are owner-only; family rooms bound to the two members' phones; expired-pass override and counter refunds need a manager (signed in, or ID + PIN on the guard's phone); guards limited to −30/+1 trust changes; catalogue writes manager-only; managers add staff to their own store only; "Buy 3+ get 15% off" label fixed |
| 2b | **Offers engine + store config** | *Done on `phase-2b-offers-config`:* `shared/offers.ts` (all six rule types, priority/stacking, time windows, paise; legacy `offerType` adapter proven identical to the old maths on ~170k cases) now prices both the app preview and the server bill; `shared/config.ts` (zod) resolves platform → org → branch with branch-editable keys; `GET /api/config?branch=` returns config + chain branding |
| 2c-1 | **Staff on the new tables** | *Done on `phase-2c1-staff-rbac`:* staff read from and written to `staff` (legacy `staff_accounts` kept in step for rollback); session carries staff id, chain, branch and role; `requireRole`; branch managers add GUARD / FLOOR_STAFF / CASHIER to their own branch only (branch managers by org admins); manager PIN approval only within the same branch; floor staff cannot change trust; staff sign-in no longer writes a shopper profile; audit log for sign-ins, staff changes, trust changes, expired-pass overrides, refunds and catalogue changes; `npm run staff` (branches / show / assign / deactivate); migration 005 stops the backfill overwriting staff branch and role |
| 2c-2 | **Catalogue on the new tables** | *Done on `phase-2c2-branch-catalog`:* shopper catalogue, barcode lookup, the bill and the guard spot-scan read the store's own `branch_products` (+ linked offers), falling back to the shared list; manager product, price, offer, CSV and delete actions change their store only (rows become MANUAL/CSV and are never overwritten); shared-list changes (live price refresh, imports) reach every store's unedited LEGACY copies via `expresscart_sync_legacy_products` (migration 006); managers can only edit their own store's details |
| 2c-3 | **Orders on the new tables** | *Done on `phase-2c3-orders`:* every order write calls `expresscart_sync_order` (migration 007): branch, chain, shopper, paise, per-branch order number, order lines, payment and exit-check mirrors; shopper rows follow `users` (`expresscart_sync_shopper`); every trust change logged in `trust_events` (where, why, order, staff); staff see and act on their own store's orders only (order view, list, gate approval, counter, physical bill, spot-scan, payment status); spot-scan penalty once per item per order; account deletion also erases the shopper row and trust history |
| 3a | **Catalogue file import** | *Built on `phase-3a-catalog-import`:* `POST /api/catalog-import` (managers, own store only) reads CSV or .xlsx (≤3 MB, ≤20,000 rows; own zip reader on `fflate`, no exceljs); columns matched by saved per-chain mapping then common POS header names; strict row checks (price ≤ MRP, GST slab, known offer, repeat barcodes) reported by line; **preview** stores an `import_jobs` row and shows new / price / other changes / back on sale / removals without writing; **apply** (migration 008, one transaction, 24 h preview limit) writes rows as CSV/EXCEL, offers and stock movements, and snapshots the old rows; **undo** restores the snapshot exactly (newest import only); applied and undone imports are audited |
| 3b | **Daily sales export** | *Built on `phase-3b-sales-export`:* `GET /api/sales-export?date=&format=xlsx|csv|json` (managers: own store; org admins: any store in the chain via `branch=`) and `npm run sales:export`; one India calendar day (default yesterday); exports only orders paid in the app: pay-at-counter and fully re-billed orders are already on the till so are listed but left out, unpaid orders likewise; Excel has Summary, Sales lines (barcode, POS item ID, PLU, qty, price, offer discount, net, GST % and GST backed out of the GST-inclusive price), Orders (with refunds and a note when lines differ from the charge) and GST-by-rate sheets; CSV is the lines only, with spreadsheet-formula guarding; every export audited |
| 4a | **Staff app shell** | *Built on `phase-4a-staff-app`:* one codebase, two apps: `EXPO_PUBLIC_APP_VARIANT=staff` (`app.config.js`) builds ExpressCart Staff from `apps/staff/app` (own name, ids, saved sign-in, no service worker) served at `/staff` from the same Vercel project and API (`scripts/build-web.mjs`, `vercel.json` rewrites; a `staff.<domain>` host can point there later); staff sign-in (employee ID + PIN) → home by role (guard/cashier: gate + lookup; floor staff: lookup; managers: gate, lookup, yesterday's sales download); gate = the existing guard screen moved to `screens/GuardScreen.tsx`; item lookup shows the store's price, MRP, offer, aisle, GST and stock; shop service worker no longer caches API answers (except the catalogue). Still in the shop app until 4c: `/guard` and staff sign-in |
| 4b | **Floor tasks + overrides** | *Built on `phase-4b-floor-tasks`:* `/api/floor-tasks` (via store-tools): restock tasks opened automatically for tracked stock at or below the product's reorder level or the store's `floor.restockAtOrBelow` (default 5), closed again if stock recovers untouched; staff report shelf-tag / spill / other tasks (one open shelf-tag or restock task per product); floor staff and managers claim and finish (a restock adds the counted units and writes a RESTOCK stock movement in one statement); managers cancel; shoppers can send a help request (rate-limited, honours `modules.floorTasks`; the shop app button comes in Phase 6); staff app Tasks screen (help requests first, refreshes every 30 s) and camera scan + "report shelf tag" in item lookup; expired-pass overrides need a reason, saved with the approver on the exit check and in the audit log (migration 009 keeps it when the order is re-mirrored) |
| 4c | **Apps fully separate** | *Built on `phase-4c-separate-apps`:* the shopper app has no staff sign-in or gate screen (checked in the built bundle); its sign-in page links staff to `/staff` on the web; `/guard` forwards to `/staff/gate` (Vercel redirect + in-app fallback); a staff sign-in left in the shopper app is signed out; the server already refuses staff sign-ins on shopper actions and shopper sign-ins on staff actions |
| 2 | **Backend core** (1–1.5 wk) | Thin handlers + services; session carries org/branch/role; `requireRole` + tenancy scope everywhere; zod validation; rate limits (OTP, PIN, family); config resolver; offers engine in `shared/`; server-chosen audits; audit log |
| 3 | **Catalog & POS** (1 wk) | Excel/CSV upload with saved mapping, preview diff, apply, rollback; REST connector + cron; daily sales export |
| 4 | **Staff app** (1.5 wk) | New `apps/staff` with its own login and URL; `guard.tsx` split into guard screens; floor staff screens; role-based home; override approval flow; staff screens removed from the customer app |
| 5 | **Manager + org admin dashboard** (2 wk) | Sections in §7 inside the staff app, backed by SQL aggregate endpoints |
| 6 | **Customer app refactor** (1 wk) | Moved to `apps/customer`; `useCartStore` split; config-gated features; per-org branding; call-staff; receipts from server |
| 7 | **Pilot hardening** (ongoing) | Sentry, backups, load test, DPDP retention, neutral store names |

Rough total for one developer: **9–11 weeks**.

## 10. Open decisions

Decided 2026-12-09:

1. **Two separate apps** (customer, staff), and **one customer app for all chains** with per-chain logo and colours loaded from the branch config.
2. **Sales to POS: daily export** (Excel/CSV per branch). No real-time push needed; `pushSales` stays optional for later.
4. **Trust score is global** — one score per shopper across all chains (`shoppers.trust_score`), with every change logged in `trust_events` (which chain/branch, why, who). The privacy policy must say trust signals are shared across participating stores (DPDP).

Still open:

3. **Counter/cashier flow: keep it** (decided 2026-12-09), behind `modules.counterHandoff`.
