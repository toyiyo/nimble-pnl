import { describe, it, expect, vi } from 'vitest';
import {
  parseItemSalesArgs,
  encodeCursor,
  decodeCursor,
  buildItemSalesPage,
  runItemSalesTool,
  ITEM_SALES_MAX_CELL_CHARS,
  ITEM_SALES_PAGE_CHARS,
  ITEM_SALES_SQL_LIMIT,
} from '../../supabase/functions/_shared/mcpItemSalesTool';
import { ToolFail, type WebToolContext } from '../../supabase/functions/_shared/mcpWriteFlow';

type SqlRow = Record<string, unknown>;

const BASE = { start_date: '2026-12-01', end_date: '2026-12-07' };

function failCode(fn: () => unknown): string | null {
  try {
    fn();
  } catch (err) {
    if (err instanceof ToolFail) return err.code;
    throw err;
  }
  return null;
}

function sqlRow(i: number, extra: Partial<SqlRow> = {}): SqlRow {
  return {
    period_start: '2026-12-01',
    source: 'focus',
    line_type: 'item',
    item_name: `Item ${String(i).padStart(5, '0')}`,
    parent_item_name: null,
    pos_employee_id: '17',
    pos_employee_name: 'ANA',
    quantity: 1,
    sales: 2.5,
    discounts: 0,
    ...extra,
  };
}

function sqlResult(rows: SqlRow[], over: Partial<SqlRow> = {}): SqlRow {
  return {
    total_rows: rows.length,
    totals: { quantity: rows.length, sales: rows.length * 2.5, discounts: 0, unknown_employee_lines: 0 },
    sources: ['focus'],
    rows,
    ...over,
  };
}

function makeCtx(rpc: ReturnType<typeof vi.fn>): WebToolContext {
  return {
    supabase: { rpc },
    restaurantId: 'rest-1',
    tz: 'America/Chicago',
    now: new Date('2026-12-10T12:00:00Z'),
    userRole: 'owner',
    userId: 'user-1',
  };
}

describe('parseItemSalesArgs', () => {
  it('sets the defaults', () => {
    const a = parseItemSalesArgs(BASE);
    expect(a).toMatchObject({
      start_date: '2026-12-01',
      end_date: '2026-12-07',
      item_filter: [],
      group_by: 'day',
      include_modifiers: true,
      include_employee: true,
      offset: 0,
    });
  });

  it('trims each filter', () => {
    expect(parseItemSalesArgs({ ...BASE, item_filter: ['  waffle ', 'Bowl'] }).item_filter).toEqual(['waffle', 'Bowl']);
  });

  it.each([
    ['a missing start_date', { end_date: '2026-12-01' }],
    ['a missing end_date', { start_date: '2026-12-01' }],
    ['a date that is not real', { start_date: '2026-02-30', end_date: '2026-03-01' }],
    ['an end before the start', { start_date: '2026-12-07', end_date: '2026-12-01' }],
    ['a span over 93 days', { start_date: '2026-01-01', end_date: '2026-04-04' }],
    ['a filter that is not an array', { ...BASE, item_filter: 'waffle' }],
    ['more than 20 filters', { ...BASE, item_filter: Array.from({ length: 21 }, (_, i) => `f${i}`) }],
    ['an empty filter', { ...BASE, item_filter: ['   '] }],
    ['a filter over 100 characters', { ...BASE, item_filter: ['x'.repeat(101)] }],
    ['a filter that is not text', { ...BASE, item_filter: [5] }],
    ['a bad group_by', { ...BASE, group_by: 'month' }],
    ['a bad include_modifiers', { ...BASE, include_modifiers: 'yes' }],
    ['a bad include_employee', { ...BASE, include_employee: 1 }],
    ['a bad cursor', { ...BASE, cursor: 'not-a-cursor' }],
    ['a cursor that is not text', { ...BASE, cursor: 5 }],
    ['a null start_date', { start_date: null, end_date: '2026-12-01' }],
    ['a null end_date', { start_date: '2026-12-01', end_date: null }],
  ])('gives INVALID_ARGUMENTS for %s', (_label, args) => {
    expect(failCode(() => parseItemSalesArgs(args as Record<string, unknown>))).toBe('INVALID_ARGUMENTS');
  });

  it('uses the defaults when the optional args are null', () => {
    const a = parseItemSalesArgs({
      ...BASE,
      item_filter: null,
      group_by: null,
      include_modifiers: null,
      include_employee: null,
      cursor: null,
    });
    expect(a).toMatchObject({
      item_filter: [],
      group_by: 'day',
      include_modifiers: true,
      include_employee: true,
      offset: 0,
    });
  });

  it('accepts a span of exactly 93 days', () => {
    expect(failCode(() => parseItemSalesArgs({ start_date: '2026-01-01', end_date: '2026-04-03' }))).toBeNull();
  });

  it('accepts 20 filters of 100 characters', () => {
    const item_filter = Array.from({ length: 20 }, () => 'x'.repeat(100));
    expect(parseItemSalesArgs({ ...BASE, item_filter }).item_filter).toHaveLength(20);
  });
});

describe('the cursor', () => {
  it('round-trips the offset when the args are the same', () => {
    const a = parseItemSalesArgs({ ...BASE, item_filter: ['waffle'] });
    const cursor = encodeCursor(731, a);
    const b = parseItemSalesArgs({ ...BASE, item_filter: [' waffle'], cursor });
    expect(b.offset).toBe(731);
    expect(decodeCursor(cursor, a)).toBe(731);
  });

  it('gives INVALID_ARGUMENTS when another arg changes', () => {
    const a = parseItemSalesArgs(BASE);
    const cursor = encodeCursor(10, a);
    expect(failCode(() => parseItemSalesArgs({ ...BASE, group_by: 'week', cursor }))).toBe('INVALID_ARGUMENTS');
    expect(failCode(() => parseItemSalesArgs({ ...BASE, end_date: '2026-12-08', cursor }))).toBe('INVALID_ARGUMENTS');
    expect(failCode(() => parseItemSalesArgs({ ...BASE, include_employee: false, cursor }))).toBe('INVALID_ARGUMENTS');
    expect(failCode(() => parseItemSalesArgs({ ...BASE, item_filter: ['x'], cursor }))).toBe('INVALID_ARGUMENTS');
  });

  it('gives INVALID_ARGUMENTS for a negative or broken offset', () => {
    const a = parseItemSalesArgs(BASE);
    const good = JSON.parse(atob(encodeCursor(1, a)));
    const neg = btoa(JSON.stringify({ ...good, o: -1 }));
    const frac = btoa(JSON.stringify({ ...good, o: 1.5 }));
    expect(failCode(() => decodeCursor(neg, a))).toBe('INVALID_ARGUMENTS');
    expect(failCode(() => decodeCursor(frac, a))).toBe('INVALID_ARGUMENTS');
    expect(failCode(() => decodeCursor(btoa('[1]'), a))).toBe('INVALID_ARGUMENTS');
  });

  it('gives INVALID_ARGUMENTS for an offset above the SQL int range (hardening)', () => {
    // p_offset is a Postgres int. A larger offset fails in SQL with 22003,
    // which the tool does not map, so the user would get an internal error.
    const a = parseItemSalesArgs(BASE);
    const good = JSON.parse(atob(encodeCursor(1, a)));
    const max = btoa(JSON.stringify({ ...good, o: 2_147_483_647 }));
    const over = btoa(JSON.stringify({ ...good, o: 2_147_483_648 }));
    const huge = btoa(JSON.stringify({ ...good, o: 1e300 }));
    expect(decodeCursor(max, a)).toBe(2_147_483_647);
    expect(failCode(() => decodeCursor(over, a))).toBe('INVALID_ARGUMENTS');
    expect(failCode(() => decodeCursor(huge, a))).toBe('INVALID_ARGUMENTS');
  });
});

describe('buildItemSalesPage', () => {
  it('maps the rows to compact columns with the employee', () => {
    const a = parseItemSalesArgs({ ...BASE, item_filter: ['waffle'] });
    const page = buildItemSalesPage(
      a,
      sqlResult([sqlRow(1, { line_type: 'modifier', item_name: 'Waffle Bowl', parent_item_name: 'Gotta HI CYO', quantity: 12, sales: 23.88 })]),
    );
    expect(page.window).toEqual({ start_date: '2026-12-01', end_date: '2026-12-07', group_by: 'day' });
    expect(page.filters).toEqual(['waffle']);
    expect(page.columns).toEqual([
      'period', 'source', 'type', 'item', 'parent_item',
      'employee_id', 'employee_name', 'quantity', 'sales', 'discounts',
    ]);
    expect(page.rows).toEqual([['2026-12-01', 'focus', 'modifier', 'Waffle Bowl', 'Gotta HI CYO', '17', 'ANA', 12, 23.88, 0]]);
    expect(page.page).toEqual({ rows_in_page: 1, total_rows: 1, next_cursor: null });
  });

  it('leaves out the employee columns when include_employee is false', () => {
    const a = parseItemSalesArgs({ ...BASE, include_employee: false });
    const page = buildItemSalesPage(a, sqlResult([sqlRow(1, { pos_employee_id: null, pos_employee_name: null })]));
    expect(page.columns).toEqual(['period', 'source', 'type', 'item', 'parent_item', 'quantity', 'sales', 'discounts']);
    expect(page.rows[0]).toEqual(['2026-12-01', 'focus', 'item', 'Item 00001', null, 1, 2.5, 0]);
  });

  it('gives the totals of all pages', () => {
    const a = parseItemSalesArgs(BASE);
    const page = buildItemSalesPage(
      a,
      sqlResult([sqlRow(1)], { total_rows: 900, totals: { quantity: 1200, sales: 3456.78, discounts: -12.5, unknown_employee_lines: 0 } }),
    );
    expect(page.totals).toEqual({ quantity: 1200, sales: 3456.78, discounts: -12.5, rows: 900 });
    expect(page.page.total_rows).toBe(900);
  });

  it('keeps the whole page JSON under ITEM_SALES_PAGE_CHARS and points the cursor at the first row it did not add', () => {
    const rows = Array.from({ length: ITEM_SALES_SQL_LIMIT }, (_, i) => sqlRow(i, { item_name: `Item ${i} ${'x'.repeat(120)}` }));
    const a = parseItemSalesArgs(BASE);
    const page = buildItemSalesPage(a, sqlResult(rows, { total_rows: 2000 }));
    expect(JSON.stringify(page).length).toBeLessThan(ITEM_SALES_PAGE_CHARS);
    expect(page.page.rows_in_page).toBeLessThan(ITEM_SALES_SQL_LIMIT);
    expect(page.page.rows_in_page).toBeGreaterThan(0);
    expect(decodeCursor(page.page.next_cursor as string, a)).toBe(page.page.rows_in_page);
  });

  it('counts the filters and the header in the page budget (PR #910 review)', () => {
    // A control character takes 6 characters in JSON (\u0001). 20 such filters
    // of 100 characters add 12,000 characters that the old row-only budget missed.
    const filters = Array.from({ length: 20 }, (_, i) => `${i}`.padEnd(100, '\u0001'));
    const rows = Array.from({ length: ITEM_SALES_SQL_LIMIT }, (_, i) => sqlRow(i, { item_name: `Item ${i} ${'x'.repeat(120)}` }));
    const a = parseItemSalesArgs({ ...BASE, item_filter: filters });
    const page = buildItemSalesPage(a, sqlResult(rows, { total_rows: 2000 }));
    expect(JSON.stringify(page).length).toBeLessThan(ITEM_SALES_PAGE_CHARS);
    expect(page.page.rows_in_page).toBeGreaterThan(0);
    expect(decodeCursor(page.page.next_cursor as string, a)).toBe(page.page.rows_in_page);
  });

  it('keeps the worst case (max escaped filters, one max escaped row) under the 40,000 tool limit', () => {
    const filters = Array.from({ length: 20 }, (_, i) => `${i}`.padEnd(100, '\u0001'));
    const huge = '\u0001'.repeat(5_000);
    const rows = [sqlRow(0, { item_name: huge, parent_item_name: huge, pos_employee_id: huge, pos_employee_name: huge, source: huge })];
    const page = buildItemSalesPage(parseItemSalesArgs({ ...BASE, item_filter: filters }), sqlResult(rows, { total_rows: 2 }));
    expect(page.rows).toHaveLength(1);
    expect(JSON.stringify(page).length).toBeLessThan(ITEM_SALES_PAGE_CHARS);
  });

  it('cuts a long text cell so that one row always fits in a page', () => {
    const huge = 'x'.repeat(41_000);
    const rows = [sqlRow(0, { item_name: huge, parent_item_name: huge, pos_employee_name: huge }), sqlRow(1)];
    const page = buildItemSalesPage(parseItemSalesArgs(BASE), sqlResult(rows));
    expect(page.rows).toHaveLength(2);
    expect(JSON.stringify(page).length).toBeLessThan(ITEM_SALES_PAGE_CHARS);
    const [first] = page.rows;
    expect(first[3]).toHaveLength(ITEM_SALES_MAX_CELL_CHARS);
    expect(String(first[3]).endsWith('\u2026')).toBe(true);
    expect(first[4]).toHaveLength(ITEM_SALES_MAX_CELL_CHARS);
    expect(first[6]).toHaveLength(ITEM_SALES_MAX_CELL_CHARS);
    expect(page.page.next_cursor).toBeNull();
  });

  it('does not cut a surrogate pair when it cuts a long text cell (hardening)', () => {
    // The cut point falls between the two halves of the emoji. A lone
    // surrogate is not valid Unicode text.
    const name = `${'a'.repeat(ITEM_SALES_MAX_CELL_CHARS - 2)}\u{1F354}${'b'.repeat(10)}`;
    const page = buildItemSalesPage(parseItemSalesArgs(BASE), sqlResult([sqlRow(0, { item_name: name })]));
    const item = String(page.rows[0][3]);
    expect(item.length).toBeLessThanOrEqual(ITEM_SALES_MAX_CELL_CHARS);
    expect(item.endsWith('…')).toBe(true);
    expect(item.isWellFormed()).toBe(true);
  });

  it('keeps a text cell of exactly the cap and keeps null cells', () => {
    const exact = 'y'.repeat(ITEM_SALES_MAX_CELL_CHARS);
    const page = buildItemSalesPage(parseItemSalesArgs(BASE), sqlResult([sqlRow(0, { item_name: exact })]));
    expect(page.rows[0][3]).toBe(exact);
    expect(page.rows[0][4]).toBeNull();
  });

  it('sets next_cursor when the SQL page is full and more rows exist', () => {
    const rows = Array.from({ length: 10 }, (_, i) => sqlRow(i));
    const a = parseItemSalesArgs(BASE);
    const page = buildItemSalesPage(a, sqlResult(rows, { total_rows: 25 }));
    expect(page.page.rows_in_page).toBe(10);
    expect(decodeCursor(page.page.next_cursor as string, a)).toBe(10);
  });

  it('adds a note for unknown employee lines only when the count is not 0', () => {
    const a = parseItemSalesArgs(BASE);
    const none = buildItemSalesPage(a, sqlResult([sqlRow(1)]));
    expect(none.notes.join(' ')).not.toMatch(/unknown/i);
    const some = buildItemSalesPage(
      a,
      sqlResult([sqlRow(1)], { totals: { quantity: 1, sales: 2.5, discounts: 0, unknown_employee_lines: 7 } }),
    );
    expect(some.notes.some((n) => /7/.test(n) && /unknown/i.test(n))).toBe(true);
  });

  describe('Toast notes', () => {
    const a = () => parseItemSalesArgs(BASE);
    const toast = (totals: Record<string, number>, over: Partial<SqlRow> = {}) =>
      buildItemSalesPage(
        a(),
        sqlResult([sqlRow(1)], {
          sources: ['toast'],
          totals: { quantity: 1, sales: 2.5, discounts: 0, ...totals },
          ...over,
        }),
      ).notes;

    it('says Toast gives one server for each order', () => {
      expect(toast({})).toContain('Toast gives one server for each order. Every line on the order gets that server.');
    });

    it('adds a note for Toast lines with an unnamed server', () => {
      expect(toast({ unnamed_employee_lines: 4 })).toContain(
        '4 Toast lines have a server with no name. The employee_id is the Toast GUID.',
      );
    });

    it('adds a note for Toast lines with no server', () => {
      expect(toast({ unknown_employee_lines: 2 })).toContain('2 Toast lines have no server (online orders).');
    });

    it('adds the scope note when the employee sync has no access', () => {
      expect(toast({}, { toast_employees_sync_status: 'no_access' })).toContain(
        'Toast employee names are not available. Add the labor.employees:read scope to the Toast credentials.',
      );
    });

    it('does not put Toast in the no employee split note', () => {
      const notes = toast({}).join(' ');
      expect(notes).not.toMatch(/no modifier rows and no employee split: toast/i);
      const mixed = buildItemSalesPage(a(), sqlResult([sqlRow(1)], { sources: ['focus', 'toast', 'square'] })).notes.join(' ');
      expect(mixed).toMatch(/no employee split: square\./);
    });
  });

  it('gives the fixed notes', () => {
    const a = parseItemSalesArgs(BASE);
    const notes = buildItemSalesPage(a, sqlResult([sqlRow(1)], { sources: ['focus', 'square'] })).notes.join(' ');
    expect(notes).toMatch(/gross/i);
    expect(notes).toMatch(/negative/i);
    expect(notes).toMatch(/modifier/i);
    expect(notes).toMatch(/square/i);
    expect(notes).toMatch(/move between pages/i);
  });
});

describe('runItemSalesTool', () => {
  it('calls get_item_sales with the offset of the cursor and the limit 500', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: sqlResult([sqlRow(1)]), error: null });
    const a = parseItemSalesArgs({ ...BASE, group_by: 'week', include_modifiers: false });
    const cursor = encodeCursor(500, a);
    const res = await runItemSalesTool('get_item_sales', { ...BASE, group_by: 'week', include_modifiers: false, cursor }, makeCtx(rpc));
    expect(res.ok).toBe(true);
    expect(rpc).toHaveBeenCalledWith('get_item_sales', {
      p_restaurant_id: 'rest-1',
      p_start_date: '2026-12-01',
      p_end_date: '2026-12-07',
      p_filters: [],
      p_group_by: 'week',
      p_include_modifiers: false,
      p_include_employee: true,
      p_offset: 500,
      p_limit: 500,
    });
  });

  it('gives every row once over all pages', async () => {
    const all = Array.from({ length: 1234 }, (_, i) => sqlRow(i, { item_name: `Item ${i} ${'y'.repeat(60)}` }));
    const rpc = vi.fn().mockImplementation((_fn: string, p: { p_offset: number; p_limit: number }) =>
      Promise.resolve({ data: sqlResult(all.slice(p.p_offset, p.p_offset + p.p_limit), { total_rows: all.length }), error: null }),
    );
    const ctx = makeCtx(rpc);
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let i = 0; i < 50; i++) {
      const args: Record<string, unknown> = cursor ? { ...BASE, cursor } : { ...BASE };
      const res = await runItemSalesTool('get_item_sales', args, ctx);
      if (!res.ok) throw new Error(res.error.message);
      const data = res.data as { rows: unknown[][]; page: { next_cursor: string | null } };
      for (const r of data.rows) seen.push(r[3] as string);
      cursor = data.page.next_cursor;
      if (!cursor) break;
    }
    expect(cursor).toBeNull();
    expect(seen).toEqual(all.map((r) => r.item_name));
  });

  it('maps 22023 to INVALID_ARGUMENTS', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: null, error: { code: '22023', message: 'bad span' } });
    const res = await runItemSalesTool('get_item_sales', BASE, makeCtx(rpc));
    expect(res).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENTS' } });
  });

  it('maps 42501 to TOOL_PERMISSION_DENIED', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: null, error: { code: '42501', message: 'no view:pos_sales' } });
    const res = await runItemSalesTool('get_item_sales', BASE, makeCtx(rpc));
    expect(res).toMatchObject({ ok: false, error: { code: 'TOOL_PERMISSION_DENIED' } });
  });

  it('throws on another RPC error', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: null, error: { code: 'XX000', message: 'boom' } });
    await expect(runItemSalesTool('get_item_sales', BASE, makeCtx(rpc))).rejects.toThrow(/boom/);
  });

  it('gives INVALID_ARGUMENTS for a bad arg and does not call the RPC', async () => {
    const rpc = vi.fn();
    const res = await runItemSalesTool('get_item_sales', { ...BASE, group_by: 'year' }, makeCtx(rpc));
    expect(res).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENTS' } });
    expect(rpc).not.toHaveBeenCalled();
  });

  it('gives INVALID_ARGUMENTS for another tool name', async () => {
    const res = await runItemSalesTool('get_other', BASE, makeCtx(vi.fn()));
    expect(res).toMatchObject({ ok: false, error: { code: 'INVALID_ARGUMENTS' } });
  });

  it('adds the daily-report note only when a daily-report Focus connection exists', () => {
    const a = parseItemSalesArgs(BASE);
    const without = buildItemSalesPage(a, sqlResult([sqlRow(1)])).notes.join(' ');
    expect(without).not.toMatch(/daily-report/i);
    const withConn = buildItemSalesPage(a, sqlResult([], { total_rows: 0, daily_report_focus: true })).notes.join(' ');
    expect(withConn).toMatch(/daily-report/i);
  });

  it('says that modifier prices are out when include_modifiers is false', () => {
    const on = buildItemSalesPage(parseItemSalesArgs(BASE), sqlResult([sqlRow(1)])).notes.join(' ');
    expect(on).toMatch(/own row/i);
    const off = buildItemSalesPage(parseItemSalesArgs({ ...BASE, include_modifiers: false }), sqlResult([sqlRow(1)])).notes.join(' ');
    expect(off).not.toMatch(/own row/i);
    expect(off).toMatch(/not included/i);
  });

  it('adds a partial week note only for group_by week', () => {
    const day = buildItemSalesPage(parseItemSalesArgs(BASE), sqlResult([sqlRow(1)])).notes.join(' ');
    expect(day).not.toMatch(/partial/i);
    const week = buildItemSalesPage(parseItemSalesArgs({ ...BASE, group_by: 'week' }), sqlResult([sqlRow(1)])).notes.join(' ');
    expect(week).toMatch(/partial/i);
  });
});
