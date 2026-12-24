import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AmortizationDialog } from '@/components/assets/AmortizationDialog';
import type { LedgerAccountOption } from '@/hooks/useLedgerAccountOptions';

const accounts: LedgerAccountOption[] = [
  { id: 'deferred', account_code: '2650', account_name: 'Test Allowance', account_type: 'liability', account_subtype: 'deferred_revenue' },
  { id: 'rent', account_code: '6020', account_name: 'Test Rent', account_type: 'expense', account_subtype: 'rent' },
];

function setup(kind: 'landlord_allowance' | 'loan_costs') {
  const onSave = vi.fn().mockResolvedValue(undefined);
  render(
    <AmortizationDialog open onOpenChange={vi.fn()} kind={kind} accounts={accounts}
      defaultDebitAccountId="deferred" defaultCreditAccountId="rent" onSave={onSave} isSaving={false} />,
  );
  return { onSave, user: userEvent.setup() };
}

describe('AmortizationDialog', () => {
  it('says that the tax preparer decides the treatment of the allowance', () => {
    setup('landlord_allowance');
    expect(screen.getByText(/your tax preparer decides/i)).toBeInTheDocument();
  });

  it('does not show the tax note for loan costs', () => {
    setup('loan_costs');
    expect(screen.queryByText(/your tax preparer decides/i)).not.toBeInTheDocument();
  });

  it('sends the accounts and the months that the user chose', async () => {
    const { onSave, user } = setup('landlord_allowance');
    await user.type(screen.getByLabelText('Name'), 'Allowance');
    await user.type(screen.getByLabelText('Total amount'), '12,000');
    await user.type(screen.getByLabelText('Number of months'), '120');
    const month = screen.getByLabelText('First month');
    await user.clear(month);
    await user.type(month, '2026-01');
    await user.click(screen.getByRole('button', { name: 'Save schedule' }));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'landlord_allowance',
      name: 'Allowance',
      total_amount: 12000,
      months: 120,
      start_month: '2026-01-01',
      debit_account_id: 'deferred',
      credit_account_id: 'rent',
    }));
  });
});
