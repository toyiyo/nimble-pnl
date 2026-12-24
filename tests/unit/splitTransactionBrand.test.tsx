import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import { SplitTransactionDialog } from '@/components/banking/SplitTransactionDialog';
import type { BankTransaction } from '@/hooks/useBankTransactions';

const state = vi.hoisted(() => ({ update: vi.fn().mockResolvedValue({}), segments: [] as unknown[], splits: [] as unknown[] }));
const idle = { isPending: false, mutate: vi.fn(), mutateAsync: vi.fn() };

vi.mock('@/hooks/useBankTransactions', () => ({
  useSplitTransaction: () => idle,
  useRevertBankTransactionSplit: () => idle,
  useUpdateBankTransactionSplit: () => ({ isPending: false, mutateAsync: state.update }),
  useBankTransactionSplits: () => ({ data: state.splits, isLoading: false }),
}));
vi.mock('@/hooks/useLedgerSegments', async (original) => ({
  ...(await original<typeof import('@/hooks/useLedgerSegments')>()),
  useLedgerSegments: () => ({ data: state.segments }),
}));
vi.mock('@/components/banking/SearchableAccountSelector', () => ({ SearchableAccountSelector: () => null }));

const transaction = { id: 't1', restaurant_id: 'r1', amount: -100, description: 'ONE BILL', is_split: true } as BankTransaction;

describe('the brand of a split line', () => {
  beforeEach(() => {
    state.update.mockClear();
    state.segments = [
      { id: 's1', kind: 'brand', name: 'Noodle Example', sort_order: 1, is_active: true },
      { id: 's2', kind: 'brand', name: 'Taco Example', sort_order: 2, is_active: true },
    ];
    state.splits = [
      { id: 'x1', category_id: 'a2', amount: 60, description: null, segment_id: 's1' },
      { id: 'x2', category_id: 'a2', amount: 40, description: null, segment_id: 's2' },
    ];
  });

  it('shows and keeps the brand of each line when the user saves the split again', async () => {
    render(<SplitTransactionDialog transaction={transaction} isOpen onClose={vi.fn()} />);
    expect(await screen.findByRole('combobox', { name: 'Brand of split line 1' })).toHaveTextContent('Noodle Example');
    expect(screen.getByRole('combobox', { name: 'Brand of split line 2' })).toHaveTextContent('Taco Example');
    fireEvent.click(screen.getByRole('button', { name: 'Update Split' }));
    await waitFor(() => expect(state.update).toHaveBeenCalled());
    expect(state.update.mock.calls[0][0].splits).toEqual([
      expect.objectContaining({ category_id: 'a2', amount: 60, segment_id: 's1' }),
      expect.objectContaining({ category_id: 'a2', amount: 40, segment_id: 's2' }),
    ]);
  });

  it('shows no brand field for a restaurant with no brands', () => {
    state.segments = [];
    render(<SplitTransactionDialog transaction={transaction} isOpen onClose={vi.fn()} />);
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
  });
});
