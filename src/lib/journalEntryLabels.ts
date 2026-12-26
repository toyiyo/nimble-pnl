import type { JournalEntry } from '@/hooks/useJournalEntries';
import { formatCents } from '@/lib/journalEntryDraft';
import { csvSafeCell } from '@/utils/csvExport';

const TYPE_LABELS: Record<string, string> = {
  manual_entry: 'Manual',
  auto_reversal: 'Automatic reversal',
  recurring_entry: 'Recurring',
  opening_balance: 'Opening balances',
  bank_transaction: 'Bank transaction',
  bank_transfer: 'Bank transfer',
  asset_depreciation: 'Depreciation',
  amortization: 'Amortization',
  pos_sales_day: 'Daily sales',
  payroll: 'Payroll',
};

const EVENT_LABELS: Record<string, string> = {
  posted: 'Posted',
  reversed: 'Reversed',
  categorized: 'Categorized',
  closed: 'Closed the month',
  reopened: 'Reopened the month',
  period_changed: 'Changed the dates of a closed month',
  approved: 'Approved a recurring entry',
  skipped: 'Skipped a recurring entry',
  recurring_saved: 'Saved a recurring entry',
  boundary_deleted: 'Replaced the old opening balance',
};

/** `some_type` becomes "Some type" when the type has no label. */
const fromKey = (key: string) => {
  const words = key.replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
};

export const entryTypeLabel = (type: string | null): string => (type ? TYPE_LABELS[type] ?? fromKey(type) : 'Other');
export const historyEventLabel = (event: string): string => EVENT_LABELS[event] ?? fromKey(event);

export function entryStatus(entry: Pick<JournalEntry, 'reversed_by_entry_id' | 'reverses_entry_id'>): 'Active' | 'Reversed' | 'Reversal' {
  if (entry.reverses_entry_id) return 'Reversal';
  return entry.reversed_by_entry_id ? 'Reversed' : 'Active';
}

export const EXPORT_HEADERS = ['Date', 'Entry', 'Type', 'Status', 'Memo', 'Account', 'Account name', 'Debit', 'Credit', 'Note'];

/** One CSV row for each line. Each text cell is safe from formulas. */
export function exportRows(entries: JournalEntry[]): Record<string, string | number>[] {
  return entries.flatMap((entry) =>
    entry.lines.map((line) => ({
      Date: entry.entry_date,
      Entry: csvSafeCell(entry.entry_number),
      Type: entryTypeLabel(entry.reference_type),
      Status: entryStatus(entry),
      Memo: csvSafeCell(entry.description),
      Account: csvSafeCell(line.account?.account_code),
      'Account name': csvSafeCell(line.account?.account_name),
      Debit: Number(line.debit_amount).toFixed(2),
      Credit: Number(line.credit_amount).toFixed(2),
      Note: csvSafeCell(line.description),
    })),
  );
}

type Values = Record<string, unknown>;
const asValues = (value: unknown): Values => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Values) : {});

const dollars = (value: unknown) => formatCents(Math.round(Number(value ?? 0) * 100));

function lineTexts(lines: unknown, names: ReadonlyMap<string, string>): string[] {
  if (!Array.isArray(lines)) return [];
  return lines.map((item) => {
    const line = asValues(item);
    const side = Number(line.debit ?? 0) > 0 ? `debit ${dollars(line.debit)}` : `credit ${dollars(line.credit)}`;
    return `${names.get(String(line.account_id)) ?? 'Other account'}: ${side}`;
  });
}

const FIELD_LABELS: Record<string, string> = {
  memo: 'Memo', frequency: 'Frequency', start_date: 'First date', end_date: 'Last date', auto_post: 'Automatic posting', is_active: 'Active',
};

const show = (value: unknown): string => {
  if (value === null || value === undefined || value === '') return 'none';
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  return String(value);
};

function categoryText(values: Values, names: ReadonlyMap<string, string>): string {
  if (values.is_split) return 'split';
  if (values.is_transfer) return 'transfer';
  return values.category_id ? names.get(String(values.category_id)) ?? 'other account' : 'none';
}

/** The old value and the new value of a history row, one text for each change. */
export function historyChange(
  row: { event_type: string; old_values: unknown; new_values: unknown },
  names: ReadonlyMap<string, string>,
): string[] {
  const before = asValues(row.old_values);
  const after = asValues(row.new_values);
  switch (row.event_type) {
    case 'posted':
      return [`Date ${show(after.entry_date)}`, ...lineTexts(after.lines, names)];
    case 'reversed':
      return [`Reversal date ${show(after.entry_date)}`];
    case 'categorized':
      return [`Category: ${categoryText(before, names)} → ${categoryText(after, names)}`];
    case 'closed':
    case 'reopened':
    case 'period_changed': {
      const period = row.new_values ? after : before;
      return [`${show(period.period_start)} to ${show(period.period_end)}`];
    }
    case 'approved':
      return [
        ...(before.entry_date === after.entry_date ? [] : [`Date: ${show(before.entry_date)} → ${show(after.entry_date)}`]),
        ...lineTexts(after.lines, names),
      ];
    case 'recurring_saved': {
      const isNew = !row.old_values;
      const fields = Object.keys(FIELD_LABELS)
        .filter((key) => isNew || before[key] !== after[key])
        .map((key) => `${FIELD_LABELS[key]}: ${isNew ? '' : `${show(before[key])} → `}${show(after[key])}`);
      const linesChanged = JSON.stringify(before.lines) !== JSON.stringify(after.lines);
      return linesChanged ? [...fields, ...lineTexts(after.lines, names)] : fields;
    }
    case 'boundary_deleted':
      return [`Old opening balance: ${dollars(before.opening_balance)}`];
    default:
      return [];
  }
}
