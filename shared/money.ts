/**
 * Money helpers. Amounts are stored and calculated in paise (integer); rupees
 * only appear at the edges (legacy data, display).
 */
export type Paise = number;

export function assertPaise(value: number, label = 'amount'): Paise {
  if (!Number.isSafeInteger(value)) {
    throw new Error(`${label} must be a whole number of paise, got ${value}`);
  }
  return value;
}

/** ₹12.34 → 1234. Rounds half away from zero to the nearest paisa. */
export function rupeesToPaise(rupees: number): Paise {
  if (!Number.isFinite(rupees)) throw new Error(`Invalid rupee amount: ${rupees}`);
  const sign = rupees < 0 ? -1 : 1;
  // toFixed avoids binary float drift such as 1.005 * 100 = 100.49999…
  return sign * Math.round(Number((Math.abs(rupees) * 100).toFixed(6)));
}

/** 1234 → 12.34 (for display or legacy fields only, never for arithmetic). */
export function paiseToRupees(paise: Paise): number {
  return assertPaise(paise) / 100;
}

/** 123456 → "₹1,234.56"; whole rupees drop the decimals unless `alwaysDecimals`. */
export function formatINR(paise: Paise, options: { alwaysDecimals?: boolean } = {}): string {
  assertPaise(paise);
  const negative = paise < 0;
  const abs = Math.abs(paise);
  const rupees = Math.floor(abs / 100);
  const fraction = abs % 100;
  const grouped = groupIndian(rupees);
  const decimals = fraction !== 0 || options.alwaysDecimals ? `.${String(fraction).padStart(2, '0')}` : '';
  return `${negative ? '-' : ''}₹${grouped}${decimals}`;
}

/** Indian digit grouping: 1234567 → "12,34,567". */
function groupIndian(n: number): string {
  const s = String(n);
  if (s.length <= 3) return s;
  const last3 = s.slice(-3);
  const rest = s.slice(0, -3);
  return `${rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${last3}`;
}

/** Percentage of an amount, rounded to the nearest paisa. */
export function percentOf(paise: Paise, percent: number): Paise {
  assertPaise(paise);
  return Math.round((paise * percent) / 100);
}

export function sumPaise(values: Paise[]): Paise {
  return values.reduce((total, v) => total + assertPaise(v), 0);
}
