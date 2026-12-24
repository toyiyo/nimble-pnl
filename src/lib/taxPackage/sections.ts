/**
 * The columns of each section. The page, the Excel file and the PDF file use
 * this one list, so they show the same values. No code here adds up lines.
 */
import type { ReportRow, TaxPackageHeader, TaxSectionKey } from './types';

export type CellValue = string | number | null;

export interface ReportColumn {
  key: string;
  header: string;
  kind: 'text' | 'money' | 'number';
  /** Use this when the cell is not the plain value of `key`. */
  value?: (row: ReportRow) => CellValue;
}

export interface TaxSection {
  key: TaxSectionKey;
  title: string;
  /** Excel permits 31 characters. */
  sheetName: string;
  columns: readonly ReportColumn[];
  /** The PDF names the section but does not have its lines. */
  excelOnly?: boolean;
}

const text = (key: string, header: string, value?: ReportColumn['value']): ReportColumn => ({ key, header, kind: 'text', value });
const money = (key: string, header: string, value?: ReportColumn['value']): ReportColumn => ({ key, header, kind: 'money', value });

/** net_sales -> "Net sales" */
export function labelOf(key: unknown): string {
  if (key === 'cogs') return 'Cost of goods sold';
  const words = String(key ?? '').replace(/_/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const LINE_LABELS: Record<string, string> = {
  tax_returned: 'Tax returned to customers',
  other_changes: 'Other changes, for example a refund from the state',
  opening_tax_owed: 'Tax owed at the start',
  closing_tax_owed: 'Tax owed at the end',
  tax_register_less_ledger: 'Register tax less ledger tax',
  tax_collected_less_paid: 'Tax collected less tax paid',
};

// The register and the ledger both have tax_collected. In the ledger it is a net amount.
const lineName = (row: ReportRow) => row.side === 'ledger' && row.line_key === 'tax_collected' ? 'Net tax collected'
  : String(row.account_name || LINE_LABELS[String(row.line_key)] || labelOf(row.line_key));
const accountColumns = [text('account_code', 'Code'), text('account_name', 'Account')];
const typeColumn = text('account_type', 'Type', (row) => labelOf(row.account_type));
const statementColumns = [
  text('section', 'Section', (row) => labelOf(row.section)),
  text('account_code', 'Code'),
  text('account_name', 'Line', lineName),
  money('amount', 'Amount'),
];

export const TAX_PACKAGE_SECTIONS: readonly TaxSection[] = [
  {
    key: 'adjusted_trial_balance', title: 'Adjusted trial balance', sheetName: 'Adjusted trial balance',
    columns: [
      ...accountColumns, typeColumn,
      money('before_debit', 'Before: debit'), money('before_credit', 'Before: credit'),
      money('adjustment_debit', 'Adjustments: debit'), money('adjustment_credit', 'Adjustments: credit'),
      money('after_debit', 'After: debit'), money('after_credit', 'After: credit'),
    ],
  },
  {
    key: 'trial_balance', title: 'Trial balance', sheetName: 'Trial balance',
    columns: [...accountColumns, typeColumn, money('debit_balance', 'Debit'), money('credit_balance', 'Credit')],
  },
  { key: 'income_statement', title: 'Income statement', sheetName: 'Income statement', columns: statementColumns },
  { key: 'balance_sheet', title: 'Balance sheet', sheetName: 'Balance sheet', columns: statementColumns },
  { key: 'cash_flow', title: 'Cash flow statement', sheetName: 'Cash flow', columns: statementColumns },
  {
    key: 'general_ledger', title: 'General ledger', sheetName: 'General ledger', excelOnly: true,
    columns: [
      ...accountColumns, text('entry_date', 'Date'), text('entry_number', 'Entry'), text('description', 'Description'),
      money('debit', 'Debit'), money('credit', 'Credit'), money('running_balance', 'Balance'),
      text('entry_kind', 'Kind', (row) => labelOf(row.entry_kind)), text('entry_source', 'Source', (row) => labelOf(row.entry_source)),
    ],
  },
  {
    key: 'sales_tax', title: 'Sales tax worksheet', sheetName: 'Sales tax',
    columns: [
      text('side', 'Side', (row) => labelOf(row.side)),
      text('line_key', 'Line', lineName),
      text('pos_system', 'POS', (row) => (row.side === 'register' ? labelOf(row.pos_system) || 'All' : '')),
      money('amount', 'Amount', (row) => (row.is_available ? (row.amount as number) : 'Not available')),
      text('note', 'Note'),
    ],
  },
  {
    key: 'tax_lines', title: 'Tax lines', sheetName: 'Tax lines',
    columns: [
      text('tax_form', 'Form'), text('tax_line', 'Tax line', (row) => String(row.tax_line || 'No tax line')), ...accountColumns, typeColumn,
      money('debit_balance', 'Debit'), money('credit_balance', 'Credit'), text('note', 'Note'),
    ],
  },
  {
    key: 'equipment', title: 'Equipment and depreciation', sheetName: 'Equipment',
    columns: [
      text('asset_name', 'Equipment'), text('category', 'Category'), text('serial_number', 'Serial number'),
      text('purchase_date', 'Bought on'), text('disposal_date', 'Disposed on'),
      { key: 'useful_life_months', header: 'Life in months', kind: 'number' },
      money('purchase_cost', 'Cost'), money('depreciation_in_period', 'Depreciation in the period'),
      money('accumulated_depreciation', 'Depreciation to date'), money('net_book_value', 'Book value'),
    ],
  },
  {
    key: 'loans', title: 'Loan balances', sheetName: 'Loan balances',
    columns: [
      text('line_type', 'Row', (row) => labelOf(row.line_type)),
      text('lender', 'Lender'), text('account_name', 'Account'), text('start_date', 'Start date'),
      { key: 'annual_rate_pct', header: 'Rate %', kind: 'number' },
      money('start_balance', 'Balance at the start'), money('borrowed', 'Borrowed'), money('principal_paid', 'Principal paid'),
      money('interest_paid', 'Interest paid'), money('end_balance', 'Balance at the end'),
      money('ledger_balance', 'Ledger balance'), money('difference', 'Difference'),
    ],
  },
  {
    key: 'bank_reconciliations', title: 'Bank reconciliation reports', sheetName: 'Bank reconciliations',
    columns: [
      text('line_type', 'Row', (row) => labelOf(row.line_type)),
      text('account_name', 'Account'), text('bank', 'Bank'), text('statement_date', 'Statement date'),
      money('start_balance', 'Start balance'), money('cleared_total', 'Cleared'), money('end_balance', 'Statement balance'),
      money('uncleared_total', 'Open items'), money('ledger_balance', 'Ledger balance'),
      { key: 'changes_after', header: 'Changes after the report', kind: 'number' },
      text('entry_date', 'Entry date'), text('note', 'Description'),
    ],
  },
];

export function taxSection(key: TaxSectionKey): TaxSection {
  return TAX_PACKAGE_SECTIONS.find((section) => section.key === key)!;
}

export const NOT_OVER_WARNING = 'Warning: this period is not over. The amounts can change.';

export function monthSummary(months: { month: string; is_closed: boolean }[]): string {
  const open = months.filter((month) => !month.is_closed).map((month) => month.month);
  return `Closed months: ${months.length - open.length} of ${months.length}.${open.length ? ` Open: ${open.join(', ')}` : ''}`;
}

export const isTotalRow = (row: ReportRow) => row.line_type === 'total';

/**
 * A spreadsheet runs a text that starts with one of these characters as a
 * formula, for example after a save as CSV. Some programs delete the white space
 * in front of it first. The quote stops that.
 */
export function safeText(value: string): string {
  return /^(?:[\t\r]|\s*[=+\-@])/.test(value) ? `'${value}` : value;
}

/** The value of one cell. A text is safe for a spreadsheet. A number stays a number. */
export function cellValue(row: ReportRow, column: ReportColumn): CellValue {
  const value = column.value ? column.value(row) : row[column.key];
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') return value;
  return safeText(String(value));
}

const MONEY = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const COUNT = new Intl.NumberFormat('en-US');
export const formatCount = (value: number) => COUNT.format(value);

/** The text of one cell, for the page and the PDF. */
export function cellText(row: ReportRow, column: ReportColumn): string {
  const value = column.value ? column.value(row) : row[column.key];
  if (value === null || value === undefined) return '';
  return typeof value === 'number' && column.kind === 'money' ? MONEY.format(value) : String(value);
}

/** The policy of tax_package_pages refuses the hidden sections, so show why. */
export function visibleManifest(header: TaxPackageHeader, hidden: readonly TaxSectionKey[]): TaxPackageHeader['manifest'] {
  return header.manifest.map((entry) => (hidden.includes(entry.section)
    ? { ...entry, status: 'not_available', reason: `You cannot view the ${entry.section === 'equipment' ? 'equipment' : 'transactions'}`, page_count: 0, row_count: 0 }
    : entry));
}
