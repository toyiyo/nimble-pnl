import { format, parseISO } from 'date-fns';

export type MonthlyEntryStatus = 'due' | 'closed' | 'not_ready';
export type MonthlyRunStatus = 'posted' | 'already_posted' | 'closed' | 'not_ready' | 'failed';

export interface MonthlyEntryRow {
  item_type: 'asset' | 'schedule';
  item_id: string;
  item_name: string;
  entry_month: string;
  amount: number;
  status: MonthlyEntryStatus;
  message: string | null;
}

export interface MonthlyEntryGroup {
  month: string;
  rows: MonthlyEntryRow[];
  total: number;
  due: number;
  closed: number;
  notReady: number;
}

export function groupByMonth(rows: readonly MonthlyEntryRow[]): MonthlyEntryGroup[] {
  const groups = new Map<string, MonthlyEntryRow[]>();
  for (const row of rows) {
    groups.set(row.entry_month, [...(groups.get(row.entry_month) ?? []), row]);
  }
  const count = (list: MonthlyEntryRow[], status: MonthlyEntryStatus) => list.filter((r) => r.status === status).length;
  return [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([month, list]) => ({
      month,
      rows: list,
      total: list.reduce((cents, r) => cents + Math.round(r.amount * 100), 0) / 100,
      due: count(list, 'due'),
      closed: count(list, 'closed'),
      notReady: count(list, 'not_ready'),
    }));
}

/** Count the posted items and name the items that still have no entry. */
export function summarizeRun(rows: readonly { item_name: string; status: string }[]): {
  posted: number;
  notPosted: string[];
} {
  return {
    posted: rows.filter((r) => r.status === 'posted').length,
    notPosted: rows.filter((r) => r.status !== 'posted' && r.status !== 'already_posted').map((r) => r.item_name),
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
