import { describe, expect, it } from 'vitest';
import { normalizeImportRows, parseCsv, resolveColumns } from './catalogImport';

describe('parseCsv', () => {
  it('handles quotes, commas, CRLF and a BOM', () => {
    expect(parseCsv('﻿a,b\r\n"x, y","say ""hi"""\r\n')).toEqual([
      ['a', 'b'],
      ['x, y', 'say "hi"'],
    ]);
  });
});

describe('resolveColumns', () => {
  it('matches common POS header names', () => {
    const cols = resolveColumns(['EAN', 'Item Name', 'MRP', 'Selling Price', 'GST %']);
    expect(cols).toMatchObject({ barcode: 0, name: 1, mrp: 2, storePrice: 3 });
  });

  it('prefers a saved mapping over the built-in names', () => {
    const cols = resolveColumns(['Code', 'Desc', 'Rate', 'price'], { barcode: 'Code', name: 'Desc', storePrice: 'Rate' });
    expect(cols).toMatchObject({ barcode: 0, name: 1, storePrice: 2 });
  });
});

describe('normalizeImportRows', () => {
  const header = ['barcode', 'name', 'mrp', 'store_price', 'gst_percent', 'offer_type', 'weight_grams'];

  it('turns rupees into paise and keeps valid rows', () => {
    const r = normalizeImportRows([header, ['8901', 'Atta', '295', '249.50', '5', 'BOGO', '5000']]);
    expect(r.errors).toEqual([]);
    expect(r.items[0]).toMatchObject({
      barcode: '8901',
      name: 'Atta',
      mrpPaise: 29500,
      pricePaise: 24950,
      gstPercent: 5,
      offerType: 'BOGO',
      weightGrams: 5000,
    });
  });

  it('defaults MRP to the selling price', () => {
    const r = normalizeImportRows([['barcode', 'name', 'price'], ['1', 'A', '10']]);
    expect(r.items[0]).toMatchObject({ mrpPaise: 1000, pricePaise: 1000 });
  });

  it('reports bad rows by line number and skips them', () => {
    const r = normalizeImportRows([
      header,
      ['1', 'Ok', '10', '9', '5', '', ''],
      ['2', 'Above MRP', '10', '12', '', '', ''],
      ['3', 'Odd GST', '10', '9', '7', '', ''],
      ['4', 'Bad offer', '10', '9', '', 'HALF_PRICE', ''],
      ['', 'No barcode', '10', '9', '', '', ''],
      ['1', 'Repeat', '10', '9', '', '', ''],
      ['6', 'Free', '10', '0', '', '', ''],
    ]);
    expect(r.items.map((i) => i.barcode)).toEqual(['1']);
    expect(r.errors.map((e) => e.row)).toEqual([3, 4, 5, 6, 7, 8]);
    expect(r.rowsTotal).toBe(7);
  });

  it('says which required columns are missing', () => {
    const r = normalizeImportRows([['code', 'title'], ['1', 'A']]);
    expect(r.items).toEqual([]);
    expect(r.errors[0].error).toMatch(/price/i);
  });
});
