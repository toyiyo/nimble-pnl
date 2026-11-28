import { describe, expect, it } from 'vitest';

import {
  canonicalJson,
  checkPreviewToken,
  createdShiftId,
  makePreviewToken,
  notifyStatusFrom,
  notifyStatusWithoutCall,
  previewRecipients,
  readPreviewToken,
  resolveInputTime,
  sameInstant,
  showTime,
  toMicros,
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

describe('toMicros and sameInstant', () => {
  it('reads Z, +00:00, a space, and a T as the same instant', () => {
    expect(sameInstant('2026-11-28T15:00:00Z', '2026-11-28 15:00:00+00:00')).toBe(true);
    expect(sameInstant('2026-11-28T15:00:00+00', '2026-11-28T15:00:00.000Z')).toBe(true);
  });

  it('applies negative and half-hour offsets', () => {
    expect(sameInstant('2026-11-28T09:00:00-06:00', '2026-11-28T15:00:00Z')).toBe(true);
    expect(sameInstant('2026-11-28T20:30:00+05:30', '2026-11-28T15:00:00Z')).toBe(true);
  });

  it('keeps 0, 3, 5, and 6 fraction digits to the microsecond', () => {
    const base = toMicros('2026-11-28T15:00:00Z');
    expect(base).not.toBeNull();
    expect(toMicros('2026-11-28T15:00:00.123Z')).toBe((base as bigint) + 123000n);
    expect(toMicros('2026-11-28 15:00:00.12345+00')).toBe((base as bigint) + 123450n);
    expect(toMicros('2026-11-28 15:00:00.123456+00:00')).toBe((base as bigint) + 123456n);
  });

  it('tells two instants 1 microsecond apart', () => {
    expect(sameInstant('2026-11-28 15:00:00.123456+00', '2026-11-28 15:00:00.123457+00')).toBe(false);
    expect(sameInstant('2026-11-28 15:00:00.12345+00', '2026-11-28T15:00:00.123450Z')).toBe(true);
  });

  it('returns null or false for a bad value', () => {
    expect(toMicros('not a time')).toBeNull();
    expect(toMicros('2026-11-28T15:00:00')).toBeNull();
    expect(toMicros('2026-11-28T15:00:00.1234567Z')).toBeNull();
    expect(sameInstant('bad', 'bad')).toBe(false);
    expect(sameInstant(null, '2026-11-28T15:00:00Z')).toBe(false);
  });
});

describe('resolveInputTime', () => {
  it('keeps an ISO instant with Z or an offset', () => {
    expect(resolveInputTime('2026-11-28T15:00:00Z', 'America/Chicago')).toBe('2026-11-28T15:00:00.000Z');
    expect(resolveInputTime('2026-11-28T09:00:00-06:00', 'America/Chicago')).toBe('2026-11-28T15:00:00.000Z');
  });

  it('reads a wall clock in the restaurant zone on the DST start day', () => {
    // 2026-03-08: CST (-06:00) until 2 AM, then CDT (-05:00).
    expect(resolveInputTime('2026-03-08T01:00', 'America/Chicago')).toBe('2026-03-08T07:00:00.000Z');
    expect(resolveInputTime('2026-03-08T09:00', 'America/Chicago')).toBe('2026-03-08T14:00:00.000Z');
  });

  it('reads a wall clock in the restaurant zone on the DST end day', () => {
    // 2026-11-01: CDT (-05:00) until 2 AM, then CST (-06:00).
    expect(resolveInputTime('2026-11-01T00:30', 'America/Chicago')).toBe('2026-11-01T05:30:00.000Z');
    expect(resolveInputTime('2026-11-01T09:00', 'America/Chicago')).toBe('2026-11-01T15:00:00.000Z');
  });

  it('returns null for any other form', () => {
    expect(resolveInputTime('2026-11-28', 'America/Chicago')).toBeNull();
    expect(resolveInputTime('tomorrow at 9', 'America/Chicago')).toBeNull();
    expect(resolveInputTime('', 'America/Chicago')).toBeNull();
    expect(resolveInputTime(42, 'America/Chicago')).toBeNull();
    expect(resolveInputTime('2026-13-40T09:00', 'America/Chicago')).toBeNull();
  });
});

describe('showTime', () => {
  it('shows the Chicago date for a 7:00 PM shift that is past UTC midnight', () => {
    // 2026-11-28 7:00 PM CST is 2026-11-29 01:00 UTC.
    expect(showTime('2026-11-29T01:00:00Z', 'America/Chicago')).toEqual({
      utc: '2026-11-29T01:00:00.000Z',
      local: 'Sat Nov 28, 7:00 PM',
    });
  });

  it('accepts a Postgres timestamp', () => {
    expect(showTime('2026-11-29 01:00:00+00', 'UTC')).toEqual({
      utc: '2026-11-29T01:00:00.000Z',
      local: 'Sun Nov 29, 1:00 AM',
    });
  });
});

describe('previewRecipients (design D2 recipient table)', () => {
  it('published update, notify true, same assignee: one updated recipient', () => {
    expect(
      previewRecipients({ published: true, notify: true, op: 'update', beforeEmployeeId: 'e-1', afterEmployeeId: 'e-1' }),
    ).toEqual([{ employeeId: 'e-1', role: 'updated' }]);
  });

  it('published update, notify true, new assignee: old and new assignee', () => {
    expect(
      previewRecipients({ published: true, notify: true, op: 'update', beforeEmployeeId: 'e-1', afterEmployeeId: 'e-2' }),
    ).toEqual([
      { employeeId: 'e-1', role: 'removed' },
      { employeeId: 'e-2', role: 'assigned' },
    ]);
  });

  it('published update of an open shift: nobody', () => {
    expect(
      previewRecipients({ published: true, notify: true, op: 'update', beforeEmployeeId: null, afterEmployeeId: null }),
    ).toEqual([]);
  });

  it('published delete, notify true: the assignee', () => {
    expect(
      previewRecipients({ published: true, notify: true, op: 'delete', beforeEmployeeId: 'e-1', afterEmployeeId: null }),
    ).toEqual([{ employeeId: 'e-1', role: 'removed' }]);
  });

  it('published, notify false: nobody', () => {
    expect(
      previewRecipients({ published: true, notify: false, op: 'update', beforeEmployeeId: 'e-1', afterEmployeeId: 'e-2' }),
    ).toEqual([]);
    expect(
      previewRecipients({ published: true, notify: false, op: 'delete', beforeEmployeeId: 'e-1', afterEmployeeId: null }),
    ).toEqual([]);
  });

  it('draft, any notify: nobody', () => {
    for (const notify of [true, false]) {
      expect(
        previewRecipients({ published: false, notify, op: 'update', beforeEmployeeId: 'e-1', afterEmployeeId: 'e-2' }),
      ).toEqual([]);
      expect(
        previewRecipients({ published: false, notify, op: 'delete', beforeEmployeeId: 'e-1', afterEmployeeId: null }),
      ).toEqual([]);
    }
  });

  it('create_shift, any state: nobody', () => {
    for (const published of [true, false]) {
      for (const notify of [true, false]) {
        expect(
          previewRecipients({ published, notify, op: 'create', beforeEmployeeId: null, afterEmployeeId: 'e-1' }),
        ).toEqual([]);
      }
    }
  });
});

describe('notifyStatusFrom (design D2 status table)', () => {
  it('200 with sent > 0 and failed 0 gives sent', () => {
    expect(notifyStatusFrom({ httpStatus: 200, body: { sent: 2, failed: 0 } })).toBe('sent');
  });

  it('200 with sent > 0 and failed > 0 gives partial', () => {
    expect(notifyStatusFrom({ httpStatus: 200, body: { sent: 1, failed: 1 } })).toBe('partial');
  });

  it('200 with sent 0 and alreadyNotified gives already_sent', () => {
    expect(notifyStatusFrom({ httpStatus: 200, body: { sent: 0, alreadyNotified: true } })).toBe('already_sent');
  });

  it('200 with sent 0 and failed 0 gives none_needed', () => {
    expect(notifyStatusFrom({ httpStatus: 200, body: { sent: 0, failed: 0 } })).toBe('none_needed');
  });

  it.each([502, 403, 404, 409, 500])('HTTP %i gives failed', (httpStatus) => {
    expect(notifyStatusFrom({ httpStatus, body: { error: 'x' } })).toBe('failed');
  });

  it('a thrown error gives failed', () => {
    expect(notifyStatusFrom({ thrown: new Error('network') })).toBe('failed');
  });

  it('200 with sent 0 and failed > 0 gives failed', () => {
    expect(notifyStatusFrom({ httpStatus: 200, body: { sent: 0, failed: 2 } })).toBe('failed');
  });

  it('200 with a body that is not an object gives failed', () => {
    expect(notifyStatusFrom({ httpStatus: 200, body: null })).toBe('failed');
  });
});

describe('notifyStatusWithoutCall (design D2, no call row)', () => {
  it('published with notify false gives not_requested', () => {
    expect(notifyStatusWithoutCall({ published: true, notify: false })).toBe('not_requested');
  });

  it('a draft gives none_needed', () => {
    expect(notifyStatusWithoutCall({ published: false, notify: true })).toBe('none_needed');
    expect(notifyStatusWithoutCall({ published: false, notify: false })).toBe('none_needed');
  });

  it('published with notify true and no recipients gives none_needed', () => {
    expect(notifyStatusWithoutCall({ published: true, notify: true })).toBe('none_needed');
  });
});
