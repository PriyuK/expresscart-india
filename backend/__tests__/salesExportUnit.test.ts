import { describe, expect, it } from 'vitest';
import { readXlsxRows, writeXlsx } from '../lib/xlsx';
import { defaultExportDay, gstIncluded, posTreatment, salesExportCsv, validExportDay } from '../lib/salesExport';

describe('which orders go to the POS', () => {
  const base = { paymentStatus: 'PAID', paymentMethod: 'UPI', counterResolution: null };
  it('exports app-paid orders only', () => {
    expect(posTreatment(base)).toBe('SALE');
    expect(posTreatment({ ...base, counterResolution: 'COUNTER_ADDON_PAID' })).toBe('SALE');
    expect(posTreatment({ ...base, paymentMethod: 'Pay at Counter' })).toBe('COUNTER_BILLED');
    expect(posTreatment({ ...base, counterResolution: 'COUNTER_FULL_REBILL_REFUND' })).toBe('COUNTER_BILLED');
    expect(posTreatment({ ...base, paymentStatus: 'PENDING' })).toBe('UNPAID');
    expect(posTreatment({ ...base, paymentStatus: 'FAILED' })).toBe('UNPAID');
  });
});

describe('export day (India time)', () => {
  it('defaults to yesterday in India, not in UTC', () => {
    // 9 Dec 00:30 IST is still 8 Dec in UTC
    expect(defaultExportDay(new Date('2026-12-08T19:00:00Z'))).toBe('2026-12-08');
    expect(defaultExportDay(new Date('2026-12-08T18:00:00Z'))).toBe('2026-12-07');
  });

  it('accepts real past days only', () => {
    const now = new Date('2026-12-09T06:00:00Z');
    expect(validExportDay('2026-12-09', now)).toBe('2026-12-09');
    expect(validExportDay('2026-12-10', now)).toBeNull();
    expect(validExportDay('2026-02-30', now)).toBeNull();
    expect(validExportDay('9-12-2026', now)).toBeNull();
    expect(validExportDay(undefined, now)).toBeNull();
  });
});

describe('GST inside a shelf price', () => {
  it('backs GST out of a GST-inclusive amount', () => {
    expect(gstIncluded(11800, 18)).toBe(1800);
    expect(gstIncluded(10500, 5)).toBe(500);
    expect(gstIncluded(10000, 0)).toBe(0);
    expect(gstIncluded(10000, null)).toBe(0);
  });
});

describe('files', () => {
  it('writes an .xlsx that reads back', () => {
    const data = writeXlsx([
      { name: 'Summary', rows: [['Item', 'Price', 'Qty'], ['0042 Salt & "Co" <1kg>', { paise: 2750 }, 3], ['x', null, 1]] },
      { name: 'Bad/name?', rows: [['a']] },
    ]);
    expect(readXlsxRows(data)).toEqual([
      ['Item', 'Price', 'Qty'],
      ['0042 Salt & "Co" <1kg>', '27.50', '3'],
      ['x', '', '1'],
    ]);
  });

  it('stops spreadsheet formulas in CSV text', () => {
    const csv = salesExportCsv({
      lines: [
        {
          date: '2026-12-08', time: '10:00', orderNo: 1, orderId: 'O1', lineNo: 1, barcode: '0042',
          posItemId: null, pluCode: null, name: '=HYPERLINK("x")', qty: 1, unitPricePaise: 1000,
          mrpPaise: null, discountPaise: 0, gstPercent: 5, grossPaise: 1000, netPaise: 1000,
          gstPaise: 48, taxablePaise: 952, paymentMethod: 'UPI', paymentRef: '-1',
        },
      ],
    } as any);
    const row = csv.split('\r\n')[1];
    expect(row).toContain(`"'=HYPERLINK(""x"")"`);
    expect(row).toContain(`,'-1`);
    expect(row).toContain(',0042,');
    expect(row).toContain(',10.00,');
  });
});
