/**
 * Overtime calculation engine.
 *
 * Pure functions -- no database or Supabase dependencies.
 * The payroll hook fetches OvertimeRules from the DB and passes them here.
 */

export interface OvertimeRules {
  weeklyThresholdHours: number;
  weeklyOtMultiplier: number;
  dailyThresholdHours: number | null;
  dailyOtMultiplier: number;
  dailyDoubleThresholdHours: number | null;
  dailyDoubleMultiplier: number;
  excludeTipsFromOtRate: boolean;
}

export interface OvertimeAdjustment {
  employeeId: string;
  punchDate: string; // YYYY-MM-DD
  adjustmentType: 'regular_to_overtime' | 'overtime_to_regular';
  hours: number;
  reason: string;
}

export interface OvertimeResult {
  regularHours: number;
  weeklyOvertimeHours: number;
  dailyOvertimeHours: number;
  doubleTimeHours: number;
}

export const DEFAULT_OVERTIME_RULES: OvertimeRules = {
  weeklyThresholdHours: 40,
  weeklyOtMultiplier: 1.5,
  dailyThresholdHours: null,
  dailyOtMultiplier: 1.5,
  dailyDoubleThresholdHours: null,
  dailyDoubleMultiplier: 2.0,
  excludeTipsFromOtRate: true,
};

export function calculateDailyOvertime(
  hoursWorked: number,
  dailyThreshold: number | null,
  doubleTimeThreshold: number | null
): { regularHours: number; dailyOvertimeHours: number; doubleTimeHours: number } {
  const safeHours = Math.max(0, hoursWorked);

  if (dailyThreshold === null || safeHours <= dailyThreshold) {
    return { regularHours: safeHours, dailyOvertimeHours: 0, doubleTimeHours: 0 };
  }

  const regularHours = dailyThreshold;
  const overtimeTotal = safeHours - dailyThreshold;

  if (doubleTimeThreshold === null || safeHours <= doubleTimeThreshold || doubleTimeThreshold <= dailyThreshold) {
    return { regularHours, dailyOvertimeHours: overtimeTotal, doubleTimeHours: 0 };
  }

  const dailyOvertimeHours = doubleTimeThreshold - dailyThreshold;
  const doubleTimeHours = safeHours - doubleTimeThreshold;

  return { regularHours, dailyOvertimeHours, doubleTimeHours };
}

export function calculateWeeklyOvertime(
  dailyHours: Record<string, number>,
  rules: OvertimeRules
): OvertimeResult {
  let totalRegular = 0;
  let totalDailyOt = 0;
  let totalDoubleTime = 0;

  for (const hours of Object.values(dailyHours)) {
    const daily = calculateDailyOvertime(hours, rules.dailyThresholdHours, rules.dailyDoubleThresholdHours);
    totalRegular += daily.regularHours;
    totalDailyOt += daily.dailyOvertimeHours;
    totalDoubleTime += daily.doubleTimeHours;
  }

  let weeklyOt = 0;
  if (totalRegular > rules.weeklyThresholdHours) {
    weeklyOt = totalRegular - rules.weeklyThresholdHours;
    totalRegular = rules.weeklyThresholdHours;
  }

  return {
    regularHours: totalRegular,
    weeklyOvertimeHours: weeklyOt,
    dailyOvertimeHours: totalDailyOt,
    doubleTimeHours: totalDoubleTime,
  };
}

export function applyOvertimeAdjustments(
  base: OvertimeResult,
  adjustments: OvertimeAdjustment[]
): OvertimeResult {
  if (adjustments.length === 0) return base;

  let { regularHours, weeklyOvertimeHours } = base;

  for (const adj of adjustments) {
    if (adj.adjustmentType === 'regular_to_overtime') {
      const moved = Math.min(adj.hours, regularHours);
      regularHours -= moved;
      weeklyOvertimeHours += moved;
    } else {
      const moved = Math.min(adj.hours, weeklyOvertimeHours);
      weeklyOvertimeHours -= moved;
      regularHours += moved;
    }
  }

  return {
    regularHours,
    weeklyOvertimeHours,
    dailyOvertimeHours: base.dailyOvertimeHours,
    doubleTimeHours: base.doubleTimeHours,
  };
}

export interface OvertimePayResult {
  regularPay: number;
  overtimePay: number;
  doubleTimePay: number;
  totalGrossPay: number;
  /** Commission part of overtimePay plus doubleTimePay (cents). */
  commissionOtPremium: number;
}

export function calculateOvertimePay(
  hours: OvertimeResult,
  hourlyRateCents: number,
  totalTipsCents: number,
  rules: OvertimeRules,
  commissionCents = 0
): OvertimePayResult {
  const totalHours = hours.regularHours + hours.weeklyOvertimeHours
    + hours.dailyOvertimeHours + hours.doubleTimeHours;

  let otBaseRate = hourlyRateCents;
  if (!rules.excludeTipsFromOtRate && totalHours > 0 && totalTipsCents > 0) {
    const tipRatePerHour = totalTipsCents / totalHours;
    otBaseRate = hourlyRateCents + tipRatePerHour;
  }

  const regularPay = Math.round(hours.regularHours * hourlyRateCents);
  const weeklyOtPay = Math.round(hours.weeklyOvertimeHours * otBaseRate * rules.weeklyOtMultiplier);
  const dailyOtPay = Math.round(hours.dailyOvertimeHours * otBaseRate * rules.dailyOtMultiplier);
  const doubleTimePay = Math.round(hours.doubleTimeHours * otBaseRate * rules.dailyDoubleMultiplier);

  // FLSA method for a commission on top of hourly pay: the commission is paid
  // in full elsewhere, so the OT hours get only the extra part of the
  // multiplier. The premium ignores excludeTipsFromOtRate (that flag is for tips).
  const commissionRate = totalHours > 0 ? commissionCents / totalHours : 0;
  const otPremium = Math.round(commissionRate * (
    hours.weeklyOvertimeHours * (rules.weeklyOtMultiplier - 1)
    + hours.dailyOvertimeHours * (rules.dailyOtMultiplier - 1)
  ));
  const doublePremium = Math.round(
    commissionRate * hours.doubleTimeHours * (rules.dailyDoubleMultiplier - 1)
  );

  const overtimePay = weeklyOtPay + dailyOtPay + otPremium;
  const totalDoubleTimePay = doubleTimePay + doublePremium;

  return {
    regularPay,
    overtimePay,
    doubleTimePay: totalDoubleTimePay,
    totalGrossPay: regularPay + overtimePay + totalDoubleTimePay,
    commissionOtPremium: otPremium + doublePremium,
  };
}

export interface CalculateEmployeeOvertimeInput {
  dailyHours: Record<string, number>;
  rules?: OvertimeRules;
  isExempt: boolean;
  hourlyRateCents: number;
  totalTipsCents: number;
  adjustments: OvertimeAdjustment[];
  /** Commission earned in this OT week (cents). Default 0. Exempt employees get no premium. */
  commissionCents?: number;
}

export interface EmployeeOvertimeResult {
  hours: OvertimeResult;
  pay: OvertimePayResult;
}

export function calculateEmployeeOvertime(
  input: CalculateEmployeeOvertimeInput
): EmployeeOvertimeResult {
  const rules = input.rules ?? DEFAULT_OVERTIME_RULES;

  if (input.isExempt) {
    const totalHours = Object.values(input.dailyHours).reduce((sum, h) => sum + h, 0);
    const hours: OvertimeResult = {
      regularHours: totalHours,
      weeklyOvertimeHours: 0,
      dailyOvertimeHours: 0,
      doubleTimeHours: 0,
    };
    const pay = calculateOvertimePay(hours, input.hourlyRateCents, input.totalTipsCents, rules);
    return { hours, pay };
  }

  const weeklyResult = calculateWeeklyOvertime(input.dailyHours, rules);
  const adjusted = applyOvertimeAdjustments(weeklyResult, input.adjustments);
  const pay = calculateOvertimePay(
    adjusted, input.hourlyRateCents, input.totalTipsCents, rules, input.commissionCents ?? 0
  );

  return { hours: adjusted, pay };
}
