import { describe, it, expect } from 'vitest';
import {
  parseDay,
  parseClock,
  parseWriteInput,
  exceptionLocalToUtc,
  exceptionWindowLocalToUtc,
  exceptionUtcToLocal,
  uiShows,
  shiftConflicts,
  shiftSegments,
  segmentReason,
  recurringTargetDates,
  overnightCarryEnds,
  fitReadToLimit,
  fitPreviewToLimit,
  READ_TEXT_LIMIT,
} from '../../supabase/functions/_shared/mcpAvailabilityTools';
import { localTimeToUtcTime } from '../../src/lib/availabilityTimeUtils';

const TZ = 'America/Chicago';

describe('parseDay', () => {
  it('accepts day names in any case', () => {
    expect(parseDay('sunday')).toBe(0);
    expect(parseDay('Friday')).toBe(5);
    expect(parseDay('SATURDAY')).toBe(6);
  });

  it('accepts the numbers 0 to 6 as a number or a string', () => {
    expect(parseDay(0)).toBe(0);
    expect(parseDay(6)).toBe(6);
    expect(parseDay('3')).toBe(3);
  });

  it('rejects other values', () => {
    expect(parseDay(7)).toBeNull();
    expect(parseDay(-1)).toBeNull();
    expect(parseDay(2.5)).toBeNull();
    expect(parseDay('fri')).toBeNull();
    expect(parseDay('')).toBeNull();
    expect(parseDay(undefined)).toBeNull();
  });
});

describe('parseClock', () => {
  it('accepts HH:MM from 00:00 to 23:59', () => {
    expect(parseClock('00:00')).toEqual({ ok: true, value: '00:00' });
    expect(parseClock('09:05')).toEqual({ ok: true, value: '09:05' });
    expect(parseClock('23:59')).toEqual({ ok: true, value: '23:59' });
  });

  it('rejects 24:00 and tells the user to use 00:00', () => {
    const r = parseClock('24:00');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toContain('use 00:00 for midnight');
  });

  it('rejects other formats', () => {
    for (const v of ['9:00', '12:60', '25:00', '12:00:00', 'noon', '', 1200, null]) {
      expect(parseClock(v).ok).toBe(false);
    }
  });
});

describe('parseWriteInput', () => {
  it('parses a recurring window', () => {
    expect(
      parseWriteInput({ day: 'friday', start: '10:00', end: '18:00', note: 'x' }, 'recurring'),
    ).toEqual({
      ok: true,
      value: { day_of_week: 5, available: true, start: '10:00', end: '18:00', note: 'x' },
    });
  });

  it('gives a closed recurring day the placeholder 00:00 to 23:59', () => {
    expect(parseWriteInput({ day: 1, unavailable: true }, 'recurring')).toEqual({
      ok: true,
      value: { day_of_week: 1, available: false, start: '00:00', end: '23:59', note: null },
    });
  });

  it('parses an exception window and a closed exception date', () => {
    expect(
      parseWriteInput({ date: '2027-03-14', start: '20:00', end: '00:00' }, 'exception'),
    ).toEqual({
      ok: true,
      value: { date: '2027-03-14', available: true, start: '20:00', end: '00:00', note: null },
    });
    expect(
      parseWriteInput({ date: '2027-03-14', unavailable: true }, 'exception'),
    ).toEqual({
      ok: true,
      value: { date: '2027-03-14', available: false, start: null, end: null, note: null },
    });
  });

  it('accepts an overnight window (end before start)', () => {
    const r = parseWriteInput({ day: 'monday', start: '22:00', end: '02:00' }, 'recurring');
    expect(r.ok).toBe(true);
  });

  it('rejects equal start and end', () => {
    const r = parseWriteInput({ day: 'monday', start: '10:00', end: '10:00' }, 'recurring');
    expect(r).toMatchObject({ ok: false, code: 'INVALID_ARGUMENTS' });
  });

  it('rejects 24:00', () => {
    const r = parseWriteInput({ day: 'monday', start: '10:00', end: '24:00' }, 'recurring');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toContain('use 00:00 for midnight');
  });

  it('rejects a missing time, a bad day, and a bad date', () => {
    expect(parseWriteInput({ day: 'monday', start: '10:00' }, 'recurring').ok).toBe(false);
    expect(parseWriteInput({ day: 'funday', start: '10:00', end: '11:00' }, 'recurring').ok).toBe(false);
    expect(parseWriteInput({ date: '2027-02-30', start: '10:00', end: '11:00' }, 'exception').ok).toBe(false);
    expect(parseWriteInput({ date: '03/14/2027', start: '10:00', end: '11:00' }, 'exception').ok).toBe(false);
  });

  it('rejects times together with unavailable: true', () => {
    const r = parseWriteInput({ day: 'monday', unavailable: true, start: '10:00', end: '11:00' }, 'recurring');
    expect(r.ok).toBe(false);
  });
});

// The UI calls localTimeToUtcTime with the exception date as a local Date.
function uiLocalToUtc(date: string, hhmm: string): string {
  const [y, m, d] = date.split('-').map(Number);
  return localTimeToUtcTime(hhmm, TZ, new Date(y, m - 1, d));
}

const DST_DATES = ['2027-03-13', '2027-03-14', '2027-03-15', '2027-11-06', '2027-11-07', '2027-11-08'];
const DST_TIMES = ['00:30', '01:30', '03:00', '12:00', '20:00', '23:30'];

// The UI value of an ambiguous time depends on the browser zone. Skip it.
const AMBIGUOUS = new Set(['2027-11-07 01:30']);
// The fall day has 25 hours. A 23:30 start stores the same clock as 00:30.
// A 00:30 to 00:00 window is 24.5 hours, so its end reads back as 01:00.
// The writer rejects both (read-back check).
const NO_READ_BACK = new Set(['2027-11-07 23:30', '2027-11-07 00:30']);

describe('exceptionLocalToUtc', () => {
  for (const date of DST_DATES) {
    for (const time of DST_TIMES) {
      if (!AMBIGUOUS.has(`${date} ${time}`)) {
        it(`is equal to localTimeToUtcTime for ${date} ${time}`, () => {
          const r = exceptionLocalToUtc(date, time, TZ);
          expect(r).toEqual({ ok: true, utc: uiLocalToUtc(date, time) });
        });
      }

      if (!NO_READ_BACK.has(`${date} ${time}`)) {
        it(`round-trips a window through the canonical reader for ${date} ${time}`, () => {
          const w = exceptionWindowLocalToUtc(date, time, '00:00', TZ);
          if (!w.ok) throw new Error(w.message);
          expect(exceptionUtcToLocal(date, w.start_utc, w.end_utc, TZ)).toEqual({
            ok: true,
            start: time,
            end: '00:00',
          });
        });
      }
    }
  }

  it('rejects a time in the spring gap and names the gap', () => {
    const r = exceptionLocalToUtc('2027-03-14', '02:30', TZ);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.code).toBe('INVALID_ARGUMENTS');
      expect(r.message).toContain('02:30');
      expect(r.message).toContain('2027-03-14');
    }
  });

  it('accepts the ambiguous fall time 01:30 and stores 06:30:00', () => {
    expect(exceptionLocalToUtc('2027-11-07', '01:30', TZ)).toEqual({ ok: true, utc: '06:30:00' });
    const back = exceptionUtcToLocal('2027-11-07', '06:30:00', '08:00:00', TZ);
    expect(back).toMatchObject({ ok: true, start: '01:30' });
  });
});

describe('exceptionWindowLocalToUtc', () => {
  it('rejects a 23:30 start on the fall change date and names the time change', () => {
    const r = exceptionWindowLocalToUtc('2027-11-07', '23:30', '23:45', TZ);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.code).toBe('INVALID_ARGUMENTS');
      expect(r.message).toContain('2027-11-07');
      expect(r.message).toContain('clocks change');
    }
  });

  it('accepts a 00:30 start on the fall change date and reads it back as 00:30', () => {
    const w = exceptionWindowLocalToUtc('2027-11-07', '00:30', '04:00', TZ);
    expect(w).toEqual({ ok: true, start_utc: '05:30:00', end_utc: '10:00:00' });
    if (w.ok) {
      expect(exceptionUtcToLocal('2027-11-07', w.start_utc, w.end_utc, TZ)).toEqual({
        ok: true,
        start: '00:30',
        end: '04:00',
      });
    }
  });

  it('round-trips every window that it accepts on the change dates', () => {
    const clocks: string[] = [];
    for (let h = 0; h < 24; h++) {
      for (const m of ['00', '30']) clocks.push(`${String(h).padStart(2, '0')}:${m}`);
    }
    let accepted = 0;
    for (const date of DST_DATES) {
      for (const start of clocks) {
        for (const end of clocks) {
          if (start === end) continue;
          const w = exceptionWindowLocalToUtc(date, start, end, TZ);
          if (!w.ok) continue;
          accepted++;
          expect(exceptionUtcToLocal(date, w.start_utc, w.end_utc, TZ)).toEqual({
            ok: true,
            start,
            end,
          });
        }
      }
    }
    expect(accepted).toBeGreaterThan(0);
  });

  it('rejects a fall window whose start and end give the same UTC clock', () => {
    // 2027-11-07 01:30 (first occurrence, 06:30Z) to 2027-11-08 00:30 CST (06:30Z).
    const r = exceptionWindowLocalToUtc('2027-11-07', '01:30', '00:30', TZ);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toMatch(/same stored time/);
  });

  it('anchors an end at 00:00 to the next date', () => {
    expect(exceptionWindowLocalToUtc('2027-03-14', '20:00', '00:00', TZ)).toEqual({
      ok: true,
      start_utc: '01:00:00',
      end_utc: '05:00:00',
    });
    expect(exceptionUtcToLocal('2027-03-14', '01:00:00', '05:00:00', TZ)).toEqual({
      ok: true,
      start: '20:00',
      end: '00:00',
    });
  });

  it('anchors an overnight end to the next date', () => {
    const w = exceptionWindowLocalToUtc('2027-11-06', '22:00', '03:00', TZ);
    expect(w).toEqual({ ok: true, start_utc: '03:00:00', end_utc: '09:00:00' });
    if (w.ok) {
      expect(exceptionUtcToLocal('2027-11-06', w.start_utc, w.end_utc, TZ)).toEqual({
        ok: true,
        start: '22:00',
        end: '03:00',
      });
    }
  });

  it('rejects an end in the gap of the next date', () => {
    const r = exceptionWindowLocalToUtc('2027-03-13', '22:00', '02:30', TZ);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toContain('2027-03-14');
  });

  it('round-trips a same-day window on each DST date', () => {
    for (const date of DST_DATES) {
      const w = exceptionWindowLocalToUtc(date, '12:00', '23:30', TZ);
      if (!w.ok) throw new Error('unexpected error');
      expect(exceptionUtcToLocal(date, w.start_utc, w.end_utc, TZ)).toEqual({
        ok: true,
        start: '12:00',
        end: '23:30',
      });
    }
  });
});

describe('exceptionUtcToLocal', () => {
  it('reads an evening exception on the spring change date correctly', () => {
    expect(exceptionUtcToLocal('2027-03-14', '01:00:00', '04:00:00', TZ)).toEqual({
      ok: true,
      start: '20:00',
      end: '23:00',
    });
  });

  it('reports a data problem for a bad clock value', () => {
    expect(exceptionUtcToLocal('2027-03-14', 'bad', '04:00:00', TZ).ok).toBe(false);
  });
});

describe('uiShows', () => {
  it('shows the UI value with the exception date as the anchor', () => {
    expect(uiShows('2027-03-14', '01:00:00', TZ)).toBe('19:00');
    expect(uiShows('2027-11-07', '02:00:00', TZ)).toBe('21:00');
    expect(uiShows('2027-03-20', '01:00:00', TZ)).toBe('20:00');
  });

  it('differs from the canonical reader at 20:00 on both change dates (display_mismatch)', () => {
    for (const date of ['2027-03-14', '2027-11-07']) {
      const w = exceptionLocalToUtc(date, '20:00', TZ);
      if (!w.ok) throw new Error('unexpected gap');
      const canonical = exceptionUtcToLocal(date, w.utc, '12:00:00', TZ);
      expect(canonical).toMatchObject({ ok: true, start: '20:00' });
      expect(uiShows(date, w.utc, TZ)).not.toBe('20:00');
    }
  });

  it('agrees with the canonical reader on a normal date', () => {
    const w = exceptionLocalToUtc('2027-03-20', '20:00', TZ);
    if (!w.ok) throw new Error('unexpected gap');
    expect(uiShows('2027-03-20', w.utc, TZ)).toBe('20:00');
  });
});

describe('shiftConflicts', () => {
  // 2026-12-04 is a Friday. Chicago is UTC-6 in December.
  const shift = (id: string, start: string, end: string) => ({
    id,
    start_time: start,
    end_time: end,
    position: 'Server',
    status: 'published',
  });
  const FRI = 5;
  const SAT = 6;
  type Rows = Record<number, { available: boolean; start: string | null; end: string | null }[]>;
  const model = (recurring: Rows, exceptions: Record<string, { available: boolean; start: string | null; end: string | null }> = {}) => ({
    recurring: new Map(Object.entries(recurring).map(([k, v]) => [Number(k), v])),
    exceptions: new Map(Object.entries(exceptions)),
  });
  const win = (start: string, end: string) => ({ available: true, start, end });
  const closed = { available: false, start: null, end: null };
  const onFriday = (s: { date: string }) => s.date === '2026-12-04';
  const check = (shifts: ReturnType<typeof shift>[], rows: Rows, touches = onFriday) =>
    shiftConflicts(shifts, TZ, model(rows), touches);

  it('returns no conflict for a shift inside the window', () => {
    const shifts = [shift('a', '2026-12-04T16:00:00Z', '2026-12-05T00:00:00Z')];
    expect(check(shifts, { [FRI]: [win('10:00', '18:00')] })).toEqual([]);
  });

  it('flags a shift that ends after the window', () => {
    const shifts = [shift('b', '2026-12-04T23:00:00Z', '2026-12-05T05:00:00Z')];
    expect(check(shifts, { [FRI]: [win('10:00', '18:00')] })).toEqual([
      {
        shift_id: 'b',
        date: '2026-12-04',
        start: '17:00',
        end: '23:00',
        position: 'Server',
        status: 'published',
        reason: 'ends after 18:00',
      },
    ]);
  });

  it('flags a shift that starts before the window', () => {
    const shifts = [shift('c', '2026-12-04T14:00:00Z', '2026-12-04T20:00:00Z')];
    const out = check(shifts, { [FRI]: [win('10:00', '18:00')] });
    expect(out.map((c) => [c.shift_id, c.start, c.reason])).toEqual([['c', '08:00', 'starts before 10:00']]);
  });

  it('accepts a shift inside an overnight window that ends on the next day', () => {
    // Local 2026-12-04 20:00 to 2026-12-05 01:30. The Saturday part uses the Friday carry.
    const shifts = [shift('d', '2026-12-05T02:00:00Z', '2026-12-05T07:30:00Z')];
    expect(check(shifts, { [FRI]: [win('18:00', '02:00')] })).toEqual([]);
  });

  it('flags a shift that runs past the end of an overnight window', () => {
    // Local 2026-12-04 22:00 to 2026-12-05 03:00.
    const shifts = [shift('e', '2026-12-05T04:00:00Z', '2026-12-05T09:00:00Z')];
    const out = check(shifts, { [FRI]: [win('18:00', '02:00')] });
    expect(out.map((c) => [c.shift_id, c.reason])).toEqual([['e', 'ends after 02:00 (on 2026-12-05)']]);
  });

  it('treats a 00:00 end as midnight at the end of the day', () => {
    // Local 2026-12-04 16:00 to 2026-12-05 00:00: no Saturday part.
    const ok = [shift('f', '2026-12-04T22:00:00Z', '2026-12-05T06:00:00Z')];
    expect(check(ok, { [FRI]: [win('10:00', '00:00')], [SAT]: [closed] })).toEqual([]);
    // Local 2026-12-04 18:00 to 2026-12-05 00:30. The Saturday part fails on a closed Saturday.
    const late = [shift('g', '2026-12-05T00:00:00Z', '2026-12-05T06:30:00Z')];
    const out = check(late, { [FRI]: [win('10:00', '00:00')], [SAT]: [closed] });
    expect(out.map((c) => [c.shift_id, c.reason])).toEqual([['g', 'unavailable on this day (on 2026-12-05)']]);
    // A Saturday with no rows has no conflict (the RPC rule).
    expect(check(late, { [FRI]: [win('10:00', '00:00')] })).toEqual([]);
  });

  it('flags every shift on a closed day', () => {
    const shifts = [
      shift('h', '2026-12-04T16:00:00Z', '2026-12-04T20:00:00Z'),
      shift('i', '2026-12-04T22:00:00Z', '2026-12-05T02:00:00Z'),
    ];
    const out = check(shifts, { [FRI]: [closed] });
    expect(out.map((c) => [c.shift_id, c.reason])).toEqual([
      ['h', 'unavailable on this day'],
      ['i', 'unavailable on this day'],
    ]);
  });

  it('accepts an early shift inside the overnight window of the previous day', () => {
    // Local 2026-12-05 01:00 to 02:30. Friday 20:00-03:00 covers it (RPC step 3c).
    const onSaturday = (s: { date: string }) => s.date === '2026-12-05';
    const shifts = [shift('k', '2026-12-05T07:00:00Z', '2026-12-05T08:30:00Z')];
    const sat = { [SAT]: [win('10:00', '18:00')] };
    expect(check(shifts, sat, onSaturday).map((c) => c.reason)).toEqual(['starts before 10:00']);
    expect(check(shifts, { ...sat, [FRI]: [win('20:00', '03:00')] }, onSaturday)).toEqual([]);
    // The carry covers a closed Saturday too.
    expect(check(shifts, { [SAT]: [closed], [FRI]: [win('20:00', '03:00')] }, onSaturday)).toEqual([]);
    // A shift that runs past the carry end is still a conflict.
    const late = [shift('l', '2026-12-05T07:00:00Z', '2026-12-05T10:00:00Z')];
    expect(check(late, { ...sat, [FRI]: [win('20:00', '03:00')] }, onSaturday).map((c) => c.shift_id)).toEqual(['l']);
  });

  it('uses the local start date of the shift', () => {
    // Local 2026-12-04 21:00, which is 2026-12-05 in UTC.
    const shifts = [shift('j', '2026-12-05T03:00:00Z', '2026-12-05T05:00:00Z')];
    const out = check(shifts, { [FRI]: [closed] });
    expect(out[0].date).toBe('2026-12-04');
  });

  it('skips a shift with no part on a target date', () => {
    const shifts = [shift('m', '2026-12-05T16:00:00Z', '2026-12-05T20:00:00Z')];
    expect(check(shifts, { [SAT]: [closed] })).toEqual([]);
  });

  it('checks an exception date with the exception, not the weekday rows', () => {
    // Local 2026-12-04 17:00 to 23:00. The Friday row is closed, the exception is open.
    const shifts = [shift('n', '2026-12-04T23:00:00Z', '2026-12-05T05:00:00Z')];
    const m = model({ [FRI]: [closed] }, { '2026-12-04': win('16:00', '23:30') });
    expect(shiftConflicts(shifts, TZ, m, onFriday)).toEqual([]);
    const shut = model({ [FRI]: [win('10:00', '23:30')] }, { '2026-12-04': closed });
    expect(shiftConflicts(shifts, TZ, shut, onFriday).map((c) => c.reason)).toEqual(['unavailable on this day']);
  });
});

describe('shiftSegments', () => {
  const shift = (start: string, end: string) => ({ id: 's', start_time: start, end_time: end, position: null, status: null });

  it('splits a shift at local midnight', () => {
    // Local 2026-12-04 22:00 to 2026-12-05 01:00.
    expect(shiftSegments(shift('2026-12-05T04:00:00Z', '2026-12-05T07:00:00Z'), TZ)).toEqual([
      { date: '2026-12-04', start: '2026-12-04 22:00', end: '2026-12-05 00:00' },
      { date: '2026-12-05', start: '2026-12-05 00:00', end: '2026-12-05 01:00' },
    ]);
  });

  it('gives no part on the end date for a 00:00 end', () => {
    expect(shiftSegments(shift('2026-12-04T22:00:00Z', '2026-12-05T06:00:00Z'), TZ)).toEqual([
      { date: '2026-12-04', start: '2026-12-04 16:00', end: '2026-12-05 00:00' },
    ]);
  });

  it('splits at local midnight on the fall change date 2027-11-07 in America/Chicago', () => {
    // Local 2027-11-06 22:00 CDT (03:00Z) to 2027-11-07 03:00 CST (09:00Z).
    expect(shiftSegments(shift('2027-11-07T03:00:00Z', '2027-11-07T09:00:00Z'), TZ)).toEqual([
      { date: '2027-11-06', start: '2027-11-06 22:00', end: '2027-11-07 00:00' },
      { date: '2027-11-07', start: '2027-11-07 00:00', end: '2027-11-07 03:00' },
    ]);
  });
});

describe('segmentReason', () => {
  it('has no conflict on a weekday with no rows and no carry', () => {
    const m = { recurring: new Map(), exceptions: new Map() };
    expect(segmentReason({ date: '2026-12-05', start: '2026-12-05 00:00', end: '2026-12-05 01:00' }, m)).toBeNull();
  });

  it('names the latest carry end when only a carry exists and it is too short', () => {
    const m = {
      recurring: new Map([[5, [{ available: true, start: '20:00', end: '02:00' }, { available: true, start: '21:00', end: '03:00' }]]]),
      exceptions: new Map(),
    };
    expect(segmentReason({ date: '2026-12-05', start: '2026-12-05 00:00', end: '2026-12-05 04:00' }, m)).toBe('ends after 03:00');
  });
});

describe('recurringTargetDates', () => {
  it('returns the 4 dates on that weekday in the next 28 days', () => {
    // 2026-11-28 is a Saturday. Friday is 5.
    expect(recurringTargetDates('2026-11-28', 5, [])).toEqual({
      dates: ['2026-12-04', '2026-12-11', '2026-12-18', '2026-12-25'],
      skipped_dates: [],
    });
  });

  it('includes today when today is on that weekday', () => {
    expect(recurringTargetDates('2026-11-28', 6, []).dates).toEqual([
      '2026-11-28',
      '2026-12-05',
      '2026-12-12',
      '2026-12-19',
    ]);
  });

  it('covers 29 days when the caller asks for the W+1 range', () => {
    // 2026-11-28 is a Saturday. Today + 28 is the Saturday 2026-12-26.
    expect(recurringTargetDates('2026-11-28', 6, [], 29).dates).toContain('2026-12-26');
    expect(recurringTargetDates('2026-11-28', 6, []).dates).not.toContain('2026-12-26');
  });

  it('moves an exception date into skipped_dates', () => {
    expect(recurringTargetDates('2026-11-28', 5, ['2026-12-11', '2026-12-12'])).toEqual({
      dates: ['2026-12-04', '2026-12-18', '2026-12-25'],
      skipped_dates: [{ date: '2026-12-11', reason: 'exception on this date has priority' }],
    });
  });
});

describe('parseWriteInput null fields', () => {
  it('treats null start and end as not sent for unavailable: true', () => {
    const r = parseWriteInput({ day: 'friday', unavailable: true, start: null, end: null }, 'recurring');
    expect(r.ok).toBe(true);
  });
});

describe('overnightCarryEnds', () => {
  it('keeps only overnight windows that end after midnight', () => {
    expect(overnightCarryEnds([
      { start_time_local: '20:00:00', end_time_local: '03:00:00' },
      { start_time_local: '16:00:00', end_time_local: '00:00:00' },
      { start_time_local: '10:00:00', end_time_local: '18:00:00' },
      { start_time_local: null, end_time_local: null },
    ])).toEqual(['03:00']);
  });
});

describe('fitReadToLimit', () => {
  it('returns the data unchanged under the limit', () => {
    const data = { recurring: [1, 2], exceptions: [3], truncated: false };
    expect(fitReadToLimit(data, 10_000)).toBe(data);
  });

  it('cuts the lists, keeps valid JSON, and sets truncated', () => {
    const row = { note: 'x'.repeat(100) };
    const data = {
      recurring: Array.from({ length: 50 }, () => row),
      exceptions: Array.from({ length: 50 }, () => row),
      truncated: false,
    };
    const out = fitReadToLimit(data, 3000);
    expect(JSON.stringify(out).length).toBeLessThan(3000);
    expect(out.truncated).toBe(true);
    expect(out.omitted_rows?.exceptions).toBe(50);
    expect(out.recurring.length).toBeGreaterThan(0);
  });

  it('keeps the largest row count that fits, with omitted_rows in the size', () => {
    const row = { note: 'x'.repeat(100) };
    const data = {
      recurring: [] as unknown[],
      exceptions: Array.from({ length: 100 }, () => row),
      truncated: false,
    };
    const limit = JSON.stringify(data).length - 50;
    const out = fitReadToLimit(data, limit);
    expect(JSON.stringify(out).length).toBeLessThan(limit);
    expect(out.exceptions).toHaveLength(99);
    expect(out.omitted_rows).toEqual({ recurring: 0, exceptions: 1 });
  });

  it('counts the rows that the cap cut in omitted_rows', () => {
    const data = { recurring: [1], exceptions: [2], truncated: true };
    const out = fitReadToLimit(data, 10_000, { recurring: 3, exceptions: 0 });
    expect(out.recurring).toEqual([1]);
    expect(out.omitted_rows).toEqual({ recurring: 3, exceptions: 0 });
  });
});

describe('fitPreviewToLimit', () => {
  const preview = (over: Record<string, unknown> = {}) => ({
    action: 'update_availability',
    preview: true,
    change: {
      employee: 'Ana',
      day: 'friday',
      before: [{ day: 'friday', note: 'short' }],
      after: { available: true, start: '10:00', end: '18:00', note: null as string | null },
    },
    tz: 'America/Chicago',
    conflicting_shifts: [] as unknown[],
    skipped_dates: [] as unknown[],
    preview_token: 'tok-1',
    message: 'Confirm with confirmed: true and the same preview_token.',
    ...over,
  });

  it('returns the data unchanged under the limit', () => {
    const data = preview();
    expect(fitPreviewToLimit(data, 10_000)).toBe(data);
  });

  it('shortens a long stored note and keeps the token', () => {
    const data = preview();
    data.change.before = [{ day: 'friday', note: 'n'.repeat(40_000) }];
    const out = fitPreviewToLimit(data, 38_000);
    const text = JSON.stringify(out);
    expect(text.length).toBeLessThan(38_000);
    expect(JSON.parse(text).preview_token).toBe('tok-1');
    expect(Object.keys(out)[0]).toBe('preview_token');
    expect(out.preview_truncated).toBe(true);
    expect(out.omitted_preview_details).toMatchObject({ notes_shortened: 1, conflicting_shifts: 0 });
    expect((out.change.before[0].note as string).length).toBeLessThan(1000);
  });

  it('shortens a long new note', () => {
    const data = preview();
    data.change.after.note = 'a'.repeat(40_000);
    const out = fitPreviewToLimit(data, 38_000);
    expect(JSON.stringify(out).length).toBeLessThan(38_000);
    expect(out.omitted_preview_details?.notes_shortened).toBe(1);
  });

  it('cuts the conflict list to the largest count that fits and counts the cut', () => {
    const shift = { shift_id: 's', reason: 'r'.repeat(200) };
    const data = preview({ conflicting_shifts: Array.from({ length: 300 }, () => shift) });
    const out = fitPreviewToLimit(data, 20_000);
    expect(JSON.stringify(out).length).toBeLessThan(20_000);
    expect(out.preview_token).toBe('tok-1');
    expect(out.conflicting_shifts.length).toBeGreaterThan(0);
    expect(out.conflicting_shifts.length + (out.omitted_preview_details?.conflicting_shifts ?? 0)).toBe(300);
  });

  it('works for a preview with no skipped_dates field', () => {
    const shift = { shift_id: 's', reason: 'r'.repeat(200) };
    const data = preview({ conflicting_shifts: Array.from({ length: 300 }, () => shift) });
    delete (data as Record<string, unknown>).skipped_dates;
    const out = fitPreviewToLimit(data, 20_000);
    expect('skipped_dates' in out).toBe(false);
    expect(JSON.stringify(out).length).toBeLessThan(20_000);
  });
});

describe('READ_TEXT_LIMIT', () => {
  it('stays 2000 under MAX_TOOL_TEXT_CHARS', async () => {
    const { MAX_TOOL_TEXT_CHARS } = await import('../../supabase/functions/_shared/mcpHandler');
    expect(READ_TEXT_LIMIT).toBe(MAX_TOOL_TEXT_CHARS - 2000);
  });
});
