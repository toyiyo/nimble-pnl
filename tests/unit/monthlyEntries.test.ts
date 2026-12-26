import { describe, expect, it } from 'vitest';
import { currentMonthInput, formatDay, formatMonth, summarizeRun } from '@/lib/monthlyEntries';

describe('summarizeRun', () => {
  it('names the items that did not post', () => {
    expect(summarizeRun([
      { item_name: 'Oven', status: 'posted', message: null },
      { item_name: 'Sign', status: 'failed', message: 'Category not found or inactive' },
    ])).toEqual({ posted: 1, notPosted: ['Sign: Category not found or inactive'] });
  });
  it('does not call an item that already has an entry a failure', () => {
    expect(summarizeRun([{ item_name: 'Oven', status: 'already_posted', message: null }])).toEqual({ posted: 0, notPosted: [] });
  });
});

describe('dates', () => {
  it('gives the current month with two digits', () => {
    expect(currentMonthInput(new Date(2026, 0, 31))).toBe('2026-01');
    expect(currentMonthInput(new Date(2026, 11, 1))).toBe('2026-12');
  });

  it('keeps the stored day and month in each timezone', () => {
    expect(formatMonth('2026-01-01')).toBe('Jan 2026');
    expect(formatDay('2026-01-31')).toBe('Jan 31, 2026');
  });
});
