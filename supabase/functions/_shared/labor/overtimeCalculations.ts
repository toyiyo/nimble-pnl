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

interface OtPremium {
  /** Premium for weekly and daily OT hours (cents). */
  overtime: number;
  /** Premium for double-time hours (cents). */
  doubleTime: number;
}

/**
 * FLSA regular-rate method (29 CFR 778.110 and following) for pay that is
 * paid in full elsewhere, such as tips or commission. The OT hours get only
 * the extra part of each multiplier: `ratePerHour * hours * (multiplier - 1)`.
 */
function calculateOtPremium(
  hours: OvertimeResult,
  ratePerHour: number,
  rules: OvertimeRules
): OtPremium {
  const overtime = Math.round(ratePerHour * (
    hours.weeklyOvertimeHours * (rules.weeklyOtMultiplier - 1)
    + hours.dailyOvertimeHours * (rules.dailyOtMultiplier - 1)
  ));
  const doubleTime = Math.round(
    ratePerHour * hours.doubleTimeHours * (rules.dailyDoubleMultiplier - 1)
  );
  return { overtime, doubleTime };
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

  // The hourly part of each OT bucket gets the full multiplier.
  const regularPay = Math.round(hours.regularHours * hourlyRateCents);
  const weeklyOtPay = Math.round(hours.weeklyOvertimeHours * hourlyRateCents * rules.weeklyOtMultiplier);
  const dailyOtPay = Math.round(hours.dailyOvertimeHours * hourlyRateCents * rules.dailyOtMultiplier);
  const doubleTimePay = Math.round(hours.doubleTimeHours * hourlyRateCents * rules.dailyDoubleMultiplier);

  // Tips are paid in full as tipsOwed, so the tip part gets only the premium.
  // When excludeTipsFromOtRate is true, tips do not change OT pay.
  const tipRate = !rules.excludeTipsFromOtRate && totalHours > 0 && totalTipsCents > 0
    ? totalTipsCents / totalHours
    : 0;
  const tipPremium = calculateOtPremium(hours, tipRate, rules);

  // Commission is also paid in full elsewhere. The commission premium ignores
  // excludeTipsFromOtRate (that flag is for tips).
  const commissionRate = totalHours > 0 ? commissionCents / totalHours : 0;
  const commissionPremium = calculateOtPremium(hours, commissionRate, rules);

  const overtimePay = weeklyOtPay + dailyOtPay + tipPremium.overtime + commissionPremium.overtime;
  const totalDoubleTimePay = doubleTimePay + tipPremium.doubleTime + commissionPremium.doubleTime;

  return {
    regularPay,
    overtimePay,
    doubleTimePay: totalDoubleTimePay,
    totalGrossPay: regularPay + overtimePay + totalDoubleTimePay,
    commissionOtPremium: commissionPremium.overtime + commissionPremium.doubleTime,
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
