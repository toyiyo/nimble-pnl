import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

import { SegmentSetupDialog } from '@/components/ledger-segments/SegmentSetupDialog';
import type { LedgerSegment } from '@/hooks/useLedgerSegments';
import type { SetupStepId } from '@/lib/accounting/segmentSetup';

const guid = '{"guid":"00000000-0000-4000-8000-000000000001"}';
const state = vi.hoisted(() => ({
  setup: null as unknown, setupError: null as Error | null, banks: [] as unknown[], registers: [] as unknown[], items: [] as unknown[],
  costs: [] as unknown[], months: [] as unknown[], canPost: true, apply: {} as Record<string, unknown>,
  banksState: {} as Record<string, unknown>, posting: null as unknown,
}));
const mutate = vi.hoisted(() => ({
  setup: vi.fn(), register: vi.fn(), item: vi.fn(), bank: vi.fn(), cost: vi.fn(), apply: vi.fn(), segment: vi.fn(), remove: vi.fn(),
}));

vi.mock('@/hooks/usePermissions', () => ({ usePermissions: () => ({ hasCapability: () => state.canPost }) }));
vi.mock('@/hooks/useRestaurantClock', () => ({ useRestaurantClock: () => ({ today: '2026-05-14', toBusinessDay: (value: string) => value.slice(0, 10) }) }));
vi.mock('@/hooks/useSalesPosting', () => ({ useSalesPostingSettings: () => ({ data: state.posting }) }));
vi.mock('@/hooks/useSegmentSetup', async (original) => {
  const list = (key: 'banks' | 'registers' | 'costs' | 'months') => () => ({ data: state[key], isLoading: false, isFetched: true, isFetching: false, error: null, refetch: vi.fn() });
  const save = (key: keyof typeof mutate) => () => ({ mutate: mutate[key], isPending: false, isSuccess: false, error: null });
  return {
    ...(await original<typeof import('@/hooks/useSegmentSetup')>()),
    useSetupState: () => ({ data: state.setupError ? undefined : state.setup, isLoading: false, error: state.setupError, refetch: vi.fn() }),
    useSaveSetupState: save('setup'),
    useSegmentBankAccounts: () => ({ ...list('banks')(), ...state.banksState }), useSetBankAccountSegment: save('bank'),
    useSegmentRegisters: list('registers'), useSetRegisterSegment: save('register'),
    useSegmentCosts: list('costs'), useSetCostSegments: save('cost'),
    useSegmentPreview: list('months'), useApplyToPastEntries: () => ({ ...save('apply')(), ...state.apply }),
  };
});
vi.mock('@/hooks/useLedgerSegments', async (original) => {
  const save = (key: keyof typeof mutate) => () => ({ mutate: mutate[key], isPending: false, isSuccess: false, error: null });
  return {
    ...(await original<typeof import('@/hooks/useLedgerSegments')>()),
    useSaveSegment: save('segment'), useSetSegmentKind: save('segment'), useDeleteSegment: save('remove'),
    useSegmentCandidates: () => ({ data: state.items, isLoading: false, error: null, refetch: vi.fn() }), useSetItemSegment: save('item'),
  };
});

const noodle: LedgerSegment = { id: 's1', kind: 'brand', name: 'Noodle Example', sort_order: 1, is_active: true, created_at: '2026-04-20T18:00:00Z' };
const pretzel: LedgerSegment = { id: 's2', kind: 'brand', name: 'Pretzel Example', sort_order: 2, is_active: true, created_at: '2026-04-21T18:00:00Z' };
const toast = { pos_system: 'toast', sale_count: 40, category_count: 3, exception_count: 0, is_set: false, segment_id: null, is_in_books: true };
const onFinish = vi.fn();
const onOpenChange = vi.fn();

function show(segments: LedgerSegment[] = [noodle, pretzel], canEdit = true, openAt: SetupStepId | null = null) {
  const props = { open: true, openAt, onOpenChange, restaurantId: 'r1', canEdit, onFinish, focusAfterClose: () => null };
  const view = render(<MemoryRouter><SegmentSetupDialog {...props} segments={segments} /></MemoryRouter>);
  return { unmount: view.unmount, rerender: (next: LedgerSegment[]) => view.rerender(<MemoryRouter><SegmentSetupDialog {...props} segments={next} /></MemoryRouter>) };
}
const title = () => screen.getByRole('dialog').querySelector('h2')!;
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
function pick(control: string, option: string) {
  fireEvent.keyDown(screen.getByRole('combobox', { name: control }), { key: 'ArrowDown' });
  fireEvent.click(screen.getByRole('option', { name: option }));
}

describe('the setup guide', () => {
  beforeAll(() => {
    Element.prototype.scrollIntoView = vi.fn();
    Element.prototype.hasPointerCapture = vi.fn(() => false);
  });
  beforeEach(() => {
    vi.clearAllMocks();
    Object.assign(state, { setup: null, setupError: null, banks: [], registers: [toast], items: [], costs: [], months: [], canPost: true, apply: {}, banksState: {}, posting: { start_date: '2025-01-01' } });
  });

  it('starts with the explanation, and stays open when the first name saves', () => {
    const { rerender } = show([]);
    for (const name of ['What you get', 'Who needs it', 'Who does not need it', 'An example']) expect(screen.getByRole('heading', { name })).toBeInTheDocument();
    press('Start the setup');
    expect(title()).toHaveTextContent('Which brands, locations or departments do you have?');
    expect(title()).toHaveFocus();
    rerender([noodle]);
    expect(title()).toHaveTextContent('Which brands, locations or departments do you have?');
    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled();
    expect(screen.getByText('Add two names to continue.')).toBeInTheDocument();
    rerender([noodle, pretzel]);
    expect(screen.getByRole('button', { name: 'Next' })).toBeEnabled();
  });

  it('stays on the names after the second name, so the owner can add a third one', () => {
    const { rerender } = show([noodle]);
    expect(screen.getByRole('button', { name: 'Next' })).toBeDisabled();
    rerender([noodle, pretzel]);
    expect(title()).toHaveTextContent('Which brands, locations or departments do you have?');
    expect(screen.getByRole('button', { name: 'Next' })).toBeEnabled();
  });

  it('a user who cannot do the setup reads the explanation and who can do it', () => {
    show([], false);
    expect(screen.getByText('The owner or the accountant can set this up.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Start the setup' })).not.toBeInTheDocument();
  });

  it('continues where the owner stopped, goes back, and saves the step', () => {
    state.setup = { step: 'costs', finished_at: null };
    show();
    expect(screen.getByText(/^Step 3 of 4/)).toBeInTheDocument();
    press('Back');
    expect(title()).toHaveTextContent('Which brand uses each register?');
    expect(title()).toHaveFocus();
    expect(mutate.setup).toHaveBeenCalledWith({ step: 'registers', isFinished: false });
  });

  it('asks about bank accounts only when there are two or more', () => {
    state.setup = { step: 'registers', finished_at: null };
    state.banks = ['b1', 'b2'].map((id) => ({
      connected_bank_id: id, label: `Test Bank ${id}`, is_connected: true, line_count: 4, is_set: id === 'b1', segment_id: id === 'b1' ? 's1' : null, money_in_only: false,
    }));
    show();
    expect(screen.getByText(/^Step 2 of 5/)).toBeInTheDocument();
    press('Next');
    pick('Who uses Test Bank b2', 'Pretzel Example');
    expect(mutate.bank).toHaveBeenCalledWith({ bankId: 'b2', segmentId: 's2', moneyInOnly: false });
    pick('Which money of Test Bank b1', 'Only the money that comes in');
    expect(mutate.bank).toHaveBeenCalledWith({ bankId: 'b1', segmentId: 's1', moneyInOnly: true });
    pick('Who uses Test Bank b1', 'No choice');
    expect(mutate.bank).toHaveBeenLastCalledWith({ bankId: 'b1', segmentId: undefined, moneyInOnly: false });
  });

  it('waits for the bank accounts, and shows their error on their own step', () => {
    state.setup = { step: 'banks', finished_at: null };
    state.banksState = { data: undefined, isLoading: true, isFetched: false };
    const { rerender } = show();
    expect(screen.getByRole('status', { name: 'Loading' })).toBeInTheDocument();
    expect(screen.queryByText(/^Step/)).not.toBeInTheDocument();
    state.banksState = { data: undefined, error: new Error('no banks') };
    rerender([noodle, pretzel]);
    expect(screen.getByText(/^Step 3 of 5/)).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Could not load: no banks');
  });

  it('opens at the step that the report asks for', () => {
    state.setup = { step: 'names', finished_at: '2026-05-01' };
    show([noodle, pretzel], true, 'check');
    expect(title()).toHaveTextContent('Is the result correct?');
  });

  it('one answer covers a full register', () => {
    show();
    const question = screen.getByRole('radiogroup', { name: 'Which brand uses Toast?' });
    expect(within(question).queryByRole('radio', { checked: true })).toBeNull();
    fireEvent.click(within(question).getByRole('radio', { name: 'Only Noodle Example' }));
    expect(mutate.register).toHaveBeenCalledWith({ posSystem: 'toast', segmentId: 's1' });
    fireEvent.click(within(question).getByRole('radio', { name: 'More than one brand' }));
    expect(mutate.register).toHaveBeenCalledWith({ posSystem: 'toast', segmentId: null });
  });

  it('shows the exceptions with item names and no raw code, and copies a choice for all registers', () => {
    state.registers = [{ ...toast, is_set: true, segment_id: 's1', is_in_books: false }];
    state.items = [
      { match_type: 'category', match_value: guid, label: guid, pos_category: null, sale_count: 9, example_items: ['Ramen', 'Gyoza'], is_set: false, segment_id: null, applies_to: null, has_all_choice: false },
      { match_type: 'category', match_value: 'drinks', label: 'Drinks', pos_category: null, sale_count: 5, example_items: ['Cola'], is_set: true, segment_id: null, applies_to: 'all', has_all_choice: true },
      { match_type: 'item', match_value: 'cola', label: 'Cola', pos_category: 'Drinks', sale_count: 5, example_items: null, is_set: true, segment_id: 's2', applies_to: 'all', has_all_choice: true },
    ];
    show();
    expect(screen.getByRole('link', { name: 'Sales Posting' })).toHaveAttribute('href', '/banking/sales-posting');
    press(/^Exceptions/);
    expect(screen.getByRole('dialog').textContent).not.toMatch(/"guid"|00000000/);
    pick('Choice for Items such as Ramen and Gyoza', 'Pretzel Example');
    expect(mutate.item.mock.calls[0][0]).toMatchObject({ segmentId: 's2' });
    expect(screen.getAllByText(/This choice is for all registers/)).toHaveLength(2);
    pick('Choice for Drinks', 'Same as Toast');
    expect(mutate.item.mock.calls[1][0]).toMatchObject({ segmentId: 's1' });
    // An item cannot copy its category, because the row for all registers would still win.
    fireEvent.keyDown(screen.getByRole('combobox', { name: 'Choice for Cola' }), { key: 'ArrowDown' });
    expect(screen.queryByRole('option', { name: 'Same as its category' })).not.toBeInTheDocument();
  });

  it('"Same as Toast" stores the brand of Toast when a choice for all registers is below', () => {
    state.registers = [{ ...toast, is_set: true, segment_id: 's2' }];
    state.items = [
      { match_type: 'category', match_value: 'beer', label: 'Beer', pos_category: null, sale_count: 5, example_items: null, is_set: true, segment_id: null, applies_to: 'register', has_all_choice: true },
    ];
    show();
    press(/^Exceptions/);
    pick('Choice for Beer', 'Same as Toast');
    expect(mutate.item.mock.calls[0][0]).toMatchObject({ segmentId: 's2' });
  });

  it('saves a suggestion only after a click, and protects a rule that the user cannot change', () => {
    state.setup = { step: 'costs', finished_at: null };
    const cost = { line_count: 2, money_in: 0, money_out: 90, is_set: false, segment_id: null, suggested_segment_id: null, can_edit: true };
    state.costs = [
      { ...cost, source: 'payee', source_key: 'noodle example royalty', label: 'Noodle Example Royalty', suggested_segment_id: 's1' },
      { ...cost, source: 'payee', source_key: 'landlord', label: 'Landlord' },
      { ...cost, source: 'rule', source_key: 'r1', label: 'Pretzel flour', is_set: true, segment_id: 's2', can_edit: false },
    ];
    show();
    expect(mutate.cost).not.toHaveBeenCalled();
    expect(screen.getByText('$90.00 paid, 2 transactions in the last 12 months. Suggestion: Noodle Example')).toBeInTheDocument();
    press('Use the suggestion');
    expect(mutate.cost).toHaveBeenCalledWith([{ cost: state.costs[0], segmentId: 's1' }]);
    pick('Choice for Landlord', 'Shared by all brands');
    expect(mutate.cost).toHaveBeenLastCalledWith([{ cost: state.costs[1], segmentId: null }]);
    expect(screen.getByRole('combobox', { name: 'Choice for Pretzel flour' })).toBeDisabled();
  });

  describe('the check', () => {
    const column = (name: string, type: string, now: number, after: number) => ({
      segment_id: type === 'segment' ? name : null, name, type, sales_now: now, sales_after: after, costs_now: 0, costs_after: 0,
    });
    const change = (to_change: number, closed = 0, blocked = 0) => ({ to_change, closed, blocked });
    beforeEach(() => {
      state.setup = { step: 'check', finished_at: null };
      state.months = [
        { start: '2026-05-01', bank: change(0), sales: change(0), columns: [column('Noodle Example', 'segment', 0, 0), column('Total', 'total', 0, 0)] },
        { start: '2026-04-01', bank: change(3, 1, 2), sales: change(20, 0, 1), columns: [column('Noodle Example', 'segment', 0, 180), column('Shared', 'shared', 180, 0), column('Total', 'total', 180, 180)] },
      ];
    });

    it('shows the month with changes, the counts, and changes only after the click', () => {
      show();
      const table = screen.getByRole('region', { name: 'Result for April 2026' });
      expect(within(table).getByText('$180.00', { selector: 'td:nth-child(2)', exact: false })).toHaveTextContent('now $0.00');
      expect(screen.getByText('20 register days and 3 bank transactions get a new brand (Mar 1, 2026 to May 14, 2026).')).toBeInTheDocument();
      expect(screen.getByText('1 entry in a closed month will not change.')).toBeInTheDocument();
      expect(screen.getByText(/^1 register day will not change now/)).toBeInTheDocument();
      expect(screen.getByText(/^2 bank transactions will not change/)).toBeInTheDocument();
      expect(mutate.apply).not.toHaveBeenCalled();
      press('Change 23 past entries');
      expect(mutate.apply).toHaveBeenCalledWith(expect.objectContaining({ start: '2026-03-01', end: '2026-05-14' }));
    });

    it('says from which day the brands count', () => {
      show();
      expect(screen.getByText(/You added the brands on April 20, 2026\. An entry that posted before that day has no brand/)).toBeInTheDocument();
    });

    it('warns about a split by bank account when the register sales are not in the books', () => {
      const started = show();
      expect(screen.queryByText(/that split can be wrong/)).not.toBeInTheDocument();
      started.unmount();
      state.posting = { start_date: '2026-04-15' };
      const later = show();
      // April 1 is before the start. The bank changes of May alone would give no warning.
      expect(screen.getByText(/^Before April 15, 2026, your register sales are not in the books\..*more than one brand, that split can be wrong/)).toBeInTheDocument();
      later.unmount();
      state.posting = { start_date: '2026-04-01' };
      const covered = show();
      expect(screen.queryByText(/that split can be wrong/)).not.toBeInTheDocument();
      covered.unmount();
      state.posting = null;
      show();
      expect(screen.getByText(/^Your register sales are not in the books\..*that split can be wrong/)).toBeInTheDocument();
    });

    it('a different month and a month with no sales', () => {
      show();
      pick('Show the result for', 'May 2026');
      expect(screen.queryByRole('status')).not.toBeInTheDocument();
      // With costs to divide and no sales, the owner must know why.
      (state.months[0] as { columns: { costs_after: number }[] }).columns.splice(1, 0, { ...column('Shared', 'shared', 0, 0), costs_after: 90 });
      pick('Show the result for', 'April 2026');
      pick('Show the result for', 'May 2026');
      expect(screen.getByRole('status')).toHaveTextContent('No brand has sales in May 2026');
    });

    it('a second click during the change does nothing', () => {
      state.apply = { isPending: true };
      show();
      expect(screen.getByRole('button', { name: /^The change runs/ })).toBeDisabled();
    });

    it('says what changed, and what to do after an error', () => {
      state.apply = { isSuccess: true, data: { bank: 3, sales: 20 } };
      show();
      expect(screen.getByText('Done. 20 register days and 3 bank transactions changed.')).toBeInTheDocument();
    });

    it('keeps the error in view', () => {
      state.apply = { error: new Error('no connection') };
      show();
      expect(screen.getByRole('alert')).toHaveTextContent('The change stopped: no connection');
    });

    it('a user who cannot post reads who can do it, and can finish', () => {
      state.canPost = false;
      mutate.setup.mockImplementation((_input, options) => options?.onSuccess?.());
      show();
      expect(screen.queryByRole('button', { name: /^Change/ })).not.toBeInTheDocument();
      expect(screen.getByText('A person who can edit transactions must do this change.')).toBeInTheDocument();
      press('Finish and show the report');
      expect(mutate.setup).toHaveBeenCalledWith({ step: 'check', isFinished: true }, expect.anything());
      expect(onFinish).toHaveBeenCalled();
    });
  });

  it('shows the error of the saved step', () => {
    state.setupError = new Error('no database');
    show();
    expect(screen.getByRole('alert')).toHaveTextContent('Could not load: no database');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });
});
