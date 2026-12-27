import type { BankFeedChange } from '@/hooks/useBankFeed';

import { formatDateOnly } from '@/lib/dateOnly';
import { formatCurrency } from '@/utils/pdfExport';

/** `bank_feed_void_reason()` in SQL has the same text. */
export const VOID_REASON = 'The bank canceled this transaction (Stripe status: void)';

/**
 * A transaction that the bank canceled cannot return to the books. After a cancel the bank can still
 * post it: then the status is `posted`, and a person can put it back.
 */
export function isCanceledByBank(transaction: { status: string; excluded_reason: string | null }): boolean {
  return transaction.status === 'void' || (transaction.status === 'reconciled' && transaction.excluded_reason === VOID_REASON);
}

const RECONCILED_STEP: Record<string, string> = {
  completed: 'It is in a completed reconciliation. Undo that reconciliation on the Reconciliation tab first.',
  in_progress: 'It is cleared in a reconciliation in progress. Clear its mark there first.',
  old_mark: 'It has an old reconciled mark. The owner can clear the old marks on the Reconciliation tab.',
  old_status: 'It has an old reconciled status. Accept applies the change and keeps the status.',
};

/** The text that tells the user the next step. */
export function nextStep({ reason, detail, step }: BankFeedChange, isOwner: boolean): string {
  switch (reason) {
    case null:
      return 'Nothing stops this change now. Accept it, or keep the transaction as it is.';
    case 'closed_period': {
      const month = formatDateOnly(`${detail}-01`, 'MMMM yyyy');
      return isOwner ? `${month} is closed. Reopen it on the Reconciliation tab first.` : `Ask the owner to reopen ${month}.`;
    }
    case 'reconciled':
      return RECONCILED_STEP[detail ?? ''] ?? RECONCILED_STEP.completed;
    case 'transfer':
      return 'It is one side of a transfer. Use Undo Transfer in its menu first.';
    case 'expense_match':
      return 'It is matched to an expense. Undo the match on the Expenses page first.';
    case 'payroll':
      return 'It is matched to a payroll. Undo the match on the Payroll in the books page first.';
    case 'loan':
      return 'It is a loan payment or a loan deposit. Undo it on the Assets page first.';
    case 'asset':
      return 'It is a purchase of an asset. Change its category first.';
    case 'deposit':
      return step === 'void'
        ? 'It is matched to a card deposit. Exclude it from its menu, because the bank canceled it.'
        : 'It is matched to a card deposit. The app cannot undo that match. Keep it as it is, and add a journal entry for the difference.';
    case 'split':
      return step === 'void'
        ? 'It has a split. Accept takes the full transaction out of your books.'
        : 'It has a split. Accept deletes the split, and you split the new amount again.';
    case 'entry_differs':
      return step === 'void'
        ? 'Its entry in your books is not the usual one. Accept reverses that entry.'
        : 'Its entry in your books is different from its category. Choose the category again first.';
    case 'not_posted':
      return `The books refused this change: ${detail ?? 'unknown error'}. Fix the cause, then accept.`;
    case 'returned':
      return 'The bank canceled it, and then posted it. Accept puts it back in your books.';
  }
}

/** The old value and the new value, or what the bank did. */
export function changeText({ step, amount, new_amount }: BankFeedChange): string {
  if (step === 'void') return `${formatCurrency(amount)}, canceled by the bank`;
  if (step === 'returned') return `${formatCurrency(new_amount)}, posted by the bank`;
  return `${formatCurrency(amount)} → ${formatCurrency(new_amount)}`;
}
