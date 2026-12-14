import { addWeeks, endOfDay, endOfWeek, startOfDay, startOfWeek, subWeeks } from 'date-fns';
import { WEEK_STARTS_ON } from '@/lib/dateConfig';
import { parseDateOnly, toDateOnlyString } from '@/lib/dateOnly';
import { orderCustomRange, stepCustomRange } from '@/utils/payrollCustomRange';

/**
 * The pay period presets of the Payroll and Commissions pages.
 *
 * The name `PayPeriodType` exists in `src/types/scheduling.ts`, so this type
 * has a different name.
 */
export type PayrollRangePreset = 'current_week' | 'last_week' | 'last_2_weeks' | 'custom';

export interface PayrollPeriod {
  preset: PayrollRangePreset;
  start: Date;
  end: Date;
}

const PRESETS: readonly PayrollRangePreset[] = ['current_week', 'last_week', 'last_2_weeks', 'custom'];

const weekOf = (day: Date) => ({
  start: startOfWeek(day, { weekStartsOn: WEEK_STARTS_ON }),
  end: endOfWeek(day, { weekStartsOn: WEEK_STARTS_ON }),
});

/**
 * Give the range of a preset. The range is local midnight of the first day
 * to the local end of the last day.
 */
export function payrollPresetRange(
  preset: Exclude<PayrollRangePreset, 'custom'>,
  today: Date = new Date(),
): { start: Date; end: Date } {
  const lastWeek = subWeeks(today, 1);
  switch (preset) {
    case 'current_week':
      return weekOf(today);
    case 'last_week':
      return weekOf(lastWeek);
    case 'last_2_weeks':
      return { start: weekOf(subWeeks(lastWeek, 1)).start, end: weekOf(lastWeek).end };
  }
}

/** Read a `YYYY-MM-DD` value as local midnight. Return null for a bad value. */
function readDay(value: string | null): Date | null {
  if (!value) return null;
  try {
    // parseDateOnly throws for a bad format and for a day that does not exist.
    return parseDateOnly(value);
  } catch {
    return null;
  }
}

/**
 * Read the pay period from the URL: `?period=...&start=YYYY-MM-DD&end=YYYY-MM-DD`.
 *
 * `start` and `end` apply only to `period=custom`. A missing or bad value
 * gives `current_week`.
 */
export function parsePayrollPeriodParams(
  params: URLSearchParams,
  today: Date = new Date(),
): PayrollPeriod {
  const period = params.get('period');
  const preset = PRESETS.find((p) => p === period);

  if (preset === 'custom') {
    const start = readDay(params.get('start'));
    const end = readDay(params.get('end'));
    if (start && end) {
      const ordered = orderCustomRange(startOfDay(start), endOfDay(end));
      return { preset, ...ordered };
    }
  } else if (preset) {
    return { preset, ...payrollPresetRange(preset, today) };
  }

  return { preset: 'current_week', ...payrollPresetRange('current_week', today) };
}

/**
 * Write the pay period into a copy of the URL params. The other params stay.
 * A preset writes only `period`. A custom range also writes `start` and `end`.
 */
export function payrollPeriodToParams(
  period: PayrollPeriod,
  base: URLSearchParams = new URLSearchParams(),
): URLSearchParams {
  const params = new URLSearchParams(base);
  params.set('period', period.preset);
  if (period.preset === 'custom') {
    params.set('start', toDateOnlyString(period.start));
    params.set('end', toDateOnlyString(period.end));
  } else {
    params.delete('start');
    params.delete('end');
  }
  return params;
}

/**
 * Move the pay period one step back (`-1`) or forward (`1`).
 *
 * A custom range moves by its own number of days. A preset moves to the week
 * before or after the week of its start. The result is a custom range.
 */
export function stepPayrollPeriod(period: PayrollPeriod, direction: -1 | 1): PayrollPeriod {
  if (period.preset === 'custom') {
    return { preset: 'custom', ...stepCustomRange(period.start, period.end, direction) };
  }
  return { preset: 'custom', ...weekOf(addWeeks(period.start, direction)) };
}

/** Link to the Commissions page Payouts tab for the same pay period (D8). */
export function commissionsPageHref(period: PayrollPeriod): string {
  const params = payrollPeriodToParams(period, new URLSearchParams({ tab: 'payouts' }));
  return `/payroll/commissions?${params.toString()}`;
}
