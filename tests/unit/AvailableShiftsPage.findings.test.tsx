/**
 * Unit tests: the server pickup findings on the AvailableShiftsPage trade
 * cards (D10).
 *
 * Covers:
 * - A block finding shows "You can't pick this up: {message}" in a
 *   destructive note. The accept button is disabled and points at the note.
 * - A block finding takes priority over the "Claim anyway" area branch.
 * - A warn finding shows in the amber panel and opens the confirm dialog
 *   "Accept this trade?" before the accept.
 * - The page shows no toast of its own. The accept hook owns the toasts.
 * - The card re-renders when the findings change.
 */
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';

import type { PolicyFinding } from '@/lib/shiftProtection';

const { DAY_A, mockFindings, mockMutate, mockToast } = vi.hoisted(() => {
  const iso = (offsetDays: number) =>
    new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);
  return {
    DAY_A: iso(7),
    mockFindings: { current: {} as Record<string, PolicyFinding[]> },
    mockMutate: vi.fn(),
    mockToast: vi.fn(),
  };
});

vi.mock('@/components/EnableNotificationsBanner', () => ({
  EnableNotificationsBanner: () => <div data-testid="enable-notifications-banner" />,
}));
vi.mock('@/hooks/useRestaurantClock', () => ({
  useRestaurantClock: vi.fn(() => ({ tz: 'UTC' })),
}));

vi.mock('@/contexts/RestaurantContext', () => ({
  useRestaurantContext: vi.fn(() => ({
    selectedRestaurant: { restaurant_id: 'rest-1', name: 'Test Restaurant' },
  })),
}));

vi.mock('@/hooks/useCurrentEmployee', () => ({
  useCurrentEmployee: vi.fn(() => ({
    currentEmployee: { id: 'emp-me', name: 'Me', area: 'FOH', position: 'Server' },
    loading: false,
  })),
}));

function makeTrade(id: string, posterName: string, area: string) {
  return {
    key: id,
    type: 'trade',
    date: new Date(DAY_A),
    trade: {
      id,
      status: 'open',
      offered_shift: {
        id: `shift-${id}`,
        start_time: `${DAY_A}T14:00:00Z`,
        end_time: `${DAY_A}T20:00:00Z`,
        position: 'Server',
        break_duration: 0,
        is_published: true,
      },
      offered_by: { id: `poster-${id}`, name: posterName, position: 'Server', area },
      reason: null,
      target_employee_id: null,
    },
    openShift: undefined,
  };
}

vi.mock('@/hooks/useAvailableShifts', () => ({
  useAvailableShifts: vi.fn(() => ({
    items: [makeTrade('trade-same', 'Carol', 'FOH'), makeTrade('trade-area', 'Bob', 'Bar')],
    loading: false,
    error: null,
    refetch: vi.fn(),
  })),
}));

vi.mock('@/hooks/useTradePickupFindings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/hooks/useTradePickupFindings')>();
  return {
    ...actual,
    useTradePickupFindings: vi.fn(() => ({
      findings: mockFindings.current,
      isLoading: false,
      error: null,
      hasData: true,
      refetch: vi.fn(),
    })),
  };
});

vi.mock('@/hooks/useOpenShiftClaims', () => ({
  useOpenShiftClaims: vi.fn(() => ({ claims: [], loading: false })),
  useClaimOpenShift: vi.fn(() => ({ mutateAsync: vi.fn(), isPending: false })),
}));

vi.mock('@/hooks/useShifts', () => ({
  useMyShifts: vi.fn(() => ({ shifts: [], loading: false })),
}));

vi.mock('@/hooks/useShiftTrades', () => ({
  useAcceptShiftTrade: vi.fn(() => ({ mutate: mockMutate, isPending: false })),
}));

vi.mock('@/hooks/use-toast', () => ({
  useToast: () => ({ toast: mockToast }),
}));

vi.mock('@/hooks/useShiftProtection', () => import('../helpers/mockShiftProtection'));

vi.mock('@/components/employee', () => ({
  EmployeePageHeader: ({ title }: { title: string }) => React.createElement('div', null, title),
  NoRestaurantState: () => React.createElement('div', null, 'no restaurant'),
  EmployeePageSkeleton: () => React.createElement('div', null, 'skeleton'),
  EmployeeNotLinkedState: () => React.createElement('div', null, 'not linked'),
}));

vi.mock('@/components/scheduling/OpenShiftCard', () => ({
  OpenShiftCard: () => React.createElement('div', null, 'open-shift-card'),
}));

vi.mock('@/components/scheduling/ClaimConfirmDialog', () => ({
  ClaimConfirmDialog: () => React.createElement('div', null, 'claim-confirm-dialog'),
}));

vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: vi.fn(({ count }: { count: number }) => ({
    getTotalSize: () => count * 100,
    getVirtualItems: () => Array.from({ length: count }, (_, i) => ({ index: i, start: i * 100 })),
    measureElement: () => undefined,
  })),
}));

vi.mock('react-router-dom', () => ({
  Link: ({ children, to }: { children: React.ReactNode; to: string }) =>
    React.createElement('a', { href: to }, children),
  useNavigate: vi.fn(() => vi.fn()),
  useSearchParams: vi.fn(() => [new URLSearchParams(), vi.fn()]),
}));

import AvailableShiftsPage from '@/pages/AvailableShiftsPage';

const BLOCK: PolicyFinding = {
  rule: 'position_mismatch',
  mode: 'block',
  message: 'This shift needs a Bartender.',
};
const WARN: PolicyFinding = {
  rule: 'weekly_overtime',
  mode: 'warn',
  message: 'This trade puts you at 44 hours this week.',
};

const renderPage = () => render(React.createElement(AvailableShiftsPage));
const acceptButton = (name: string) =>
  screen.getByRole('button', { name: new RegExp(`trade from ${name}`, 'i') });

describe('AvailableShiftsPage pickup findings (D10)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFindings.current = {};
  });

  it('shows a block finding in a destructive note and disables the accept button', () => {
    mockFindings.current = { 'trade-same': [BLOCK] };
    renderPage();

    const note = screen.getByText(`You can't pick this up: ${BLOCK.message}`);
    const panel = note.closest('[id]') as HTMLElement;
    expect(panel.id).toBe('pickup-block-trade-same');
    expect(panel.className).toContain('bg-destructive/10');
    expect(panel.className).toContain('border-destructive/20');

    const btn = acceptButton('Carol');
    expect(btn).toBeDisabled();
    expect(btn).toHaveAttribute('aria-describedby', 'pickup-block-trade-same');
  });

  it('gives a block finding priority over the "Claim anyway" area branch', () => {
    mockFindings.current = { 'trade-area': [BLOCK] };
    renderPage();

    expect(screen.queryByRole('button', { name: /Claim anyway/i })).not.toBeInTheDocument();
    const btn = acceptButton('Bob');
    expect(btn).toBeDisabled();
    expect(btn).toHaveAttribute('aria-describedby', 'pickup-block-trade-area');
  });

  it('shows a warn finding in the amber panel and confirms before the accept', () => {
    mockFindings.current = { 'trade-same': [WARN] };
    renderPage();

    const warn = screen.getByText(WARN.message);
    expect(warn.closest('.bg-amber-500\\/10')).not.toBeNull();

    const btn = acceptButton('Carol');
    expect(btn).toBeEnabled();
    fireEvent.click(btn);
    expect(mockMutate).not.toHaveBeenCalled();

    const dialog = screen.getByRole('alertdialog');
    expect(within(dialog).getByText('Accept this trade?')).toBeInTheDocument();
    expect(within(dialog).getByText(WARN.message)).toBeInTheDocument();

    fireEvent.click(within(dialog).getByRole('button', { name: /Accept anyway/i }));
    expect(mockMutate).toHaveBeenCalledWith(
      { tradeId: 'trade-same', acceptingEmployeeId: 'emp-me' },
      expect.any(Object),
    );
  });

  it('accepts a trade with no findings and shows no page toast on success', () => {
    mockMutate.mockImplementation((_vars, opts: { onSuccess?: () => void }) => opts.onSuccess?.());
    renderPage();

    fireEvent.click(acceptButton('Carol'));
    expect(mockMutate).toHaveBeenCalledTimes(1);
    expect(mockToast).not.toHaveBeenCalled();
  });

  it('shows no page toast when the accept fails', () => {
    mockMutate.mockImplementation((_vars, opts: { onError?: (e: Error) => void }) =>
      opts.onError?.(new Error('pickup_refused')),
    );
    renderPage();

    fireEvent.click(acceptButton('Carol'));
    expect(mockToast).not.toHaveBeenCalled();
  });

  it('re-renders the card when the findings change', () => {
    const { rerender } = renderPage();
    expect(acceptButton('Carol')).toBeEnabled();

    mockFindings.current = { 'trade-same': [BLOCK] };
    rerender(React.createElement(AvailableShiftsPage));

    expect(screen.getByText(`You can't pick this up: ${BLOCK.message}`)).toBeInTheDocument();
    expect(acceptButton('Carol')).toBeDisabled();
  });
});
