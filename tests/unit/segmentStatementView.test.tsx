import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within, fireEvent } from '@testing-library/react';

import { SegmentStatement } from '@/components/ledger-segments/SegmentStatement';
import { pivotSegmentRows, type SegmentExportRow } from '@/lib/accounting/segmentStatement';

const state = vi.hoisted(() => ({
  setup: { step: 'check', finished_at: '2026-01-01' } as { step: string; finished_at: string | null } | null,
  segments: [] as unknown[], registers: [] as unknown[], statement: undefined as unknown, canEdit: true, error: null as Error | null,
}));
const saveSetup = vi.hoisted(() => vi.fn());
const onOpenSetup = vi.fn();

vi.mock('@/hooks/useRestaurantClock', () => ({ useRestaurantClock: () => ({ toBusinessDay: (value: string) => value.slice(0, 10) }) }));
vi.mock('@/hooks/usePermissions', () => ({ usePermissions: () => ({ hasCapability: () => state.canEdit }) }));
vi.mock('@/components/ledger-segments/SegmentSettingsDialog', () => ({ SegmentSettingsDialog: () => null }));
vi.mock('@/hooks/useSegmentSetup', () => ({
  useSetupState: () => ({ data: state.setup, isSuccess: true }),
  useSaveSetupState: () => ({ mutate: saveSetup, isPending: false }),
  useSegmentRegisters: () => ({ data: state.registers }),
}));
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

const props = { restaurantId: 'r1', restaurantName: 'Example Kitchen', dateFrom: new Date(2026, 2, 1), dateTo: new Date(2026, 4, 31), onOpenSetup };

describe('SegmentStatement', () => {
  beforeEach(() => {
    state.canEdit = true;
    state.registers = [{ pos_system: 'toast', is_set: true }];
    state.setup = { step: 'check', finished_at: '2026-01-01' };
    onOpenSetup.mockClear();
    state.error = null;
    state.segments = [{ id: 's1', kind: 'brand', name: 'Noodle Example', sort_order: 1, is_active: true, created_at: '2026-06-20T18:00:00Z' }];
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
    expect(screen.getByRole('row', { name: /Share of net sales May 2026/ })).toHaveTextContent('100.0%');
    expect(screen.getByRole('status')).toHaveTextContent(/In May 2026, the sales of the brands are zero or less/);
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

  it('explains the report, and offers the setup only to a user who can do it', () => {
    state.segments = [];
    const { unmount } = render(<SegmentStatement {...props} />);
    expect(screen.getByRole('heading', { name: 'Who does not need it' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Start the setup' }));
    expect(onOpenSetup).toHaveBeenCalled();
    unmount();
    state.canEdit = false;
    render(<SegmentStatement {...props} />);
    expect(screen.queryByRole('button', { name: 'Start the setup' })).not.toBeInTheDocument();
    expect(screen.getByText('The owner or the accountant can set this up.')).toBeInTheDocument();
  });

  it('says what Shared is, with and without the division', () => {
    render(<SegmentStatement {...props} />);
    expect(screen.getByText(/Shared holds the amounts for all brands, such as rent/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('switch', { name: 'Divide Shared amounts by net sales' }));
    expect(screen.getByText(/Turn the switch on to divide them by sales/)).toBeInTheDocument();
  });

  it('shows what is next until the owner finishes or hides the guide', () => {
    state.setup = { step: 'costs', finished_at: null };
    const { unmount } = render(<SegmentStatement {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Continue the setup' }));
    expect(onOpenSetup).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Hide' }));
    expect(saveSetup).toHaveBeenCalledWith({ step: 'check', isFinished: true });
    unmount();
    state.setup = null;
    const old = render(<SegmentStatement {...props} />);
    expect(screen.getByText('A guide helps you to check the setup')).toBeInTheDocument();
    old.unmount();
    state.setup = { step: 'costs', finished_at: null };
    state.canEdit = false;
    render(<SegmentStatement {...props} />);
    expect(screen.queryByRole('button', { name: 'Continue the setup' })).not.toBeInTheDocument();
  });

  describe('a month that is not divided', () => {
    /** The net sales of the brand and of Shared in one month. */
    const month = (brand: number, shared: number, key = '2026-05') => pivotSegmentRows([
      row(1, 'account', 'Rent', 1, 0, 0), row(1, 'account', 'Rent', 2, 140, 140), row(1, 'account', 'Rent', 3, 140, 140),
      ...[[1, 0, brand], [2, 1, shared], [3, 1, brand + shared]].map(([column, part, sales]) => row(2, 'share', `Share of net sales ${key} (not divided)`, column, part, sales, `share:${key}`)),
    ]);

    it('sales from before the brands: explains it, says that the total is correct, and offers the past entries', () => {
      state.statement = month(0, 900);
      render(<SegmentStatement {...props} />);
      const note = screen.getByRole('note');
      expect(note).toHaveTextContent('The sales of May 2026 have no brand yet');
      expect(note).toHaveTextContent('You added the brands on June 20, 2026, and they count only for new entries.');
      expect(note).toHaveTextContent('This is not an error. The total is correct.');
      expect(screen.queryByText(/zero or less/)).not.toBeInTheDocument();
      expect(document.body).not.toHaveTextContent('2026-05');
      fireEvent.click(screen.getByRole('button', { name: 'Apply the brands to past entries' }));
      expect(onOpenSetup).toHaveBeenCalledWith('check');
    });

    it('names with no answer for a register: asks for the registers first, because nothing can change yet', () => {
      state.registers = [{ pos_system: 'toast', is_set: false }];
      state.statement = month(0, 900);
      render(<SegmentStatement {...props} />);
      expect(screen.getByRole('note')).toHaveTextContent('You added the brands on June 20, 2026');
      expect(screen.queryByRole('button', { name: 'Apply the brands to past entries' })).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Choose the registers of each brand' }));
      expect(onOpenSetup).toHaveBeenCalledWith('registers');
    });

    it('sales after the start of the brands: asks for the registers', () => {
      state.statement = month(0, 900, '2026-07');
      render(<SegmentStatement {...props} />);
      expect(screen.getByRole('note')).not.toHaveTextContent('You added the brands');
      fireEvent.click(screen.getByRole('button', { name: 'Choose the registers of each brand' }));
      expect(onOpenSetup).toHaveBeenCalledWith('registers');
    });

    it('a user who cannot do the setup reads who can', () => {
      state.canEdit = false;
      state.statement = month(0, 900);
      render(<SegmentStatement {...props} />);
      expect(screen.getByRole('note')).toHaveTextContent('The owner or the accountant can apply the brands to past entries.');
      expect(within(screen.getByRole('note')).queryByRole('button')).not.toBeInTheDocument();
    });

    it('brand sales of zero or below: a plain reason', () => {
      state.statement = month(-20, 900);
      render(<SegmentStatement {...props} />);
      expect(screen.queryByRole('note')).not.toBeInTheDocument();
      expect(screen.getByRole('status')).toHaveTextContent('In May 2026, the sales of the brands are zero or less. So the report cannot divide the shared amounts of that month. They stay in the Shared column.');
    });
  });

  it('shows the error of the report', () => {
    state.error = new Error('no access');
    render(<SegmentStatement {...props} />);
    expect(screen.getByRole('alert')).toHaveTextContent('no access');
  });
});
