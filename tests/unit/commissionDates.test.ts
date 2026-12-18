import { describe, expect, it } from 'vitest';

import {
  buildTurnOnRules,
  commissionSetupDates,
  commissionSetupSince,
  formatPreviewRange,
  formatStartLine,
} from '@/lib/commissions/commissionDates';

// 2026-12-14 is a Monday. WEEK_STARTS_ON is 1 (Monday).
describe('commissionSetupSince', () => {
  it('gives the first of the last 30 business days in the restaurant zone', () => {
    // Mon 2026-12-14 03:30 UTC is Sun 2026-12-13 21:30 in Chicago.
    expect(commissionSetupSince(new Date('2026-12-14T03:30:00Z'), 'America/Chicago')).toBe('2026-11-14');
  });
});

describe('commissionSetupDates', () => {
  it('gives the last full week and the current week start in the restaurant zone', () => {
    // Wed 2026-12-09 18:00 UTC is Wed 12:00 in Chicago.
    const dates = commissionSetupDates(new Date('2026-12-09T18:00:00Z'), 'America/Chicago');
    expect(dates).toEqual({ previewStart: '2026-11-30', previewEnd: '2026-12-06', startDate: '2026-12-07' });
  });

  it('uses the restaurant day when UTC is already on the next week', () => {
    // Mon 2026-12-14 03:30 UTC is Sun 2026-12-13 21:30 in Chicago.
    const dates = commissionSetupDates(new Date('2026-12-14T03:30:00Z'), 'America/Chicago');
    expect(dates).toEqual({ previewStart: '2026-11-30', previewEnd: '2026-12-06', startDate: '2026-12-07' });
  });

  it('moves to the new week one minute after local midnight', () => {
    // Mon 2026-12-14 06:01 UTC is Mon 00:01 in Chicago.
    const dates = commissionSetupDates(new Date('2026-12-14T06:01:00Z'), 'America/Chicago');
    expect(dates).toEqual({ previewStart: '2026-12-07', previewEnd: '2026-12-13', startDate: '2026-12-14' });
  });

  it('stays on the old week one minute before local midnight', () => {
    // Mon 2026-12-14 05:59 UTC is Sun 23:59 in Chicago.
    const dates = commissionSetupDates(new Date('2026-12-14T05:59:00Z'), 'America/Chicago');
    expect(dates).toEqual({ previewStart: '2026-11-30', previewEnd: '2026-12-06', startDate: '2026-12-07' });
  });

  it('uses the restaurant day when the zone is ahead of UTC', () => {
    // Sun 2026-12-13 23:30 UTC is Mon 2026-12-14 10:30 in Sydney.
    const dates = commissionSetupDates(new Date('2026-12-13T23:30:00Z'), 'Australia/Sydney');
    expect(dates).toEqual({ previewStart: '2026-12-07', previewEnd: '2026-12-13', startDate: '2026-12-14' });
  });

  it('crosses a month and a year boundary', () => {
    // Fri 2027-01-01 12:00 in New York. The week starts Mon 2026-12-28.
    const dates = commissionSetupDates(new Date('2027-01-01T17:00:00Z'), 'America/New_York');
    expect(dates).toEqual({ previewStart: '2026-12-21', previewEnd: '2026-12-27', startDate: '2026-12-28' });
  });

  it('falls back to the default zone for a bad zone name', () => {
    const dates = commissionSetupDates(new Date('2026-12-14T03:30:00Z'), 'Not/AZone');
    expect(dates.startDate).toBe('2026-12-07');
  });
});

describe('formatPreviewRange', () => {
  it('shows the short month and day of each end', () => {
    expect(formatPreviewRange('2026-11-30', '2026-12-06')).toBe('Nov 30 – Dec 6');
  });
});

describe('formatStartLine', () => {
  it('shows the weekday and the date of the start', () => {
    expect(formatStartLine('2026-12-07')).toBe('Commissions start Mon, Dec 7. Sales this week count.');
  });
});

describe('buildTurnOnRules', () => {
  it('puts the start date on each rule', () => {
    expect(
      buildTurnOnRules(
        [
          { item_name: 'Sm Rnd Custom', rate_type: 'flat', rate: 2 },
          { item_name: 'Lg Sq', rate_type: 'percent', rate: 5 },
        ],
        '2026-12-07',
      ),
    ).toEqual([
      { item_name: 'Sm Rnd Custom', rate_type: 'flat', rate: 2, effective_from: '2026-12-07' },
      { item_name: 'Lg Sq', rate_type: 'percent', rate: 5, effective_from: '2026-12-07' },
    ]);
  });
});
