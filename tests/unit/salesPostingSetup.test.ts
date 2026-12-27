import { describe, expect, it } from 'vitest';

import {
  accountProblem,
  categoryTitle,
  depositsThatNeedYou,
  EXAMPLE_DAY,
  firstCheckedDay,
  isUsableStartDate,
  limitOf,
  nextMonthStart,
  hasCardSales,
  postingStatus,
  readableDayMessage,
  setupSteps,
  sourcesToChoose,
  suggestedChoices,
  suggestStartDate,
  withChoices,
  type PostingStatusInput,
  type SetupInput,
} from '@/lib/salesPostingSetup';
import { ACCOUNT_HELP, type PosSalesDay } from '@/lib/salesPostingUi';

const source = (pos_source: string, is_on: boolean | null, shared_days = 5) => ({ pos_source, is_on, days: 20, shared_days });
const tender = (tender_name: string, kind: string | null, pos_source = 'toast') => ({ pos_source, tender_name, kind });
const account = (is_required: boolean, is_ready: boolean) => ({ account_id: null, is_required, is_ready });
const day = (over: Partial<PosSalesDay>): PosSalesDay => ({
  sale_date: '2026-03-02', pos_source: 'toast', status: 'posted', difference: 0,
  message: null, journal_entry_id: 'je-1', register_total: null, our_total: null, ...over,
});

describe('EXAMPLE_DAY', () => {
  it('balances: the deposit and the fee are the money that the guests pay', () => {
    const { sales, tax, tips, guestsPay, cardFee, deposit } = EXAMPLE_DAY;
    expect(sales + tax + tips).toBe(guestsPay);
    expect(deposit + cardFee).toBe(guestsPay);
  });
});

describe('the start date', () => {
  it('is the first day of this month when no deposit counts as sales', () => {
    expect(suggestStartDate('2026-12-26', 0)).toBe('2026-12-01');
  });

  it('is the first day of the next month when a deposit counts as sales', () => {
    expect(suggestStartDate('2026-11-26', 1)).toBe('2026-12-01');
    expect(suggestStartDate('2026-12-26', 3)).toBe('2027-01-01');
    expect(nextMonthStart('2026-01-31')).toBe('2026-02-01');
  });

  it.each([['2026-12-01', true], ['', false], ['0002-12-01', false], ['2026-12', false]])('%s is usable: %s', (date, ok) => {
    expect(isUsableStartDate(date)).toBe(ok);
  });
});

describe('categoryTitle', () => {
  it('shows the name of a category', () => {
    expect(categoryTitle('Hot Food', ['Pretzel'])).toEqual({ title: 'Hot Food', detail: null });
  });

  it('shows the name inside a JSON value', () => {
    expect(categoryTitle('{"guid": "g-1", "name": "Hot Food"}', null).title).toBe('Hot Food');
  });

  it('shows the items when the category has no name', () => {
    const json = '{"guid": "00000000-0000-4000-8000-000000000001", "entityType": "SalesCategory"}';
    expect(categoryTitle(json, ['Pretzel', 'Lemonade', 'Combo'])).toEqual({
      title: 'Items such as Pretzel, Lemonade and Combo', detail: null,
    });
    expect(categoryTitle('00000000-0000-4000-8000-000000000001', ['Pretzel']).title).toBe('Items such as Pretzel');
  });

  it('keeps a register number as a second line', () => {
    expect(categoryTitle('12', ['Pretzel', 'Lemonade'])).toEqual({
      title: 'Items such as Pretzel and Lemonade', detail: 'Register code 12',
    });
  });

  it('never shows raw JSON, also when it is not complete or has no items', () => {
    expect(categoryTitle('{"guid": "x"', null)).toEqual({ title: 'Category with no name', detail: null });
    expect(categoryTitle('{"name": ""}', []).title).toBe('Category with no name');
    expect(categoryTitle('{"name": 7}', []).title).toBe('Category with no name');
  });
});

describe('readableDayMessage', () => {
  it('changes role codes and raw JSON to plain words', () => {
    const message = 'Choose these: account: card_receivable / toast, account: sales / {"guid": "x", "entityType": "SalesCategory"}, '
      + 'account: sales / 12, account: sales / fee, payment name: House, Account, payment name: OTHER';
    expect(readableDayMessage(message)).toBe(
      'Choose an account for Card money to collect, Sales and Delivery fees on the register. '
      + 'Choose a kind for the payment names House, Account and OTHER.',
    );
  });

  it('uses the labels of the accounts for an order that is paid on a different day', () => {
    expect(readableDayMessage('Choose these: account: customer_deposits, account: customer_receivable')).toBe(
      'Choose an account for Orders paid before their day and Orders paid after their day.',
    );
    expect(ACCOUNT_HELP.customer_deposits).toBeTruthy();
    expect(ACCOUNT_HELP.customer_receivable).toBeTruthy();
  });

  it('keeps the names of accounts that are not active', () => {
    expect(readableDayMessage('Choose these: account: tips_payable. These accounts are not active: Old Tips')).toBe(
      'Choose an account for Tips owed. These accounts are not active: Old Tips.',
    );
  });

  it('keeps a different message and an unknown role', () => {
    expect(readableDayMessage('The month is closed')).toBe('The month is closed');
    expect(readableDayMessage(null)).toBeNull();
    expect(readableDayMessage('Choose these: account: new_role')).toBe('Choose an account for new role.');
  });
});

describe('sourcesToChoose', () => {
  it.each([
    ['one register needs no choice', [source('toast', null, 0)], []],
    ['two registers on the same days need a choice', [source('shift4', null), source('toast', null)], ['shift4', 'toast']],
    ['registers on different days need no choice', [source('shift4', null, 0), source('toast', null, 0)], []],
    ['a register that is off does not make the other one wait', [source('shift4', false), source('toast', null)], []],
    ['a register that is on makes the other one wait', [source('shift4', true), source('toast', null)], ['toast']],
  ])('%s', (_name, sources, expected) => {
    expect(sourcesToChoose(sources).map((row) => row.pos_source)).toEqual(expected);
  });

  it('uses the choices that the owner made before the start', () => {
    const rows = withChoices([source('shift4', null), source('toast', null)], { shift4: false });
    expect(rows.map((row) => row.is_on)).toEqual([false, null]);
    expect(sourcesToChoose(rows)).toEqual([]);
  });
});

describe('setupSteps', () => {
  const input = (over: Partial<SetupInput> = {}): SetupInput => ({
    startDate: '2026-12-01', depositCount: 0, accounts: [account(true, true), account(false, false)],
    tenders: [tender('CREDIT', 'card')], sources: [source('toast', null, 0)], ...over,
  });
  const states = (over: Partial<SetupInput>) =>
    Object.fromEntries(setupSteps(input(over)).map((step) => [step.id, step.isDone]));
  const summary = (id: string, over: Partial<SetupInput> = {}) => setupSteps(input(over)).find((step) => step.id === id)?.summary;

  it('has four steps in order, and all are done', () => {
    const steps = setupSteps(input());
    expect(steps.map((step) => step.id)).toEqual(['start-date', 'accounts', 'payment-names', 'registers']);
    expect(steps.every((step) => step.isDone)).toBe(true);
    expect(steps.map((step) => step.summary)).toEqual(['Dec 1, 2026', 'All accounts are set', 'All names of the last 35 days have a kind', 'Toast']);
  });

  it('the start date is not done with deposits, with no count and with a bad date', () => {
    expect(states({ depositCount: 2 })['start-date']).toBe(false);
    expect(states({ depositCount: null })['start-date']).toBe(false);
    expect(states({ startDate: '' })['start-date']).toBe(false);
    expect(summary('start-date', { depositCount: 1 })).toBe('Dec 1, 2026. 1 deposit can count two times');
    expect(summary('start-date', { depositCount: 2 })).toBe('Dec 1, 2026. 2 deposits can count two times');
    expect(summary('start-date', { startDate: '' })).toBe('Choose a date');
  });

  it('counts only the required accounts', () => {
    expect(states({ accounts: [account(true, false), account(true, false), account(false, false)] }).accounts).toBe(false);
    expect(summary('accounts', { accounts: [account(true, false), account(false, false)] })).toBe('1 account to choose');
  });

  it('is not done when a category has an account that the poster cannot use', () => {
    const wine = { account_id: 'a2', is_required: false, is_ready: false };
    expect(states({ accounts: [account(true, true), wine] }).accounts).toBe(false);
    expect(accountProblem(wine)).toBe('You cannot use this account. Choose a different one.');
  });

  it('counts the payment names with no kind, but not on a register that is off', () => {
    const tenders = [tender('OTHER', null), tender('CARD', null, 'shift4')];
    expect(summary('payment-names', { tenders })).toBe('2 names to choose');
    expect(states({ tenders: [tender('CARD', null, 'shift4'), tender('CREDIT', 'card')], sources: [source('shift4', false), source('toast', null)] })['payment-names']).toBe(true);
  });

  it('with no register sales, the last two steps are not done', () => {
    const none = { tenders: [], sources: [] };
    expect(states(none)).toMatchObject({ 'payment-names': false, registers: false });
    expect(summary('payment-names', none)).toBe('No register sales in the last 35 days');
    expect(summary('registers', none)).toBe('No register sales yet');
  });

  it('names the registers that need a choice', () => {
    const sources = [source('shift4', null), source('toast', null)];
    expect(states({ sources }).registers).toBe(false);
    expect(summary('registers', { sources })).toBe('Choose Shift4 and Toast');
    expect(summary('registers', { sources: [source('shift4', false), source('toast', true)] })).toBe('Toast');
    expect(summary('registers', { sources: [source('shift4', false), source('toast', false)] })).toBe('All registers are off');
    expect(states({ sources: [source('shift4', false), source('toast', false)] }).registers).toBe(false);
  });
});

describe('depositsThatNeedYou', () => {
  const inSales = (bank_transaction_id: string, total_count: number, match_status = 'no_match') =>
    ({ bank_transaction_id, total_count, match_status });

  it('counts each deposit one time, and not the ones that need no person', () => {
    expect(depositsThatNeedYou(
      [inSales('a', 5), inSales('a', 5), inSales('b', 5), inSales('early', 5, 'before_start'), inSales('early', 5, 'before_start')],
      [{ bank_transaction_id: 'c', reason: 'fits_day', total_count: 3 }, { bank_transaction_id: 'd', reason: 'next_run', total_count: 3 },
        { bank_transaction_id: 'e', reason: 'checking', total_count: 3 }],
    )).toEqual({ count: 3, hasMore: false });
  });

  it('says that more deposits exist behind the row limit', () => {
    expect(depositsThatNeedYou([inSales('a', 95)], [])).toEqual({ count: 1, hasMore: true });
  });
});

describe('hasCardSales', () => {
  const tender = (pos_source: string, kind: string | null) => ({ pos_source, kind });
  const source = (pos_source: string, is_on: boolean | null) => ({ pos_source, is_on, shared_days: 0 });

  it.each([
    ['a card on a register that is on', [tender('toast', 'card')], [source('toast', true)], true],
    ['a card on a register with no choice', [tender('toast', 'card')], [source('toast', null)], true],
    ['a card on a register that is off', [tender('toast', 'card'), tender('shift4', 'cash')], [source('toast', false), source('shift4', true)], false],
    ['no card', [tender('toast', 'cash'), tender('toast', null)], [source('toast', true)], false],
  ])('%s', (_name, tenders, sources, expected) => {
    expect(hasCardSales(tenders, sources)).toBe(expected);
  });
});

describe('postingStatus', () => {
  const input = (over: Partial<PostingStatusInput> = {}): PostingStatusInput => ({
    isLoading: false, hasError: false, startDate: '2026-03-01', today: '2026-03-10', days: [day({}), day({ sale_date: '2026-03-09' })],
    deposits: { count: 0, hasMore: false }, unfinishedSteps: [], needsDepositMatch: false, ...over,
  });

  it('says that all is good, with the last day in the books', () => {
    expect(postingStatus(input())).toMatchObject({ tone: 'good', text: 'All good. The last day in your books is Mar 9, 2026.' });
  });

  it('never says that all is good without the data', () => {
    expect(postingStatus(input({ isLoading: true })).tone).toBe('loading');
    expect(postingStatus(input({ hasError: true, isLoading: true })).tone).toBe('error');
  });

  it.each([
    [1, { count: 0, hasMore: false }, '1 day needs you.'],
    [3, { count: 2, hasMore: false }, '3 days and 2 deposits need you.'],
    [0, { count: 1, hasMore: false }, '1 deposit needs you.'],
    [30, { count: 90, hasMore: true }, '30 or more days and 90 or more deposits need you.'],
  ])('with %i days and deposits %o', (count, deposits, text) => {
    const days = Array.from({ length: count }, (_, i) => day({ sale_date: `2026-03-${i}`, status: 'waiting_setup' }));
    const status = postingStatus(input({ days, deposits }));
    expect(status).toEqual({ tone: 'action', text, showDays: count > 0, showDeposits: deposits.count > 0, showDepositMatch: false });
  });

  it('gives a future start date and the steps that are not done', () => {
    expect(postingStatus(input({ days: [], startDate: '2026-04-01' }))).toMatchObject({
      tone: 'info', text: 'Sales posting starts on Apr 1, 2026. The setup is complete.',
    });
    expect(postingStatus(input({ days: [], startDate: '2026-04-01', unfinishedSteps: ['Accounts', 'Payment names'] })).text)
      .toBe('Sales posting starts on Apr 1, 2026. Before that day, complete Accounts and Payment names.');
  });

  it('does not say that all is good with no Deposit Match rule', () => {
    expect(postingStatus(input({ needsDepositMatch: true }))).toMatchObject({
      tone: 'action', text: 'No deposit pays your card sales yet. Set up Deposit Match.', showDepositMatch: true,
    });
    expect(postingStatus(input({ days: [], startDate: '2026-04-01', needsDepositMatch: true }))).toMatchObject({
      tone: 'info', text: 'Sales posting starts on Apr 1, 2026. Before that day, complete Deposit Match.', showDepositMatch: true,
    });
  });

  it('does not say that all is good when the list of deposits is cut', () => {
    expect(postingStatus(input({ deposits: { count: 0, hasMore: true } }))).toMatchObject({
      tone: 'info', text: 'More than 90 deposits wait for their match. Look at this page again later.', showDeposits: true,
    });
  });

  it.each([['2026-03-12', 'good'], ['2026-03-13', 'info']])('with a last day of Mar 9, %s gives %s', (today, tone) => {
    expect(postingStatus(input({ today })).tone).toBe(tone);
  });

  it('says that no day posted yet', () => {
    expect(postingStatus(input({ days: [day({ status: 'empty' })] }))).toMatchObject({
      tone: 'info', text: 'No day has an entry yet. After the start, the complete days post in some minutes. Each new day posts in the morning.',
    });
  });
});

describe('firstCheckedDay', () => {
  it.each([['2026-11-21', null], ['2026-11-20', '2026-11-21'], ['', null]])('for a start on %j gives %j', (start, day) => {
    expect(firstCheckedDay(start, '2026-12-26')).toBe(day);
  });
});

describe('limitOf', () => {
  it.each([['5', 5], ['0', 0], ['2.50', 2.5], ['', null], [' ', null], ['-1', null], ['abc', null]])('%j gives %j', (text, value) => {
    expect(limitOf(text)).toBe(value);
  });
});

describe('suggestedChoices', () => {
  it('takes only the rows with a suggestion and no choice', () => {
    const row = (qualifier: string, account_id: string | null, suggested_account_id: string | null) =>
      ({ role: 'sales', qualifier, account_id, suggested_account_id });
    expect(suggestedChoices([row('a', null, 's1'), row('b', 'x', 's2'), row('c', null, null)]))
      .toEqual([{ role: 'sales', qualifier: 'a', account_id: 's1' }]);
  });
});
