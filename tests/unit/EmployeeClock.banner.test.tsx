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
import { EnableNotificationsBanner } from '@/components/EnableNotificationsBanner';

const CLOCK_TEXT = 'Get a reminder when you forget to clock in or out.';
const DEFAULT_TEXT = 'Enable notifications to know immediately when your shifts change';

const CLOCK_TITLE = 'Turn on clock reminders';
const DEFAULT_TITLE = 'Get instant shift updates';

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
    const banner = screen.getByText(CLOCK_TEXT);
    const statusBadge = screen.getByText('Clocked Out');

    expect(isBefore(header, banner)).toBe(true);
    expect(isBefore(banner, statusBadge)).toBe(true);
  });

  it('shows the clock text and not the default text', () => {
    render(<EmployeeClock />);

    expect(screen.getByText(CLOCK_TEXT)).toBeInTheDocument();
    expect(screen.queryByText(DEFAULT_TEXT)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Enable' })).toBeInTheDocument();
  });

  it('shows a title that agrees with the clock text', () => {
    render(<EmployeeClock />);

    expect(screen.getByText(CLOCK_TITLE)).toBeInTheDocument();
    expect(screen.queryByText(DEFAULT_TITLE)).not.toBeInTheDocument();
  });

  it('keeps the default text when a screen gives no description', () => {
    render(<EnableNotificationsBanner />);

    expect(screen.getByText(DEFAULT_TEXT)).toBeInTheDocument();
    expect(screen.getByText(DEFAULT_TITLE)).toBeInTheDocument();
  });
});
