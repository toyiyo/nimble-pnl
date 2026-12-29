import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

// Design doc: confirmMatch can reject (a guard error, a network error). The
// dialog must stay open on a failed confirm, and the rejection must not
// escape as an unhandled promise rejection from the click handler.

// jsdom never runs layout, so every element's offsetHeight is 0.
// @tanstack/react-virtual measures its scroll container via `offsetHeight`
// and only computes a visible range when that size is > 0 — without this
// stub, getVirtualItems() always returns [] and the row never renders.
// Same pattern as tests/unit/VirtualizedProductGrid.test.tsx.
let offsetHeightSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  offsetHeightSpy = vi
    .spyOn(HTMLElement.prototype, 'offsetHeight', 'get')
    .mockReturnValue(800);
});

afterEach(() => {
  offsetHeightSpy.mockRestore();
});

const confirmMatchMutateAsync = vi.fn();
const refresh = vi.hoisted(() => ({ failed: false, retry: vi.fn() }));

vi.mock('@/hooks/usePendingOutflows', () => ({
  usePendingOutflowMutations: () => ({
    confirmMatch: { mutateAsync: confirmMatchMutateAsync, isPending: false },
  }),
}));

vi.mock('@/hooks/useExpenseMatchLines', () => ({
  useExpenseMatchLines: () => ({
    lines: [
      {
        bank_transaction_id: 'txn-1',
        line_date: '2026-05-20',
        amount: -100,
        payee: 'Acme Supply',
        description: 'Vendor payment',
        institution_name: 'First National',
        category_id: null,
        category_name: null,
        has_loan_or_asset: false,
        total_count: 1,
      },
    ],
    totalCount: 1,
    search: '',
    canShowMore: false,
    showMore: vi.fn(),
    isLoading: false,
    isError: false,
    refreshFailed: refresh.failed,
    isUpdating: false,
    refetch: refresh.retry,
  }),
}));

import { MatchAmountDiffersError } from '@/lib/matchAmountDiffers';
import { ManualMatchDialog } from '@/components/pending-outflows/ManualMatchDialog';
import type { PendingOutflow } from '@/types/pending-outflows';

const pendingOutflow: PendingOutflow = {
  id: 'pof-1',
  restaurant_id: 'rest-1',
  vendor_name: 'Acme Supply',
  category_id: null,
  payment_method: 'check',
  amount: 100,
  issue_date: '2026-05-22',
  due_date: null,
  notes: null,
  reference_number: null,
  status: 'pending',
  linked_bank_transaction_id: null,
  cleared_at: null,
  voided_at: null,
  voided_reason: null,
  created_at: '2026-05-22T00:00:00Z',
  updated_at: '2026-05-22T00:00:00Z',
  chart_account: null,
};

const capturedRejections: unknown[] = [];
function captureRejection(reason: unknown): void {
  capturedRejections.push(reason);
}

beforeEach(() => {
  confirmMatchMutateAsync.mockReset();
  refresh.failed = false;
  capturedRejections.length = 0;
  process.on('unhandledRejection', captureRejection);
});

afterEach(() => {
  process.off('unhandledRejection', captureRejection);
});

describe('ManualMatchDialog — error handling on a failed confirm', () => {
  it('keeps the dialog open when the match fails', async () => {
    confirmMatchMutateAsync.mockRejectedValue(new Error('closed fiscal period'));
    const onClose = vi.fn();
    const user = userEvent.setup();

    render(
      <ManualMatchDialog
        isOpen
        onClose={onClose}
        pendingOutflow={pendingOutflow}
        restaurantId="rest-1"
      />,
    );

    await user.click(screen.getByRole('button', { name: /Acme Supply/ }));
    await user.click(screen.getByRole('button', { name: 'Confirm Match' }));

    // Flush the macrotask queue so Node's unhandledRejection check (which
    // runs after the microtask queue drains) has a chance to fire before
    // the assertion below reads capturedRejections.
    await new Promise((resolve) => setImmediate(resolve));

    expect(confirmMatchMutateAsync).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(capturedRejections).toHaveLength(0);
  });

  it('does not match a line when the last refresh failed', async () => {
    refresh.failed = true;
    const user = userEvent.setup();
    render(<ManualMatchDialog isOpen onClose={vi.fn()} pendingOutflow={pendingOutflow} restaurantId="rest-1" />);

    await user.click(screen.getByRole('button', { name: /Acme Supply/ }));
    expect(screen.getByText('The refresh failed. These lines can be old.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Confirm Match' })).toBeDisabled();

    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(refresh.retry).toHaveBeenCalledTimes(1);
  });

  it('shows both amounts and asks before it matches different amounts', async () => {
    confirmMatchMutateAsync.mockRejectedValueOnce(new MatchAmountDiffersError(500, 20)).mockResolvedValueOnce({});
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(<ManualMatchDialog isOpen onClose={onClose} pendingOutflow={pendingOutflow} restaurantId="rest-1" />);

    await user.click(screen.getByRole('button', { name: /Acme Supply/ }));
    await user.click(screen.getByRole('button', { name: 'Confirm Match' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The expense is $500.00. The bank transaction is $20.00.');
    expect(onClose).not.toHaveBeenCalled();
    expect(confirmMatchMutateAsync).toHaveBeenLastCalledWith(expect.objectContaining({ confirmAmount: false }));

    await user.click(screen.getByRole('button', { name: 'Match anyway' }));
    expect(confirmMatchMutateAsync).toHaveBeenLastCalledWith(expect.objectContaining({ confirmAmount: true }));
    expect(onClose).toHaveBeenCalled();
  });
});
