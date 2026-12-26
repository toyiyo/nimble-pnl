import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { OpeningOverlapNotice } from '@/components/journal-entries/OpeningOverlapNotice';

const state = vi.hoisted(() => ({
  opening: undefined as unknown, overlap: undefined as unknown, canView: true, openingArgs: [] as unknown[], overlapArgs: [] as unknown[],
}));
vi.mock('@/hooks/useOpeningBalances', () => ({
  useCurrentOpening: (...args: unknown[]) => { state.openingArgs = args; return { data: state.opening }; },
  useOpeningOverlap: (...args: unknown[]) => { state.overlapArgs = args; return { data: state.overlap }; },
}));
vi.mock('@/hooks/usePermissions', () => ({ usePermissions: () => ({ hasCapability: () => state.canView }) }));

const show = () => render(<MemoryRouter><OpeningOverlapNotice restaurantId="r1" /></MemoryRouter>);

beforeEach(() => {
  state.opening = { id: 'e1', entry_date: '2025-12-31', isTrialBalance: true, lines: [] };
  state.overlap = { entry_count: 3 };
  state.canView = true;
});

describe('OpeningOverlapNotice', () => {
  it('shows the number of entries, the date and a link to the opening balances', () => {
    show();
    expect(screen.getByRole('status')).toHaveTextContent('3 entries on or before 2025-12-31');
    expect(screen.getByRole('link', { name: 'Check the opening balances' })).toHaveAttribute('href', '/journal-entries?tab=opening');
    expect(state.overlapArgs).toEqual(['r1', '2025-12-31']);
  });
  it('uses the singular for one entry', () => {
    state.overlap = { entry_count: 1 };
    show();
    expect(screen.getByRole('status')).toHaveTextContent('1 entry on or before');
  });
  it.each([
    ['no overlap', () => { state.overlap = { entry_count: 0 }; }],
    ['no data yet', () => { state.overlap = undefined; }],
    ['no opening entry', () => { state.opening = null; }],
    // The page has its own notice for the old single number.
    ['the old single number', () => { state.opening = { id: 'e1', entry_date: '2025-12-31', isTrialBalance: false, lines: [] }; }],
  ])('shows nothing with %s', (_name, change) => {
    change();
    show();
    expect(screen.queryByRole('status')).toBeNull();
  });
  it('sends no query for a user who cannot view the transactions', () => {
    state.canView = false;
    state.opening = undefined;
    show();
    expect(state.openingArgs).toEqual([undefined]);
    expect(state.overlapArgs).toEqual([undefined, '']);
  });
});
