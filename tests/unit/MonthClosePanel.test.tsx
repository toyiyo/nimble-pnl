import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const h = vi.hoisted(() => ({
  role: 'owner',
  months: [] as Record<string, unknown>[],
  checks: [] as Record<string, unknown>[],
  close: vi.fn(), reopen: vi.fn(),
}));
vi.mock('@/contexts/RestaurantContext', () => ({
  useRestaurantContext: () => ({ selectedRestaurant: { restaurant_id: 'r1', role: h.role } }),
}));
vi.mock('@/hooks/useMonthClose', () => ({
  useCloseMonths: () => ({ data: h.months, isLoading: false, error: null }),
  useCloseChecklist: () => ({ data: h.checks, isLoading: false, error: null }),
  useMonthCloseMutations: () => ({
    close: { mutateAsync: h.close, isPending: false }, reopen: { mutateAsync: h.reopen, isPending: false },
  }),
}));

import { MonthClosePanel } from '@/components/banking/MonthClosePanel';

const item = (check_key: string, status: string, can_waive: boolean, period_start = '2025-02-01') => ({
  period_start, check_key, status, count: status === 'open' ? 2 : 0, detail: `${check_key} detail`, can_waive,
});
const allDone = [
  item('reconciliations', 'ok', false), item('uncategorized', 'ok', true), item('clearing_accounts', 'ok', true),
  item('payroll', 'not_applicable', true), item('depreciation', 'not_applicable', true), item('trial_balance', 'ok', false),
];

describe('MonthClosePanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    h.role = 'owner';
    h.months = [
      { period_start: '2025-02-01', is_closed: false, closed_at: null },
      { period_start: '2025-01-01', is_closed: true, closed_at: '2025-02-03T12:00:00Z' },
    ];
    h.checks = allDone;
  });

  it('shows no close or reopen button to a manager', () => {
    h.role = 'manager';
    render(<MonthClosePanel />);
    expect(screen.getByText('February 2025')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /reopen/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /^close february/i })).toBeNull();
  });

  it('closes a month with a complete checklist', async () => {
    render(<MonthClosePanel />);
    await userEvent.click(screen.getByRole('button', { name: /review february 2025/i }));
    await userEvent.click(screen.getByRole('button', { name: /^close february 2025/i }));
    expect(h.close).toHaveBeenCalledWith({ month: '2025-02-01', reasons: {}, includeEarlier: false });
  });

  it('needs a reason for each open item that the owner can waive', async () => {
    h.checks = allDone.map((c) => (c.check_key === 'uncategorized' ? item('uncategorized', 'open', true) : c));
    render(<MonthClosePanel />);
    await userEvent.click(screen.getByRole('button', { name: /review february 2025/i }));
    const close = screen.getByRole('button', { name: /^close february 2025/i });
    expect(close).toBeDisabled();
    await userEvent.type(screen.getByRole('textbox', { name: /reason/i }), 'Two small lines');
    expect(close).toBeEnabled();
    await userEvent.click(close);
    expect(h.close).toHaveBeenCalledWith({ month: '2025-02-01', reasons: { uncategorized: { reason: 'Two small lines', count: 2 } }, includeEarlier: false });
  });

  it('sends the sum of the counts of all months with the reason', async () => {
    h.months = [{ period_start: '2025-02-01', is_closed: false, closed_at: null }];
    h.checks = [
      ...allDone.map((c) => (c.check_key === 'uncategorized' ? { ...item('uncategorized', 'open', true, '2025-01-01'), count: 3 } : { ...c, period_start: '2025-01-01' })),
      ...allDone.map((c) => (c.check_key === 'uncategorized' ? item('uncategorized', 'open', true) : c)),
    ];
    render(<MonthClosePanel />);
    await userEvent.click(screen.getByRole('button', { name: /review february 2025/i }));
    await userEvent.type(screen.getByRole('textbox', { name: /reason/i }), 'Small lines');
    await userEvent.click(screen.getByRole('button', { name: /^close 2 months/i }));
    expect(h.close).toHaveBeenCalledWith({ month: '2025-02-01', reasons: { uncategorized: { reason: 'Small lines', count: 5 } }, includeEarlier: true });
  });

  it('permits a reason when the only open account is a card with an earlier statement', async () => {
    h.months = [{ period_start: '2025-02-01', is_closed: false, closed_at: null }];
    // The complete month cannot be waived. Only the open row counts.
    h.checks = [
      ...allDone.map((c) => ({ ...c, period_start: '2025-01-01' })),
      ...allDone.map((c) => (c.check_key === 'reconciliations' ? item('reconciliations', 'open', true) : c)),
    ];
    render(<MonthClosePanel />);
    await userEvent.click(screen.getByRole('button', { name: /review february 2025/i }));
    expect(screen.getByRole('textbox', { name: /reason/i })).toBeInTheDocument();
  });

  it('shows the late card lines as a warning that does not block', async () => {
    h.checks = allDone.map((c) => (c.check_key === 'reconciliations' ? { ...c, count: 2, detail: 'Test Card: 2 lines, total 37.00' } : c));
    render(<MonthClosePanel />);
    await userEvent.click(screen.getByRole('button', { name: /review february 2025/i }));
    expect(screen.getByText('Test Card: 2 lines, total 37.00')).toBeInTheDocument();
    expect(screen.getByText(/done, with a warning/i)).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByRole('button', { name: /^close february 2025/i })).toBeEnabled();
  });

  it('gives no reason field for an open reconciliation', async () => {
    h.checks = allDone.map((c) => (c.check_key === 'reconciliations' ? item('reconciliations', 'open', false) : c));
    render(<MonthClosePanel />);
    await userEvent.click(screen.getByRole('button', { name: /review february 2025/i }));
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByRole('button', { name: /^close february 2025/i })).toBeDisabled();
  });

  it('closes the earlier open months in one action', async () => {
    h.months = [{ period_start: '2025-02-01', is_closed: false, closed_at: null }];
    h.checks = [...allDone.map((c) => ({ ...c, period_start: '2025-01-01' })), ...allDone];
    render(<MonthClosePanel />);
    await userEvent.click(screen.getByRole('button', { name: /review february 2025/i }));
    await userEvent.click(screen.getByRole('button', { name: /^close 2 months/i }));
    expect(h.close).toHaveBeenCalledWith({ month: '2025-02-01', reasons: {}, includeEarlier: true });
  });

  it('reopens the last closed month only with a reason', async () => {
    render(<MonthClosePanel />);
    await userEvent.click(screen.getByRole('button', { name: /reopen january 2025/i }));
    const confirm = screen.getByRole('button', { name: /^reopen month/i });
    expect(confirm).toBeDisabled();
    await userEvent.type(screen.getByRole('textbox', { name: /reason/i }), 'Late bill');
    await userEvent.click(confirm);
    expect(h.reopen).toHaveBeenCalledWith({ month: '2025-01-01', reason: 'Late bill' });
  });
});
