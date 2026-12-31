import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import Accounting from '@/pages/Accounting';
import { PagePurpose } from '@/components/accounting-guide/PagePurpose';
import { renderWithRouter } from '../helpers/renderWithRouter';

const state = vi.hoisted(() => ({
  role: 'owner',
  tier: 'pro',
  answers: {} as Record<string, () => Promise<{ data: unknown; error: unknown }>>,
}));

vi.mock('@/integrations/supabase/client', () => ({
  supabase: { rpc: vi.fn((name: string) => state.answers[name]()) },
}));
vi.mock('@/contexts/RestaurantContext', () => ({
  useRestaurantContext: () => ({
    loading: false,
    restaurants: [],
    selectedRestaurant: {
      restaurant_id: 'r1', role: state.role, roleRecord: null,
      restaurant: { id: 'r1', name: 'Test Noodle Bar', subscription_tier: state.tier, subscription_status: 'active' },
    },
  }),
}));

const SETUP = {
  has_accounts: true, has_bank: false, has_rule: false, has_opening: false, has_sales: true, has_sales_posting: false,
  has_payroll: false, has_loan: false, has_equipment: false, has_brands: false, has_reconciliation: false, has_closed_month: false,
};
const ATTENTION = {
  lines_to_review: 0, loan_payments: 0, sales_days: 0, monthly_entries: 0, statement_banks: 0, open_month: null, open_months: 0,
};
const answer = (data: unknown) => () => Promise.resolve({ data, error: null });
const fail = (message: string) => () => Promise.resolve({ data: null, error: new Error(message) });

const show = () => renderWithRouter(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><Accounting /></QueryClientProvider>,
  { url: '/accounting' },
);
const titles = () => screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent);

beforeEach(() => {
  state.role = 'owner';
  state.tier = 'pro';
  state.answers = { get_accounting_setup: answer(SETUP), get_accounting_attention: answer(ATTENTION) };
});

describe('Accounting', () => {
  it('shows the setup first for a new store, with the next step', async () => {
    show();
    expect(screen.getByRole('status', { name: 'The state of your books loads' })).toBeInTheDocument();
    expect(await screen.findByText('1 of 7 needed steps done')).toBeInTheDocument();
    expect(titles()).toEqual(['Set up your books', 'This month', 'All accounting pages']);

    const bank = screen.getByTestId('step-bank');
    expect(within(bank).getByText('Not done')).toBeInTheDocument();
    expect(within(bank).getByText('5 minutes')).toBeInTheDocument();
    expect(within(bank).getByRole('link', { name: 'Link a bank' })).toHaveAttribute('href', '/banking');
    expect(within(screen.getByTestId('step-accounts')).getByText('Done')).toBeInTheDocument();
    expect(within(screen.getByTestId('step-loan')).getByText('Optional')).toBeInTheDocument();
    expect(screen.getByText('Nothing waits for you.')).toBeInTheDocument();
  });

  it('shows the work of this month first when something waits', async () => {
    state.answers.get_accounting_attention = answer({ ...ATTENTION, loan_payments: 1 });
    show();
    const item = await screen.findByTestId('attention-loan-payments');
    expect(within(item).getByRole('link', { name: 'Split the payments' })).toHaveAttribute('href', '/loans');
    expect(titles()).toEqual(['This month', 'Set up your books', 'All accounting pages']);
  });

  it('closes the checklist after the setup, and opens it again on request', async () => {
    state.answers.get_accounting_setup = answer({
      ...SETUP, has_bank: true, has_rule: true, has_opening: true, has_sales_posting: true, has_reconciliation: true, has_closed_month: true,
    });
    show();
    expect(await screen.findByText(/Your books are set up/)).toBeInTheDocument();
    expect(titles()[0]).toBe('This month');
    expect(screen.queryByTestId('step-loan')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /Show all steps/ }));
    expect(screen.getByTestId('step-loan')).toBeInTheDocument();
  });

  it('keeps the other sections when one does not load, and never calls an error "not done"', async () => {
    state.answers.get_accounting_setup = fail('no answer');
    show();
    expect(await screen.findByText('The setup steps did not load.')).toBeInTheDocument();
    expect(screen.queryByText('Not done')).not.toBeInTheDocument();
    expect(screen.getByText('Nothing waits for you.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'All accounting pages' })).toBeInTheDocument();

    state.answers.get_accounting_setup = answer(SETUP);
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('1 of 7 needed steps done')).toBeInTheDocument();
  });

  it('does not say that nothing waits when the work did not load', async () => {
    state.answers.get_accounting_attention = fail('no answer');
    show();
    expect(await screen.findByText('The work of this month did not load.')).toBeInTheDocument();
    expect(screen.queryByText('Nothing waits for you.')).not.toBeInTheDocument();
  });

  it('shows the plan of a locked step', async () => {
    state.tier = 'starter';
    show();
    const bank = await screen.findByTestId('step-bank');
    expect(within(bank).getByText('This step needs the Pro plan.')).toBeInTheDocument();
    expect(within(bank).getByRole('link')).toHaveAttribute('href', '/settings?tab=subscription');
  });

  it('refuses a chef, and asks the database for nothing', async () => {
    state.role = 'chef';
    const ask = vi.fn(answer(SETUP));
    state.answers = { get_accounting_setup: ask, get_accounting_attention: ask };
    show();
    expect(screen.getByText('You cannot open Accounting.')).toBeInTheDocument();
    expect(ask).not.toHaveBeenCalled();
  });

  it('links to each page, and to the views with no menu entry', async () => {
    show();
    const books = await screen.findByRole('navigation', { name: 'Books' });
    expect(within(books).getByRole('link', { name: /^Loans See what you owe/ })).toHaveAttribute('href', '/loans');
    expect(within(books).getByRole('link', { name: /^Opening Balances/ })).toHaveAttribute('href', '/journal-entries?tab=opening');
  });
});

describe('PagePurpose', () => {
  it('shows the purpose, the example, the words and the guide, and keeps the choice to close it', async () => {
    localStorage.clear();
    const first = renderWithRouter(<PagePurpose page="/loans" />);
    expect(screen.getByText(/record a loan one time/)).toBeInTheDocument();
    expect(screen.getByText(/You pay the bank \$1,500/)).toBeInTheDocument();
    expect(screen.getByText('Principal:')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Read the guide for this page' })).toHaveAttribute('href', '/help/loans');

    await userEvent.click(screen.getByRole('button', { name: 'What is this page for?' }));
    expect(screen.queryByText(/record a loan one time/)).not.toBeInTheDocument();
    first.unmount();

    renderWithRouter(<PagePurpose page="/loans" />);
    expect(screen.getByRole('button', { name: 'What is this page for?' })).toHaveAttribute('aria-expanded', 'false');
    // The choice is for one page only.
    renderWithRouter(<PagePurpose page="/assets" />);
    expect(screen.getByText(/You buy an oven/)).toBeInTheDocument();
  });
});
