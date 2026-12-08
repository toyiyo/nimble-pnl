/**
 * Compensation Calculations Utilities
 *
 * Functions for calculating daily labor costs for different compensation types:
 * - Hourly employees: hours worked × hourly rate
 * - Salaried employees: salary ÷ days in pay period
 * - Contractors: payment amount ÷ days in interval (or per project)
 *
 * All monetary values are in CENTS to avoid floating point issues.
 */

import type {
  LaborEmployee,
  CompensationType,
  PayPeriodType,
  ContractorPaymentInterval,
  DailyLaborAllocation,
  LaborCostBreakdown,
  CompensationSummary,
  CompensationHistoryEntry,
} from './types.ts';
import { toDateOnlyString, parseDateOnly } from './dateOnly.ts';

// ============================================================================
// Constants
// ============================================================================

/** Average days per pay period type (for salary allocation) */
export const DAYS_PER_PAY_PERIOD: Record<PayPeriodType, number> = {
  weekly: 7,
  'bi-weekly': 14,
  'semi-monthly': 15.22, // Average days per semi-monthly period (365.25 / 24)
  monthly: 30.44, // Average days per month (365.25 / 12)
};

/** Average days per contractor payment interval */
export const DAYS_PER_CONTRACTOR_INTERVAL: Record<
  Exclude<ContractorPaymentInterval, 'per-job'>,
  number
> = {
  weekly: 7,
  'bi-weekly': 14,
  monthly: 30.44,
};

// ============================================================================
// Compensation History Helpers
// ============================================================================

function normalizeDateString(input: string | Date): string {
  // These values are always calendar days (hire/termination dates,
  // compensation-history effective dates, pay-period boundaries) — never a
  // moment in time — so we serialize local calendar fields, never
  // `.toISOString()` (which shifts the day for viewers ahead of UTC, e.g.
  // Pacific/Auckland, once `input` is a Date built at local midnight).
  if (typeof input === 'string') {
    // Already a calendar-day string (e.g. '2024-01-15'); take it as-is
    // rather than round-tripping through `new Date()`.
    return input.slice(0, 10);
  }
  return toDateOnlyString(input);
}

/** Milliseconds of an ISO timestamp, or -Infinity when it is missing or unparseable. */
function createdAtMs(entry: CompensationHistoryEntry): number {
  const ms = entry.created_at ? Date.parse(entry.created_at) : Number.NaN;
  return Number.isNaN(ms) ? Number.NEGATIVE_INFINITY : ms;
}

// The engines resolve one employee for each day of a range. Sort each history
// array once. The key is the array, and the cached copy keeps its length, so
// an array that grows in place sorts again.
const sortedHistoryCache = new WeakMap<CompensationHistoryEntry[], CompensationHistoryEntry[]>();

/**
 * Newest first: `effective_date` descending, then `created_at` descending.
 * The tie-break makes the entry created last win when two entries share an
 * effective date, whatever order the query returns them in.
 */
function getSortedHistory(employee: LaborEmployee): CompensationHistoryEntry[] {
  const history = employee.compensation_history;
  if (!history || history.length === 0) return [];
  const cached = sortedHistoryCache.get(history);
  if (cached?.length === history.length) return cached;
  const sorted = sortHistory(history);
  sortedHistoryCache.set(history, sorted);
  return sorted;
}

function sortHistory(history: CompensationHistoryEntry[]): CompensationHistoryEntry[] {
  return [...history].sort((a, b) => {
    const byDate = b.effective_date.localeCompare(a.effective_date);
    if (byDate !== 0) return byDate;
    const aMs = createdAtMs(a);
    const bMs = createdAtMs(b);
    if (aMs === bMs) return 0;
    return bMs > aMs ? 1 : -1;
  });
}

export type CompensationSnapshot = {
  compensation_type: CompensationType;
  hourly_rate?: number;
  salary_amount?: number;
  pay_period_type?: PayPeriodType;
  contractor_payment_amount?: number;
  contractor_payment_interval?: ContractorPaymentInterval;
};

/**
 * The compensation types that `employee_compensation_history` can store. The
 * table CHECK (migration 20251216093000) allows only these types, so a change
 * to `daily_rate` writes no history row.
 */
const HISTORY_STORABLE_TYPES: ReadonlySet<CompensationType> = new Set<CompensationType>([
  'hourly',
  'salary',
  'contractor',
]);

/**
 * Resolve the compensation snapshot for an employee on a specific date.
 * Falls back to the employee's current fields when no history entry applies.
 *
 * Rules:
 * - Current type that history can store (hourly, salary, contractor): the
 *   entries newer than the newest entry of the current type are a stale tail.
 *   The resolver deletes them and then uses plain date order, so the older
 *   entries of other types keep the past type changes. When no entry has the
 *   current type, every entry is stale: the change to the current type wrote
 *   no history row, so the current record governs every date.
 * - Current type that history cannot store (daily_rate): no entry can have
 *   the current type, so a type mismatch does not make an entry stale. The
 *   resolver uses plain date order on all entries. The history does not record
 *   the date of the change to daily_rate. Thus the daily rate governs only the
 *   dates before the oldest entry, and an employee with no history. A date on
 *   or after an entry uses that entry, so a past day keeps its past rate.
 *   Limit: a day after the change to daily_rate also uses the newest entry
 *   until history can store a daily_rate row.
 */
export function resolveCompensationForDate(
  employee: LaborEmployee,
  targetDate: string | Date
): CompensationSnapshot {
  const dateStr = normalizeDateString(targetDate);
  const history = getSortedHistory(employee);
  let trusted = history;
  if (HISTORY_STORABLE_TYPES.has(employee.compensation_type)) {
    const newestCurrent = history.findIndex(
      h => h.compensation_type === employee.compensation_type
    );
    trusted = newestCurrent === -1 ? [] : history.slice(newestCurrent);
  }
  const entry = trusted.find(h => h.effective_date <= dateStr);

  const snapshot: CompensationSnapshot = {
    compensation_type: entry?.compensation_type || employee.compensation_type,
  };

  switch (snapshot.compensation_type) {
    case 'hourly':
      snapshot.hourly_rate = entry?.amount_cents ?? employee.hourly_rate;
      break;
    case 'salary':
      snapshot.salary_amount = entry?.amount_cents ?? employee.salary_amount;
      snapshot.pay_period_type =
        (entry?.pay_period_type as PayPeriodType | null) ?? employee.pay_period_type;
      break;
    case 'contractor':
      snapshot.contractor_payment_amount = entry?.amount_cents ?? employee.contractor_payment_amount;
      snapshot.contractor_payment_interval = employee.contractor_payment_interval;
      break;
  }

  return snapshot;
}

/**
 * Get an Employee object adjusted to the effective rate for a specific date
 */
export function getEmployeeSnapshotForDate<E extends LaborEmployee>(
  employee: E,
  targetDate: string | Date
): E {
  const snapshot = resolveCompensationForDate(employee, targetDate);

  return {
    ...employee,
    compensation_type: snapshot.compensation_type,
    hourly_rate: snapshot.hourly_rate ?? 0,
    salary_amount: snapshot.salary_amount,
    pay_period_type: snapshot.pay_period_type,
    contractor_payment_amount: snapshot.contractor_payment_amount,
    contractor_payment_interval: snapshot.contractor_payment_interval,
  };
}

/**
 * Calculate daily cost using the effective rate for the given date
 */
export function calculateEmployeeDailyCostForDate(
  employee: LaborEmployee,
  targetDate: string | Date,
  hoursWorked?: number
): number {
  const snapshot = getEmployeeSnapshotForDate(employee, targetDate);
  return calculateDailyLaborCost(snapshot, hoursWorked);
}

// ============================================================================
// Salary Calculations
// ============================================================================

/**
 * Calculate the daily allocation for a salaried employee
 *
 * @param salaryAmount - The salary amount in cents (per pay period)
 * @param payPeriodType - How often the employee is paid
 * @returns Daily allocation in cents (rounded to nearest cent)
 *
 * @example
 * // Weekly salary of $1,000 = $142.86/day
 * calculateDailySalaryAllocation(100000, 'weekly') // Returns 14286
 */
export function calculateDailySalaryAllocation(
  salaryAmount: number,
  payPeriodType: PayPeriodType
): number {
  const daysInPeriod = DAYS_PER_PAY_PERIOD[payPeriodType];
  return Math.round(salaryAmount / daysInPeriod);
}

/**
 * Calculate the effective hourly rate for a salaried employee
 * Useful for comparison and reporting
 *
 * @param salaryAmount - The salary amount in cents (per pay period)
 * @param payPeriodType - How often the employee is paid
 * @param hoursPerWeek - Expected hours worked per week (default: 40)
 * @returns Effective hourly rate in cents
 *
 * @example
 * // Weekly salary of $1,000 working 40 hrs/week = $25/hour
 * calculateEffectiveHourlyRate(100000, 'weekly', 40) // Returns 2500
 */
export function calculateEffectiveHourlyRate(
  salaryAmount: number,
  payPeriodType: PayPeriodType,
  hoursPerWeek: number = 40
): number {
  // Convert to annual salary
  let annualSalary: number;
  switch (payPeriodType) {
    case 'weekly':
      annualSalary = salaryAmount * 52;
      break;
    case 'bi-weekly':
      annualSalary = salaryAmount * 26;
      break;
    case 'semi-monthly':
      annualSalary = salaryAmount * 24;
      break;
    case 'monthly':
      annualSalary = salaryAmount * 12;
      break;
  }

  const hoursPerYear = hoursPerWeek * 52;
  return Math.round(annualSalary / hoursPerYear);
}

/**
 * Get the start and end dates for a pay period containing a given date
 *
 * @param date - The date to find the pay period for
 * @param payPeriodType - The type of pay period
 * @param payPeriodStartDay - Day the pay period starts (0=Sunday for weekly, 1=1st for monthly)
 * @returns Object with start and end dates as ISO strings
 */
export function getPayPeriodDates(
  date: Date,
  payPeriodType: PayPeriodType,
  payPeriodStartDay: number = 0
): { start: string; end: string } {
  const d = new Date(date);

  switch (payPeriodType) {
    case 'weekly': {
      const dayOfWeek = d.getDay();
      const daysToSubtract = (dayOfWeek - payPeriodStartDay + 7) % 7;
      const start = new Date(d);
      start.setDate(d.getDate() - daysToSubtract);
      const end = new Date(start);
      end.setDate(start.getDate() + 6);
      return {
        start: toDateOnlyString(start),
        end: toDateOnlyString(end),
      };
    }
    case 'bi-weekly': {
      // For bi-weekly, we need an anchor date. Using a fixed anchor (Jan 1, 2024 was a Monday)
      // The anchor defines the pay-period phase and is not currently configurable per restaurant.
      // `d` is a day token: read its local calendar fields and count whole
      // calendar days with UTC field math. A UTC-midnight anchor
      // (`new Date('2024-01-01')`) against a local-midnight `d` moves the
      // phase by one day for a host east of UTC.
      const daysSinceAnchor = Math.round(
        (Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) - Date.UTC(2024, 0, 1)) /
          (1000 * 60 * 60 * 24)
      );
      // Normalize modulo to non-negative value to handle dates before anchor correctly
      const daysIntoPeriod = ((daysSinceAnchor % 14) + 14) % 14;
      const start = new Date(d);
      start.setDate(d.getDate() - daysIntoPeriod);
      const end = new Date(start);
      end.setDate(start.getDate() + 13);
      return {
        start: toDateOnlyString(start),
        end: toDateOnlyString(end),
      };
    }
    case 'semi-monthly': {
      // Semi-monthly: 1st-15th or 16th-end of month
      const dayOfMonth = d.getDate();
      if (dayOfMonth <= 15) {
        const start = new Date(d.getFullYear(), d.getMonth(), 1);
        const end = new Date(d.getFullYear(), d.getMonth(), 15);
        return {
          start: toDateOnlyString(start),
          end: toDateOnlyString(end),
        };
      } else {
        const start = new Date(d.getFullYear(), d.getMonth(), 16);
        const end = new Date(d.getFullYear(), d.getMonth() + 1, 0);
        return {
          start: toDateOnlyString(start),
          end: toDateOnlyString(end),
        };
      }
    }
    case 'monthly': {
      const start = new Date(d.getFullYear(), d.getMonth(), 1);
      const end = new Date(d.getFullYear(), d.getMonth() + 1, 0);
      return {
        start: toDateOnlyString(start),
        end: toDateOnlyString(end),
      };
    }
  }
}

/**
 * Get the actual number of days in a specific pay period
 * (For monthly/yearly, this is more accurate than the average)
 */
export function getDaysInPayPeriod(
  startDate: string,
  endDate: string
): number {
  const start = new Date(startDate);
  const end = new Date(endDate);
  const diffTime = Math.abs(end.getTime() - start.getTime());
  return Math.ceil(diffTime / (1000 * 60 * 60 * 24)) + 1; // +1 because both dates are inclusive
}

// ============================================================================
// Contractor Calculations
// ============================================================================

/**
 * Calculate the daily allocation for a contractor
 *
 * @param paymentAmount - The payment amount in cents
 * @param interval - How often the contractor is paid
 * @returns Daily allocation in cents (0 for per-job)
 *
 * @example
 * // Weekly payment of $500 = $71.43/day
 * calculateDailyContractorAllocation(50000, 'weekly') // Returns 7143
 */
export function calculateDailyContractorAllocation(
  paymentAmount: number,
  interval: ContractorPaymentInterval
): number {
  if (interval === 'per-job') {
    // Per-job contractors are allocated when the job is completed
    // Return 0 for daily allocation - these should be handled differently
    return 0;
  }

  const daysInInterval = DAYS_PER_CONTRACTOR_INTERVAL[interval];
  return Math.round(paymentAmount / daysInInterval);
}

// ============================================================================
// Daily Rate Calculations
// ============================================================================

/**
 * Calculate daily rate from weekly reference amount and days
 * 
 * @param weeklyAmountCents - Weekly reference amount in cents
 * @param standardDays - Standard work days per week
 * @returns Daily rate in cents (rounded to nearest cent)
 * 
 * @example
 * calculateDailyRateFromWeekly(100000, 6) // $1000 / 6 = 16667 cents ($166.67)
 */
export function calculateDailyRateFromWeekly(
  weeklyAmountCents: number,
  standardDays: number
): number {
  if (standardDays <= 0) {
    throw new Error('Standard days must be greater than 0');
  }
  return Math.round(weeklyAmountCents / standardDays);
}

/**
 * Calculate pay for a daily rate employee for a given period
 * 
 * @param employee - The daily rate employee
 * @param workedDays - Number of days actually worked
 * @returns Total pay in cents
 * 
 * @example
 * // Employee with $166.67/day rate, worked 4 days
 * calculateDailyRatePay(employee, 4) // Returns 66668 cents ($666.68)
 */
export function calculateDailyRatePay(
  employee: LaborEmployee,
  workedDays: number
): number {
  if (!employee.daily_rate_amount) {
    throw new Error('Daily rate amount required');
  }
  return Math.round(employee.daily_rate_amount * workedDays);
}

// ============================================================================
// Unified Calculations
// ============================================================================

/**
 * Calculate the daily labor cost for an employee based on their compensation type
 *
 * @param employee - The employee to calculate for
 * @param hoursWorked - Hours worked (only used for hourly employees)
 * @returns Daily cost in cents
 */
export function calculateDailyLaborCost(
  employee: LaborEmployee,
  hoursWorked?: number
): number {
  switch (employee.compensation_type) {
    case 'hourly':
      if (hoursWorked === undefined) {
        throw new Error('Hours worked required for hourly employees');
      }
      return Math.round(employee.hourly_rate * hoursWorked);

    case 'salary':
      if (!employee.salary_amount || !employee.pay_period_type) {
        throw new Error('Salary amount and pay period required for salaried employees');
      }
      // Only skip allocation if explicitly set to false (undefined/null defaults to true)
      if (employee.allocate_daily === false) {
        return 0; // Salary will be recorded on paycheck date instead
      }
      return calculateDailySalaryAllocation(
        employee.salary_amount,
        employee.pay_period_type
      );

    case 'contractor':
      if (!employee.contractor_payment_amount || !employee.contractor_payment_interval) {
        throw new Error(
          'Payment amount and interval required for contractors'
        );
      }
      // Only skip allocation if explicitly set to false (undefined/null defaults to true)
      if (employee.allocate_daily === false) {
        return 0; // Contractor payment will be recorded on payment date instead
      }
      return calculateDailyContractorAllocation(
        employee.contractor_payment_amount,
        employee.contractor_payment_interval
      );

    case 'daily_rate':
      if (!employee.daily_rate_amount) {
        throw new Error('Daily rate amount required for daily rate employees');
      }
      // Simple: return the rate. Hours don't matter.
      return employee.daily_rate_amount;

    default:
      return 0;
  }
}

/**
 * Generate a DailyLaborAllocation record for an employee on a specific date
 *
 * @param employee - The employee to generate an allocation for
 * @param date - The date for the allocation (YYYY-MM-DD format)
 * @param hoursWorked - Hours worked (only used for hourly employees)
 * @returns A DailyLaborAllocation object (without id and timestamps)
 */
export function generateDailyAllocation(
  employee: LaborEmployee,
  date: string,
  hoursWorked?: number
): Omit<DailyLaborAllocation, 'id' | 'created_at' | 'updated_at'> {
  const amount = calculateDailyLaborCost(employee, hoursWorked);
  let notes = '';
  let periodStart: string | undefined;
  let periodEnd: string | undefined;

  switch (employee.compensation_type) {
    case 'hourly':
      notes = `${hoursWorked} hrs × $${(employee.hourly_rate / 100).toFixed(2)}/hr`;
      break;
    case 'salary':
      if (employee.salary_amount && employee.pay_period_type) {
        const period = getPayPeriodDates(parseDateOnly(date), employee.pay_period_type);
        periodStart = period.start;
        periodEnd = period.end;
        const days = DAYS_PER_PAY_PERIOD[employee.pay_period_type];
        notes = `$${(employee.salary_amount / 100).toFixed(2)}/${employee.pay_period_type} ÷ ${days.toFixed(1)} days`;
      }
      break;
    case 'contractor':
      if (employee.contractor_payment_amount && employee.contractor_payment_interval) {
        if (employee.contractor_payment_interval === 'per-job') {
          notes = 'Per-job payment (not daily allocated)';
        } else {
          const days = DAYS_PER_CONTRACTOR_INTERVAL[employee.contractor_payment_interval];
          notes = `$${(employee.contractor_payment_amount / 100).toFixed(2)}/${employee.contractor_payment_interval} ÷ ${days.toFixed(1)} days`;
        }
      }
      break;
  }

  return {
    restaurant_id: employee.restaurant_id,
    employee_id: employee.id,
    date,
    compensation_type: employee.compensation_type,
    allocated_amount: amount,
    calculation_notes: notes,
    source_pay_period_start: periodStart,
    source_pay_period_end: periodEnd,
  };
}

/**
 * Calculate total labor costs broken down by compensation type
 *
 * @param allocations - Array of daily labor allocations
 * @returns LaborCostBreakdown with totals for each type
 */
export function calculateLaborBreakdown(
  allocations: Pick<DailyLaborAllocation, 'compensation_type' | 'allocated_amount'>[]
): LaborCostBreakdown {
  const breakdown: LaborCostBreakdown = {
    hourly_wages: 0,
    salary_allocations: 0,
    contractor_payments: 0,
    total: 0,
  };

  for (const allocation of allocations) {
    switch (allocation.compensation_type) {
      case 'hourly':
        breakdown.hourly_wages += allocation.allocated_amount;
        break;
      case 'salary':
        breakdown.salary_allocations += allocation.allocated_amount;
        break;
      case 'contractor':
        breakdown.contractor_payments += allocation.allocated_amount;
        break;
    }
    breakdown.total += allocation.allocated_amount;
  }

  return breakdown;
}

/**
 * Generate compensation summary for an employee over a date range
 *
 * @param employee - The employee to summarize
 * @param allocations - Their daily allocations in the period
 * @param totalHoursWorked - Total hours worked (for hourly)
 * @returns CompensationSummary
 */
export function generateCompensationSummary(
  employee: LaborEmployee,
  allocations: Pick<DailyLaborAllocation, 'allocated_amount'>[],
  totalHoursWorked?: number
): CompensationSummary {
  const totalAmount = allocations.reduce((sum, a) => sum + a.allocated_amount, 0);
  const daysWorked = allocations.length;

  let effectiveHourlyRate: number | undefined;
  if (employee.compensation_type === 'salary' && employee.salary_amount && employee.pay_period_type) {
    effectiveHourlyRate = calculateEffectiveHourlyRate(
      employee.salary_amount,
      employee.pay_period_type
    );
  } else if (employee.compensation_type === 'hourly') {
    effectiveHourlyRate = employee.hourly_rate;
  }

  return {
    compensation_type: employee.compensation_type,
    total_amount: totalAmount,
    hours_worked: totalHoursWorked,
    days_worked: daysWorked > 0 ? daysWorked : undefined,
    effective_hourly_rate: effectiveHourlyRate,
  };
}

// ============================================================================
// Validation Helpers
// ============================================================================

/**
 * Validate employee compensation fields based on their type
 *
 * @param employee - Partial employee data to validate
 * @returns Array of validation error messages (empty if valid)
 */
export function validateCompensationFields(
  employee: Partial<LaborEmployee>
): string[] {
  const errors: string[] = [];

  if (!employee.compensation_type) {
    errors.push('Compensation type is required');
    return errors;
  }

  switch (employee.compensation_type) {
    case 'hourly':
      if (!employee.hourly_rate || employee.hourly_rate <= 0) {
        errors.push('Hourly rate must be greater than 0');
      }
      break;

    case 'salary':
      if (!employee.salary_amount || employee.salary_amount <= 0) {
        errors.push('Salary amount must be greater than 0');
      }
      if (!employee.pay_period_type) {
        errors.push('Pay period type is required for salaried employees');
      }
      break;

    case 'contractor':
      if (!employee.contractor_payment_amount || employee.contractor_payment_amount <= 0) {
        errors.push('Payment amount must be greater than 0');
      }
      if (!employee.contractor_payment_interval) {
        errors.push('Payment interval is required for contractors');
      }
      break;

    case 'daily_rate':
      if (!employee.daily_rate_amount || employee.daily_rate_amount <= 0) {
        errors.push('Daily rate amount must be greater than 0');
      }
      if (!employee.daily_rate_reference_weekly || employee.daily_rate_reference_weekly <= 0) {
        errors.push('Weekly reference amount must be greater than 0');
      }
      if (!employee.daily_rate_reference_days || employee.daily_rate_reference_days <= 0) {
        errors.push('Standard work days must be greater than 0');
      }
      break;
  }

  return errors;
}

/**
 * Check if an employee requires time punches based on their compensation type
 */
export function requiresTimePunches(employee: LaborEmployee): boolean {
  // If explicitly set, use that value
  if (employee.requires_time_punch !== undefined) {
    return employee.requires_time_punch;
  }
  // Default: hourly and daily_rate employees must punch (to track days worked)
  return employee.compensation_type === 'hourly' || employee.compensation_type === 'daily_rate';
}

/**
 * Format a compensation type for display
 */
export function formatCompensationType(type: CompensationType): string {
  const labels: Record<CompensationType, string> = {
    hourly: 'Hourly',
    salary: 'Salaried',
    contractor: 'Contractor',
    daily_rate: 'Per Day Worked',
  };
  return labels[type];
}

/**
 * Format a pay period type for display
 */
export function formatPayPeriodType(type: PayPeriodType): string {
  const labels: Record<PayPeriodType, string> = {
    weekly: 'Weekly',
    'bi-weekly': 'Bi-Weekly',
    'semi-monthly': 'Semi-Monthly',
    monthly: 'Monthly',
  };
  return labels[type];
}

/**
 * Format a contractor payment interval for display
 */
export function formatContractorInterval(interval: ContractorPaymentInterval): string {
  const labels: Record<ContractorPaymentInterval, string> = {
    weekly: 'Weekly',
    'bi-weekly': 'Bi-Weekly',
    monthly: 'Monthly',
    'per-job': 'Per Job',
  };
  return labels[interval];
}

// ============================================================================
// Payroll Period Calculations
// ============================================================================

/**
 * Calculate salary pay for a given date range
 * Prorates the salary based on the number of days in the period
 * Respects hire date - only calculates from hire date forward
 *
 * @param employee - The salaried employee
 * @param startDate - Start of the payroll period
 * @param endDate - End of the payroll period (inclusive)
 * @returns Total pay in cents for the period
 *
 * @example
 * // Weekly salary of $1,000 for 3 days = $428.57
 * const employee = { compensation_type: 'salary', salary_amount: 100000, pay_period_type: 'weekly' };
 * calculateSalaryForPeriod(employee, parseDateOnly('2024-12-01'), parseDateOnly('2024-12-03')); // 42857
 */
export function calculateSalaryForPeriod(
  employee: LaborEmployee,
  startDate: Date,
  endDate: Date
): number {
  let totalRawCents = 0;
  const start = new Date(startDate);
  const end = new Date(endDate);

  for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
    // Route the calendar-day string back through parseDateOnly (LOCAL
    // midnight), not a bare `new Date(str)` (UTC midnight) — hire/
    // termination dates below use the same anchor, so day-granularity
    // comparisons stay self-consistent regardless of viewer TZ.
    const dayDate = parseDateOnly(normalizeDateString(d));
    const hireDate = employee.hire_date ? parseDateOnly(normalizeDateString(employee.hire_date)) : null;
    const terminationDate = employee.termination_date
      ? parseDateOnly(normalizeDateString(employee.termination_date))
      : null;

    if (hireDate && dayDate < hireDate) continue;
    if (terminationDate && dayDate > terminationDate) continue;

    const snapshot = resolveCompensationForDate(employee, dayDate);
    if (snapshot.compensation_type !== 'salary' || !snapshot.salary_amount || !snapshot.pay_period_type) {
      continue;
    }

    const daysInPeriod = DAYS_PER_PAY_PERIOD[snapshot.pay_period_type];
    totalRawCents += snapshot.salary_amount / daysInPeriod;
  }

  return Math.round(totalRawCents);
}

/**
 * Calculate contractor pay for a given date range
 * Prorates the payment based on the number of days in the period
 * Respects hire date - only calculates from hire date forward
 *
 * @param employee - The contractor
 * @param startDate - Start of the payroll period
 * @param endDate - End of the payroll period (inclusive)
 * @returns Total pay in cents for the period
 *
 * @example
 * // Monthly contractor of $3,000 for 30 days = ~$2,957
 * const employee = { compensation_type: 'contractor', contractor_payment_amount: 300000, contractor_payment_interval: 'monthly' };
 * calculateContractorPayForPeriod(employee, parseDateOnly('2024-12-01'), parseDateOnly('2024-12-30'));
 */
export function calculateContractorPayForPeriod(
  employee: LaborEmployee,
  startDate: Date,
  endDate: Date
): number {
  let total = 0;
  const start = new Date(startDate);
  const end = new Date(endDate);

  for (let d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) {
    // See calculateSalaryForPeriod above: keep dayDate/hireDate/terminationDate
    // on the same LOCAL-midnight anchor (parseDateOnly) so day-granularity
    // comparisons don't drift by a day for viewers outside UTC.
    const dayDate = parseDateOnly(normalizeDateString(d));
    const hireDate = employee.hire_date ? parseDateOnly(normalizeDateString(employee.hire_date)) : null;
    const terminationDate = employee.termination_date
      ? parseDateOnly(normalizeDateString(employee.termination_date))
      : null;

    if (hireDate && dayDate < hireDate) continue;
    if (terminationDate && dayDate > terminationDate) continue;

    const snapshot = resolveCompensationForDate(employee, dayDate);
    if (
      snapshot.compensation_type !== 'contractor' ||
      !snapshot.contractor_payment_amount ||
      !snapshot.contractor_payment_interval ||
      snapshot.contractor_payment_interval === 'per-job'
    ) {
      continue;
    }

    total += calculateDailyContractorAllocation(
      snapshot.contractor_payment_amount,
      snapshot.contractor_payment_interval
    );
  }

  return total;
}

/**
 * Fixed (salary or contractor) cost of one employee on one calendar day, in
 * cents, not rounded. The day uses the compensation snapshot in effect on that
 * day, so a mid-period type change charges each day by its own type. Hire and
 * termination dates bound the day, as in calculateSalaryForPeriod.
 *
 * Salary days sum to calculateSalaryForPeriod before its final rounding.
 * Contractor days use the rounded daily allocation, as
 * calculateContractorPayForPeriod does.
 */
export function fixedCostCentsForDay(
  employee: LaborEmployee,
  day: string,
  costType: 'salary' | 'contractor'
): number {
  if (employee.hire_date && day < normalizeDateString(employee.hire_date)) return 0;
  if (employee.termination_date && day > normalizeDateString(employee.termination_date)) return 0;

  const snapshot = resolveCompensationForDate(employee, day);
  if (costType === 'salary') {
    if (snapshot.compensation_type !== 'salary' || !snapshot.salary_amount || !snapshot.pay_period_type) {
      return 0;
    }
    return snapshot.salary_amount / DAYS_PER_PAY_PERIOD[snapshot.pay_period_type];
  }
  if (
    snapshot.compensation_type !== 'contractor' ||
    !snapshot.contractor_payment_amount ||
    !snapshot.contractor_payment_interval ||
    snapshot.contractor_payment_interval === 'per-job'
  ) {
    return 0;
  }
  return calculateDailyContractorAllocation(
    snapshot.contractor_payment_amount,
    snapshot.contractor_payment_interval
  );
}

// ============================================================================
// Per-Job Contractor Manual Payment Utilities
// ============================================================================

/**
 * Input for creating a manual contractor payment
 */
export interface ManualContractorPaymentInput {
  employeeId: string;
  restaurantId: string;
  date: string;
  amount: number; // In cents
  description?: string;
}

/**
 * Output record for daily_labor_allocations table
 */
export interface ManualContractorPaymentRecord {
  employee_id: string;
  restaurant_id: string;
  date: string;
  allocated_cost: number;
  compensation_type: 'contractor';
  source: 'per-job';
  notes?: string;
}

/**
 * Validates a date string is in YYYY-MM-DD format
 */
function isValidDateFormat(date: string): boolean {
  const regex = /^\d{4}-\d{2}-\d{2}$/;
  if (!regex.test(date)) return false;
  const parsed = new Date(date);
  return !Number.isNaN(parsed.getTime());
}

/**
 * Create a manual payment record for a per-job contractor
 * 
 * @param input - Payment details
 * @returns A record ready to insert into daily_labor_allocations
 * @throws Error if validation fails
 * 
 * @example
 * createManualContractorPayment({
 *   employeeId: 'emp-123',
 *   restaurantId: 'rest-456',
 *   date: '2024-12-15',
 *   amount: 50000, // $500
 *   description: 'Completed catering event'
 * });
 */
export function createManualContractorPayment(
  input: ManualContractorPaymentInput
): ManualContractorPaymentRecord {
  // Validate required fields
  if (!input.employeeId) {
    throw new Error('Employee ID is required');
  }
  if (!input.restaurantId) {
    throw new Error('Restaurant ID is required');
  }
  if (!input.date) {
    throw new Error('Date is required');
  }
  if (!isValidDateFormat(input.date)) {
    throw new Error('Invalid date format. Expected YYYY-MM-DD');
  }
  if (input.amount <= 0) {
    throw new Error('Amount must be positive');
  }

  return {
    employee_id: input.employeeId,
    restaurant_id: input.restaurantId,
    date: input.date,
    allocated_cost: input.amount,
    compensation_type: 'contractor',
    source: 'per-job',
    notes: input.description,
  };
}

/**
 * Payment record from the database with source field
 */
export interface PaymentAllocation {
  allocated_cost: number;
  date: string;
  source: 'auto' | 'manual' | 'per-job';
}

/**
 * Calculate total from manual/per-job payments
 * 
 * @param payments - Array of payment allocations
 * @returns Total amount in cents
 * 
 * @example
 * calculateTotalManualPayments([
 *   { allocated_cost: 50000, date: '2024-12-01', source: 'per-job' },
 *   { allocated_cost: 75000, date: '2024-12-10', source: 'per-job' },
 * ]);
 * // Returns 125000 ($1,250)
 */
export function calculateTotalManualPayments(
  payments: PaymentAllocation[]
): number {
  return payments
    .filter(p => p.source === 'per-job' || p.source === 'manual')
    .reduce((sum, p) => sum + p.allocated_cost, 0);
}

/**
 * Check if an employee is a per-job contractor
 * 
 * @param employee - The employee to check
 * @returns true if employee is a contractor with per-job payment interval
 * 
 * @example
 * isPerJobContractor({ compensation_type: 'contractor', contractor_payment_interval: 'per-job' });
 * // Returns true
 */
export function isPerJobContractor(employee: LaborEmployee): boolean {
  return (
    employee.compensation_type === 'contractor' &&
    employee.contractor_payment_interval === 'per-job'
  );
}
