import { describe, it, expect, vi } from 'vitest';
import { runWithPreviewToken } from '../../supabase/functions/_shared/accounting/previewToken';
import { getTools } from '../../supabase/functions/_shared/tools-registry';

const caller = { userId: 'user-1', restaurantId: 'rest-1' };
const setup = (extra: Record<string, unknown> = {}) => {
  const confirm = vi.fn(async () => ({ data: { action: 't', confirmed: true, count: 2 }, evidence: [{ table: 'x' }] }));
  const run = (args: Record<string, unknown>, change: Record<string, unknown> = {}) => runWithPreviewToken({
    caller, tool: 'batch_categorize_transactions', args,
    boundArgs: { ids: ['a', 'b'], category: 'food' }, rows: [{ id: 'a', amount: -5 }, { id: 'b', amount: -6 }],
    preview: async () => ({ data: { action: 't', count: 2 }, evidence: [{ table: 'x' }] }),
    confirm, ...extra, ...change,
  });
  return { run, confirm };
};
const tokenOf = async (run: ReturnType<typeof setup>['run']) => {
  const result = await run({ preview: true });
  return (result as { data: { preview_token: string } }).data.preview_token;
};

describe('runWithPreviewToken', () => {
  it('gives a token with the preview, and writes only with that token', async () => {
    const { run, confirm } = setup();
    const token = await tokenOf(run);
    expect(confirm).not.toHaveBeenCalled();
    expect(await run({ confirmed: true, preview_token: token })).toMatchObject({ ok: true, data: { confirmed: true, count: 2 }, evidence: [{ table: 'x' }] });
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['no token', undefined, {}, 'PREVIEW_REQUIRED'],
    ['a made-up token', 'abc', {}, 'PREVIEW_REQUIRED'],
    ['a different set', 'real', { boundArgs: { ids: ['a', 'z'], category: 'food' } }, 'PREVIEW_MISMATCH'],
    ['a different category', 'real', { boundArgs: { ids: ['a', 'b'], category: 'owner' } }, 'PREVIEW_MISMATCH'],
    ['a different tool', 'real', { tool: 'batch_categorize_pos_sales' }, 'PREVIEW_MISMATCH'],
    ['a different restaurant', 'real', { caller: { ...caller, restaurantId: 'rest-2' } }, 'PREVIEW_MISMATCH'],
    ['a different user', 'real', { caller: { ...caller, userId: 'user-2' } }, 'PREVIEW_EXPIRED'],
    ['a row that changed', 'real', { rows: [{ id: 'a', amount: -5 }, { id: 'b', amount: -600 }] }, 'STALE_PREVIEW'],
  ])('refuses a confirm with %s', async (_name, token, change, code) => {
    const { run, confirm } = setup();
    const real = await tokenOf(run);
    const result = await run({ confirmed: true, preview_token: token === 'real' ? real : token }, change);
    expect(result).toMatchObject({ ok: false, error: { code } });
    expect(confirm).not.toHaveBeenCalled();
  });

  it.each(['true', 1, {}])('does not write when confirmed is %j', async (confirmed) => {
    const { run, confirm } = setup();
    const token = await tokenOf(run);
    expect(await run({ confirmed, preview_token: token })).toMatchObject({ ok: false, error: { code: 'INVALID_REQUEST' } });
    expect(confirm).not.toHaveBeenCalled();
  });

  it('treats a call with both flags as a preview, and refuses a call with no flag', async () => {
    const { run, confirm } = setup();
    expect(await run({ preview: true, confirmed: true })).toMatchObject({ ok: true, data: { preview: true } });
    expect(await run({})).toMatchObject({ ok: false, error: { code: 'INVALID_REQUEST' } });
    expect(confirm).not.toHaveBeenCalled();
  });

  it.each(['batch_categorize_transactions', 'batch_categorize_pos_sales', 'create_categorization_rule'])(
    'tells the model about the token of %s', (name) => {
      const tool = getTools('rest-1', 'owner').find((item) => item.name === name)!;
      expect(tool.parameters.properties.preview_token.description).toContain('preview');
      expect(tool.description).toContain('preview_token');
    });
});
