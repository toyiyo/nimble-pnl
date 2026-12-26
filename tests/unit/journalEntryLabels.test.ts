import { describe, expect, it } from 'vitest';
import type { JournalEntry } from '@/hooks/useJournalEntries';
import { entryStatus, entryTypeLabel, exportRows, historyChange, historyEventLabel } from '@/lib/journalEntryLabels';

const names = new Map([['a', '1000 Cash'], ['b', '6000 Supplies']]);
const change = (event_type: string, old_values: unknown, new_values: unknown) => historyChange({ event_type, old_values, new_values }, names);

describe('labels', () => {
  it('uses the label or makes one from the key', () => {
    expect(entryTypeLabel('manual_entry')).toBe('Manual');
    expect(entryTypeLabel('loan_disbursement')).toBe('Loan disbursement');
    expect(entryTypeLabel(null)).toBe('Other');
    expect(historyEventLabel('closed')).toBe('Closed the month');
    expect(historyEventLabel('new_event')).toBe('New event');
  });
  it('gives the status', () => {
    expect(entryStatus({ reversed_by_entry_id: null, reverses_entry_id: null })).toBe('Active');
    expect(entryStatus({ reversed_by_entry_id: 'x', reverses_entry_id: null })).toBe('Reversed');
    expect(entryStatus({ reversed_by_entry_id: null, reverses_entry_id: 'x' })).toBe('Reversal');
  });
});

describe('historyChange', () => {
  it('shows the lines of a posting', () => {
    expect(change('posted', null, { entry_date: '2026-03-31', lines: [{ account_id: 'b', debit: 5 }, { account_id: 'z', debit: 0, credit: 5 }] }))
      .toEqual(['Date 2026-03-31', '6000 Supplies: debit $5.00', 'Other account: credit $5.00']);
  });
  it('shows the old and the new category', () => {
    expect(change('categorized', { category_id: null }, { category_id: 'b' })).toEqual(['Category: none → 6000 Supplies']);
    expect(change('categorized', { category_id: 'b' }, { category_id: null, is_split: true })).toEqual(['Category: 6000 Supplies → split']);
  });
  it('shows the month of a close, also when the period was deleted', () => {
    const period = { period_start: '2026-01-01', period_end: '2026-01-31' };
    expect(change('closed', null, period)).toEqual(['2026-01-01 to 2026-01-31']);
    expect(change('reopened', period, null)).toEqual(['2026-01-01 to 2026-01-31']);
  });
  it('shows only the changed fields of a recurring entry', () => {
    const before = { memo: 'Insurance', auto_post: false, lines: [{ account_id: 'b', debit: 5 }] };
    expect(change('recurring_saved', before, { ...before, auto_post: true })).toEqual(['Automatic posting: no → yes']);
  });
  it('gives nothing for an unknown event', () => expect(change('other', null, null)).toEqual([]));
});

describe('exportRows', () => {
  it('gives one row for each line, and no cell runs as a formula', () => {
    const entry = {
      entry_number: 'JE-1', entry_date: '2026-03-31', description: '=HYPERLINK("x")', reference_type: 'manual_entry', reversed_by_entry_id: null, reverses_entry_id: null,
      lines: [{ id: '1', debit_amount: 5, credit_amount: 0, description: '@note', account: { id: 'b', account_code: '6000', account_name: '+Supplies' } },
        { id: '2', debit_amount: 0, credit_amount: 5, description: null, account: null }],
    } as unknown as JournalEntry;
    const rows = exportRows([entry]);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ Memo: '\'=HYPERLINK("x")', 'Account name': "'+Supplies", Note: "'@note", Debit: '5.00', Credit: '0.00' });
    expect(rows[1]).toMatchObject({ Account: '', Note: '' });
  });
});
