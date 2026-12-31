import { describe, expect, it } from 'vitest';

import { fromPayrollTotals, type PayrollTotalsInput } from '@/lib/payrollImport/payrollTotals';

type GustoPayroll = Omit<PayrollTotalsInput, 'provider' | 'provider_name' | 'payroll_id'> & { payroll_uuid?: string };
const fromGustoTotals = ({ payroll_uuid, ...rest }: GustoPayroll) =>
  fromPayrollTotals({ ...rest, provider: 'gusto', payroll_id: payroll_uuid });

// Invented amounts.
const SOURCE: GustoPayroll = {
  payroll_uuid: '87000000-0000-0000-0000-0000000000f1',
  off_cycle: false,
  check_date: '2026-03-20',
  pay_period: { start_date: '2026-03-02', end_date: '2026-03-15' },
  totals: {
    gross_pay: '1,900.00', employee_paycheck_tips: '300.00', employee_cash_tips: '40.00', employee_bonuses: '100.00',
    employee_taxes: '350.00', employer_taxes: '150.00', net_pay: '1550.00', net_pay_debit: '1350.00',
    check_amount: '200.00', tax_debit: '500.00',
  },
};
const change = (totals: GustoPayroll['totals']): GustoPayroll => ({ ...SOURCE, totals: { ...SOURCE.totals, ...totals } });

describe('fromGustoTotals', () => {
  it('takes the tips out of the wages and keeps the paper checks', () => {
    const { payroll, errors } = fromGustoTotals(SOURCE);
    expect(errors).toEqual([]);
    expect(payroll).toEqual({
      provider: 'gusto', source_payroll_id: SOURCE.payroll_uuid, run_type: 'regular',
      period_start: '2026-03-02', period_end: '2026-03-15', check_date: '2026-03-20', check_amount: 200,
      totals: {
        wages: { regular: 1500, bonus: 100 }, paycheck_tips: 300, cash_tips: 40, employer_taxes: 150,
        employee_taxes: 350, employer_contributions: 0, deductions: 0, reimbursements: 0, net_pay: 1550,
      },
      departments: [],
    });
  });

  it('gives deductions, benefits and reimbursements their own amounts', () => {
    const { payroll } = fromGustoTotals(change({
      other_deductions: '50', benefits: '75', reimbursements: '20', net_pay: '1520', net_pay_debit: '1320',
    }));
    expect(payroll?.totals).toMatchObject({ deductions: 50, employer_contributions: 75, reimbursements: 20, net_pay: 1520 });
    expect(payroll?.totals.wages).toEqual({ regular: 1500, bonus: 100 });
  });

  it('shows the difference when the totals do not agree', () => {
    expect(fromGustoTotals(change({ net_pay: '1549.00', net_pay_debit: '1349.00' })).errors)
      .toEqual(['The net pay does not agree with the other amounts. The difference is -1.00.']);
    expect(fromGustoTotals(change({ net_pay_debit: '1360.00' })).errors)
      .toEqual(['The net pay debit and the paper checks do not add up to the net pay. The difference is 10.00.']);
    expect(fromGustoTotals(change({ tax_debit: '499.50' })).errors)
      .toEqual(['The tax debit does not agree with the taxes. The difference is -0.50.']);
  });

  it('names each missing or incorrect value', () => {
    const { payroll, errors } = fromGustoTotals({
      off_cycle: true, check_date: '', pay_period: { start_date: '2026-03-15', end_date: '2026-03-02' },
      totals: { gross_pay: 'abc', employee_taxes: '1', employer_taxes: '1' },
    });
    expect(payroll).toBeNull();
    expect(errors).toEqual([
      'The pay period is not correct.', 'The check date is missing.',
      '"Gross pay, with paycheck tips" is not an amount.', '"Net pay" is missing.',
    ]);
  });

  it('accepts an off-cycle payroll with all totals zero', () => {
    const { payroll } = fromGustoTotals({
      ...SOURCE, off_cycle: true, totals: { gross_pay: '0', employee_taxes: '0', employer_taxes: '0', net_pay: '0' },
    });
    expect(payroll).toMatchObject({ run_type: 'off_cycle', totals: { wages: {}, net_pay: 0 } });
  });

  it('omits the paper checks when the field is empty', () => {
    const { payroll } = fromGustoTotals(change({ check_amount: '', net_pay_debit: '' }));
    expect(payroll).not.toBeNull();
    expect(payroll).not.toHaveProperty('check_amount');
  });

  it('checks the payroll id, and an empty id is no id', () => {
    expect(fromGustoTotals({ ...SOURCE, payroll_uuid: 'abc' }).errors).toEqual(['The Gusto payroll id is not correct.']);
    expect(fromGustoTotals({ ...SOURCE, payroll_uuid: ' ' }).payroll).not.toHaveProperty('source_payroll_id');
  });
});
