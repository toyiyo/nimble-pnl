import type { BankFeedChange } from '@/hooks/useBankFeed';

import { formatDateOnly } from '@/lib/dateOnly';
import { formatCurrency } from '@/utils/pdfExport';

/**
 * A transaction that the bank canceled cannot return to the books. After a cancel the bank can still
 * post it, and then a person can put it back. A line can keep the status `reconciled`, so this also reads
 * the status of Stripe. The trigger `bank_transactions_keep_void_out` has the same rule.
 */
export function isCanceledByBank(
  transaction: { status: string; stripe_transaction_id?: string | null; stripe_status?: string | null },
): boolean {
  return transaction.status === 'void'
    || (transaction.stripe_status === 'void' && !!transaction.stripe_transaction_id?.startsWith('fctxn_'));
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
        ? 'It is matched to a card deposit. Check your bank statement. If the deposit is there, keep it. If it is not there, exclude it from its menu.'
        : 'It is matched to a card deposit. The app cannot undo that match. Keep it as it is, and add a journal entry for the difference.';
    case 'split':
      return step === 'void'
        ? 'It has a split, and we found no other copy. Check your bank statement. "Take it out" removes the full transaction from your books.'
        : 'It has a split. Accept deletes the split, and you split the new amount again.';
    case 'entry_differs':
      return 'Its entry in your books is different from its category. Choose a different category, and then the correct one.';
    case 'no_copy':
      return 'We found no other copy of this payment. Check your bank statement. If the payment is there, keep it. If it is not there, take it out.';
    case 'other_line':
      return `Your list also has ${detail}, with the same amount. If that is the same payment, take this one out. If it is a different payment, keep this one.`;
    case 'copy_ready':
      return 'We found the good copy. It takes the same place in your books, and your totals do not change.';
    case 'copy_choice':
      return 'We are not sure which transaction is the good copy. Compare the dates with your bank statement. Use one of these, or keep this one.';
    case 'copy_in_use':
      return 'It has an excluded copy, but we cannot use it. That copy has its own match, or it came from a file. Keep this one, so that your books have the payment one time.';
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
