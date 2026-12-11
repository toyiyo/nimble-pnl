import type { ChartAccount } from '@/hooks/useChartOfAccounts';
import type { ReceiptImport } from '@/hooks/useReceiptImport';
import type { PaymentMethod } from '@/types/pending-outflows';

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
  status: string;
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

export function initialReceiptExpenseDraft(
  receipt: Pick<ReceiptImport, 'total_amount'>,
  defaultCategoryId: string | null,
): ReceiptExpenseDraft {
  return {
    amount: receipt.total_amount == null ? '' : String(receipt.total_amount),
    categoryId: defaultCategoryId,
    paymentMethod: 'other',
    referenceNumber: '',
  };
}

/** Parses a user-typed amount. Returns null for blank or non-numeric text. */
export function parseExpenseAmount(value: string): number | null {
  const trimmed = value.trim();
  if (trimmed === '') return null;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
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
  }
  return errors;
}

export function hasActiveExpense(receipt: { pending_outflow?: LinkedExpense | null }): boolean {
  return receipt.pending_outflow != null && receipt.pending_outflow.status !== 'voided';
}

export function expenseErrorMessage(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === '23505') return 'This receipt already has an expense.';
  if (code === '42501') return 'You do not have permission to add expenses.';
  return 'We could not add the expense. Try again.';
}
