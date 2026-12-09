/**
 * Minimal, read-only .xlsx reader for catalogue uploads: the first worksheet's
 * cell text and numbers. Unzips in memory (fflate), never touches the disk,
 * reads only the few parts it needs and refuses oversized content, so a
 * crafted file cannot write files or blow up memory.
 */
import { strFromU8, unzipSync } from 'fflate';

export const MAX_XLSX_BYTES = 5 * 1024 * 1024; // compressed upload
const MAX_PART_BYTES = 40 * 1024 * 1024; // any one unzipped part
const MAX_CELLS = 2_000_000;

export class XlsxError extends Error {}

function decodeXml(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_m, e: string) => {
    if (e === 'amp') return '&';
    if (e === 'lt') return '<';
    if (e === 'gt') return '>';
    if (e === 'quot') return '"';
    if (e === 'apos') return "'";
    const code = e.startsWith('#x') ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
  });
}

/** Text of every <t> inside a fragment (plain or rich-text runs). */
function textOf(fragment: string): string {
  let out = '';
  for (const m of fragment.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)) out += m[1];
  return decodeXml(out);
}

function attr(tag: string, name: string): string | undefined {
  const m = tag.match(new RegExp(`\\s${name}="([^"]*)"`));
  return m ? decodeXml(m[1]) : undefined;
}

/** "BC12" → 54 (zero-based column index). */
function columnIndex(ref: string): number {
  const letters = ref.match(/^[A-Z]+/)?.[0] || '';
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

/** Excel stores whole numbers like barcodes as "8901058851298" or "8.901058851298E+12". */
function numberText(v: string): string {
  if (!/e/i.test(v)) return v;
  const n = Number(v);
  return Number.isSafeInteger(n) ? String(n) : v;
}

function resolveSheetPath(files: Record<string, Uint8Array>): string {
  const fallback = 'xl/worksheets/sheet1.xml';
  const wb = files['xl/workbook.xml'];
  const rels = files['xl/_rels/workbook.xml.rels'];
  if (!wb || !rels) return fallback;
  const firstSheet = strFromU8(wb).match(/<sheet\s[^>]*>/)?.[0];
  const rid = firstSheet ? attr(firstSheet, 'r:id') : undefined;
  if (!rid) return fallback;
  for (const m of strFromU8(rels).matchAll(/<Relationship\s[^>]*>/g)) {
    if (attr(m[0], 'Id') === rid) {
      const target = attr(m[0], 'Target') || '';
      const path = target.startsWith('/') ? target.slice(1) : `xl/${target}`;
      return path.replace(/^xl\/\.\.\//, '');
    }
  }
  return fallback;
}

/** Rows of cell text from the first worksheet; blank rows dropped. */
export function readXlsxRows(data: Uint8Array): string[][] {
  if (data.byteLength > MAX_XLSX_BYTES) throw new XlsxError('The Excel file is larger than 5 MB.');
  let files: Record<string, Uint8Array>;
  const wanted = (name: string) =>
    name === 'xl/workbook.xml' ||
    name === 'xl/_rels/workbook.xml.rels' ||
    name === 'xl/sharedStrings.xml' ||
    /^xl\/worksheets\/sheet\d+\.xml$/.test(name);
  try {
    files = unzipSync(data, {
      filter: (f) => {
        if (!wanted(f.name)) return false;
        if (f.originalSize > MAX_PART_BYTES) throw new XlsxError('The Excel file is too large once unpacked.');
        return true;
      },
    });
  } catch (err) {
    if (err instanceof XlsxError) throw err;
    throw new XlsxError('This is not a readable .xlsx file. Save it as "Excel Workbook (.xlsx)" or CSV.');
  }

  const shared: string[] = [];
  if (files['xl/sharedStrings.xml']) {
    for (const m of strFromU8(files['xl/sharedStrings.xml']).matchAll(/<si>([\s\S]*?)<\/si>/g)) {
      shared.push(textOf(m[1]));
    }
  }
  const sheet = files[resolveSheetPath(files)];
  if (!sheet) throw new XlsxError('The Excel file has no worksheet.');

  const rows: string[][] = [];
  let cells = 0;
  for (const rowMatch of strFromU8(sheet).matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const row: string[] = [];
    let next = 0;
    for (const c of rowMatch[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      if (++cells > MAX_CELLS) throw new XlsxError('The Excel file has too many cells.');
      const tag = `<c${c[1]}>`;
      const body = c[2] || '';
      const ref = attr(tag, 'r');
      const idx = ref ? columnIndex(ref) : next;
      if (idx < 0 || idx > 16383) continue;
      next = idx + 1;
      const type = attr(tag, 't');
      const v = body.match(/<v>([\s\S]*?)<\/v>/)?.[1];
      let value = '';
      if (type === 's') value = v !== undefined ? shared[Number(v)] ?? '' : '';
      else if (type === 'inlineStr') value = textOf(body);
      else if (type === 'b') value = v === '1' ? 'TRUE' : 'FALSE';
      else if (type === 'str' || type === 'e') value = decodeXml(v ?? '');
      else value = v !== undefined ? numberText(decodeXml(v)) : '';
      while (row.length < idx) row.push('');
      row[idx] = value.trim();
    }
    if (row.some((cell) => cell !== '')) rows.push(row);
  }
  return rows;
}
