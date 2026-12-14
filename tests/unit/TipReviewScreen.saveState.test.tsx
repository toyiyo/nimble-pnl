import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { TipReviewScreen } from '@/components/tips/TipReviewScreen';
import type { TipShare } from '@/utils/tipPooling';

const shares: TipShare[] = [
  { employeeId: '1', name: 'Server Sam', hours: 8, role: 'Server', amountCents: 10000 },
];

const baseProps = {
  totalTipsCents: 10000,
  initialShares: shares,
  shareMethod: 'hours' as const,
  onApprove: vi.fn(),
  onSaveDraft: vi.fn(),
};

describe('TipReviewScreen save state', () => {
  it('shows "Saving..." and disables the buttons while a save runs', () => {
    render(<TipReviewScreen {...baseProps} isSaving />);
    expect(screen.getByRole('button', { name: 'Saving...' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Save as draft' })).toBeDisabled();
  });

  it('disables the buttons with no "Saving..." while the data loads', () => {
    render(<TipReviewScreen {...baseProps} isSaveBlocked />);
    expect(screen.queryByText('Saving...')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Approve tips' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Save as draft' })).toBeDisabled();
  });

  it('enables the buttons when no save runs and no data loads', () => {
    render(<TipReviewScreen {...baseProps} />);
    expect(screen.getByRole('button', { name: 'Approve tips' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Save as draft' })).toBeEnabled();
  });
});
