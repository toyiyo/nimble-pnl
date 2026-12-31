/** The rules of the accounting home page. No data access here. */

import type { Capability, Role } from '@/lib/permissions/types';
import type { SUBSCRIPTION_FEATURES } from '@/lib/subscriptionPlans';
import { formatDateOnly } from '@/lib/dateOnly';

/** `get_accounting_setup`. NULL: the role cannot read this fact. */
export interface AccountingSetup {
  has_accounts: boolean | null;
  has_bank: boolean;
  has_rule: boolean;
  has_opening: boolean;
  /** The register has sales. */
  has_sales: boolean;
  has_sales_posting: boolean;
  has_payroll: boolean | null;
  has_loan: boolean;
  has_equipment: boolean | null;
  has_brands: boolean;
  has_reconciliation: boolean;
  has_closed_month: boolean;
}

/** `get_accounting_attention` */
export interface AccountingAttention {
  lines_to_review: number;
  loan_payments: number;
  sales_days: number;
  monthly_entries: number | null;
  statement_banks: number;
  open_month: string | null;
  open_months: number;
}

export interface GuideAccess {
  role: Role | null;
  hasCapability: (capability: Capability) => boolean;
  hasFeature: (feature: keyof typeof SUBSCRIPTION_FEATURES) => boolean;
  /** The menu of the role has this page. */
  canOpen: (path: string) => boolean;
}

export type StepState =
  | 'done'
  | 'open'
  /** The plan does not have this page. */
  | 'locked'
  /** A different role does this step. */
  | 'other_role';

interface StepDefinition {
  id: string;
  title: string;
  /** What the step does. */
  what: string;
  why: string;
  time: string;
  button: string;
  /** The page, without the parameters. The menu decides who can open it. */
  page: string;
  path: string;
  isDone: (setup: AccountingSetup) => boolean | null;
  /** Many stores do not need the step. The text says which store can skip it. */
  skipText?: (setup: AccountingSetup) => string | null;
  feature?: keyof typeof SUBSCRIPTION_FEATURES;
  canDo?: (access: GuideAccess) => boolean;
  whoDoes?: string;
}

const canEditAccounts = ({ hasCapability }: GuideAccess) => hasCapability('edit:chart_of_accounts');
const canEditBooks = ({ hasCapability }: GuideAccess) => hasCapability('edit:transactions');
const isOwner = ({ role }: GuideAccess) => role === 'owner';
const OWNER_OR_ACCOUNTANT = 'The owner or the accountant does this step.';
const BOOKS_EDITOR = 'A person who can edit the transactions does this step.';

const STEPS: readonly StepDefinition[] = [
  {
    id: 'accounts',
    title: 'Create your categories',
    what: 'One click makes a list of categories for a restaurant, such as Food Cost, Rent and Wages.',
    why: 'Each dollar goes in one category. The categories make your profit and loss report.',
    time: '2 minutes',
    button: 'Create the categories',
    page: '/chart-of-accounts',
    path: '/chart-of-accounts',
    isDone: (setup) => setup.has_accounts,
    canDo: canEditAccounts,
    whoDoes: OWNER_OR_ACCOUNTANT,
  },
  {
    id: 'bank',
    title: 'Link your bank accounts',
    what: 'Connect your bank and your cards, or upload a statement file.',
    why: 'Each payment then comes in automatically. You do not type it.',
    time: '5 minutes',
    button: 'Link a bank',
    page: '/banking',
    path: '/banking',
    isDone: (setup) => setup.has_bank,
    feature: 'banking',
    canDo: ({ hasCapability }) => hasCapability('edit:banking'),
    whoDoes: 'A person who can edit the banks does this step.',
  },
  {
    id: 'rules',
    title: 'Make rules for repeated bank lines',
    what: 'A rule says, for example: each payment to the water company goes in Utilities.',
    why: 'You decide one time. The next line of that company gets its category automatically.',
    time: '10 minutes',
    button: 'Make a rule',
    page: '/banking',
    path: '/banking?open=rules',
    isDone: (setup) => setup.has_rule,
    feature: 'banking',
    // The access rule of categorization_rules.
    canDo: ({ role }) => role === 'owner' || role === 'manager',
    whoDoes: 'The owner or a manager does this step.',
  },
  {
    id: 'opening',
    title: 'Enter your opening balances',
    what: 'Type what you had and what you owed on the day before you started here.',
    why: 'Without these numbers, the reports show too little cash and too little debt.',
    time: '15 minutes, with a report from your old books',
    button: 'Enter the balances',
    page: '/journal-entries',
    path: '/journal-entries?tab=opening',
    isDone: (setup) => setup.has_opening,
    canDo: canEditBooks,
    whoDoes: BOOKS_EDITOR,
  },
  {
    id: 'sales-posting',
    title: 'Start sales posting',
    what: 'The sales of your register go in your books each day.',
    why: 'A bank deposit is not your sales. It contains tax and tips, and the card fee is already gone.',
    time: '10 minutes',
    button: 'Set up sales posting',
    page: '/banking/sales-posting',
    path: '/banking/sales-posting',
    isDone: (setup) => setup.has_sales_posting,
    skipText: (setup) => (setup.has_sales ? null : 'Skip it when no register is connected.'),
    canDo: canEditAccounts,
    whoDoes: OWNER_OR_ACCOUNTANT,
  },
  {
    id: 'payroll',
    title: 'Put payroll in the books',
    what: 'Import the report of your payroll provider. The app matches it with the bank payments.',
    why: 'The bank shows only what you paid. The books also need the wages and the taxes behind it.',
    time: '5 minutes for each payroll',
    button: 'Import a payroll',
    page: '/payroll/books',
    path: '/payroll/books',
    isDone: (setup) => setup.has_payroll,
    skipText: () => 'Skip it when you have no payroll.',
    feature: 'payroll',
    canDo: canEditBooks,
    whoDoes: BOOKS_EDITOR,
  },
  {
    id: 'loan',
    title: 'Add your loans',
    what: 'Record the lender, the rate and the balance. The app then divides each payment for you.',
    why: 'Only the interest is a cost. The rest of the payment makes your debt smaller.',
    time: '5 minutes for each loan',
    button: 'Add a loan',
    page: '/loans',
    path: '/loans?add=1',
    isDone: (setup) => setup.has_loan,
    skipText: () => 'Skip it when the business has no loan.',
    feature: 'assets',
    canDo: canEditBooks,
    whoDoes: BOOKS_EDITOR,
  },
  {
    id: 'equipment',
    title: 'List your equipment',
    what: 'Add each oven, cooler or build-out, with its price and the years that you use it.',
    why: 'You pay for an oven one time, but you use it for years. The app gives each month its part of the cost.',
    time: '3 minutes for each item',
    button: 'Add equipment',
    page: '/assets',
    path: '/assets?add=1',
    isDone: (setup) => setup.has_equipment,
    skipText: () => 'Skip it when you bought no large equipment.',
    feature: 'assets',
    canDo: ({ hasCapability }) => hasCapability('edit:assets'),
    whoDoes: 'A person who can edit the equipment does this step.',
  },
  {
    id: 'brands',
    title: 'Compare your brands',
    what: 'Give a name to each brand, location or department.',
    why: 'You get a profit and loss for each one, so you see which one makes money.',
    time: '10 minutes',
    button: 'Open the report',
    page: '/financial-statements',
    path: '/financial-statements',
    isDone: (setup) => setup.has_brands,
    skipText: () => 'Skip it when you have one brand in one location.',
    canDo: canEditAccounts,
    whoDoes: OWNER_OR_ACCOUNTANT,
  },
  {
    id: 'reconcile',
    title: 'Check a bank account against its statement',
    what: 'Compare your books with the bank statement, line by line. This is called "reconcile".',
    why: 'It finds a payment that is missing, or that is in the books two times.',
    time: '10 minutes for each account, each month',
    button: 'Reconcile an account',
    page: '/banking/reconcile',
    path: '/banking/reconcile',
    isDone: (setup) => setup.has_reconciliation,
    feature: 'banking',
    canDo: canEditBooks,
    whoDoes: BOOKS_EDITOR,
  },
  {
    id: 'month-close',
    title: 'Close your first month',
    what: 'The app checks the month, and then you lock it.',
    why: 'Nobody can change a closed month by accident. The numbers that you gave to your accountant stay the same.',
    time: '5 minutes each month',
    button: 'Close a month',
    page: '/banking/month-close',
    path: '/banking/month-close',
    isDone: (setup) => setup.has_closed_month,
    feature: 'banking',
    canDo: isOwner,
    whoDoes: 'Only the owner closes a month.',
  },
];

export interface GuideStep extends Omit<StepDefinition, 'isDone' | 'canDo' | 'skipText'> {
  state: StepState;
  /** The text for an optional step, or null for a step that each store needs. */
  skipText: string | null;
}

/** The steps that the role can open, each with its state. */
export function guideSteps(setup: AccountingSetup, access: GuideAccess): GuideStep[] {
  return STEPS.flatMap(({ isDone, canDo, skipText, ...step }) => {
    const done = isDone(setup);
    if (done === null || !access.canOpen(step.page)) return [];
    let state: StepState = 'open';
    if (done) state = 'done';
    else if (step.feature && !access.hasFeature(step.feature)) state = 'locked';
    else if (canDo && !canDo(access)) state = 'other_role';
    return [{ ...step, state, skipText: skipText?.(setup) ?? null }];
  });
}

export interface GuideProgress {
  done: number;
  total: number;
  /** No step stays open that this user can do and that the store needs. */
  isComplete: boolean;
}

/** An optional step and a step that the plan locks do not count. */
export function guideProgress(steps: readonly GuideStep[]): GuideProgress {
  const needed = steps.filter((step) => step.skipText === null && step.state !== 'locked');
  return {
    done: needed.filter((step) => step.state === 'done').length,
    total: needed.length,
    isComplete: needed.every((step) => step.state !== 'open'),
  };
}

/**
 * The setup drawer asks one time to start the books. A store that has the
 * accounts and one more step after the bank already uses the books.
 */
export function hasStartedBooks(setup: AccountingSetup): boolean {
  return setup.has_accounts === true && [
    setup.has_rule, setup.has_opening, setup.has_sales_posting, setup.has_payroll, setup.has_loan,
    setup.has_equipment, setup.has_reconciliation, setup.has_closed_month,
  ].some(Boolean);
}

// ---------------------------------------------------------------------------
// The work of this month
// ---------------------------------------------------------------------------

/** The two functions stop their count here. */
export const COUNT_LIMIT = 100;

export interface AttentionItem {
  id: string;
  text: string;
  why: string;
  button: string;
  page: string;
  path: string;
}

const countText = (count: number, one: string, many: string) => {
  if (count >= COUNT_LIMIT) return `${COUNT_LIMIT} or more ${many}`;
  return `${count} ${count === 1 ? one : many}`;
};

/** What waits for this user now. A user who cannot do the work gets no item. */
export function attentionItems(
  attention: AccountingAttention,
  access: GuideAccess,
): AttentionItem[] {
  const items: (AttentionItem & {
    count: number;
    canDo: (access: GuideAccess) => boolean;
    feature?: keyof typeof SUBSCRIPTION_FEATURES;
  })[] = [
    {
      id: 'lines',
      count: attention.lines_to_review,
      text: `${countText(attention.lines_to_review, 'bank line needs', 'bank lines need')} a category`,
      why: 'A line with no category is not in your profit and loss.',
      button: 'Give a category',
      page: '/transactions',
      path: '/transactions?show=uncategorized',
      canDo: canEditBooks,
    },
    {
      id: 'loan-payments',
      count: attention.loan_payments,
      text: `${countText(attention.loan_payments, 'loan payment needs', 'loan payments need')} a split`,
      why: 'The app suggests how much is interest and how much makes the debt smaller.',
      button: 'Split the payments',
      page: '/loans',
      path: '/loans',
      canDo: canEditBooks,
      feature: 'assets',
    },
    {
      id: 'sales-days',
      count: attention.sales_days,
      text: `${countText(attention.sales_days, 'day of sales waits', 'days of sales wait')} for you`,
      why: 'The register and the books do not agree on these days, or a choice is missing.',
      button: 'Open the days',
      page: '/banking/sales-posting',
      path: '/banking/sales-posting',
      canDo: canEditBooks,
    },
    {
      id: 'monthly',
      count: attention.monthly_entries ?? 0,
      text: `${countText(attention.monthly_entries ?? 0, 'month needs its part', 'months need their part')} of the equipment cost`,
      why: 'Each month gets a part of the price of your equipment. This is called "depreciation".',
      button: 'Post the months',
      page: '/assets',
      path: '/assets?tab=monthly',
      canDo: ({ hasCapability }) => hasCapability('edit:assets') && hasCapability('edit:transactions'),
      feature: 'assets',
    },
    {
      id: 'statements',
      count: attention.statement_banks,
      text: `${countText(attention.statement_banks, 'bank account has', 'bank accounts have')} no check for last month`,
      why: 'Compare the books with the bank statement. This is called "reconcile".',
      button: 'Reconcile',
      page: '/banking/reconcile',
      path: '/banking/reconcile',
      canDo: canEditBooks,
      feature: 'banking',
    },
    {
      id: 'open-month',
      count: attention.open_month === null ? 0 : 1,
      text: openMonthText(attention),
      why: 'Close a month after its numbers are correct. Then nobody can change it by accident.',
      button: 'Open Month Close',
      page: '/banking/month-close',
      path: '/banking/month-close',
      canDo: isOwner,
      feature: 'banking',
    },
  ];
  return items
    .filter(({ count, page, feature, canDo }) => (
      count > 0 && access.canOpen(page) && canDo(access) && (!feature || access.hasFeature(feature))
    ))
    .map(({ id, text, why, button, page, path }) => ({ id, text, why, button, page, path }));
}

function openMonthText({ open_month, open_months }: AccountingAttention): string {
  if (open_month === null) return '';
  const month = formatDateOnly(open_month, 'MMMM yyyy');
  return open_months > 1 ? `${open_months} finished months are open, from ${month}` : `${month} is finished, but not closed`;
}
