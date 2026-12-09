# ExpressCart India — Dedicated Backend & PostgreSQL Database

This `backend/` folder is a **100% self-contained Vercel Serverless & Node.js Backend** with **Cloud PostgreSQL (`@neondatabase/serverless`)** persistence.

## Folder Structure
- `api/health.ts` — `GET /api/health` (checks PostgreSQL connection & table counts)
- `api/catalog.ts` — `GET /api/catalog` (GPS Haversine store auto-detection + full catalog & BOGO/Combo offer sync)
- `api/auth.ts` — `GET/POST /api/auth` (Mobile OTP verification, Aadhaar Last-4 KYC, Trust Score & ExpressCart Wallet balance)
- `api/family.ts` — `GET/POST /api/family` (Cross-device 2-cart Family Mode sync under 1 single bill)
- `api/orders.ts` — `GET/POST /api/orders` (Checkout, HMAC-SHA256 QR signing & Guard Reverse Barcode Spot-Scanner)
- `db/migrations/*.sql` — The database schema as numbered migrations: `001` is the current single-store schema, `002` adds the multi-store tables, `003` copies existing data into them
- `db/migrate.ts` — Migration runner (checksums, one transaction per migration, advisory lock)
- `db/database.ts` — Auto-migrating PostgreSQL repository (automatically creates tables & seeds all 18 products on first connection, with local fallback if `DATABASE_URL` is not yet set)
- `db/seedData.ts` — Initial store branches, SKUs, visual package signatures, and Mart Promo rules
- `devServer.ts` — Local development server on port 4000 (`npm run api` from the project root). It runs the same `api/*` handlers Vercel deploys, so there is only one backend implementation.
- `lib/runtimeConfig.ts` — Fail-closed checks: on deployed environments the backend refuses weak/missing secrets, the temp-file database and OTP codes in responses. `GET /api/health` lists any missing settings (names only).
- `scripts/bootstrapManager.ts` — Creates the first store manager with a one-time PIN (`npm run bootstrap:manager -- --employee-id MGR-001 --name "..." --phone 98xxxxxxxx --store "..." --deactivate-demo`). Staff accounts are no longer seeded.
- `lib/pricing.ts` — The only place a cart is priced: catalogue prices, weights and offers for online payment and counter checkout alike
- `lib/rateLimit.ts` — Postgres-backed limits on OTP, staff/manager PIN and family PIN attempts (429 with `Retry-After`)
- `lib/staffAuth.ts` — Manager approval (signed-in manager, or manager ID + PIN) for expired-pass overrides and refunds
- `npm run staff -- branches | show | assign | deactivate` — staff admin until the manager dashboard exists (`scripts/staffAdmin.ts`). Like `bootstrap:manager`, it uses DATABASE_URL, or else `.env.local` in the current folder, and says which.
- Per-store catalogue: `branch_products` rows with source `LEGACY` mirror the shared `products` table (migration 006 keeps them in step); rows a manager edits become `MANUAL`/`CSV` and belong to that store. `lib/pricing.ts` `priceCart(..., { store })` and `lookupStoreProduct` price from the store's list first.
- Orders: the legacy `orders` row is still the app's record; after every write `expresscart_sync_order` (migration 007) mirrors it into `order_items`, `payments`, `exit_checks` and the new order columns. Trust changes go through `dbRecordTrustEvent` (table `trust_events`). Staff order access is checked by `staffCanAccessOrder` (`lib/staffAuth.ts`).
- Catalogue import: `api/catalog-import.ts` (preview / apply / rollback / list) → `lib/catalogImport.ts` (read CSV or .xlsx via `lib/xlsx.ts`, validate with `shared/catalogImport.ts`, diff) → `import_jobs`; apply and undo are the plpgsql functions `expresscart_apply_import` / `expresscart_rollback_import` (migration 008).
- Sales export: `api/sales-export.ts` and `scripts/salesExport.ts` (`npm run sales:export -- --branch "<store>" [--date YYYY-MM-DD] [--format xlsx|csv]`) → `lib/salesExport.ts` (which orders go to the POS, GST, files) → `dbGetBranchSalesDay`; .xlsx written by `writeXlsx` in `lib/xlsx.ts`.
- Audit log: `dbWriteAudit()` records sign-ins, staff changes, trust changes, expired-pass overrides, refunds and catalogue changes in `audit_log` (never PINs or hashes; shopper phones as last 4 digits)
- `api/config.ts` — `GET /api/config?branch=<branch id | legacy store id | name>`: resolved store config and chain branding (public, no secrets)
- `../shared/offers.ts` — Offers engine used by both the app preview and the server bill (paise); `../shared/config.ts` — store config schema and resolver
- `scripts/migrate.ts` — `npm run db:migrate` (add `-- --dry-run` to preview) and `npm run db:backfill`
- `vercel.json` & `package.json` — Ready for standalone Vercel deployment

## How to Deploy `backend/` to Vercel with a Dedicated PostgreSQL Database
1. Deploy this `backend/` folder to Vercel (or deploy from the project root):
   ```bash
   cd backend
   npx vercel --prod
   ```
2. Attach a free **Neon Serverless PostgreSQL** database in 1 click on Vercel:
   ```bash
   npx vercel integration add neon
   ```
   *(Or paste any PostgreSQL connection string as `DATABASE_URL` in your Vercel Project Settings -> Environment Variables).*
3. On the very first API request, `db/database.ts` automatically runs `CREATE TABLE IF NOT EXISTS` for all 5 tables (`stores`, `products`, `users`, `family_sessions`, `orders`) and seeds the catalog!


## Database migrations

The schema lives in `db/migrations`. Never edit a migration that has been applied; add a new numbered file instead (the runner refuses edited files).

```powershell
$env:DATABASE_URL = "postgresql://..."   # target database
npm run db:migrate -- --dry-run          # what would run
npm run db:migrate                       # apply
```

**Multi-store tables (Phase 1).** Migration `002` adds organizations, branches, per-branch products, offers, shoppers (global trust score), staff roles, order lines, payments, exit checks, floor tasks, stock, POS connectors, import jobs and the audit log. The app still reads and writes the old tables until the Phase 2 cutover. Until then, `npm run db:backfill` refreshes the copies (safe to repeat). Its report lists staff and orders whose store name matched no branch; those were put on the oldest branch and should be checked.
