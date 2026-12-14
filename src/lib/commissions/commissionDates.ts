import type { CommissionRuleInput, PreviewRule } from '@/hooks/useCommissions';

import { formatDateOnly } from '@/lib/dateOnly';
import { addDaysToDateStr, toBusinessDay, weekStartDateStr } from '@/lib/restaurantClock';

import { recentSalesRange } from './itemRules';

/** The dates of setup step 3 (D9). All dates are restaurant business dates. */
export interface CommissionSetupDates {
  /** The first day of the last full week. */
  previewStart: string;
  /** The last day of the last full week. */
  previewEnd: string;
  /** The first day of the current week. "Turn on commissions" saves this date. */
  startDate: string;
}

/**
 * The last full week and the current week start, in the restaurant time zone.
 * Weeks start on `WEEK_STARTS_ON`. A bad zone name falls back to the default zone.
 */
export function commissionSetupDates(now: Date, timeZone: string | null | undefined): CommissionSetupDates {
  const today = toBusinessDay(now, timeZone ?? '');
  const startDate = weekStartDateStr(today);
  return {
    previewStart: addDaysToDateStr(startDate, -7),
    previewEnd: addDaysToDateStr(startDate, -1),
    startDate,
  };
}

/**
 * The first business date of the setup item search and POS name list (D5, D4):
 * the same 30 business days as the Items and People tabs.
 */
export function commissionSetupSince(now: Date, timeZone: string | null | undefined): string {
  return recentSalesRange(toBusinessDay(now, timeZone ?? '')).start;
}

/** The preview week as text, for example "Nov 30 – Dec 6". */
export function formatPreviewRange(start: string, end: string): string {
  return `${formatDateOnly(start, 'MMM d')} – ${formatDateOnly(end, 'MMM d')}`;
}

/** The start line of step 3, for example "Commissions start Mon, Dec 7. Sales this week count." */
export function formatStartLine(startDate: string): string {
  return `Commissions start ${formatDateOnly(startDate, 'EEE, MMM d')}. Sales this week count.`;
}

/** The rules that "Turn on commissions" saves in one upsert, all with the start date. */
export function buildTurnOnRules(rules: PreviewRule[], startDate: string): CommissionRuleInput[] {
  return rules.map((rule) => ({ ...rule, effective_from: startDate }));
}
