import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { InvoiceDateNote } from '@/components/pending-outflows/InvoiceDateNote';
import type { ExpenseDateCheck } from '../../supabase/functions/_shared/invoiceDateCheck';

const ok: ExpenseDateCheck = { level: 'ok', kind: null, ageDays: 0, suggestedDate: null };

describe('InvoiceDateNote', () => {
  it('keeps an empty output (role status) wrapper with the id for an ok date', () => {
    render(<InvoiceDateNote id="date-note" check={ok} />);
    const status = screen.getByRole('status');
    expect(status).toHaveAttribute('id', 'date-note');
    expect(status).toBeEmptyDOMElement();
  });

  it('shows the year correction as muted text', () => {
    render(
      <InvoiceDateNote
        id="date-note"
        check={ok}
        correction={{ from: '2026-12-03', to: '2025-12-03', raw: '12/03/25' }}
      />,
    );
    const text = screen.getByText('Year read as 2025 from “12/03/25”.');
    expect(text).toHaveClass('text-[13px]', 'text-muted-foreground');
  });

  it('shows an amber note for an old date with the age in months', () => {
    const check: ExpenseDateCheck = { level: 'note', kind: 'old', ageDays: 160, suggestedDate: null };
    render(<InvoiceDateNote id="date-note" check={check} />);
    const text = screen.getByText('This invoice is 5 months old. Check the date.');
    expect(text.closest('.bg-amber-500\\/10')).not.toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('shows an amber note for a future date', () => {
    const check: ExpenseDateCheck = { level: 'note', kind: 'future', ageDays: -3, suggestedDate: null };
    render(<InvoiceDateNote id="date-note" check={check} />);
    expect(screen.getByText('This date is in the future. Check the date.')).toBeInTheDocument();
  });

  it('shows the confirm text and a "Use …" button that sends the suggested date', () => {
    const onUse = vi.fn();
    const check: ExpenseDateCheck = {
      level: 'confirm',
      kind: 'old',
      ageDays: 7678,
      suggestedDate: '2026-12-03',
    };
    render(<InvoiceDateNote id="date-note" check={check} date="2005-12-03" onUseSuggestedDate={onUse} />);
    expect(
      screen.getByText('This invoice is dated Dec 3, 2005, 21 years ago. Check the year.'),
    ).toBeInTheDocument();
    const button = screen.getByRole('button', { name: 'Use Dec 3, 2026' });
    expect(button).toHaveAttribute('type', 'button');
    fireEvent.click(button);
    expect(onUse).toHaveBeenCalledWith('2026-12-03');
  });

  it('uses the singular "year" for a date about 1 year old', () => {
    const check: ExpenseDateCheck = { level: 'confirm', kind: 'old', ageDays: 400, suggestedDate: null };
    render(<InvoiceDateNote id="date-note" check={check} date="2025-11-06" />);
    expect(
      screen.getByText('This invoice is dated Nov 6, 2025, 1 year ago. Check the year.'),
    ).toBeInTheDocument();
  });

  it('counts calendar years, not 365.25-day periods', () => {
    // 2024-12-12 to 2026-12-12 is 730 days and two calendar years.
    const check: ExpenseDateCheck = { level: 'confirm', kind: 'old', ageDays: 730, suggestedDate: null };
    render(<InvoiceDateNote id="date-note" check={check} date="2024-12-12" />);
    expect(
      screen.getByText('This invoice is dated Dec 12, 2024, 2 years ago. Check the year.'),
    ).toBeInTheDocument();
  });

  it('counts 1 year when the anniversary is not yet reached', () => {
    // 2024-12-13 to 2026-12-12 is 729 days: one full calendar year.
    const check: ExpenseDateCheck = { level: 'confirm', kind: 'old', ageDays: 729, suggestedDate: null };
    render(<InvoiceDateNote id="date-note" check={check} date="2024-12-13" />);
    expect(
      screen.getByText('This invoice is dated Dec 13, 2024, 1 year ago. Check the year.'),
    ).toBeInTheDocument();
  });

  it('shows no "Use …" button for a confirm date with no suggestion', () => {
    const check: ExpenseDateCheck = { level: 'confirm', kind: 'future', ageDays: -800, suggestedDate: null };
    render(<InvoiceDateNote id="date-note" check={check} date="2029-02-20" onUseSuggestedDate={vi.fn()} />);
    expect(
      screen.getByText('This invoice is dated Feb 20, 2029, more than 1 year in the future. Check the year.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('hides the icon from screen readers', () => {
    const check: ExpenseDateCheck = { level: 'note', kind: 'future', ageDays: -3, suggestedDate: null };
    const { container } = render(<InvoiceDateNote id="date-note" check={check} />);
    const icon = container.querySelector('svg');
    expect(icon).toHaveAttribute('aria-hidden', 'true');
  });

  it('does not throw for an interim year such as 0002 while the user types', () => {
    const check: ExpenseDateCheck = { level: 'confirm', kind: 'old', ageDays: 739000, suggestedDate: '2026-12-03' };
    render(<InvoiceDateNote id="date-note" check={check} date="0002-12-03" onUseSuggestedDate={vi.fn()} />);
    expect(screen.getByText(/This invoice is dated 0002-12-03,/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Use Dec 3, 2026' })).toBeInTheDocument();
  });
});
