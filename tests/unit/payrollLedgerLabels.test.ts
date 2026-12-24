import { describe, expect, it } from 'vitest';

import type { PayrollImportRow } from '@/hooks/usePayrollLedger';
import { clearedState, fieldLabel, formatDay, payrollErrorText } from '@/lib/payrollImport/labels';

const row = (net: number, taxes: number, deductions: number) =>
  ({ net_pay_open: net, taxes_open: taxes, deductions_open: deductions }) as PayrollImportRow;

describe('payroll ledger labels', () => {
  it('shows a payroll as cleared only when each amount is zero', () => {
    expect(clearedState(row(0, 0, 0))).toBe('cleared');
    expect(clearedState(row(0, 0.01, 0))).toBe('open');
    expect(clearedState(row(-5, 5, 0))).toBe('over');
  });

  it('keeps the calendar day of a date', () => {
    expect(formatDay('2026-03-01')).toBe('Mar 1, 2026');
    expect(fieldLabel('employer_taxes')).toBe('Employer taxes');
  });

  it('gives a clear message for each known error code', () => {
    expect(payrollErrorText({ code: 'LG002', message: 'raw' })).toMatch(/closed month/);
    expect(payrollErrorText({ code: 'LG001', message: 'The match is more than the amount to pay' })).toBe('The match is more than the amount to pay');
    expect(payrollErrorText(null)).toMatch(/Try again/);
  });
});
