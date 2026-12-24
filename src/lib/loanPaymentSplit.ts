export interface LoanSplit {
  interest: number;
  principal: number;
  fees: number;
  escrow: number;
}

/** Whole cents. Use it before you compare or add amounts. */
export const toCents = (amount: number) => Math.round(amount * 100);

/** Read a typed amount. Empty is zero. Returns null for text that is not an amount in whole cents. */
export function parseMoney(text: string): number | null {
  const clean = text.replace(/[$,\s]/g, '');
  if (clean === '') return 0;
  return /^(\d+(\.\d{0,2})?|\.\d{1,2})$/.test(clean) ? Number(clean) : null;
}

/** The part of the payment that is left for the principal. */
export function principalFromParts(payment: number, parts: Omit<LoanSplit, 'principal'>): number {
  const rest = toCents(payment) - toCents(parts.interest) - toCents(parts.fees) - toCents(parts.escrow);
  return Math.max(0, rest) / 100;
}

/** difference is the part of the payment that has no account yet. */
export function checkLoanSplit(payment: number, split: LoanSplit): { difference: number; isBalanced: boolean } {
  const parts = toCents(split.interest) + toCents(split.principal) + toCents(split.fees) + toCents(split.escrow);
  const cents = toCents(payment) - parts;
  return { difference: cents / 100, isBalanced: cents === 0 };
}
