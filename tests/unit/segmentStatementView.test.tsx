import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, fireEvent } from '@testing-library/react';

import { SegmentStatement } from '@/components/ledger-segments/SegmentStatement';
import { pivotSegmentRows, type SegmentExportRow } from '@/lib/accounting/segmentStatement';

const state = vi.hoisted(() => ({ segments: [] as unknown[], statement: undefined as unknown, canEdit: true, error: null as Error | null }));

vi.mock('@/hooks/usePermissions', () => ({ usePermissions: () => ({ hasCapability: () => state.canEdit }) }));
vi.mock('@/components/ledger-segments/SegmentSettingsDialog', () => ({ SegmentSettingsDialog: () => null }));
vi.mock('@/hooks/useLedgerSegments', async (original) => ({
  ...(await original<typeof import('@/hooks/useLedgerSegments')>()),
  useLedgerSegments: () => ({ data: state.segments, isLoading: false, error: null }),
  useExportLayouts: () => ({ data: [] }),
  useSegmentStatement: () => ({ data: state.statement, isLoading: false, error: state.error }),
}));

const row = (order: number, type: SegmentExportRow['row_type'], label: string, column: number, amount: number, direct: number, key: string | null = null): SegmentExportRow => ({
  row_order: order, row_type: type, label, code: null, account_id: null, line_key: key, column_order: column,
  column_type: column === 1 ? 'segment' : column === 2 ? 'shared' : 'total', segment_id: column === 1 ? 's1' : null,
  segment_name: ['', 'Noodle Example', 'Shared', 'Total'][column], amount, direct_amount: direct,
});

const props = { restaurantId: 'r1', restaurantName: 'Example Kitchen', dateFrom: new Date(2026, 2, 1), dateTo: new Date(2026, 4, 31) };

describe('SegmentStatement', () => {
  beforeEach(() => {
    state.canEdit = true;
    state.error = null;
    state.segments = [{ id: 's1', kind: 'brand', name: 'Noodle Example', sort_order: 1, is_active: true }];
    state.statement = pivotSegmentRows([
      row(1, 'account', 'Rent', 1, 100, 0), row(1, 'account', 'Rent', 2, 40, 140), row(1, 'account', 'Rent', 3, 140, 140),
      row(2, 'share', 'Share of net sales 2026-05', 1, 0, 0, 'share:2026-05'),
      row(2, 'share', 'Share of net sales 2026-05', 2, 1, 0, 'share:2026-05'),
      row(2, 'share', 'Share of net sales 2026-05', 3, 1, 0, 'share:2026-05'),
    ]);
  });

  const cells = () => within(screen.getByRole('row', { name: /Rent/ })).getAllByRole('cell').map((cell) => cell.textContent);

  it('shows the amounts after the division, and before it when the switch is off', () => {
    render(<SegmentStatement {...props} />);
    expect(cells()).toEqual(['$100.00', '$40.00', '$140.00']);
    fireEvent.click(screen.getByRole('switch', { name: 'Divide Shared amounts by net sales' }));
    expect(cells()).toEqual(['$0.00', '$140.00', '$140.00']);
  });

  it('shows the percentages and names a month that is not divided', () => {
    render(<SegmentStatement {...props} />);
    expect(screen.getByRole('row', { name: /Share of net sales 2026-05/ })).toHaveTextContent('100.0%');
    expect(screen.getByRole('status')).toHaveTextContent('2026-05');
  });

  it('says that Shared amounts round in each report, only when they are divided', () => {
    render(<SegmentStatement {...props} />);
    expect(screen.getByText(/round to cents in each report/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('switch', { name: 'Divide Shared amounts by net sales' }));
    expect(screen.queryByText(/round to cents in each report/)).not.toBeInTheDocument();
  });

  it('shows a negative amount in the format of the other statements', () => {
    state.statement = pivotSegmentRows([row(1, 'account', 'Rent', 1, -3.21, 0), row(1, 'account', 'Rent', 2, 0, 0), row(1, 'account', 'Rent', 3, -3.21, 0)]);
    render(<SegmentStatement {...props} />);
    expect(cells()).toEqual(['-$3.21', '$0.00', '-$3.21']);
  });

  it('offers the first brand only to a user who can add it', () => {
    state.segments = [];
    const { unmount } = render(<SegmentStatement {...props} />);
    expect(screen.getByRole('button', { name: 'Add a brand' })).toBeInTheDocument();
    unmount();
    state.canEdit = false;
    render(<SegmentStatement {...props} />);
    expect(screen.queryByRole('button', { name: 'Add a brand' })).not.toBeInTheDocument();
  });

  it('shows the error of the report', () => {
    state.error = new Error('no access');
    render(<SegmentStatement {...props} />);
    expect(screen.getByRole('alert')).toHaveTextContent('no access');
  });
});
