/**
 * The draft of a journal entry on the screen. All sums are in cents, so
 * 0.1 + 0.2 equals 0.3. The server checks the entry again with
 * post_journal_entry.
 */

export interface DraftLine {
  id: string;
  accountId: string;
  debit: string;
  credit: string;
  note: string;
}

export interface JournalEntryDraft {
  date: string;
  memo: string;
  lines: DraftLine[];
}

export interface PostLine {
  account_id: string;
  debit: number;
  credit: number;
  description: string | null;
}

const AMOUNT = /^\$?(\d{1,3}(?:,\d{3})+|\d+)?(?:\.(\d{1,2}))?$/;

/** The cents of an amount that a person typed. Empty text is 0. Null means that the text is not an amount. */
export function parseCents(text: string): number | null {
  const value = text.trim();
  if (value === '') return 0;
  const match = AMOUNT.exec(value);
  if (!match || (match[1] === undefined && match[2] === undefined)) return null;
  return Number((match[1] ?? '0').replace(/,/g, '')) * 100 + Number((match[2] ?? '0').padEnd(2, '0'));
}

export const formatCents = (cents: number): string =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(cents / 100);

export const newDraftLine = (values: Partial<DraftLine> = {}): DraftLine => ({
  id: crypto.randomUUID(), accountId: '', debit: '', credit: '', note: '', ...values,
});

const isEmpty = (line: DraftLine) => !line.accountId && !line.debit.trim() && !line.credit.trim() && !line.note.trim();

export function draftTotals(lines: DraftLine[]): { debit: number; credit: number; difference: number } {
  const debit = lines.reduce((sum, line) => sum + (parseCents(line.debit) ?? 0), 0);
  const credit = lines.reduce((sum, line) => sum + (parseCents(line.credit) ?? 0), 0);
  return { debit, credit, difference: debit - credit };
}

function checkLine(line: DraftLine, label: string): string | null {
  const debit = parseCents(line.debit);
  const credit = parseCents(line.credit);
  if (debit === null || credit === null) return `${label}: the amount is not correct.`;
  if (debit > 0 && credit > 0) return `${label}: use one side, a debit or a credit.`;
  if (debit === 0 && credit === 0) return `${label}: the amount is missing.`;
  if (!line.accountId) return `${label}: the account is missing.`;
  return null;
}

/** The problems of the lines. An empty list means that the lines can post. */
export function checkLines(lines: DraftLine[]): string[] {
  const problems: string[] = [];
  let used = 0;
  lines.forEach((line, index) => {
    if (isEmpty(line)) return;
    used += 1;
    const problem = checkLine(line, `Line ${index + 1}`);
    if (problem) problems.push(problem);
  });
  if (used < 2) problems.push('The entry needs at least two lines.');
  const { difference } = draftTotals(lines);
  if (difference !== 0) problems.push(`The debits and the credits differ by ${formatCents(Math.abs(difference))}.`);
  return problems;
}

/** The problems of a draft. An empty list means that the user can save it. */
export function checkDraft({ date, memo, lines }: JournalEntryDraft): string[] {
  const problems = checkLines(lines);
  if (!memo.trim()) problems.unshift('The memo is missing.');
  if (!date) problems.unshift('The date is missing.');
  return problems;
}

/** The lines for the SQL functions, in dollars. */
export function toPostLines(lines: DraftLine[]): PostLine[] {
  return lines.filter((line) => !isEmpty(line)).map((line) => ({
    account_id: line.accountId,
    debit: (parseCents(line.debit) ?? 0) / 100,
    credit: (parseCents(line.credit) ?? 0) / 100,
    description: line.note.trim() || null,
  }));
}

const centsText = (dollars: number): string => (dollars > 0 ? dollars.toFixed(2) : '');

/** The screen lines of a stored entry or template. */
export const fromPostLines = (lines: PostLine[]): DraftLine[] =>
  lines.map((line) => newDraftLine({
    accountId: line.account_id,
    debit: centsText(Number(line.debit ?? 0)),
    credit: centsText(Number(line.credit ?? 0)),
    note: line.description ?? '',
  }));
