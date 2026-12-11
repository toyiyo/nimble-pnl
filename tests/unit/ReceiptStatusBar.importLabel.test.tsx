import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { ReceiptStatusBar } from '@/components/receipt/ReceiptStatusBar';

const baseProps = {
  vendorName: 'Sysco',
  purchaseDate: '2026-12-01',
  totalAmount: 120,
  readyCount: 3,
  needsReviewCount: 0,
  skippedCount: 0,
  totalCount: 3,
  isImporting: false,
  isImported: false,
  onImport: vi.fn(),
  showAutoApproved: false,
  onToggleAutoApproved: vi.fn(),
};

describe('ReceiptStatusBar importLabel', () => {
  it('shows the default label when importLabel is not set', () => {
    render(<ReceiptStatusBar {...baseProps} />);
    expect(screen.getByRole('button', { name: /Import 3 Items/ })).toBeInTheDocument();
  });

  it('shows the importLabel when it is set', () => {
    render(<ReceiptStatusBar {...baseProps} importLabel="Import + add expense" />);
    expect(screen.getByRole('button', { name: /Import \+ add expense/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Import 3 Items/ })).not.toBeInTheDocument();
  });

  it('shows "Importing..." during the import, also with importLabel', () => {
    render(
      <ReceiptStatusBar {...baseProps} isImporting importLabel="Import + add expense" />,
    );
    expect(screen.getByRole('button', { name: /Importing\.\.\./ })).toBeInTheDocument();
  });
});
