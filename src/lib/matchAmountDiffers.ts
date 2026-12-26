import { formatCurrency } from '@/utils/pdfExport';

/** The match changed nothing. The user must confirm the difference first. */
export class MatchAmountDiffersError extends Error {
  constructor(expenseAmount: number, bankAmount: number) {
    super(`The expense is ${formatCurrency(expenseAmount)}. The bank transaction is ${formatCurrency(bankAmount)}.`);
    this.name = 'MatchAmountDiffersError';
  }
}
