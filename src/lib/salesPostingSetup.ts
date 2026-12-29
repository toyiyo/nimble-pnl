/** The rules of the Sales Posting setup and of its status line. No data access here. */

import { addDaysToDateStr } from '@/lib/restaurantClock';
import { formatDateOnly } from '@/lib/dateOnly';
import { daysThatNeedAPerson, sourceLabel, WAITING_DAYS_LIMIT, type PosSalesDay } from '@/lib/salesPostingUi';

export const showDate = (date: string) => formatDateOnly(date, 'MMM d, yyyy');

/** `A`, `A and B`, `A, B and C`. */
export function joinWords(words: readonly string[]): string {
  if (words.length < 2) return words.join('');
  return `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
}

export const countOf = (count: number, noun: string) => `${count} ${noun}${count === 1 ? '' : 's'}`;

/** Invented numbers for the example in `HowItWorks`. */
export const EXAMPLE_DAY = {
  sales: 1000,
  tax: 80,
  tips: 120,
  guestsPay: 1200,
  cardFee: 36,
  deposit: 1164,
} as const;

// ---------------------------------------------------------------------------
// The start date
// ---------------------------------------------------------------------------

export const monthStart = (date: string) => `${date.slice(0, 7)}-01`;

/** 31 days after the first day of a month is always in the next month. */
export const nextMonthStart = (today: string) => monthStart(addDaysToDateStr(monthStart(today), 31));

/** Deposits of this month in a sales account count two times, so the next month is better. */
export function suggestStartDate(today: string, depositsThisMonth: number): string {
  return depositsThisMonth > 0 ? nextMonthStart(today) : monthStart(today);
}

/** `get_pos_tender_names` reads this number of days. The registers of the last 90 days show. */
export const CHECKED_DAYS = 35;

/** The first day that all setup checks read, when the start date is before it. If not, null. */
export function firstCheckedDay(startDate: string, today: string): string | null {
  const first = addDaysToDateStr(today, -CHECKED_DAYS);
  return isUsableStartDate(startDate) && startDate < first ? first : null;
}

/** The number of the limit field, or null when the text is not a correct limit. */
export function limitOf(text: string): number | null {
  const value = Number(text);
  return text.trim() !== '' && Number.isFinite(value) && value >= 0 ? value : null;
}

/** A person who types a year makes dates such as 0002-12-01 for a moment. */
export function isUsableStartDate(date: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(date) && date >= '2000-01-01';
}

// ---------------------------------------------------------------------------
// Accounts and register categories
// ---------------------------------------------------------------------------

/** suggest_sales_posting_accounts gives this order number to each register category. */
const CATEGORY_SORT_ORDER = 100;

export const isCategoryRow = (row: { sort_order: number }) => row.sort_order >= CATEGORY_SORT_ORDER;

/** The role and the qualifier are the key of a choice in the database. */
export const keyOfAccount = ({ role, qualifier }: { role: string; qualifier: string }) =>
  qualifier ? `${role}/${qualifier}` : role;

interface AccountState {
  account_id: string | null;
  /** The poster needs this account. */
  is_required: boolean;
  /** The poster can use it now. */
  is_ready: boolean;
}

/** Why the account needs the owner, or null. An account with a choice has no other account to use. */
export function accountProblem({ account_id, is_required, is_ready }: AccountState): string | null {
  if (is_ready) return null;
  if (account_id) return 'You cannot use this account. Choose a different one.';
  return is_required ? 'Needs your choice' : null;
}

/** The rows with no choice that have a suggestion, as choices. */
export function suggestedChoices(
  rows: readonly { role: string; qualifier: string; account_id: string | null; suggested_account_id: string | null }[],
) {
  return rows
    .filter((row) => !row.account_id && row.suggested_account_id)
    .map(({ role, qualifier, suggested_account_id }) => ({ role, qualifier, account_id: suggested_account_id }));
}

const GUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** The name of a register category, or null when the register sent only a code. */
function categoryName(category: string): string | null {
  const text = category.trim();
  if (text.startsWith('{')) {
    try {
      const name: unknown = JSON.parse(text).name;
      return typeof name === 'string' && name.trim() !== '' ? name.trim() : null;
    } catch {
      return null;
    }
  }
  return GUID.test(text) || /^\d+$/.test(text) ? null : text;
}

export function categoryTitle(category: string, exampleItems: readonly string[] | null) {
  const name = categoryName(category);
  if (name) return { title: name, detail: null };
  const items = exampleItems ?? [];
  return {
    title: items.length > 0 ? `Items such as ${joinWords(items)}` : 'Category with no name',
    detail: /^\d+$/.test(category.trim()) ? `Register code ${category.trim()}` : null,
  };
}

// ---------------------------------------------------------------------------
// The message of a day that waits
// ---------------------------------------------------------------------------

/** The labels of sales_posting_roles() in 20261228010000_sales_day_change_and_deposits.sql. */
const ROLE_LABELS: Record<string, string> = {
  sales: 'Sales',
  discounts: 'Discounts',
  refunds: 'Refunds',
  sales_tax_payable: 'Sales tax owed',
  tips_payable: 'Tips owed',
  gift_card_liability: 'Gift cards',
  card_receivable: 'Card money to collect',
  cash_receivable: 'Cash to deposit',
  delivery_receivable: 'Delivery partner money to collect',
  customer_deposits: 'Orders paid before their day',
  customer_receivable: 'Orders paid after their day',
  card_fees: 'Card fees',
  cash_over_short: 'Cash over and short',
};
const SETUP_PREFIX = 'Choose these: ';
const INACTIVE_TEXT = '. These accounts are not active: ';

function roleLabel(roleAndQualifier: string): string {
  if (roleAndQualifier === 'sales / fee') return 'Delivery fees on the register';
  const role = roleAndQualifier.split(' / ')[0];
  return ROLE_LABELS[role] ?? role.replace(/_/g, ' ');
}

/** `_post_pos_sales_day` writes role codes and raw category values. Show plain words. */
export function readableDayMessage(message: string | null): string | null {
  if (!message?.startsWith(SETUP_PREFIX)) return message;
  const [missing, inactive] = message.slice(SETUP_PREFIX.length).split(INACTIVE_TEXT);
  // A payment name or a JSON value can have a comma, so split only before a known word.
  const parts = missing.split(/, (?=account: |payment name: )/);
  const valuesOf = (word: string) =>
    parts.filter((part) => part.startsWith(word)).map((part) => part.slice(word.length));
  const accounts = [...new Set(valuesOf('account: ').map(roleLabel))];
  const names = valuesOf('payment name: ');
  return [
    accounts.length > 0 && `Choose an account for ${joinWords(accounts)}.`,
    names.length > 0 && `Choose a kind for the payment name${names.length === 1 ? '' : 's'} ${joinWords(names)}.`,
    inactive && `These accounts are not active: ${inactive}.`,
  ].filter(Boolean).join(' ');
}

// ---------------------------------------------------------------------------
// The setup steps
// ---------------------------------------------------------------------------

export interface SourceChoice {
  pos_source: string;
  /** null: the owner did not choose. */
  is_on: boolean | null;
  shared_days: number;
}

/** The choices that the owner made before the start, on top of the saved ones. */
export function withChoices<T extends SourceChoice>(sources: readonly T[], choices: Record<string, boolean>): T[] {
  return sources.map((row) => ({ ...row, is_on: choices[row.pos_source] ?? row.is_on }));
}

/**
 * `_post_pos_sales_day` stops a day when a different register, which is not off, also has sales.
 * shared_days does not name the other register, so with 3 registers this can ask for one choice too many.
 */
export function sourcesToChoose<T extends SourceChoice>(sources: readonly T[]): T[] {
  return sources.filter((row) =>
    row.is_on === null && row.shared_days > 0
    && sources.some((other) => other.pos_source !== row.pos_source && other.is_on !== false));
}

interface TenderKindRow {
  pos_source: string;
  kind: string | null;
}

/** The payment names of the registers that are not off. */
function usedTenders<T extends TenderKindRow>(tenders: readonly T[], sources: readonly SourceChoice[]): T[] {
  const isOff = new Set(sources.filter((row) => row.is_on === false).map((row) => row.pos_source));
  return tenders.filter((row) => !isOff.has(row.pos_source));
}

/** The payment names with no kind. A register that is off needs no choice. */
export const tendersToChoose = <T extends TenderKindRow>(tenders: readonly T[], sources: readonly SourceChoice[]): T[] =>
  usedTenders(tenders, sources).filter((row) => row.kind === null);

/** Guests pay by card on a register that goes in the books. */
export const hasCardSales = (tenders: readonly TenderKindRow[], sources: readonly SourceChoice[]): boolean =>
  usedTenders(tenders, sources).some((row) => row.kind === 'card');

export type SetupStepId = 'start-date' | 'accounts' | 'payment-names' | 'registers';

export interface SetupStep {
  id: SetupStepId;
  title: string;
  isDone: boolean;
  /** The value of the step, or what is missing. */
  summary: string;
}

export interface SetupInput {
  startDate: string;
  /** null: the count is not known. */
  depositCount: number | null;
  accounts: readonly AccountState[];
  tenders: readonly TenderKindRow[];
  sources: readonly SourceChoice[];
}

function startDateStep({ startDate, depositCount }: SetupInput): SetupStep {
  const step = { id: 'start-date', title: 'Start date' } as const;
  if (!isUsableStartDate(startDate)) return { ...step, isDone: false, summary: 'Choose a date' };
  const deposits = depositCount
    ? `. ${countOf(depositCount, 'deposit')} can count two times`
    : '';
  return { ...step, isDone: depositCount === 0, summary: `${showDate(startDate)}${deposits}` };
}

function accountsStep({ accounts }: Pick<SetupInput, 'accounts'>): SetupStep {
  const missing = accounts.filter((row) => accountProblem(row) !== null).length;
  return {
    id: 'accounts',
    title: 'Accounts',
    isDone: missing === 0,
    summary: missing === 0 ? 'All accounts are set' : `${countOf(missing, 'account')} to choose`,
  };
}

export const ALL_NAMES_HAVE_A_KIND = `All names of the last ${CHECKED_DAYS} days have a kind`;

function paymentNamesStep({ tenders, sources }: Pick<SetupInput, 'tenders' | 'sources'>): SetupStep {
  const step = { id: 'payment-names', title: 'Payment names' } as const;
  if (tenders.length === 0) return { ...step, isDone: false, summary: `No register sales in the last ${CHECKED_DAYS} days` };
  const missing = tendersToChoose(tenders, sources).length;
  return {
    ...step,
    isDone: missing === 0,
    summary: missing === 0 ? ALL_NAMES_HAVE_A_KIND : `${countOf(missing, 'name')} to choose`,
  };
}

function registersStep({ sources }: Pick<SetupInput, 'sources'>): SetupStep {
  const step = { id: 'registers', title: 'Registers' } as const;
  const labels = (rows: readonly SourceChoice[]) => joinWords(rows.map((row) => sourceLabel(row.pos_source)));
  if (sources.length === 0) return { ...step, isDone: false, summary: 'No register sales yet' };
  const toChoose = sourcesToChoose(sources);
  if (toChoose.length > 0) return { ...step, isDone: false, summary: `Choose ${labels(toChoose)}` };
  const used = sources.filter((row) => row.is_on !== false);
  if (used.length === 0) return { ...step, isDone: false, summary: 'All registers are off' };
  return { ...step, isDone: true, summary: labels(used) };
}

export function setupSteps(input: SetupInput): SetupStep[] {
  return [startDateStep(input), ...choiceSteps(input)];
}

/** The steps after the start date. The start does not wait for them. */
function choiceSteps(input: Omit<SetupInput, 'startDate' | 'depositCount'>): SetupStep[] {
  return [accountsStep(input), paymentNamesStep(input), registersStep(input)];
}

export const unfinishedChoices = (input: Parameters<typeof choiceSteps>[0]) =>
  choiceSteps(input).filter((step) => !step.isDone);

// ---------------------------------------------------------------------------
// The status line after the start
// ---------------------------------------------------------------------------

/** The system posts or checks a deposit with one of these reasons. No person is necessary. */
const REASONS_WITHOUT_A_PERSON: ReadonlySet<string> = new Set(['next_run', 'checking']);

interface DepositCount {
  count: number;
  /** The database stops at 90 rows. */
  hasMore: boolean;
}

/** A deposit that pays for days before the start date is correct in a sales account. */
export const isBeforeStartDeposit = (row: { match_status: string }) => row.match_status === 'before_start';

export function depositsThatNeedYou(
  inSalesAccounts: readonly { bank_transaction_id: string; match_status: string; total_count: number }[],
  toCheck: readonly { bank_transaction_id: string; reason: string; total_count: number }[],
): DepositCount {
  const ids = new Set([
    ...inSalesAccounts.filter((row) => !isBeforeStartDeposit(row)),
    ...toCheck.filter((row) => !REASONS_WITHOUT_A_PERSON.has(row.reason)),
  ].map((row) => row.bank_transaction_id));
  const isCut = (rows: readonly { total_count: number }[]) => rows.length > 0 && rows[0].total_count > rows.length;
  return { count: ids.size, hasMore: isCut(inSalesAccounts) || isCut(toCheck) };
}

export interface PostingStatusInput {
  isLoading: boolean;
  hasError: boolean;
  startDate: string;
  today: string;
  days: readonly PosSalesDay[];
  deposits: DepositCount;
  /** The titles of the setup steps that are not done. */
  unfinishedSteps: readonly string[];
  /** Guests pay by card, but no Deposit Match rule exists. No deposit then pays the card sales. */
  needsDepositMatch: boolean;
}

export interface PostingStatus {
  tone: 'loading' | 'error' | 'action' | 'info' | 'good';
  text: string;
  showDays: boolean;
  showDeposits: boolean;
  showDepositMatch: boolean;
}

/** A register sends its sales each day. After more days than this, the line does not say that all is good. */
const QUIET_DAYS = 3;

/** The page reads only some rows, so the full count can be larger. */
const atLeast = (count: number, noun: string, isCut: boolean) =>
  isCut ? `${count} or more ${noun}s` : countOf(count, noun);

/** The Post now button posts this number of days again. */
export const POST_NOW_DAYS = 31;

export const waitingDays = (count: number) => atLeast(count, 'day', count >= WAITING_DAYS_LIMIT);

const plain = (tone: PostingStatus['tone'], text: string): PostingStatus =>
  ({ tone, text, showDays: false, showDeposits: false, showDepositMatch: false });

/** The days and the deposits that need a person, or null. */
function needsYouStatus({ days: allDays, deposits }: PostingStatusInput): PostingStatus | null {
  const days = daysThatNeedAPerson(allDays).length;
  const total = days + deposits.count;
  if (total === 0) return null;
  const parts = [
    ...(days > 0 ? [waitingDays(days)] : []),
    ...(deposits.count > 0 ? [atLeast(deposits.count, 'deposit', deposits.hasMore)] : []),
  ];
  return {
    ...plain('action', `${joinWords(parts)} ${total === 1 ? 'needs' : 'need'} you.`),
    showDays: days > 0,
    showDeposits: deposits.count > 0,
  };
}

/** One line: all is good, or what needs the owner. The first case that is true wins. */
export function postingStatus(input: PostingStatusInput): PostingStatus {
  if (input.hasError) return plain('error', 'The status could not load. Refresh the page.');
  if (input.isLoading) return plain('loading', 'The page checks your days and deposits.');

  const needsYou = needsYouStatus(input);
  if (needsYou) return needsYou;

  if (input.startDate > input.today) {
    const steps = [...input.unfinishedSteps, ...(input.needsDepositMatch ? ['Deposit Match'] : [])];
    const next = steps.length === 0 ? 'The setup is complete.' : `Before that day, complete ${joinWords(steps)}.`;
    return {
      ...plain('info', `Sales posting starts on ${showDate(input.startDate)}. ${next}`),
      showDepositMatch: input.needsDepositMatch,
    };
  }
  if (input.needsDepositMatch) {
    return {
      ...plain('action', 'No deposit pays your card sales yet. Set up Deposit Match.'),
      showDepositMatch: true,
    };
  }

  const posted = input.days.filter((day) => day.status === 'posted').map((day) => day.sale_date);
  if (posted.length === 0) {
    return plain('info', 'No day has an entry yet. After the start, the complete days post in some minutes. Each new day posts in the morning.');
  }
  const last = posted.reduce((a, b) => (a > b ? a : b), '');
  if (last < addDaysToDateStr(input.today, -QUIET_DAYS)) {
    return plain('info', `No day after ${showDate(last)} is in your books. If you were open, check the register connection.`);
  }
  // The database gives the newest 90 deposits, so an older one can need a person.
  if (input.deposits.hasMore) {
    return { ...plain('info', 'More than 90 deposits wait for their match. Look at this page again later.'), showDeposits: true };
  }
  return plain('good', `All good. The last day in your books is ${showDate(last)}.`);
}
