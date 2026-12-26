import { describe, it, expect } from 'vitest';
import {
  DEFAULT_OVERTIME_RULES,
  calculateDailyOvertime,
  calculateWeeklyOvertime,
  applyOvertimeAdjustments,
  calculateOvertimePay,
  calculateEmployeeOvertime,
  type OvertimeRules,
  type OvertimeResult,
  type OvertimeAdjustment,
} from '@/lib/overtimeCalculations';

function assertHoursConserved(result: OvertimeResult, totalPunched: number) {
  const sum = result.regularHours + result.weeklyOvertimeHours
    + result.dailyOvertimeHours + result.doubleTimeHours;
  expect(sum).toBeCloseTo(totalPunched, 2);
}

describe('overtimeCalculations', () => {
  describe('DEFAULT_OVERTIME_RULES', () => {
    it('has federal FLSA defaults', () => {
      expect(DEFAULT_OVERTIME_RULES).toEqual({
        weeklyThresholdHours: 40,
        weeklyOtMultiplier: 1.5,
        dailyThresholdHours: null,
        dailyOtMultiplier: 1.5,
        dailyDoubleThresholdHours: null,
        dailyDoubleMultiplier: 2.0,
        excludeTipsFromOtRate: true,
      });
    });
  });

  describe('calculateDailyOvertime', () => {
    it('returns all regular hours when no daily threshold is set', () => {
      const result = calculateDailyOvertime(10, null, null);
      expect(result).toEqual({ regularHours: 10, dailyOvertimeHours: 0, doubleTimeHours: 0 });
    });

    it('returns all regular hours when under daily threshold', () => {
      const result = calculateDailyOvertime(7, 8, null);
      expect(result).toEqual({ regularHours: 7, dailyOvertimeHours: 0, doubleTimeHours: 0 });
    });

    it('returns daily OT hours when over daily threshold', () => {
      const result = calculateDailyOvertime(10, 8, null);
      expect(result).toEqual({ regularHours: 8, dailyOvertimeHours: 2, doubleTimeHours: 0 });
    });

    it('returns double-time hours when over double threshold', () => {
      const result = calculateDailyOvertime(13, 8, 12);
      expect(result).toEqual({ regularHours: 8, dailyOvertimeHours: 4, doubleTimeHours: 1 });
    });

    it('handles exactly at daily threshold (no OT)', () => {
      const result = calculateDailyOvertime(8, 8, null);
      expect(result).toEqual({ regularHours: 8, dailyOvertimeHours: 0, doubleTimeHours: 0 });
    });

    it('handles exactly at double-time threshold', () => {
      const result = calculateDailyOvertime(12, 8, 12);
      expect(result).toEqual({ regularHours: 8, dailyOvertimeHours: 4, doubleTimeHours: 0 });
    });

    it('handles zero hours', () => {
      const result = calculateDailyOvertime(0, 8, 12);
      expect(result).toEqual({ regularHours: 0, dailyOvertimeHours: 0, doubleTimeHours: 0 });
    });

    it('treats doubleTimeThreshold as null when <= dailyThreshold (defensive)', () => {
      // If misconfigured: doubleTimeThreshold = 6, dailyThreshold = 8
      const result = calculateDailyOvertime(13, 8, 6);
      // Should ignore double-time, treat all excess as daily OT
      expect(result).toEqual({ regularHours: 8, dailyOvertimeHours: 5, doubleTimeHours: 0 });
    });

    it('treats negative hours as zero', () => {
      const result = calculateDailyOvertime(-5, 8, null);
      expect(result).toEqual({ regularHours: 0, dailyOvertimeHours: 0, doubleTimeHours: 0 });
    });
  });

  describe('calculateWeeklyOvertime', () => {
    it('calculates weekly OT with federal defaults (40hr/1.5x, no daily)', () => {
      const dailyHours: Record<string, number> = {
        '2026-02-16': 9, '2026-02-17': 9, '2026-02-18': 9,
        '2026-02-19': 9, '2026-02-20': 9,
      };
      const result = calculateWeeklyOvertime(dailyHours, DEFAULT_OVERTIME_RULES);
      expect(result.regularHours).toBe(40);
      expect(result.weeklyOvertimeHours).toBe(5);
      expect(result.dailyOvertimeHours).toBe(0);
      expect(result.doubleTimeHours).toBe(0);
      assertHoursConserved(result, 45);
    });

    it('calculates with custom weekly threshold', () => {
      const rules: OvertimeRules = { ...DEFAULT_OVERTIME_RULES, weeklyThresholdHours: 35 };
      const dailyHours: Record<string, number> = {
        '2026-02-16': 8, '2026-02-17': 8, '2026-02-18': 8,
        '2026-02-19': 7, '2026-02-20': 7,
      };
      const result = calculateWeeklyOvertime(dailyHours, rules);
      expect(result.regularHours).toBe(35);
      expect(result.weeklyOvertimeHours).toBe(3);
    });

    it('no OT when under weekly threshold', () => {
      const dailyHours: Record<string, number> = {
        '2026-02-16': 8, '2026-02-17': 8, '2026-02-18': 8,
        '2026-02-19': 8, '2026-02-20': 7,
      };
      const result = calculateWeeklyOvertime(dailyHours, DEFAULT_OVERTIME_RULES);
      expect(result.regularHours).toBe(39);
      expect(result.weeklyOvertimeHours).toBe(0);
    });

    it('no OT when exactly at weekly threshold', () => {
      const dailyHours: Record<string, number> = {
        '2026-02-16': 8, '2026-02-17': 8, '2026-02-18': 8,
        '2026-02-19': 8, '2026-02-20': 8,
      };
      const result = calculateWeeklyOvertime(dailyHours, DEFAULT_OVERTIME_RULES);
      expect(result.regularHours).toBe(40);
      expect(result.weeklyOvertimeHours).toBe(0);
    });

    it('daily OT hours do NOT double-count toward weekly threshold', () => {
      const rules: OvertimeRules = { ...DEFAULT_OVERTIME_RULES, dailyThresholdHours: 8 };
      const dailyHours: Record<string, number> = {
        '2026-02-16': 10, '2026-02-17': 10, '2026-02-18': 10,
        '2026-02-19': 10, '2026-02-20': 10,
      };
      const result = calculateWeeklyOvertime(dailyHours, rules);
      expect(result.regularHours).toBe(40);
      expect(result.dailyOvertimeHours).toBe(10);
      expect(result.weeklyOvertimeHours).toBe(0);
      assertHoursConserved(result, 50);
    });

    it('combined daily + weekly OT when both thresholds exceeded', () => {
      const rules: OvertimeRules = { ...DEFAULT_OVERTIME_RULES, dailyThresholdHours: 8 };
      const dailyHours: Record<string, number> = {
        '2026-02-16': 9, '2026-02-17': 9, '2026-02-18': 9,
        '2026-02-19': 9, '2026-02-20': 9, '2026-02-21': 6,
      };
      const result = calculateWeeklyOvertime(dailyHours, rules);
      expect(result.dailyOvertimeHours).toBe(5);
      expect(result.regularHours).toBe(40);
      expect(result.weeklyOvertimeHours).toBe(6);
      assertHoursConserved(result, 51);
    });

    it('handles double-time combined with weekly OT', () => {
      const rules: OvertimeRules = {
        ...DEFAULT_OVERTIME_RULES, dailyThresholdHours: 8, dailyDoubleThresholdHours: 12,
      };
      const dailyHours: Record<string, number> = {
        '2026-02-16': 14, '2026-02-17': 8, '2026-02-18': 8,
        '2026-02-19': 8, '2026-02-20': 8,
      };
      const result = calculateWeeklyOvertime(dailyHours, rules);
      expect(result.regularHours).toBe(40);
      expect(result.dailyOvertimeHours).toBe(4);
      expect(result.doubleTimeHours).toBe(2);
      expect(result.weeklyOvertimeHours).toBe(0);
      assertHoursConserved(result, 46);
    });

    it('handles empty daily hours', () => {
      const result = calculateWeeklyOvertime({}, DEFAULT_OVERTIME_RULES);
      expect(result.regularHours).toBe(0);
      expect(result.weeklyOvertimeHours).toBe(0);
      expect(result.dailyOvertimeHours).toBe(0);
      expect(result.doubleTimeHours).toBe(0);
    });

    it('handles custom 2.0x weekly multiplier (just verifies hours, not pay)', () => {
      const rules: OvertimeRules = { ...DEFAULT_OVERTIME_RULES, weeklyOtMultiplier: 2.0 };
      const dailyHours: Record<string, number> = {
        '2026-02-16': 10, '2026-02-17': 10, '2026-02-18': 10,
        '2026-02-19': 10, '2026-02-20': 10,
      };
      const result = calculateWeeklyOvertime(dailyHours, rules);
      expect(result.regularHours).toBe(40);
      expect(result.weeklyOvertimeHours).toBe(10);
    });
  });

  describe('applyOvertimeAdjustments', () => {
    it('moves hours from regular to overtime', () => {
      const base: OvertimeResult = { regularHours: 40, weeklyOvertimeHours: 0, dailyOvertimeHours: 0, doubleTimeHours: 0 };
      const adjustments: OvertimeAdjustment[] = [{
        employeeId: 'emp-1', punchDate: '2026-02-16',
        adjustmentType: 'regular_to_overtime', hours: 3, reason: 'Missed clock-out correction',
      }];
      const result = applyOvertimeAdjustments(base, adjustments);
      expect(result.regularHours).toBe(37);
      expect(result.weeklyOvertimeHours).toBe(3);
    });

    it('moves hours from overtime to regular', () => {
      const base: OvertimeResult = { regularHours: 40, weeklyOvertimeHours: 5, dailyOvertimeHours: 0, doubleTimeHours: 0 };
      const adjustments: OvertimeAdjustment[] = [{
        employeeId: 'emp-1', punchDate: '2026-02-16',
        adjustmentType: 'overtime_to_regular', hours: 2, reason: 'Hours were lunch',
      }];
      const result = applyOvertimeAdjustments(base, adjustments);
      expect(result.regularHours).toBe(42);
      expect(result.weeklyOvertimeHours).toBe(3);
    });

    it('caps regular_to_overtime at available regular hours', () => {
      const base: OvertimeResult = { regularHours: 5, weeklyOvertimeHours: 0, dailyOvertimeHours: 0, doubleTimeHours: 0 };
      const adjustments: OvertimeAdjustment[] = [{
        employeeId: 'emp-1', punchDate: '2026-02-16',
        adjustmentType: 'regular_to_overtime', hours: 10, reason: 'Test cap',
      }];
      const result = applyOvertimeAdjustments(base, adjustments);
      expect(result.regularHours).toBe(0);
      expect(result.weeklyOvertimeHours).toBe(5);
    });

    it('caps overtime_to_regular at available weekly OT hours', () => {
      const base: OvertimeResult = { regularHours: 40, weeklyOvertimeHours: 3, dailyOvertimeHours: 0, doubleTimeHours: 0 };
      const adjustments: OvertimeAdjustment[] = [{
        employeeId: 'emp-1', punchDate: '2026-02-16',
        adjustmentType: 'overtime_to_regular', hours: 10, reason: 'Test cap',
      }];
      const result = applyOvertimeAdjustments(base, adjustments);
      expect(result.regularHours).toBe(43);
      expect(result.weeklyOvertimeHours).toBe(0);
    });

    it('applies multiple adjustments sequentially', () => {
      const base: OvertimeResult = { regularHours: 40, weeklyOvertimeHours: 5, dailyOvertimeHours: 0, doubleTimeHours: 0 };
      const adjustments: OvertimeAdjustment[] = [
        { employeeId: 'emp-1', punchDate: '2026-02-16', adjustmentType: 'overtime_to_regular', hours: 2, reason: 'a' },
        { employeeId: 'emp-1', punchDate: '2026-02-17', adjustmentType: 'regular_to_overtime', hours: 1, reason: 'b' },
      ];
      const result = applyOvertimeAdjustments(base, adjustments);
      expect(result.regularHours).toBe(41);
      expect(result.weeklyOvertimeHours).toBe(4);
    });

    it('returns unchanged result when no adjustments', () => {
      const base: OvertimeResult = { regularHours: 40, weeklyOvertimeHours: 5, dailyOvertimeHours: 2, doubleTimeHours: 1 };
      const result = applyOvertimeAdjustments(base, []);
      expect(result).toEqual(base);
    });
  });

  describe('calculateOvertimePay', () => {
    it('calculates pay with weekly OT only (tips excluded)', () => {
      const hours: OvertimeResult = { regularHours: 40, weeklyOvertimeHours: 5, dailyOvertimeHours: 0, doubleTimeHours: 0 };
      const result = calculateOvertimePay(hours, 1500, 5000, DEFAULT_OVERTIME_RULES);
      expect(result.regularPay).toBe(40 * 1500);
      expect(result.overtimePay).toBe(5 * 1500 * 1.5);
      expect(result.doubleTimePay).toBe(0);
      expect(result.totalGrossPay).toBe(60000 + 11250);
    });

    it('calculates pay with daily OT (tips excluded)', () => {
      const hours: OvertimeResult = { regularHours: 40, weeklyOvertimeHours: 0, dailyOvertimeHours: 5, doubleTimeHours: 0 };
      const rules: OvertimeRules = { ...DEFAULT_OVERTIME_RULES, dailyOtMultiplier: 1.5 };
      const result = calculateOvertimePay(hours, 2000, 0, rules);
      expect(result.regularPay).toBe(40 * 2000);
      expect(result.overtimePay).toBe(5 * 2000 * 1.5);
      expect(result.doubleTimePay).toBe(0);
    });

    it('calculates pay with double-time', () => {
      const hours: OvertimeResult = { regularHours: 8, weeklyOvertimeHours: 0, dailyOvertimeHours: 4, doubleTimeHours: 2 };
      const rules: OvertimeRules = { ...DEFAULT_OVERTIME_RULES, dailyThresholdHours: 8, dailyDoubleThresholdHours: 12 };
      const result = calculateOvertimePay(hours, 1500, 0, rules);
      expect(result.regularPay).toBe(8 * 1500);
      expect(result.overtimePay).toBe(4 * 1500 * 1.5);
      expect(result.doubleTimePay).toBe(2 * 1500 * 2.0);
    });

    it('includes tips in OT rate when excludeTipsFromOtRate is false', () => {
      const hours: OvertimeResult = { regularHours: 40, weeklyOvertimeHours: 5, dailyOvertimeHours: 0, doubleTimeHours: 0 };
      const rules: OvertimeRules = { ...DEFAULT_OVERTIME_RULES, excludeTipsFromOtRate: false };
      const result = calculateOvertimePay(hours, 1500, 45000, rules);
      // Tip rate = 45000 / 45 h = 1000/h. The tips are paid in full as tipsOwed,
      // so the tip part of the OT hours gets only the 0.5x premium.
      expect(result.regularPay).toBe(40 * 1500);
      expect(result.overtimePay).toBe(5 * 1500 * 1.5 + 5 * 1000 * 0.5);
    });

    it('handles zero hours', () => {
      const hours: OvertimeResult = { regularHours: 0, weeklyOvertimeHours: 0, dailyOvertimeHours: 0, doubleTimeHours: 0 };
      const result = calculateOvertimePay(hours, 1500, 0, DEFAULT_OVERTIME_RULES);
      expect(result.regularPay).toBe(0);
      expect(result.overtimePay).toBe(0);
      expect(result.doubleTimePay).toBe(0);
      expect(result.totalGrossPay).toBe(0);
    });

    it('uses weekly multiplier for weekly OT and daily multiplier for daily OT', () => {
      const hours: OvertimeResult = { regularHours: 35, weeklyOvertimeHours: 3, dailyOvertimeHours: 5, doubleTimeHours: 0 };
      const rules: OvertimeRules = {
        ...DEFAULT_OVERTIME_RULES, weeklyThresholdHours: 35, weeklyOtMultiplier: 2.0,
        dailyThresholdHours: 8, dailyOtMultiplier: 1.5,
      };
      const result = calculateOvertimePay(hours, 1000, 0, rules);
      expect(result.regularPay).toBe(35 * 1000);
      expect(result.overtimePay).toBe(6000 + 7500); // weekly: 3*1000*2.0, daily: 5*1000*1.5
    });
  });

  describe('tip part of the OT rate (FLSA regular-rate method)', () => {
    // The tips are paid in full as tipsOwed, outside grossPay. Thus the tip
    // part of an OT hour gets only (multiplier - 1) x the tip rate.
    const tipsInRate: OvertimeRules = { ...DEFAULT_OVERTIME_RULES, excludeTipsFromOtRate: false };
    const weekly45: OvertimeResult = {
      regularHours: 40, weeklyOvertimeHours: 5, dailyOvertimeHours: 0, doubleTimeHours: 0,
    };

    it('pays the tip part of weekly OT hours at (multiplier - 1)', () => {
      // 45 h at 1000/h, 45000 tips -> tip rate 1000/h. OT: 5 x 1500 + 5 x 500.
      const result = calculateOvertimePay(weekly45, 1000, 45000, tipsInRate);
      expect(result.regularPay).toBe(40000);
      expect(result.overtimePay).toBe(10000);
      expect(result.doubleTimePay).toBe(0);
      expect(result.totalGrossPay).toBe(50000);
      expect(result.commissionOtPremium).toBe(0);
    });

    it('pays the tip part of daily OT and double time at (multiplier - 1)', () => {
      // 14 h, 14000 tips -> tip rate 1000/h.
      // OT: 4 x 1500 x 1.5 + 4 x 1000 x 0.5 = 9000 + 2000.
      // DT: 2 x 1500 x 2.0 + 2 x 1000 x 1.0 = 6000 + 2000.
      const hours: OvertimeResult = { regularHours: 8, weeklyOvertimeHours: 0, dailyOvertimeHours: 4, doubleTimeHours: 2 };
      const rules: OvertimeRules = { ...tipsInRate, dailyThresholdHours: 8, dailyDoubleThresholdHours: 12 };
      const result = calculateOvertimePay(hours, 1500, 14000, rules);
      expect(result.regularPay).toBe(12000);
      expect(result.overtimePay).toBe(11000);
      expect(result.doubleTimePay).toBe(8000);
      expect(result.totalGrossPay).toBe(31000);
      expect(result.commissionOtPremium).toBe(0);
    });

    it('adds the tip premium and the commission premium', () => {
      // Tip rate 1000/h and commission rate 1000/h. Each premium = 5 x 1000 x 0.5.
      const result = calculateOvertimePay(weekly45, 1000, 45000, tipsInRate, 45000);
      expect(result.commissionOtPremium).toBe(2500);
      expect(result.overtimePay).toBe(7500 + 2500 + 2500);
      expect(result.totalGrossPay).toBe(40000 + 12500);
    });

    it('ignores the tips when excludeTipsFromOtRate is true', () => {
      const hours: OvertimeResult = { regularHours: 8, weeklyOvertimeHours: 3, dailyOvertimeHours: 4, doubleTimeHours: 2 };
      const rules: OvertimeRules = {
        ...DEFAULT_OVERTIME_RULES, excludeTipsFromOtRate: true,
        dailyThresholdHours: 8, dailyDoubleThresholdHours: 12,
      };
      const withTips = calculateOvertimePay(hours, 1500, 45000, rules);
      const noTips = calculateOvertimePay(hours, 1500, 0, rules);
      expect(withTips).toEqual(noTips);
    });
  });

  describe('calculateEmployeeOvertime', () => {
    it('skips OT calculation for exempt employees', () => {
      const dailyHours: Record<string, number> = {
        '2026-02-16': 10, '2026-02-17': 10, '2026-02-18': 10,
        '2026-02-19': 10, '2026-02-20': 10,
      };
      const result = calculateEmployeeOvertime({
        dailyHours, rules: DEFAULT_OVERTIME_RULES, isExempt: true,
        hourlyRateCents: 1500, totalTipsCents: 0, adjustments: [],
      });
      expect(result.hours.regularHours).toBe(50);
      expect(result.hours.weeklyOvertimeHours).toBe(0);
      expect(result.hours.dailyOvertimeHours).toBe(0);
      expect(result.hours.doubleTimeHours).toBe(0);
      expect(result.pay.overtimePay).toBe(0);
      expect(result.pay.regularPay).toBe(50 * 1500);
    });

    it('calculates full OT pipeline for non-exempt employees', () => {
      const dailyHours: Record<string, number> = {
        '2026-02-16': 9, '2026-02-17': 9, '2026-02-18': 9,
        '2026-02-19': 9, '2026-02-20': 9,
      };
      const result = calculateEmployeeOvertime({
        dailyHours, rules: DEFAULT_OVERTIME_RULES, isExempt: false,
        hourlyRateCents: 2000, totalTipsCents: 0, adjustments: [],
      });
      expect(result.hours.regularHours).toBe(40);
      expect(result.hours.weeklyOvertimeHours).toBe(5);
      expect(result.pay.regularPay).toBe(40 * 2000);
      expect(result.pay.overtimePay).toBe(5 * 2000 * 1.5);
    });

    it('applies adjustments after OT calculation for non-exempt', () => {
      const dailyHours: Record<string, number> = {
        '2026-02-16': 9, '2026-02-17': 9, '2026-02-18': 9,
        '2026-02-19': 9, '2026-02-20': 9,
      };
      const adjustments: OvertimeAdjustment[] = [{
        employeeId: 'emp-1', punchDate: '2026-02-16',
        adjustmentType: 'overtime_to_regular', hours: 2, reason: 'Correction',
      }];
      const result = calculateEmployeeOvertime({
        dailyHours, rules: DEFAULT_OVERTIME_RULES, isExempt: false,
        hourlyRateCents: 2000, totalTipsCents: 0, adjustments,
      });
      expect(result.hours.regularHours).toBe(42);
      expect(result.hours.weeklyOvertimeHours).toBe(3);
    });

    it('uses default rules when none provided', () => {
      const dailyHours: Record<string, number> = { '2026-02-16': 42 };
      const result = calculateEmployeeOvertime({
        dailyHours, isExempt: false, hourlyRateCents: 1000,
        totalTipsCents: 0, adjustments: [],
      });
      expect(result.hours.regularHours).toBe(40);
      expect(result.hours.weeklyOvertimeHours).toBe(2);
    });
  });

  describe('Integration: calculateEmployeeOvertime with realistic scenarios', () => {
    it('CA restaurant: daily 8hr + weekly 40hr + double-time 12hr', () => {
      const rules: OvertimeRules = {
        weeklyThresholdHours: 40, weeklyOtMultiplier: 1.5,
        dailyThresholdHours: 8, dailyOtMultiplier: 1.5,
        dailyDoubleThresholdHours: 12, dailyDoubleMultiplier: 2.0,
        excludeTipsFromOtRate: true,
      };
      const dailyHours: Record<string, number> = {
        '2026-02-16': 14, '2026-02-17': 8, '2026-02-18': 8,
        '2026-02-19': 8, '2026-02-20': 8, '2026-02-21': 4,
      };
      const result = calculateEmployeeOvertime({
        dailyHours, rules, isExempt: false,
        hourlyRateCents: 2000, totalTipsCents: 10000, adjustments: [],
      });
      expect(result.hours.regularHours).toBe(40);
      expect(result.hours.dailyOvertimeHours).toBe(4);
      expect(result.hours.doubleTimeHours).toBe(2);
      expect(result.hours.weeklyOvertimeHours).toBe(4);
      assertHoursConserved(result.hours, 50);
      expect(result.pay.regularPay).toBe(80000);
      expect(result.pay.overtimePay).toBe(24000);
      expect(result.pay.doubleTimePay).toBe(8000);
      expect(result.pay.totalGrossPay).toBe(112000);
    });

    it('federal-only restaurant: weekly 40hr, no daily OT', () => {
      const dailyHours: Record<string, number> = {
        '2026-02-16': 12, '2026-02-17': 12, '2026-02-18': 12,
        '2026-02-19': 12, '2026-02-20': 4,
      };
      const result = calculateEmployeeOvertime({
        dailyHours, rules: DEFAULT_OVERTIME_RULES, isExempt: false,
        hourlyRateCents: 1500, totalTipsCents: 0, adjustments: [],
      });
      expect(result.hours.regularHours).toBe(40);
      expect(result.hours.weeklyOvertimeHours).toBe(12);
      expect(result.hours.dailyOvertimeHours).toBe(0);
      expect(result.hours.doubleTimeHours).toBe(0);
      assertHoursConserved(result.hours, 52);
      expect(result.pay.regularPay).toBe(60000);
      expect(result.pay.overtimePay).toBe(12 * 1500 * 1.5);
    });
  });

  describe('commission OT premium (D7)', () => {
    const fiveNineHourDays = {
      '2026-03-02': 9, '2026-03-03': 9, '2026-03-04': 9, '2026-03-05': 9, '2026-03-06': 9,
    };

    it('adds the weekly OT premium to overtimePay', () => {
      // 45 h, $450 commission -> $10.00/h commission rate. 5 OT h x 0.5 x 1000 = 2500.
      const result = calculateEmployeeOvertime({
        dailyHours: fiveNineHourDays,
        isExempt: false,
        hourlyRateCents: 1500,
        totalTipsCents: 0,
        adjustments: [],
        commissionCents: 45000,
      });
      expect(result.hours.weeklyOvertimeHours).toBe(5);
      expect(result.pay.regularPay).toBe(60000);
      expect(result.pay.commissionOtPremium).toBe(2500);
      expect(result.pay.overtimePay).toBe(11250 + 2500);
      expect(result.pay.doubleTimePay).toBe(0);
      expect(result.pay.totalGrossPay).toBe(60000 + 11250 + 2500);
    });

    it('adds the daily OT premium to overtimePay', () => {
      const hours: OvertimeResult = { regularHours: 40, weeklyOvertimeHours: 0, dailyOvertimeHours: 5, doubleTimeHours: 0 };
      const result = calculateOvertimePay(hours, 2000, 0, DEFAULT_OVERTIME_RULES, 45000);
      expect(result.commissionOtPremium).toBe(2500);
      expect(result.overtimePay).toBe(15000 + 2500);
      expect(result.doubleTimePay).toBe(0);
    });

    it('rounds the weekly and daily OT parts once, as one sum', () => {
      // Rate = 10000 / 45 = 222.22/h. (2 x 0.5 + 3 x 0.5) x 222.22 = 555.56 -> 556.
      const hours: OvertimeResult = { regularHours: 40, weeklyOvertimeHours: 2, dailyOvertimeHours: 3, doubleTimeHours: 0 };
      const result = calculateOvertimePay(hours, 1500, 0, DEFAULT_OVERTIME_RULES, 10000);
      expect(result.commissionOtPremium).toBe(556);
      expect(result.overtimePay).toBe(2 * 1500 * 1.5 + 3 * 1500 * 1.5 + 556);
    });

    it('adds the double-time premium to doubleTimePay', () => {
      // 14 h, $140 commission -> $10.00/h. OT: 4 x 0.5 x 1000 = 2000. DT: 2 x 1.0 x 1000 = 2000.
      const hours: OvertimeResult = { regularHours: 8, weeklyOvertimeHours: 0, dailyOvertimeHours: 4, doubleTimeHours: 2 };
      const rules: OvertimeRules = { ...DEFAULT_OVERTIME_RULES, dailyThresholdHours: 8, dailyDoubleThresholdHours: 12 };
      const result = calculateOvertimePay(hours, 1500, 0, rules, 14000);
      expect(result.overtimePay).toBe(9000 + 2000);
      expect(result.doubleTimePay).toBe(6000 + 2000);
      expect(result.commissionOtPremium).toBe(4000);
      expect(result.totalGrossPay).toBe(12000 + 11000 + 8000);
    });

    it('gives no premium to an exempt employee', () => {
      const result = calculateEmployeeOvertime({
        dailyHours: { ...fiveNineHourDays, '2026-03-07': 5 },
        isExempt: true,
        hourlyRateCents: 1500,
        totalTipsCents: 0,
        adjustments: [],
        commissionCents: 50000,
      });
      expect(result.pay.commissionOtPremium).toBe(0);
      expect(result.pay.overtimePay).toBe(0);
      expect(result.pay.doubleTimePay).toBe(0);
      expect(result.pay.totalGrossPay).toBe(50 * 1500);
    });

    it('gives no premium and no NaN when there are zero hours', () => {
      const hours: OvertimeResult = { regularHours: 0, weeklyOvertimeHours: 0, dailyOvertimeHours: 0, doubleTimeHours: 0 };
      const result = calculateOvertimePay(hours, 1500, 0, DEFAULT_OVERTIME_RULES, 10000);
      expect(result.commissionOtPremium).toBe(0);
      expect(result.overtimePay).toBe(0);
      expect(result.doubleTimePay).toBe(0);
      expect(result.totalGrossPay).toBe(0);
    });

    it('applies the premium when excludeTipsFromOtRate is true', () => {
      const hours: OvertimeResult = { regularHours: 40, weeklyOvertimeHours: 5, dailyOvertimeHours: 0, doubleTimeHours: 0 };
      const rules: OvertimeRules = { ...DEFAULT_OVERTIME_RULES, excludeTipsFromOtRate: true };
      const result = calculateOvertimePay(hours, 1500, 45000, rules, 45000);
      expect(result.commissionOtPremium).toBe(2500);
      expect(result.overtimePay).toBe(11250 + 2500);
    });

    it('keeps the premium apart from the tip rate when excludeTipsFromOtRate is false', () => {
      // Tip rate = 1000/h and commission rate = 1000/h. Each gets 5 h x 0.5 = 2500.
      // commissionOtPremium holds the commission part only.
      const hours: OvertimeResult = { regularHours: 40, weeklyOvertimeHours: 5, dailyOvertimeHours: 0, doubleTimeHours: 0 };
      const rules: OvertimeRules = { ...DEFAULT_OVERTIME_RULES, excludeTipsFromOtRate: false };
      const result = calculateOvertimePay(hours, 1500, 45000, rules, 45000);
      expect(result.commissionOtPremium).toBe(2500);
      expect(result.overtimePay).toBe(5 * 1500 * 1.5 + 2500 + 2500);
    });

    it('changes nothing when commissionCents is 0 or omitted', () => {
      const hours: OvertimeResult = { regularHours: 8, weeklyOvertimeHours: 3, dailyOvertimeHours: 4, doubleTimeHours: 2 };
      const rules: OvertimeRules = { ...DEFAULT_OVERTIME_RULES, excludeTipsFromOtRate: false };
      const omitted = calculateOvertimePay(hours, 1500, 9000, rules);
      const zero = calculateOvertimePay(hours, 1500, 9000, rules, 0);
      expect(zero).toEqual(omitted);
      expect(omitted.commissionOtPremium).toBe(0);

      const viaEmployee = calculateEmployeeOvertime({
        dailyHours: fiveNineHourDays,
        isExempt: false,
        hourlyRateCents: 1500,
        totalTipsCents: 0,
        adjustments: [],
      });
      expect(viaEmployee.pay.commissionOtPremium).toBe(0);
      expect(viaEmployee.pay.overtimePay).toBe(11250);
      expect(viaEmployee.pay.totalGrossPay).toBe(71250);
    });
  });
});
