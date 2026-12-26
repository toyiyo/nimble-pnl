import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildInvoiceAnalysisPrompt,
  checkExpenseDate,
  parsePrintedDate,
  postProcessInvoiceDate,
  resolveInvoiceDate,
} from '@/lib/invoiceDateCheck';
import { normalizeDate } from '../../supabase/functions/_shared/expenseInvoiceUtils';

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
    ['00/03/2025'],
    ['12/00/2025'],
    ['0/0/0'],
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
    [0],
    [-1],
    ['2005-00-03'],
    ['2005-12-00'],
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

  it.each([[42], [{ text: '12/03/25' }], [undefined], [0], [-1]])(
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

describe('checkExpenseDate', () => {
  const today = '2026-12-11';

  it('returns ok for a date 90 days old', () => {
    expect(checkExpenseDate('2026-09-12', today)).toEqual({
      level: 'ok', kind: null, ageDays: 90, suggestedDate: null,
    });
  });

  it('returns ok for today', () => {
    expect(checkExpenseDate(today, today)).toEqual({
      level: 'ok', kind: null, ageDays: 0, suggestedDate: null,
    });
  });

  it('returns note/old for a date 91 days old', () => {
    expect(checkExpenseDate('2026-09-11', today)).toEqual({
      level: 'note', kind: 'old', ageDays: 91, suggestedDate: null,
    });
  });

  it('returns note for one calendar year minus one day', () => {
    const result = checkExpenseDate('2025-12-12', today);
    expect(result.level).toBe('note');
    expect(result.kind).toBe('old');
    expect(result.suggestedDate).toBeNull();
  });

  it('returns note for exactly one calendar year', () => {
    expect(checkExpenseDate('2025-12-11', today).level).toBe('note');
  });

  it('returns confirm with a suggestion for one calendar year plus one day', () => {
    expect(checkExpenseDate('2025-12-10', today)).toEqual({
      level: 'confirm', kind: 'old', ageDays: 366, suggestedDate: '2026-12-10',
    });
  });

  it('suggests the most recent past year for a date many years old', () => {
    const result = checkExpenseDate('2005-12-15', today);
    expect(result.level).toBe('confirm');
    expect(result.kind).toBe('old');
    expect(result.suggestedDate).toBe('2025-12-15');
  });

  it('suggests Feb 28 for Feb 29 of a leap year when the target year is not a leap year', () => {
    const result = checkExpenseDate('2024-02-29', today);
    expect(result.level).toBe('confirm');
    expect(result.suggestedDate).toBe('2026-02-28');
  });

  it('maps today Feb 29 to Feb 28 for the one-year limit', () => {
    expect(checkExpenseDate('2027-02-28', '2028-02-29').level).toBe('note');
    expect(checkExpenseDate('2027-02-27', '2028-02-29').level).toBe('confirm');
  });

  it('does not move the limit in a leap year', () => {
    expect(checkExpenseDate('2023-03-01', '2024-03-01').level).toBe('note');
    expect(checkExpenseDate('2023-02-28', '2024-03-01').level).toBe('confirm');
  });

  it('returns note/future for tomorrow', () => {
    expect(checkExpenseDate('2026-12-12', today)).toEqual({
      level: 'note', kind: 'future', ageDays: -1, suggestedDate: null,
    });
  });

  it('returns note/future for exactly one calendar year ahead', () => {
    expect(checkExpenseDate('2027-12-11', today).level).toBe('note');
  });

  it('returns confirm/future with no suggestion for more than one year ahead', () => {
    expect(checkExpenseDate('2027-12-12', today)).toEqual({
      level: 'confirm', kind: 'future', ageDays: -366, suggestedDate: null,
    });
  });

  it('returns ok for an empty date', () => {
    expect(checkExpenseDate('', today)).toEqual({
      level: 'ok', kind: null, ageDays: null, suggestedDate: null,
    });
  });

  it('keeps a year below 100 in the age in days', () => {
    // Date.UTC maps year 99 to 1999. The age must count from year 99.
    const result = checkExpenseDate('0099-12-03', today);
    expect(result.level).toBe('confirm');
    expect(result.ageDays).toBeGreaterThan(700_000);
    expect(result.suggestedDate).toBe('2026-12-03');
  });

  it('returns ok for an invalid date', () => {
    expect(checkExpenseDate('2026-02-30', today).level).toBe('ok');
    expect(checkExpenseDate('not a date', today).level).toBe('ok');
  });
});

describe('buildInvoiceAnalysisPrompt', () => {
  const prompt = buildInvoiceAnalysisPrompt('2026-12-11');

  it('gives the model the reference date', () => {
    expect(prompt).toContain('REFERENCE DATE: Today is 2026-12-11.');
    expect(prompt).toContain('Most invoices are dated in the last 90 days.');
  });

  it('tells the model not to change a printed year to match today', () => {
    expect(prompt).toContain('Do not change a printed year to match today.');
  });

  it('asks for invoiceDateRaw as printed, in the fields and the JSON format', () => {
    expect(prompt).toContain('invoiceDateRaw');
    expect(prompt).toMatch(/invoiceDateRaw[^\n]*exactly as printed/);
    expect(prompt).toContain('"invoiceDateRaw": "string or null"');
  });

  it('states the 2-digit year rule', () => {
    expect(prompt).toContain('A 2-digit year YY means 20YY.');
  });

  it('states the month/day rule', () => {
    expect(prompt).toContain(
      'For a numeric date, use month/day order (US) unless the first number is greater than 12.',
    );
  });

  it('tells the model to ignore other dates and years', () => {
    expect(prompt).toContain('Use the invoice date or bill date.');
    expect(prompt).toMatch(/ship date/);
    expect(prompt).toMatch(/print date/);
    expect(prompt).toMatch(/'customer since' date/);
    expect(prompt).toMatch(/'established' year/);
    expect(prompt).toMatch(/copyright year/);
  });

  it('puts a different reference date in the prompt for a different day', () => {
    expect(buildInvoiceAnalysisPrompt('2027-01-02')).toContain('Today is 2027-01-02.');
  });
});

describe('postProcessInvoiceDate', () => {
  const today = '2026-12-11';
  const normalize = (value: string | null) => normalizeDate(value);

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-11T15:00:00Z'));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('drops a correction to a future date that normalizeDate rejects', () => {
    const result = postProcessInvoiceDate({
      modelDate: '2006-12-15',
      raw: '12/15/26',
      today,
      modelConfidence: 0.95,
      fallbackDate: null,
      normalize,
    });
    expect(result.invoiceDate).toBeNull();
    expect(result.dateCorrection).toBeNull();
    expect(result.suggestedInvoiceDate).toBeNull();
    expect(result.invoiceDateRaw).toBe('12/15/26');
    expect(result.dateCheck).toEqual({
      invoiceDateRaw: '12/15/26',
      dateCorrection: null,
      suggestedInvoiceDate: null,
    });
  });

  it('keeps a correction that normalizeDate accepts and caps the confidence at 0.69', () => {
    const result = postProcessInvoiceDate({
      modelDate: '2006-12-03',
      raw: '12/03/26',
      today,
      modelConfidence: 0.95,
      fallbackDate: null,
      normalize,
    });
    expect(result.invoiceDate).toBe('2026-12-03');
    expect(result.dateCorrection).toEqual({ from: '2006-12-03', to: '2026-12-03', raw: '12/03/26' });
    expect(result.invoiceDateConfidence).toBe(0.69);
    expect(result.suggestedInvoiceDate).toBeNull();
  });

  it('caps the confidence at 0.5 and suggests a date for a confirm-level old date', () => {
    const result = postProcessInvoiceDate({
      modelDate: '2024-03-10',
      raw: null,
      today,
      modelConfidence: 0.9,
      fallbackDate: null,
      normalize,
    });
    expect(result.invoiceDate).toBe('2024-03-10');
    expect(result.dateCorrection).toBeNull();
    expect(result.invoiceDateConfidence).toBe(0.5);
    expect(result.suggestedInvoiceDate).toBe('2026-03-10');
    expect(result.invoiceDateRaw).toBeNull();
  });

  it('keeps a lower model confidence and a recent date unchanged', () => {
    const low = postProcessInvoiceDate({
      modelDate: '2024-03-10',
      raw: null,
      today,
      modelConfidence: 0.3,
      fallbackDate: null,
      normalize,
    });
    expect(low.invoiceDateConfidence).toBe(0.3);

    const recent = postProcessInvoiceDate({
      modelDate: '2026-12-01',
      raw: '12/01/2026',
      today,
      modelConfidence: 0.9,
      fallbackDate: null,
      normalize,
    });
    expect(recent.invoiceDate).toBe('2026-12-01');
    expect(recent.invoiceDateConfidence).toBe(0.9);
    expect(recent.dateCorrection).toBeNull();
  });

  it('uses the fallback date when no date resolves', () => {
    const result = postProcessInvoiceDate({
      modelDate: null,
      raw: null,
      today,
      modelConfidence: null,
      fallbackDate: '2026-11-20',
      normalize,
    });
    expect(result.invoiceDate).toBe('2026-11-20');
    expect(result.dateCorrection).toBeNull();
    expect(result.invoiceDateConfidence).toBeNull();
  });

  it('ignores a raw value that is not a string', () => {
    const result = postProcessInvoiceDate({
      modelDate: '2026-12-01',
      raw: 42,
      today,
      modelConfidence: 0.9,
      fallbackDate: null,
      normalize,
    });
    expect(result.invoiceDateRaw).toBeNull();
    expect(result.invoiceDate).toBe('2026-12-01');
  });
});
