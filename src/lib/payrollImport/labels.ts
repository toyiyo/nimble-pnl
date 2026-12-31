import { format, parseISO } from 'date-fns';

import { PAYABLE_KINDS, type MatchKind, type PayableKind, type PayrollImportResult, type PayrollImportRow } from '@/hooks/usePayrollLedger';
import type { RunType } from './types';
import { formatCurrency } from '@/lib/utils';

export const KIND_LABEL: Record<MatchKind, string> = {
  net_pay: 'Net pay',
  paper_checks: 'Paper checks',
  taxes: 'Payroll taxes',
  deductions: 'Deductions',
  fees: 'Payroll fee',
};

export const RUN_LABEL: Record<RunType, string> = {
  regular: 'Regular',
  off_cycle: 'Off-cycle',
  bonus: 'Bonus',
  correction: 'Correction',
  termination: 'Termination',
};

/** "2026-03" to "March 2026". */
export const formatMonth = (month: string) => format(parseISO(`${month}-01`), 'MMMM yyyy');

export function outdatedText(months: string[]): string {
  return `The payrolls changed after the month end entry of ${months.map(formatMonth).join(', ')}. Check that entry again.`;
}

export const formatDay = (day: string) => format(parseISO(day), 'MMM d, yyyy');

export function fieldLabel(field: string): string {
  const text = field.replace(/_/g, ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function openAmounts(row: PayrollImportRow): { kind: PayableKind; amount: number; open: number }[] {
  return PAYABLE_KINDS.map((kind) => ({ kind, amount: row[kind], open: row[`${kind}_open`] }));
}

/**
 * `cleared`: each open amount is zero. `over`: the bank paid more than the
 * payroll. `refund`: a negative payroll waits for a deposit. `open`: the rest.
 */
export function clearedState(row: PayrollImportRow): 'open' | 'over' | 'refund' | 'cleared' {
  const waiting = openAmounts(row).filter(({ open }) => open !== 0);
  if (waiting.length === 0) return 'cleared';
  if (waiting.some(({ amount, open }) => amount >= 0 && open < 0)) return 'over';
  return waiting.every(({ amount, open }) => amount < 0 && open < 0) ? 'refund' : 'open';
}

/** One line of the preview of a change. A date, a run type and a provider are text. */
export function changeText({ department, field, old, new: next }: PayrollImportResult['changes'][number]): string {
  const show = (value: number | string) => {
    if (field === 'departments' || field === 'provider') return `${value}`;
    if (typeof value === 'number') return formatCurrency(value);
    return field === 'run_type' ? RUN_LABEL[value as RunType] : formatDay(value);
  };
  return `${department ? `${department}, ` : ''}${fieldLabel(field)}: ${show(old)} → ${show(next)}`;
}

const ERROR_TEXT: Record<string, string> = {
  LG002: 'This date is in a closed month. Open the month first.',
  LG007: 'A payroll account is missing. Select "Set up accounts". For tips, set the tips payable account.',
  '42501': 'You do not have access to change the books.',
};

export function payrollErrorText(error: unknown): string {
  const { code, message } = (error ?? {}) as { code?: string; message?: string };
  return (code && ERROR_TEXT[code]) || message || 'The request did not work. Try again.';
}
