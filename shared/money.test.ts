import { describe, expect, it } from 'vitest';
import { formatINR, paiseToRupees, percentOf, rupeesToPaise, sumPaise } from './money';

describe('money', () => {
  it('converts rupees to paise without float drift', () => {
    expect(rupeesToPaise(250)).toBe(25000);
    expect(rupeesToPaise(12.34)).toBe(1234);
    expect(rupeesToPaise(1.005)).toBe(101);
    expect(rupeesToPaise(0.1 + 0.2)).toBe(30);
    expect(rupeesToPaise(-12.5)).toBe(-1250);
    expect(() => rupeesToPaise(Number.NaN)).toThrow();
  });

  it('converts paise back to rupees only from whole paise', () => {
    expect(paiseToRupees(1234)).toBe(12.34);
    expect(() => paiseToRupees(12.5)).toThrow();
  });

  it('formats with Indian digit grouping', () => {
    expect(formatINR(0)).toBe('₹0');
    expect(formatINR(25000)).toBe('₹250');
    expect(formatINR(123456)).toBe('₹1,234.56');
    expect(formatINR(1234567800)).toBe('₹1,23,45,678');
    expect(formatINR(5, { alwaysDecimals: true })).toBe('₹0.05');
    expect(formatINR(-1050)).toBe('-₹10.50');
  });

  it('calculates percentages and sums in paise', () => {
    expect(percentOf(12000, 15)).toBe(1800);
    expect(percentOf(999, 10)).toBe(100);
    expect(sumPaise([100, 250, 5])).toBe(355);
    expect(() => sumPaise([1.5])).toThrow();
  });
});
