import { describe, expect, it } from 'vitest';

import {
  canonicalJson,
  checkPreviewToken,
  createdShiftId,
  makePreviewToken,
  readPreviewToken,
  type PreviewTokenInput,
} from '../../supabase/functions/_shared/mcpScheduleWritePreview.ts';

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const base: PreviewTokenInput = {
  restaurantId: 'r-1',
  tool: 'update_shift',
  shiftId: 's-1',
  updatedAt: '2026-11-28T10:00:00.123456+00:00',
  args: { start_time: '2026-11-29T09:00:00Z', end_time: '2026-11-29T17:00:00Z', position: 'Line Cook' },
  notify: true,
};

describe('canonicalJson', () => {
  it('sorts keys at every level and has no whitespace', () => {
    expect(canonicalJson({ b: 1, a: { d: [2, { y: 1, x: 2 }], c: null } })).toBe(
      '{"a":{"c":null,"d":[2,{"x":2,"y":1}]},"b":1}',
    );
  });

  it('gives the same string for objects with a different key order', () => {
    expect(canonicalJson({ a: 1, b: 2 })).toBe(canonicalJson({ b: 2, a: 1 }));
  });

  it('omits undefined object values', () => {
    expect(canonicalJson({ a: 1, b: undefined })).toBe('{"a":1}');
  });
});

describe('preview token', () => {
  it('round trips the raw updated_at and the hash', async () => {
    const token = await makePreviewToken(base);
    const read = readPreviewToken(token);
    expect(read).not.toBeNull();
    expect(read?.updatedAt).toBe(base.updatedAt);
    expect(read?.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(token.endsWith(`.${read?.hash}`)).toBe(true);
    expect(await checkPreviewToken(token, base)).toBe('ok');
  });

  it('accepts the same args in a different key order', async () => {
    const token = await makePreviewToken(base);
    const reordered = { ...base, args: { position: 'Line Cook', end_time: base.args.end_time, start_time: base.args.start_time } };
    expect(await checkPreviewToken(token, reordered)).toBe('ok');
  });

  it('gives mismatch when one arg changes', async () => {
    const token = await makePreviewToken(base);
    expect(await checkPreviewToken(token, { ...base, args: { ...base.args, position: 'Server' } })).toBe('mismatch');
  });

  it('gives mismatch when notify changes', async () => {
    const token = await makePreviewToken(base);
    expect(await checkPreviewToken(token, { ...base, notify: false })).toBe('mismatch');
  });

  it('gives mismatch when updated_at in the input differs from the token', async () => {
    const token = await makePreviewToken(base);
    expect(await checkPreviewToken(token, { ...base, updatedAt: '2026-11-28T10:00:01+00:00' })).toBe('mismatch');
  });

  it('gives mismatch when the restaurant, tool, or shift changes', async () => {
    const token = await makePreviewToken(base);
    expect(await checkPreviewToken(token, { ...base, restaurantId: 'r-2' })).toBe('mismatch');
    expect(await checkPreviewToken(token, { ...base, tool: 'delete_shift' })).toBe('mismatch');
    expect(await checkPreviewToken(token, { ...base, shiftId: 's-2' })).toBe('mismatch');
  });

  it('gives malformed for a bad base64 part', async () => {
    const token = await makePreviewToken(base);
    const hash = token.split('.')[1];
    expect(readPreviewToken(`!!!not-base64!!!.${hash}`)).toBeNull();
    expect(await checkPreviewToken(`!!!not-base64!!!.${hash}`, base)).toBe('malformed');
  });

  it('gives malformed for other bad tokens', async () => {
    const goodHead = (await makePreviewToken(base)).split('.')[0];
    const wrongVersion = Buffer.from(JSON.stringify({ v: 2, u: null })).toString('base64url');
    for (const bad of ['', 'abc', `${goodHead}.nothex`, `${goodHead}.${'a'.repeat(63)}`, `${wrongVersion}.${'a'.repeat(64)}`, `${goodHead}.${'a'.repeat(64)}.x`]) {
      expect(readPreviewToken(bad)).toBeNull();
      expect(await checkPreviewToken(bad, base)).toBe('malformed');
    }
  });

  it('carries a null updated_at for a create', async () => {
    const create: PreviewTokenInput = { ...base, tool: 'create_shift', shiftId: null, updatedAt: null };
    const token = await makePreviewToken(create);
    expect(readPreviewToken(token)?.updatedAt).toBeNull();
    expect(await checkPreviewToken(token, create)).toBe('ok');
  });
});

describe('createdShiftId', () => {
  it('gives a v4 UUID that is the same for the same token', async () => {
    const create: PreviewTokenInput = { ...base, tool: 'create_shift', shiftId: null, updatedAt: null };
    const token = await makePreviewToken(create);
    const id = createdShiftId(token);
    expect(id).toMatch(UUID_V4);
    expect(createdShiftId(token)).toBe(id);
    expect(createdShiftId(await makePreviewToken(create))).toBe(id);
  });

  it('gives a different id for different args', async () => {
    const a = await makePreviewToken({ ...base, tool: 'create_shift', shiftId: null, updatedAt: null });
    const b = await makePreviewToken({ ...base, tool: 'create_shift', shiftId: null, updatedAt: null, notify: false });
    expect(createdShiftId(a)).not.toBe(createdShiftId(b));
  });

  it('uses the first 16 bytes of the hash', async () => {
    const token = await makePreviewToken(base);
    const hash = readPreviewToken(token)!.hash;
    const id = createdShiftId(token).replace(/-/g, '');
    expect(id.slice(0, 12)).toBe(hash.slice(0, 12));
    expect(id.slice(13, 16)).toBe(hash.slice(13, 16));
    expect(id.slice(17, 32)).toBe(hash.slice(17, 32));
  });

  it('throws for a malformed token', () => {
    expect(() => createdShiftId('bad')).toThrow();
  });
});
