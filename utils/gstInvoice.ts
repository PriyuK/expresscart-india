import { Platform, Share } from 'react-native';
import { CartItem, ExitPassPayload } from '../store/useCartStore';
import { CATALOG_BY_BARCODE } from '../data/mockStoreCatalog';
import { formatCleanStoreName } from '../theme/tokens';

const VALID_GST_SLABS = new Set([0, 5, 12, 18, 28]);

export interface GstSlabSummary {
  rate: number; // 0, 5, 12, 18, 28
  taxableValue: number;
  cgstRate: number;
  cgst: number;
  sgstRate: number;
  sgst: number;
  totalTax: number;
  grossTotal: number;
}

export interface GstBreakdown {
  gstin: string;
  isGstinConfigured: boolean;
  taxableValue: number;
  cgst: number;
  sgst: number;
  totalGst: number;
  grandTotal: number;
  slabs: GstSlabSummary[];
}

export function resolveItemGstRate(item: Partial<CartItem>): number {
  const direct = Number(item?.gstPercent);
  if (Number.isFinite(direct) && VALID_GST_SLABS.has(direct)) {
    return direct;
  }

  const catalogMatch = item?.barcode ? CATALOG_BY_BARCODE[item.barcode] : undefined;
  if (
    catalogMatch &&
    Number.isFinite(catalogMatch.gstPercent) &&
    VALID_GST_SLABS.has(catalogMatch.gstPercent)
  ) {
    return catalogMatch.gstPercent;
  }

  const category = String(catalogMatch?.category || '').toLowerCase();
  if (
    category.includes('staples') ||
    category.includes('dairy') ||
    category.includes('fresh')
  ) {
    return 0;
  }
  if (category.includes('cooking')) {
    return 5;
  }
  if (
    category.includes('beverage') ||
    category.includes('household') ||
    category.includes('biscuits')
  ) {
    return 18;
  }
  return 12;
}

export function computeGstBreakdown(
  order: ExitPassPayload,
  storeGstin?: string
): GstBreakdown {
  const cleanGstin = String(storeGstin || order.storeGstin || '')
    .trim()
    .toUpperCase();
  const isGstinConfigured = cleanGstin.length === 15;
  const gstin = isGstinConfigured ? cleanGstin : 'Not configured';
  const grandTotal = Math.max(0, Number(order.totalPrice || 0));
  const items = order.allPaidItems || order.auditItems || [];

  if (items.length === 0) {
    const fallbackRate = 12;
    const taxableValue = Number((grandTotal / 1.12).toFixed(2));
    const totalGst = Number((grandTotal - taxableValue).toFixed(2));
    const cgst = Number((totalGst / 2).toFixed(2));
    const sgst = Number((totalGst - cgst).toFixed(2));
    return {
      gstin,
      isGstinConfigured,
      taxableValue,
      cgst,
      sgst,
      totalGst,
      grandTotal,
      slabs:
        grandTotal > 0
          ? [
              {
                rate: fallbackRate,
                taxableValue,
                cgstRate: 6,
                cgst,
                sgstRate: 6,
                sgst,
                totalTax: totalGst,
                grossTotal: grandTotal,
              },
            ]
          : [],
    };
  }

  const rawLines = items.map((item) => ({
    item,
    rate: resolveItemGstRate(item),
    rawGross: Math.max(0, Number(item.storePrice || 0) * Math.max(1, Number(item.quantity || 1))),
  }));
  const rawSum = rawLines.reduce((sum, l) => sum + l.rawGross, 0);
  const scale = rawSum > 0 ? grandTotal / rawSum : 1;

  const bucketByRate: Record<number, { gross: number; taxable: number; tax: number }> = {};
  let allocatedGross = 0;

  rawLines.forEach((line, idx) => {
    const isLast = idx === rawLines.length - 1;
    const lineGross = isLast
      ? Number(Math.max(0, grandTotal - allocatedGross).toFixed(2))
      : Number((line.rawGross * scale).toFixed(2));
    allocatedGross += lineGross;

    const lineTaxable = Number((lineGross / (1 + line.rate / 100)).toFixed(2));
    const lineTax = Number((lineGross - lineTaxable).toFixed(2));

    if (!bucketByRate[line.rate]) {
      bucketByRate[line.rate] = { gross: 0, taxable: 0, tax: 0 };
    }
    bucketByRate[line.rate].gross = Number(
      (bucketByRate[line.rate].gross + lineGross).toFixed(2)
    );
    bucketByRate[line.rate].taxable = Number(
      (bucketByRate[line.rate].taxable + lineTaxable).toFixed(2)
    );
    bucketByRate[line.rate].tax = Number(
      (bucketByRate[line.rate].tax + lineTax).toFixed(2)
    );
  });

  const slabs: GstSlabSummary[] = Object.keys(bucketByRate)
    .map(Number)
    .sort((a, b) => a - b)
    .map((rate) => {
      const b = bucketByRate[rate];
      const cgst = Number((b.tax / 2).toFixed(2));
      const sgst = Number((b.tax - cgst).toFixed(2));
      return {
        rate,
        taxableValue: b.taxable,
        cgstRate: rate / 2,
        cgst,
        sgstRate: rate / 2,
        sgst,
        totalTax: b.tax,
        grossTotal: b.gross,
      };
    });

  const taxableValue = Number(
    slabs.reduce((s, sl) => s + sl.taxableValue, 0).toFixed(2)
  );
  const cgst = Number(slabs.reduce((s, sl) => s + sl.cgst, 0).toFixed(2));
  const sgst = Number(slabs.reduce((s, sl) => s + sl.sgst, 0).toFixed(2));
  const totalGst = Number((cgst + sgst).toFixed(2));

  return {
    gstin,
    isGstinConfigured,
    taxableValue,
    cgst,
    sgst,
    totalGst,
    grandTotal,
    slabs,
  };
}

function escapeHtml(raw: string): string {
  return String(raw)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatGstSlabLabel(slab: GstSlabSummary): string {
  if (slab.rate === 0) {
    return `GST 0% Exempt (Taxable ₹${slab.taxableValue.toFixed(2)})`;
  }
  return `GST ${slab.rate}% (${slab.cgstRate}%+${slab.sgstRate}%): ₹${slab.totalTax.toFixed(
    2
  )}`;
}

export function buildGstInvoiceText(
  order: ExitPassPayload,
  storeGstin?: string
): string {
  const gst = computeGstBreakdown(order, storeGstin);
  const storeLabel = formatCleanStoreName(undefined, order.storeName);
  const items = order.allPaidItems || order.auditItems || [];
  const itemLines = items
    .map((i) => {
      const rate = resolveItemGstRate(i);
      return `${i.name} x${i.quantity} @ ₹${i.storePrice} (${rate}% GST) = ₹${
        i.storePrice * i.quantity
      }`;
    })
    .join('\n');

  const slabLines = gst.slabs
    .map((sl) =>
      sl.rate === 0
        ? `GST 0% Exempt: ₹0.00 (Taxable ₹${sl.taxableValue.toFixed(2)})`
        : `GST ${sl.rate}% · CGST ${sl.cgstRate}% ₹${sl.cgst.toFixed(
            2
          )} + SGST ${sl.sgstRate}% ₹${sl.sgst.toFixed(2)}`
    )
    .join('\n');

  const statusText =
    order.verificationMode === 'PHYSICAL_COUNTER_BILL'
      ? `Cleared via Physical Counter Bill (${order.physicalBillRef || 'POS'})`
      : order.exitVerified
      ? 'Verified at Exit Gate'
      : order.requiresCounterCheckout
      ? 'Counter Handoff Pending'
      : 'Active Express Exit Pass';

  return [
    'EXPRESSCART INDIA · TAX INVOICE',
    `Store: ${storeLabel}`,
    `Store GSTIN: ${
      gst.isGstinConfigured ? gst.gstin : 'Pending store registration'
    }`,
    `Order ID: ${order.orderId}`,
    `Date: ${new Date(order.timestamp).toLocaleString('en-IN')}`,
    `Customer: ${order.customerName || 'Shopper'}`,
    `Payment: ${order.paymentMethod || 'UPI Instant'} (${
      order.physicalBillRef || order.upiRef
    })`,
    `Status: ${statusText}`,
    '--------------------------------',
    itemLines || 'No items',
    '--------------------------------',
    `Taxable Value: ₹${gst.taxableValue.toFixed(2)}`,
    slabLines || null,
    `Total CGST:    ₹${gst.cgst.toFixed(2)}`,
    `Total SGST:    ₹${gst.sgst.toFixed(2)}`,
    order.totalSavings > 0 ? `Total Savings: ₹${order.totalSavings}` : null,
    `Grand Total:   ₹${gst.grandTotal.toFixed(2)}`,
  ]
    .filter(Boolean)
    .join('\n');
}

function buildPrintableGstHtml(
  order: ExitPassPayload,
  storeGstin?: string
): string {
  const gst = computeGstBreakdown(order, storeGstin);
  const storeLabel = escapeHtml(
    formatCleanStoreName(undefined, order.storeName)
  );
  const items = order.allPaidItems || order.auditItems || [];
  const rowsHtml = items
    .map((item) => {
      const rate = resolveItemGstRate(item);
      return `
      <tr>
        <td>${escapeHtml(item.name)}</td>
        <td style="text-align:center;">${item.quantity}</td>
        <td style="text-align:center;">${rate}%</td>
        <td style="text-align:right;">&#8377;${item.storePrice}</td>
        <td style="text-align:right;">&#8377;${
          item.storePrice * item.quantity
        }</td>
      </tr>`;
    })
    .join('');

  const slabsHtml = gst.slabs
    .map((sl) =>
      sl.rate === 0
        ? `<div class="sum-row"><span>GST 0% Exempt (Taxable &#8377;${sl.taxableValue.toFixed(
            2
          )})</span><span>&#8377;0.00</span></div>`
        : `<div class="sum-row"><span>GST ${sl.rate}% (CGST ${
            sl.cgstRate
          }% &#8377;${sl.cgst.toFixed(2)} + SGST ${sl.sgstRate}% &#8377;${sl.sgst.toFixed(
            2
          )})</span><span>&#8377;${sl.totalTax.toFixed(2)}</span></div>`
    )
    .join('');

  return `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <title>GST Tax Invoice - ${escapeHtml(order.orderId)}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; color: #111827; padding: 24px; max-width: 440px; margin: 0 auto; font-size: 13px; }
    h1 { font-size: 18px; margin: 0 0 4px; }
    .muted { color: #6B7280; font-size: 12px; margin: 2px 0; }
    hr { border: none; border-top: 1px dashed #D1D5DB; margin: 12px 0; }
    table { width: 100%; border-collapse: collapse; margin: 8px 0; }
    th, td { padding: 6px 2px; border-bottom: 1px solid #F3F4F6; font-size: 12px; }
    th { text-align: left; color: #6B7280; font-weight: 600; }
    .sum-row { display: flex; justify-content: space-between; margin: 4px 0; font-size: 12px; }
    .total { font-weight: 700; font-size: 15px; margin-top: 8px; }
  </style>
</head>
<body>
  <h1>ExpressCart India · Tax Invoice</h1>
  <p class="muted">${storeLabel}</p>
  <p class="muted">Store GSTIN: ${escapeHtml(
    gst.isGstinConfigured ? gst.gstin : 'Pending store registration'
  )}</p>
  <hr />
  <p class="muted"><strong>Invoice / Order:</strong> ${escapeHtml(
    order.orderId
  )}</p>
  <p class="muted"><strong>Date:</strong> ${escapeHtml(
    new Date(order.timestamp).toLocaleString('en-IN')
  )}</p>
  <p class="muted"><strong>Customer:</strong> ${escapeHtml(
    order.customerName || 'Shopper'
  )}</p>
  <p class="muted"><strong>Payment Ref:</strong> ${escapeHtml(
    order.paymentMethod || 'UPI Instant'
  )} · ${escapeHtml(order.physicalBillRef || order.upiRef)}</p>
  <hr />
  <table>
    <thead>
      <tr>
        <th>Item</th>
        <th style="text-align:center;">Qty</th>
        <th style="text-align:center;">GST</th>
        <th style="text-align:right;">Rate</th>
        <th style="text-align:right;">Total</th>
      </tr>
    </thead>
    <tbody>${rowsHtml}</tbody>
  </table>
  <hr />
  <div class="sum-row"><span>Taxable value</span><span>&#8377;${gst.taxableValue.toFixed(
    2
  )}</span></div>
  ${slabsHtml}
  <div class="sum-row"><span>Total CGST + SGST</span><span>&#8377;${gst.totalGst.toFixed(
    2
  )}</span></div>
  ${
    order.totalSavings > 0
      ? `<div class="sum-row"><span>Discount savings</span><span>-&#8377;${order.totalSavings}</span></div>`
      : ''
  }
  <div class="sum-row total"><span>Grand Total</span><span>&#8377;${gst.grandTotal.toFixed(
    2
  )}</span></div>
  <hr />
  <p class="muted" style="text-align:center;">Digital retail tax invoice issued via ExpressCart India (SilvyOS).</p>
</body>
</html>`;
}

export async function shareOrPrintGstInvoice(
  order: ExitPassPayload,
  storeGstin?: string
): Promise<'print' | 'share' | 'clipboard' | 'none'> {
  const plainText = buildGstInvoiceText(order, storeGstin);

  if (Platform.OS === 'web' && typeof window !== 'undefined') {
    const popup = window.open('', '_blank', 'width=480,height=720');
    if (popup) {
      popup.document.write(buildPrintableGstHtml(order, storeGstin));
      popup.document.close();
      popup.focus();
      setTimeout(() => {
        try {
          popup.print();
        } catch {}
      }, 200);
      return 'print';
    }

    if (
      typeof navigator !== 'undefined' &&
      typeof navigator.share === 'function'
    ) {
      try {
        await navigator.share({
          title: `GST Invoice ${order.orderId}`,
          text: plainText,
        });
        return 'share';
      } catch {}
    }

    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(plainText);
        return 'clipboard';
      } catch {}
    }

    return 'none';
  }

  try {
    await Share.share({
      title: `GST Invoice ${order.orderId}`,
      message: plainText,
    });
    return 'share';
  } catch {
    return 'none';
  }
}
