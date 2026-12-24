import { describe, expect, it } from 'vitest';
import { formatDay, formatMonth, groupByMonth, summarizeRun } from '@/lib/monthlyEntries';

const row = (entry_month: string, status: 'due' | 'closed' | 'not_ready', amount = 10) => ({
  item_type: 'asset' as const, item_id: entry_month + status, item_name: 'Oven', entry_month, amount, status, message: null,
});

describe('groupByMonth', () => {
  it('keeps the months in order and counts each status', () => {
    const groups = groupByMonth([row('2026-02-01', 'due'), row('2026-01-01', 'closed'), row('2026-02-01', 'not_ready')]);
    expect(groups.map((g) => g.month)).toEqual(['2026-01-01', '2026-02-01']);
    expect(groups[1]).toMatchObject({ due: 1, closed: 0, notReady: 1 });
  });
  it('returns an empty list for no rows', () => {
    expect(groupByMonth([])).toEqual([]);
  });
});

describe('summarizeRun', () => {
  it('names the items that did not post', () => {
    expect(summarizeRun([
      { item_name: 'Oven', status: 'posted' },
      { item_name: 'Sign', status: 'failed' },
    ])).toEqual({ posted: 1, notPosted: ['Sign'] });
  });
  it('does not call an item that already has an entry a failure', () => {
    expect(summarizeRun([{ item_name: 'Oven', status: 'already_posted' }])).toEqual({ posted: 0, notPosted: [] });
  });
});

describe('dates', () => {
  it('keeps the stored day and month in each timezone', () => {
    expect(formatMonth('2026-01-01')).toBe('Jan 2026');
    expect(formatDay('2026-01-31')).toBe('Jan 31, 2026');
  });
});
