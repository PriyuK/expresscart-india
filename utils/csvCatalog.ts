import { Platform } from 'react-native';
import { CatalogItem, OfferType } from '../data/mockStoreCatalog';

export const SAMPLE_POS_CSV_TEMPLATE = [
  'barcode,name,brand,unit,category,mrp,store_price,weight_grams,aisle,gst_percent,offer_type',
  '8901058851298,Maggi 2-Minute Masala Noodles,Nestle,70 g,Instant Food,15,14,70,Aisle 04,12,BUY_3_GET_15_OFF',
  '8901052001057,Tata Salt Vacuum Evaporated,Tata,1 kg,Staples & Grains,30,27,1000,Aisle 01,0,NONE',
  '8901491101837,Amul Taaza Toned Milk,Amul,1 L,Dairy & Bakery,56,54,1030,Chiller B2,0,NONE',
  '8901725121112,Aashirvaad Shudh Chakki Atta,ITC,5 kg,Staples & Grains,295,249,5000,Aisle 01,0,NONE',
  '8901063142015,Britannia Good Day Butter,Britannia,200 g,Biscuits & Snacks,45,38,200,Aisle 03,18,BUY_2_EXTRA_10_OFF',
  '8901396387404,Fortune Sunlite Refined Oil,Adani Wilmar,1 L,Cooking Essentials,165,142,910,Aisle 02,5,NONE',
].join('\n');

const HEADER_ALIASES: Record<string, string> = {
  barcode: 'barcode',
  ean: 'barcode',
  ean13: 'barcode',
  sku: 'barcode',
  item_code: 'barcode',
  itemcode: 'barcode',
  name: 'name',
  product_name: 'name',
  item_name: 'name',
  title: 'name',
  brand: 'brand',
  manufacturer: 'brand',
  unit: 'unit',
  pack: 'unit',
  size: 'unit',
  category: 'category',
  dept: 'category',
  department: 'category',
  mrp: 'mrp',
  list_price: 'mrp',
  store_price: 'storePrice',
  storeprice: 'storePrice',
  price: 'storePrice',
  selling_price: 'storePrice',
  rate: 'storePrice',
  sale_price: 'storePrice',
  weight_grams: 'weightGrams',
  weightgrams: 'weightGrams',
  weight: 'weightGrams',
  grams: 'weightGrams',
  net_weight: 'weightGrams',
  aisle: 'aisle',
  rack: 'aisle',
  shelf: 'aisle',
  gst_percent: 'gstPercent',
  gstpercent: 'gstPercent',
  gst: 'gstPercent',
  tax: 'gstPercent',
  offer_type: 'offerType',
  offertype: 'offerType',
  offer: 'offerType',
};

function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  const cleanText = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < cleanText.length; i += 1) {
    const ch = cleanText[i];
    const next = cleanText[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r' && next === '\n') {
      row.push(field.trim());
      if (row.some((cell) => cell !== '')) rows.push(row);
      row = [];
      field = '';
      i += 1;
    } else if (ch === '\n' || ch === '\r') {
      row.push(field.trim());
      if (row.some((cell) => cell !== '')) rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (field !== '' || row.length > 0) {
    row.push(field.trim());
    if (row.some((cell) => cell !== '')) rows.push(row);
  }
  return rows;
}

function normalizeOffer(raw?: string): OfferType {
  const upper = String(raw || 'NONE')
    .trim()
    .toUpperCase();
  if (
    upper === 'BOGO' ||
    upper === 'BUY_2_EXTRA_10_OFF' ||
    upper === 'BUY_3_GET_15_OFF' ||
    upper === 'NONE'
  ) {
    return upper;
  }
  return 'NONE';
}

export function parsePosCatalogCsv(csvText: string): {
  items: Array<Partial<CatalogItem> & { barcode: string; name: string }>;
  skippedRows: number;
  error?: string;
} {
  const trimmed = csvText.trim();
  if (!trimmed) {
    return { items: [], skippedRows: 0, error: 'Paste CSV rows or choose a .csv file.' };
  }

  const rows = parseCsvRows(trimmed);
  if (rows.length < 2) {
    return {
      items: [],
      skippedRows: 0,
      error: 'CSV needs a header row and at least one product row.',
    };
  }

  const headers = rows[0].map(
    (h) => HEADER_ALIASES[h.toLowerCase().replace(/[^a-z0-9_]/g, '')] || h
  );

  if (!headers.includes('barcode') || !headers.includes('name')) {
    return {
      items: [],
      skippedRows: rows.length - 1,
      error: 'CSV header must include "barcode" and "name" columns.',
    };
  }

  const items: Array<Partial<CatalogItem> & { barcode: string; name: string }> = [];
  let skippedRows = 0;

  for (let i = 1; i < rows.length; i += 1) {
    const cells = rows[i];
    const record: Record<string, string> = {};
    headers.forEach((key, colIdx) => {
      record[key] = (cells[colIdx] || '').trim();
    });

    const barcode = (record.barcode || '').trim();
    const name = (record.name || '').trim();
    if (!barcode || !name) {
      skippedRows += 1;
      continue;
    }

    const mrpVal = parseFloat((record.mrp || '').replace(/[^\d.]/g, ''));
    const storePriceVal = parseFloat(
      (record.storePrice || '').replace(/[^\d.]/g, '')
    );
    const weightVal = parseFloat(
      (record.weightGrams || '').replace(/[^\d.]/g, '')
    );
    const gstVal = parseFloat((record.gstPercent || '').replace(/[^\d.]/g, ''));

    const mrp = Number.isFinite(mrpVal) && mrpVal > 0 ? Math.round(mrpVal) : 100;
    const storePrice =
      Number.isFinite(storePriceVal) && storePriceVal > 0
        ? Math.min(mrp, Math.round(storePriceVal))
        : mrp;
    const weightGrams =
      Number.isFinite(weightVal) && weightVal > 0 ? Math.round(weightVal) : 250;

    items.push({
      barcode,
      name,
      brand: record.brand || 'Store Brand',
      unit: record.unit || `${weightGrams} g`,
      category: record.category || 'Staples & Grains',
      mrp,
      storePrice,
      weightGrams,
      aisle: record.aisle || 'Aisle 01',
      gstPercent: Number.isFinite(gstVal) ? gstVal : 12,
      offerType: normalizeOffer(record.offerType),
    });
  }

  return {
    items,
    skippedRows,
    error:
      items.length === 0
        ? 'No valid rows found (each row needs a barcode and name).'
        : undefined,
  };
}

export function downloadSamplePosCsv(): void {
  if (Platform.OS !== 'web' || typeof document === 'undefined') return;
  const blob = new Blob([SAMPLE_POS_CSV_TEMPLATE], {
    type: 'text/csv;charset=utf-8;',
  });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = 'expresscart-pos-catalog-sample.csv';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
}
