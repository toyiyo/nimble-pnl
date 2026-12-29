import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { BankLineHint, SplitRuleNote } from '@/components/accounting-guide/BankLineHint';
import { renderWithRouter } from '../helpers/renderWithRouter';

const state = vi.hoisted(() => ({ role: 'owner', rpc: vi.fn() }));

vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc: state.rpc } }));
vi.mock('@/contexts/RestaurantContext', () => ({
  useRestaurantContext: () => ({
    loading: false,
    selectedRestaurant: { restaurant_id: 'r1', role: state.role, roleRecord: null, restaurant: { id: 'r1', name: 'Test Noodle Bar' } },
  }),
}));

const show = (ui: React.ReactElement) => renderWithRouter(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>,
);
const loanLine = <BankLineHint lineId="t1" amount={-1600} texts={['TEST LENDER LOAN PMT']} />;

beforeEach(() => {
  state.role = 'owner';
  state.rpc.mockReset().mockResolvedValue({ data: { has_loan: false, has_sales_posting: false }, error: null });
});

describe('BankLineHint', () => {
  it('offers to add the loan', async () => {
    show(loanLine);
    expect(await screen.findByRole('link', { name: 'Add the loan' })).toHaveAttribute('href', '/loans?line=t1');
  });

  it('offers the split when a loan exists', async () => {
    state.rpc.mockResolvedValue({ data: { has_loan: true, has_sales_posting: false }, error: null });
    show(loanLine);
    expect(await screen.findByRole('link', { name: 'Split this payment' })).toBeInTheDocument();
  });

  it('says nothing when the state did not load', async () => {
    state.rpc.mockResolvedValue({ data: null, error: new Error('no answer') });
    show(loanLine);
    await waitFor(() => expect(state.rpc).toHaveBeenCalled());
    expect(screen.queryByRole('note')).not.toBeInTheDocument();
  });

  it('asks the database for nothing for a normal line, or for a role that cannot edit', () => {
    show(<BankLineHint lineId="t1" amount={-212} texts={['CITY WATER']} />);
    state.role = 'collaborator_tax_preparer';
    show(loanLine);
    expect(state.rpc).not.toHaveBeenCalled();
    expect(screen.queryByRole('note')).not.toBeInTheDocument();
  });

  it('shows the equipment hint with no request', () => {
    show(<BankLineHint lineId="t1" amount={-6000} texts={['TEST OVEN SHOP']} accountSubtype="fixed_assets" />);
    expect(screen.getByRole('link', { name: 'Add the equipment' })).toHaveAttribute('href', '/assets?add=1');
    expect(state.rpc).not.toHaveBeenCalled();
  });
});

describe('SplitRuleNote', () => {
  it('says why a rule does not fit a loan, and links only a role that can open Loans', () => {
    const first = show(<SplitRuleNote />);
    expect(screen.getByRole('note')).toHaveTextContent('the same percentages or the same amounts');
    expect(screen.getByRole('link', { name: 'add the loan' })).toBeInTheDocument();
    first.unmount();
    state.role = 'chef';
    show(<SplitRuleNote />);
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });
});
