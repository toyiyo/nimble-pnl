/**
 * What each accounting page is for, in the words of a manager. The page shows
 * it in `PagePurpose`, and the accounting home page shows `summary`.
 * The numbers and the names in the examples are invented.
 */

export interface PageText {
  /** One line for the list of pages. */
  summary: string;
  purpose: string;
  example: string;
  /** The accounting words on the page, each with a plain meaning. */
  words?: readonly { word: string; meaning: string }[];
  /** The slug of the help article. */
  article: string;
}

const CATEGORY = { word: 'Category', meaning: 'the name for a type of money, such as Rent. Accountants say "account".' };
const DEPRECIATION = { word: 'Depreciation', meaning: 'the part of the price that each month uses.' };
const LIABILITY = { word: 'Liability', meaning: 'money that you owe.' };

export const PAGE_TEXTS = {
  '/banking': {
    summary: 'Link your bank, and give each payment and deposit a category.',
    purpose: 'Here you link your bank and tell the app what each payment and each deposit was for.',
    example: 'The bank shows "CITY WATER $212". You select Utilities, and the cost is in your profit and loss.',
    words: [CATEGORY, { word: 'Transaction', meaning: 'one payment or one deposit on your bank statement.' }],
    article: 'banking-connect-and-transactions',
  },
  '/transactions': {
    summary: 'Search all payments and deposits of your bank accounts.',
    purpose: 'Here you find any payment or deposit, and give it a category or change it.',
    example: 'You search "linen" and see what you paid the linen company this year.',
    words: [CATEGORY, { word: 'Debits', meaning: 'money that left the bank.' }, { word: 'Credits', meaning: 'money that came in.' }],
    article: 'banking-connect-and-transactions',
  },
  '/banking/deposit-match': {
    summary: 'Check that the card company sent you all your card money.',
    purpose: 'Here you check that the card sales of each day came to your bank.',
    example: 'You sold $1,000 by card on Friday. On Monday the bank shows $970. The app shows the $30 difference.',
    words: [{ word: 'Rule', meaning: 'which register pays into which bank account, and after how many days.' }],
    article: 'sales-posting-and-card-deposits',
  },
  '/expenses': {
    summary: 'Record a bill or a check before the bank shows it.',
    purpose: 'Here you record a bill or a check that you paid, but that the bank does not show yet.',
    example: 'You gave the plumber a check of $400 today. You record it, so you do not spend that money two times.',
    words: [{ word: 'Uncommitted expense', meaning: 'a payment that did not leave the bank yet.' }],
    article: 'expenses-and-print-checks',
  },
  '/print-checks': {
    summary: 'Write and print checks for your suppliers.',
    purpose: 'Here you write checks, print them, and see each check that you printed.',
    example: 'You pay the produce company $350. You print check 1042, and the app records the expense.',
    article: 'expenses-and-print-checks',
  },
  '/customers': {
    summary: 'Keep the names of the people and companies that you invoice.',
    purpose: 'Here you keep the contact details of each customer that gets an invoice from you.',
    example: 'An office orders lunch each week. You add the office one time, and then invoice it each month.',
    article: 'invoices-and-customers',
  },
  '/invoices': {
    summary: 'Send an invoice, for example for catering.',
    purpose: 'Here you send an invoice to a customer who pays later, and you see who paid.',
    example: 'You cater a party for $900. You send an invoice, and the customer pays it online.',
    words: [{ word: 'Invoice', meaning: 'a bill that you send to a customer.' }],
    article: 'invoices-and-customers',
  },
  '/stripe-account': {
    summary: 'Set up the account that receives invoice payments.',
    purpose: 'Here you set up the account that receives the online payments for your invoices.',
    example: 'A customer pays an invoice of $900 by card. Stripe sends the money to your bank.',
    words: [{ word: 'Stripe', meaning: 'the company that processes the online payments.' }],
    article: 'invoices-and-customers',
  },
  '/chart-of-accounts': {
    summary: 'Keep the list of categories for your money.',
    purpose: 'This is the list of categories for all your money. Accountants call it the chart of accounts.',
    example: 'You start to sell gift cards. You add a category for them, so they do not mix with food sales.',
    words: [
      { word: 'Asset', meaning: 'something that you have, such as cash or an oven.' },
      LIABILITY,
      { word: 'Equity', meaning: 'what is yours after you pay all debts.' },
      { word: 'Revenue', meaning: 'your sales.' },
    ],
    article: 'chart-of-accounts-and-intelligence',
  },
  '/banking/sales-posting': {
    summary: 'Put the sales of your register in your books each day.',
    purpose: 'Here the sales of your register go in your books, with the tax, the tips and the card fees apart.',
    example: 'The bank shows a deposit of $1,164. Your real sales were $1,000. The rest is tax and tips, less a card fee.',
    words: [
      { word: 'Books', meaning: 'the full record of your money.' },
      { word: 'Post', meaning: 'write an amount in the books.' },
    ],
    article: 'sales-posting-and-card-deposits',
  },
  '/payroll/books': {
    summary: 'Put wages and payroll taxes in your books.',
    purpose: 'Here you put each payroll in your books, and match it with the payments that left your bank.',
    example: 'The bank shows $6,000 to staff and $1,900 for taxes. The app records $7,900 of labor cost, by department.',
    words: [
      { word: 'Net pay', meaning: 'what your staff receives.' },
      { word: 'Deductions', meaning: 'money that you keep from the wages to pay it to a different company.' },
      { word: 'Withdrawal', meaning: 'a payment that left your bank.' },
    ],
    article: 'payroll-in-the-books',
  },
  '/loans': {
    summary: 'See what you owe, and split each loan payment into interest and debt.',
    purpose: 'Here you record a loan one time. The app then splits each payment into interest and principal.',
    example: 'You pay the bank $1,500. $400 is interest, which is a cost. $1,100 makes your debt smaller, so it is not a cost.',
    words: [
      { word: 'Principal', meaning: 'the part of a payment that makes your debt smaller.' },
      { word: 'Interest', meaning: 'the price of the loan.' },
      { word: 'Draw', meaning: 'money that the lender pays to you or to a supplier.' },
    ],
    article: 'loans',
  },
  '/assets': {
    summary: 'List your equipment, and spread its cost over the years.',
    purpose: 'Here you list your equipment and other large purchases. The app spreads the price over the years that you use them.',
    example: 'You buy an oven for $6,000 and use it for 5 years. Each month gets $100 of the cost, not one month $6,000.',
    words: [
      { word: 'Asset', meaning: 'something of value that you use for years.' },
      DEPRECIATION,
      { word: 'Net book value', meaning: 'the price, less the depreciation until now.' },
      { word: 'Amortization', meaning: 'the same idea for a fee or a loan cost.' },
      { word: 'Disposed', meaning: 'sold, broken or thrown away.' },
    ],
    article: 'assets-and-depreciation',
  },
  '/journal-entries': {
    summary: 'Record a change in the books that the bank does not show.',
    purpose: 'Here you record what no bank line shows, and you see who changed what. Most stores need it only now and then.',
    example: 'You paid $1,200 of insurance for 12 months. A recurring entry gives $100 of it to each month.',
    words: [
      { word: 'Journal entry', meaning: 'one record in the books. It always has two sides with the same total.' },
      { word: 'Debit and credit', meaning: 'the names of the two sides.' },
      { word: 'Opening balances', meaning: 'what you had and what you owed on the day you started here.' },
    ],
    article: 'journal-entries',
  },
  '/banking/reconcile': {
    summary: 'Compare your books with the bank statement.',
    purpose: 'Here you prove that your books and your bank statement agree. This is called "reconcile".',
    example: 'The statement ends with $8,200, and the books say $8,450. The difference of $250 is a payment that you forgot.',
    words: [
      { word: 'Statement', meaning: 'the monthly list that the bank gives you.' },
      { word: 'Cleared', meaning: 'the line is also on the statement.' },
    ],
    article: 'banking-connect-and-transactions',
  },
  '/banking/month-close': {
    summary: 'Lock a finished month, so its numbers stay the same.',
    purpose: 'Here you check a finished month and lock it. Then its numbers do not change.',
    example: 'You gave the June report to your bank. You close June, so nobody changes it by accident.',
    words: [
      { word: 'Close', meaning: 'lock the month. The owner can open it again.' },
      { word: 'Clearing account', meaning: 'a category that holds money for a short time. It must go back to zero.' },
      { word: 'Trial balance', meaning: 'the list of all categories with their totals. The two sides must agree.' },
    ],
    article: 'banking-connect-and-transactions',
  },
  '/financial-statements': {
    summary: 'See your sales, your costs and your profit.',
    purpose: 'Here you see if you made money. The first tab, Income Statement, is your profit and loss (P&L).',
    example: 'In March you sold $80,000 and spent $72,000. The report shows a profit of $8,000, and where the money went.',
    words: [
      { word: 'Income statement', meaning: 'the profit and loss of a period.' },
      { word: 'Balance sheet', meaning: 'what you have and what you owe on one day.' },
      { word: 'Cash flow', meaning: 'why your cash went up or down.' },
      { word: 'Trial balance', meaning: 'the total of each category, for your accountant.' },
      { word: 'Cost of goods sold', meaning: 'what you paid for the food, drinks and packaging that you sold.' },
      { word: 'Prime cost', meaning: 'food and labor together, your two largest costs.' },
      { word: 'Ledger', meaning: 'the list of all entries in the books.' },
    ],
    article: 'financial-statements',
  },
  '/budget': {
    summary: 'Know how much you must sell each day to pay all costs.',
    purpose: 'Here you write your usual costs. The app tells you how much you must sell each day to pay them.',
    example: 'Rent, wages and food cost $2,400 each day. You make money only when you sell more than $2,400.',
    words: [
      { word: 'Break-even', meaning: 'the sales that pay all costs, with no profit and no loss.' },
      { word: 'Fixed cost', meaning: 'a cost that stays the same when sales change, such as rent.' },
      { word: 'Variable cost', meaning: 'a cost that goes up with sales, such as food.' },
      { word: 'Run rate', meaning: 'what you spend if each day is the same as now.' },
    ],
    article: 'budget-break-even',
  },
  '/financial-intelligence': {
    summary: 'See where your cash goes, and how long it lasts.',
    purpose: 'Here you see how money goes in and out of your bank, and what you spend most on.',
    example: 'You spend $300 more each day than you receive. The page shows that your cash lasts 40 days.',
    words: [
      { word: 'Cash flow', meaning: 'money in, less money out.' },
      { word: 'Liquidity', meaning: 'how long your cash lasts.' },
    ],
    article: 'chart-of-accounts-and-intelligence',
  },
  '/tax-package': {
    summary: 'Download the year for the person who does your taxes.',
    purpose: 'Here you download all reports of a year in one file, for the person who prepares your tax return.',
    example: 'In January you select last year, and send one file to your tax preparer.',
    words: [
      { word: 'Tax line', meaning: 'the line of the tax form where a category goes.' },
      { word: 'Ledger', meaning: 'the list of all entries in the books.' },
    ],
    article: 'tax-package',
  },
} as const satisfies Record<string, PageText>;

export type AccountingPage = keyof typeof PAGE_TEXTS;

export const pageText = (page: string): PageText | undefined =>
  (PAGE_TEXTS as Record<string, PageText>)[page];

/** Views with no menu entry of their own. `page` is the menu page that holds the view. */
export const EXTRA_VIEWS: readonly { page: AccountingPage; path: string; label: string; summary: string }[] = [
  {
    page: '/banking', path: '/banking?open=rules', label: 'Rules',
    summary: 'Give repeated bank lines a category automatically.',
  },
  {
    page: '/banking', path: '/banking?tab=upload_statement', label: 'Upload a Statement',
    summary: 'Add bank lines from a file, when you cannot link the bank.',
  },
  {
    page: '/journal-entries', path: '/journal-entries?tab=opening', label: 'Opening Balances',
    summary: 'Enter what you had and what you owed on the day you started.',
  },
  {
    page: '/assets', path: '/assets?tab=monthly', label: 'Monthly Entries',
    summary: 'Give each month its part of the cost of equipment, fees and allowances.',
  },
  {
    page: '/assets', path: '/assets?tab=review', label: 'Equipment Review',
    summary: 'Find equipment that has no payment, or a payment in the wrong category.',
  },
];
