import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentProps } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

import { CategoriesSection } from '@/components/sales-posting/CategoriesSection';
import { DaysTab } from '@/components/sales-posting/DaysTab';
import { DepositsTab } from '@/components/sales-posting/DepositsTab';
import { MainAccountsSection } from '@/components/sales-posting/MainAccountsSection';
import { PaymentNamesSection } from '@/components/sales-posting/PaymentNamesSection';
import { PostingStatusLine } from '@/components/sales-posting/PostingStatusLine';
import { SettingsForm } from '@/components/sales-posting/SettingsForm';
import { SourcesPanel } from '@/components/sales-posting/SourcesPanel';

const { startDateCheck } = vi.hoisted(() => ({ startDateCheck: vi.fn() }));
vi.mock('@/hooks/useSalesPosting', () => ({ useStartDateCheck: startDateCheck }));

vi.mock('@/components/banking/SearchableAccountSelector', () => ({
  SearchableAccountSelector: ({ triggerId, value }: { triggerId: string; value?: string }) => (
    <button id={triggerId} type="button">{value ?? 'Select account'}</button>
  ),
}));

type Account = ComponentProps<typeof MainAccountsSection>['accounts'][number];

const main = (over: Partial<Account> = {}): Account => ({
  sort_order: 1, role: 'sales', qualifier: '', label: 'Sales', allowed_types: ['revenue'], account_id: 'a1',
  suggested_account_id: null, can_add: true, is_required: true, is_ready: true, example_items: null, ...over,
});
const category = (qualifier: string, over: Partial<Account> = {}): Account =>
  main({ sort_order: 100, qualifier, label: qualifier, account_id: null, can_add: false, is_required: false, ...over });

describe('MainAccountsSection', () => {
  const show = (accounts: Account[]) => {
    const onSave = vi.fn();
    const onAdd = vi.fn();
    render(<MainAccountsSection accounts={accounts} canEdit isSaving={false} onSave={onSave} onAdd={onAdd} />);
    return { onSave, onAdd };
  };

  it('marks an account that needs a choice, and not an optional one', () => {
    show([
      main({ account_id: null, is_ready: false }),
      main({ qualifier: 'fee', label: 'Delivery fees on the register', account_id: null, is_required: false, is_ready: false }),
    ]);
    expect(screen.getAllByText('Needs your choice')).toHaveLength(1);
    expect(screen.getByText('Only if your register adds a delivery fee.')).toBeInTheDocument();
  });

  it('tells that an account with a choice cannot be used', () => {
    show([main({ is_ready: false })]);
    expect(screen.getByText('You cannot use this account. Choose a different one.')).toBeInTheDocument();
  });

  it('uses the suggestions of the main accounts only', async () => {
    const { onSave } = show([
      main({ account_id: null, suggested_account_id: 's1' }),
      category('Wine', { suggested_account_id: 's2' }),
    ]);
    await userEvent.click(screen.getByRole('button', { name: 'Use 1 suggested account' }));
    expect(onSave).toHaveBeenCalledWith([{ role: 'sales', qualifier: '', account_id: 's1' }]);
  });
});

describe('CategoriesSection', () => {
  const show = (accounts: Account[], canEdit = true) => {
    const onReset = vi.fn();
    render(<CategoriesSection accounts={accounts} canEdit={canEdit} isSaving={false} onSave={vi.fn()} onReset={onReset} />);
    return onReset;
  };
  const PUT_ALL = { name: 'Put all in the main sales account' };

  it('shows item names for a code or for an object with no name, and never the raw value', () => {
    const { container } = render(
      <CategoriesSection
        accounts={[main(), category('12', { example_items: ['Pretzel', 'Lemonade'] }), category('{"guid":"abc"}')]}
        canEdit isSaving={false} onSave={vi.fn()} onReset={vi.fn()}
      />,
    );
    expect(screen.getByLabelText('Items such as Pretzel and Lemonade')).toBeInTheDocument();
    expect(screen.getByText('Register code 12')).toBeInTheDocument();
    expect(screen.getByLabelText('Category with no name')).toBeInTheDocument();
    expect(container.innerHTML).not.toContain('guid');
  });

  it('sends the list that the dialog names, so the server can compare it', async () => {
    const onReset = show([
      main(), main({ qualifier: 'service_charge', label: 'Service charges' }),
      category('Wine', { account_id: 'a2' }), category('Food'),
    ]);
    await userEvent.click(screen.getByRole('button', PUT_ALL));
    const dialog = screen.getByRole('alertdialog');
    expect(within(dialog).getAllByRole('listitem').map((item) => item.textContent)).toEqual(['Wine']);
    expect(onReset).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Use the main account' }));
    expect(onReset).toHaveBeenCalledWith({ Wine: 'a2' });
  });

  it('shows a category whose own account cannot be used', () => {
    show([main(), category('Wine', { account_id: 'a2', is_ready: false })]);
    expect(screen.getByText('You cannot use this account. Choose a different one.')).toBeInTheDocument();
  });

  it('needs the main sales account first', () => {
    show([main({ is_ready: false, account_id: null }), category('Wine', { account_id: 'a2' })]);
    expect(screen.getByRole('button', PUT_ALL)).toBeDisabled();
    expect(screen.getByText('Choose the Sales account first.')).toBeInTheDocument();
  });

  it('says that all categories go in the main account when no category has a choice', () => {
    show([main(), category('Food')]);
    expect(screen.queryByRole('button', PUT_ALL)).not.toBeInTheDocument();
    expect(screen.getByText(/^All categories go in the main sales account/)).toBeInTheDocument();
  });

  it('shows an empty state, and no action to a person who cannot edit', () => {
    show([main()]);
    expect(screen.getByText(/sent no categories in the last 90 days/)).toBeInTheDocument();
    show([main(), category('Wine', { account_id: 'a2' })], false);
    expect(screen.queryByRole('button', PUT_ALL)).not.toBeInTheDocument();
  });
});

describe('PaymentNamesSection', () => {
  const tender = (tender_name: string, kind: string | null, pos_source = 'toast') => ({ tender_name, kind, pos_source });
  const props = { canEdit: true, onSave: vi.fn() };

  it('puts the names that need a choice first, and explains each kind', () => {
    render(<PaymentNamesSection {...props} sources={[]} tenders={[tender('VISA', 'card'), tender('House pay', null)]} />);
    expect(screen.getByRole('status')).toHaveTextContent('1 name needs your choice.');
    expect(screen.getAllByRole('combobox')).toHaveLength(2);
    expect(screen.getAllByRole('combobox')[0]).toHaveAccessibleName('House pay');
    expect(screen.getByText(/A company such as DoorDash or Uber Eats/)).toBeInTheDocument();
  });

  it('keeps the place of a name after its choice, so the focus stays', () => {
    const view = render(<PaymentNamesSection {...props} sources={[]} tenders={[tender('VISA', 'card'), tender('House pay', null)]} />);
    view.rerender(<PaymentNamesSection {...props} sources={[]} tenders={[tender('VISA', 'card'), tender('House pay', 'delivery')]} />);
    expect(screen.getAllByRole('combobox')[0]).toHaveAccessibleName('House pay');
    expect(screen.getByRole('status')).toHaveTextContent('All names of the last 35 days have a kind.');
  });

  it('puts a name first when it needs a choice after a later read', () => {
    const view = render(<PaymentNamesSection {...props} sources={[]} tenders={[tender('VISA', 'card')]} />);
    view.rerender(<PaymentNamesSection {...props} sources={[]} tenders={[tender('VISA', 'card'), tender('Zebra pay', null)]} />);
    expect(screen.getAllByRole('combobox')[0]).toHaveAccessibleName('Zebra pay');
    view.rerender(<PaymentNamesSection {...props} sources={[]} tenders={[tender('VISA', 'card'), tender('Zebra pay', 'cash')]} />);
    expect(screen.getAllByRole('combobox')[0]).toHaveAccessibleName('Zebra pay');
  });

  it('asks for no choice when the register is off', () => {
    render(<PaymentNamesSection {...props} sources={[{ pos_source: 'toast', is_on: false, shared_days: 3 }]} tenders={[tender('House pay', null)]} />);
    expect(screen.queryByText('Needs your choice')).not.toBeInTheDocument();
  });

  it('shows when the names appear', () => {
    render(<PaymentNamesSection {...props} sources={[]} tenders={[]} />);
    expect(screen.getByText(/show here after the first sales/)).toBeInTheDocument();
  });
});

describe('SourcesPanel', () => {
  const source = (pos_source: string, is_on: boolean | null, shared_days = 5) => ({ pos_source, is_on, days: 20, shared_days });
  const props = { canEdit: true, isSaving: false };

  it('says when the choice appears', () => {
    render(<SourcesPanel {...props} sources={[]} onSave={vi.fn()} />);
    expect(screen.getByText(/Your registers show here after their first sales/)).toBeInTheDocument();
  });

  it('shows one register as on, with no choice to make', () => {
    render(<SourcesPanel {...props} sources={[source('toast', null, 0)]} onSave={vi.fn()} />);
    expect(screen.getByRole('switch', { name: /Toast/ })).toBeChecked();
  });

  it('moves the focus to the switch after the choice', async () => {
    const onSave = vi.fn();
    const view = render(<SourcesPanel {...props} sources={[source('shift4', true), source('toast', null)]} onSave={onSave} />);
    await userEvent.click(screen.getByRole('button', { name: 'Turn Toast off' }));
    expect(onSave).toHaveBeenCalledWith({ pos_source: 'toast', is_on: false });
    view.rerender(<SourcesPanel {...props} sources={[source('shift4', true), source('toast', false)]} onSave={onSave} />);
    expect(screen.getByRole('switch', { name: /Toast/ })).toHaveFocus();
  });
});

describe('SourcesPanel during a save', () => {
  const sources = [{ pos_source: 'toast', is_on: true, days: 20, shared_days: 0 }];

  it('a second click sends the opposite value, and keeps the focus', async () => {
    const onSave = vi.fn();
    const panel = (isSaving: boolean) => <SourcesPanel sources={sources} canEdit isSaving={isSaving} onSave={onSave} />;
    const view = render(panel(false));
    const toggle = screen.getByRole('switch', { name: /Toast/ });
    await userEvent.click(toggle);
    view.rerender(panel(true));
    expect(toggle).not.toBeChecked();
    await userEvent.click(toggle);
    expect(onSave.mock.calls.map(([input]) => input.is_on)).toEqual([false, true]);
    expect(toggle).toHaveFocus();
  });

  it('shows the saved value again after a refused save', async () => {
    const panel = (isSaving: boolean) => <SourcesPanel sources={sources} canEdit isSaving={isSaving} onSave={vi.fn()} />;
    const view = render(panel(false));
    await userEvent.click(screen.getByRole('switch', { name: /Toast/ }));
    view.rerender(panel(true));
    view.rerender(panel(false));
    expect(screen.getByRole('switch', { name: /Toast/ })).toBeChecked();
  });
});

describe('SettingsForm', () => {
  it('moves the focus to the date when the saved date comes back', async () => {
    startDateCheck.mockReturnValue({
      isLoading: false, isRefreshing: false, hasError: false, deposits: { count: 1, total: 10 }, retry: vi.fn(),
    });
    render(
      <MemoryRouter>
        <SettingsForm restaurantId="r1" settings={{ start_date: '2027-01-01', difference_limit: 5 }} canEdit isSaving={false} onSave={vi.fn()} />
      </MemoryRouter>,
    );
    const date = screen.getByLabelText('Start date');
    fireEvent.change(date, { target: { value: '2026-12-01' } });
    await userEvent.click(screen.getByRole('button', { name: 'Start on Jan 1, 2027' }));
    expect(date).toHaveValue('2027-01-01');
    expect(date).toHaveFocus();
  });
});

describe('PostingStatusLine', () => {
  it('opens the tab that needs the owner', async () => {
    const onOpenDays = vi.fn();
    const onOpenDeposits = vi.fn();
    render(
      <PostingStatusLine
        status={{ tone: 'action', text: '3 days need you.', showDays: true, showDeposits: false, showDepositMatch: false }}
        onOpenDays={onOpenDays} onOpenDeposits={onOpenDeposits}
      />,
    );
    expect(screen.getByRole('status')).toHaveTextContent('3 days need you.');
    expect(screen.queryByRole('button', { name: 'Show the deposits' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Show the days' }));
    expect(onOpenDays).toHaveBeenCalledOnce();
  });

  it('takes the focus after the start, and opens Deposit Match', () => {
    render(
      <MemoryRouter>
        <PostingStatusLine
          status={{ tone: 'action', text: 'Set up Deposit Match.', showDays: false, showDeposits: false, showDepositMatch: true }}
          takesFocus onOpenDays={vi.fn()} onOpenDeposits={vi.fn()}
        />
      </MemoryRouter>,
    );
    expect(screen.getByRole('status')).toHaveFocus();
    expect(screen.getByRole('link', { name: 'Open Deposit Match' })).toHaveAttribute('href', '/banking/deposit-match');
  });
});

describe('DepositsTab', () => {
  const row = (match_status: string) => ({
    row_key: match_status, bank_transaction_id: match_status, entry_day: '2026-03-01', description: 'TEST DEPOSIT', amount: 10,
    account_id: 'a1', account_name: 'Food Sales', match_status, total_count: 1,
  });
  const show = (match_status: string) => render(
    <MemoryRouter>
      <DepositsTab deposits={[row(match_status)]} toCheck={[]} canEdit isPosting={false} onPost={vi.fn()} onConfirmMatch={vi.fn()} />
    </MemoryRouter>,
  );

  it('tells the owner not to change a deposit that pays for days before the start', () => {
    show('before_start');
    expect(screen.getByText(/days before the start date is correct/)).toBeInTheDocument();
  });

  it('does not say this for a different deposit', () => {
    show('no_match');
    expect(screen.queryByText(/days before the start date is correct/)).not.toBeInTheDocument();
  });
});

describe('DaysTab', () => {
  it('shows a waiting day in plain words, with no raw category', () => {
    render(
      <MemoryRouter>
        <DaysTab
          days={[{
            sale_date: '2026-03-02', pos_source: 'toast', status: 'waiting_setup', difference: 0, journal_entry_id: 'je-1',
            message: 'Choose these: account: sales / {"guid":"abc"}, payment name: House pay', register_total: null, our_total: null,
          }]}
          canEdit isApproving={false} onApprove={vi.fn()} onOpenAccounts={vi.fn()} onOpenSources={vi.fn()} onAcceptSales={vi.fn()}
        />
      </MemoryRouter>,
    );
    expect(screen.getByText(
      'Choose an account for Sales. Choose a kind for the payment name House pay. The earlier entry of this day is still in your books.',
    )).toBeInTheDocument();
  });
});
