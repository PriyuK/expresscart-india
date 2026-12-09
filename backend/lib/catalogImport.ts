/**
 * Catalogue file import for one store: read CSV/Excel, map columns, validate,
 * and work out exactly what would change before anything is written.
 */
import {
  ColumnMapping,
  IMPORT_FIELDS,
  ImportItem,
  normalizeImportRows,
  parseCsv,
  RowError,
} from '../../shared/catalogImport';
import { formatINR } from '../../shared/money';
import {
  BranchRef,
  dbCreateImportJob,
  dbGetBranchRowsForDiff,
  dbGetImportMapping,
  ImportJobRow,
} from '../db/database';
import { readXlsxRows, XlsxError } from './xlsx';

export const MAX_UPLOAD_BYTES = 3 * 1024 * 1024; // Vercel request bodies are capped near 4.5 MB
const MAX_CHANGES_KEPT = 300;
const MAX_ERRORS_KEPT = 1000;

export type ChangeKind = 'NEW' | 'PRICE' | 'UPDATE' | 'REACTIVATE' | 'UNCHANGED' | 'REMOVE';

export interface ImportChange {
  kind: ChangeKind;
  barcode: string;
  name: string;
  /** Human-readable differences, e.g. "Price ₹50 → ₹45". */
  details: string[];
}

export interface ImportSummary {
  new: number;
  price: number;
  update: number;
  reactivate: number;
  unchanged: number;
  remove: number;
  errors: number;
}

export class ImportInputError extends Error {
  constructor(message: string, public extra: Record<string, unknown> = {}) {
    super(message);
  }
}

/** File bytes or pasted text → spreadsheet rows. */
export function readUploadRows(input: {
  fileName?: string;
  contentBase64?: string;
  csvText?: string;
}): { rows: string[][]; source: 'CSV' | 'EXCEL' } {
  if (typeof input.csvText === 'string' && input.csvText.trim()) {
    if (input.csvText.length > MAX_UPLOAD_BYTES) throw new ImportInputError('The file is larger than 3 MB.');
    return { rows: parseCsv(input.csvText), source: 'CSV' };
  }
  const b64 = String(input.contentBase64 || '').replace(/^data:[^,]*,/, '');
  if (!b64) throw new ImportInputError('Choose a .csv or .xlsx file.');
  const bytes = Buffer.from(b64, 'base64');
  if (bytes.byteLength === 0) throw new ImportInputError('The file is empty.');
  if (bytes.byteLength > MAX_UPLOAD_BYTES) throw new ImportInputError('The file is larger than 3 MB.');
  const name = String(input.fileName || '').toLowerCase();
  const isZip = bytes[0] === 0x50 && bytes[1] === 0x4b; // "PK": .xlsx is a zip
  if (name.endsWith('.xls') && !isZip) {
    throw new ImportInputError('Old .xls files are not supported. Save the sheet as .xlsx or CSV.');
  }
  if (isZip || name.endsWith('.xlsx')) {
    try {
      return { rows: readXlsxRows(new Uint8Array(bytes)), source: 'EXCEL' };
    } catch (err) {
      if (err instanceof XlsxError) throw new ImportInputError(err.message);
      throw err;
    }
  }
  return { rows: parseCsv(bytes.toString('utf8')), source: 'CSV' };
}

/** Only known fields with non-empty header text survive. */
export function cleanMapping(raw: unknown): ColumnMapping | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const out: ColumnMapping = {};
  for (const field of IMPORT_FIELDS) {
    const v = (raw as Record<string, unknown>)[field];
    if (typeof v === 'string' && v.trim()) out[field] = v.trim().slice(0, 120);
  }
  return Object.keys(out).length ? out : undefined;
}

const rupees = (paise: number) => formatINR(Math.round(paise));

function compare(item: ImportItem, row: any): ImportChange {
  const details: string[] = [];
  const priceChanged = Number(row.price_paise) !== item.pricePaise || Number(row.mrp_paise) !== item.mrpPaise;
  if (Number(row.price_paise) !== item.pricePaise) {
    details.push(`Price ${rupees(Number(row.price_paise))} → ${rupees(item.pricePaise)}`);
  }
  if (Number(row.mrp_paise) !== item.mrpPaise) {
    details.push(`MRP ${rupees(Number(row.mrp_paise))} → ${rupees(item.mrpPaise)}`);
  }
  const text = (label: string, before: unknown, after: unknown) => {
    if (after !== undefined && String(before ?? '') !== String(after)) details.push(`${label}: "${before ?? ''}" → "${after}"`);
  };
  text('Name', row.name, item.name);
  text('Brand', row.brand, item.brand);
  text('Unit', row.unit, item.unit);
  text('Category', row.category, item.category);
  text('Aisle', row.aisle, item.aisle);
  if (item.gstPercent !== undefined && Number(row.gst_percent) !== item.gstPercent) {
    details.push(`GST ${Number(row.gst_percent)}% → ${item.gstPercent}%`);
  }
  if (item.weightGrams !== undefined && Number(row.weight_grams) !== item.weightGrams) {
    details.push(`Weight ${row.weight_grams ?? '?'} g → ${item.weightGrams} g`);
  }
  if (item.offerType !== undefined && (row.legacy_offer || 'NONE') !== item.offerType) {
    details.push(`Offer ${row.legacy_offer || 'NONE'} → ${item.offerType}`);
  }
  if (item.stockQty !== undefined && row.stock_qty !== null && Number(row.stock_qty) !== item.stockQty) {
    details.push(`Stock ${row.stock_qty} → ${item.stockQty}`);
  }
  if (!row.is_active) return { kind: 'REACTIVATE', barcode: item.barcode, name: item.name, details: ['Back on sale', ...details] };
  if (details.length === 0) return { kind: 'UNCHANGED', barcode: item.barcode, name: item.name, details };
  return { kind: priceChanged ? 'PRICE' : 'UPDATE', barcode: item.barcode, name: item.name, details };
}

/** What applying these rows to the store would change. */
export async function diffImport(
  branch: BranchRef,
  items: ImportItem[],
  replaceAll: boolean
): Promise<{ summary: Omit<ImportSummary, 'errors'>; changes: ImportChange[] }> {
  const rows = await dbGetBranchRowsForDiff(branch.id, items.map((i) => i.barcode), replaceAll);
  const byBarcode = new Map(rows.map((r) => [r.barcode, r]));
  const changes: ImportChange[] = items.map((item) => {
    const row = byBarcode.get(item.barcode);
    return row
      ? compare(item, row)
      : { kind: 'NEW', barcode: item.barcode, name: item.name, details: [`${rupees(item.pricePaise)} (MRP ${rupees(item.mrpPaise)})`] };
  });
  if (replaceAll) {
    const inFile = new Set(items.map((i) => i.barcode));
    for (const r of rows) {
      if (r.is_active && !inFile.has(r.barcode)) {
        changes.push({ kind: 'REMOVE', barcode: r.barcode, name: r.name, details: ['Not in the file: taken off sale'] });
      }
    }
  }
  const count = (k: ChangeKind) => changes.filter((c) => c.kind === k).length;
  return {
    summary: {
      new: count('NEW'),
      price: count('PRICE'),
      update: count('UPDATE'),
      reactivate: count('REACTIVATE'),
      unchanged: count('UNCHANGED'),
      remove: count('REMOVE'),
    },
    changes,
  };
}

/** Validates the file and stores a PREVIEW import job. Nothing is applied. */
export async function previewImport(params: {
  branch: BranchRef;
  createdBy: string | null;
  fileName?: string;
  contentBase64?: string;
  csvText?: string;
  mapping?: unknown;
  replaceAll?: boolean;
}): Promise<{
  job: ImportJobRow;
  headers: string[];
  mapping: ColumnMapping;
  summary: ImportSummary;
  changes: ImportChange[];
  errors: RowError[];
}> {
  const { rows, source } = readUploadRows(params);
  if (rows.length < 2) throw new ImportInputError('The file needs a header row and at least one product row.');

  const requested = cleanMapping(params.mapping);
  const saved = requested ?? ((await dbGetImportMapping(params.branch.orgId)) as ColumnMapping);
  const parsed = normalizeImportRows(rows, saved);
  if (parsed.items.length === 0) {
    throw new ImportInputError(parsed.errors[0]?.error || 'No valid product rows found.', {
      headers: parsed.headers,
      mapping: parsed.mapping,
      errors: parsed.errors.slice(0, 50),
    });
  }

  const replaceAll = Boolean(params.replaceAll);
  const { summary, changes } = await diffImport(params.branch, parsed.items, replaceAll);
  const fullSummary: ImportSummary = { ...summary, errors: parsed.errors.length };
  const order: ChangeKind[] = ['REMOVE', 'PRICE', 'NEW', 'REACTIVATE', 'UPDATE', 'UNCHANGED'];
  const sorted = [...changes].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));

  const job = await dbCreateImportJob({
    branchId: params.branch.id,
    source,
    fileName: params.fileName ? String(params.fileName).slice(0, 200) : null,
    rowsTotal: parsed.rowsTotal,
    rowsOk: parsed.items.length,
    rowsFailed: parsed.errors.length,
    replaceAll,
    diffSummary: { ...fullSummary, changes: sorted.filter((c) => c.kind !== 'UNCHANGED').slice(0, MAX_CHANGES_KEPT) },
    errors: parsed.errors.slice(0, MAX_ERRORS_KEPT),
    payload: parsed.items.map((i) => ({
      barcode: i.barcode,
      name: i.name,
      brand: i.brand ?? null,
      unit: i.unit ?? null,
      category: i.category ?? null,
      mrp_paise: i.mrpPaise,
      price_paise: i.pricePaise,
      gst_percent: i.gstPercent ?? null,
      weight_grams: i.weightGrams ?? null,
      aisle: i.aisle ?? null,
      offer_type: i.offerType ?? null,
      stock_qty: i.stockQty ?? null,
      plu_code: i.pluCode ?? null,
      pos_item_id: i.posItemId ?? null,
    })),
    mapping: requested ? (requested as Record<string, string>) : null,
    createdBy: params.createdBy,
  });

  return {
    job,
    headers: parsed.headers,
    mapping: parsed.mapping,
    summary: fullSummary,
    changes: sorted.slice(0, MAX_CHANGES_KEPT),
    errors: parsed.errors.slice(0, 200),
  };
}
