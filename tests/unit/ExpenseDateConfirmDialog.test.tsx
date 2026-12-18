import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { ExpenseDateConfirmDialog } from '@/components/pending-outflows/ExpenseDateConfirmDialog';
import type { ExpenseDateCheck } from '../../supabase/functions/_shared/invoiceDateCheck';

const oldWithSuggestion: ExpenseDateCheck = {
  level: 'confirm',
  kind: 'old',
  ageDays: 7678,
  suggestedDate: '2026-12-03',
};
const oldNoSuggestion: ExpenseDateCheck = { ...oldWithSuggestion, suggestedDate: null };
const future: ExpenseDateCheck = { level: 'confirm', kind: 'future', ageDays: -800, suggestedDate: null };

function setup(overrides: Partial<React.ComponentProps<typeof ExpenseDateConfirmDialog>> = {}) {
  const props = {
    open: true,
    onOpenChange: vi.fn(),
    check: oldWithSuggestion,
    date: '2005-12-03',
    isPending: false,
    onUseSuggestedDate: vi.fn(),
    onKeepDate: vi.fn(),
    ...overrides,
  };
  render(<ExpenseDateConfirmDialog {...props} />);
  return props;
}

describe('ExpenseDateConfirmDialog', () => {
  it('shows the title and the text for an old date', () => {
    setup();
    expect(screen.getByText('Check the invoice date')).toHaveClass('text-[17px]', 'font-semibold');
    expect(
      screen.getByText('This invoice is dated Dec 3, 2005. That is more than 1 year ago. Is this date correct?'),
    ).toHaveClass('text-[13px]', 'text-muted-foreground');
  });

  it('shows the text for a future date', () => {
    setup({ check: future, date: '2029-01-05' });
    expect(
      screen.getByText(
        'This invoice is dated Jan 5, 2029. That is more than 1 year in the future. Is this date correct?',
      ),
    ).toBeInTheDocument();
  });

  it('shows Use, Keep and Cancel buttons when a suggestion exists', () => {
    setup();
    expect(screen.getByRole('button', { name: 'Use Dec 3, 2026' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Keep Dec 3, 2005' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
  });

  // QA bug B1: AlertDialogAction adds the default button classes first. The
  // outline variant has no base text color, so text-primary-foreground stayed
  // and the Keep label was light text on a light background.
  it('gives the Keep button a readable text color, not the primary text color', () => {
    setup();
    const keep = screen.getByRole('button', { name: 'Keep Dec 3, 2005' });
    expect(keep).toHaveClass('bg-background', 'text-foreground');
    expect(keep).not.toHaveClass('text-primary-foreground');
    expect(keep).not.toHaveClass('bg-primary');
  });

  it('does not show the Use button when no suggestion exists', () => {
    setup({ check: oldNoSuggestion });
    expect(screen.queryByRole('button', { name: /^Use / })).toBeNull();
    expect(screen.getByRole('button', { name: 'Keep Dec 3, 2005' })).toBeInTheDocument();
  });

  it('calls onUseSuggestedDate with the suggestion and keeps the dialog open', () => {
    const props = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Use Dec 3, 2026' }));
    expect(props.onUseSuggestedDate).toHaveBeenCalledWith('2026-12-03');
    expect(props.onOpenChange).not.toHaveBeenCalled();
  });

  it('calls onKeepDate and keeps the dialog open', () => {
    const props = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Keep Dec 3, 2005' }));
    expect(props.onKeepDate).toHaveBeenCalledTimes(1);
    expect(props.onOpenChange).not.toHaveBeenCalled();
  });

  it('closes the dialog on Cancel without a save', () => {
    const props = setup();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(props.onOpenChange).toHaveBeenCalledWith(false);
    expect(props.onKeepDate).not.toHaveBeenCalled();
    expect(props.onUseSuggestedDate).not.toHaveBeenCalled();
  });

  it('disables all three buttons while the save runs', () => {
    setup({ isPending: true });
    expect(screen.getByRole('button', { name: 'Use Dec 3, 2026' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Keep Dec 3, 2005' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
  });

  it('puts the first focus on Cancel', () => {
    setup();
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();
  });

  it('does not throw for an interim year such as 0020 while the user types', () => {
    setup({ date: '0020-12-03' });
    expect(screen.getByRole('button', { name: 'Keep 0020-12-03' })).toBeInTheDocument();
  });
});
