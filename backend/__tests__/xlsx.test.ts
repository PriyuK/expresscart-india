import { describe, expect, it } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import { readXlsxRows, XlsxError } from '../lib/xlsx';

function workbook(sheetXml: string, shared?: string[]): Uint8Array {
  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8('<Types/>'),
    'xl/workbook.xml': strToU8(
      '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Items" sheetId="1" r:id="rId1"/></sheets></workbook>'
    ),
    'xl/_rels/workbook.xml.rels': strToU8(
      '<Relationships><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>'
    ),
    'xl/worksheets/sheet1.xml': strToU8(`<worksheet><sheetData>${sheetXml}</sheetData></worksheet>`),
  };
  if (shared) {
    files['xl/sharedStrings.xml'] = strToU8(
      `<sst>${shared.map((s) => `<si><t>${s}</t></si>`).join('')}</sst>`
    );
  }
  return zipSync(files);
}

describe('readXlsxRows', () => {
  it('reads shared strings, inline strings, numbers and gaps', () => {
    const data = workbook(
      '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c></row>' +
        '<row r="2"><c r="A2"><v>8.901058851298E12</v></c><c r="C2"><v>14.5</v></c></row>' +
        '<row r="3"><c r="A3" t="inlineStr"><is><t>0042</t></is></c><c r="B3" t="inlineStr"><is><t>Salt &amp; Co</t></is></c></row>',
      ['barcode', 'name', 'price']
    );
    expect(readXlsxRows(data)).toEqual([
      ['barcode', 'name', 'price'],
      ['8901058851298', '', '14.5'],
      ['0042', 'Salt & Co'],
    ]);
  });

  it('rejects files that are not workbooks', () => {
    expect(() => readXlsxRows(strToU8('barcode,name'))).toThrow(XlsxError);
    expect(() => readXlsxRows(zipSync({ 'hello.txt': strToU8('hi') }))).toThrow(XlsxError);
  });
});
