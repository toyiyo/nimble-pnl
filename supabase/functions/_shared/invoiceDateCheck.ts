// Pure date rules for OCR invoice dates. This module has no imports and uses
// no Deno or DOM globals, so the edge function and the client share one copy.
// The client imports it through src/lib/invoiceDateCheck.ts.

export interface ParsedDate {
  year: number;
  month: number;
  day: number;
  yearDigits: 2 | 4;
}

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};

const MONTH_NAME = '(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?';
const ORDINAL = '(?:st|nd|rd|th)?';
const YEAR = '(\\d{4}|\\d{2})';

const ISO_RE = /(?:^|[^\d])(\d{4})-(\d{1,2})-(\d{1,2})(?!\d)/;
const NUMERIC_RE = /(?:^|[^\d])(\d{1,2})([/.-])(\d{1,2})\2(\d{4}|\d{2})(?!\d)/;
const NAME_FIRST_RE = new RegExp(`\\b${MONTH_NAME}\\s*(\\d{1,2})${ORDINAL},?\\s+${YEAR}(?!\\d)`, 'i');
const DAY_FIRST_RE = new RegExp(`(?:^|[^\\d])(\\d{1,2})${ORDINAL}\\s+${MONTH_NAME},?\\s+${YEAR}(?!\\d)`, 'i');

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInMonth(year: number, month: number): number {
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

function build(yearText: string, month: number, day: number): ParsedDate | null {
  const yearDigits = yearText.length === 2 ? 2 : 4;
  const year = yearDigits === 2 ? 2000 + Number(yearText) : Number(yearText);
  if (!Number.isInteger(month) || month < 1 || month > 12) return null;
  if (!Number.isInteger(day) || day < 1 || day > daysInMonth(year, month)) return null;
  return { year, month, day, yearDigits };
}

/**
 * Parse a printed invoice date. Numeric order is month/day. When the first
 * number is greater than 12 and the second is 12 or less, the order is
 * day/month. A 2-digit year becomes 20YY. Uses integer parts only, so the
 * host time zone has no effect. Returns null when no valid date is found.
 */
export function parsePrintedDate(raw: string | null): ParsedDate | null {
  if (typeof raw !== 'string') return null;
  const text = raw.trim();
  if (!text) return null;

  const iso = ISO_RE.exec(text);
  if (iso) return build(iso[1], Number(iso[2]), Number(iso[3]));

  const numeric = NUMERIC_RE.exec(text);
  if (numeric) {
    const first = Number(numeric[1]);
    const second = Number(numeric[3]);
    const dayFirst = first > 12 && second <= 12;
    return dayFirst
      ? build(numeric[4], second, first)
      : build(numeric[4], first, second);
  }

  const nameFirst = NAME_FIRST_RE.exec(text);
  if (nameFirst) {
    return build(nameFirst[3], MONTHS[nameFirst[1].toLowerCase()], Number(nameFirst[2]));
  }

  const dayFirst = DAY_FIRST_RE.exec(text);
  if (dayFirst) {
    return build(dayFirst[3], MONTHS[dayFirst[2].toLowerCase()], Number(dayFirst[1]));
  }

  return null;
}
