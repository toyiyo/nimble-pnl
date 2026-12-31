import { render } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { SplitTransactionDialog } from '@/components/banking/SplitTransactionDialog';
import { TransactionCard } from '@/components/banking/TransactionCard';
import type { BankTransaction } from '@/hooks/useBankTransactions';

const hint = vi.hoisted(() => vi.fn(() => null));
// One list for all renders. The dialog resets its form when the list changes.
const none = vi.hoisted(() => [] as never[]);
const idle = { isPending: false, mutate: vi.fn(), mutateAsync: vi.fn() };

vi.mock('@/components/accounting-guide/BankLineHint', () => ({ BankLineHint: hint }));
vi.mock('@/hooks/useBankTransactions', () => ({
  useSplitTransaction: () => idle,
  useRevertBankTransactionSplit: () => idle,
  useUpdateBankTransactionSplit: () => idle,
  useBankTransactionSplits: () => ({ data: none, isLoading: false }),
}));
vi.mock('@/hooks/useLedgerSegments', async (original) => ({
  ...(await original<typeof import('@/hooks/useLedgerSegments')>()),
  useLedgerSegments: () => ({ data: none }),
}));
vi.mock('@/components/banking/SearchableAccountSelector', () => ({ SearchableAccountSelector: () => null }));
vi.mock('@/components/banking/TransactionDetailSheet', () => ({ TransactionDetailSheet: () => null }));
vi.mock('@/components/banking/BankAccountInfo', () => ({ BankAccountInfo: () => null }));
vi.mock('@/components/banking/TransactionBadges', () => ({ TransactionBadges: () => null }));

// The words alone say "loan". The saved category says "equipment".
const transaction = {
  id: 't1', restaurant_id: 'r1', transaction_date: '2026-02-01', amount: -6000, description: 'EQUIPMENT FINANCING CO',
  status: 'posted', is_split: false, is_categorized: true, category_id: 'a1',
  chart_account: { id: 'a1', account_name: 'Kitchen Equipment', account_type: 'asset', account_subtype: 'fixed_assets' },
} as BankTransaction;

describe('the saved category in the hint of a bank line', () => {
  beforeEach(() => { hint.mockClear(); });

  it.each([
    ['split dialog', <SplitTransactionDialog key="s" transaction={transaction} isOpen onClose={vi.fn()} />],
    ['card', <TransactionCard key="c" transaction={transaction} onCategorize={vi.fn()} restaurantId="r1" formatDate={String} formatCurrency={String} />],
  ])('goes to the hint of the %s', (_, ui) => {
    render(ui);
    expect(hint).toHaveBeenCalledWith(expect.objectContaining({ accountSubtype: 'fixed_assets' }), expect.anything());
  });
});
