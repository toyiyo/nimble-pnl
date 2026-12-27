import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { rpc, from, toast } = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn(), toast: vi.fn() }));
vi.mock('@/integrations/supabase/client', () => ({ supabase: { rpc, from } }));
vi.mock('@/hooks/use-toast', () => ({ useToast: () => ({ toast }) }));
vi.mock('@/components/banking/SearchableAccountSelector', () => ({ SearchableAccountSelector: () => null }));

import { SettingsForm } from '@/components/sales-posting/SettingsForm';
import { SetupGuide } from '@/components/sales-posting/SetupGuide';

type Answer = { data: unknown; error: Error | null };

/** The deposits of the test restaurant: day and amount. */
const DEPOSITS = [['2026-12-03', 1000], ['2026-12-10', 1150]] as const;

function mockDatabase({ deposits = DEPOSITS as readonly (readonly [string, number])[], start = { data: null, error: null } as Answer, countError = null as Error | null, matchRules = [] as { id: string }[] } = {}) {
  const rules = { select: () => rules, eq: () => rules, limit: () => Promise.resolve({ data: matchRules, error: null }) };
  from.mockReturnValue(rules);
  const answers: Record<string, Answer> = {
    suggest_sales_posting_accounts: {
      data: [{ sort_order: 1, role: 'sales', qualifier: '', label: 'Sales', allowed_types: ['revenue'], account_id: 'a1',
        suggested_account_id: null, can_add: true, is_required: true, is_ready: true, example_items: null }],
      error: null,
    },
    get_pos_tender_names: { data: [{ pos_source: 'toast', tender_name: 'House pay', kind: null }], error: null },
    get_sales_posting_sources: {
      data: [{ pos_source: 'shift4', is_on: null, days: 9, shared_days: 9 }, { pos_source: 'toast', is_on: null, days: 9, shared_days: 9 }],
      error: null,
    },
    start_sales_posting: start,
  };
  rpc.mockImplementation((name: string, args: { p_start_date?: string }) => {
    if (name !== 'count_deposits_in_sales_accounts') return Promise.resolve(answers[name]);
    const found = deposits.filter(([day]) => day >= args.p_start_date!);
    const data = { deposit_count: found.length, deposit_total: found.reduce((sum, [, amount]) => sum + amount, 0) };
    return { single: () => Promise.resolve(countError ? { data: null, error: countError } : { data, error: null }) };
  });
}

function show(ui: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<MemoryRouter><QueryClientProvider client={client}>{ui}</QueryClientProvider></MemoryRouter>);
}
const onStart = vi.fn();
const showGuide = (rights = { canSetUp: true, canPost: true }) =>
  show(<SetupGuide restaurantId="r1" today="2026-12-26" canSeeDepositMatch onStart={onStart} {...rights} />);
const step = (name: RegExp) => screen.findByRole('button', { name });
const startButton = () => screen.getByRole('button', { name: 'Start sales posting' });

describe('SetupGuide', () => {
  beforeEach(() => vi.clearAllMocks());

  it('explains the change with one example day', () => {
    mockDatabase();
    showGuide();
    expect(screen.getByRole('heading', { name: 'With Sales Posting' })).toBeInTheDocument();
    expect(within(screen.getByRole('row', { name: /^Sales \$/ })).getAllByRole('cell').map((cell) => cell.textContent))
      .toEqual(['$1,164.00', '$1,000.00']);
  });

  it('suggests the next month and says why, when deposits of this month are in a sales account', async () => {
    mockDatabase();
    showGuide();
    expect(await screen.findByLabelText('Start date')).toHaveValue('2027-01-01');
    expect(screen.getByText(/2 deposits of this month are already in a sales account/)).toBeInTheDocument();
    expect(await step(/1\. Start date Jan 1, 2027 Done/)).toBeInTheDocument();
    expect(await step(/3\. Payment names 1 name to choose Not done/)).toBeInTheDocument();
    expect(await step(/4\. Registers Choose Shift4 and Toast Not done/)).toBeInTheDocument();
  });

  it('suggests this month when no deposit counts two times', async () => {
    mockDatabase({ deposits: [] });
    showGuide();
    expect(await step(/1\. Start date Dec 1, 2026 Done/)).toBeInTheDocument();
  });

  it('warns about the date that the owner types, and offers the safer date', async () => {
    mockDatabase();
    showGuide();
    const field = await screen.findByLabelText('Start date');
    fireEvent.change(field, { target: { value: '2026-12-05' } });
    expect(startButton()).toBeDisabled();
    expect(await screen.findByText('1 deposit from this date can count two times.')).toBeInTheDocument();
    expect(screen.getByText(/with a total of \$1,150\.00/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Start on Jan 1, 2027' }));
    expect(field).toHaveValue('2027-01-01');
    expect(document.body).not.toHaveFocus();
    await waitFor(() => expect(startButton()).toBeEnabled());
  });

  it('does not start without the count, and tries again', async () => {
    mockDatabase({ countError: new Error('no count') });
    showGuide();
    const retry = await screen.findByRole('button', { name: 'Try again' });
    expect(startButton()).toBeDisabled();
    mockDatabase({ deposits: [] });
    await userEvent.click(retry);
    await waitFor(() => expect(startButton()).toBeEnabled());
  });

  it('sends the register choices with the start, after a dialog that gives the lock and the open steps', async () => {
    mockDatabase();
    showGuide();
    await userEvent.click(await step(/4\. Registers/));
    await userEvent.click(screen.getByRole('button', { name: 'Turn Shift4 off' }));
    expect(await step(/4\. Registers Toast Done/)).toBeInTheDocument();
    await waitFor(() => expect(startButton()).toBeEnabled());
    await userEvent.click(startButton());

    const dialog = screen.getByRole('alertdialog');
    expect(dialog).toHaveTextContent('After a day posts, you cannot move the start date to a later day.');
    expect(dialog).toHaveTextContent('Payment names: 1 name to choose');
    expect(rpc).not.toHaveBeenCalledWith('start_sales_posting', expect.anything());

    await userEvent.click(within(dialog).getByRole('button', { name: 'Start sales posting' }));
    expect(rpc).toHaveBeenCalledWith('start_sales_posting', {
      p_restaurant_id: 'r1', p_start_date: '2027-01-01', p_difference_limit: 5, p_sources: { shift4: false },
    });
    await waitFor(() => expect(toast).toHaveBeenCalledWith({ title: 'Sales posting starts on Jan 1, 2027' }));
    expect(onStart).toHaveBeenCalledOnce();
  });

  it('keeps the date of the open dialog, and stops the start when the count fails', async () => {
    mockDatabase();
    showGuide();
    await step(/1\. Start date Jan 1, 2027 Done/);
    await userEvent.click(startButton());
    const dialog = screen.getByRole('alertdialog');

    // The owner changes the deposits in a different tab, and returns.
    mockDatabase({ deposits: [] });
    const confirm = within(dialog).getByRole('button', { name: 'Start sales posting' });
    confirm.focus();
    fireEvent(window, new Event('visibilitychange'));
    await waitFor(() => expect(confirm).toHaveAttribute('aria-disabled', 'false'));
    expect(confirm).toHaveFocus();
    expect(dialog).toHaveTextContent('Start sales posting on Jan 1, 2027?');

    mockDatabase({ countError: new Error('no count') });
    fireEvent(window, new Event('visibilitychange'));
    expect(await within(dialog).findByText(/could not count the deposits/)).toBeInTheDocument();
    expect(confirm).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(confirm);
    expect(rpc).not.toHaveBeenCalledWith('start_sales_posting', expect.anything());
  });

  it('says that a date before the read period can ask for one more choice', async () => {
    mockDatabase();
    showGuide();
    fireEvent.change(await screen.findByLabelText('Start date'), { target: { value: '2026-06-01' } });
    expect(screen.getByText(/A day before Nov 21, 2026 can ask for one more choice/)).toBeInTheDocument();
  });

  it('names Deposit Match only when no rule exists', async () => {
    mockDatabase({ matchRules: [{ id: 'rule-1' }] });
    showGuide();
    await step(/1\. Start date/);
    expect(screen.queryByRole('link', { name: /Deposit Match/ })).not.toBeInTheDocument();
    mockDatabase();
    showGuide();
    expect(await screen.findByRole('link', { name: /Deposit Match/ })).toHaveAttribute('href', '/banking/deposit-match');
  });

  it('keeps the dialog open and shows the error of a start that fails', async () => {
    mockDatabase({ deposits: [], start: { data: null, error: new Error('The register sync is busy') } });
    showGuide();
    await step(/1\. Start date/);
    await waitFor(() => expect(startButton()).toBeEnabled());
    await userEvent.click(startButton());
    await userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Start sales posting' }));
    expect(await screen.findByText('The start did not save. The register sync is busy')).toBeInTheDocument();
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
  });

  it('gives no start to a person who cannot post', async () => {
    mockDatabase();
    showGuide({ canSetUp: true, canPost: false });
    expect(await screen.findByText('The owner or the accountant starts sales posting.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Start sales posting' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Start date')).toBeDisabled();
  });
});

describe('SettingsForm', () => {
  beforeEach(() => vi.clearAllMocks());

  it('counts the deposits only for a new date, and saves the date', async () => {
    mockDatabase();
    const onSave = vi.fn();
    show(
      <SettingsForm restaurantId="r1" settings={{ start_date: '2027-01-01', difference_limit: 5 }} canEdit isSaving={false} onSave={onSave} />,
    );
    expect(rpc).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText('Start date'), { target: { value: '2026-12-01' } });
    expect(await screen.findByText('2 deposits from this date can count two times.')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onSave).toHaveBeenCalledWith({ start_date: '2026-12-01', difference_limit: 5 });
  });
});
