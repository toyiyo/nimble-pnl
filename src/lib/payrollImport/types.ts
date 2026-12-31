import type { PayrollProvider } from './providers';

/**
 * The payroll shape that each adapter makes. It holds payroll totals and no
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

export interface PayrollAmounts extends Record<AmountField, number> {
  wages: Partial<Record<WageType, number>>;
}

export interface PayrollDepartment extends PayrollAmounts {
  department: string;
  /**
   * A number for each employee with pay, in the order of the file. The numbers mean
   * nothing outside the file. The server uses them to find the pay of one person,
   * and does not keep them.
   */
  employees: number[];
}

export interface NormalizedPayroll {
  provider: PayrollProvider;
  /** The name of a provider that is not in the list. */
  provider_name?: string;
  /** The id that the source gives. A file has none. */
  source_payroll_id?: string;
  run_type: RunType;
  period_start: string;
  period_end: string;
  check_date: string;
  /** The net pay on paper checks. Omit it when the source does not say. */
  check_amount?: number;
  totals: PayrollAmounts;
  /** An optional split. Each field adds up to `totals`. */
  departments: PayrollDepartment[];
}

/** Messages name a row or a column. They never repeat a cell value. */
export interface PayrollFileResult {
  payrolls: NormalizedPayroll[];
  errors: string[];
  warnings: string[];
}
