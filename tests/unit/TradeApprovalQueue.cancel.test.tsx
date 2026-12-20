/**
 * Tests for the manager cancel and the pickup refusal line in
 * TradeApprovalQueue (design D8).
 *
 * Covers:
 * (1) An active open trade has a "Cancel trade" button. The aria-label
 *     uses the restaurant time zone.
 * (2) An expired open trade has no "Cancel trade" button.
 * (3) The cancel dialog has a note field with a live count.
 * (4) The dialog stays open after an error and closes on success.
 * (5) The refusal line: loading, error with Retry, one refusal, "{n} more".
 */

import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';

vi.mock('@/hooks/useShiftProtection', () => import('../helpers/mockShiftProtection'));

const cancelMutate = vi.fn();
let cancelPending = false;

vi.mock('@/hooks/useShiftTrades', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/hooks/useShiftTrades')>();
  return {
    ...actual,
    useShiftTrades: vi.fn(),
    useApproveShiftTrade: vi.fn(() => ({ mutate: vi.fn(), isPending: false })),
    useRejectShiftTrade: vi.fn(() => ({ mutate: vi.fn(), isPending: false })),
    useDeleteShiftTrade: vi.fn(() => ({ mutateAsync: vi.fn().mockResolvedValue(undefined) })),
    useManagerCancelShiftTrade: vi.fn(() => ({ mutate: cancelMutate, isPending: cancelPending })),
  };
});

vi.mock('@/hooks/useTradePickupRefusals', () => ({
  useTradePickupRefusals: vi.fn(),
}));

vi.mock('@/hooks/useOpenShiftClaims', () => ({
  useOpenShiftClaims: vi.fn(() => ({ claims: [], loading: false })),
  useApproveClaimMutation: vi.fn(() => ({ mutate: vi.fn(), isPending: false })),
  useRejectClaimMutation: vi.fn(() => ({ mutate: vi.fn(), isPending: false })),
}));

vi.mock('@/contexts/RestaurantContext', () => ({
  useRestaurantContext: vi.fn(() => ({
    selectedRestaurant: { restaurant_id: 'rest-1' },
  })),
}));

// A zone that differs from UTC, so a browser-zone format() fails the test.
vi.mock('@/hooks/useRestaurantClock', () => ({
  useRestaurantClock: vi.fn(() => ({ tz: 'America/Chicago' })),
}));

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {
    auth: { getUser: vi.fn().mockResolvedValue({ data: { user: { id: 'mgr-1' } } }) },
  },
}));

vi.mock('@/hooks/use-toast', () => ({
  useToast: () => ({ toast: vi.fn() }),
}));

import { TradeApprovalQueue } from '@/components/schedule/TradeApprovalQueue';
import { useShiftTrades } from '@/hooks/useShiftTrades';
import { useTradePickupRefusals } from '@/hooks/useTradePickupRefusals';

const NOW = new Date('2026-07-01T12:00:00.000Z');

function makeTrade(id: string, startTime: string, name = `Employee ${id}`) {
  return {
    id,
    restaurant_id: 'rest-1',
    offered_shift_id: `shift-${id}`,
    offered_by_employee_id: `emp-${id}`,
    requested_shift_id: null,
    target_employee_id: null,
    accepted_by_employee_id: null,
    status: 'open',
    reason: null,
    manager_note: null,
    reviewed_by: null,
    reviewed_at: null,
    created_at: '2026-06-01T10:00:00.000Z',
    updated_at: '2026-06-01T10:00:00.000Z',
    offered_shift: {
      id: `shift-${id}`,
      start_time: startTime,
      end_time: '2026-07-10T08:00:00.000Z',
      position: 'Server',
      break_duration: 0,
    },
    offered_by: { id: `emp-${id}`, name, email: null, position: 'Server' },
  };
}

// 03:00 UTC on Jul 10 is 22:00 on Thu Jul 9 in Chicago.
const ACTIVE_A = makeTrade('a', '2026-07-10T03:00:00.000Z', 'Ana');
const ACTIVE_B = makeTrade('b', '2026-07-11T15:00:00.000Z', 'Ben');
const EXPIRED = makeTrade('x', '2026-06-01T08:00:00.000Z', 'Xia');

const refetch = vi.fn();

function setRefusals(value: Partial<ReturnType<typeof useTradePickupRefusals>>) {
  vi.mocked(useTradePickupRefusals).mockReturnValue({
    refusalsByTrade: {},
    isLoading: false,
    error: null,
    refetch,
    ...value,
  } as ReturnType<typeof useTradePickupRefusals>);
}

function setup(openTrades: ReturnType<typeof makeTrade>[]) {
  vi.mocked(useShiftTrades).mockImplementation(((_r: string | null, status?: string) => ({
    trades: status === 'open' ? openTrades : [],
    loading: false,
    error: null,
  })) as unknown as typeof useShiftTrades);
  return render(<TradeApprovalQueue now={NOW} />);
}

describe('TradeApprovalQueue — manager cancel (D8)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    cancelPending = false;
    setRefusals({});
  });

  it('shows a Cancel trade button with a restaurant-zone aria-label', () => {
    setup([ACTIVE_A]);
    const btn = screen.getByRole('button', { name: 'Cancel trade for Ana on Thu, Jul 9' });
    expect(btn).toHaveTextContent('Cancel trade');
  });

  it('shows the shift date and time in the restaurant zone', () => {
    setup([ACTIVE_A]);
    expect(screen.getByText('Thu, Jul 9')).toBeInTheDocument();
    expect(screen.getByText(/10:00 PM - 3:00 AM/)).toBeInTheDocument();
  });

  it('does not show a Cancel trade button on an expired trade', () => {
    setup([EXPIRED]);
    expect(screen.queryByRole('button', { name: /^Cancel trade for/ })).not.toBeInTheDocument();
  });

  it('opens the dialog with a note field and a live count', () => {
    setup([ACTIVE_A]);
    fireEvent.click(screen.getByRole('button', { name: /^Cancel trade for Ana/ }));
    const dialog = screen.getByRole('dialog');
    const note = within(dialog).getByLabelText('Note to the employee');
    expect(note).toHaveAttribute('maxLength', '500');
    expect(within(dialog).getByText('0/500')).toHaveAttribute('aria-live', 'polite');
    fireEvent.change(note, { target: { value: 'Covered' } });
    expect(within(dialog).getByText('7/500')).toBeInTheDocument();
  });

  it('keeps the dialog and the note open after an error', () => {
    setup([ACTIVE_A]);
    fireEvent.click(screen.getByRole('button', { name: /^Cancel trade for Ana/ }));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Note to the employee'), {
      target: { value: 'Covered' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel trade' }));

    expect(cancelMutate).toHaveBeenCalledTimes(1);
    const [vars, options] = cancelMutate.mock.calls[0];
    expect(vars).toEqual({ tradeId: 'a', managerNote: 'Covered' });

    options.onError?.(new Error('trade_not_open'));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByLabelText('Note to the employee')).toHaveValue('Covered');
  });

  it('closes the dialog on success', async () => {
    setup([ACTIVE_A]);
    fireEvent.click(screen.getByRole('button', { name: /^Cancel trade for Ana/ }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel trade' }));
    const [, options] = cancelMutate.mock.calls[0];
    options.onSuccess?.();
    await vi.waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  // QA bug B1: a double click sent two RPC calls before isPending rendered.
  // The second call failed with trade_not_open, so the dialog stayed open.
  it('sends one cancel for a double click, and allows a retry after an error', () => {
    setup([ACTIVE_A]);
    fireEvent.click(screen.getByRole('button', { name: /^Cancel trade for Ana/ }));
    const confirm = within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel trade' });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(cancelMutate).toHaveBeenCalledTimes(1);

    const [, options] = cancelMutate.mock.calls[0];
    options.onError?.(new Error('network'));
    options.onSettled?.();
    fireEvent.click(confirm);
    expect(cancelMutate).toHaveBeenCalledTimes(2);
  });

  it('disables both dialog buttons while the cancel is pending', () => {
    cancelPending = true;
    setup([ACTIVE_A]);
    fireEvent.click(screen.getByRole('button', { name: /^Cancel trade for Ana/ }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('button', { name: 'Keep trade' })).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: /Cancelling/ })).toBeDisabled();
  });

  it('asks for the refusals of the active trades only', () => {
    setup([ACTIVE_A, ACTIVE_B, EXPIRED]);
    const calls = vi.mocked(useTradePickupRefusals).mock.calls;
    expect(calls[calls.length - 1][0]).toBe('rest-1');
    expect(calls[calls.length - 1][1]).toEqual(['a', 'b']);
  });
});

describe('TradeApprovalQueue — pickup refusal line (D8)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    cancelPending = false;
  });

  it('shows no refusal line while the refusals load', () => {
    setRefusals({ isLoading: true });
    setup([ACTIVE_A]);
    expect(screen.queryByText(/could not pick this up/)).not.toBeInTheDocument();
    expect(screen.queryByText('Could not load pickup refusals.')).not.toBeInTheDocument();
  });

  it('shows an error and a Retry button when the refusals fail', () => {
    setRefusals({ error: new Error('boom') });
    setup([ACTIVE_A]);
    expect(screen.getByText('Could not load pickup refusals.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(refetch).toHaveBeenCalled();
  });

  it('shows no refusal line when the trade has no refusal', () => {
    setRefusals({});
    setup([ACTIVE_A]);
    expect(screen.queryByText(/could not pick this up/)).not.toBeInTheDocument();
  });

  it('shows the last refusal with a relative time and a restaurant-zone <time>', () => {
    setRefusals({
      refusalsByTrade: {
        a: [
          {
            trade_id: 'a',
            employee_id: 'e1',
            employee_name: 'Maria',
            reasons: [{ rule: 'position_mismatch', mode: 'block', message: 'Maria is not a Server.' }],
            attempts: 1,
            updated_at: '2026-07-01T10:00:00.000Z',
          },
        ],
      },
    });
    setup([ACTIVE_A]);
    expect(
      screen.getByText((_, el) =>
        el?.tagName === 'P' &&
        el.textContent === 'Maria could not pick this up 2h ago: Maria is not a Server.',
      ),
    ).toBeInTheDocument();
    // 10:00 UTC is 05:00 in Chicago (CDT, UTC-5).
    const time = document.querySelector('time');
    expect(time).toHaveAttribute('dateTime', '2026-07-01T10:00:00.000Z');
    expect(time).toHaveAttribute('title', expect.stringContaining('5:00 AM'));
    expect(screen.queryByRole('button', { name: /more/ })).not.toBeInTheDocument();
  });

  it('shows the block reason, not a warn reason that comes first', () => {
    setRefusals({
      refusalsByTrade: {
        a: [
          {
            trade_id: 'a',
            employee_id: 'e1',
            employee_name: 'Maria',
            reasons: [
              { rule: 'position_mismatch', mode: 'warn', message: 'This shift is for Server.' },
              { rule: 'weekly_overtime', mode: 'block', message: 'Goes past 40 hours.' },
            ],
            attempts: 1,
            updated_at: '2026-07-01T10:00:00.000Z',
          },
        ],
      },
    });
    setup([ACTIVE_A]);
    expect(
      screen.getByText((_, el) =>
        el?.tagName === 'P' &&
        el.textContent === 'Maria could not pick this up 2h ago: Goes past 40 hours.',
      ),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '1 more' }));
    expect(screen.getByText('Maria: Warning: This shift is for Server.')).toBeInTheDocument();
  });

  it('lists the block reasons of an earlier refusal first and labels the warn reasons', () => {
    setRefusals({
      refusalsByTrade: {
        a: [
          {
            trade_id: 'a',
            employee_id: 'e2',
            employee_name: 'Leo',
            reasons: [{ rule: 'overlap', mode: 'block', message: 'Leo has a shift then.' }],
            attempts: 1,
            updated_at: '2026-07-01T10:00:00.000Z',
          },
          {
            trade_id: 'a',
            employee_id: 'e1',
            employee_name: 'Maria',
            reasons: [
              { rule: 'position_mismatch', mode: 'warn', message: 'This shift is for Server.' },
              { rule: 'weekly_overtime', mode: 'block', message: 'Goes past 40 hours.' },
            ],
            attempts: 1,
            updated_at: '2026-07-01T09:00:00.000Z',
          },
        ],
      },
    });
    setup([ACTIVE_A]);
    fireEvent.click(screen.getByRole('button', { name: '1 more' }));
    expect(
      screen.getByText((_, el) =>
        el?.tagName === 'LI' &&
        el.textContent ===
          'Maria could not pick this up 3h ago: Goes past 40 hours. Warning: This shift is for Server.',
      ),
    ).toBeInTheDocument();
  });

  it('lists the other reasons and earlier refusals behind "{n} more"', () => {
    setRefusals({
      refusalsByTrade: {
        a: [
          {
            trade_id: 'a',
            employee_id: 'e1',
            employee_name: 'Maria',
            reasons: [
              { rule: 'position_mismatch', mode: 'block', message: 'Position does not match.' },
              { rule: 'weekly_overtime', mode: 'block', message: 'Goes past 40 hours.' },
            ],
            attempts: 2,
            updated_at: '2026-07-01T10:00:00.000Z',
          },
          {
            trade_id: 'a',
            employee_id: 'e2',
            employee_name: 'Leo',
            reasons: [{ rule: 'weekly_overtime', mode: 'block', message: 'Leo goes past 40 hours.' }],
            attempts: 1,
            updated_at: '2026-06-30T10:00:00.000Z',
          },
        ],
      },
    });
    setup([ACTIVE_A]);
    const trigger = screen.getByRole('button', { name: '2 more' });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(trigger).toHaveAttribute('aria-controls');
    expect(screen.queryByText(/Leo goes past 40 hours/)).not.toBeInTheDocument();

    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute('aria-expanded', 'true');
    // aria-controls must point at the list that the trigger opens.
    const controlsId = trigger.getAttribute('aria-controls');
    expect(controlsId).toBeTruthy();
    expect(document.getElementById(controlsId as string)).toHaveTextContent(/Leo goes past 40 hours\./);
    expect(screen.getByText(/Goes past 40 hours\./)).toBeInTheDocument();
    expect(screen.getByText(/Leo goes past 40 hours\./)).toBeInTheDocument();
  });
});
