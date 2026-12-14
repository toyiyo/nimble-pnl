import { describe, expect, it } from 'vitest';

import {
  canonicalJson,
  checkPreviewToken,
  createdShiftId,
  newPreviewNonce,
  diffConflicts,
  hourLimitConflict,
  laborDelta,
  makePreviewToken,
  notifyStatusFrom,
  notifyStatusWithoutCall,
  previewRecipients,
  readPreviewToken,
  resolveInputTime,
  sameInstant,
  showTime,
  toMicros,
  warningsToConflicts,
  weeklyHours,
  type HourShift,
  type ShiftConflict,
  type PreviewTokenInput,
} from '../../supabase/functions/_shared/mcpScheduleWritePreview.ts';
import type { LaborEmployee } from '../../supabase/functions/_shared/labor/types.ts';
import { findShiftWarnings } from '../../supabase/functions/_shared/shiftWarnings.ts';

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

  it('gives mismatch when the time zone differs from the token', async () => {
    const token = await makePreviewToken({ ...base, tz: 'America/Chicago' });
    expect(await checkPreviewToken(token, { ...base, tz: 'America/Chicago' })).toBe('ok');
    expect(await checkPreviewToken(token, { ...base, tz: 'America/New_York' })).toBe('mismatch');
  });

  it('carries a null updated_at and the nonce for a create', async () => {
    const nonce = newPreviewNonce();
    const create: PreviewTokenInput = { ...base, tool: 'create_shift', shiftId: null, updatedAt: null, nonce };
    const token = await makePreviewToken(create);
    expect(readPreviewToken(token)?.updatedAt).toBeNull();
    expect(readPreviewToken(token)?.nonce).toBe(nonce);
    expect(await checkPreviewToken(token, create)).toBe('ok');
  });

  it('gives mismatch when the nonce differs from the token', async () => {
    const create: PreviewTokenInput = { ...base, tool: 'create_shift', shiftId: null, updatedAt: null, nonce: newPreviewNonce() };
    const token = await makePreviewToken(create);
    expect(await checkPreviewToken(token, { ...create, nonce: newPreviewNonce() })).toBe('mismatch');
    expect(await checkPreviewToken(token, { ...create, nonce: null })).toBe('mismatch');
  });

  it('gives a null nonce for a token without one, and rejects a bad nonce', async () => {
    expect(readPreviewToken(await makePreviewToken(base))?.nonce).toBeNull();
    const badHead = Buffer.from(JSON.stringify({ v: 1, u: null, n: 'xyz' })).toString('base64url');
    expect(readPreviewToken(`${badHead}.${'a'.repeat(64)}`)).toBeNull();
  });
});

describe('newPreviewNonce', () => {
  it('gives 32 hex characters and a new value each time', () => {
    const a = newPreviewNonce();
    expect(a).toMatch(/^[0-9a-f]{32}$/);
    expect(newPreviewNonce()).not.toBe(a);
  });
});

describe('createdShiftId', () => {
  it('gives a v4 UUID that is the same for the same token', async () => {
    const create: PreviewTokenInput = { ...base, tool: 'create_shift', shiftId: null, updatedAt: null, nonce: newPreviewNonce() };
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

  it('gives a different id for the same args with a new nonce', async () => {
    const create: PreviewTokenInput = { ...base, tool: 'create_shift', shiftId: null, updatedAt: null };
    const a = await makePreviewToken({ ...create, nonce: newPreviewNonce() });
    const b = await makePreviewToken({ ...create, nonce: newPreviewNonce() });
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

  it('returns null for an offset field out of range and keeps a valid one', () => {
    expect(toMicros('2026-12-01T09:00:00+00:75')).toBeNull();
    expect(toMicros('2026-12-01T09:00:00+24:00')).toBeNull();
    expect(toMicros('2026-12-01T09:00:00+05:30')).not.toBeNull();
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

  it('accepts an offset or Z with no seconds', () => {
    expect(resolveInputTime('2026-12-01T09:00-06:00', 'America/Chicago')).toBe('2026-12-01T15:00:00.000Z');
    expect(resolveInputTime('2026-12-01T15:00Z', 'America/Chicago')).toBe('2026-12-01T15:00:00.000Z');
    expect(resolveInputTime('2026-12-01T09:00+00:75', 'America/Chicago')).toBeNull();
  });

  it('refuses a time with more than millisecond precision', () => {
    expect(resolveInputTime('2026-12-01T15:00:00.000100Z', 'America/Chicago')).toBeNull();
    expect(resolveInputTime('2026-12-01T15:00:00.123000Z', 'America/Chicago')).toBe('2026-12-01T15:00:00.123Z');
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

  it('gives no_channel for a 200 that reached nobody because no employee has a channel', () => {
    expect(notifyStatusFrom({ httpStatus: 200, body: { sent: 0, failed: 0, noChannel: 2, nothingToSend: true } })).toBe('no_channel');
    expect(notifyStatusFrom({ httpStatus: 200, body: { sent: 0, failed: 0, noChannel: 0, nothingToSend: true } })).toBe('none_needed');
  });

  it('gives partial for a 502 that still sent to an employee, and failed for a 502 that sent nothing', () => {
    expect(notifyStatusFrom({ httpStatus: 502, body: { sent: 1, failed: 1 } })).toBe('partial');
    expect(notifyStatusFrom({ httpStatus: 502, body: { sent: 0, failed: 2 } })).toBe('failed');
    expect(notifyStatusFrom({ httpStatus: 409, body: { sent: 0, failed: 0, nothingToSend: true, unresolved: 1 } })).toBe('failed');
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

const EMP = 'emp-1';
const TZ = 'America/Chicago';

function hourShift(id: string, start: string, end: string, extra: Partial<HourShift> = {}): HourShift {
  return { id, employee_id: EMP, start_time: start, end_time: end, status: 'scheduled', break_duration: 0, ...extra };
}

describe('weeklyHours', () => {
  // Week of Monday 2026-11-23 in America/Chicago (UTC-6).
  it('sums hours minus breaks for the employee in the restaurant week', () => {
    const shifts = [
      hourShift('a', '2026-11-23T15:00:00Z', '2026-11-23T23:00:00Z', { break_duration: 30 }),
      hourShift('b', '2026-11-24T15:00:00Z', '2026-11-24T19:00:00Z'),
    ];
    expect(weeklyHours(shifts, EMP, '2026-11-23', TZ)).toBe(11.5);
  });

  it('skips cancelled shifts and shifts of other employees', () => {
    const shifts = [
      hourShift('a', '2026-11-23T15:00:00Z', '2026-11-23T23:00:00Z', { status: 'cancelled' }),
      hourShift('b', '2026-11-24T15:00:00Z', '2026-11-24T19:00:00Z', { employee_id: 'emp-2' }),
      hourShift('c', '2026-11-25T15:00:00Z', '2026-11-25T17:00:00Z'),
    ];
    expect(weeklyHours(shifts, EMP, '2026-11-23', TZ)).toBe(2);
  });

  it('gives 0 for an empty schedule', () => {
    expect(weeklyHours([], EMP, '2026-11-23', TZ)).toBe(0);
  });

  it('subtracts nothing for a null break', () => {
    const shifts = [hourShift('a', '2026-11-23T15:00:00Z', '2026-11-23T19:00:00Z', { break_duration: null })];
    expect(weeklyHours(shifts, EMP, '2026-11-23', TZ)).toBe(4);
  });

  it('counts no hours when the break is equal to or longer than the shift', () => {
    const shifts = [
      hourShift('a', '2026-11-23T15:00:00Z', '2026-11-23T16:00:00Z', { break_duration: 60 }),
      hourShift('b', '2026-11-24T15:00:00Z', '2026-11-24T16:00:00Z', { break_duration: 90 }),
    ];
    expect(weeklyHours(shifts, EMP, '2026-11-23', TZ)).toBe(0);
  });

  it('counts a shift by its local start day, not its UTC day', () => {
    // Sunday 2026-11-22 23:00 local is Monday 05:00 UTC: the week before.
    // Sunday 2026-11-29 20:00 local is Monday 02:00 UTC: this week.
    const shifts = [
      hourShift('a', '2026-11-23T05:00:00Z', '2026-11-23T07:00:00Z'),
      hourShift('b', '2026-11-30T02:00:00Z', '2026-11-30T05:00:00Z'),
    ];
    expect(weeklyHours(shifts, EMP, '2026-11-23', TZ)).toBe(3);
  });
});

describe('hourLimitConflict', () => {
  it('gives max_weekly_hours for an adult at 38h plus a 4h shift', () => {
    const c = hourLimitConflict({ employeeId: EMP, hours: 38 + 4, dob: '1990-01-01', weekStart: '2026-11-23' });
    expect(c).not.toBeNull();
    expect(c?.type).toBe('max_weekly_hours');
    expect(c?.employee_id).toBe(EMP);
    expect(c?.detail).toContain('40');
  });

  it('carries the week start', () => {
    const c = hourLimitConflict({ employeeId: EMP, hours: 42, dob: '1990-01-01', weekStart: '2026-11-23' });
    expect(c?.week_start).toBe('2026-11-23');
  });

  it('gives no conflict for an adult at 40h', () => {
    expect(hourLimitConflict({ employeeId: EMP, hours: 40, dob: '1990-01-01', weekStart: '2026-11-23' })).toBeNull();
  });

  it('uses the minor cap of 18h for an employee under 16', () => {
    const c = hourLimitConflict({ employeeId: EMP, hours: 20, dob: '2012-01-01', weekStart: '2026-11-23' });
    expect(c?.type).toBe('max_weekly_hours');
    expect(c?.detail).toContain('18');
    expect(hourLimitConflict({ employeeId: EMP, hours: 18, dob: '2012-01-01', weekStart: '2026-11-23' })).toBeNull();
  });

  it('uses the minor cap when the dob is masked and the view says minor', () => {
    const c = hourLimitConflict({ employeeId: EMP, hours: 19, dob: null, weekStart: '2026-11-23', viewSaysMinor: true });
    expect(c?.type).toBe('max_weekly_hours');
  });
});

describe('warningsToConflicts', () => {
  it('maps overlap to overlap and clopen to short_rest', () => {
    const shifts = [
      hourShift('a', '2026-11-23T15:00:00Z', '2026-11-23T20:00:00Z'),
      hourShift('b', '2026-11-23T19:00:00Z', '2026-11-23T23:00:00Z'),
      hourShift('c', '2026-11-24T04:00:00Z', '2026-11-24T08:00:00Z'),
    ];
    const conflicts = warningsToConflicts(findShiftWarnings(shifts), shifts);
    const types = conflicts.map((c) => `${c.shift_id}:${c.type}:${c.other_id}`).sort();
    expect(types).toEqual(['a:overlap:b', 'b:overlap:a', 'c:short_rest:b']);
    expect(conflicts.every((c) => c.employee_id === EMP)).toBe(true);
  });
});

describe('diffConflicts', () => {
  const base = [
    hourShift('a', '2026-11-23T15:00:00Z', '2026-11-23T20:00:00Z'),
    hourShift('b', '2026-11-23T19:00:00Z', '2026-11-23T23:00:00Z'),
  ];

  it('marks a shift that becomes an overlap as new', () => {
    const before = [base[0], hourShift('b', '2026-11-24T15:00:00Z', '2026-11-24T19:00:00Z')];
    const b = warningsToConflicts(findShiftWarnings(before), before);
    const a = warningsToConflicts(findShiftWarnings(base), base);
    const marked = diffConflicts(b, a);
    expect(marked).toHaveLength(2);
    expect(marked.every((c) => c.type === 'overlap' && c.new === true)).toBe(true);
  });

  it('marks an overlap that was there before as not new', () => {
    const after = [...base, hourShift('c', '2026-11-25T15:00:00Z', '2026-11-25T17:00:00Z')];
    const b = warningsToConflicts(findShiftWarnings(base), base);
    const a = warningsToConflicts(findShiftWarnings(after), after);
    const marked = diffConflicts(b, a);
    expect(marked).toHaveLength(2);
    expect(marked.every((c) => c.new === false)).toBe(true);
  });

  it('keys on type, employee and other id', () => {
    const before: ShiftConflict[] = [{ type: 'time_off', employee_id: EMP, other_id: null, shift_id: 'a', detail: 'x' }];
    const after: ShiftConflict[] = [
      { type: 'time_off', employee_id: EMP, other_id: null, shift_id: 'a', detail: 'x' },
      { type: 'availability', employee_id: EMP, other_id: null, shift_id: 'a', detail: 'y' },
    ];
    expect(diffConflicts(before, after).map((c) => c.new)).toEqual([false, true]);
  });
});

describe('diffConflicts identity', () => {
  it('marks a short rest before a different shift as new, with the same other id', () => {
    const before: ShiftConflict[] = [{ type: 'short_rest', employee_id: EMP, other_id: 'a', shift_id: 'b', detail: 'x' }];
    const after: ShiftConflict[] = [
      { type: 'short_rest', employee_id: EMP, other_id: 'a', shift_id: 'b', detail: 'x' },
      { type: 'short_rest', employee_id: EMP, other_id: 'a', shift_id: 'c', detail: 'y' },
    ];
    expect(diffConflicts(before, after).map((c) => c.new)).toEqual([false, true]);
  });

  it('marks a weekly warning in a different week as new', () => {
    const week = (weekStart: string) =>
      hourLimitConflict({ employeeId: EMP, hours: 42, dob: '1990-01-01', weekStart }) as ShiftConflict;
    const marked = diffConflicts([week('2026-11-23')], [week('2026-11-23'), week('2026-11-30')]);
    expect(marked.map((c) => c.new)).toEqual([false, true]);
  });
});

describe('laborDelta', () => {
  const tz = 'America/Chicago';
  const employee = {
    id: 'emp-1',
    restaurant_id: 'rest-1',
    name: 'Ana',
    position: 'Cook',
    status: 'active',
    is_active: true,
    compensation_type: 'hourly',
    hourly_rate: 1800,
  } as LaborEmployee;
  const before = {
    employee_id: 'emp-1',
    start_time: '2026-12-01T15:00:00.000Z',
    end_time: '2026-12-01T19:00:00.000Z',
    break_duration: 0,
  };
  const after = { ...before, end_time: '2026-12-01T21:00:00.000Z' };

  it('adds $36 to the day when a retime adds 2 hours at $18/h', () => {
    const result = laborDelta({
      shiftsBefore: [before],
      shiftsAfter: [after],
      employees: [employee],
      days: ['2026-12-01'],
      tz,
      projectedSalesByDay: new Map([['2026-12-01', 1000]]),
      targetPct: 25,
    });
    expect(result).toHaveLength(1);
    expect(result[0].date).toBe('2026-12-01');
    expect(result[0].before.cost).toBeCloseTo(72, 2);
    expect(result[0].after.cost).toBeCloseTo(108, 2);
    expect(result[0].after.cost - result[0].before.cost).toBeCloseTo(36, 2);
    expect(result[0].before.percent).toBeCloseTo(7.2, 5);
    expect(result[0].after.percent).toBeCloseTo(10.8, 5);
    expect(result[0].target_pct).toBe(25);
  });

  it('gives percent null for a day with no projected sales', () => {
    const result = laborDelta({
      shiftsBefore: [before],
      shiftsAfter: [after],
      employees: [employee],
      days: ['2026-12-01', '2026-12-02'],
      tz,
      projectedSalesByDay: new Map(),
      targetPct: 25,
    });
    expect(result.map((d) => d.date)).toEqual(['2026-12-01', '2026-12-02']);
    expect(result[0].before.percent).toBeNull();
    expect(result[0].after.percent).toBeNull();
    expect(result[1].after.cost).toBe(0);
  });
});
