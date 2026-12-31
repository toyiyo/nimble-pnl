/**
 * Regression test for BUG-001: the Banking reconciliation dialog must use the
 * controlled DatePicker primitive (no initialFocus) so that the first calendar
 * click registers inside a modal Dialog.
 *
 * RED phase: verifies close-on-select behaviour that only works after
 * replacing the uncontrolled Popover+Calendar+initialFocus blocks with
 * <DatePicker>.
 */
import React from 'react';
import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { EnhancedReconciliationDialog } from '../../src/components/banking/EnhancedReconciliationDialog';

// ── Mocks for EnhancedReconciliationDialog ──────────────────────────────────
vi.mock('@/contexts/RestaurantContext', () => ({
  useRestaurantContext: () => ({
    selectedRestaurant: {
      restaurant_id: 'r1',
      restaurant: { timezone: 'UTC' },
    },
  }),
}));

vi.mock('@/hooks/usePermissions', () => ({ usePermissions: () => ({ hasCapability: () => true }) }));

const idle = { mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false };
vi.mock('@/hooks/useChartOfAccounts', () => ({ useChartOfAccounts: () => ({ accounts: [], loading: false }) }));
vi.mock('@/hooks/useBankReconciliations', () => ({
  useReconciliationAccounts: () => ({ data: [{ connected_bank_id: 'b1', institution_name: 'Test Bank' }], isLoading: false, error: null }),
  useReconciliation: () => ({ data: undefined, isLoading: false, error: null }),
  useBankPostingRoles: () => ({ data: {} }),
  useReconciliationMutations: () => ({ start: idle, setCleared: idle, finish: idle, cancel: idle, setPostingRole: idle }),
}));

// ── Helpers ──────────────────────────────────────────────────────────────────
function makeQC() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false, refetchOnWindowFocus: false, staleTime: Infinity },
    },
  });
}

function renderEnhancedDialog() {
  return render(
    <QueryClientProvider client={makeQC()}>
      <EnhancedReconciliationDialog isOpen onClose={vi.fn()} />
    </QueryClientProvider>,
  );
}

// ── Tests: EnhancedReconciliationDialog ──────────────────────────────────────
describe('EnhancedReconciliationDialog — date picker (BUG-001 regression)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // The dialog disables the future days, and a test selects day 15. With the real date, it fails on days 1 to 14.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-06-20T12:00:00Z') });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows the statement ending date picker trigger', () => {
    renderEnhancedDialog();
    expect(
      screen.getByRole('button', { name: /select statement ending date/i }),
    ).toBeInTheDocument();
  });

  it('opens the calendar when the ending-date trigger is clicked', async () => {
    const user = userEvent.setup();
    renderEnhancedDialog();
    await user.click(
      screen.getByRole('button', { name: /select statement ending date/i }),
    );
    expect(await screen.findByRole('grid')).toBeInTheDocument();
  });

  it('closes the calendar after a date is selected — the BUG-001 fix', async () => {
    const user = userEvent.setup();
    renderEnhancedDialog();
    const trigger = screen.getByRole('button', {
      name: /select statement ending date/i,
    });
    await user.click(trigger);
    const grid = await screen.findByRole('grid');
    await user.click(within(grid).getByRole('gridcell', { name: '15' }));
    // After migration: the controlled DatePicker closes on selection.
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
  });
});
