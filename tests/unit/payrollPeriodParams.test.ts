import { describe, it, expect } from 'vitest';
import { format } from 'date-fns';
import {
  parsePayrollPeriodParams,
  payrollPeriodToParams,
  payrollPresetRange,
  stepPayrollPeriod,
  type PayrollRangePreset,
} from '@/utils/payrollPeriodParams';

// The Payroll and Commissions pages read the pay period from the URL:
// `?period=...&start=YYYY-MM-DD&end=YYYY-MM-DD`. The week starts on Monday.
// 2026-12-16 is a Wednesday.
const TODAY = new Date(2026, 11, 16, 15, 30);

const ymd = (d: Date) => format(d, 'yyyy-MM-dd');
const ymdTime = (d: Date) => format(d, 'yyyy-MM-dd HH:mm:ss.SSS');
const parse = (query: string) => parsePayrollPeriodParams(new URLSearchParams(query), TODAY);

describe('payrollPresetRange', () => {
  it('gives the current week, Monday to the end of Sunday', () => {
    const r = payrollPresetRange('current_week', TODAY);
    expect(ymdTime(r.start)).toBe('2026-12-14 00:00:00.000');
    expect(ymdTime(r.end)).toBe('2026-12-20 23:59:59.999');
  });

  it('gives last week', () => {
    const r = payrollPresetRange('last_week', TODAY);
    expect(ymd(r.start)).toBe('2026-12-07');
    expect(ymd(r.end)).toBe('2026-12-13');
  });

  it('gives the last 2 full weeks', () => {
    const r = payrollPresetRange('last_2_weeks', TODAY);
    expect(ymd(r.start)).toBe('2026-11-30');
    expect(ymd(r.end)).toBe('2026-12-13');
  });
});

describe('parsePayrollPeriodParams', () => {
  it('uses current_week when the URL has no period', () => {
    const p = parse('');
    expect(p.preset).toBe('current_week');
    expect(ymd(p.start)).toBe('2026-12-14');
    expect(ymd(p.end)).toBe('2026-12-20');
  });

  it.each<[PayrollRangePreset, string, string]>([
    ['current_week', '2026-12-14', '2026-12-20'],
    ['last_week', '2026-12-07', '2026-12-13'],
    ['last_2_weeks', '2026-11-30', '2026-12-13'],
  ])('reads the %s preset', (preset, start, end) => {
    const p = parse(`period=${preset}`);
    expect(p.preset).toBe(preset);
    expect(ymd(p.start)).toBe(start);
    expect(ymd(p.end)).toBe(end);
  });

  it('ignores start and end for a preset', () => {
    const p = parse('period=last_week&start=2026-01-01&end=2026-01-31');
    expect(p.preset).toBe('last_week');
    expect(ymd(p.start)).toBe('2026-12-07');
  });

  it('reads a custom range as local midnight to the local end of the last day', () => {
    const p = parse('period=custom&start=2026-11-03&end=2026-11-16');
    expect(p.preset).toBe('custom');
    expect(ymdTime(p.start)).toBe('2026-11-03 00:00:00.000');
    expect(ymdTime(p.end)).toBe('2026-11-16 23:59:59.999');
  });

  it('accepts a one-day custom range', () => {
    const p = parse('period=custom&start=2026-11-03&end=2026-11-03');
    expect(p.preset).toBe('custom');
    expect(ymdTime(p.start)).toBe('2026-11-03 00:00:00.000');
    expect(ymdTime(p.end)).toBe('2026-11-03 23:59:59.999');
  });

  it('puts a reversed custom range in order', () => {
    const p = parse('period=custom&start=2026-11-16&end=2026-11-03');
    expect(p.preset).toBe('custom');
    expect(ymdTime(p.start)).toBe('2026-11-03 00:00:00.000');
    expect(ymdTime(p.end)).toBe('2026-11-16 23:59:59.999');
  });

  it.each([
    ['an unknown period', 'period=last_year'],
    ['an empty period', 'period='],
    ['a custom range with no dates', 'period=custom'],
    ['a custom range with no end', 'period=custom&start=2026-11-03'],
    ['a custom range with no start', 'period=custom&end=2026-11-03'],
    ['a date that is not YYYY-MM-DD', 'period=custom&start=11/03/2026&end=2026-11-16'],
    ['a date that does not exist', 'period=custom&start=2026-02-30&end=2026-03-05'],
    ['a month 13', 'period=custom&start=2026-13-01&end=2026-13-05'],
    ['text in place of a date', 'period=custom&start=abc&end=def'],
    ['a date with extra text', 'period=custom&start=2026-11-03x&end=2026-11-16'],
  ])('falls back to current_week for %s', (_label, query) => {
    const p = parse(query);
    expect(p.preset).toBe('current_week');
    expect(ymd(p.start)).toBe('2026-12-14');
    expect(ymd(p.end)).toBe('2026-12-20');
  });
});

describe('payrollPeriodToParams', () => {
  it('writes only the period for a preset', () => {
    const params = payrollPeriodToParams(
      { preset: 'last_week', start: new Date(2026, 0, 1), end: new Date(2026, 0, 7) },
      new URLSearchParams('period=custom&start=2026-11-03&end=2026-11-16'),
    );
    expect(params.get('period')).toBe('last_week');
    expect(params.has('start')).toBe(false);
    expect(params.has('end')).toBe(false);
  });

  it('writes the period and both dates for a custom range', () => {
    const params = payrollPeriodToParams({
      preset: 'custom',
      start: new Date(2026, 10, 3),
      end: new Date(2026, 10, 16, 23, 59, 59, 999),
    });
    expect(params.toString()).toBe('period=custom&start=2026-11-03&end=2026-11-16');
  });

  it('keeps the other params of the URL', () => {
    const base = new URLSearchParams('tab=payouts');
    const params = payrollPeriodToParams({ preset: 'last_2_weeks', start: TODAY, end: TODAY }, base);
    expect(params.get('tab')).toBe('payouts');
    expect(params.get('period')).toBe('last_2_weeks');
    // The base params do not change.
    expect(base.toString()).toBe('tab=payouts');
  });

  it.each<PayrollRangePreset>(['current_week', 'last_week', 'last_2_weeks'])(
    'gives the same %s period back after a round trip',
    (preset) => {
      const range = payrollPresetRange(preset, TODAY);
      const back = parsePayrollPeriodParams(payrollPeriodToParams({ preset, ...range }), TODAY);
      expect(back.preset).toBe(preset);
      expect(back.start.getTime()).toBe(range.start.getTime());
      expect(back.end.getTime()).toBe(range.end.getTime());
    },
  );

  it('gives the same custom range back after a round trip', () => {
    const state = {
      preset: 'custom' as const,
      start: new Date(2026, 10, 3),
      end: new Date(2026, 10, 16, 23, 59, 59, 999),
    };
    const back = parsePayrollPeriodParams(payrollPeriodToParams(state), TODAY);
    expect(back.preset).toBe('custom');
    expect(back.start.getTime()).toBe(state.start.getTime());
    expect(back.end.getTime()).toBe(state.end.getTime());
  });
});

describe('stepPayrollPeriod', () => {
  it('moves a preset to the week before its start, as a custom range', () => {
    const range = payrollPresetRange('current_week', TODAY);
    const p = stepPayrollPeriod({ preset: 'current_week', ...range }, -1);
    expect(p.preset).toBe('custom');
    expect(ymdTime(p.start)).toBe('2026-12-07 00:00:00.000');
    expect(ymdTime(p.end)).toBe('2026-12-13 23:59:59.999');
  });

  it('moves a preset to the week after its start, as a custom range', () => {
    const range = payrollPresetRange('last_2_weeks', TODAY);
    const p = stepPayrollPeriod({ preset: 'last_2_weeks', ...range }, 1);
    expect(p.preset).toBe('custom');
    expect(ymd(p.start)).toBe('2026-12-07');
    expect(ymd(p.end)).toBe('2026-12-13');
  });

  it('moves a custom range by its own number of days', () => {
    const p = stepPayrollPeriod(
      { preset: 'custom', start: new Date(2026, 10, 3), end: new Date(2026, 10, 16, 23, 59, 59, 999) },
      1,
    );
    expect(p.preset).toBe('custom');
    expect(ymdTime(p.start)).toBe('2026-11-17 00:00:00.000');
    expect(ymdTime(p.end)).toBe('2026-11-30 23:59:59.999');
  });
});
