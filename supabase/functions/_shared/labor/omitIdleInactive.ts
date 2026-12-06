/**
 * Drop inactive employees with no hours and no cost in the window. An
 * inactive employee who worked in the window stays, so past cost still
 * adds up.
 */
export function omitIdleInactive<T extends { employee_id: string; total_hours: number; total_cost_cents: number }>(
  employees: Array<{ id: string; status?: string | null; is_active?: boolean | null }>,
  summaries: T[],
): T[] {
  const inactive = new Set(
    employees
      .filter((e) => e.is_active === false || (e.status != null && e.status !== 'active'))
      .map((e) => e.id),
  );
  return summaries.filter(
    (s) => !inactive.has(s.employee_id) || s.total_hours > 0 || s.total_cost_cents > 0,
  );
}
