import { describe, it, expect } from 'vitest';
import { checkDraft, draftTotals, parseCents, toPostLines, type DraftLine } from '@/lib/journalEntryDraft';

const line = (accountId: string, debit: string, credit: string, note = ''): DraftLine => ({ id: `${accountId}${debit}${credit}`, accountId, debit, credit, note });
const good = { date: '2026-03-31', memo: 'Unpaid bill', lines: [line('a', '1,250.10', ''), line('b', '', '1250.10')] };

describe('parseCents', () => {
  it.each([
    ['', 0], ['0', 0], ['12', 1200], ['12.5', 1250], ['1,234.56', 123456], ['$7.00', 700], [' 0.29 ', 29], ['1.10', 110],
  ])('reads %j', (text, cents) => expect(parseCents(text)).toBe(cents));
  it.each(['abc', '1.005', '-5', '1.2.3', '12,34', '1e5'])('refuses %j', (text) => expect(parseCents(text)).toBeNull());
});

describe('draftTotals', () => {
  it('adds in cents, so 0.1 + 0.2 equals 0.3', () => {
    expect(draftTotals([line('a', '0.1', ''), line('b', '0.2', ''), line('c', '', '0.3')])).toEqual({ debit: 30, credit: 30, difference: 0 });
  });
});

describe('checkDraft', () => {
  it('accepts a balanced entry', () => expect(checkDraft(good)).toEqual([]));
  it('ignores an empty line', () => expect(checkDraft({ ...good, lines: [...good.lines, line('', '', '')] })).toEqual([]));
  it.each([
    ['no memo', { ...good, memo: ' ' }, /memo/i],
    ['no date', { ...good, date: '' }, /date/i],
    ['one line', { ...good, lines: [good.lines[0]] }, /two lines/i],
    ['a difference', { ...good, lines: [good.lines[0], line('b', '', '1250.00')] }, /\$0\.10/],
    ['a line with two sides', { ...good, lines: [line('a', '5', '5'), line('b', '5', '5')] }, /one side/i],
    ['a line with no account', { ...good, lines: [line('', '5', ''), line('b', '', '5')] }, /account/i],
    ['a bad amount', { ...good, lines: [line('a', 'x', ''), line('b', '', '5')] }, /amount/i],
    ['an account with no amount', { ...good, lines: [...good.lines, line('c', '', '')] }, /amount/i],
  ])('refuses %s', (_name, draft, message) => expect(checkDraft(draft).join(' ')).toMatch(message));
});

describe('toPostLines', () => {
  it('gives dollars and drops the empty lines', () => {
    expect(toPostLines([line('a', '1,250.10', '', 'March'), line('b', '', '1250.10'), line('', '', '')])).toEqual([
      { account_id: 'a', debit: 1250.1, credit: 0, description: 'March' },
      { account_id: 'b', debit: 0, credit: 1250.1, description: null },
    ]);
  });
});
