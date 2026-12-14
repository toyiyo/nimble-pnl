import { describe, it, expect } from 'vitest';
import {
  runShiftTemplateTool,
  mapShiftTemplateRpcError,
  PREVIEW_TEXT_BUDGET,
} from '../../supabase/functions/_shared/mcpShiftTemplateTools.ts';
import { MAX_TOOL_TEXT_CHARS } from '../../supabase/functions/_shared/mcpHandler.ts';

const RID = '11111111-1111-1111-1111-111111111111';
const USER = '99999999-9999-9999-9999-999999999999';
const T1 = '22222222-2222-2222-2222-222222222222';
const T2 = '33333333-3333-3333-3333-333333333333';
const T3 = '44444444-4444-4444-4444-444444444444';
const TZ = 'America/New_York';
const NOW = new Date('2026-11-28T15:00:00Z');

type RpcResult = { data?: unknown; error?: { code?: string; message: string } | null };

interface MockOptions {
  caps?: Record<string, boolean>;
  /** A function gives new rows for each query, in call order. */
  tables?: Record<string, unknown[] | ((call: number) => unknown[])>;
  rpc?: Record<string, RpcResult>;
}

function templateRow(id: string, over: Record<string, unknown> = {}) {
  return {
    id,
    restaurant_id: RID,
    name: `Template ${id.slice(0, 4)}`,
    position: 'Server',
    area: 'Front',
    days: [1, 2, 3],
    start_time: '11:00:00',
    end_time: '15:00:00',
    break_duration: 0,
    capacity: 2,
    is_active: true,
    updated_at: '2026-11-01T10:00:00.123456+00:00',
    ...over,
  };
}

function impactRow(id: string, over: Record<string, unknown> = {}) {
  return {
    template_id: id,
    updated_at_text: `2026-11-01 10:00:00.123456+00 ${id.slice(0, 4)}`,
    shifts_hash: `sh-${id.slice(0, 4)}`,
    claims_hash: `cl-${id.slice(0, 4)}`,
    linked_shifts: 4,
    future_linked_shifts: 3,
    published_linked_shifts: 1,
    claims_pending: 1,
    claims_approved: 0,
    claims_rejected: 0,
    claims_cancelled: 0,
    ...over,
  };
}

/** One query that the mock saw. */
interface QueryLog {
  table: string;
  eq: Record<string, unknown>;
  orders: string[];
  limit: number | null;
}

function mockClient(opts: MockOptions = {}) {
  const caps = { 'view:scheduling': true, 'edit:scheduling': true, ...opts.caps };
  const rpcCalls: { name: string; params: Record<string, unknown> }[] = [];
  const fromCalls: string[] = [];
  const queries: QueryLog[] = [];
  const tableCalls: Record<string, number> = {};
  // The mock applies eq, in, or, and limit on a column that the row holds.
  // Other filters pass every row. It records the order keys and the limit.
  const builder = (table: string) => {
    const b: Record<string, unknown> = {};
    const log: QueryLog = { table, eq: {}, orders: [], limit: null };
    queries.push(log);
    const filters: ((row: Record<string, unknown>) => boolean)[] = [];
    for (const m of ['select', 'neq', 'gt', 'gte', 'lt', 'lte']) {
      b[m] = () => b;
    }
    b.order = (col: string) => {
      log.orders.push(col);
      return b;
    };
    b.limit = (n: number) => {
      log.limit = n;
      return b;
    };
    b.eq = (col: string, value: unknown) => {
      log.eq[col] = value;
      filters.push((row) => !(col in row) || row[col] === value);
      return b;
    };
    b.in = (col: string, values: unknown[]) => {
      filters.push((row) => !(col in row) || values.includes(row[col]));
      return b;
    };
    b.or = (expr: string) => {
      const test = parsePostgrestOr(expr);
      filters.push((row) => test(row));
      return b;
    };
    let range: [number, number] | null = null;
    b.range = (from: number, to: number) => {
      range = [from, to];
      return b;
    };
    b.then = (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) => {
      const call = tableCalls[table] ?? 0;
      tableCalls[table] = call + 1;
      const source = opts.tables?.[table] ?? [];
      const rows = (typeof source === 'function' ? source(call) : source) as Record<string, unknown>[];
      const matched = rows.filter((r) => filters.every((f) => f(r)));
      const ranged = range ? matched.slice(range[0], range[1] + 1) : matched;
      const data = log.limit === null ? ranged : ranged.slice(0, log.limit);
      return Promise.resolve({ data, error: null }).then(resolve, reject);
    };
    return b;
  };
  const client = {
    auth: { getUser: async () => ({ data: { user: { id: USER } }, error: null }) },
    rpc: async (name: string, params: Record<string, unknown>) => {
      rpcCalls.push({ name, params });
      if (name === 'user_has_capability') {
        return { data: caps[params.p_capability as string] === true, error: null };
      }
      const r = opts.rpc?.[name];
      return { data: r?.data ?? null, error: r?.error ?? null };
    },
    from: (table: string) => {
      fromCalls.push(table);
      return builder(table);
    },
  };
  return { client, rpcCalls, fromCalls, queries };
}

type RowTest = (row: Record<string, unknown>) => boolean;

/**
 * A small parser for the PostgREST `or` filter text: or(...), and(...), and
 * col.op.value with op gt, eq, or is (null only). A value can be in double
 * quotes, with a backslash before a quote or a backslash.
 */
function parsePostgrestOr(expr: string): RowTest {
  let pos = 0;
  const peek = () => expr[pos];
  const readValue = (): string | null => {
    if (peek() === '"') {
      pos += 1;
      let out = '';
      while (peek() !== '"') {
        if (peek() === '\\') pos += 1;
        out += expr[pos];
        pos += 1;
      }
      pos += 1;
      return out;
    }
    const start = pos;
    while (pos < expr.length && peek() !== ',' && peek() !== ')') pos += 1;
    return expr.slice(start, pos);
  };
  const parseList = (): RowTest[] => {
    const items: RowTest[] = [];
    for (;;) {
      items.push(parseItem());
      if (peek() === ',') pos += 1;
      else return items;
    }
  };
  const parseItem = (): RowTest => {
    for (const group of ['or(', 'and(']) {
      if (expr.startsWith(group, pos)) {
        pos += group.length;
        const items = parseList();
        pos += 1; // ')'
        return group === 'or(' ? (r) => items.some((t) => t(r)) : (r) => items.every((t) => t(r));
      }
    }
    const col = expr.slice(pos, expr.indexOf('.', pos));
    pos += col.length + 1;
    const op = expr.slice(pos, expr.indexOf('.', pos));
    pos += op.length + 1;
    const value = readValue();
    if (op === 'is') return (r) => r[col] === null;
    if (op === 'eq') return (r) => r[col] === value;
    return (r) => r[col] !== null && String(r[col]) > String(value);
  };
  const items = parseList();
  return (r) => items.some((t) => t(r));
}

const createRow = {
  name: 'Lunch Server',
  position: 'Server',
  area: 'Front',
  days: ['mon', 'tue'],
  start_time: '11:00',
  end_time: '15:00',
  staff_needed: 2,
};

describe('runShiftTemplateTool: capability check', () => {
  for (const tool of ['create_shift_template', 'update_shift_template', 'delete_shift_template']) {
    it(`${tool} denies a user without edit:scheduling before any read`, async () => {
      const m = mockClient({ caps: { 'edit:scheduling': false } });
      const res = await runShiftTemplateTool(tool, { preview: true }, RID, m.client, TZ, NOW);
      expect(res.ok).toBe(false);
      expect(res.error.code).toBe('TOOL_PERMISSION_DENIED');
      expect(res.error.required_capability).toBe('edit:scheduling');
      expect(m.fromCalls).toEqual([]);
      expect(m.rpcCalls.map((c) => c.name)).toEqual(['user_has_capability']);
    });
  }

  it('list_shift_templates denies a user without view:scheduling before any read', async () => {
    const m = mockClient({ caps: { 'view:scheduling': false } });
    const res = await runShiftTemplateTool('list_shift_templates', {}, RID, m.client, TZ, NOW);
    expect(res.error.code).toBe('TOOL_PERMISSION_DENIED');
    expect(res.error.required_capability).toBe('view:scheduling');
    expect(m.fromCalls).toEqual([]);
  });
});

describe('runShiftTemplateTool: list', () => {
  it('returns tz, day names, and the future linked shift count', async () => {
    const m = mockClient({
      tables: { shift_templates: [templateRow(T1), templateRow(T2, { end_time: '02:00:00' })] },
      rpc: { mcp_shift_template_impact: { data: [impactRow(T1, { future_linked_shifts: 5 })] } },
    });
    const res = await runShiftTemplateTool('list_shift_templates', {}, RID, m.client, TZ, NOW);
    expect(res.ok).toBe(true);
    expect(res.data.tz).toBe(TZ);
    expect(res.data.truncated).toBe(false);
    expect(res.data.templates).toHaveLength(2);
    expect(res.data.templates[0]).toMatchObject({
      template_id: T1,
      days: ['Mon', 'Tue', 'Wed'],
      start_time: '11:00',
      end_time: '15:00',
      break_minutes: 0,
      staff_needed: 2,
      overnight: false,
      is_active: true,
      linked_future_shifts: 5,
    });
    expect(res.data.templates[1].overnight).toBe(true);
    expect(res.data.templates[1].linked_future_shifts).toBe(0);
    expect(m.rpcCalls.filter((c) => c.name === 'mcp_shift_template_impact')).toHaveLength(1);
  });

  const manyRows = (n: number, over: Record<string, unknown> = {}) =>
    Array.from({ length: n }, (_, i) =>
      templateRow(`00000000-0000-0000-0000-${String(i).padStart(12, '0')}`, { start_time: '09:00:00', ...over }),
    );

  const templateIds = (res: { data: { templates: { template_id: string }[] } }) =>
    res.data.templates.map((t) => t.template_id);

  /** 150 rows in the list order: area ascending with NULL last, then start_time, position, id. */
  function mixedRows() {
    const areas = ['Bar', 'Front, "Main" (a\\b)', null];
    const rows = Array.from({ length: 150 }, (_, i) =>
      templateRow(`00000000-0000-0000-0000-${String(i).padStart(12, '0')}`, {
        area: areas[i % 3],
        start_time: `${String(8 + (i % 4)).padStart(2, '0')}:00:00`,
        position: i % 2 ? 'Cook' : 'Server',
      }),
    );
    const cmp = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);
    return rows.sort((x, y) => {
      if (x.area !== y.area) {
        if (x.area === null) return 1;
        if (y.area === null) return -1;
        return cmp(x.area as string, y.area as string);
      }
      return cmp(x.start_time, y.start_time) || cmp(x.position, y.position) || cmp(x.id, y.id);
    });
  }

  it('returns a next_cursor, and the next page has the rest in order with no repeat', async () => {
    const rows = mixedRows();
    const m = mockClient({ tables: { shift_templates: rows } });
    const first = await runShiftTemplateTool('list_shift_templates', {}, RID, m.client, TZ, NOW);
    expect(first.data.truncated).toBe(true);
    expect(first.data.templates).toHaveLength(100);
    expect(typeof first.data.next_cursor).toBe('string');

    const second = await runShiftTemplateTool(
      'list_shift_templates', { cursor: first.data.next_cursor }, RID, m.client, TZ, NOW,
    );
    expect(second.data.truncated).toBe(false);
    expect(second.data.next_cursor).toBeNull();
    expect([...templateIds(first), ...templateIds(second)]).toEqual(rows.map((r) => r.id));
  });

  it('sorts by area, start_time, position, and then id', async () => {
    const m = mockClient({ tables: { shift_templates: [templateRow(T1)] } });
    await runShiftTemplateTool('list_shift_templates', {}, RID, m.client, TZ, NOW);
    const list = m.queries.find((q) => q.table === 'shift_templates');
    expect(list?.orders).toEqual(['area', 'start_time', 'position', 'id']);
    expect(list?.orders.at(-1)).toBe('id');
  });

  it('does not skip a row when an earlier row leaves the result between calls', async () => {
    let rows = mixedRows();
    const all = rows.map((r) => r.id);
    const m = mockClient({ tables: { shift_templates: () => rows } });
    const first = await runShiftTemplateTool('list_shift_templates', {}, RID, m.client, TZ, NOW);
    // A planner hides a row of the first page.
    rows = rows.filter((r) => r.id !== all[10]);
    const second = await runShiftTemplateTool(
      'list_shift_templates', { cursor: first.data.next_cursor }, RID, m.client, TZ, NOW,
    );
    expect(templateIds(second)).toEqual(all.slice(100));
  });

  it('keeps a page with its cursor inside the text budget for long names', async () => {
    const m = mockClient({ tables: { shift_templates: manyRows(100, { name: 'N'.repeat(100), position: 'P'.repeat(100) }) } });
    const res = await runShiftTemplateTool('list_shift_templates', {}, RID, m.client, TZ, NOW);
    expect(JSON.stringify(res.data).length).toBeLessThanOrEqual(PREVIEW_TEXT_BUDGET);
    expect(res.data.truncated).toBe(true);
    expect(res.data.templates.length).toBeLessThan(100);
    const next = await runShiftTemplateTool('list_shift_templates', { cursor: res.data.next_cursor }, RID, m.client, TZ, NOW);
    expect(next.data.templates[0].template_id).toBe(manyRows(100)[res.data.templates.length].id);
  });

  it('rejects a bad cursor', async () => {
    const m = mockClient();
    const b64 = (v: unknown) => Buffer.from(JSON.stringify(v), 'utf8').toString('base64url');
    for (const cursor of ['abc', '100', b64({ v: 1 }), b64({ v: 1, i: T1, a: null, s: 'noon', p: 'Server' }), 7]) {
      const res = await runShiftTemplateTool('list_shift_templates', { cursor }, RID, m.client, TZ, NOW);
      expect(res.error.code).toBe('INVALID_ARGUMENTS');
    }
  });

  it('returns one bounded row with its id, the cut fields, and a valid cursor when one row is over the budget', async () => {
    const big = templateRow(T1, { area: 'A'.repeat(41_000) });
    const next = templateRow(T2, { area: 'B' });
    const m = mockClient({ tables: { shift_templates: [big, next] } });
    const res = await runShiftTemplateTool('list_shift_templates', {}, RID, m.client, TZ, NOW);
    expect(res.ok).toBe(true);
    expect(JSON.stringify(res.data).length).toBeLessThanOrEqual(PREVIEW_TEXT_BUDGET);
    expect(res.data.templates).toHaveLength(1);
    expect(res.data.templates[0].template_id).toBe(T1);
    expect(res.data.templates[0].truncated_fields).toEqual(['area']);
    expect(res.data.templates[0].area.length).toBeLessThan(300);
    expect(res.data.truncated).toBe(true);

    const second = await runShiftTemplateTool('list_shift_templates', { cursor: res.data.next_cursor }, RID, m.client, TZ, NOW);
    expect(templateIds(second)).toEqual([T2]);
    expect(second.data.next_cursor).toBeNull();
  });

  it('returns one bounded row with no cursor when it is the only row', async () => {
    const m = mockClient({ tables: { shift_templates: [templateRow(T1, { area: 'A'.repeat(41_000) })] } });
    const res = await runShiftTemplateTool('list_shift_templates', {}, RID, m.client, TZ, NOW);
    expect(JSON.stringify(res.data).length).toBeLessThanOrEqual(PREVIEW_TEXT_BUDGET);
    expect(res.data.templates[0]).toMatchObject({ template_id: T1, truncated_fields: ['area'] });
    expect(res.data.truncated).toBe(false);
    expect(res.data.next_cursor).toBeNull();
  });

  it('gives INVALID_ARGUMENTS when the row of an id-only cursor is gone', async () => {
    let rows = [templateRow(T1, { area: 'A'.repeat(41_000) }), templateRow(T2, { area: 'B' })];
    const m = mockClient({ tables: { shift_templates: () => rows } });
    const res = await runShiftTemplateTool('list_shift_templates', {}, RID, m.client, TZ, NOW);
    rows = rows.slice(1);
    const second = await runShiftTemplateTool('list_shift_templates', { cursor: res.data.next_cursor }, RID, m.client, TZ, NOW);
    expect(second.error.code).toBe('INVALID_ARGUMENTS');
  });

  it('rejects a bad status', async () => {
    const m = mockClient();
    const res = await runShiftTemplateTool('list_shift_templates', { status: 'gone' }, RID, m.client, TZ, NOW);
    expect(res.error.code).toBe('INVALID_ARGUMENTS');
  });
});

describe('runShiftTemplateTool: create', () => {
  it('confirm without preview_token gives PREVIEW_REQUIRED and no write', async () => {
    const m = mockClient();
    const res = await runShiftTemplateTool(
      'create_shift_template', { templates: [createRow], confirmed: true }, RID, m.client, TZ, NOW,
    );
    expect(res.error.code).toBe('PREVIEW_REQUIRED');
    expect(m.rpcCalls.some((c) => c.name === 'mcp_create_shift_templates')).toBe(false);
  });

  it('preview gives a token, and confirm sends the normalized rows', async () => {
    const m = mockClient({ rpc: { mcp_create_shift_templates: { data: { count: 1, rows: [] } } } });
    const preview = await runShiftTemplateTool(
      'create_shift_template', { templates: [createRow], preview: true }, RID, m.client, TZ, NOW,
    );
    expect(preview.ok).toBe(true);
    expect(preview.data.tz).toBe(TZ);
    expect(typeof preview.data.preview_token).toBe('string');

    const res = await runShiftTemplateTool(
      'create_shift_template',
      { templates: [{ ...createRow, days: [2, 1] }], confirmed: true, preview_token: preview.data.preview_token },
      RID, m.client, TZ, NOW,
    );
    expect(res.ok).toBe(true);
    const call = m.rpcCalls.find((c) => c.name === 'mcp_create_shift_templates');
    expect(call?.params.p_restaurant_id).toBe(RID);
    expect(call?.params.p_rows).toEqual([{
      name: 'Lunch Server', position: 'Server', area: 'Front', days: [1, 2],
      start_time: '11:00', end_time: '15:00', break_duration: 0, capacity: 2,
    }]);
  });

  it('a row error gives INVALID_ARGUMENTS and no token', async () => {
    const m = mockClient();
    const res = await runShiftTemplateTool(
      'create_shift_template', { templates: [{ ...createRow, name: '' }], preview: true }, RID, m.client, TZ, NOW,
    );
    expect(res.error.code).toBe('INVALID_ARGUMENTS');
    expect(res.error.errors[0].index).toBe(0);
  });

  it('does not report a conflict with a stored slot that SQL sees as different', async () => {
    // SQL compares the full TIME and the days array as stored.
    const m = mockClient({
      tables: {
        shift_templates: [
          templateRow(T1, { position: 'Server', area: 'Front', days: [1, 2], start_time: '11:00:30', end_time: '15:00:00' }),
          templateRow(T2, { position: 'Server', area: 'Front', days: [2, 1], start_time: '11:00:00', end_time: '15:00:00' }),
        ],
      },
    });
    const res = await runShiftTemplateTool(
      'create_shift_template', { templates: [createRow], preview: true }, RID, m.client, TZ, NOW,
    );
    expect(res.ok).toBe(true);
  });

  it('reports a conflict when a stored 11:00:00 slot matches a new 11:00 slot', async () => {
    const m = mockClient({
      tables: {
        shift_templates: [
          templateRow(T1, { position: 'Server', area: 'Front', days: [1, 2], start_time: '11:00:00', end_time: '15:00:00' }),
        ],
      },
    });
    const res = await runShiftTemplateTool(
      'create_shift_template', { templates: [createRow], preview: true }, RID, m.client, TZ, NOW,
    );
    expect(res.error.code).toBe('INVALID_ARGUMENTS');
    expect(res.error.errors[0].field).toBe('slot');
  });

  it('maps an RPC error by its SQLSTATE', async () => {
    const m = mockClient({
      rpc: { mcp_create_shift_templates: { error: { code: '23505', message: 'row 0: SLOT_TAKEN by template x' } } },
    });
    const preview = await runShiftTemplateTool(
      'create_shift_template', { templates: [createRow], preview: true }, RID, m.client, TZ, NOW,
    );
    const res = await runShiftTemplateTool(
      'create_shift_template',
      { templates: [createRow], confirmed: true, preview_token: preview.data.preview_token },
      RID, m.client, TZ, NOW,
    );
    expect(res.error.code).toBe('SLOT_TAKEN');
    expect(res.error.message).toContain('row 0');
  });
});

describe('mapShiftTemplateRpcError', () => {
  const cases: [string, string][] = [
    ['PT409', 'STALE_PREVIEW'],
    ['23505', 'SLOT_TAKEN'],
    ['P0002', 'NOT_FOUND'],
    ['22023', 'INVALID_ARGUMENTS'],
    ['42501', 'TOOL_PERMISSION_DENIED'],
    ['40P01', 'CONFLICT_RETRY'],
    ['55P03', 'CONFLICT_RETRY'],
  ];
  for (const [sqlstate, code] of cases) {
    it(`maps ${sqlstate} to ${code}`, () => {
      expect(mapShiftTemplateRpcError({ code: sqlstate, message: 'x' }).error.code).toBe(code);
    });
  }

  it('maps by error.code, not by the message text', () => {
    expect(mapShiftTemplateRpcError({ code: '23505', message: 'STALE_PREVIEW' }).error.code).toBe('SLOT_TAKEN');
  });

  it('gives a generic code for an unknown SQLSTATE', () => {
    const res = mapShiftTemplateRpcError({ code: 'XX000', message: 'boom' });
    expect(res.ok).toBe(false);
    expect(res.error.code).toBe('INTERNAL_ERROR');
  });
});

describe('runShiftTemplateTool: update', () => {
  it('calls the impact RPC once per batch, and confirm sends the fingerprint', async () => {
    const m = mockClient({
      tables: { shift_templates: [templateRow(T1), templateRow(T2, { area: 'Bar' })] },
      rpc: {
        mcp_shift_template_impact: { data: [impactRow(T1), impactRow(T2)] },
        mcp_update_shift_templates: { data: { count: 2, rows: [] } },
      },
    });
    const args = { updates: [{ template_id: T1, name: 'Brunch' }, { template_id: T2, staff_needed: 3 }] };
    const preview = await runShiftTemplateTool('update_shift_template', { ...args, preview: true }, RID, m.client, TZ, NOW);
    expect(preview.ok).toBe(true);
    const impactCalls = m.rpcCalls.filter((c) => c.name === 'mcp_shift_template_impact');
    expect(impactCalls).toHaveLength(1);
    expect(impactCalls[0].params.p_template_ids).toEqual([T1, T2]);

    const res = await runShiftTemplateTool(
      'update_shift_template', { ...args, confirmed: true, preview_token: preview.data.preview_token },
      RID, m.client, TZ, NOW,
    );
    expect(res.ok).toBe(true);
    const call = m.rpcCalls.find((c) => c.name === 'mcp_update_shift_templates');
    const rows = call?.params.p_rows as Record<string, unknown>[];
    expect(rows[0]).toMatchObject({ id: T1, name: 'Brunch', updated_at: impactRow(T1).updated_at_text, is_active: true });
    expect(rows[1]).toMatchObject({ id: T2, capacity: 3, updated_at: impactRow(T2).updated_at_text });
    expect(rows[0]).not.toHaveProperty('overnight');
  });

  it('gives STALE_PREVIEW, not PREVIEW_MISMATCH, when a planner edits a field the patch does not set', async () => {
    let row = templateRow(T1);
    const m = mockClient({
      tables: { shift_templates: () => [row] },
      rpc: {
        mcp_shift_template_impact: { data: [impactRow(T1)] },
        mcp_update_shift_templates: { error: { code: 'PT409', message: 'STALE_PREVIEW' } },
      },
    });
    const args = { updates: [{ template_id: T1, name: 'Brunch' }] };
    const preview = await runShiftTemplateTool('update_shift_template', { ...args, preview: true }, RID, m.client, TZ, NOW);
    expect(preview.ok).toBe(true);

    // The planner edit: it comes after the preview and before the confirm.
    row = templateRow(T1, { area: 'Patio', updated_at: '2026-11-02T10:00:00+00:00' });
    const res = await runShiftTemplateTool(
      'update_shift_template', { ...args, confirmed: true, preview_token: preview.data.preview_token },
      RID, m.client, TZ, NOW,
    );
    expect(res.error.code).toBe('STALE_PREVIEW');
    const call = m.rpcCalls.find((c) => c.name === 'mcp_update_shift_templates');
    expect((call?.params.p_rows as Record<string, unknown>[])[0]).toMatchObject({
      id: T1, name: 'Brunch', area: 'Patio', updated_at: impactRow(T1).updated_at_text,
    });
  });

  it('sends the stored start time with its seconds when the patch does not set it', async () => {
    const m = mockClient({
      tables: { shift_templates: [templateRow(T1, { start_time: '11:00:30' })] },
      rpc: {
        mcp_shift_template_impact: { data: [impactRow(T1)] },
        mcp_update_shift_templates: { data: { count: 1, rows: [] } },
      },
    });
    const args = { updates: [{ template_id: T1, staff_needed: 4 }] };
    const preview = await runShiftTemplateTool('update_shift_template', { ...args, preview: true }, RID, m.client, TZ, NOW);
    expect(preview.data.templates[0].changes).toEqual({ staff_needed: { before: 2, after: 4 } });
    await runShiftTemplateTool(
      'update_shift_template', { ...args, confirmed: true, preview_token: preview.data.preview_token },
      RID, m.client, TZ, NOW,
    );
    const call = m.rpcCalls.find((c) => c.name === 'mcp_update_shift_templates');
    expect((call?.params.p_rows as Record<string, unknown>[])[0]).toMatchObject({
      start_time: '11:00:30', end_time: '15:00:00', capacity: 4,
    });
  });

  it('accepts a confirm whose patch has the same normalized value as the preview', async () => {
    const m = mockClient({
      tables: { shift_templates: [templateRow(T1)] },
      rpc: {
        mcp_shift_template_impact: { data: [impactRow(T1)] },
        mcp_update_shift_templates: { data: { count: 1, rows: [] } },
      },
    });
    const preview = await runShiftTemplateTool(
      'update_shift_template', { updates: [{ template_id: T1, days: ['tue', 'mon'], name: ' Brunch ' }], preview: true },
      RID, m.client, TZ, NOW,
    );
    const res = await runShiftTemplateTool(
      'update_shift_template',
      { updates: [{ template_id: T1, days: [1, 2], name: 'Brunch' }], confirmed: true, preview_token: preview.data.preview_token },
      RID, m.client, TZ, NOW,
    );
    expect(res.ok).toBe(true);
  });

  it('gives PREVIEW_MISMATCH when the confirm patch sets a different value', async () => {
    const m = mockClient({
      tables: { shift_templates: [templateRow(T1)] },
      rpc: { mcp_shift_template_impact: { data: [impactRow(T1)] } },
    });
    const preview = await runShiftTemplateTool(
      'update_shift_template', { updates: [{ template_id: T1, name: 'Brunch' }], preview: true }, RID, m.client, TZ, NOW,
    );
    const res = await runShiftTemplateTool(
      'update_shift_template',
      { updates: [{ template_id: T1, name: 'Dinner' }], confirmed: true, preview_token: preview.data.preview_token },
      RID, m.client, TZ, NOW,
    );
    expect(res.error.code).toBe('PREVIEW_MISMATCH');
    expect(m.rpcCalls.some((c) => c.name === 'mcp_update_shift_templates')).toBe(false);
  });

  it('gives NOT_FOUND for a template of another restaurant', async () => {
    const OTHER = '55555555-5555-5555-5555-555555555555';
    const m = mockClient({
      tables: { shift_templates: [templateRow(T1), templateRow(T2, { restaurant_id: OTHER })] },
    });
    const res = await runShiftTemplateTool(
      'update_shift_template', { updates: [{ template_id: T2, name: 'X' }], preview: true }, RID, m.client, TZ, NOW,
    );
    expect(res.error.code).toBe('NOT_FOUND');
  });

  it('gives NOT_FOUND for a well-formed id that no template has', async () => {
    const m = mockClient({ tables: { shift_templates: [templateRow(T1)] } });
    const res = await runShiftTemplateTool(
      'update_shift_template', { updates: [{ template_id: T3, name: 'X' }], preview: true }, RID, m.client, TZ, NOW,
    );
    expect(res.error.code).toBe('NOT_FOUND');
  });

  it('gives INVALID_ARGUMENTS for a malformed id, before any read', async () => {
    const m = mockClient({ tables: { shift_templates: [templateRow(T1)] } });
    const res = await runShiftTemplateTool(
      'update_shift_template', { updates: [{ template_id: 'not-a-uuid', name: 'X' }], preview: true }, RID, m.client, TZ, NOW,
    );
    expect(res.error.code).toBe('INVALID_ARGUMENTS');
    expect(m.fromCalls).toEqual([]);
  });

  it('gives INVALID_ARGUMENTS for a repeated template_id, before any read', async () => {
    const m = mockClient({ tables: { shift_templates: [templateRow(T1)] } });
    const args = { updates: [{ template_id: T1, name: 'A' }, { template_id: T1, staff_needed: 3 }], preview: true };
    const res = await runShiftTemplateTool('update_shift_template', args, RID, m.client, TZ, NOW);
    expect(res.error.code).toBe('INVALID_ARGUMENTS');
    expect(res.error.message).toContain('repeated');
    expect(m.fromCalls).toEqual([]);
  });

  it('finds a template by an uppercase id and confirms with the same args', async () => {
    const LOWER = 'abcdef01-abcd-4bcd-8bcd-abcdefabcdef';
    const m = mockClient({
      tables: { shift_templates: [templateRow(LOWER)] },
      rpc: {
        mcp_shift_template_impact: { data: [impactRow(LOWER)] },
        mcp_update_shift_templates: { data: { count: 1, rows: [] } },
      },
    });
    const args = { updates: [{ template_id: LOWER.toUpperCase(), name: 'Brunch' }] };
    const preview = await runShiftTemplateTool('update_shift_template', { ...args, preview: true }, RID, m.client, TZ, NOW);
    expect(preview.ok).toBe(true);
    expect(preview.data.templates[0].template_id).toBe(LOWER);
    const res = await runShiftTemplateTool(
      'update_shift_template',
      { updates: [{ template_id: LOWER, name: 'Brunch' }], confirmed: true, preview_token: preview.data.preview_token },
      RID, m.client, TZ, NOW,
    );
    expect(res.ok).toBe(true);
    const call = m.rpcCalls.find((c) => c.name === 'mcp_update_shift_templates');
    expect((call?.params.p_rows as Record<string, unknown>[])[0].id).toBe(LOWER);
  });

  it('rejects two casings of one id as repeated', async () => {
    const LOWER = 'abcdef01-abcd-4bcd-8bcd-abcdefabcdef';
    const m = mockClient({ tables: { shift_templates: [templateRow(LOWER)] } });
    const args = { updates: [{ template_id: LOWER, name: 'A' }, { template_id: LOWER.toUpperCase(), staff_needed: 3 }], preview: true };
    const res = await runShiftTemplateTool('update_shift_template', args, RID, m.client, TZ, NOW);
    expect(res.error.code).toBe('INVALID_ARGUMENTS');
    expect(res.error.message).toContain('repeated');
    expect(m.fromCalls).toEqual([]);
  });

  it('loads up to 10 samples per changed template, and none for an unchanged template', async () => {
    const shiftsOf = (id: string, n: number) =>
      Array.from({ length: n }, (_, i) => ({
        shift_template_id: id,
        start_time: `2026-12-01T${String(10 + (i % 10)).padStart(2, '0')}:00:00Z`,
        end_time: `2026-12-01T${String(11 + (i % 10)).padStart(2, '0')}:00:00Z`,
        is_published: false,
        employee: null,
      }));
    const m = mockClient({
      tables: {
        shift_templates: [templateRow(T1), templateRow(T2, { area: 'Bar' }), templateRow(T3, { area: 'Patio' })],
        // A has many shifts first. B has one later shift. C has shifts, but its hours stay.
        shifts: [...shiftsOf(T1, 600), ...shiftsOf(T2, 1), ...shiftsOf(T3, 5)],
      },
      rpc: {
        mcp_shift_template_impact: {
          data: [impactRow(T1, { future_linked_shifts: 600 }), impactRow(T2, { future_linked_shifts: 1 }), impactRow(T3)],
        },
      },
    });
    const args = {
      updates: [
        { template_id: T1, end_time: '16:00' },
        { template_id: T2, days: ['mon'] },
        { template_id: T3, name: 'Renamed' },
      ],
      preview: true,
    };
    const res = await runShiftTemplateTool('update_shift_template', args, RID, m.client, TZ, NOW);
    expect(res.ok).toBe(true);
    const [a, b, c] = res.data.templates;
    expect(a.linked_shifts.samples).toHaveLength(10);
    expect(b.linked_shifts.samples).toHaveLength(1);
    expect(c.linked_shifts).toBeUndefined();
    const shiftQueries = m.queries.filter((q) => q.table === 'shifts');
    expect(shiftQueries.map((q) => q.eq.shift_template_id).sort()).toEqual([T1, T2].sort());
    expect(shiftQueries.every((q) => q.limit === 10)).toBe(true);
  });

  it('gives STALE_PREVIEW when the row changes between the template read and the impact read', async () => {
    const m = mockClient({
      tables: {
        shift_templates: (call) =>
          call === 0 ? [templateRow(T1)] : [templateRow(T1, { name: 'Brunch', updated_at: '2026-11-02T10:00:00+00:00' })],
      },
      rpc: { mcp_shift_template_impact: { data: [impactRow(T1)] } },
    });
    const res = await runShiftTemplateTool(
      'update_shift_template', { updates: [{ template_id: T1, name: 'Dinner' }], preview: true }, RID, m.client, TZ, NOW,
    );
    expect(res.ok).toBe(false);
    expect(res.error.code).toBe('STALE_PREVIEW');
  });

  it('cuts a large preview so that it fits the text budget with its token', async () => {
    const ids = Array.from({ length: 50 }, (_, i) => `${String(i).padStart(8, '0')}-2222-2222-2222-222222222222`);
    const samples = Array.from({ length: 10 }, (_, i) => ({
      start_time: `2026-12-${String(i + 1).padStart(2, '0')}T16:00:00Z`,
      end_time: `2026-12-${String(i + 1).padStart(2, '0')}T20:00:00Z`,
      is_published: true,
      employee: { name: 'Alexandra Montgomery-Smith' },
    }));
    const m = mockClient({
      tables: {
        shift_templates: ids.map((id, i) => templateRow(id, { start_time: `${String(i % 24).padStart(2, '0')}:00:00`, end_time: '23:59:00', area: `Area ${i}` })),
        shifts: ids.flatMap((id) => samples.map((s) => ({ shift_template_id: id, ...s }))),
      },
      rpc: { mcp_shift_template_impact: { data: ids.map((id) => impactRow(id, { future_linked_shifts: 10 })) } },
    });
    const args = { updates: ids.map((id) => ({ template_id: id, end_time: '23:30' })), preview: true };
    const res = await runShiftTemplateTool('update_shift_template', args, RID, m.client, TZ, NOW);
    expect(res.ok).toBe(true);
    expect(JSON.stringify(res.data).length).toBeLessThanOrEqual(PREVIEW_TEXT_BUDGET);
    expect(res.data.preview_token).toEqual(expect.any(String));
    expect(res.data.shift_samples_cut_to).toBeDefined();
    expect(PREVIEW_TEXT_BUDGET).toBeLessThan(MAX_TOOL_TEXT_CHARS);
  });
});

describe('runShiftTemplateTool: delete', () => {
  it('calls the impact RPC once per batch, and confirm sends the hashes for hard delete', async () => {
    const m = mockClient({
      tables: { shift_templates: [templateRow(T1), templateRow(T2, { area: 'Bar' }), templateRow(T3, { area: 'Patio' })] },
      rpc: {
        mcp_shift_template_impact: { data: [impactRow(T1), impactRow(T2), impactRow(T3)] },
        mcp_delete_shift_templates: { data: { mode: 'delete', count: 3, rows: [] } },
      },
    });
    const args = { template_ids: [T1, T2, T3], mode: 'delete' };
    const preview = await runShiftTemplateTool('delete_shift_template', { ...args, preview: true }, RID, m.client, TZ, NOW);
    expect(preview.ok).toBe(true);
    expect(preview.data.mode).toBe('delete');
    expect(m.rpcCalls.filter((c) => c.name === 'mcp_shift_template_impact')).toHaveLength(1);

    const res = await runShiftTemplateTool(
      'delete_shift_template', { ...args, confirmed: true, preview_token: preview.data.preview_token },
      RID, m.client, TZ, NOW,
    );
    expect(res.ok).toBe(true);
    const call = m.rpcCalls.find((c) => c.name === 'mcp_delete_shift_templates');
    expect(call?.params.p_mode).toBe('delete');
    expect(call?.params.p_rows).toEqual([T1, T2, T3].map((id) => ({
      id,
      updated_at: impactRow(id).updated_at_text,
      shifts_hash: impactRow(id).shifts_hash,
      claims_hash: impactRow(id).claims_hash,
    })));
  });

  it('hide sends only updated_at in the fingerprint', async () => {
    const m = mockClient({
      tables: { shift_templates: [templateRow(T1)] },
      rpc: {
        mcp_shift_template_impact: { data: [impactRow(T1)] },
        mcp_delete_shift_templates: { data: { mode: 'hide', count: 1, rows: [] } },
      },
    });
    const args = { template_ids: [T1], mode: 'hide' };
    const preview = await runShiftTemplateTool('delete_shift_template', { ...args, preview: true }, RID, m.client, TZ, NOW);
    await runShiftTemplateTool(
      'delete_shift_template', { ...args, confirmed: true, preview_token: preview.data.preview_token },
      RID, m.client, TZ, NOW,
    );
    const call = m.rpcCalls.find((c) => c.name === 'mcp_delete_shift_templates');
    expect(call?.params.p_rows).toEqual([{ id: T1, updated_at: impactRow(T1).updated_at_text }]);
  });

  it('a token from the other mode gives PREVIEW_MISMATCH', async () => {
    const m = mockClient({
      tables: { shift_templates: [templateRow(T1)] },
      rpc: { mcp_shift_template_impact: { data: [impactRow(T1)] } },
    });
    const preview = await runShiftTemplateTool(
      'delete_shift_template', { template_ids: [T1], mode: 'hide', preview: true }, RID, m.client, TZ, NOW,
    );
    const res = await runShiftTemplateTool(
      'delete_shift_template',
      { template_ids: [T1], mode: 'delete', confirmed: true, preview_token: preview.data.preview_token },
      RID, m.client, TZ, NOW,
    );
    expect(res.error.code).toBe('PREVIEW_MISMATCH');
  });

  it('a token with rows for other ids gives PREVIEW_MISMATCH and no write', async () => {
    const m = mockClient({
      tables: { shift_templates: [templateRow(T1)] },
      rpc: { mcp_shift_template_impact: { data: [impactRow(T1)] } },
    });
    const args = { template_ids: [T1], mode: 'delete' };
    const preview = await runShiftTemplateTool('delete_shift_template', { ...args, preview: true }, RID, m.client, TZ, NOW);
    const payload = JSON.parse(Buffer.from(preview.data.preview_token, 'base64url').toString('utf8'));
    payload.rows.push({ id: T2, updated_at: 'x', shifts_hash: 'y', claims_hash: 'z' });
    const forged = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const res = await runShiftTemplateTool(
      'delete_shift_template', { ...args, confirmed: true, preview_token: forged }, RID, m.client, TZ, NOW,
    );
    expect(res.ok).toBe(false);
    expect(res.error.code).toBe('PREVIEW_MISMATCH');
    expect(m.rpcCalls.some((c) => c.name === 'mcp_delete_shift_templates')).toBe(false);
  });

  it('gives NOT_FOUND in the preview when the impact RPC has no row for an id', async () => {
    const m = mockClient({
      tables: { shift_templates: [templateRow(T1), templateRow(T2, { area: 'Bar' })] },
      rpc: { mcp_shift_template_impact: { data: [impactRow(T1)] } },
    });
    const res = await runShiftTemplateTool(
      'delete_shift_template', { template_ids: [T1, T2], mode: 'hide', preview: true }, RID, m.client, TZ, NOW,
    );
    expect(res.ok).toBe(false);
    expect(res.error.code).toBe('NOT_FOUND');
    expect(res.error.message).toContain('deleted during the preview');
    expect(res.error.errors).toEqual([
      { index: 1, field: 'template_id', message: `row 1: template ${T2} was deleted during the preview` },
    ]);
  });

  it('gives STALE_PREVIEW and no token when a planner edits the template between the delete preview reads', async () => {
    // Call 0 is the read that the preview shows. Call 1 is the read after the impact read.
    const m = mockClient({
      tables: {
        shift_templates: (call) =>
          call === 0
            ? [templateRow(T1, { name: 'Lunch' })]
            : [templateRow(T1, { name: 'Dinner', updated_at: '2026-11-02T10:00:00+00:00' })],
      },
      rpc: { mcp_shift_template_impact: { data: [impactRow(T1)] } },
    });
    const res = await runShiftTemplateTool(
      'delete_shift_template', { template_ids: [T1], mode: 'delete', preview: true }, RID, m.client, TZ, NOW,
    );
    expect(res.ok).toBe(false);
    expect(res.error.code).toBe('STALE_PREVIEW');
    expect(res.error.preview_token).toBeUndefined();
  });

  it('gives a usable delete token when the template does not change between the reads', async () => {
    const m = mockClient({
      tables: { shift_templates: [templateRow(T1)] },
      rpc: { mcp_shift_template_impact: { data: [impactRow(T1)] } },
    });
    const res = await runShiftTemplateTool(
      'delete_shift_template', { template_ids: [T1], mode: 'delete', preview: true }, RID, m.client, TZ, NOW,
    );
    expect(res.ok).toBe(true);
    expect(res.data.preview_token).toEqual(expect.any(String));
    expect(m.queries.filter((q) => q.table === 'shift_templates')).toHaveLength(2);
  });

  it('rejects a missing mode', async () => {
    const m = mockClient();
    const res = await runShiftTemplateTool('delete_shift_template', { template_ids: [T1], preview: true }, RID, m.client, TZ, NOW);
    expect(res.error.code).toBe('INVALID_ARGUMENTS');
  });
});
