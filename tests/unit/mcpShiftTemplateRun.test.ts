import { describe, it, expect } from 'vitest';
import {
  runShiftTemplateTool,
  mapShiftTemplateRpcError,
} from '../../supabase/functions/_shared/mcpShiftTemplateTools.ts';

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
  tables?: Record<string, unknown[]>;
  rpc?: Record<string, RpcResult>;
}

function templateRow(id: string, over: Record<string, unknown> = {}) {
  return {
    id,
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

function mockClient(opts: MockOptions = {}) {
  const caps = { 'view:scheduling': true, 'edit:scheduling': true, ...opts.caps };
  const rpcCalls: { name: string; params: Record<string, unknown> }[] = [];
  const fromCalls: string[] = [];
  const builder = (table: string) => {
    const b: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'neq', 'in', 'gt', 'gte', 'lt', 'lte', 'order', 'limit']) {
      b[m] = () => b;
    }
    b.then = (resolve: (v: unknown) => unknown, reject?: (e: unknown) => unknown) =>
      Promise.resolve({ data: opts.tables?.[table] ?? [], error: null }).then(resolve, reject);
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
  return { client, rpcCalls, fromCalls };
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

  it('gives NOT_FOUND for a template of another restaurant', async () => {
    const m = mockClient({ tables: { shift_templates: [templateRow(T1)] } });
    const res = await runShiftTemplateTool(
      'update_shift_template', { updates: [{ template_id: T2, name: 'X' }], preview: true }, RID, m.client, TZ, NOW,
    );
    expect(res.error.code).toBe('NOT_FOUND');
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

  it('rejects a missing mode', async () => {
    const m = mockClient();
    const res = await runShiftTemplateTool('delete_shift_template', { template_ids: [T1], preview: true }, RID, m.client, TZ, NOW);
    expect(res.error.code).toBe('INVALID_ARGUMENTS');
  });
});
