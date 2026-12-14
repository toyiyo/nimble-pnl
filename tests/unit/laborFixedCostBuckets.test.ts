import { describe, expect, it } from 'vitest';

import {
  calculateActualLaborCost,
  calculateHoursPerEmployee,
  calculateScheduledLaborCost,
} from '@/services/laborCalculations';
import type {
  CompensationHistoryEntry,
  LaborEmployee,
  LaborTimePunch,
} from '../../supabase/functions/_shared/labor/types';

/**
 * Salary and contractor cost must follow the compensation type in effect on
 * each day. The bucket `employees` count and the bucket `cost` must come from
 * the same set of employees.
 */
const CHI = 'America/Chicago';
// Day tokens: local midnight of the first and last day of the period.
const PERIOD_START = new Date(2026, 10, 23);
const PERIOD_END = new Date(2026, 11, 6, 23, 59, 59, 999);
// Instants: calculateHoursPerEmployee takes the restaurant-local bounds.
const WINDOW_START = new Date('2026-11-23T06:00:00Z');
const WINDOW_END = new Date('2026-12-07T05:59:59.999Z');

function employee(overrides: Partial<LaborEmployee> = {}): LaborEmployee {
  return {
    id: 'emp-1',
    restaurant_id: 'rest-1',
    name: 'Test Employee',
    position: 'Server',
    status: 'active',
    is_active: true,
    compensation_type: 'hourly',
    hourly_rate: 1000,
    ...overrides,
  };
}

function history(
  rows: Array<Pick<CompensationHistoryEntry, 'compensation_type' | 'amount_cents' | 'effective_date'> &
    Partial<CompensationHistoryEntry>>,
): CompensationHistoryEntry[] {
  return rows.map((row, i) => ({
    id: `h-${i}`,
    employee_id: 'emp-1',
    restaurant_id: 'rest-1',
    pay_period_type: null,
    created_at: `${row.effective_date}T00:00:00Z`,
    ...row,
  })) as CompensationHistoryEntry[];
}

function punch(employeeId: string, type: LaborTimePunch['punch_type'], time: string): LaborTimePunch {
  return {
    id: `${employeeId}-${type}-${time}`,
    restaurant_id: 'rest-1',
    employee_id: employeeId,
    punch_type: type,
    punch_time: time,
  } as LaborTimePunch;
}

describe('salary bucket follows the type in effect each day', () => {
  it('charges no salary to an hourly employee with a stale salary history row', () => {
    // The production shape: hourly rows, then a newer salary row with no
    // pay_period_type. The record still holds the old weekly pay period.
    const alejandra = employee({
      id: 'emp-1',
      compensation_type: 'hourly',
      hourly_rate: 1000,
      salary_amount: 60000,
      pay_period_type: 'weekly',
      compensation_history: history([
        { compensation_type: 'hourly', amount_cents: 1000, effective_date: '2026-03-01' },
        { compensation_type: 'salary', amount_cents: 60000, effective_date: '2026-04-11' },
      ]),
    });

    const { breakdown, dailyCosts } = calculateActualLaborCost([alejandra], [], PERIOD_START, PERIOD_END, CHI);

    expect(breakdown.salary.cost).toBe(0);
    expect(breakdown.salary.employees).toBe(0);
    expect(breakdown.total).toBe(0);
    expect(dailyCosts.every((d) => d.salary_cost === 0)).toBe(true);

    const [summary] = calculateHoursPerEmployee([alejandra], [], WINDOW_START, WINDOW_END, CHI);
    expect(summary.total_cost_cents).toBe(0);
  });

  it('charges salary only on salaried days after a mid-period switch to hourly', () => {
    // $700/week salary = $100/day until 2026-11-29. Hourly $10 from 11-30.
    const switcher = employee({
      id: 'emp-2',
      compensation_type: 'hourly',
      hourly_rate: 1000,
      compensation_history: history([
        { compensation_type: 'salary', amount_cents: 70000, pay_period_type: 'weekly', effective_date: '2026-01-01' },
        { compensation_type: 'hourly', amount_cents: 1000, effective_date: '2026-11-30' },
      ]),
    });
    // 2026-12-01 09:00-17:00 CST = 15:00Z-23:00Z, 8 h.
    const punches = [
      punch('emp-2', 'clock_in', '2026-12-01T15:00:00Z'),
      punch('emp-2', 'clock_out', '2026-12-01T23:00:00Z'),
    ];

    const { breakdown, dailyCosts } = calculateActualLaborCost([switcher], punches, PERIOD_START, PERIOD_END, CHI);
    const byDay = Object.fromEntries(dailyCosts.map((d) => [d.date, d]));

    expect(byDay['2026-11-23'].salary_cost).toBeCloseTo(100, 6);
    expect(byDay['2026-11-29'].salary_cost).toBeCloseTo(100, 6);
    expect(byDay['2026-11-30'].salary_cost).toBe(0);
    expect(byDay['2026-12-06'].salary_cost).toBe(0);
    expect(byDay['2026-12-01'].hourly_cost).toBeCloseTo(80, 6);
    expect(breakdown.salary.cost).toBeCloseTo(700, 6);
    expect(breakdown.salary.employees).toBe(1);
    expect(breakdown.salary.daysScheduled).toBe(7);
    expect(breakdown.hourly.cost).toBeCloseTo(80, 6);

    const [summary] = calculateHoursPerEmployee([switcher], punches, WINDOW_START, WINDOW_END, CHI);
    expect(summary.total_cost_cents).toBe(70000 + 8000);
  });

  it('counts a current salaried employee once in the salary bucket', () => {
    const salaried = employee({
      id: 'emp-3',
      compensation_type: 'salary',
      salary_amount: 140000,
      pay_period_type: 'bi-weekly',
    });

    const { breakdown } = calculateActualLaborCost([salaried], [], PERIOD_START, PERIOD_END, CHI);

    expect(breakdown.salary.employees).toBe(1);
    expect(breakdown.salary.cost).toBeCloseTo(1400, 6);
  });

  it('counts only employees with cost in the daily_rate bucket', () => {
    const idle = employee({ id: 'emp-4', compensation_type: 'daily_rate', daily_rate_amount: 10000 });

    const { breakdown } = calculateActualLaborCost([idle], [], PERIOD_START, PERIOD_END, CHI);

    expect(breakdown.daily_rate.cost).toBe(0);
    expect(breakdown.daily_rate.employees).toBe(0);
  });

  it('counts only salaried employees with cost in the scheduled salary bucket', () => {
    // Salaried now, but the salary starts after the period: no cost in it.
    const futureSalary = employee({
      id: 'emp-5',
      compensation_type: 'salary',
      salary_amount: 140000,
      pay_period_type: 'bi-weekly',
      compensation_history: history([
        { compensation_type: 'hourly', amount_cents: 1000, effective_date: '2026-01-01' },
        { compensation_type: 'salary', amount_cents: 140000, pay_period_type: 'bi-weekly', effective_date: '2026-12-20' },
      ]),
    });
    const salaried = employee({ id: 'emp-3', compensation_type: 'salary', salary_amount: 140000, pay_period_type: 'bi-weekly' });

    const { breakdown } = calculateScheduledLaborCost([], [futureSalary, salaried], PERIOD_START, PERIOD_END, CHI);

    expect(breakdown.salary.cost).toBeCloseTo(1400, 6);
    expect(breakdown.salary.employees).toBe(1);
  });

  it('charges a daily rate only for the days in the range', () => {
    // $150/day. In 23:00, break 23:30 to 00:30, out 01:30 (UTC).
    const daily = employee({ id: 'emp-6', compensation_type: 'daily_rate', daily_rate_amount: 15000 });
    const punches = [
      punch('emp-6', 'clock_in', '2026-11-25T23:00:00Z'),
      punch('emp-6', 'break_start', '2026-11-25T23:30:00Z'),
      punch('emp-6', 'break_end', '2026-11-26T00:30:00Z'),
      punch('emp-6', 'clock_out', '2026-11-26T01:30:00Z'),
    ];
    const oneDay = calculateHoursPerEmployee(
      [daily], punches, new Date('2026-11-25T00:00:00Z'), new Date('2026-11-25T23:59:59.999Z'), 'UTC',
    );
    const twoDays = calculateHoursPerEmployee(
      [daily], punches, new Date('2026-11-25T00:00:00Z'), new Date('2026-11-26T23:59:59.999Z'), 'UTC',
    );
    const aggregate = calculateActualLaborCost(
      [daily], punches, new Date(2026, 10, 25), new Date(2026, 10, 25, 23, 59, 59, 999), 'UTC',
    );

    expect(oneDay[0].total_cost_cents).toBe(15000);
    expect(oneDay[0].total_cost_cents).toBe(Math.round(aggregate.breakdown.daily_rate.cost * 100));
    expect(twoDays[0].total_cost_cents).toBe(30000);
  });

  it('charges no daily rate for a shift with no time', () => {
    const daily = employee({ id: 'emp-7', compensation_type: 'daily_rate', daily_rate_amount: 10000 });
    const punches = [
      punch('emp-7', 'clock_in', '2026-12-01T15:00:00Z'),
      punch('emp-7', 'clock_out', '2026-12-01T15:00:00Z'),
    ];

    const [summary] = calculateHoursPerEmployee([daily], punches, WINDOW_START, WINDOW_END, CHI);
    const { breakdown } = calculateActualLaborCost([daily], punches, PERIOD_START, PERIOD_END, CHI);

    expect(summary.total_cost_cents).toBe(0);
    expect(summary.days_worked).toBe(0);
    expect(breakdown.daily_rate.cost).toBe(0);
  });

  it('gives a salary bucket equal to the sum of the rounded employee totals', () => {
    // 100000 cents a week is 14285.71 cents a day. Each employee rounds to 14286.
    const a = employee({ id: 'emp-8', compensation_type: 'salary', salary_amount: 100000, pay_period_type: 'weekly' });
    const b = employee({ id: 'emp-9', compensation_type: 'salary', salary_amount: 100000, pay_period_type: 'weekly' });
    const dayStart = new Date(2026, 11, 1);
    const dayEnd = new Date(2026, 11, 1, 23, 59, 59, 999);

    const rows = calculateHoursPerEmployee(
      [a, b], [], new Date('2026-12-01T06:00:00Z'), new Date('2026-12-02T05:59:59.999Z'), CHI,
    );
    const { breakdown } = calculateActualLaborCost([a, b], [], dayStart, dayEnd, CHI);

    expect(rows.map((r) => r.total_cost_cents)).toEqual([14286, 14286]);
    expect(Math.round(breakdown.salary.cost * 100)).toBe(28572);
  });
});
