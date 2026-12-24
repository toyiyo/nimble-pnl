import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { LoanPaymentDialog } from '@/components/loans/LoanPaymentDialog';
import type { LoanPaymentCandidate } from '@/hooks/useLoans';

const candidate: LoanPaymentCandidate = {
  loan_id: 'loan-1',
  lender: 'Test Lender',
  transaction_id: 'tx-1',
  payment_date: '2026-04-01',
  description: 'TEST LENDER PAYMENT',
  payment_amount: 1580,
  balance_before: 58000,
  interest: 580,
  principal: 1000,
  unassigned: 0,
  has_fee_account: false,
  has_escrow_account: false,
};

function setup() {
  const onSave = vi.fn().mockResolvedValue(undefined);
  render(<LoanPaymentDialog open onOpenChange={vi.fn()} candidate={candidate} onSave={onSave} isSaving={false} />);
  return { onSave, user: userEvent.setup() };
}

describe('LoanPaymentDialog', () => {
  it('starts with the suggested split', () => {
    setup();
    expect(screen.getByLabelText('Interest')).toHaveValue('580.00');
    expect(screen.getByLabelText('Principal')).toHaveValue('1000.00');
  });

  it('sends the amounts that the user typed from the statement', async () => {
    const { onSave, user } = setup();
    await user.clear(screen.getByLabelText('Interest'));
    await user.type(screen.getByLabelText('Interest'), '581.13');
    expect(screen.getByLabelText('Principal')).toHaveValue('998.87');
    await user.type(screen.getByLabelText('Balance on the statement'), '57001.13');
    await user.click(screen.getByRole('button', { name: 'Post payment' }));
    expect(onSave).toHaveBeenCalledWith({
      loanId: 'loan-1',
      transactionId: 'tx-1',
      interest: 581.13,
      principal: 998.87,
      fees: 0,
      escrow: 0,
      statementBalance: 57001.13,
    });
  });

  it('does not post parts that do not equal the payment', async () => {
    const { user } = setup();
    await user.clear(screen.getByLabelText('Principal'));
    await user.type(screen.getByLabelText('Principal'), '900');
    expect(screen.getByRole('button', { name: 'Post payment' })).toBeDisabled();
    expect(screen.getByRole('alert')).toHaveTextContent('$100.00');
  });
});
