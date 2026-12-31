import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import Loans from '@/pages/Loans';
import { suggestLoanAccounts } from '@/lib/loanStart';
import type { LedgerAccountOption } from '@/hooks/useLedgerAccountOptions';
import { renderWithRouter } from '../helpers/renderWithRouter';

const state = vi.hoisted(() => ({ loans: [] as unknown[], candidates: [] as unknown[], role: 'owner', line: undefined as unknown, lineError: null as Error | null, loansError: null as Error | null }));
const ACCOUNTS = vi.hoisted(() => [
  { id: 'a1', account_code: '2040', account_name: 'Current Debt', account_type: 'liability', account_subtype: 'loan' },
  { id: 'a2', account_code: '2500', account_name: 'Notes Payable', account_type: 'liability', account_subtype: 'loan' },
  { id: 'a3', account_code: '8000', account_name: 'Interest Expense', account_type: 'expense', account_subtype: 'other_expenses' },
]);

vi.mock('@/contexts/RestaurantContext', () => ({
  useRestaurantContext: () => ({
    loading: false, restaurants: [],
    selectedRestaurant: {
      restaurant_id: 'r1', role: state.role, roleRecord: null,
      restaurant: { id: 'r1', name: 'Test Noodle Bar', subscription_tier: 'pro', subscription_status: 'active' },
    },
  }),
}));
vi.mock('@/hooks/useLedgerAccountOptions', async (original) => ({
  ...(await original<typeof import('@/hooks/useLedgerAccountOptions')>()),
  useLedgerAccountOptions: () => ({ accounts: ACCOUNTS, isLoading: false, error: null, accountForRole: () => undefined }),
}));
vi.mock('@/hooks/useAssetLedger', () => ({ useAssetLedgerStatus: () => ({ data: [], isLoading: false, error: null }) }));
vi.mock('@/hooks/useLoans', () => {
  const mutation = { mutateAsync: vi.fn(), isPending: false };
  return {
    useLoans: () => ({
      loans: state.loans, candidates: state.candidates, isLoading: false, isRefreshingCandidates: false, error: state.loansError,
      saveLoan: mutation, recordDraw: mutation, recordPayment: mutation, undoActivity: mutation,
    }),
    useLoanBankLine: (_: string, id: string | null) => ({ data: id ? state.line : undefined, error: state.lineError, isLoading: false }),
  };
});

const show = (url: string) => renderWithRouter(
  <QueryClientProvider client={new QueryClient()}><Loans /></QueryClientProvider>, { url },
);
const LOAN = {
  loan_id: 'l1', lender: 'Test Lender', principal_balance: 9000, annual_rate_pct: 6, start_date: '2026-01-01', status: 'active',
  interest_paid: 0, loans_on_account: 1, ledger_balance: 9000, statement_difference: null,
};
const CANDIDATE = {
  loan_id: 'l1', lender: 'Test Lender', transaction_id: 't1', payment_date: '2026-02-01', description: 'TEST LENDER',
  payment_amount: 1600, balance_before: 9000, interest: 45, principal: 1555, unassigned: 0,
  interest_from: '2026-01-01', interest_months: 1, has_fee_account: false, has_escrow_account: false,
};

beforeEach(() => {
  state.loans = [];
  state.candidates = [];
  state.role = 'owner';
  state.line = { lender: 'Test Lender', payment: 1600, bankText: '' };
  state.lineError = null;
  state.loansError = null;
});

describe('Loans', () => {
  it('says what to do first when there is no loan', () => {
    show('/loans');
    expect(screen.getByRole('heading', { name: 'Loans', level: 1 })).toBeInTheDocument();
    expect(screen.getByText(/First, select Add loan/)).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('opens an empty form for ?add=1, one time', async () => {
    show('/loans?add=1');
    expect(await screen.findByRole('dialog', { name: 'Add loan' })).toBeInTheDocument();
    expect(screen.getByLabelText('Lender')).toHaveValue('');
    await waitFor(() => expect(window.location.search).toBe(''));
  });

  it('fills the form from the bank line of a store with no loan', async () => {
    show('/loans?line=t1');
    expect(await screen.findByLabelText('Lender')).toHaveValue('Test Lender');
    expect(screen.getByLabelText('Usual payment')).toHaveValue('1600.00');
    expect(screen.getByLabelText('Loan balance account')).toHaveTextContent('2500 Notes Payable');
    expect(screen.getByLabelText('Interest account')).toHaveTextContent('8000 Interest Expense');
  });

  it('opens the split of a line that fits a loan', async () => {
    state.loans = [LOAN];
    state.candidates = [CANDIDATE];
    show('/loans?line=t1');
    expect(await screen.findByLabelText('Principal')).toHaveValue('1555.00');
  });

  it('lets the user choose when the line fits two loans', async () => {
    state.loans = [LOAN, { ...LOAN, loan_id: 'l2', lender: 'Second Lender' }];
    state.candidates = [CANDIDATE, { ...CANDIDATE, loan_id: 'l2', lender: 'Second Lender' }];
    show('/loans?line=t1');
    expect(await screen.findByText('This bank line fits more than one loan.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('says what to change when the line fits no loan', async () => {
    state.loans = [LOAN];
    show('/loans?line=t9');
    expect(await screen.findByText(/^This bank line does not fit a loan of your list/)).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    // The note goes away when the user follows it.
    await userEvent.click(screen.getByRole('button', { name: 'Edit Test Lender' }));
    expect(screen.queryByText(/^This bank line does not fit/)).not.toBeInTheDocument();
  });

  it.each([
    ['The bank line did not load.', () => { state.line = undefined; state.lineError = new Error('no answer'); }],
    ['The app did not find this bank line.', () => { state.line = null; }],
  ])('says "%s", and opens no empty form', async (text, setLine) => {
    setLine();
    show('/loans?line=t1');
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('keeps the request while the loans did not load, so no second record of a loan starts', () => {
    state.loansError = new Error('no answer');
    show('/loans?line=t1');
    expect(screen.getByRole('alert')).toHaveTextContent('The loans did not load.');
    expect(window.location.search).toBe('?line=t1');
  });

  it('refuses a chef', () => {
    state.role = 'chef';
    show('/loans');
    expect(screen.getByText('You cannot open Loans.')).toBeInTheDocument();
  });
});

describe('suggestLoanAccounts', () => {
  it('does not suggest the balance account of a different loan', () => {
    const accounts = ACCOUNTS as unknown as LedgerAccountOption[];
    expect(suggestLoanAccounts(accounts).liability).toBe('a2');
    expect(suggestLoanAccounts(accounts, ['a2']).liability).toBe('a1');
    expect(suggestLoanAccounts(accounts, ['a1', 'a2']).liability).toBeUndefined();
  });

  it('gives nothing when the list has no loan account', () => {
    expect(suggestLoanAccounts([] as LedgerAccountOption[])).toEqual({ liability: undefined, interest: undefined });
  });
});
