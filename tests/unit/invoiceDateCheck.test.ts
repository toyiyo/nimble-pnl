import { describe, expect, it } from 'vitest';
import { parsePrintedDate, resolveInvoiceDate } from '@/lib/invoiceDateCheck';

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

describe('resolveInvoiceDate', () => {
  const today = '2026-12-11';

  it('fixes the year when month and day match the printed date', () => {
    expect(resolveInvoiceDate({ modelDate: '2005-12-03', raw: '12/03/25', today })).toEqual({
      date: '2025-12-03',
      correction: { from: '2005-12-03', to: '2025-12-03', raw: '12/03/25' },
    });
  });

  it('uses the printed date with no correction when the model date is null', () => {
    expect(resolveInvoiceDate({ modelDate: null, raw: '12/03/25', today })).toEqual({
      date: '2025-12-03',
      correction: null,
    });
  });

  it('keeps the model date when the month does not match', () => {
    expect(resolveInvoiceDate({ modelDate: '2005-11-03', raw: '12/03/25', today })).toEqual({
      date: '2005-11-03',
      correction: null,
    });
  });

  it('keeps the model date when the day does not match', () => {
    expect(resolveInvoiceDate({ modelDate: '2005-12-04', raw: '12/03/25', today })).toEqual({
      date: '2005-12-04',
      correction: null,
    });
  });

  it('keeps the model date when the year already matches', () => {
    expect(resolveInvoiceDate({ modelDate: '2025-12-03', raw: '12/03/25', today })).toEqual({
      date: '2025-12-03',
      correction: null,
    });
  });

  it.each([
    ['12/03/2005'],
    [20051203],
    ['2005-02-30'],
    ['2005-12-03T00:00:00Z'],
    [undefined],
  ])('treats a bad model date %j as null', (modelDate) => {
    expect(resolveInvoiceDate({ modelDate, raw: '12/03/25', today })).toEqual({
      date: '2025-12-03',
      correction: null,
    });
    expect(resolveInvoiceDate({ modelDate, raw: null, today })).toEqual({
      date: null,
      correction: null,
    });
  });

  it.each([[42], [{ text: '12/03/25' }], [undefined]])(
    'ignores a raw value %j that is not a string',
    (raw) => {
      expect(resolveInvoiceDate({ modelDate: '2005-12-03', raw, today })).toEqual({
        date: '2005-12-03',
        correction: null,
      });
    },
  );

  it('returns the model date when there is no raw text', () => {
    expect(resolveInvoiceDate({ modelDate: '2005-12-03', raw: null, today })).toEqual({
      date: '2005-12-03',
      correction: null,
    });
  });

  it('keeps the model date when the raw text does not parse', () => {
    expect(resolveInvoiceDate({ modelDate: '2005-12-03', raw: 'Thank you', today })).toEqual({
      date: '2005-12-03',
      correction: null,
    });
  });

  it('returns the fix even when it is in the future (the server drops it later)', () => {
    expect(resolveInvoiceDate({ modelDate: '2006-12-15', raw: '12/15/26', today })).toEqual({
      date: '2026-12-15',
      correction: { from: '2006-12-15', to: '2026-12-15', raw: '12/15/26' },
    });
  });
});
