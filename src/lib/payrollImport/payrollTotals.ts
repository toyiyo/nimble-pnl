import { emptyCents, netPayDifference, toAmounts, toCents } from './amounts';
import { providerError, providerFields, providerLabel, type ProviderChoice } from './providers';
import type { NormalizedPayroll } from './types';

/**
 * The totals of a processed payroll. Each provider reports them. The field names
 * come from the API of Gusto. Amounts are text in dollars. A person types them.
 */
export const PAYROLL_TOTALS = [
  { field: 'gross_pay', label: 'Gross pay, with paycheck tips', required: true },
  { field: 'employee_paycheck_tips', label: 'Paycheck tips', required: false },
  { field: 'employee_cash_tips', label: 'Cash tips', required: false },
  { field: 'employee_commissions', label: 'Commissions, in gross pay', required: false },
  { field: 'employee_bonuses', label: 'Bonuses, in gross pay', required: false },
  { field: 'employee_taxes', label: 'Employee taxes', required: true },
  { field: 'employer_taxes', label: 'Employer taxes', required: true },
  { field: 'reimbursements', label: 'Reimbursements', required: false },
  { field: 'benefits', label: 'Benefits that the company pays', required: false },
  { field: 'other_deductions', label: 'Employee deductions', required: false },
  { field: 'net_pay', label: 'Net pay', required: true },
  { field: 'check_amount', label: 'Net pay on paper checks', required: false },
  { field: 'net_pay_debit', label: 'Net pay debit on the bank account', required: false },
  { field: 'tax_debit', label: 'Tax debit on the bank account', required: false },
] as const;
export type PayrollTotalField = (typeof PAYROLL_TOTALS)[number]['field'];

export interface PayrollTotalsInput extends ProviderChoice {
  /** Gusto gives a UUID. A different provider gives a run number. */
  payroll_id?: string;
  off_cycle: boolean;
  check_date: string;
  pay_period: { start_date: string; end_date: string };
  totals: Partial<Record<PayrollTotalField, string>>;
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/** A short text with a number. The server uses the same rule. */
const RUN_ID = /^(?=.*\d)[a-z0-9][a-z0-9 ._/#:-]{0,63}$/i;
const TAX_NUMBER = /\d{3}[^a-z0-9]+\d{2}[^a-z0-9]+\d{4}|^\d{9}$/i;

const isPayrollId = (id: string, { provider }: ProviderChoice) =>
  (provider === 'gusto' ? UUID.test(id) : RUN_ID.test(id) && !TAX_NUMBER.test(id));

const dollars = (cents: number) => (cents / 100).toFixed(2);

/** The provider calculates the taxes. This function only checks that the totals agree. */
export function fromPayrollTotals(source: PayrollTotalsInput): { payroll: NormalizedPayroll | null; errors: string[] } {
  const errors: string[] = [];
  const wrongProvider = providerError(source);
  if (wrongProvider) errors.push(wrongProvider);
  const { start_date: start, end_date: end } = source.pay_period;
  if (!start || !end || start > end) errors.push('The pay period is not correct.');
  if (!source.check_date) errors.push('The check date is missing.');
  const payrollId = source.payroll_id?.trim() ?? '';
  if (payrollId && !isPayrollId(payrollId, source)) errors.push(`The ${[providerLabel(source), 'payroll id'].filter(Boolean).join(' ')} is not correct.`);

  const amount = {} as Record<PayrollTotalField, number>;
  for (const { field, label, required } of PAYROLL_TOTALS) {
    const text = source.totals[field] ?? '';
    const cents = toCents(text);
    if (required && text.trim() === '') errors.push(`"${label}" is missing.`);
    else if (cents === null) errors.push(`"${label}" is not an amount.`);
    amount[field] = cents ?? 0;
  }
  if (errors.length > 0) return { payroll: null, errors };

  const isGiven = (field: PayrollTotalField) => (source.totals[field] ?? '').trim() !== '';
  const cents = {
    ...emptyCents(),
    regular: amount.gross_pay - amount.employee_paycheck_tips - amount.employee_commissions - amount.employee_bonuses,
    commission: amount.employee_commissions,
    bonus: amount.employee_bonuses,
    paycheck_tips: amount.employee_paycheck_tips,
    cash_tips: amount.employee_cash_tips,
    employer_taxes: amount.employer_taxes,
    employee_taxes: amount.employee_taxes,
    employer_contributions: amount.benefits,
    deductions: amount.other_deductions,
    reimbursements: amount.reimbursements,
    net_pay: amount.net_pay,
  };

  const net = netPayDifference(cents);
  if (net !== 0) errors.push(`The net pay does not agree with the other amounts. The difference is ${dollars(net)}.`);
  const debit = amount.net_pay_debit + amount.check_amount - amount.net_pay;
  if (isGiven('net_pay_debit') && debit !== 0) {
    errors.push(`The net pay debit and the paper checks do not add up to the net pay. The difference is ${dollars(debit)}.`);
  }
  const tax = amount.tax_debit - amount.employee_taxes - amount.employer_taxes;
  if (isGiven('tax_debit') && tax !== 0) {
    errors.push(`The tax debit does not agree with the taxes. The difference is ${dollars(tax)}.`);
  }
  if (errors.length > 0) return { payroll: null, errors };

  return {
    errors,
    payroll: {
      ...providerFields(source),
      ...(payrollId ? { source_payroll_id: payrollId } : {}),
      run_type: source.off_cycle ? 'off_cycle' : 'regular',
      period_start: start,
      period_end: end,
      check_date: source.check_date,
      // An empty field must not delete the amount that the books have.
      ...(isGiven('check_amount') ? { check_amount: amount.check_amount / 100 } : {}),
      totals: toAmounts(cents),
      departments: [],
    },
  };
}
