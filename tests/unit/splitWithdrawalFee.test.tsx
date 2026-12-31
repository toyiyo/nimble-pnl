import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { SplitWithdrawalForm } from '@/components/payroll-ledger/SplitWithdrawalForm';
import type { PayrollImportRow } from '@/hooks/usePayrollLedger';

const payroll = (id: string, check_date: string) => ({
  id, provider: 'toast', provider_name: null, run_type: 'regular', check_date, period_start: check_date, period_end: check_date,
  net_pay: 800, net_pay_open: 800, taxes: 0, taxes_open: 0, paper_checks: 0, paper_checks_open: 0, deductions: 0, deductions_open: 0,
  matches: [],
}) as PayrollImportRow;
const line = { bank_transaction_id: 'line', entry_day: '2026-03-19', description: 'TEST', amount: 849, is_deposit: false, kinds: null };

describe('SplitWithdrawalForm', () => {
  it('puts the fee on the payroll that the line pays, not on the payroll of the dialog', () => {
    const onMatch = vi.fn();
    render(<SplitWithdrawalForm line={line} payrolls={[payroll('a', '2026-03-20'), payroll('b', '2026-03-27')]} isPending={false} onMatch={onMatch} />);
    fireEvent.change(screen.getByLabelText(/Payroll fee/), { target: { value: '849' } });
    expect(screen.getByText('A line with only a fee needs a category on the Banking page.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Match the split' })).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/Net pay, check date Mar 27, 2026/), { target: { value: '800' } });
    fireEvent.change(screen.getByLabelText(/Payroll fee/), { target: { value: '49' } });
    fireEvent.click(screen.getByRole('button', { name: 'Match the split' }));
    expect(onMatch).toHaveBeenCalledWith([
      { payroll_import_id: 'b', kind: 'net_pay', amount: 800 }, { payroll_import_id: 'b', kind: 'fees', amount: 49 },
    ]);
  });
});
