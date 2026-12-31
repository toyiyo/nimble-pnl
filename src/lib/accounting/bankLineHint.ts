/** Finds a bank line that has a better place than one category. No data access here. */

export type BankLineHintKind = 'loan' | 'payroll' | 'equipment' | 'card_deposit';

export interface BankLineFacts {
  amount: number;
  /** The description, the merchant and the payee. */
  texts: readonly (string | null | undefined)[];
  /** The subtype of the selected or saved category. */
  accountSubtype?: string | null;
  isSplit?: boolean;
  isTransfer?: boolean;
}

const LOAN_WORDS = /\b(loans?|sba|mortgage|lending|lender|financing)\b/i;
const PAYROLL_WORDS = /\b(payroll|toast payr|gusto|adp|paychex|paycom|paycor|paylocity|onpay|rippling|surepayroll|patriot software)\b/i;
const CARD_WORDS = /\b(toast|square|clover|shift4|bankcard|merchant (dep|deposit|services|settlement)|doordash|grubhub|uber ?eats)\b/i;

const MONEY_OUT_SUBTYPES: Record<string, BankLineHintKind> = {
  loan: 'loan',
  long_term_liabilities: 'loan',
  payroll: 'payroll',
  payroll_liabilities: 'payroll',
  labor: 'payroll',
  fixed_assets: 'equipment',
};
const SALES_SUBTYPES = new Set(['sales', 'food_sales', 'beverage_sales', 'alcohol_sales']);

/** The selected category says more than the words of the bank, so it comes first. */
export function bankLineHint({ amount, texts, accountSubtype, isSplit, isTransfer }: BankLineFacts): BankLineHintKind | null {
  if (isSplit || isTransfer || amount === 0) return null;
  const text = texts.filter(Boolean).join(' ');
  if (amount > 0) {
    return SALES_SUBTYPES.has(accountSubtype ?? '') || CARD_WORDS.test(text) ? 'card_deposit' : null;
  }
  const fromCategory = MONEY_OUT_SUBTYPES[accountSubtype ?? ''];
  if (fromCategory) return fromCategory;
  if (LOAN_WORDS.test(text)) return 'loan';
  if (PAYROLL_WORDS.test(text)) return 'payroll';
  return null;
}

export interface HintText {
  text: string;
  button: string;
  /** The menu path. The menu decides who can open it. */
  page: string;
  path: string;
}

/** What the hint says. Null: the app already does this work. */
export function hintText(
  kind: BankLineHintKind,
  lineId: string,
  { hasLoan, hasSalesPosting }: { hasLoan: boolean; hasSalesPosting: boolean },
): HintText | null {
  switch (kind) {
    case 'loan':
      return {
        text: hasLoan
          ? 'This looks like a loan payment. Loans splits it into interest (a cost) and principal (it makes your debt smaller).'
          : 'This looks like a loan payment. Add the loan one time. The app then splits each payment into interest and principal, which makes your debt smaller.',
        button: hasLoan ? 'Split this payment' : 'Add the loan',
        page: '/loans',
        path: `/loans?line=${encodeURIComponent(lineId)}`,
      };
    case 'payroll':
      return {
        text: 'This looks like payroll. Payroll in the Books records the wages and the taxes behind this payment.',
        button: 'Open Payroll in the Books',
        page: '/payroll/books',
        path: '/payroll/books',
      };
    case 'equipment':
      return {
        text: 'This looks like equipment. If it is not in your equipment list, add it. The app then spreads the price over the years that you use it.',
        button: 'Add the equipment',
        page: '/assets',
        path: '/assets?add=1',
      };
    case 'card_deposit':
      if (hasSalesPosting) return null;
      return {
        text: 'This looks like card or delivery money. It contains tax and tips, and the fee is already gone. Sales Posting records your real sales.',
        button: 'Set up Sales Posting',
        page: '/banking/sales-posting',
        path: '/banking/sales-posting',
      };
  }
}
