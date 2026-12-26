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

export interface DateCorrection {
  from: string;
  to: string;
  raw: string;
}

export interface ResolvedInvoiceDate {
  date: string | null;
  correction: DateCorrection | null;
}

export interface ResolveInvoiceDateInput {
  modelDate: unknown;
  raw: unknown;
  today: string;
}

const STRICT_ISO_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

type DateParts = { year: number; month: number; day: number };

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function toIso(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${pad2(month)}-${pad2(day)}`;
}

/** Strict YYYY-MM-DD with a valid calendar day. Other values give null. */
function parseModelDate(value: unknown): DateParts | null {
  if (typeof value !== 'string') return null;
  const match = STRICT_ISO_RE.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return null;
  return { year, month, day };
}

/**
 * Compare the model date with the printed date text. When month and day
 * match and only the year differs, use the printed year and return a
 * correction. When the model date is null, use the printed date. In all
 * other cases keep the model date. `today` is part of the input contract;
 * the caller checks the range of the result later.
 */
export function resolveInvoiceDate({ modelDate, raw }: ResolveInvoiceDateInput): ResolvedInvoiceDate {
  const model = parseModelDate(modelDate);
  const modelIso = model ? (modelDate as string) : null;
  const rawText = typeof raw === 'string' ? raw : null;
  const printed = parsePrintedDate(rawText);

  if (!printed) return { date: modelIso, correction: null };

  const printedIso = toIso(printed.year, printed.month, printed.day);
  if (!model) return { date: printedIso, correction: null };

  const sameMonthDay = model.month === printed.month && model.day === printed.day;
  if (sameMonthDay && model.year !== printed.year && rawText !== null) {
    return { date: printedIso, correction: { from: modelIso as string, to: printedIso, raw: rawText } };
  }

  return { date: modelIso, correction: null };
}

export type ExpenseDateLevel = 'ok' | 'note' | 'confirm';
export type ExpenseDateKind = 'old' | 'future';

export interface ExpenseDateCheck {
  level: ExpenseDateLevel;
  kind: ExpenseDateKind | null;
  /** Whole days from the date to today. Negative for a future date. Null for an empty or invalid date. */
  ageDays: number | null;
  /** Same month and day in the most recent year that is not after today. Only for confirm/old. */
  suggestedDate: string | null;
}

const NOTE_AGE_DAYS = 90;
const MS_PER_DAY = 86_400_000;

/** Same month and day in another year. Feb 29 becomes Feb 28 in a non-leap year. */
function inYear(parts: DateParts, year: number): DateParts {
  const day = Math.min(parts.day, daysInMonth(year, parts.month));
  return { year, month: parts.month, day };
}

function compareParts(a: DateParts, b: DateParts): number {
  return a.year - b.year || a.month - b.month || a.day - b.day;
}

/** UTC midnight of the date. setUTCFullYear keeps a year below 100 (Date.UTC maps 99 to 1999). */
function utcDay(parts: DateParts): number {
  const day = new Date(0);
  day.setUTCFullYear(parts.year, parts.month - 1, parts.day);
  return day.getTime();
}

/**
 * Check the range of an expense date against today (both YYYY-MM-DD).
 * Confirm when the date is more than one calendar year before or after
 * today. Note when the date is more than 90 days old or in the future.
 * An empty or invalid date gives ok.
 */
export function checkExpenseDate(date: string, today: string): ExpenseDateCheck {
  const target = parseModelDate(date);
  const now = parseModelDate(today);
  if (!target || !now) return { level: 'ok', kind: null, ageDays: null, suggestedDate: null };

  const ageDays = Math.round((utcDay(now) - utcDay(target)) / MS_PER_DAY);
  const oneYearBack = inYear(now, now.year - 1);
  const oneYearAhead = inYear(now, now.year + 1);

  if (compareParts(target, oneYearBack) < 0) {
    let suggested = inYear(target, now.year);
    if (compareParts(suggested, now) > 0) suggested = inYear(target, now.year - 1);
    return {
      level: 'confirm',
      kind: 'old',
      ageDays,
      suggestedDate: toIso(suggested.year, suggested.month, suggested.day),
    };
  }
  if (compareParts(target, oneYearAhead) > 0) {
    return { level: 'confirm', kind: 'future', ageDays, suggestedDate: null };
  }
  if (ageDays > NOTE_AGE_DAYS) return { level: 'note', kind: 'old', ageDays, suggestedDate: null };
  if (ageDays < 0) return { level: 'note', kind: 'future', ageDays, suggestedDate: null };
  return { level: 'ok', kind: null, ageDays, suggestedDate: null };
}

export interface InvoiceFieldConfidence {
  vendorName: number | null;
  invoiceNumber: number | null;
  invoiceDate: number | null;
  dueDate: number | null;
  totalAmount: number | null;
}

// The success body of the process-expense-invoice edge function. The edge
// function builds its response with this type, and the client hook returns it.
export interface ProcessExpenseInvoiceResponse {
  success: true;
  vendorName: string | null;
  invoiceNumber: string | null;
  invoiceDate: string | null;
  dueDate: string | null;
  totalAmount: number | null;
  fieldConfidence: InvoiceFieldConfidence;
  invoiceDateRaw: string | null;
  dateCorrection: DateCorrection | null;
  suggestedInvoiceDate: string | null;
}

// The OCR prompt for an expense invoice. todayIso is today in UTC
// (YYYY-MM-DD). The model uses it as a reference date for a faded or
// 2-digit year. The code checks the year again with invoiceDateRaw.
export function buildInvoiceAnalysisPrompt(todayIso: string): string {
  return `ANALYSIS TARGET: This document is a vendor invoice/bill that represents an expense.

REFERENCE DATE: Today is ${todayIso}. The user uploads this invoice today. Most invoices are dated in the last 90 days.

CRITICAL REQUIREMENTS:
1. Extract key invoice fields only (no line items needed)
2. Use ISO dates (YYYY-MM-DD)
3. Return null for any field that is missing or unclear
4. Provide per-field confidence scores (0.0-1.0)

DATE RULES:
- Report the date as printed. Do not change a printed year to match today.
- A 2-digit year YY means 20YY.
- For a numeric date, use month/day order (US) unless the first number is greater than 12.
- Use the invoice date or bill date. Do not use a ship date, a print date, a 'customer since' date, an 'established' year, or a copyright year.

FIELDS TO EXTRACT:
- vendorName (supplier or vendor name)
- invoiceNumber (invoice/bill number)
- invoiceDate (date on invoice, bill date, order date)
- invoiceDateRaw (the invoice date text exactly as printed, for example 12/03/25 or Dec 3, 2025)
- dueDate (payment due date if present)
- totalAmount (total due, amount payable)
- currency (3-letter code if visible, otherwise null)
- taxAmount (tax total if visible, otherwise null)

CONFIDENCE SCORING:
- 0.90-0.99: Clear and explicit
- 0.70-0.89: Readable with minor ambiguity
- 0.50-0.69: Some uncertainty or inferred placement
- 0.20-0.49: Hard to read or guessed

RESPONSE FORMAT (JSON ONLY - NO EXTRA TEXT):
{
  "vendorName": "string or null",
  "invoiceNumber": "string or null",
  "invoiceDate": "YYYY-MM-DD or null",
  "invoiceDateRaw": "string or null",
  "dueDate": "YYYY-MM-DD or null",
  "totalAmount": numeric or null,
  "currency": "USD or null",
  "taxAmount": numeric or null,
  "fieldConfidence": {
    "vendorName": 0.0-1.0,
    "invoiceNumber": 0.0-1.0,
    "invoiceDate": 0.0-1.0,
    "dueDate": 0.0-1.0,
    "totalAmount": 0.0-1.0
  }
}

IMPORTANT: Return ONLY valid, complete JSON.`;
}

const CONFIRM_CONFIDENCE_CAP = 0.5;
const CORRECTION_CONFIDENCE_CAP = 0.69;

// The date check values that the edge function stores in raw_ocr_data.
export interface InvoiceDateCheckRecord {
  invoiceDateRaw: string | null;
  dateCorrection: DateCorrection | null;
  suggestedInvoiceDate: string | null;
}

export interface PostProcessInvoiceDateInput {
  modelDate: unknown;
  raw: unknown;
  /** Today in UTC, YYYY-MM-DD. */
  today: string;
  /** The normalized model confidence for invoiceDate. */
  modelConfidence: number | null;
  /** The date to use when no date resolves, for example from the file name. */
  fallbackDate: string | null;
  /** The edge function passes normalizeDate. The module keeps no imports. */
  normalize: (value: string | null) => string | null;
}

export interface PostProcessInvoiceDateResult extends InvoiceDateCheckRecord {
  invoiceDate: string | null;
  invoiceDateConfidence: number | null;
  dateCheck: InvoiceDateCheckRecord;
}

function capConfidence(value: number | null, cap: number): number {
  return value === null ? cap : Math.min(value, cap);
}

/**
 * Resolve, normalize and check the OCR invoice date. Drop a year correction
 * that normalizeDate rejects. Lower the confidence for a correction (0.69)
 * and for a confirm-level date (0.5).
 */
export function postProcessInvoiceDate({
  modelDate,
  raw,
  today,
  modelConfidence,
  fallbackDate,
  normalize,
}: PostProcessInvoiceDateInput): PostProcessInvoiceDateResult {
  const invoiceDateRaw = typeof raw === 'string' ? raw : null;
  const resolved = resolveInvoiceDate({ modelDate, raw: invoiceDateRaw, today });
  const normalized = normalize(resolved.date);
  const dateCorrection =
    resolved.correction && normalized === resolved.correction.to ? resolved.correction : null;
  const invoiceDate = normalized ?? fallbackDate;

  let invoiceDateConfidence = modelConfidence;
  let suggestedInvoiceDate: string | null = null;
  if (invoiceDate) {
    const check = checkExpenseDate(invoiceDate, today);
    if (check.level === 'confirm') {
      invoiceDateConfidence = capConfidence(invoiceDateConfidence, CONFIRM_CONFIDENCE_CAP);
      suggestedInvoiceDate = check.suggestedDate;
    }
  }
  if (dateCorrection) {
    invoiceDateConfidence = capConfidence(invoiceDateConfidence, CORRECTION_CONFIDENCE_CAP);
  }

  const dateCheck: InvoiceDateCheckRecord = { invoiceDateRaw, dateCorrection, suggestedInvoiceDate };
  return { invoiceDate, invoiceDateConfidence, ...dateCheck, dateCheck };
}
