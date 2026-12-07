import { describe, it, expect } from 'vitest';

import { restaurantLaborWindow } from '../../supabase/functions/_shared/labor/restaurantLaborWindow';

const HOUR = 60 * 60 * 1000;

describe('restaurantLaborWindow', () => {
  it('uses the restaurant day in CST, with the overnight look-ahead on the end', () => {
    const w = restaurantLaborWindow('2026-12-01', '2026-12-01', 'America/Chicago');
    expect(w.windowStart.toISOString()).toBe('2026-12-01T06:00:00.000Z');
    expect(w.fetchStart.toISOString()).toBe('2026-12-01T06:00:00.000Z');
    expect(w.windowEnd.toISOString()).toBe('2026-12-02T05:59:59.999Z');
    expect(w.fetchEnd.toISOString()).toBe('2026-12-02T23:59:59.999Z');
    expect(w.fetchEnd.getTime() - w.windowEnd.getTime()).toBe(18 * HOUR);
  });

  it('gives a 23-hour day when DST starts (spring forward)', () => {
    const w = restaurantLaborWindow('2026-03-08', '2026-03-08', 'America/Chicago');
    expect(w.windowStart.toISOString()).toBe('2026-03-08T06:00:00.000Z');
    expect(w.windowEnd.toISOString()).toBe('2026-03-09T04:59:59.999Z');
    expect(w.windowEnd.getTime() + 1 - w.windowStart.getTime()).toBe(23 * HOUR);
  });

  it('gives a 25-hour day when DST ends (fall back)', () => {
    const w = restaurantLaborWindow('2026-11-01', '2026-11-01', 'America/Chicago');
    expect(w.windowStart.toISOString()).toBe('2026-11-01T05:00:00.000Z');
    expect(w.windowEnd.toISOString()).toBe('2026-11-02T05:59:59.999Z');
    expect(w.windowEnd.getTime() + 1 - w.windowStart.getTime()).toBe(25 * HOUR);
  });

  it('gives local-midnight day tokens for the engine day list', () => {
    const w = restaurantLaborWindow('2026-12-01', '2026-12-03', 'America/Chicago');
    expect([w.dayStart.getFullYear(), w.dayStart.getMonth(), w.dayStart.getDate()]).toEqual([2026, 11, 1]);
    expect([w.dayEnd.getFullYear(), w.dayEnd.getMonth(), w.dayEnd.getDate()]).toEqual([2026, 11, 3]);
  });
});
