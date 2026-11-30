import { describe, it, expect } from 'vitest';
import {
  normalizeTemplateInput,
  mergeTemplatePatch,
  slotKey,
  checkSlotsInOrder,
  checkRowCount,
  MAX_TEMPLATE_ROWS,
  type TemplateRow,
} from '../../supabase/functions/_shared/mcpShiftTemplateTools.ts';

const base = {
  name: 'Lunch Server',
  position: 'Server',
  days: ['mon', 'tue'],
  start_time: '11:00',
  end_time: '15:00',
};

function ok(raw: unknown) {
  const r = normalizeTemplateInput(raw);
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return r.row;
}

function fields(raw: unknown): string[] {
  const r = normalizeTemplateInput(raw);
  if (r.ok) return [];
  return r.errors.map((e) => e.field);
}

describe('normalizeTemplateInput', () => {
  it('trims name and position and applies defaults', () => {
    const row = ok({ ...base, name: '  Lunch  ', position: ' Server ' });
    expect(row).toEqual({
      name: 'Lunch',
      position: 'Server',
      area: null,
      days: [1, 2],
      start_time: '11:00',
      end_time: '15:00',
      break_duration: 0,
      capacity: 1,
      overnight: false,
    });
  });

  it('rejects an empty name or position after trim', () => {
    expect(fields({ ...base, name: '   ' })).toEqual(['name']);
    expect(fields({ ...base, position: '' })).toEqual(['position']);
    expect(fields({ ...base, name: undefined })).toEqual(['name']);
  });

  it('rejects a name or position longer than 100 characters', () => {
    expect(fields({ ...base, name: 'a'.repeat(100) })).toEqual([]);
    expect(fields({ ...base, name: 'a'.repeat(101) })).toEqual(['name']);
    expect(fields({ ...base, position: 'p'.repeat(101) })).toEqual(['position']);
  });

  it('trims area and gives null for an empty area', () => {
    expect(ok({ ...base, area: '  Patio ' }).area).toBe('Patio');
    expect(ok({ ...base, area: '   ' }).area).toBeNull();
    expect(ok({ ...base, area: null }).area).toBeNull();
    expect(fields({ ...base, area: 5 })).toEqual(['area']);
  });

  it('parses days from names in any case and from numbers', () => {
    expect(ok({ ...base, days: ['SUN', 'Sat', 'wed'] }).days).toEqual([0, 3, 6]);
    expect(ok({ ...base, days: [6, 0, 3] }).days).toEqual([0, 3, 6]);
    expect(ok({ ...base, days: ['mon', 1, 'MON'] }).days).toEqual([1]);
  });

  it('gives the same days for names and numbers', () => {
    expect(ok({ ...base, days: ['mon'] })).toEqual(ok({ ...base, days: [1] }));
  });

  it('rejects bad days', () => {
    expect(fields({ ...base, days: [7] })).toEqual(['days']);
    expect(fields({ ...base, days: ['xyz'] })).toEqual(['days']);
    expect(fields({ ...base, days: [-1] })).toEqual(['days']);
    expect(fields({ ...base, days: [1.5] })).toEqual(['days']);
    expect(fields({ ...base, days: [] })).toEqual(['days']);
    expect(fields({ ...base, days: 'mon' })).toEqual(['days']);
  });

  it('parses HH:MM and rejects other formats', () => {
    expect(ok({ ...base, start_time: '00:00', end_time: '23:59' }).end_time).toBe('23:59');
    expect(fields({ ...base, start_time: '24:00' })).toEqual(['start_time']);
    expect(fields({ ...base, start_time: '9:00' })).toEqual(['start_time']);
    expect(fields({ ...base, end_time: '10:60' })).toEqual(['end_time']);
    expect(fields({ ...base, end_time: '10am' })).toEqual(['end_time']);
    expect(fields({ ...base, end_time: undefined })).toEqual(['end_time']);
  });

  it('rejects a start equal to the end', () => {
    expect(fields({ ...base, start_time: '09:00', end_time: '09:00' })).toEqual(['end_time']);
  });

  it('sets the overnight flag when the end is before the start', () => {
    const row = ok({ ...base, start_time: '22:00', end_time: '02:00' });
    expect(row.overnight).toBe(true);
    expect(ok(base).overnight).toBe(false);
  });

  it('requires an integer break >= 0', () => {
    expect(ok({ ...base, break_minutes: 0 }).break_duration).toBe(0);
    expect(ok({ ...base, break_minutes: 30 }).break_duration).toBe(30);
    expect(fields({ ...base, break_minutes: -1 })).toEqual(['break_minutes']);
    expect(fields({ ...base, break_minutes: 2.5 })).toEqual(['break_minutes']);
    expect(fields({ ...base, break_minutes: '30' })).toEqual(['break_minutes']);
  });

  it('requires an integer staff count >= 1', () => {
    expect(ok({ ...base, staff_needed: 4 }).capacity).toBe(4);
    expect(fields({ ...base, staff_needed: 0 })).toEqual(['staff_needed']);
    expect(fields({ ...base, staff_needed: 1.5 })).toEqual(['staff_needed']);
  });

  it('rejects a staff count or a break above the Postgres integer limit', () => {
    expect(ok({ ...base, staff_needed: 2147483647 }).capacity).toBe(2147483647);
    expect(fields({ ...base, staff_needed: 2147483648 })).toEqual(['staff_needed']);
    expect(fields({ ...base, break_minutes: 2147483648 })).toEqual(['break_minutes']);
  });

  it('rejects unknown fields so a wrong name is not dropped', () => {
    expect(fields({ ...base, capacity: 3 })).toEqual(['capacity']);
  });

  it('rejects a row that is not an object', () => {
    expect(fields(null)).toEqual(['row']);
    expect(fields([base])).toEqual(['row']);
  });

  it('reports every bad field', () => {
    expect(fields({ days: [9] })).toEqual(['name', 'position', 'days', 'start_time', 'end_time']);
  });
});

const current: TemplateRow = {
  id: 't1',
  name: 'Lunch',
  position: 'Server',
  area: 'Patio',
  days: [1, 2],
  start_time: '11:00',
  end_time: '15:00',
  break_duration: 15,
  capacity: 2,
  is_active: true,
  updated_at: '2026-11-28T10:00:00Z',
};

describe('mergeTemplatePatch', () => {
  it('keeps the current values for fields the patch does not set', () => {
    const r = mergeTemplatePatch(current, { template_id: 't1', staff_needed: 3 });
    expect(r).toEqual({
      ok: true,
      row: {
        name: 'Lunch',
        position: 'Server',
        area: 'Patio',
        days: [1, 2],
        start_time: '11:00',
        end_time: '15:00',
        break_duration: 15,
        capacity: 3,
        overnight: false,
        is_active: true,
      },
    });
  });

  it('applies the patch and validates the merged row', () => {
    const r = mergeTemplatePatch(current, { days: ['fri'], area: '', is_active: false });
    expect(r.ok && r.row.days).toEqual([5]);
    expect(r.ok && r.row.area).toBeNull();
    expect(r.ok && r.row.is_active).toBe(false);
  });

  it('rejects a merged row where the start equals the end', () => {
    const r = mergeTemplatePatch(current, { end_time: '11:00' });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.errors[0].field).toBe('end_time');
  });

  it('accepts current times with seconds and keeps them when the patch does not set the time', () => {
    const r = mergeTemplatePatch({ ...current, start_time: '11:00:00', end_time: '15:00:00' }, {});
    expect(r.ok && r.row.start_time).toBe('11:00:00');
  });

  it('keeps an unpatched 11:00:30 start time, so the write does not drop the seconds', () => {
    const r = mergeTemplatePatch({ ...current, start_time: '11:00:30', end_time: '15:00:00' }, { staff_needed: 4 });
    expect(r.ok && r.row.start_time).toBe('11:00:30');
    expect(r.ok && r.row.end_time).toBe('15:00:00');
    expect(r.ok && r.row.capacity).toBe(4);
  });

  it('normalizes a patched time and still requires HH:MM for it', () => {
    const r = mergeTemplatePatch({ ...current, start_time: '11:00:30' }, { start_time: '10:00' });
    expect(r.ok && r.row.start_time).toBe('10:00');
    const bad = mergeTemplatePatch(current, { start_time: '10:00:30' });
    expect(!bad.ok && bad.errors.map((e) => e.field)).toEqual(['start_time']);
  });

  it('compares the start and end with their seconds, as SQL does', () => {
    const r = mergeTemplatePatch({ ...current, end_time: '11:00:30' }, { start_time: '11:00' });
    expect(r.ok).toBe(true);
  });

  it('rejects a non-boolean is_active and unknown fields', () => {
    const a = mergeTemplatePatch(current, { is_active: 'yes' });
    expect(!a.ok && a.errors.map((e) => e.field)).toEqual(['is_active']);
    const b = mergeTemplatePatch(current, { capacity: 5 });
    expect(!b.ok && b.errors.map((e) => e.field)).toEqual(['capacity']);
  });
});

describe('slotKey', () => {
  const row = ok({ ...base, days: ['tue', 'mon'], area: 'Bar' });

  it('gives the same key for the same slot', () => {
    expect(slotKey(row)).toBe(slotKey(ok({ ...base, days: [1, 2], area: ' Bar ' })));
  });

  it('compares the sorted days array exactly', () => {
    expect(slotKey(row)).not.toBe(slotKey(ok({ ...base, days: [1], area: 'Bar' })));
    expect(slotKey(row)).not.toBe(slotKey(ok({ ...base, days: [1, 2, 3], area: 'Bar' })));
  });

  it('gives the same key for 11:00 and 11:00:00', () => {
    expect(slotKey({ ...row, start_time: '11:00' })).toBe(slotKey({ ...row, start_time: '11:00:00' }));
  });

  it('keeps the seconds of a stored time', () => {
    expect(slotKey({ ...row, start_time: '11:00:30' })).not.toBe(slotKey({ ...row, start_time: '11:00' }));
  });

  it('keeps the stored order of the days', () => {
    expect(slotKey({ ...row, days: [2, 1] })).not.toBe(slotKey({ ...row, days: [1, 2] }));
  });

  it('treats a null area as an empty area', () => {
    expect(slotKey({ ...row, area: null })).toBe(slotKey({ ...row, area: '' }));
  });

  it('changes when the position, times, or area change', () => {
    expect(slotKey(row)).not.toBe(slotKey({ ...row, position: 'Host' }));
    expect(slotKey(row)).not.toBe(slotKey({ ...row, start_time: '11:30' }));
    expect(slotKey(row)).not.toBe(slotKey({ ...row, end_time: '16:00' }));
    expect(slotKey(row)).not.toBe(slotKey({ ...row, area: null }));
  });
});

describe('checkSlotsInOrder', () => {
  const a = ok({ ...base, start_time: '09:00', end_time: '13:00' });
  const b = ok({ ...base, start_time: '13:00', end_time: '17:00' });
  const c = ok({ ...base, start_time: '17:00', end_time: '21:00' });

  it('rejects a create row that takes an active slot', () => {
    const errs = checkSlotsInOrder([{ key: slotKey(a), active: true }], [{ id: 'x', key: slotKey(a) }]);
    expect(errs).toEqual([{ index: 0, field: 'slot', message: expect.stringContaining('slot') }]);
  });

  it('rejects a later create row that repeats an earlier row in the batch', () => {
    const errs = checkSlotsInOrder(
      [
        { key: slotKey(a), active: true },
        { key: slotKey(b), active: true },
        { key: slotKey(a), active: true },
      ],
      [],
    );
    expect(errs.map((e) => e.index)).toEqual([2]);
  });

  it('allows a row to keep its own slot', () => {
    const errs = checkSlotsInOrder([{ id: 't1', key: slotKey(a), active: true }], [{ id: 't1', key: slotKey(a) }]);
    expect(errs).toEqual([]);
  });

  it('allows a move into a slot that an earlier row in the batch frees', () => {
    const errs = checkSlotsInOrder(
      [
        { id: 't1', key: slotKey(c), active: true },
        { id: 't2', key: slotKey(a), active: true },
      ],
      [
        { id: 't1', key: slotKey(a) },
        { id: 't2', key: slotKey(b) },
      ],
    );
    expect(errs).toEqual([]);
  });

  it('rejects a swap of 2 slots in one batch and says how to fix it', () => {
    const errs = checkSlotsInOrder(
      [
        { id: 't1', key: slotKey(b), active: true },
        { id: 't2', key: slotKey(a), active: true },
      ],
      [
        { id: 't1', key: slotKey(a) },
        { id: 't2', key: slotKey(b) },
      ],
    );
    // Row 0 fails first, as the SQL UPDATE does. Row 1 then also conflicts.
    expect(errs[0].index).toBe(0);
    expect(errs[0].message).toMatch(/temporary time|2 calls/);
  });

  it('ignores inactive rows and frees the slot of a hidden row', () => {
    const errs = checkSlotsInOrder(
      [
        { id: 't1', key: slotKey(a), active: false },
        { id: 't2', key: slotKey(a), active: true },
      ],
      [
        { id: 't1', key: slotKey(a) },
        { id: 't2', key: slotKey(b) },
      ],
    );
    expect(errs).toEqual([]);
  });
});

describe('checkRowCount', () => {
  it('allows 1 to 50 rows', () => {
    expect(MAX_TEMPLATE_ROWS).toBe(50);
    expect(checkRowCount([1], 'templates')).toBeNull();
    expect(checkRowCount(new Array(50).fill(0), 'templates')).toBeNull();
  });

  it('rejects 0 rows, 51 rows, and a value that is not an array', () => {
    expect(checkRowCount([], 'templates')).toMatch(/templates/);
    expect(checkRowCount(new Array(51).fill(0), 'updates')).toMatch(/50/);
    expect(checkRowCount('x', 'templates')).toMatch(/array/);
  });
});
