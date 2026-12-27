// The SQL rules (punch_reminder_due) and matchShifts must give the same
// answers for the cases that both cover (design section 4). Both tests read
// one case table.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect } from 'vitest';
import {
  ATTENDANCE_RULES,
  buildActualShifts,
  matchShifts,
  type ScheduledShift,
} from '../../supabase/functions/_shared/mcpAttendanceReports';
import type { LaborTimePunch } from '../../supabase/functions/_shared/labor/types';

interface Window {
  start: string;
  end: string;
}

interface Case {
  name: string;
  shift: Window;
  next_shift?: Window;
  punches: Array<{ type: LaborTimePunch['punch_type']; at: string }>;
  now: string;
  no_show: boolean;
  missing_clock_out: boolean;
}

const sql = readFileSync(resolve(__dirname, '../../supabase/tests/79_punch_reminder_rules.test.sql'), 'utf8');
const block = /\$cases\$\s*(\[[\s\S]*?\])\s*\$cases\$/.exec(sql);
const cases: Case[] = block ? JSON.parse(block[1]) : [];

const EMPLOYEE = { id: 'emp-1', name: 'Test Person' };

const scheduled = (id: string, w: Window): ScheduledShift => ({
  id,
  employee_id: EMPLOYEE.id,
  start: new Date(w.start),
  end: new Date(w.end),
  published: true,
});

describe('the shared punch reminder cases', () => {
  it('reads the case table', () => {
    expect(cases.length).toBeGreaterThanOrEqual(5);
  });

  it.each(cases)('$name', (c) => {
    const now = new Date(c.now);
    const punches: LaborTimePunch[] = c.punches.map((p, i) => ({
      id: `punch-${i}`,
      restaurant_id: 'rest-1',
      employee_id: EMPLOYEE.id,
      punch_type: p.type,
      punch_time: p.at,
      created_at: p.at,
      updated_at: p.at,
    }));
    const shifts = [scheduled('shift', c.shift)];
    if (c.next_shift) shifts.push(scheduled('next', c.next_shift));
    const bounds = { start: new Date('2026-07-15T00:00:00Z'), end: new Date('2026-07-16T00:00:00Z') };
    const actual = buildActualShifts([EMPLOYEE], punches, bounds, 'UTC', now);

    const pair = matchShifts(shifts, actual).pairs.find((p) => p.shift.id === 'shift')!;

    const lateAt = pair.shift.start.getTime() + ATTENDANCE_RULES.lateInMinutes * 60_000;
    expect(pair.actual === null && now.getTime() > lateAt).toBe(c.no_show);
    // A clock-out reminder is due only after the shift end.
    const noClockOut = Boolean(pair.actual && (pair.actual.open || pair.actual.missing_clock_out));
    expect(pair.checkOut && noClockOut && now > pair.shift.end).toBe(c.missing_clock_out);
  });
});
