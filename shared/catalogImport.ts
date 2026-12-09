/**
 * Catalogue file import: CSV reading, column mapping and row validation.
 * Shared by the app (paste preview) and the backend (the real import).
 * Money is validated in paise; a row with a bad price is an error, never
 * filled in with a made-up price.
 */
import { rupeesToPaise } from './money';

export const IMPORT_FIELDS = [
  'barcode',
  'name',
  'brand',
  'unit',
  'category',
  'mrp',
  'storePrice',
  'weightGrams',
  'aisle',
  'gstPercent',
  'offerType',
  'stockQty',
  'pluCode',
  'posItemId',
] as const;
export type ImportField = (typeof IMPORT_FIELDS)[number];

/** Field → header text in the file (exact, case-insensitive). Saved per chain. */
export type ColumnMapping = Partial<Record<ImportField, string>>;

/** Common POS export header names → field. Keys are lowercase, letters/digits/_ only. */
export const HEADER_ALIASES: Record<string, ImportField> = {
  barcode: 'barcode',
  ean: 'barcode',
  ean13: 'barcode',
  ean_code: 'barcode',
  sku: 'barcode',
  item_code: 'barcode',
  itemcode: 'barcode',
  upc: 'barcode',
  name: 'name',
  product_name: 'name',
  productname: 'name',
  item_name: 'name',
  itemname: 'name',
  item_description: 'name',
  description: 'name',
  title: 'name',
  brand: 'brand',
  manufacturer: 'brand',
  unit: 'unit',
  uom: 'unit',
  pack: 'unit',
  pack_size: 'unit',
  size: 'unit',
  category: 'category',
  dept: 'category',
  department: 'category',
  group: 'category',
  mrp: 'mrp',
  list_price: 'mrp',
  max_retail_price: 'mrp',
  store_price: 'storePrice',
  storeprice: 'storePrice',
  price: 'storePrice',
  selling_price: 'storePrice',
  sellingprice: 'storePrice',
  sp: 'storePrice',
  rate: 'storePrice',
  sale_price: 'storePrice',
  saleprice: 'storePrice',
  weight_grams: 'weightGrams',
  weightgrams: 'weightGrams',
  weight: 'weightGrams',
  grams: 'weightGrams',
  net_weight: 'weightGrams',
  aisle: 'aisle',
  rack: 'aisle',
  shelf: 'aisle',
  location: 'aisle',
  gst_percent: 'gstPercent',
  gstpercent: 'gstPercent',
  gst: 'gstPercent',
  gst_rate: 'gstPercent',
  tax: 'gstPercent',
  tax_rate: 'gstPercent',
  offer_type: 'offerType',
  offertype: 'offerType',
  offer: 'offerType',
  scheme: 'offerType',
  stock: 'stockQty',
  stock_qty: 'stockQty',
  qty: 'stockQty',
  quantity: 'stockQty',
  closing_stock: 'stockQty',
  plu: 'pluCode',
  plu_code: 'pluCode',
  pos_item_id: 'posItemId',
  item_id: 'posItemId',
};

export const GST_SLABS = [0, 0.25, 3, 5, 12, 18, 28];
export const LEGACY_OFFER_TYPES = ['NONE', 'BOGO', 'BUY_2_EXTRA_10_OFF', 'BUY_3_GET_15_OFF'] as const;
export type ImportOfferType = (typeof LEGACY_OFFER_TYPES)[number];

export const MAX_IMPORT_ROWS = 20000;

export interface ImportItem {
  barcode: string;
  name: string;
  brand?: string;
  unit?: string;
  category?: string;
  mrpPaise: number;
  pricePaise: number;
  weightGrams?: number;
  aisle?: string;
  gstPercent?: number;
  offerType?: ImportOfferType;
  stockQty?: number;
  pluCode?: string;
  posItemId?: string;
}

export interface RowError {
  /** 1-based row number in the file, counting the header as row 1. */
  row: number;
  barcode?: string;
  error: string;
}

export interface ParsedImport {
  headers: string[];
  mapping: ColumnMapping;
  items: ImportItem[];
  errors: RowError[];
  /** Data rows read (excluding the header and blank lines). */
  rowsTotal: number;
}

/** RFC 4180 CSV: quoted fields, doubled quotes, CRLF/LF; blank lines dropped. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  const clean = text.replace(/^﻿/, '');
  const endRow = () => {
    row.push(field.trim());
    if (row.some((cell) => cell !== '')) rows.push(row);
    row = [];
    field = '';
  };
  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"' && clean[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && clean[i + 1] === '\n') i += 1;
      endRow();
    } else {
      field += ch;
    }
  }
  if (field !== '' || row.length > 0) endRow();
  return rows;
}

const headerKey = (h: string) => h.toLowerCase().trim().replace(/[\s-]+/g, '_').replace(/[^a-z0-9_]/g, '');

/**
 * Which column holds each field: the saved mapping first (header text), then
 * the alias list. Returns field → column index.
 */
export function resolveColumns(headers: string[], saved: ColumnMapping = {}): Partial<Record<ImportField, number>> {
  const out: Partial<Record<ImportField, number>> = {};
  const lower = headers.map((h) => h.trim().toLowerCase());
  for (const field of IMPORT_FIELDS) {
    const wanted = saved[field];
    if (wanted) {
      const idx = lower.indexOf(wanted.trim().toLowerCase());
      if (idx >= 0) out[field] = idx;
    }
  }
  headers.forEach((h, idx) => {
    const field = HEADER_ALIASES[headerKey(h)];
    if (field && out[field] === undefined && !Object.values(out).includes(idx)) out[field] = idx;
  });
  return out;
}

function parseAmount(raw: string): number | null {
  const cleaned = raw.replace(/[₹,\s]/g, '').replace(/^rs\.?/i, '');
  if (!/^\d+(\.\d+)?$/.test(cleaned)) return null;
  return Number(cleaned);
}

function parseIntField(raw: string): number | null {
  const n = parseAmount(raw);
  return n === null ? null : Math.round(n);
}

/** Turns spreadsheet rows (header first) into validated items and row errors. */
export function normalizeImportRows(rows: string[][], saved: ColumnMapping = {}): ParsedImport {
  const headers = (rows[0] || []).map((h) => String(h ?? '').trim());
  const cols = resolveColumns(headers, saved);
  const mapping: ColumnMapping = {};
  for (const [field, idx] of Object.entries(cols)) mapping[field as ImportField] = headers[idx as number];

  const errors: RowError[] = [];
  const items: ImportItem[] = [];
  if (cols.barcode === undefined || cols.name === undefined || cols.storePrice === undefined) {
    const missing = (['barcode', 'name', 'storePrice'] as const).filter((f) => cols[f] === undefined);
    errors.push({ row: 1, error: `Missing column(s): ${missing.join(', ')}. Map them to a column in your file.` });
    return { headers, mapping, items, errors, rowsTotal: Math.max(0, rows.length - 1) };
  }

  const dataRows = rows.slice(1);
  if (dataRows.length > MAX_IMPORT_ROWS) {
    errors.push({ row: 1, error: `The file has ${dataRows.length} rows; the limit is ${MAX_IMPORT_ROWS}.` });
    return { headers, mapping, items, errors, rowsTotal: dataRows.length };
  }

  const seen = new Map<string, number>();
  dataRows.forEach((cells, i) => {
    const rowNo = i + 2;
    const get = (f: ImportField) => {
      const idx = cols[f];
      return idx === undefined ? '' : String(cells[idx] ?? '').trim();
    };
    const barcode = get('barcode').replace(/\s+/g, '');
    const fail = (error: string) => errors.push({ row: rowNo, barcode: barcode || undefined, error });

    if (!barcode) return fail('No barcode.');
    if (!/^[0-9A-Za-z-]{1,40}$/.test(barcode)) return fail(`Barcode "${barcode.slice(0, 40)}" has invalid characters.`);
    if (seen.has(barcode)) return fail(`Barcode repeated (first on row ${seen.get(barcode)}).`);
    const name = get('name');
    if (!name) return fail('No product name.');
    if (name.length > 200) return fail('Product name is longer than 200 characters.');

    const price = parseAmount(get('storePrice'));
    if (price === null || price <= 0) return fail(`Selling price "${get('storePrice')}" is not a valid amount.`);
    const mrpRaw = get('mrp');
    const mrp = mrpRaw ? parseAmount(mrpRaw) : price;
    if (mrp === null || mrp <= 0) return fail(`MRP "${mrpRaw}" is not a valid amount.`);
    if (price > mrp) return fail(`Selling price ₹${price} is above MRP ₹${mrp}.`);

    let gstPercent: number | undefined;
    if (get('gstPercent')) {
      const g = parseAmount(get('gstPercent').replace(/%$/, ''));
      if (g === null || !GST_SLABS.includes(g)) return fail(`GST "${get('gstPercent')}" is not a GST rate (${GST_SLABS.join(', ')}).`);
      gstPercent = g;
    }
    let offerType: ImportOfferType | undefined;
    if (get('offerType')) {
      const o = get('offerType').toUpperCase().replace(/[\s-]+/g, '_');
      if (!(LEGACY_OFFER_TYPES as readonly string[]).includes(o)) {
        return fail(`Offer "${get('offerType')}" is not one of ${LEGACY_OFFER_TYPES.join(', ')}.`);
      }
      offerType = o as ImportOfferType;
    }
    let weightGrams: number | undefined;
    if (get('weightGrams')) {
      const w = parseIntField(get('weightGrams'));
      if (w === null || w <= 0 || w > 100000) return fail(`Weight "${get('weightGrams')}" is not a weight in grams.`);
      weightGrams = w;
    }
    let stockQty: number | undefined;
    if (get('stockQty')) {
      const q = parseIntField(get('stockQty'));
      if (q === null || q > 10_000_000) return fail(`Stock "${get('stockQty')}" is not a whole number.`);
      stockQty = q;
    }

    seen.set(barcode, rowNo);
    const text = (f: ImportField, max = 120) => get(f).slice(0, max) || undefined;
    items.push({
      barcode,
      name,
      brand: text('brand'),
      unit: text('unit', 40),
      category: text('category'),
      mrpPaise: rupeesToPaise(mrp),
      pricePaise: rupeesToPaise(price),
      weightGrams,
      aisle: text('aisle', 40),
      gstPercent,
      offerType,
      stockQty,
      pluCode: text('pluCode', 40),
      posItemId: text('posItemId', 80),
    });
  });

  return { headers, mapping, items, errors, rowsTotal: dataRows.length };
}
