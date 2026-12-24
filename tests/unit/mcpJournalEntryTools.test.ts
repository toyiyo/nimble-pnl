import { describe, it, expect } from 'vitest';
import { runJournalEntryTool } from '../../supabase/functions/_shared/accounting/journalEntries';
import { WEB_TOOLS, WEB_WRITE_TOOL_NAMES } from '../../supabase/functions/_shared/mcpWebToolDefs';
import { makeFakeSupabase, type Row } from './helpers/fakeMcpSupabase';

const RID = '11111111-1111-4111-8111-111111111111';
const OTHER = '99999999-9999-4999-8999-999999999999';
const SUPPLIES = 'a1111111-1111-4111-8111-111111111111';
const PAYABLE = 'a2222222-2222-4222-8222-222222222222';
const NOW = new Date('2026-04-02T18:00:00Z');
type Rpc = Record<string, (args: Row) => { data: unknown; error: { code?: string; message: string } | null }>;

const entry = (id: string, date: string, type: string, restaurant = RID): Row => ({
  id, restaurant_id: restaurant, entry_date: date, entry_number: `JE-${id}`, description: `Entry ${id}`, reference_type: type,
  total_debit: 80, entry_source: 'user', entry_kind: 'standard', reversed_by_entry_id: null, reverses_entry_id: null, created_at: '2026-04-01T00:00:00Z',
  journal_entry_lines: [{ debit_amount: 80, credit_amount: 0, description: null, account: { account_code: '6000', account_name: 'Supplies' } }],
});

function setup(rpc: Rpc = {}) {
  const fake = makeFakeSupabase({
    tables: {
      chart_of_accounts: [
        { id: SUPPLIES, restaurant_id: RID, account_code: '6000', account_name: 'Supplies', account_type: 'expense', is_active: true },
        { id: PAYABLE, restaurant_id: RID, account_code: '2000', account_name: 'Accounts Payable', account_type: 'liability', is_active: true },
      ],
      journal_entries: [entry('1', '2026-03-31', 'manual_entry'), entry('2', '2026-03-30', 'bank_transaction'), entry('3', '2026-03-31', 'manual_entry', OTHER)],
    },
    rpc: {
      create_manual_journal_entry: (args) => ({
        data: args.p_dry_run ? { status: 'checked', auto_reversal_date: '2026-04-01' } : { status: 'posted', journal_entry_id: 'je-1' }, error: null,
      }),
      ...rpc,
    },
  });
  return { ...fake, ctx: { supabase: fake.supabase, restaurantId: RID, tz: 'America/Chicago', now: NOW, userRole: 'owner', userId: 'user-1' } };
}
type Ctx = ReturnType<typeof setup>['ctx'];

const args = {
  entry_date: '2026-03-31', memo: 'Unpaid bill', auto_reverse: true,
  lines: [{ account: '6000', debit: 80, note: 'March' }, { account: 'Accounts Payable', credit: 80 }],
};
async function ok(name: string, a: Row, ctx: Ctx): Promise<Row> {
  const res = await runJournalEntryTool(name, a, ctx);
  if (!res.ok) throw new Error(`${res.error.code}: ${res.error.message}`);
  return res.data;
}
async function err(name: string, a: Row, ctx: Ctx) {
  const res = await runJournalEntryTool(name, a, ctx);
  if (res.ok) throw new Error('expected an error');
  return res.error;
}

describe('the gates', () => {
  it('needs view to list and edit to post', () => {
    expect(WEB_TOOLS.list_journal_entries.gate).toEqual({ capability: 'view:transactions' });
    expect(WEB_TOOLS.create_journal_entry.gate).toEqual({ capability: 'edit:transactions' });
    expect(WEB_WRITE_TOOL_NAMES).toContain('create_journal_entry');
  });
});

describe('create_journal_entry', () => {
  it('previews with a dry run and posts nothing', async () => {
    const { ctx, recorded } = setup();
    const data = await ok('create_journal_entry', { ...args, preview: true }, ctx);
    expect(data).toMatchObject({ preview: true, entry_date: '2026-03-31', memo: 'Unpaid bill', total: 80, auto_reversal_date: '2026-04-01' });
    expect((data.lines as Row[])[1]).toMatchObject({ account_code: '2000', account_name: 'Accounts Payable', debit: 0, credit: 80 });
    expect(recorded.rpcs.map((r) => r.args.p_dry_run)).toEqual([true]);
  });

  it('refuses a confirm with no preview', async () => {
    const { ctx, recorded } = setup();
    await err('create_journal_entry', { ...args, confirmed: true }, ctx);
    expect(recorded.rpcs).toHaveLength(0);
  });

  it('sends the same request id when a confirm runs two times', async () => {
    const { ctx, recorded } = setup();
    const { preview_token } = await ok('create_journal_entry', { ...args, preview: true }, ctx);
    await ok('create_journal_entry', { ...args, confirmed: true, preview_token }, ctx);
    await ok('create_journal_entry', { ...args, confirmed: true, preview_token }, ctx);
    const posts = recorded.rpcs.filter((r) => r.args.p_dry_run === false);
    expect(posts).toHaveLength(2);
    expect(posts[0].args.p_request_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(posts[1].args.p_request_id).toBe(posts[0].args.p_request_id);
    expect(posts[0].args).toMatchObject({
      p_restaurant_id: RID, p_entry_date: '2026-03-31', p_memo: 'Unpaid bill', p_auto_reverse: true, p_source: 'connector',
      p_lines: [{ account_id: SUPPLIES, debit: 80, credit: 0, description: 'March' }, { account_id: PAYABLE, debit: 0, credit: 80, description: null }],
    });
  });

  it('tells the caller that a duplicate posted nothing', async () => {
    const { ctx } = setup({
      create_manual_journal_entry: (a) => ({ data: a.p_dry_run ? { status: 'checked' } : { status: 'duplicate', journal_entry_id: 'je-1' }, error: null }),
    });
    const { preview_token } = await ok('create_journal_entry', { ...args, preview: true }, ctx);
    expect(await ok('create_journal_entry', { ...args, confirmed: true, preview_token }, ctx)).toMatchObject({ changed: false, status: 'duplicate', journal_entry_id: 'je-1' });
  });

  it('refuses a confirm with other arguments', async () => {
    const { ctx } = setup();
    const { preview_token } = await ok('create_journal_entry', { ...args, preview: true }, ctx);
    expect((await err('create_journal_entry', { ...args, memo: 'Other', confirmed: true, preview_token }, ctx)).code).toBe('PREVIEW_MISMATCH');
  });

  it.each([
    ['LG001', 'INVALID_ARGUMENTS'], ['LG002', 'PERIOD_CLOSED'], ['LG004', 'INVALID_ARGUMENTS'], ['LG005', 'DUPLICATE'], ['42501', 'TOOL_PERMISSION_DENIED'],
  ])('maps the SQL error %s to %s', async (code, toolCode) => {
    const { ctx } = setup({ create_manual_journal_entry: () => ({ data: null, error: { code, message: 'text of the kernel' } }) });
    expect(await err('create_journal_entry', { ...args, preview: true }, ctx)).toMatchObject({ code: toolCode, message: 'text of the kernel' });
  });

  it.each([
    ['one line', { lines: [args.lines[0]] }],
    ['an unknown account', { lines: [{ account: '9999', debit: 5 }, { account: '2000', credit: 5 }] }],
    ['two sides on one line', { lines: [{ account: '6000', debit: 5, credit: 5 }, { account: '2000', credit: 5 }] }],
    ['a text amount', { lines: [{ account: '6000', debit: '80' }, { account: '2000', credit: 80 }] }],
    ['a fraction of a cent', { lines: [{ account: '6000', debit: 1.005 }, { account: '2000', credit: 1.005 }] }],
    ['a date that is not real', { entry_date: '2026-02-30' }],
    ['an empty memo', { memo: ' ' }],
    ['a text flag', { auto_reverse: 'yes' }],
  ])('refuses %s before it calls SQL', async (_name, change) => {
    const { ctx, recorded } = setup();
    expect((await err('create_journal_entry', { ...args, ...change, preview: true }, ctx)).code).toBe('INVALID_ARGUMENTS');
    expect(recorded.rpcs).toHaveLength(0);
  });
});

describe('list_journal_entries', () => {
  it('lists the entries of this restaurant with the lines, newest first', async () => {
    const { ctx } = setup();
    const data = await ok('list_journal_entries', { start_date: '2026-03-01', end_date: '2026-03-31' }, ctx);
    expect((data.entries as Row[]).map((e) => e.id)).toEqual(['1', '2']);
    expect((data.entries as Row[])[0]).toMatchObject({ entry_date: '2026-03-31', type: 'manual_entry', total: 80, status: 'active', lines: [{ account_code: '6000', account_name: 'Supplies', debit: 80, credit: 0, note: null }] });
    expect(data.has_more).toBe(false);
  });
  it('filters by type and says when more rows exist', async () => {
    const { ctx } = setup();
    expect(((await ok('list_journal_entries', { type: 'manual_entry' }, ctx)).entries as Row[]).map((e) => e.id)).toEqual(['1']);
    expect(await ok('list_journal_entries', { limit: 1 }, ctx)).toMatchObject({ has_more: true });
  });
  it('refuses a bad date', async () => {
    const { ctx } = setup();
    expect((await err('list_journal_entries', { start_date: 'March' }, ctx)).code).toBe('INVALID_ARGUMENTS');
  });
});
