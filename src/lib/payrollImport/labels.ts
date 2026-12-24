import { format, parseISO } from 'date-fns';

import type { PayableKind, PayrollImportRow } from '@/hooks/usePayrollLedger';
import type { RunType } from './types';

export const KIND_LABEL: Record<PayableKind, string> = {
  net_pay: 'Net pay',
  taxes: 'Payroll taxes',
  deductions: 'Deductions',
};

export const RUN_LABEL: Record<RunType, string> = {
  regular: 'Regular',
  off_cycle: 'Off-cycle',
  bonus: 'Bonus',
  correction: 'Correction',
  termination: 'Termination',
};

export const formatDay = (day: string) => format(parseISO(day), 'MMM d, yyyy');

export function fieldLabel(field: string): string {
  const text = field.replace(/_/g, ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function openAmounts(row: PayrollImportRow): { kind: PayableKind; amount: number }[] {
  return [
    { kind: 'net_pay', amount: row.net_pay_open },
    { kind: 'taxes', amount: row.taxes_open },
    { kind: 'deductions', amount: row.deductions_open },
  ];
}

/** `open` has money to match, `over` has a bank amount above the payroll, `cleared` is zero. */
export function clearedState(row: PayrollImportRow): 'open' | 'over' | 'cleared' {
  const amounts = openAmounts(row).map(({ amount }) => amount);
  if (amounts.some((amount) => amount < 0)) return 'over';
  return amounts.some((amount) => amount > 0) ? 'open' : 'cleared';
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
