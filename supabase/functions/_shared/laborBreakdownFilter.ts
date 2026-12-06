/**
 * The employee filter of the get_labor_costs breakdown (design D13).
 *
 * The labor engine gives a row for each employee, also an inactive employee
 * with no hours in the range. Such a row holds no data. The filter leaves it
 * out, unless the caller sets include_inactive.
 */

export interface BreakdownRow {
  employee_id: string;
  total_hours: number;
  total_cost_cents: number;
}

export interface BreakdownEmployee {
  id: string;
  status?: string | null;
  is_active?: boolean | null;
}

/** True when the employee is active. A missing status counts as active. */
function isActive(employee: BreakdownEmployee | undefined): boolean {
  if (!employee) return true;
  if (employee.is_active === false) return false;
  return employee.status === undefined || employee.status === null || employee.status === 'active';
}

/**
 * Keeps each row of an active employee, and each row with hours or cost.
 * Leaves out an inactive employee with 0 hours and 0 cost, unless
 * `includeInactive` is true.
 */
export function filterLaborBreakdown<T extends BreakdownRow>(
  rows: T[],
  employees: BreakdownEmployee[],
  includeInactive: boolean,
): T[] {
  if (includeInactive) return rows;
  const byId = new Map(employees.map((e) => [e.id, e]));
  return rows.filter((row) => isActive(byId.get(row.employee_id)) || row.total_hours > 0 || row.total_cost_cents > 0);
}
