/**
 * The payroll loader: the body of the `usePayroll` query. The Payroll page,
 * the employee pay page (self-scoped) and the AI payroll tool use
 * it, so the figures cannot drift apart.
 *
 * - Fetch windows are instants (`windowStart` / `windowEnd`) from the day
 *   strings and the restaurant timezone. The punch fetch adds the +/- 18 h
 *   overnight buffer to them. The DATE columns take the day strings.
 * - Engine period arguments are day tokens (`dayStart` / `dayEnd`).
 * - Every read pages with `fetchAllRowsKeyset` on `(order key, id)`.
 * - The admin load reads commission lines with `get_commission_lines` (D7).
 *   A self-scoped load does not.
 */
import type { PagedResult } from './fetchAllRows.ts';
import {
  chunk,
  fetchAllKeyset,
  fromTable,
  PER_JOB_ALLOCATION_COLUMNS,
  TIME_PUNCH_COLUMNS,
  type LoaderQuery,
  type PerJobAllocationRow,
  type TimePunchRow,
} from './loaderQuery.ts';
import {
  calculatePayrollPeriod,
  shouldIncludeEmployeeInPayroll,
  type CommissionDay,
  type ManualPayment,
  type PayrollPeriod,
} from './payrollCalculations.ts';
import type { OvertimeAdjustment, OvertimeRules } from './overtimeCalculations.ts';
import {
  computeTipTotalsWithFiltering,
  type EmployeeTip,
  type TipSplitItem,
} from './tipAggregation.ts';
import { bufferPunchFetchRange } from './punchWindow.ts';
import { addDaysToDateStr, businessDayRangeToInstants } from './restaurantClock.ts';
import { assertDayRange, dayTokens } from './dateOnly.ts';
import { OWED_TIP_SPLIT_STATUSES } from './tipsFetch.ts';
import type { LaborEmployee, LaborQueryClient, LaborTimePunch } from './types.ts';

/** The most tip split ids in one `.in()` filter, so the URL stays short. */
export const TIP_SPLIT_ID_CHUNK = 100;

/** The most days in one `get_commission_lines` call. The RPC rejects more. */
export const COMMISSION_WINDOW_DAYS = 93;

/**
 * The most `get_commission_lines` windows in flight at one time. A very long
 * custom range (F28) then cannot send hundreds of calls in parallel.
 */
export const COMMISSION_WINDOW_CONCURRENCY = 2;

/**
 * The client of the payroll loader: the labor client plus `rpc()` for
 * `get_commission_lines`. The result is `unknown` for the same reason as
 * `from()` (see `LaborQueryClient`).
 */
export interface PayrollQueryClient extends LaborQueryClient {
  rpc(fn: string, args?: Record<string, unknown>): unknown;
}

export interface PayrollPeriodInput {
  restaurantId: string;
  /** First restaurant day of the pay period, `YYYY-MM-DD`. */
  startDay: string;
  /** Last restaurant day of the pay period (inclusive), `YYYY-MM-DD`. */
  endDay: string;
  /** Restaurant IANA timezone. */
  timeZone: string;
  employees: LaborEmployee[];
  /**
   * `undefined`: all employees (admin). A non-empty string: one employee
   * (self-scoped). `null` and `''` are not valid: the loader throws, and the
   * caller must wait for the id. The type allows `null`, so a caller that
   * holds the hook's `string | null` gets the check at runtime.
   */
  employeeId?: string | null;
}

export interface PayrollPeriodResult {
  period: PayrollPeriod;
  /** True when a paged read hit the `maxPages` cap. */
  capped: boolean;
}

interface PayrollTipSplitRow {
  id: string;
  total_amount: number;
}

interface TipSplitItemRow {
  id: string;
  employee_id: string;
  amount: number;
  tip_split_id: string;
  tip_splits?: { split_date: string } | null;
}

interface EmployeeTipRow {
  id: string;
  employee_id: string;
  tip_amount: number;
  tip_date: string;
}

interface PayrollTipPayoutRow {
  id: string;
  employee_id: string;
  amount: number;
}

interface OvertimeRulesRow {
  weekly_threshold_hours: number | string;
  weekly_ot_multiplier: number | string;
  daily_threshold_hours: number | string | null;
  daily_ot_multiplier: number | string;
  daily_double_threshold_hours: number | string | null;
  daily_double_multiplier: number | string;
  exclude_tips_from_ot_rate: boolean;
}

interface OvertimeAdjustmentRow {
  id: string;
  employee_id: string;
  punch_date: string;
  adjustment_type: OvertimeAdjustment['adjustmentType'];
  hours: number | string;
  reason: string | null;
}

interface CommissionLineRow {
  business_date: string;
  employee_id: string | null;
  status: 'paid' | 'unmatched' | 'excluded' | 'unknown_login';
  item_name: string;
  quantity: number;
  commission_cents: number;
}

interface CommissionLinesResult {
  enabled?: boolean;
  lines?: CommissionLineRow[];
  totals?: { unmatched_cents?: number; unknown_login_cents?: number };
}

interface RpcResponse {
  data: CommissionLinesResult | null;
  error: { code?: string; message?: string } | null;
}

interface PaidCommissions {
  perEmployee: Map<string, CommissionDay[]>;
  /** True when one window says the restaurant has commission rules. */
  enabled: boolean;
  /** Cents of the `unmatched` and `unknown_login` lines: earned, not paid. */
  unpaidCents: number;
}

/**
 * Split `[startDay, endDay]` into windows of `maxDays` days or less, in
 * order, with no gap and no overlap.
 */
export function splitDayRange(startDay: string, endDay: string, maxDays: number): Array<[string, string]> {
  const windows: Array<[string, string]> = [];
  let windowStart = startDay;
  while (windowStart <= endDay) {
    const lastDay = addDaysToDateStr(windowStart, maxDays - 1);
    const windowEnd = lastDay < endDay ? lastDay : endDay;
    windows.push([windowStart, windowEnd]);
    windowStart = addDaysToDateStr(windowEnd, 1);
  }
  return windows;
}

/** One `get_commission_lines` response, as `fetchCommissionWindows` needs it. */
export interface CommissionWindowResponse {
  data: { enabled?: boolean } | null;
  error: unknown;
}

/**
 * Call `fetchWindow` for each window of `[startDay, endDay]` (93 days or
 * less) and give back the responses in window order.
 *
 * - The first window runs alone. When it has an error, or it shows that the
 *   restaurant has no rules (`enabled: false`), the other windows do not run,
 *   because their result is the same.
 * - The other windows run in a pool of `COMMISSION_WINDOW_CONCURRENCY`
 *   calls. When one call ends, the next window starts, so a slow window does
 *   not hold the others. After a response with an error, no new window
 *   starts. The calls that run already finish.
 * - The responses that came back are in window order.
 */
export async function fetchCommissionWindows<R extends CommissionWindowResponse>(
  startDay: string,
  endDay: string,
  fetchWindow: (windowStart: string, windowEnd: string) => PromiseLike<R>,
): Promise<R[]> {
  const [first, ...rest] = splitDayRange(startDay, endDay, COMMISSION_WINDOW_DAYS);
  if (!first) return [];
  const firstResponse = await fetchWindow(first[0], first[1]);
  if (firstResponse.error || !firstResponse.data?.enabled) return [firstResponse];

  const restResponses: Array<R | undefined> = new Array(rest.length);
  let next = 0;
  let failed = false;
  const worker = async () => {
    while (!failed && next < rest.length) {
      const index = next;
      next += 1;
      const [windowStart, windowEnd] = rest[index];
      const response = await fetchWindow(windowStart, windowEnd);
      restResponses[index] = response;
      if (response.error) failed = true;
    }
  };
  const workerCount = Math.min(COMMISSION_WINDOW_CONCURRENCY, rest.length);
  await Promise.all(Array.from({ length: workerCount }, worker));

  const responses: R[] = [firstResponse];
  for (const response of restResponses) {
    if (response) responses.push(response);
  }
  return responses;
}

/**
 * The error codes that mean "no commissions for this load":
 * - `42501`: the user has no `view:payroll`.
 * - `PGRST202`: the function is not deployed yet. The tables and the function
 *   ship in the same release, so no restaurant can have a rule without it.
 *   This keeps Payroll up when the frontend deploys before the migrations.
 */
const NO_COMMISSION_CODES = new Set(['42501', 'PGRST202']);

/**
 * The `paid` commission lines of the period, grouped by employee (D7).
 *
 * A code in NO_COMMISSION_CODES gives an empty map with `enabled: false`, so
 * the Gusto cell stays blank. Any other error throws, so the Payroll page
 * shows its error state and never exports 0.00.
 */
async function loadPaidCommissions(
  client: PayrollQueryClient,
  restaurantId: string,
  startDay: string,
  endDay: string,
): Promise<PaidCommissions> {
  const responses = await fetchCommissionWindows(
    startDay,
    endDay,
    (windowStart, windowEnd) =>
      client.rpc('get_commission_lines', {
        p_restaurant_id: restaurantId,
        p_start: windowStart,
        p_end: windowEnd,
      }) as PromiseLike<RpcResponse>,
  );

  const perEmployee = new Map<string, CommissionDay[]>();
  if (responses.some((response) => NO_COMMISSION_CODES.has(response.error?.code ?? ''))) {
    return { perEmployee, enabled: false, unpaidCents: 0 };
  }
  const failed = responses.find((response) => response.error);
  if (failed?.error) {
    const { code, message } = failed.error;
    throw new Error(`get_commission_lines failed${code ? ` (${code})` : ''}: ${message ?? 'unknown error'}`);
  }

  let enabled = false;
  let unpaidCents = 0;
  responses.forEach(({ data }) => {
    if (data?.enabled) enabled = true;
    unpaidCents += Number(data?.totals?.unmatched_cents ?? 0) + Number(data?.totals?.unknown_login_cents ?? 0);
    (data?.lines ?? []).forEach((line) => {
      if (line.status !== 'paid' || !line.employee_id) return;
      const day: CommissionDay = {
        date: line.business_date,
        cents: line.commission_cents,
        itemName: line.item_name,
        quantity: line.quantity,
      };
      const list = perEmployee.get(line.employee_id);
      if (list) list.push(day);
      else perEmployee.set(line.employee_id, [day]);
    });
  });
  return { perEmployee, enabled, unpaidCents };
}

/** A numeric DB value as a number, or `null` for a SQL NULL (or a missing key). */
function toNumberOrNull(value: number | string | null | undefined): number | null {
  return value === null || value === undefined ? null : Number(value);
}

/**
 * The employee with a termination date before the period start, so the salary
 * and the recurring contractor pay of the period are zero. An earlier
 * termination date stays.
 */
function withoutRecurringPay(employee: LaborEmployee, startDay: string): LaborEmployee {
  const dayBefore = addDaysToDateStr(startDay, -1);
  const current = employee.termination_date?.slice(0, 10);
  return { ...employee, termination_date: current && current < dayBefore ? current : dayBefore };
}

/**
 * Payroll of a pay period of whole restaurant days.
 *
 * Throws on `employeeId: null`, on `employeeId: ''` and on a whitespace-only
 * id. The hook uses `null`
 * for "self-scoped, the id is not known yet", and a missing filter would read
 * every employee.
 */
export async function loadPayrollPeriod(
  client: PayrollQueryClient,
  input: PayrollPeriodInput,
): Promise<PayrollPeriodResult> {
  const { restaurantId, startDay, endDay, timeZone, employees } = input;
  assertDayRange('loadPayrollPeriod', startDay, endDay);
  const { employeeId } = input;
  if (employeeId === null) {
    throw new Error('loadPayrollPeriod: employeeId is null. Pass undefined for all employees, or wait for the id.');
  }
  if (employeeId !== undefined && (typeof employeeId !== 'string' || employeeId.trim() === '')) {
    throw new Error('loadPayrollPeriod: employeeId must be undefined or a non-empty string.');
  }

  // Self-scoped: narrow a per-employee read to the one employee.
  const scope = (query: LoaderQuery): LoaderQuery =>
    employeeId !== undefined ? query.eq('employee_id', employeeId) : query;

  // Fetch windows (instants). The +/- 18 h buffer on the restaurant-day
  // bounds fetches an overnight shift that crosses the period edge whole.
  // calculateEmployeePay then keeps each shift by its clock-in day.
  const { start: windowStart, end: windowEnd } = businessDayRangeToInstants(startDay, endDay, timeZone);
  const { fetchStart, fetchEnd } = bufferPunchFetchRange(windowStart, windowEnd);

  // Engine period arguments (day tokens).
  const { dayStart, dayEnd } = dayTokens(startDay, endDay);

  const [punchesRead, splitsRead, perJobRead, employeeTipsRead, payoutsRead, otRulesRead, otAdjustmentsRead, commissions] =
    await Promise.all([
      fetchAllKeyset<TimePunchRow, 'punch_time'>(
        () =>
          scope(
            fromTable(client, 'time_punches')
              .select(TIME_PUNCH_COLUMNS)
              .eq('restaurant_id', restaurantId)
              .gte('punch_time', fetchStart.toISOString())
              .lte('punch_time', fetchEnd.toISOString()),
          ),
        'punch_time',
      ),
      // Approved and archived (locked) splits count in payroll. Restaurant
      // scoped: the self-scoped filter goes on the items.
      fetchAllKeyset<PayrollTipSplitRow>(() =>
        fromTable(client, 'tip_splits')
          .select('id, total_amount')
          .eq('restaurant_id', restaurantId)
          .in('status', OWED_TIP_SPLIT_STATUSES)
          .gte('split_date', startDay)
          .lte('split_date', endDay),
        'id',
      ),
      // Manual payments (per-job contractor payments).
      fetchAllKeyset<PerJobAllocationRow>(() =>
        scope(
          fromTable(client, 'daily_labor_allocations')
            .select(PER_JOB_ALLOCATION_COLUMNS)
            .eq('restaurant_id', restaurantId)
            .eq('source', 'per-job')
            .gte('date', startDay)
            .lte('date', endDay),
        ),
        'id',
      ),
      fetchAllKeyset<EmployeeTipRow>(() =>
        scope(
          fromTable(client, 'employee_tips')
            .select('id, employee_id, tip_amount, tip_date')
            .eq('restaurant_id', restaurantId)
            .gte('tip_date', startDay)
            .lte('tip_date', endDay),
        ),
        'id',
      ),
      // Tip payouts (cash already paid out).
      fetchAllKeyset<PayrollTipPayoutRow>(() =>
        scope(
          fromTable(client, 'tip_payouts')
            .select('id, employee_id, amount')
            .eq('restaurant_id', restaurantId)
            .gte('payout_date', startDay)
            .lte('payout_date', endDay),
        ),
        'id',
      ),
      fromTable(client, 'overtime_rules')
        .select('weekly_threshold_hours, weekly_ot_multiplier, daily_threshold_hours, daily_ot_multiplier, daily_double_threshold_hours, daily_double_multiplier, exclude_tips_from_ot_rate')
        .eq('restaurant_id', restaurantId)
        .maybeSingle(),
      // An error here only logs, as before: payroll runs with no adjustments.
      fetchAllKeyset<OvertimeAdjustmentRow>(() =>
        scope(
          fromTable(client, 'overtime_adjustments')
            .select('id, employee_id, punch_date, adjustment_type, hours, reason')
            .eq('restaurant_id', restaurantId)
            .gte('punch_date', startDay)
            .lte('punch_date', endDay),
        ),
        'id',
      ).catch((error: unknown): PagedResult<OvertimeAdjustmentRow> => {
        console.error('Error fetching overtime adjustments:', error);
        return { rows: [], capped: false };
      }),
      // Commission lines (D7). A self-scoped load skips the RPC: staff see
      // the note from `restaurant_has_commissions` instead (U8).
      employeeId !== undefined
        ? Promise.resolve<PaidCommissions>({ perEmployee: new Map(), enabled: false, unpaidCents: 0 })
        : loadPaidCommissions(client, restaurantId, startDay, endDay),
    ]);

  // Tip split items of those splits, in chunks of ids. An empty `.in()`
  // sends `in.()`, which PostgREST rejects on a uuid column, so no chunk
  // means no read.
  const splitIds = splitsRead.rows.map((split) => split.id);
  const itemReads = await Promise.all(
    chunk(splitIds, TIP_SPLIT_ID_CHUNK).map((ids) =>
      fetchAllKeyset<TipSplitItemRow>(() =>
        scope(
          fromTable(client, 'tip_split_items')
            .select('id, employee_id, amount, tip_split_id, tip_splits(split_date)')
            .in('tip_split_id', ids),
        ),
        'id',
      ),
    ),
  );
  const tipItemRows = itemReads.flatMap((read) => read.rows);

  // Group punches by employee.
  const punchesPerEmployee = new Map<string, LaborTimePunch[]>();
  punchesRead.rows.forEach((row) => {
    const list = punchesPerEmployee.get(row.employee_id);
    if (list) list.push(row);
    else punchesPerEmployee.set(row.employee_id, [row]);
  });

  // Tips from split items and employee declarations, with the date filter
  // that stops a double count.
  const tipItems: TipSplitItem[] = tipItemRows.map((item) => ({
    employee_id: item.employee_id,
    amount: item.amount,
    split_date: item.tip_splits?.split_date,
  }));
  const employeeTipItems: EmployeeTip[] = employeeTipsRead.rows.map((tip) => ({
    employee_id: tip.employee_id,
    amount: tip.tip_amount,
    tip_date: tip.tip_date,
  }));
  const tipsPerEmployee = computeTipTotalsWithFiltering(tipItems, employeeTipItems, undefined);

  const manualPaymentsPerEmployee = new Map<string, ManualPayment[]>();
  perJobRead.rows.forEach((payment) => {
    const list = manualPaymentsPerEmployee.get(payment.employee_id) ?? [];
    list.push({
      id: payment.id,
      date: payment.date,
      amount: payment.allocated_cost,
      description: payment.notes || undefined,
    });
    manualPaymentsPerEmployee.set(payment.employee_id, list);
  });

  const tipPayoutsPerEmployee = new Map<string, number>();
  payoutsRead.rows.forEach((payout) => {
    tipPayoutsPerEmployee.set(payout.employee_id, (tipPayoutsPerEmployee.get(payout.employee_id) || 0) + payout.amount);
  });

  if (otRulesRead.error) {
    console.error('Error fetching overtime rules:', otRulesRead.error);
  }
  const otRulesData = otRulesRead.data as OvertimeRulesRow | null;
  const overtimeRules: OvertimeRules | undefined = otRulesData
    ? {
        weeklyThresholdHours: Number(otRulesData.weekly_threshold_hours),
        weeklyOtMultiplier: Number(otRulesData.weekly_ot_multiplier),
        dailyThresholdHours: toNumberOrNull(otRulesData.daily_threshold_hours),
        dailyOtMultiplier: Number(otRulesData.daily_ot_multiplier),
        dailyDoubleThresholdHours: toNumberOrNull(otRulesData.daily_double_threshold_hours),
        dailyDoubleMultiplier: Number(otRulesData.daily_double_multiplier),
        excludeTipsFromOtRate: otRulesData.exclude_tips_from_ot_rate,
      }
    : undefined;

  const overtimeAdjustments: OvertimeAdjustment[] = otAdjustmentsRead.rows.map((adj) => ({
    employeeId: adj.employee_id,
    punchDate: adj.punch_date,
    adjustmentType: adj.adjustment_type,
    hours: Number(adj.hours),
    reason: adj.reason ?? '',
  }));

  // An inactive employee is in payroll only through the week of the
  // deactivation, or when the period pays the employee a commission (F21).
  // The commission does not bring back other pay: that employee gets only
  // the commission.
  const commissionsPerEmployee = commissions.perEmployee;
  const commissionOnlyIds = new Set<string>();
  const eligibleEmployees: LaborEmployee[] = [];
  for (const employee of employees) {
    if (shouldIncludeEmployeeInPayroll(employee, dayStart, timeZone)) {
      eligibleEmployees.push(employee);
    } else if ((commissionsPerEmployee.get(employee.id) ?? []).some((day) => day.cents > 0)) {
      commissionOnlyIds.add(employee.id);
      eligibleEmployees.push(withoutRecurringPay(employee, startDay));
    }
  }
  for (const id of commissionOnlyIds) {
    punchesPerEmployee.delete(id);
    tipsPerEmployee.delete(id);
    manualPaymentsPerEmployee.delete(id);
    tipPayoutsPerEmployee.delete(id);
  }

  const period = calculatePayrollPeriod(
    dayStart,
    dayEnd,
    eligibleEmployees,
    punchesPerEmployee,
    tipsPerEmployee,
    timeZone,
    manualPaymentsPerEmployee,
    tipPayoutsPerEmployee,
    overtimeRules,
    overtimeAdjustments.filter((adj) => !commissionOnlyIds.has(adj.employeeId)),
    commissionsPerEmployee,
  );
  // The restaurant has commissions on even when no line in the period is paid.
  if (commissions.enabled) period.commissionsEnabled = true;
  period.unpaidCommissionCents = commissions.unpaidCents;

  const capped =
    punchesRead.capped ||
    splitsRead.capped ||
    itemReads.some((read) => read.capped) ||
    perJobRead.capped ||
    employeeTipsRead.capped ||
    payoutsRead.capped ||
    otAdjustmentsRead.capped;

  return { period, capped };
}
