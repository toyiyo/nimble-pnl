import { describe, it, expect, afterEach } from 'vitest';
import {
  buildCreatePreview,
  buildUpdatePreview,
  buildDeletePreview,
  type NormalizedTemplate,
  type MergedTemplate,
  type TemplateRow,
  type TemplateImpact,
} from '../../supabase/functions/_shared/mcpShiftTemplateTools.ts';

const TZ = 'America/New_York';
// A host zone that differs from TZ. A formatter that uses the host zone then gives other times.
const HOST_TZ = 'Asia/Tokyo';

/** The UTC offset in minutes of `zone` at `iso`, from Intl. */
function offsetMinutes(iso: string, zone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'longOffset' }).formatToParts(new Date(iso));
  const name = parts.find((p) => p.type === 'timeZoneName')?.value ?? 'GMT';
  const match = /GMT([+-])(\d{2}):(\d{2})/.exec(name);
  if (!match) return 0;
  const minutes = Number(match[2]) * 60 + Number(match[3]);
  return match[1] === '-' ? -minutes : minutes;
}
const ID = '22222222-2222-2222-2222-222222222222';

function normalized(over: Partial<NormalizedTemplate> = {}): NormalizedTemplate {
  return {
    name: 'Lunch Server',
    position: 'Server',
    area: 'Front',
    days: [1, 2, 3, 4, 5],
    start_time: '11:00',
    end_time: '15:00',
    break_duration: 0,
    capacity: 2,
    overnight: false,
    ...over,
  };
}

function current(over: Partial<TemplateRow> = {}): TemplateRow {
  return {
    id: ID,
    name: 'Lunch Server',
    position: 'Server',
    area: 'Front',
    days: [1, 2, 3, 4, 5],
    start_time: '11:00:00',
    end_time: '15:00:00',
    break_duration: 0,
    capacity: 2,
    is_active: true,
    updated_at: '2026-11-28 10:00:00.123456+00',
    ...over,
  };
}

function merged(over: Partial<MergedTemplate> = {}): MergedTemplate {
  return { ...normalized(), is_active: true, ...over };
}

function impact(over: Partial<TemplateImpact> = {}): TemplateImpact {
  return {
    template_id: ID,
    updated_at_text: '2026-11-28 10:00:00.123456+00',
    shifts_hash: 'a',
    claims_hash: 'b',
    linked_shifts: 0,
    future_linked_shifts: 0,
    published_linked_shifts: 0,
    claims_pending: 0,
    claims_approved: 0,
    claims_rejected: 0,
    claims_cancelled: 0,
    ...over,
  };
}

describe('buildCreatePreview', () => {
  it('gives the rows with day names, tz, and a summary', () => {
    const preview = buildCreatePreview(
      [normalized(), normalized({ position: 'Cook', days: [6, 0], capacity: 3 })],
      TZ,
    );
    expect(preview.tz).toBe(TZ);
    expect(preview.templates).toHaveLength(2);
    expect(preview.templates[0]).toMatchObject({
      name: 'Lunch Server',
      position: 'Server',
      days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'],
      start_time: '11:00',
      end_time: '15:00',
      break_minutes: 0,
      staff_needed: 2,
      overnight: false,
    });
    expect(preview.templates[1].days).toEqual(['Sun', 'Sat']);
    // 5*2 + 2*3 = 16
    expect(preview.summary).toBe('2 slots, 16 staff spots per week');
  });

  it('uses the singular word for one slot and one spot', () => {
    const preview = buildCreatePreview([normalized({ days: [1], capacity: 1 })], TZ);
    expect(preview.summary).toBe('1 slot, 1 staff spot per week');
  });
});

describe('buildUpdatePreview', () => {
  it('shows before and after only for the changed fields', () => {
    const preview = buildUpdatePreview(
      [{ current: current(), merged: merged({ name: 'Lunch Lead', break_duration: 30 }) }],
      TZ,
    );
    const row = preview.templates[0];
    expect(row.template_id).toBe(ID);
    expect(row.changes).toEqual({
      name: { before: 'Lunch Server', after: 'Lunch Lead' },
      break_minutes: { before: 0, after: 30 },
    });
    expect(row.linked_shifts).toBeUndefined();
    expect(row.open_spots).toBeUndefined();
  });

  it('treats "HH:MM:SS" and "HH:MM" as the same time', () => {
    const preview = buildUpdatePreview([{ current: current(), merged: merged() }], TZ);
    expect(preview.templates[0].changes).toEqual({});
  });

  it('shows a change from a stored time with seconds to the same minute', () => {
    const preview = buildUpdatePreview(
      [{ current: current({ start_time: '11:00:30' }), merged: merged({ start_time: '11:00' }) }],
      TZ,
    );
    expect(preview.templates[0].changes).toEqual({ start_time: { before: '11:00:30', after: '11:00' } });
  });

  describe('under a host zone that differs from the restaurant zone', () => {
    const originalTz = process.env.TZ;
    afterEach(() => {
      if (originalTz === undefined) delete process.env.TZ;
      else process.env.TZ = originalTz;
    });

    it('lists linked shifts in local time when the hours change', () => {
      process.env.TZ = HOST_TZ;
      for (const instant of ['2026-12-01T16:00:00Z', '2026-12-02T03:30:00Z']) {
        // getTimezoneOffset is minutes behind UTC, so negate it.
        const hostOffset = -new Date(instant).getTimezoneOffset();
        expect(hostOffset).toBe(offsetMinutes(instant, HOST_TZ));
        expect(hostOffset).not.toBe(offsetMinutes(instant, TZ));
      }
      const preview = buildUpdatePreview(
        [
          {
            current: current(),
            merged: merged({ start_time: '10:00' }),
            linkedShifts: {
              count: 12,
              samples: [
                {
                  start_time: '2026-12-01T16:00:00Z',
                  end_time: '2026-12-01T20:00:00Z',
                  employee_name: 'Ana Ruiz',
                  is_published: true,
                },
                {
                  start_time: '2026-12-02T03:30:00Z',
                  end_time: '2026-12-02T06:00:00Z',
                  employee_name: null,
                  is_published: false,
                },
              ],
            },
          },
        ],
        TZ,
      );
      const row = preview.templates[0];
      expect(row.changes.start_time).toEqual({ before: '11:00', after: '10:00' });
      expect(row.linked_shifts?.count).toBe(12);
      expect(row.linked_shifts?.samples).toEqual([
        { date: '2026-12-01', start: '11:00', end: '15:00', employee_name: 'Ana Ruiz', published: true },
        { date: '2026-12-01', start: '22:30', end: '01:00', employee_name: null, published: false },
      ]);
      const notes = row.linked_shifts?.notes.join(' ') ?? '';
      expect(notes).toContain('keep their current hours');
      expect(notes).toContain('drifted');
      expect(notes).toContain('planner edit dialog');
    });
  });

  it('caps the samples at 10', () => {
    const samples = Array.from({ length: 15 }, (_, i) => ({
      start_time: `2026-12-${String(i + 1).padStart(2, '0')}T16:00:00Z`,
      end_time: `2026-12-${String(i + 1).padStart(2, '0')}T20:00:00Z`,
      employee_name: 'Ana',
      is_published: false,
    }));
    const preview = buildUpdatePreview(
      [{ current: current(), merged: merged({ days: [1, 2] }), linkedShifts: { count: 15, samples } }],
      TZ,
    );
    expect(preview.templates[0].linked_shifts?.samples).toHaveLength(10);
  });

  it('does not list linked shifts when the hours and days stay the same', () => {
    const preview = buildUpdatePreview(
      [
        {
          current: current(),
          merged: merged({ name: 'X' }),
          linkedShifts: { count: 3, samples: [] },
        },
      ],
      TZ,
    );
    expect(preview.templates[0].linked_shifts).toBeUndefined();
  });

  it('shows the open spots and labels the staff_needed change as a capacity change', () => {
    const preview = buildUpdatePreview(
      [{ current: current(), merged: merged({ capacity: 4 }), openSpots: 7 }],
      TZ,
    );
    expect(preview.templates[0].changes.staff_needed).toEqual({ before: 2, after: 4 });
    expect(preview.templates[0].open_spots).toEqual({
      upcoming_open_spots_28_days: 7,
      capacity_change_per_slot_day: 2,
      text:
        'The template has 7 open spots in the next 28 days. ' +
        'The capacity of each slot day changes by +2 staff spots. ' +
        'This is not the open-spot change: filled spots stay filled, so the open spots can change by less.',
    });
  });

  it('does not report a capacity cut as an open-spot loss when every slot is full', () => {
    const preview = buildUpdatePreview(
      [{ current: current({ capacity: 4 }), merged: merged({ capacity: 1 }), openSpots: 0 }],
      TZ,
    );
    const spots = preview.templates[0].open_spots;
    expect(spots).not.toHaveProperty('change_per_slot_day');
    expect(spots?.capacity_change_per_slot_day).toBe(-3);
    expect(spots?.upcoming_open_spots_28_days).toBe(0);
    expect(spots?.text).toContain('capacity of each slot day changes by -3 staff spots');
  });

  it('does not claim extra open spots when the same update hides the template', () => {
    const preview = buildUpdatePreview(
      [{ current: current(), merged: merged({ capacity: 4, is_active: false }), openSpots: 7 }],
      TZ,
    );
    expect(preview.templates[0].open_spots).toEqual({
      upcoming_open_spots_28_days: 7,
      capacity_change_per_slot_day: null,
      text:
        'The template is hidden after the update, so it gives no open spots. ' +
        'Its 7 open spots in the next 28 days go away. ' +
        'The new staff_needed applies when the template is active again.',
    });
  });

  it('gives a compact form with fewer samples and one shared notes list', () => {
    const samples = Array.from({ length: 5 }, (_, i) => ({
      start_time: `2026-12-0${i + 1}T16:00:00Z`,
      end_time: `2026-12-0${i + 1}T20:00:00Z`,
      employee_name: 'Ana',
      is_published: false,
    }));
    const preview = buildUpdatePreview(
      [{ current: current(), merged: merged({ days: [1, 2] }), linkedShifts: { count: 5, samples } }],
      TZ,
      { maxSamples: 3, sharedNotes: true },
    );
    expect(preview.templates[0].linked_shifts?.samples).toHaveLength(3);
    expect(preview.templates[0].linked_shifts?.notes).toBeUndefined();
    expect(preview.linked_shift_notes?.length).toBeGreaterThan(0);
    expect(preview.shift_samples_cut_to).toBe(3);
  });

  it('shows a restore of a hidden template', () => {
    const preview = buildUpdatePreview(
      [{ current: current({ is_active: false }), merged: merged({ is_active: true }) }],
      TZ,
    );
    expect(preview.templates[0].changes.is_active).toEqual({ before: false, after: true });
  });
});

describe('buildDeletePreview', () => {
  it('gives the hide impact text', () => {
    const preview = buildDeletePreview(
      'hide',
      [{ template: current(), impact: impact({ linked_shifts: 4, claims_pending: 1 }) }],
      TZ,
    );
    expect(preview.mode).toBe('hide');
    const row = preview.templates[0];
    expect(row.template_id).toBe(ID);
    expect(row.name).toBe('Lunch Server');
    const text = row.impact.join(' ');
    expect(text).toContain('planner grid');
    expect(text).toContain('keep their link');
    expect(text).toContain('no manager can approve');
    expect(text).toContain('is_active: true');
    expect(text).not.toContain('cannot be undone');
  });

  it('gives the delete impact text with counts and pending names', () => {
    const preview = buildDeletePreview(
      'delete',
      [
        {
          template: current(),
          impact: impact({
            linked_shifts: 9,
            future_linked_shifts: 5,
            published_linked_shifts: 3,
            claims_pending: 2,
            claims_approved: 1,
            claims_rejected: 0,
            claims_cancelled: 4,
          }),
          pendingClaimNames: ['Ana Ruiz', 'Bo Lee'],
          openSpots: 6,
        },
      ],
      TZ,
    );
    const row = preview.templates[0];
    expect(row.claims).toEqual({ pending: 2, approved: 1, rejected: 0, cancelled: 4 });
    expect(row.linked_shifts).toEqual({ total: 9, future: 5, published: 3 });
    expect(row.upcoming_open_spots_28_days).toBe(6);
    const text = row.impact.join(' ');
    expect(text).toContain('7 claims');
    expect(text).toContain('Ana Ruiz, Bo Lee');
    expect(text).toContain('cannot be undone');
    expect(text).toContain('9 linked shifts');
    expect(text).toContain('3 published');
    expect(text).toContain('change-log');
    expect(text).toContain('6 upcoming open spots');
    expect(text).toContain('cannot restore the template');
  });
});
