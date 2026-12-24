import { describe, it, expect } from 'vitest';
import {
  DEFAULT_OVERTIME_RULES,
  calculateOvertimePay,
  type OvertimeRules,
  type OvertimeResult,
} from '@/lib/overtimeCalculations';

// 45 h at $10/h, $450 weekly tips, 1.5x weekly OT, tips in the OT rate.
// Tip rate = $450 / 45 h = $10/h. The tips are paid in full as tipsOwed.
// FLSA regular-rate method: OT hours get the hourly part at 1.5x and only
// the half-time premium on the tip part: 5 * (1000 * 1.5 + 1000 * 0.5).
describe('calculateOvertimePay — tip part of the OT rate (confirm)', () => {
  const hours: OvertimeResult = {
    regularHours: 40, weeklyOvertimeHours: 5, dailyOvertimeHours: 0, doubleTimeHours: 0,
  };
  const rules: OvertimeRules = { ...DEFAULT_OVERTIME_RULES, excludeTipsFromOtRate: false };

  // it.fails: the current code pays 15000. Task 1 of the plan changes this to a
  // normal test, and Task 2 fixes the formula.
  it.fails('pays the tip part of OT hours at (multiplier - 1)', () => {
    const result = calculateOvertimePay(hours, 1000, 45000, rules);
    expect(result.regularPay).toBe(40000);
    expect(result.overtimePay).toBe(10000);
  });
});
