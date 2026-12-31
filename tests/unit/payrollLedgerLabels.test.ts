import { describe, expect, it } from 'vitest';

import type { PayrollImportRow } from '@/hooks/usePayrollLedger';
import { changeText, clearedState, fieldLabel, formatDay, outdatedText, payrollErrorText } from '@/lib/payrollImport/labels';

const row = (net: [number, number], taxes: [number, number]) => ({
  net_pay: net[0], net_pay_open: net[1], taxes: taxes[0], taxes_open: taxes[1],
  paper_checks: 0, paper_checks_open: 0, deductions: 0, deductions_open: 0,
}) as PayrollImportRow;

describe('payroll ledger labels', () => {
  it('shows a payroll as cleared only when each amount is zero', () => {
    expect(clearedState(row([100, 0], [50, 0]))).toBe('cleared');
    expect(clearedState(row([100, 0], [50, 0.01]))).toBe('open');
    expect(clearedState(row([100, -5], [50, 5]))).toBe('over');
  });

  it('does not say that the bank paid more when a negative payroll waits for a deposit', () => {
    expect(clearedState(row([-80, -80], [-28, -28]))).toBe('refund');
    expect(clearedState(row([-80, 0], [-28, 0]))).toBe('cleared');
  });

  it('keeps the calendar day of a date', () => {
    expect(formatDay('2026-03-01')).toBe('Mar 1, 2026');
    expect(fieldLabel('employer_taxes')).toBe('Employer taxes');
  });

  it('shows a change of an amount, a date and a run type', () => {
    expect(changeText({ department: 'Bar', field: 'overtime', old: 0, new: 5 })).toBe('Bar, Overtime: $0.00 → $5.00');
    expect(changeText({ department: null, field: 'check_date', old: '2026-03-20', new: '2026-03-23' }))
      .toBe('Check date: Mar 20, 2026 → Mar 23, 2026');
    expect(changeText({ department: null, field: 'run_type', old: 'regular', new: 'off_cycle' })).toBe('Run type: Regular → Off-cycle');
    expect(changeText({ department: null, field: 'provider', old: 'ADP', new: 'Blue Harbor Pay' })).toBe('Provider: ADP → Blue Harbor Pay');
    expect(changeText({ department: null, field: 'departments', old: 0, new: 2 })).toBe('Departments: 0 → 2');
  });

  it('gives a clear message for each known error code', () => {
    expect(payrollErrorText({ code: 'LG002', message: 'raw' })).toMatch(/closed month/);
    expect(payrollErrorText({ code: 'LG001', message: 'The match is more than the amount to pay' })).toBe('The match is more than the amount to pay');
    expect(payrollErrorText(null)).toMatch(/Try again/);
  });

  it('names each month with an old month end entry', () => {
    expect(outdatedText(['2026-03', '2026-04'])).toContain('March 2026, April 2026');
  });
});
