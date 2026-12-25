import { format, parseISO } from 'date-fns';

export type MonthlyEntryStatus = 'due' | 'closed' | 'not_ready';

export interface MonthlyEntryRow {
  item_type: 'asset' | 'schedule';
  item_id: string;
  item_name: string;
  entry_month: string;
  amount: number;
  status: MonthlyEntryStatus;
  message: string | null;
}

/** Count the posted items. Name each item that still has no entry, with its reason. */
export function summarizeRun(rows: readonly { item_name: string; status: string; message: string | null }[]): {
  posted: number;
  notPosted: string[];
} {
  return {
    posted: rows.filter((r) => r.status === 'posted').length,
    notPosted: rows
      .filter((r) => r.status !== 'posted' && r.status !== 'already_posted')
      .map((r) => (r.message ? `${r.item_name}: ${r.message}` : r.item_name)),
  };
}

/** Show a DATE such as 2026-01-01 as "Jan 2026". parseISO reads a DATE as local midnight, so the month stays. */
export function formatMonth(date: string): string {
  return format(parseISO(`${date.slice(0, 7)}-01`), 'MMM yyyy');
}

/** Show a DATE such as 2026-01-31 as "Jan 31, 2026". */
export function formatDay(date: string): string {
  return format(parseISO(date), 'MMM d, yyyy');
}

/** The current local month for a month input: "2026-01". */
export function currentMonthInput(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}
