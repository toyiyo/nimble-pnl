import { describe, expect, it } from 'vitest';
import { parsePrintedDate } from '@/lib/invoiceDateCheck';

describe('parsePrintedDate', () => {
  it.each([
    ['2025-12-03', { year: 2025, month: 12, day: 3, yearDigits: 4 }],
    ['12/3/25', { year: 2025, month: 12, day: 3, yearDigits: 2 }],
    ['12/03/2025', { year: 2025, month: 12, day: 3, yearDigits: 4 }],
    ['12-3-25', { year: 2025, month: 12, day: 3, yearDigits: 2 }],
    ['12.3.2025', { year: 2025, month: 12, day: 3, yearDigits: 4 }],
    ['Dec 3, 2025', { year: 2025, month: 12, day: 3, yearDigits: 4 }],
    ['3 Dec 2025', { year: 2025, month: 12, day: 3, yearDigits: 4 }],
    ['December 03 25', { year: 2025, month: 12, day: 3, yearDigits: 2 }],
    ['25/12/2025', { year: 2025, month: 12, day: 25, yearDigits: 4 }],
    ['02/29/24', { year: 2024, month: 2, day: 29, yearDigits: 2 }],
    ['  Invoice Date: 12/03/2025  ', { year: 2025, month: 12, day: 3, yearDigits: 4 }],
  ])('parses %s', (raw, expected) => {
    expect(parsePrintedDate(raw)).toEqual(expected);
  });

  it.each([
    ['13/13/2025'],
    ['02/29/2025'],
    ['2025-02-30'],
    ['Feb 30, 2025'],
    [''],
    ['   '],
    ['Thank you for your business'],
    ['Est. 2005'],
  ])('returns null for %j', (raw) => {
    expect(parsePrintedDate(raw)).toBeNull();
  });

  it('returns null for null', () => {
    expect(parsePrintedDate(null)).toBeNull();
  });

  it('returns null for a non-string value', () => {
    expect(parsePrintedDate(20251203 as unknown as string)).toBeNull();
  });
});
