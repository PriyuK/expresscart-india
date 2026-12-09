/**
 * Daily sales export for one store (Phase 3b): the scan-and-go sales the
 * store's POS does not already have, as Excel (summary, lines, orders, GST)
 * or as a CSV of lines.
 *
 * What goes to the POS:
 *   - paid in the app (payment PAID, not "Pay at Counter") → SALE, exported
 *   - billed on the store's till (pay at counter, or fully re-billed at the
 *     counter and refunded online) → COUNTER_BILLED, listed but NOT exported,
 *     because the POS already has that bill
 *   - not paid (PENDING / FAILED) → UNPAID, listed but not exported
 * Refunds are shown against the order's sale day.
 */
import { formatINR } from '../../shared/money';
import { BranchRef, dbGetBranchSalesDay, SalesLineRow, SalesOrderRow } from '../db/database';
import { writeXlsx, XlsxCell } from './xlsx';

export type PosTreatment = 'SALE' | 'COUNTER_BILLED' | 'UNPAID';

export function posTreatment(o: Pick<SalesOrderRow, 'paymentStatus' | 'paymentMethod' | 'counterResolution'>): PosTreatment {
  if (o.paymentStatus !== 'PAID') return 'UNPAID';
  if (
    o.paymentMethod === 'Pay at Counter' ||
    o.counterResolution === 'COUNTER_HANDOFF_PAID' ||
    o.counterResolution === 'COUNTER_FULL_REBILL_REFUND'
  ) {
    return 'COUNTER_BILLED';
  }
  return 'SALE';
}

const IST_OFFSET_MS = 330 * 60 * 1000; // India has no daylight saving

/** 'YYYY-MM-DD' for the India date of a moment (default: now). */
export function istDate(at: Date = new Date()): string {
  return new Date(at.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

/** Yesterday in India: the default export day. */
export function defaultExportDay(now: Date = new Date()): string {
  return istDate(new Date(now.getTime() - 24 * 60 * 60 * 1000));
}

/** Accepts 'YYYY-MM-DD' for a real day that is not in the future (India time). */
export function validExportDay(day: unknown, now: Date = new Date()): string | null {
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const d = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== day) return null;
  return day <= istDate(now) ? day : null;
}

const istTime = (iso: string) => new Date(new Date(iso).getTime() + IST_OFFSET_MS).toISOString().slice(11, 16);

/** GST already inside a GST-inclusive amount (Indian shelf prices include GST). */
export function gstIncluded(amountPaise: number, gstPercent: number | null): number {
  if (!gstPercent || gstPercent <= 0) return 0;
  return Math.round((amountPaise * gstPercent) / (100 + gstPercent));
}

export interface SalesLineOut extends SalesLineRow {
  date: string;
  time: string;
  orderNo: number | null;
  grossPaise: number;
  netPaise: number;
  gstPaise: number;
  taxablePaise: number;
  paymentMethod: string;
  paymentRef: string;
}

export interface SalesOrderOut extends SalesOrderRow {
  date: string;
  time: string;
  treatment: PosTreatment;
  linesNetPaise: number;
  note: string;
}

export interface SalesExport {
  branch: { id: string; name: string };
  day: string;
  totals: {
    ordersExported: number;
    ordersCounterBilled: number;
    ordersUnpaid: number;
    units: number;
    grossPaise: number;
    discountPaise: number;
    netPaise: number;
    chargedPaise: number;
    gstPaise: number;
    refundedPaise: number;
  };
  gst: Array<{ percent: number | null; taxablePaise: number; gstPaise: number; netPaise: number }>;
  lines: SalesLineOut[];
  orders: SalesOrderOut[];
}

export async function buildSalesExport(branch: BranchRef, day: string): Promise<SalesExport> {
  const { orders, lines } = await dbGetBranchSalesDay(branch.id, day);
  const byOrder = new Map(orders.map((o) => [o.orderId, o]));

  const outLines: SalesLineOut[] = [];
  const netByOrder = new Map<string, number>();
  for (const l of lines) {
    const o = byOrder.get(l.orderId);
    if (!o || posTreatment(o) !== 'SALE') continue;
    const grossPaise = l.unitPricePaise * l.qty;
    const netPaise = Math.max(0, grossPaise - l.discountPaise);
    const gstPaise = gstIncluded(netPaise, l.gstPercent);
    netByOrder.set(l.orderId, (netByOrder.get(l.orderId) || 0) + netPaise);
    outLines.push({
      ...l,
      date: day,
      time: istTime(o.createdAt),
      orderNo: o.orderNo,
      grossPaise,
      netPaise,
      gstPaise,
      taxablePaise: netPaise - gstPaise,
      paymentMethod: o.paymentMethod,
      paymentRef: o.paymentRef,
    });
  }

  const outOrders: SalesOrderOut[] = orders.map((o) => {
    const treatment = posTreatment(o);
    const linesNetPaise = netByOrder.get(o.orderId) || 0;
    const notes: string[] = [];
    if (treatment === 'COUNTER_BILLED') notes.push('Billed on the store till: already in the POS, not in this export');
    if (treatment === 'UNPAID') notes.push(`Payment ${o.paymentStatus}: not a sale`);
    if (o.counterResolution === 'COUNTER_ADDON_PAID') notes.push('Extra items were billed on the store till separately');
    if (treatment === 'SALE' && linesNetPaise !== o.totalPaise) {
      notes.push(`Lines add up to ${formatINR(linesNetPaise)}, charged ${formatINR(o.totalPaise)}`);
    }
    return { ...o, date: day, time: istTime(o.createdAt), treatment, linesNetPaise, note: notes.join('; ') };
  });

  const sales = outOrders.filter((o) => o.treatment === 'SALE');
  const slabs = new Map<string, { percent: number | null; taxablePaise: number; gstPaise: number; netPaise: number }>();
  for (const l of outLines) {
    const key = String(l.gstPercent ?? 'none');
    const s = slabs.get(key) || { percent: l.gstPercent, taxablePaise: 0, gstPaise: 0, netPaise: 0 };
    s.taxablePaise += l.taxablePaise;
    s.gstPaise += l.gstPaise;
    s.netPaise += l.netPaise;
    slabs.set(key, s);
  }
  const sum = <T>(xs: T[], f: (x: T) => number) => xs.reduce((a, x) => a + f(x), 0);

  return {
    branch: { id: branch.id, name: branch.name },
    day,
    totals: {
      ordersExported: sales.length,
      ordersCounterBilled: outOrders.filter((o) => o.treatment === 'COUNTER_BILLED').length,
      ordersUnpaid: outOrders.filter((o) => o.treatment === 'UNPAID').length,
      units: sum(outLines, (l) => l.qty),
      grossPaise: sum(outLines, (l) => l.grossPaise),
      discountPaise: sum(outLines, (l) => l.grossPaise - l.netPaise),
      netPaise: sum(outLines, (l) => l.netPaise),
      chargedPaise: sum(sales, (o) => o.totalPaise),
      gstPaise: sum(outLines, (l) => l.gstPaise),
      refundedPaise: sum(
        sales.filter((o) => o.refundStatus === 'PROCESSED'),
        (o) => o.refundPaise
      ),
    },
    gst: [...slabs.values()].sort((a, b) => (a.percent ?? -1) - (b.percent ?? -1)),
    lines: outLines,
    orders: outOrders,
  };
}

const money = (paise: number) => ({ paise });

const LINE_HEADERS = [
  'Date', 'Time (IST)', 'Order no', 'Order ID', 'Line', 'Barcode', 'POS item ID', 'PLU', 'Item',
  'Qty', 'Unit price', 'MRP', 'Gross', 'Offer discount', 'Net', 'GST %', 'GST included',
  'Taxable value', 'Payment method', 'Payment ref',
];

function lineCells(l: SalesLineOut): XlsxCell[] {
  return [
    l.date, l.time, l.orderNo, l.orderId, l.lineNo, l.barcode, l.posItemId, l.pluCode, l.name,
    l.qty, money(l.unitPricePaise), l.mrpPaise === null ? null : money(l.mrpPaise), money(l.grossPaise),
    money(l.grossPaise - l.netPaise), money(l.netPaise), l.gstPercent, money(l.gstPaise),
    money(l.taxablePaise), l.paymentMethod, l.paymentRef,
  ];
}

export function salesExportXlsx(e: SalesExport): Uint8Array {
  const t = e.totals;
  const summary: XlsxCell[][] = [
    ['ExpressCart daily sales', ''],
    ['Store', e.branch.name],
    ['Day (India time)', e.day],
    ['Orders in this export', t.ordersExported],
    ['Units sold', t.units],
    ['Gross (before offers)', money(t.grossPaise)],
    ['Offer discounts', money(t.discountPaise)],
    ['Net sales (incl. GST)', money(t.netPaise)],
    ['Charged to shoppers', money(t.chargedPaise)],
    ['GST included', money(t.gstPaise)],
    ['Refunded (on these orders)', money(t.refundedPaise)],
    ['Billed on the store till (not exported)', t.ordersCounterBilled],
    ['Not paid (not exported)', t.ordersUnpaid],
  ];
  const orders: XlsxCell[][] = [
    [
      'Date', 'Time (IST)', 'Order no', 'Order ID', 'In this export', 'Payment method', 'Payment status',
      'Payment ref', 'Items', 'Subtotal', 'Offer discount', 'Charged', 'Exit checked', 'Counter',
      'Till bill ref', 'Refund status', 'Refunded', 'Note',
    ],
    ...e.orders.map((o) => [
      o.date, o.time, o.orderNo, o.orderId, o.treatment === 'SALE' ? 'Yes' : 'No', o.paymentMethod,
      o.paymentStatus, o.paymentRef, o.itemCount, money(o.subtotalPaise), money(o.discountPaise),
      money(o.totalPaise), o.exitVerified ? 'Yes' : 'No', o.counterStatus && o.counterStatus !== 'NONE' ? o.counterStatus : '',
      o.physicalBillRef, o.refundStatus, o.refundPaise ? money(o.refundPaise) : null, o.note,
    ]),
  ];
  const gst: XlsxCell[][] = [
    ['GST %', 'Taxable value', 'GST', 'Net (incl. GST)'],
    ...e.gst.map((g) => [g.percent ?? 'Not set', money(g.taxablePaise), money(g.gstPaise), money(g.netPaise)]),
    ['Total', money(e.gst.reduce((a, g) => a + g.taxablePaise, 0)), money(t.gstPaise), money(t.netPaise)],
  ];
  return writeXlsx([
    { name: 'Summary', rows: summary },
    { name: 'Sales lines', rows: [LINE_HEADERS, ...e.lines.map(lineCells)] },
    { name: 'Orders', rows: orders },
    { name: 'GST', rows: gst },
  ]);
}

/** Spreadsheet apps run cells starting with these as formulas. */
const guardText = (s: string) => (/^[=+\-@\t\r]/.test(s) ? `'${s}` : s);

function csvCell(v: XlsxCell): string {
  if (v === null || v === undefined) return '';
  const s =
    typeof v === 'object'
      ? (Math.round(v.paise) / 100).toFixed(2)
      : typeof v === 'number'
        ? String(v)
        : guardText(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** The lines the POS needs, one row per item line (UTF-8 with BOM for Excel). */
export function salesExportCsv(e: SalesExport): string {
  const rows = [LINE_HEADERS, ...e.lines.map(lineCells)];
  return '﻿' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

export function salesExportFileName(e: SalesExport, ext: 'xlsx' | 'csv'): string {
  const slug = e.branch.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'store';
  return `expresscart-sales-${slug}-${e.day}.${ext}`;
}
