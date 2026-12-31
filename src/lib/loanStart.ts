import type { LedgerAccountOption } from '@/hooks/useLedgerAccountOptions';

export interface LoanStartValues {
  lender: string;
  payment: number;
  bankText: string;
}

/**
 * The accounts of a standard list. The user can select different ones.
 * Two loans on one account stop the check of the balance, so a used account is no suggestion.
 */
export function suggestLoanAccounts(accounts: readonly LedgerAccountOption[], usedAccountIds: readonly string[] = []) {
  const loans = accounts.filter((a) =>
    a.account_type === 'liability' && a.account_subtype === 'loan' && !usedAccountIds.includes(a.id));
  const liability = loans.find((a) => /long|loan|note/i.test(a.account_name)) ?? loans[0];
  const interest = accounts.find((a) => a.account_type === 'expense' && /interest/i.test(a.account_name));
  return { liability: liability?.id, interest: interest?.id };
}
