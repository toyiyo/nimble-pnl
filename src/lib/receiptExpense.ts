import type { ChartAccount } from '@/hooks/useChartOfAccounts';
import type { ReceiptImport } from '@/hooks/useReceiptImport';
import type { PaymentMethod, PendingOutflowStatus } from '@/types/pending-outflows';

export type ExpenseCategoryAccount = Pick<
  ChartAccount,
  'id' | 'account_code' | 'account_type' | 'account_subtype' | 'is_active'
>;

export interface ReceiptExpenseDraft {
  amount: string;
  categoryId: string | null;
  paymentMethod: PaymentMethod;
  referenceNumber: string;
}

export interface ReceiptExpenseErrors {
  vendor?: string;
  date?: string;
  amount?: string;
}

export interface LinkedExpense {
  id: string;
  amount: number;
  status: PendingOutflowStatus;
}

const DEFAULT_COGS_ACCOUNT_CODE = '5100';
const FOOD_COST_SUBTYPE = 'food_cost';

function activeCogsAccounts(
  accounts: readonly ExpenseCategoryAccount[] | null | undefined,
): ExpenseCategoryAccount[] {
  return (accounts ?? []).filter((a) => a.is_active && a.account_type === 'cogs');
}

export function hasActiveCogsAccount(
  accounts: readonly ExpenseCategoryAccount[] | null | undefined,
): boolean {
  return activeCogsAccounts(accounts).length > 0;
}

/** Returns the default category: COGS 5100, else the first food_cost COGS account. */
export function pickDefaultExpenseCategoryId(
  accounts: readonly ExpenseCategoryAccount[] | null | undefined,
): string | null {
  const activeCogs = activeCogsAccounts(accounts);
  const byCode = activeCogs.find((a) => a.account_code === DEFAULT_COGS_ACCOUNT_CODE);
  if (byCode) return byCode.id;
  return activeCogs.find((a) => a.account_subtype === FOOD_COST_SUBTYPE)?.id ?? null;
}

export const EMPTY_RECEIPT_EXPENSE_DRAFT: Readonly<ReceiptExpenseDraft> = {
  amount: '',
  categoryId: null,
  paymentMethod: 'other',
  referenceNumber: '',
};

/** Returns the receipt total as the text for the amount field. */
export function receiptExpenseAmount(receipt: Pick<ReceiptImport, 'total_amount'>): string {
  const total = receipt.total_amount;
  return total === null || total === undefined ? '' : String(total);
}

export function initialReceiptExpenseDraft(
  receipt: Pick<ReceiptImport, 'total_amount'>,
  defaultCategoryId: string | null,
): ReceiptExpenseDraft {
  return {
    ...EMPTY_RECEIPT_EXPENSE_DRAFT,
    amount: receiptExpenseAmount(receipt),
    categoryId: defaultCategoryId,
  };
}

/** The largest value that fits in pending_outflows.amount, NUMERIC(15,2). */
export const MAX_EXPENSE_AMOUNT = 9_999_999_999_999.99;

// Digits with an optional decimal part. Commas are allowed only as thousands separators
// (groups of 3 digits), so '1,5' and '1.234,56' do not parse to a wrong value.
const PLAIN_INTEGER = /^\d+$/;
const GROUPED_INTEGER = /^\d{1,3}(,\d{3})+$/;
const FRACTION_DIGITS = /^\d*$/;

function isPlainDecimal(text: string): boolean {
  const [intText, fracText, ...rest] = text.split('.');
  if (rest.length > 0) return false;
  if (fracText !== undefined && !FRACTION_DIGITS.test(fracText)) return false;
  // '.5' is valid, but '.' and '' are not.
  if (intText === '') return Boolean(fracText);
  return PLAIN_INTEGER.test(intText) || GROUPED_INTEGER.test(intText);
}

/**
 * Parses a user-typed amount and rounds it to cents, the same as NUMERIC(15,2).
 * The parse ignores '$' and spaces, and accepts ',' only as a thousands separator.
 * Returns null for blank text, signs, hex or exponent forms, and other text.
 */
export function parseExpenseAmount(value: string): number | null {
  const cleaned = value.replace(/[\s$]/g, '');
  if (!isPlainDecimal(cleaned)) return null;
  // Round the decimal text, not a binary float: 1.005 * 100 is 100.49999 in floating point.
  const [intText, fracText = ''] = cleaned.replace(/,/g, '').split('.');
  const digits = `${fracText}000`;
  const roundUp = digits[2] >= '5' ? 1 : 0;
  const cents = Number(intText || '0') * 100 + Number(digits.slice(0, 2)) + roundUp;
  return Number.isFinite(cents) ? cents / 100 : null;
}

/** Mirrors the RPC checks: vendor, date, and an amount above zero after rounding to cents. */
export function validateReceiptExpense(
  draft: ReceiptExpenseDraft,
  vendorName: string | null | undefined,
  purchaseDate: string | null | undefined,
): ReceiptExpenseErrors {
  const errors: ReceiptExpenseErrors = {};
  if (!vendorName?.trim()) errors.vendor = 'Enter a vendor name.';
  if (!purchaseDate) errors.date = 'Enter a purchase date.';
  const amount = parseExpenseAmount(draft.amount);
  if (amount === null || Math.round(amount * 100) <= 0) {
    errors.amount = 'Enter an amount greater than zero.';
  } else if (amount > MAX_EXPENSE_AMOUNT) {
    errors.amount = 'Enter a smaller amount.';
  }
  return errors;
}

export function hasActiveExpense(receipt: { pending_outflow?: LinkedExpense | null }): boolean {
  const linked = receipt.pending_outflow;
  return linked !== null && linked !== undefined && linked.status !== 'voided';
}

export function expenseErrorMessage(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === '23505') return 'This receipt already has an expense.';
  if (code === '42501') return 'You do not have permission to add expenses.';
  if (code === '22003') return 'The amount is too large.';
  return 'We could not add the expense. Try again.';
}
