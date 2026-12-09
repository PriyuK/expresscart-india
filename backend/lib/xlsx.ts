/**
 * Minimal .xlsx reader for catalogue uploads (and, at the end, a small writer
 * for exports): the first worksheet's
 * cell text and numbers. Unzips in memory (fflate), never touches the disk,
 * reads only the few parts it needs and refuses oversized content, so a
 * crafted file cannot write files or blow up memory.
 */
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';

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

// ---------------------------------------------------------------------------
// Writer: plain sheets of text and numbers, header row in bold. Money is
// passed as { paise } and shown in rupees with two decimals.

export type XlsxCell = string | number | null | undefined | { paise: number };
export interface XlsxSheet {
  name: string;
  rows: XlsxCell[][];
}

const escapeXml = (s: string) =>
  s
    // characters XML 1.0 does not allow
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

function columnName(index: number): string {
  let n = index + 1;
  let out = '';
  while (n > 0) {
    const m = (n - 1) % 26;
    out = String.fromCharCode(65 + m) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function cellXml(ref: string, value: XlsxCell, header: boolean): string {
  if (value === null || value === undefined || value === '') return '';
  if (typeof value === 'object') {
    return `<c r="${ref}" s="2"><v>${(Math.round(value.paise) / 100).toFixed(2)}</v></c>`;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return `<c r="${ref}"${header ? ' s="1"' : ''}><v>${value}</v></c>`;
  }
  // Text stays text (barcodes keep their leading zeros and are never read as numbers)
  return `<c r="${ref}" t="inlineStr"${header ? ' s="1"' : ''}><is><t xml:space="preserve">${escapeXml(String(value))}</t></is></c>`;
}

function sheetXml(rows: XlsxCell[][]): string {
  const widths: number[] = [];
  const body = rows
    .map((row, r) => {
      const cells = row
        .map((v, c) => {
          const len = v === null || v === undefined ? 0 : typeof v === 'object' ? 10 : String(v).length;
          widths[c] = Math.max(widths[c] || 8, Math.min(50, len + 2));
          return cellXml(`${columnName(c)}${r + 1}`, v, r === 0);
        })
        .join('');
      return `<row r="${r + 1}">${cells}</row>`;
    })
    .join('');
  const cols = widths.length
    ? `<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>`
    : '';
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' +
    `${cols}<sheetData>${body}</sheetData></worksheet>`
  );
}

/** Builds an .xlsx workbook in memory. */
export function writeXlsx(sheets: XlsxSheet[]): Uint8Array {
  const names = sheets.map((s, i) =>
    escapeXml((s.name.replace(/[\[\]:*?/\\]/g, ' ').trim() || `Sheet${i + 1}`).slice(0, 31))
  );
  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
        '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
        sheets
          .map(
            (_s, i) =>
              `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
          )
          .join('') +
        '</Types>'
    ),
    '_rels/.rels': strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
        '</Relationships>'
    ),
    'xl/workbook.xml': strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' +
        names.map((n, i) => `<sheet name="${n}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('') +
        '</sheets></workbook>'
    ),
    'xl/_rels/workbook.xml.rels': strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        sheets
          .map(
            (_s, i) =>
              `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`
          )
          .join('') +
        `<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
        '</Relationships>'
    ),
    // Styles: 0 normal, 1 bold (headers), 2 two decimals (money)
    'xl/styles.xml': strToU8(
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
        '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>' +
        '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
        '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
        '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
        '<cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
        '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>' +
        '<xf numFmtId="2" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs>' +
        '</styleSheet>'
    ),
  };
  sheets.forEach((s, i) => {
    files[`xl/worksheets/sheet${i + 1}.xml`] = strToU8(sheetXml(s.rows));
  });
  return zipSync(files, { level: 6 });
}
