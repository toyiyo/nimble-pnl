import { addWeeks, endOfDay, endOfWeek, format, startOfDay, startOfWeek, subWeeks } from 'date-fns';
import { WEEK_STARTS_ON } from '@/lib/dateConfig';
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
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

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
function parseDateOnly(value: string | null): Date | null {
  const match = value ? DATE_PATTERN.exec(value) : null;
  if (!match) return null;
  const [year, month, day] = match.slice(1).map(Number);
  const date = new Date(year, month - 1, day);
  // `new Date` moves a day that does not exist (2026-02-30) into the next month.
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
    return null;
  }
  return date;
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
    const start = parseDateOnly(params.get('start'));
    const end = parseDateOnly(params.get('end'));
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
    params.set('start', format(period.start, 'yyyy-MM-dd'));
    params.set('end', format(period.end, 'yyyy-MM-dd'));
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
