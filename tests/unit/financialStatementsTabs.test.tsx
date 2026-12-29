import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

import FinancialStatements from '@/pages/FinancialStatements';

const state = vi.hoisted(() => ({
  query: {} as { data?: unknown[]; isSuccess: boolean; isError: boolean }, refetch: vi.fn(), restaurantId: 'r1',
}));

vi.mock('@/contexts/RestaurantContext', () => ({
  useRestaurantContext: () => ({ selectedRestaurant: { restaurant_id: state.restaurantId, role: 'manager', restaurant: { name: 'Example Kitchen' } }, restaurants: [] }),
}));
vi.mock('@/hooks/usePermissions', () => ({ usePermissions: () => ({ hasCapability: () => true }) }));
vi.mock('@/hooks/useRestaurantClock', () => ({ useRestaurantClock: () => ({ tz: 'America/Chicago', today: '2026-05-14' }) }));
vi.mock('@/hooks/useReconcileBalances', () => ({ useReconcileBalances: () => ({ mutate: vi.fn(), isPending: false }) }));
vi.mock('@/hooks/useReconciliationCheck', () => ({ useReconciliationCheck: () => ({ check: null }) }));
vi.mock('@/hooks/useLedgerSegments', () => ({ useLedgerSegments: () => ({ ...state.query, refetch: state.refetch }) }));
vi.mock('@/components/RestaurantSelector', () => ({ RestaurantSelector: () => null }));
vi.mock('@/components/financial-statements/IncomeStatement', () => ({ IncomeStatement: () => <p>The income statement</p> }));
vi.mock('@/components/financial-statements/BalanceSheet', () => ({ BalanceSheet: () => null }));
vi.mock('@/components/financial-statements/CashFlowStatement', () => ({ CashFlowStatement: () => null }));
vi.mock('@/components/financial-statements/TrialBalance', () => ({ TrialBalance: () => null }));
vi.mock('@/components/financial-statements/OperationsView', () => ({ OperationsView: () => null }));
vi.mock('@/components/journal-entries/OpeningOverlapNotice', () => ({ OpeningOverlapNotice: () => null }));
vi.mock('@/components/ledger-segments/SegmentStatement', () => ({ SegmentStatement: () => <p>The report by name</p> }));
vi.mock('@/components/ledger-segments/SegmentSetupDialog', () => ({
  SegmentSetupDialog: ({ open, onFinish }: { open: boolean; onFinish: () => void }) => (open ? <button onClick={onFinish}>Finish</button> : null),
}));

const page = () => <MemoryRouter><FinancialStatements /></MemoryRouter>;
const tabs = () => screen.getAllByRole('tab').map((tab) => tab.textContent);
const loaded = (kind?: string) => ({ data: kind ? [{ id: 's1', kind, name: 'North', is_active: true }] : [], isSuccess: true, isError: false });

describe('the tabs of the financial statements', () => {
  beforeEach(() => {
    state.query = loaded();
    state.restaurantId = 'r1';
    state.refetch.mockClear();
  });

  it('a restaurant with no names has no extra tab, and one line gives the way in', () => {
    const { rerender } = render(page());
    expect(tabs()).toEqual(['Income Statement', 'Balance Sheet', 'Cash Flow', 'Trial Balance', 'Operations']);
    fireEvent.click(screen.getByRole('button', { name: 'See a profit and loss for each' }));
    // The first name adds the tab. The dialog is not in the tabs, so it stays.
    state.query = loaded('brand');
    rerender(page());
    expect(screen.queryByRole('button', { name: 'See a profit and loss for each' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Finish' }));
    expect(screen.getByRole('tab', { name: 'By brand' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('The report by name')).toBeInTheDocument();
  });

  it.each([['location', 'By location'], ['department', 'By department']])('the tab of a %s has its own name', (kind, name) => {
    state.query = loaded(kind);
    render(page());
    expect(tabs()).toContain(name);
  });

  it('a change to a restaurant with no names shows the income statement', () => {
    state.query = loaded('brand');
    const { rerender } = render(page());
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'By brand' }));
    expect(screen.getByText('The report by name')).toBeInTheDocument();
    state.query = loaded();
    state.restaurantId = 'r2';
    rerender(page());
    expect(screen.getByText('The income statement')).toBeInTheDocument();
  });

  it('shows neither the tab nor the line before the names load', () => {
    state.query = { isSuccess: false, isError: false };
    render(page());
    expect(tabs()).toHaveLength(5);
    expect(screen.queryByText(/Do you have more than one brand/)).not.toBeInTheDocument();
  });

  it('a failed read offers a second try', () => {
    state.query = { isSuccess: false, isError: true };
    render(page());
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(state.refetch).toHaveBeenCalled();
  });
});
