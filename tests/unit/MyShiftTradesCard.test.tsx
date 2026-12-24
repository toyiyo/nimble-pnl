/**
 * Regression tests for the "My shift trades" card:
 * (1) hidden while loading / on error / when empty (no empty-looking shell)
 * (2) poster rows: stepper accessible name, Withdraw only while open
 * (3) claimant rows: status line, no stepper
 * (4) partition: poster rows never leak into "Claimed by you"
 * (5) withdraw confirm dialog wires useCancelShiftTrade with tradeId+employeeId
 */

import React from 'react';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockUseMyTradeActivity = vi.hoisted(() => vi.fn());
const mockCancelMutate = vi.hoisted(() => vi.fn());

vi.mock('@/hooks/useShiftTrades', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/hooks/useShiftTrades')>();
  return {
    ...actual,
    useMyTradeActivity: mockUseMyTradeActivity,
    useCancelShiftTrade: () => ({ mutate: mockCancelMutate, isPending: false }),
  };
});

vi.mock('@/integrations/supabase/client', () => ({
  supabase: { from: vi.fn(), rpc: vi.fn(), functions: { invoke: vi.fn() } },
}));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast: vi.fn() }) }));

import { MyShiftTradesCard } from '@/components/schedule/MyShiftTradesCard';
import type { ShiftTrade } from '@/hooks/useShiftTrades';

const ME = 'emp-me';

// Test fixture: fully-populated defaults + per-test overrides; the `as
// ShiftTrade` cast is safe because every required field has a default here.
const makeTrade = (overrides: Partial<ShiftTrade>): ShiftTrade =>
  ({
    id: 'trade-1',
    restaurant_id: 'rest-1',
    offered_shift_id: 'shift-1',
    offered_by_employee_id: ME,
    requested_shift_id: null,
    target_employee_id: null,
    accepted_by_employee_id: null,
    status: 'open',
    reason: null,
    manager_note: null,
    reviewed_by: null,
    reviewed_at: null,
    created_at: '2026-07-01T00:00:00Z',
    updated_at: '2026-07-01T00:00:00Z',
    offered_shift: {
      id: 'shift-1',
      start_time: '2026-07-10T17:00:00Z',
      end_time: '2026-07-10T23:00:00Z',
      position: 'Server',
      break_duration: 0,
    },
    offered_by: { id: ME, name: 'Me', email: null, position: 'Server', area: null },
    ...overrides,
  }) as ShiftTrade;

const setActivity = (trades: ShiftTrade[], loading = false, isError = false) => {
  mockUseMyTradeActivity.mockReturnValue({ trades, loading, isError, error: null });
};

const renderCard = (timezone = 'UTC') =>
  render(<MyShiftTradesCard restaurantId="rest-1" employeeId={ME} timezone={timezone} />);

describe('MyShiftTradesCard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders nothing while loading, on error, or with no trades', () => {
    setActivity([], true, false);
    const { container: c1 } = renderCard();
    expect(c1.firstChild).toBeNull();

    setActivity([makeTrade({})], false, true);
    const { container: c2 } = renderCard();
    expect(c2.firstChild).toBeNull();

    setActivity([], false, false);
    const { container: c3 } = renderCard();
    expect(c3.firstChild).toBeNull();
  });

  it('shows a posted open trade with the waiting stepper and a Withdraw button', () => {
    setActivity([
      makeTrade({
        status: 'open',
        offered_shift: {
          id: 'shift-1',
          start_time: '2026-07-10T17:00:00Z',
          end_time: '2026-07-10T23:00:00Z',
          position: 'Server',
          break_duration: 0,
          is_published: true,
        },
      }),
    ]);
    renderCard();
    expect(screen.getByText('Posted by you')).toBeInTheDocument();
    expect(
      screen.getByRole('img', { name: 'Posted — waiting for a claimant' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /withdraw post/i })).toBeInTheDocument();
    expect(screen.queryByText('Tentative — draft')).not.toBeInTheDocument();
  });

  it('marks a draft offered shift as tentative', () => {
    setActivity([
      makeTrade({
        status: 'open',
        offered_shift: {
          id: 'shift-1',
          start_time: '2026-07-10T17:00:00Z',
          end_time: '2026-07-10T23:00:00Z',
          position: 'Server',
          break_duration: 0,
          is_published: false,
        },
      }),
    ]);
    renderCard();
    expect(screen.getByText('Tentative — draft')).toBeInTheDocument();
  });

  it('pending_approval posted trade names the claimant and hides Withdraw', () => {
    setActivity([
      makeTrade({
        status: 'pending_approval',
        accepted_by_employee_id: 'emp-2',
        accepted_by: { id: 'emp-2', name: 'Jordan', email: null, position: 'Cook' },
      }),
    ]);
    renderCard();
    expect(
      screen.getByRole('img', { name: 'Claimed by Jordan — awaiting manager review' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /withdraw post/i })).not.toBeInTheDocument();
  });

  it('rejected posted trade surfaces the manager note', () => {
    setActivity([
      makeTrade({
        status: 'rejected',
        accepted_by_employee_id: 'emp-2',
        accepted_by: { id: 'emp-2', name: 'Jordan', email: null, position: 'Cook' },
        manager_note: 'Need you on Friday',
        reviewed_at: '2026-07-02T00:00:00Z',
      }),
    ]);
    renderCard();
    expect(screen.getByText(/Manager note:/)).toBeInTheDocument();
    expect(screen.getByText(/Need you on Friday/)).toBeInTheDocument();
  });

  it('claimed trade renders in "Claimed by you" with a status line and no stepper', () => {
    setActivity([
      makeTrade({
        offered_by_employee_id: 'emp-other',
        offered_by: { id: 'emp-other', name: 'Mia', email: null, position: 'Bar', area: null },
        accepted_by_employee_id: ME,
        status: 'pending_approval',
      }),
    ]);
    renderCard();
    expect(screen.getByText('Claimed by you')).toBeInTheDocument();
    expect(screen.getByText('Awaiting manager approval')).toBeInTheDocument();
    expect(screen.getByText(/From Mia/)).toBeInTheDocument();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(screen.queryByText('Posted by you')).not.toBeInTheDocument();
  });

  it('a trade I posted never leaks into the claimed section (partition)', () => {
    setActivity([
      makeTrade({
        status: 'pending_approval',
        accepted_by_employee_id: 'emp-2',
        accepted_by: { id: 'emp-2', name: 'Jordan', email: null, position: 'Cook' },
      }),
    ]);
    renderCard();
    expect(screen.getByText('Posted by you')).toBeInTheDocument();
    expect(screen.queryByText('Claimed by you')).not.toBeInTheDocument();
  });

  it('withdraw opens the confirm dialog and confirm calls cancel with tradeId + employeeId', () => {
    setActivity([makeTrade({ id: 'trade-9', status: 'open' })]);
    renderCard();
    fireEvent.click(screen.getByRole('button', { name: /withdraw post/i }));
    expect(screen.getByText('Withdraw this post?')).toBeInTheDocument();

    const confirmBtn = screen
      .getAllByRole('button', { name: /withdraw post/i })
      .find((b) => b.closest('[role="dialog"]'));
    expect(confirmBtn).toBeDefined();
    fireEvent.click(confirmBtn!);

    expect(mockCancelMutate).toHaveBeenCalledWith(
      { tradeId: 'trade-9', employeeId: ME },
      expect.objectContaining({
        onSuccess: expect.any(Function),
        onError: expect.any(Function),
      }),
    );
  });

  it('withdraw-confirm dialog shows the tentative-draft badge for a draft offered shift', () => {
    setActivity([
      makeTrade({
        id: 'trade-9',
        status: 'open',
        offered_shift: {
          id: 'shift-1',
          start_time: '2026-07-10T17:00:00Z',
          end_time: '2026-07-10T23:00:00Z',
          position: 'Server',
          break_duration: 0,
          is_published: false,
        },
      }),
    ]);
    renderCard();
    fireEvent.click(screen.getByRole('button', { name: /withdraw post/i }));

    const badgesInDialog = screen
      .getAllByText('Tentative — draft')
      .filter((el) => el.closest('[role="dialog"]'));
    expect(badgesInDialog).toHaveLength(1);
  });

  it('shows the date and time in the restaurant zone, not the host zone', () => {
    // 2026-10-03T01:00Z–2026-10-03T07:00Z is 2026-10-02 18:00–2026-10-03
    // 00:00 in America/Los_Angeles. A card that formats in the host zone
    // instead shows a different date or hour.
    setActivity([
      makeTrade({
        id: 'trade-tz',
        status: 'open',
        offered_shift: {
          id: 'shift-tz',
          start_time: '2026-10-03T01:00:00Z',
          end_time: '2026-10-03T07:00:00Z',
          position: 'Server',
          break_duration: 0,
          is_published: true,
        },
      }),
    ]);
    renderCard('America/Los_Angeles');

    expect(screen.getByText('Fri')).toBeInTheDocument();
    expect(screen.getByText('2')).toBeInTheDocument();
    expect(screen.getByText('Oct')).toBeInTheDocument();
    expect(screen.getByText('6:00 PM - 12:00 AM')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /withdraw post/i }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText(/Fri, Oct 2/)).toBeInTheDocument();
    expect(within(dialog).getByText(/6:00 PM - 12:00 AM/)).toBeInTheDocument();
  });

  describe('cancel reasons (D10)', () => {
    const claimed = (overrides: Partial<ShiftTrade>) =>
      makeTrade({
        offered_by_employee_id: 'emp-other',
        offered_by: { id: 'emp-other', name: 'Mia', email: null, position: 'Bar', area: null },
        accepted_by_employee_id: ME,
        ...overrides,
      });

    it('shows the manager note on a posted trade that a manager cancelled', () => {
      setActivity([
        makeTrade({
          status: 'cancelled',
          cancel_reason: 'manager',
          manager_note: 'We closed early that day',
          reviewed_at: '2026-07-02T00:00:00Z',
        }),
      ]);
      renderCard();
      expect(screen.getByText(/Manager note:/)).toBeInTheDocument();
      expect(screen.getByText(/We closed early that day/)).toBeInTheDocument();
    });

    it('shows the cancel label and the manager note on a claimed trade that a manager cancelled', () => {
      setActivity([
        claimed({
          status: 'cancelled',
          cancel_reason: 'manager',
          manager_note: 'Shift is covered',
        }),
      ]);
      renderCard();
      expect(screen.getByText('Cancelled by a manager')).toBeInTheDocument();
      expect(screen.getByText(/Manager note:/)).toBeInTheDocument();
      expect(screen.getByText(/Shift is covered/)).toBeInTheDocument();
    });

    it('shows the reassign label on a claimed trade and no manager note', () => {
      setActivity([
        claimed({
          status: 'cancelled',
          cancel_reason: 'shift_reassigned',
          manager_note: null,
        }),
      ]);
      renderCard();
      expect(screen.getByText('Shift moved to another employee')).toBeInTheDocument();
      expect(screen.queryByText(/Manager note:/)).not.toBeInTheDocument();
    });

    it('does not show a manager note for a manager cancel with no note', () => {
      setActivity([claimed({ status: 'cancelled', cancel_reason: 'manager', manager_note: null })]);
      renderCard();
      expect(screen.queryByText(/Manager note:/)).not.toBeInTheDocument();
    });

    it('renders no empty status paragraph when the claimant line is empty', () => {
      setActivity([claimed({ status: 'cancelled', cancel_reason: null })]);
      const { container } = renderCard();
      const emptyParagraphs = Array.from(container.querySelectorAll('p')).filter(
        (p) => (p.textContent ?? '').trim() === '',
      );
      expect(emptyParagraphs).toHaveLength(0);
    });
  });
});
