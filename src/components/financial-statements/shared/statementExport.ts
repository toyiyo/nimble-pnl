import Papa from 'papaparse';

import type { GeneralLedgerRow, StatementLine } from '../../../../supabase/functions/_shared/accounting/ledgerReports';

const money = (n: number) => Number(n).toFixed(2);
/** A spreadsheet runs a cell that starts with one of these characters as a formula. */
export const csvText = (s: string | null) => (s && /^[=+\-@\t\r]/.test(s) ? `'${s}` : s ?? '');

export function statementCsv(title: string, period: string, lines: StatementLine[]): string {
  return Papa.unparse([
    [title],
    [period],
    ['Code', 'Name', 'Amount'],
    ...lines.map((l) => [csvText(l.account_code), csvText(l.account_name), money(l.amount)]),
  ]);
}

export function generalLedgerCsv(rows: GeneralLedgerRow[]): string {
  return Papa.unparse([
    ['Account code', 'Account', 'Date', 'Entry', 'Description', 'Source', 'Debit', 'Credit', 'Balance'],
    ...rows.map((r) => [
      csvText(r.account_code), csvText(r.account_name), r.entry_date, csvText(r.entry_number), csvText(r.description),
      csvText(r.reference_type), money(r.debit), money(r.credit), money(r.running_balance),
    ]),
  ]);
}

export function downloadCsv(csv: string, filename: string): void {
  const url = URL.createObjectURL(new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `${filename}.csv`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}
