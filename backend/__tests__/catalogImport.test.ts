import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Phase 3a: catalogue file import (preview → apply → undo) for one store,
 * on a real in-process Postgres with every migration applied.
 */
vi.mock('@neondatabase/serverless', async () => (await import('./pgliteNeon')).neonModule);

import { pg, runner } from './pgliteNeon';
import { runLegacyBackfill, runMigrations } from '../db/migrate';
import { hashSecret } from '../lib/auth';
import { callHandler } from './helpers';

const PIN = '482913';
const PAREL = 'DMart Parel';
const THANE = 'DMart Thane';

let db: typeof import('../db/database');
let pricing: typeof import('../lib/pricing');
let importHandler: (req: any, res: any) => unknown;
let managerToken = '';
let guardToken = '';
let thaneToken = '';
const saved = process.env.DATABASE_URL;

function product(barcode: string, storePrice: number, offerType: any = 'NONE'): any {
  return {
    barcode, name: `Item ${barcode}`, brand: 'Test', unit: '1 pc', category: 'Staples',
    mrp: storePrice + 10, storePrice, weightGrams: 500, emoji: 'TT', bgColor: '#fff',
    accentColor: '#000', aisle: 'A1', gstPercent: 5, offerType, packageColorHex: '#f00',
    packageColorName: 'red', priceSource: 'STORE_POS',
  };
}

async function row(store: string, barcode: string) {
  return (
    await pg.query<any>(
      `SELECT bp.* FROM branch_products bp JOIN branches b ON b.id = bp.branch_id WHERE b.name = $1 AND bp.barcode = $2`,
      [store, barcode]
    )
  ).rows[0];
}

const call = (body: Record<string, unknown>, token = managerToken) => callHandler(importHandler, { token, body });
const preview = (csvText: string, extra: Record<string, unknown> = {}) => call({ action: 'preview', csvText, fileName: 'items.csv', ...extra });
const csv = (...lines: string[]) => ['barcode,name,mrp,store_price,offer_type,stock_qty', ...lines].join('\n');

async function login(employeeId: string) {
  const r = await callHandler((await import('../api/auth')).default, {
    body: { action: 'staff-login', employeeId, staffPin: PIN },
  });
  return r.payload.sessionToken as string;
}

beforeAll(async () => {
  await runMigrations(runner, { log: () => {} });
  const { hash, salt } = hashSecret(PIN);
  await pg.query(`
    INSERT INTO stores (id, name, short_name, chain, city, lane, latitude, longitude, catalog_version, created_at) VALUES
      ('dmart-parel', '${PAREL}', 'Parel', 'DMart', 'Mumbai', 'L2', 19.0, 72.8, 'v1', '2026-01-02'),
      ('dmart-thane', '${THANE}', 'Thane', 'DMart', 'Thane', 'L3', 19.2, 72.9, 'v1', '2026-01-03')`);
  await pg.query(
    `INSERT INTO staff_accounts (employee_id, phone, name, assigned_store, pin_hash, pin_salt, is_active, is_manager) VALUES
       ('MGR-PAREL', '9800000101', 'Parel Manager', '${PAREL}', $1, $2, TRUE, TRUE),
       ('GRD-PAREL', '9800000102', 'Parel Guard', '${PAREL}', $1, $2, TRUE, FALSE),
       ('MGR-THANE', '9800000103', 'Thane Manager', '${THANE}', $1, $2, TRUE, TRUE)`,
    [hash, salt]
  );
  await runLegacyBackfill(runner);

  process.env.DATABASE_URL = 'postgresql://user:pass@fake-host.example/neondb';
  vi.resetModules();
  db = await import('../db/database');
  pricing = await import('../lib/pricing');
  importHandler = (await import('../api/catalog-import')).default;
  await db.dbBulkUpsertProducts([product('111', 100, 'BOGO'), product('222', 50), product('333', 200)]);
  managerToken = await login('MGR-PAREL');
  guardToken = await login('GRD-PAREL');
  thaneToken = await login('MGR-THANE');
}, 60000);

afterAll(() => {
  if (saved === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = saved;
});

beforeEach(async () => {
  await pg.query('DELETE FROM rate_limits');
});

describe('who can import', () => {
  it('refuses guards', async () => {
    const r = await call({ action: 'preview', csvText: csv('222,X,60,45,,') }, guardToken);
    expect(r.statusCode).toBe(403);
  });
});

describe('preview', () => {
  it('shows every change and writes nothing', async () => {
    const r = await preview(csv('222,Item 222,60,45,BUY_2_EXTRA_10_OFF,', '444,New Ghee,600,550,,12', '111,Item 111,110,100,BOGO,', '555,Bad,10,20,,'));
    expect(r.statusCode).toBe(200);
    expect(r.payload.summary).toMatchObject({ new: 1, price: 1, unchanged: 1, remove: 0, errors: 1 });
    const change = r.payload.changes.find((c: any) => c.barcode === '222');
    expect(change.kind).toBe('PRICE');
    expect(change.details.join(' ')).toMatch(/₹50.*₹45/);
    expect(r.payload.errors[0]).toMatchObject({ row: 5, barcode: '555' });
    expect(Number((await row(PAREL, '222')).price_paise)).toBe(5000);
    expect(await row(PAREL, '444')).toBeUndefined();
  });

  it('reads an Excel upload sent as base64', async () => {
    const { strToU8, zipSync } = await import('fflate');
    const cell = (ref: string, s: string) => `<c r="${ref}" t="inlineStr"><is><t>${s}</t></is></c>`;
    const xlsx = zipSync({
      'xl/workbook.xml': strToU8('<workbook><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>'),
      'xl/_rels/workbook.xml.rels': strToU8('<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>'),
      'xl/worksheets/sheet1.xml': strToU8(
        `<worksheet><sheetData><row r="1">${cell('A1', 'EAN')}${cell('B1', 'Item Name')}${cell('C1', 'Selling Price')}</row>` +
          `<row r="2"><c r="A2"><v>222</v></c>${cell('B2', 'Item 222')}<c r="C2"><v>48</v></c></row></sheetData></worksheet>`
      ),
    });
    const r = await call({ action: 'preview', fileName: 'items.xlsx', contentBase64: Buffer.from(xlsx).toString('base64') });
    expect(r.statusCode).toBe(200);
    expect(r.payload.summary).toMatchObject({ price: 1 });
  });

  it('returns the headers when required columns are missing', async () => {
    const r = await preview('code,desc,rate\n222,Item,45');
    expect(r.statusCode).toBe(400);
    expect(r.payload.headers).toEqual(['code', 'desc', 'rate']);
    const mapped = await preview('code,desc,rate\n222,Item 222,45', { mapping: { barcode: 'code', name: 'desc', storePrice: 'rate' } });
    expect(mapped.statusCode).toBe(200);
  });
});

describe('apply and undo', () => {
  it('applies a preview to this store only, then undoes it exactly', async () => {
    const p = await preview(csv('222,Item 222,60,45,BUY_2_EXTRA_10_OFF,', '444,New Ghee,600,550,,12'));
    const applied = await call({ action: 'apply', jobId: p.payload.jobId });
    expect(applied.statusCode).toBe(200);
    expect(applied.payload.result).toMatchObject({ written: 2, new: 1 });

    expect(await row(PAREL, '222')).toMatchObject({ source: 'CSV', price_paise: 4500 });
    expect(Number((await row(THANE, '222')).price_paise)).toBe(5000);
    expect(Number((await row(PAREL, '444')).stock_qty)).toBe(12);
    // Staff item lookup shows stock on hand
    expect((await db.dbGetBranchProduct((await db.dbResolveBranch(PAREL))!.id, '444'))?.stockQty).toBe(12);
    const parel = await pricing.priceCart([{ barcode: '222', quantity: 2 }], [], { store: PAREL });
    expect(parel.ok && parel.cart.promoSavings).toBe(9);

    // Can't apply twice
    expect((await call({ action: 'apply', jobId: p.payload.jobId })).statusCode).toBe(409);
    // Another store's manager can't see or touch it
    expect((await call({ action: 'rollback', jobId: p.payload.jobId }, thaneToken)).statusCode).toBe(404);

    const undone = await call({ action: 'rollback', jobId: p.payload.jobId });
    expect(undone.statusCode).toBe(200);
    expect(await row(PAREL, '222')).toMatchObject({ source: 'LEGACY', price_paise: 5000 });
    expect((await row(PAREL, '444')).is_active).toBe(false);
    const stock = await pg.query<any>(
      `SELECT COALESCE(SUM(delta), 0)::int AS s FROM stock_movements sm JOIN branch_products bp ON bp.id = sm.branch_product_id
       JOIN branches b ON b.id = bp.branch_id WHERE b.name = $1 AND bp.barcode = '444'`,
      [PAREL]
    );
    expect(stock.rows[0].s).toBe(0);

    const audit = (await db.dbListAuditLog()).map((e) => e.action);
    expect(audit).toEqual(expect.arrayContaining(['CATALOG_IMPORT_APPLY', 'CATALOG_IMPORT_ROLLBACK']));
  });

  it('only undoes the most recent import', async () => {
    const first = await preview(csv('333,Item 333,210,190,,'));
    await call({ action: 'apply', jobId: first.payload.jobId });
    const second = await preview(csv('333,Item 333,210,180,,'));
    await call({ action: 'apply', jobId: second.payload.jobId });

    const older = await call({ action: 'rollback', jobId: first.payload.jobId });
    expect(older.statusCode).toBe(409);
    expect(older.payload.code).toBe('NOT_LATEST');

    await call({ action: 'rollback', jobId: second.payload.jobId });
    expect(Number((await row(PAREL, '333')).price_paise)).toBe(19000);
    await call({ action: 'rollback', jobId: first.payload.jobId });
    expect(Number((await row(PAREL, '333')).price_paise)).toBe(20000);
  });

  it('replace-all takes everything else off sale, and undo brings it back', async () => {
    const p = await preview(csv('111,Item 111,110,100,BOGO,'), { replaceAll: true });
    expect(p.payload.summary.remove).toBe(2);
    await call({ action: 'apply', jobId: p.payload.jobId });
    expect((await row(PAREL, '222')).is_active).toBe(false);
    expect((await row(THANE, '222')).is_active).toBe(true);
    expect(await db.dbGetBranchProduct((await db.dbResolveBranch(PAREL))!.id, '222')).toBeNull();

    await call({ action: 'rollback', jobId: p.payload.jobId });
    expect((await row(PAREL, '222')).is_active).toBe(true);
  });

  it('remembers a chosen column mapping for the next file', async () => {
    const p = await preview('code,desc,rate\n222,Item 222,47', { mapping: { barcode: 'code', name: 'desc', storePrice: 'rate' } });
    await call({ action: 'apply', jobId: p.payload.jobId });
    const next = await preview('code,desc,rate\n222,Item 222,46');
    expect(next.statusCode).toBe(200);
    const list = await callHandler(importHandler, { method: 'GET', token: managerToken });
    expect(list.payload.savedMapping).toMatchObject({ barcode: 'code' });
    expect(list.payload.jobs.length).toBeGreaterThan(0);
    expect(list.payload.jobs[0].payload).toBeUndefined();
  });

  it('refuses a stale preview', async () => {
    const p = await preview(csv('222,Item 222,60,44,,'));
    await pg.query(`UPDATE import_jobs SET created_at = NOW() - INTERVAL '25 hours' WHERE id = $1`, [p.payload.jobId]);
    const r = await call({ action: 'apply', jobId: p.payload.jobId });
    expect(r.statusCode).toBe(410);
  });
});
