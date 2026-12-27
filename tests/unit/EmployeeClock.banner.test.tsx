/**
 * The notification banner on the employee clock page.
 *
 * Design spec: docs/superpowers/specs/2026-12-24-punch-reminders-design.md
 * (section 3, "Reach").
 *
 * The real banner renders here. Only its web push hook is a mock.
 */
import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';

import EmployeeClock from '@/pages/EmployeeClock';

const DEFAULT_TEXT = 'Enable notifications to know immediately when your shifts change';
const DEFAULT_TITLE = 'Get instant shift updates';

// The release mode of punch reminders is off. The banner must not promise them.
const CLOCK_PROMISE = /reminder/i;

vi.mock('@/hooks/useWebPushSubscription', () => ({
  useWebPushSubscription: () => ({
    shouldShowBanner: true,
    subscribe: vi.fn(),
    dismiss: vi.fn(),
    isLoading: false,
  }),
}));

vi.mock('@/contexts/RestaurantContext', () => ({
  useRestaurantContext: () => ({
    selectedRestaurant: { restaurant_id: 'r1', restaurant: { name: 'Test Cafe' } },
  }),
}));

vi.mock('@/hooks/useTimePunches', () => ({
  useCurrentEmployee: () => ({ employee: { id: 'e1', name: 'Alice' }, loading: false }),
  useEmployeePunchStatus: () => ({ status: { is_clocked_in: false }, loading: false }),
  useCreateTimePunch: () => ({ mutate: vi.fn(), isPending: false }),
  useTimePunches: () => ({ punches: [] }),
}));

vi.mock('@/hooks/useGeofenceCheck', () => ({
  useGeofenceCheck: () => ({ checkLocation: vi.fn(), checking: false }),
}));

vi.mock('@/hooks/use-toast', () => ({
  useToast: () => ({ toast: vi.fn() }),
}));

/** True when `first` comes before `second` in the document. */
const isBefore = (first: Node, second: Node) =>
  Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);

describe('EmployeeClock notification banner', () => {
  it('shows the banner between the header card and the time card', () => {
    render(<EmployeeClock />);

    const header = screen.getByText('Welcome, Alice');
    const banner = screen.getByText(DEFAULT_TEXT);
    const statusBadge = screen.getByText('Clocked Out');

    expect(isBefore(header, banner)).toBe(true);
    expect(isBefore(banner, statusBadge)).toBe(true);
  });

  it('tells only about shift notifications and promises no clock reminder', () => {
    render(<EmployeeClock />);

    expect(screen.getByText(DEFAULT_TITLE)).toBeInTheDocument();
    expect(screen.getByText(DEFAULT_TEXT)).toBeInTheDocument();
    expect(screen.queryByText(CLOCK_PROMISE)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Enable' })).toBeInTheDocument();
  });
});
