/**
 * The payroll shape that each adapter makes. It holds department totals and no
 * data about a person. The server refuses all other keys (`normalize_payroll`).
 * Amounts are in dollars with two decimals.
 */
export const WAGE_TYPES = [
  'regular', 'overtime', 'double_overtime', 'salary', 'pto', 'sick', 'holiday', 'bonus', 'commission', 'correction',
  'other',
] as const;
export type WageType = (typeof WAGE_TYPES)[number];

export const AMOUNT_FIELDS = [
  'paycheck_tips', 'cash_tips', 'employer_taxes', 'employee_taxes', 'employer_contributions', 'deductions',
  'reimbursements', 'net_pay',
] as const;
export type AmountField = (typeof AMOUNT_FIELDS)[number];

export type RunType = 'regular' | 'off_cycle' | 'bonus' | 'correction' | 'termination';

export interface PayrollDepartment extends Record<AmountField, number> {
  department: string;
  wages: Partial<Record<WageType, number>>;
}

export interface NormalizedPayroll {
  provider: 'gusto';
  run_type: RunType;
  period_start: string;
  period_end: string;
  check_date: string;
  departments: PayrollDepartment[];
}

/** Messages name a row or a column. They never repeat a cell value. */
export interface PayrollFileResult {
  payrolls: NormalizedPayroll[];
  errors: string[];
  warnings: string[];
}
