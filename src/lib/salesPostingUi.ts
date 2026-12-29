/** Labels and small rules for the Sales Posting page. No data access here. */

import { formatCurrency } from '@/lib/utils';

export type SalesDayStatus =
  | 'posted'
  | 'empty'
  | 'not_selected'
  | 'waiting_source'
  | 'waiting_setup'
  | 'waiting_acceptance'
  | 'waiting_difference'
  | 'waiting_reconciled'
  | 'waiting_closed_month'
  | 'error';

export interface PosSalesDay {
  sale_date: string;
  pos_source: string;
  status: SalesDayStatus;
  difference: number;
  message: string | null;
  journal_entry_id: string | null;
  /** The total that the register gives, or null. */
  register_total: number | null;
  our_total: number | null;
}

export type TenderKind = 'card' | 'cash' | 'delivery' | 'gift_card' | 'discount';

export const SALES_DAY_STATUS_LABELS: Record<SalesDayStatus, string> = {
  posted: 'Posted',
  empty: 'No sales',
  not_selected: 'Register is off',
  waiting_source: 'Choose the register',
  waiting_setup: 'Needs an account',
  waiting_acceptance: 'Check the added sales',
  waiting_difference: 'Check the difference',
  waiting_reconciled: 'Bank is reconciled',
  waiting_closed_month: 'Month is closed',
  error: 'Error',
};

export const TENDER_KIND_LABELS: Record<TenderKind, string> = {
  card: 'Card',
  cash: 'Cash',
  delivery: 'Delivery partner',
  gift_card: 'Gift card',
  discount: 'Discount',
};

/** What each kind means, for a person who is not an accountant. */
export const TENDER_KIND_HELP: Record<TenderKind, string> = {
  card: 'A credit card, a debit card or a phone wallet. The card company keeps a fee and pays you some days later.',
  cash: 'Bills and coins that you put in the bank.',
  delivery: 'A company such as DoorDash or Uber Eats. The guest pays that company, and it pays you later.',
  gift_card: 'The guest uses a gift card that you sold before. No new money comes in.',
  discount: 'Not a payment. You gave the guest a lower price, for example with a coupon.',
};

/** What each main account holds. The key is the role, with the qualifier when it has one. */
export const ACCOUNT_HELP: Record<string, string> = {
  sales: 'The food and drinks that you sell.',
  'sales/service_charge': 'Only if your register adds a service charge.',
  'sales/fee': 'Only if your register adds a delivery fee.',
  'sales/delivery_markup': 'Only if you charge more for delivery orders.',
  discounts: 'Lower prices, for example coupons.',
  refunds: 'Money that you give back to guests.',
  sales_tax_payable: 'Tax that you collect and owe to the state.',
  tips_payable: 'Tips that you collect and owe to your team.',
  gift_card_liability: 'Gift cards that you sold and that guests did not use yet.',
  card_receivable: 'Card sales that the card company did not pay you yet.',
  cash_receivable: 'Cash from the register that is not in the bank yet.',
  delivery_receivable: 'Orders that the delivery partner did not pay you yet.',
  customer_deposits: 'Money that guests pay before the day of the order.',
  customer_receivable: 'Orders that guests pay on a later day.',
  card_fees: 'What the card company keeps from each deposit.',
  cash_over_short: 'Small differences between the payments and the sales.',
};

/** The status of post_card_deposits and get_deposits_categorized_as_sales. */
export const DEPOSIT_STATUS_LABELS: Record<string, string> = {
  posted: 'Posted',
  ready: 'Matched to a sales day',
  no_match: 'No match yet. Open Deposit Match',
  before_start: 'It pays for days before the start date',
  split: 'This deposit is split. Change it on the Banks page',
  no_account: 'Choose the card accounts first',
  closed_month: 'The month is closed',
  not_found: 'The deposit does not exist',
  excluded: 'It is a transfer, or a person excluded it',
  check_fee: 'The fee is larger than the rule permits. Check it in Deposit Match',
  check_match: 'The match does not cover the full deposit. Check it in Deposit Match',
  crosses_start: 'It also pays for days before the start date',
  reconciled: 'It is reconciled, so it does not change',
  amount_changed: 'The sales changed. Match the deposit again',
  source_off: 'The register is off, or the day waits for your choice of the register',
  person_cleared: 'A person cleared the category',
  account_inactive: 'A card account is not active',
};

/** The reasons of get_card_deposits_to_check. */
export const DEPOSIT_REASON_LABELS: Record<string, string> = {
  reconciled: 'The sales or the bank line changed after you reconciled this deposit. The entry did not change',
  amount_changed: 'The sales changed, so the deposit is no longer in the books. Match it again',
  person_cleared: 'A person cleared its category, so it does not post again',
  source_off: 'Its register is off, or the sales day waits for your choice of the register',
  before_start: 'It pays for days before the start date. Choose its category on the Banks page',
  suggested: 'More than one match is possible. Confirm it only if this deposit pays for that sales day',
  closed_month: 'It waits, because its month is closed',
  crosses_start: 'A part of it belongs to days before the start date. Choose its category on the Banks page',
  check_fee: 'The fee is outside the limits of the rule',
  check_match: 'The match does not cover the full deposit',
  no_account: 'Choose the card accounts first',
  account_inactive: 'An account is not active. Make it active, or choose a different account on the Accounts tab',
  fits_day: 'It fits a sales day that has no deposit yet. Confirm it, or choose a category on the Banks page',
  fits_days: 'It fits 2 or 3 sales days together. Confirm it, or choose a category on the Banks page',
  fits_no_day: 'It looks like a card deposit, but it fits no sales day. Choose its category on the Banks page',
  next_run: 'It has its match. It posts in the next 10 minutes',
  checking: 'It is new. The system looks for its sales day, 1 day at most',
  error: 'The last try failed. The system tries again each hour',
};

/** detail is the name of an account, or the text of an error. */
export function depositReasonLabel(reason: string, detail?: string | null): string {
  const label = DEPOSIT_REASON_LABELS[reason] ?? reason;
  return detail ? `${label} (${detail})` : label;
}

/** The page reads the oldest days that wait, up to this number. */
export const WAITING_DAYS_LIMIT = 30;

/** A day with one of these statuses needs a person. */
export const WAITING_STATUSES = ['waiting_source', 'waiting_setup', 'waiting_acceptance', 'waiting_difference', 'waiting_reconciled', 'waiting_closed_month', 'error'] as const;

export function needsAPerson(status: string): boolean {
  return WAITING_STATUSES.some((waiting) => waiting === status);
}

export function daysThatNeedAPerson(days: readonly PosSalesDay[]): PosSalesDay[] {
  return days
    .filter((day) => needsAPerson(day.status))
    .sort((a, b) => a.sale_date.localeCompare(b.sale_date) || a.pos_source.localeCompare(b.pos_source));
}

export function differenceLabel(difference: number): string {
  if (difference === 0) return 'Payments and sales agree';
  const word = difference < 0 ? 'less' : 'more';
  return `Payments are ${formatCurrency(Math.abs(difference))} ${word} than sales`;
}

/** The register total less our total, or null when the register gives none. */
export function registerDifference(day: Pick<PosSalesDay, 'register_total' | 'our_total'>): number | null {
  if (day.register_total === null || day.our_total === null) return null;
  return Math.round((day.register_total - day.our_total) * 100) / 100;
}

/** `manual_upload` becomes `Manual upload`. */
export function sourceLabel(source: string): string {
  const words = source.replace(/_/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}
