import { describe, it, expect } from 'vitest';
import {
  canonicalArgsHash,
  encodePreviewToken,
  decodePreviewToken,
  normalizeTemplateInput,
  PREVIEW_TOKEN_TTL_SECONDS,
  type PreviewTokenPayload,
} from '../../supabase/functions/_shared/mcpShiftTemplateTools.ts';

const USER = '11111111-1111-1111-1111-111111111111';
const NOW = 1_764_340_000;

function normalized(days: unknown[]) {
  const result = normalizeTemplateInput({
    name: 'Lunch Server',
    position: 'Server',
    days,
    start_time: '11:00',
    end_time: '15:00',
  });
  if (!result.ok) throw new Error('fixture must be valid');
  return result.row;
}

async function payload(overrides: Partial<PreviewTokenPayload> = {}): Promise<PreviewTokenPayload> {
  return {
    v: 1,
    tool: 'create_shift_template',
    user_id: USER,
    exp: NOW + PREVIEW_TOKEN_TTL_SECONDS,
    args_sha256: await canonicalArgsHash([normalized(['mon'])]),
    rows: [],
    ...overrides,
  };
}

describe('canonicalArgsHash', () => {
  it('gives the same hash for ["mon"] and [1] after normalization', async () => {
    const a = await canonicalArgsHash([normalized(['mon'])]);
    const b = await canonicalArgsHash([normalized([1])]);
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
  });

  it('does not depend on the key order', async () => {
    const a = await canonicalArgsHash({ a: 1, b: [{ x: 1, y: 2 }] });
    const b = await canonicalArgsHash({ b: [{ y: 2, x: 1 }], a: 1 });
    expect(a).toBe(b);
  });

  it('gives a different hash for different rows', async () => {
    const a = await canonicalArgsHash([normalized(['mon'])]);
    const b = await canonicalArgsHash([normalized(['tue'])]);
    expect(a).not.toBe(b);
  });
});

describe('encodePreviewToken / decodePreviewToken', () => {
  it('round trips a payload', async () => {
    const p = await payload({
      rows: [{ id: 'r1', updated_at: '2026-11-28T10:00:00Z', shifts_hash: 'h1', claims_hash: 'h2' }],
    });
    const token = encodePreviewToken(p);
    expect(token).toMatch(/^[A-Za-z0-9_-]+$/);
    const result = decodePreviewToken(token, {
      tool: 'create_shift_template',
      userId: USER,
      argsHash: p.args_sha256,
      now: NOW,
    });
    expect(result).toEqual({ ok: true, payload: p });
  });

  it('gives PREVIEW_REQUIRED for a missing token', () => {
    for (const token of [undefined, null, '', 42]) {
      const result = decodePreviewToken(token, {
        tool: 'create_shift_template',
        userId: USER,
        argsHash: 'x',
        now: NOW,
      });
      expect(result).toMatchObject({ ok: false, code: 'PREVIEW_REQUIRED' });
    }
  });

  it('gives PREVIEW_REQUIRED for a bad token', () => {
    const bad = [
      'not base64 !!',
      encodePreviewTokenRaw('not json'),
      encodePreviewTokenRaw(JSON.stringify({ v: 2 })),
      encodePreviewTokenRaw(JSON.stringify([1, 2])),
    ];
    for (const token of bad) {
      const result = decodePreviewToken(token, {
        tool: 'create_shift_template',
        userId: USER,
        argsHash: 'x',
        now: NOW,
      });
      expect(result).toMatchObject({ ok: false, code: 'PREVIEW_REQUIRED' });
    }
  });

  it('gives PREVIEW_EXPIRED after exp', async () => {
    const p = await payload();
    const result = decodePreviewToken(encodePreviewToken(p), {
      tool: 'create_shift_template',
      userId: USER,
      argsHash: p.args_sha256,
      now: p.exp + 1,
    });
    expect(result).toMatchObject({ ok: false, code: 'PREVIEW_EXPIRED' });
  });

  it('gives PREVIEW_EXPIRED for another user', async () => {
    const p = await payload();
    const result = decodePreviewToken(encodePreviewToken(p), {
      tool: 'create_shift_template',
      userId: '22222222-2222-2222-2222-222222222222',
      argsHash: p.args_sha256,
      now: NOW,
    });
    expect(result).toMatchObject({ ok: false, code: 'PREVIEW_EXPIRED' });
  });

  it('gives PREVIEW_MISMATCH for changed args', async () => {
    const p = await payload();
    const changed = await canonicalArgsHash([normalized(['tue'])]);
    const result = decodePreviewToken(encodePreviewToken(p), {
      tool: 'create_shift_template',
      userId: USER,
      argsHash: changed,
      now: NOW,
    });
    expect(result).toMatchObject({ ok: false, code: 'PREVIEW_MISMATCH' });
  });

  it('rejects a token for another tool', async () => {
    const p = await payload({ tool: 'delete_shift_template' });
    const result = decodePreviewToken(encodePreviewToken(p), {
      tool: 'create_shift_template',
      userId: USER,
      argsHash: p.args_sha256,
      now: NOW,
    });
    expect(result).toMatchObject({ ok: false, code: 'PREVIEW_MISMATCH' });
  });
});

function encodePreviewTokenRaw(text: string): string {
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
