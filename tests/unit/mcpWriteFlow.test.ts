import { describe, it, expect, vi } from 'vitest';
import {
  assertFresh,
  dollars,
  failFromRpc,
  isConfirm,
  isRealDay,
  requireId,
  requireReason,
  runHandler,
  runWriteFlow,
  ToolFail,
} from '../../supabase/functions/_shared/mcpWriteFlow';

const NOW = new Date('2026-12-06T18:00:00Z');
const ID = '22222222-2222-4222-8222-222222222222';
const STAMP = '2026-12-01 10:00:00.123456+00';
const USER_1 = { userId: 'user-1' };

function steps(confirm = vi.fn(async () => ({ written: 1 }))) {
  return {
    tool: 'demo_tool',
    normalizedArgs: { id: ID, value: 3 },
    preview: async () => ({ data: { before: 1, after: 3 }, rows: [{ id: ID, updated_at: STAMP }] }),
    confirm,
    tokenIds: [ID],
  };
}

async function previewToken(supabase: { userId: string }): Promise<string> {
  const res = await runWriteFlow(supabase, {}, NOW, steps());
  if (!res.ok) throw new Error('preview failed');
  return String(res.data.preview_token);
}

describe('runWriteFlow', () => {
  it('returns the preview with the token first and writes nothing', async () => {
    const supabase = USER_1;
    const confirm = vi.fn();
    const res = await runWriteFlow(supabase, { preview: true }, NOW, steps(confirm));
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(Object.keys(res.data).slice(0, 2)).toEqual(['preview', 'preview_token']);
    expect(res.data).toMatchObject({ before: 1, after: 3 });
    expect(confirm).not.toHaveBeenCalled();
  });

  it('confirms with the token and gives the rows to confirm', async () => {
    const supabase = USER_1;
    const token = await previewToken(supabase);
    const confirm = vi.fn(async () => ({ written: 1 }));
    const res = await runWriteFlow(supabase, { confirmed: true, preview_token: token }, NOW, steps(confirm));
    expect(res).toEqual({ ok: true, data: { changed: true, written: 1 } });
    expect(confirm).toHaveBeenCalledWith([{ id: ID, updated_at: STAMP }]);
  });

  it('gives PREVIEW_REQUIRED without a token', async () => {
    const supabase = USER_1;
    await expect(runWriteFlow(supabase, { confirmed: true }, NOW, steps())).rejects.toMatchObject({ code: 'PREVIEW_REQUIRED' });
  });

  it('gives PREVIEW_MISMATCH when the args change', async () => {
    const supabase = USER_1;
    const token = await previewToken(supabase);
    const changed = { ...steps(), normalizedArgs: { id: ID, value: 4 } };
    await expect(runWriteFlow(supabase, { confirmed: true, preview_token: token }, NOW, changed)).rejects.toMatchObject({
      code: 'PREVIEW_MISMATCH',
    });
  });

  it('gives PREVIEW_MISMATCH when the token rows do not match the ids', async () => {
    const supabase = USER_1;
    const token = await previewToken(supabase);
    const other = { ...steps(), tokenIds: ['33333333-3333-4333-8333-333333333333'] };
    await expect(runWriteFlow(supabase, { confirmed: true, preview_token: token }, NOW, other)).rejects.toMatchObject({
      code: 'PREVIEW_MISMATCH',
    });
  });

  it('gives PREVIEW_EXPIRED after 15 minutes', async () => {
    const supabase = USER_1;
    const token = await previewToken(supabase);
    const later = new Date(NOW.getTime() + 16 * 60_000);
    await expect(runWriteFlow(supabase, { confirmed: true, preview_token: token }, later, steps())).rejects.toMatchObject({
      code: 'PREVIEW_EXPIRED',
    });
  });

  it('refuses the token of another user', async () => {
    const token = await previewToken(USER_1);
    const supabase = { userId: 'user-2' };
    await expect(runWriteFlow(supabase, { confirmed: true, preview_token: token }, NOW, steps())).rejects.toBeInstanceOf(ToolFail);
  });

  it('refuses the token of the same user in another restaurant', async () => {
    const inA = { userId: 'user-1', restaurantId: 'restaurant-a' };
    const preview = await runWriteFlow(inA, {}, NOW, steps());
    if (!preview.ok) throw new Error('preview failed');
    const token = (preview.data as { preview_token: string }).preview_token;
    const confirm = vi.fn(async () => ({ written: 1 }));
    const inB = { userId: 'user-1', restaurantId: 'restaurant-b' };
    await expect(runWriteFlow(inB, { confirmed: true, preview_token: token }, NOW, steps(confirm))).rejects.toBeInstanceOf(ToolFail);
    expect(confirm).not.toHaveBeenCalled();
    await expect(runWriteFlow(inA, { confirmed: true, preview_token: token }, NOW, steps(confirm))).resolves.toMatchObject({ ok: true });
  });

  it('refuses a call with no user id', async () => {
    const supabase = { userId: '' };
    await expect(runWriteFlow(supabase, {}, NOW, steps())).rejects.toMatchObject({ code: 'TOOL_PERMISSION_DENIED' });
  });
});

describe('the helpers', () => {
  it('treats confirmed with preview true as a preview', () => {
    expect(isConfirm({ confirmed: true })).toBe(true);
    expect(isConfirm({ confirmed: true, preview: true })).toBe(false);
    expect(isConfirm({})).toBe(false);
  });

  it('gives STALE_PREVIEW for a changed or missing row, and accepts the same instant', () => {
    const rows = [{ id: ID, updated_at: STAMP }];
    expect(() => assertFresh(rows, new Map([[ID, '2026-12-01T10:00:00.123456Z']]))).not.toThrow();
    expect(() => assertFresh(rows, new Map([[ID, '2026-12-01T10:00:01Z']]))).toThrow(/changed/);
    expect(() => assertFresh(rows, new Map())).toThrow(ToolFail);
  });

  it('maps the SQLSTATE of an RPC error', () => {
    const code = (sqlstate: string) => {
      try {
        failFromRpc({ code: sqlstate, message: 'm' }, 'x');
      } catch (err) {
        return err instanceof ToolFail ? err.code : 'plain';
      }
      return 'none';
    };
    expect(code('PT409')).toBe('STALE_PREVIEW');
    expect(code('23505')).toBe('DUPLICATE');
    expect(code('P0002')).toBe('NOT_FOUND');
    expect(code('42501')).toBe('TOOL_PERMISSION_DENIED');
    expect(code('40P01')).toBe('CONFLICT_RETRY');
    expect(code('XX000')).toBe('plain');
  });

  it('checks ids, days, and reasons', () => {
    expect(requireId({ id: ID.toUpperCase() }, 'id')).toBe(ID);
    expect(() => requireId({ id: 'abc' }, 'id')).toThrow(ToolFail);
    expect(isRealDay('2026-02-29')).toBe(false);
    expect(isRealDay('2028-02-29')).toBe(true);
    expect(requireReason({ reason: '  late badge  ' })).toBe('late badge');
    expect(() => requireReason({ reason: ' ' })).toThrow(/required/);
    expect(() => requireReason({ reason: 'x'.repeat(501) })).toThrow(/500/);
    expect(() => requireReason({})).toThrow(ToolFail);
    expect(() => requireReason({ reason: 42 })).toThrow(ToolFail);
    expect(() => requireReason({ reason: null })).toThrow(ToolFail);
  });

  it('turns a ToolFail into a tool error and lets other errors through', async () => {
    expect(
      await runHandler(async () => {
        throw new ToolFail('NOT_FOUND', 'gone', { id: ID });
      }),
    ).toEqual({ ok: false, error: { code: 'NOT_FOUND', message: 'gone', id: ID } });
    await expect(runHandler(async () => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
  });

  it('turns cents into dollars', () => {
    expect(dollars(1550)).toBe(15.5);
    expect(dollars(null)).toBeNull();
    expect(dollars(undefined)).toBeNull();
    expect(dollars(0)).toBe(0);
    expect(dollars(-250)).toBe(-2.5);
    expect(dollars(Number.NaN)).toBeNull();
  });
});
