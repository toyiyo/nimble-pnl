/**
 * "Today" highlight for the desktop schedule grid header cell.
 *
 * Design: docs/superpowers/specs/2026-07-19-schedule-calendar-readability-design.md
 * §1 "Today" highlight (desktop grid) — filled `primary` date circle, a small
 * "Today" badge, and (via `TODAY_HEADER_CAP_RULE_CLASS`, applied by the
 * caller on the `<th>`) a 3px inset cap rule. Replaces the pulsing dot.
 */
import React from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import {
  ScheduleDayHeaderContent,
  TODAY_HEADER_CAP_RULE_CLASS,
} from '@/pages/SchedulingDayHeaderContent';
import { parseDateOnly } from '@/lib/dateOnly';
import { hourExceptionHeaderAriaText } from '@/lib/hourExceptions';

// `day` is a calendar day (case (a) — see tz-sweep-common.md), the same as the
// `weekDays` array `Scheduling.tsx` builds via `eachDayOfInterval`: a Date
// anchored at LOCAL midnight, rendered with `format()`'s local fields. Anchoring
// these fixtures at a UTC instant instead (`new Date('2026-07-19T12:00:00Z')`)
// made the day itself ambiguous across zones — under a host east of UTC+12 that
// instant's local calendar date is already the 20th, one day past what the
// fixture name claims, which is what broke this test under Auckland. Building
// via `parseDateOnly` keeps the fixture TZ-invariant, matching how the real
// `day` prop is constructed.
const TODAY = parseDateOnly('2026-07-19');
const OTHER_DAY = parseDateOnly('2026-07-14');

describe('TODAY_HEADER_CAP_RULE_CLASS', () => {
  it('is the 3px inset primary cap rule shadow utility', () => {
    expect(TODAY_HEADER_CAP_RULE_CLASS).toBe('shadow-[inset_0_3px_0_hsl(var(--primary))]');
  });
});

describe('ScheduleDayHeaderContent', () => {
  it('renders a filled primary circle around the day number when today', () => {
    render(<ScheduleDayHeaderContent day={TODAY} isToday />);
    const dayNumber = screen.getByText('19');
    expect(dayNumber).toHaveClass('bg-primary', 'text-primary-foreground', 'rounded-full');
  });

  it('renders a "Today" badge when today', () => {
    render(<ScheduleDayHeaderContent day={TODAY} isToday />);
    const badge = screen.getByText('Today');
    expect(badge).toHaveClass('bg-primary', 'text-primary-foreground');
  });

  it('does not use animate-pulse anywhere (replaces the pulsing dot)', () => {
    const { container } = render(<ScheduleDayHeaderContent day={TODAY} isToday />);
    expect(container.querySelector('.animate-pulse')).toBeNull();
  });

  it('does not render a circle fill or "Today" badge on non-today days', () => {
    render(<ScheduleDayHeaderContent day={OTHER_DAY} isToday={false} />);
    expect(screen.queryByText('Today')).toBeNull();
    const dayNumber = screen.getByText('14');
    expect(dayNumber).not.toHaveClass('bg-primary');
  });

  it('applies emphasis (selectionMode) styling independent of today', () => {
    render(<ScheduleDayHeaderContent day={OTHER_DAY} isToday={false} emphasize />);
    const weekday = screen.getByText('Tue');
    expect(weekday).toHaveClass('font-semibold');
  });
});

describe('ScheduleDayHeaderContent footer', () => {
  it('renders the footer node under the date', () => {
    render(<ScheduleDayHeaderContent day={OTHER_DAY} isToday={false} footer={<span>Labor 24%</span>} />);
    expect(screen.getByText('Labor 24%')).toBeInTheDocument();
  });

  it('renders no footer by default', () => {
    render(<ScheduleDayHeaderContent day={OTHER_DAY} isToday={false} />);
    expect(screen.queryByText(/Labor/)).not.toBeInTheDocument();
  });
});

// Hour exception pill. Design: docs/superpowers/specs/2026-11-28-restaurant-hour-exceptions-design.md
describe('ScheduleDayHeaderContent hour exception pill', () => {
  const base = {
    id: 'ex-1',
    restaurant_id: 'r-1',
    exception_date: '2026-07-14',
    open_time: null,
    close_time: null,
    label: null,
    created_by: null,
    created_at: '2026-07-01T00:00:00Z',
    updated_at: '2026-07-01T00:00:00Z',
  };

  it('shows no pill when there is no exception', () => {
    render(<ScheduleDayHeaderContent day={OTHER_DAY} isToday={false} />);
    expect(screen.queryByText('Closed')).not.toBeInTheDocument();
  });

  it('shows a destructive "Closed" pill for a closed day', () => {
    render(
      <ScheduleDayHeaderContent day={OTHER_DAY} isToday={false} exception={{ ...base, kind: 'closed' }} />,
    );
    const pill = screen.getByText('Closed');
    expect(pill).toHaveClass('bg-destructive/10', 'text-destructive-strong');
  });

  it('shows a warning "Closes 3:00 PM" pill for an early close', () => {
    render(
      <ScheduleDayHeaderContent
        day={OTHER_DAY}
        isToday={false}
        exception={{ ...base, kind: 'early_close', close_time: '15:00:00' }}
      />,
    );
    expect(screen.getByText('Closes 3:00 PM')).toHaveClass('bg-warning/10', 'text-warning-strong');
  });

  it('shows a warning "Opens 2:00 PM" pill for a late open', () => {
    render(
      <ScheduleDayHeaderContent
        day={OTHER_DAY}
        isToday={false}
        exception={{ ...base, kind: 'late_open', open_time: '14:00:00' }}
      />,
    );
    expect(screen.getByText('Opens 2:00 PM')).toHaveClass('bg-warning/10', 'text-warning-strong');
  });

  it('makes the pill focusable outside selection mode', () => {
    render(
      <ScheduleDayHeaderContent
        day={OTHER_DAY}
        isToday={false}
        exception={{ ...base, kind: 'closed', label: 'Christmas' }}
      />,
    );
    expect(screen.getByText('Closed')).toHaveAttribute('tabindex', '0');
  });

  it('does not make the pill focusable in selection mode', () => {
    render(
      <ScheduleDayHeaderContent
        day={OTHER_DAY}
        isToday={false}
        emphasize
        exception={{ ...base, kind: 'closed', label: 'Christmas' }}
      />,
    );
    expect(screen.getByText('Closed')).not.toHaveAttribute('tabindex');
  });
});

describe('hourExceptionHeaderAriaText', () => {
  it('adds the exception text and the label', () => {
    expect(
      hourExceptionHeaderAriaText({ kind: 'closed', open_time: null, close_time: null, label: 'Christmas' }),
    ).toBe(' Closed, Christmas.');
  });

  it('adds only the exception text when there is no label', () => {
    expect(
      hourExceptionHeaderAriaText({ kind: 'early_close', open_time: null, close_time: '15:00:00', label: null }),
    ).toBe(' Closes 3:00 PM.');
  });

  it('returns an empty string when there is no exception', () => {
    expect(hourExceptionHeaderAriaText(undefined)).toBe('');
  });
});
