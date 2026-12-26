import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { monthRange, toReportDate } from '@/lib/reportDates';

// The browser clock is not the restaurant clock. These tests set the browser zone.
describe('report dates', () => {
  const zone = process.env.TZ;
  beforeEach(() => { process.env.TZ = 'America/Chicago'; });
  afterEach(() => { process.env.TZ = zone; });

  it('keeps the last evening of the month in that month', () => {
    const end = new Date(2026, 4, 31, 23, 59, 59, 999);
    expect(end.toISOString().slice(0, 10)).toBe('2026-06-01'); // the old bug
    expect(toReportDate(end)).toBe('2026-05-31');
  });

  it('uses the month of the restaurant, not the month of UTC', () => {
    const now = new Date('2026-06-01T02:30:00Z'); // 9:30 PM on May 31 in Chicago
    const { from, to } = monthRange('America/Chicago', 0, now);
    expect([toReportDate(from), toReportDate(to)]).toEqual(['2026-05-01', '2026-05-31']);
  });

  it('uses the month of the restaurant when the browser is in a different zone', () => {
    process.env.TZ = 'Asia/Tokyo';
    const { from, to } = monthRange('America/Chicago', -1, new Date('2026-06-01T02:30:00Z'));
    expect([toReportDate(from), toReportDate(to)]).toEqual(['2026-04-01', '2026-04-30']);
  });

  it('goes back over a year end', () => {
    const { from, to } = monthRange('America/Chicago', -1, new Date('2026-01-15T18:00:00Z'));
    expect([toReportDate(from), toReportDate(to)]).toEqual(['2025-12-01', '2025-12-31']);
  });
});
