import { describe, it, expect } from 'vitest';
import { filterLaborBreakdown } from '../../supabase/functions/_shared/laborBreakdownFilter';

const EMPLOYEES = [
  { id: 'a', status: 'active', is_active: true },
  { id: 'b', status: 'inactive', is_active: false },
  { id: 'c', status: 'terminated', is_active: false },
  { id: 'd', status: 'inactive', is_active: false },
];

const ROWS = [
  { employee_id: 'a', total_hours: 0, total_cost_cents: 0 },
  { employee_id: 'b', total_hours: 0, total_cost_cents: 0 },
  { employee_id: 'c', total_hours: 3.5, total_cost_cents: 5250 },
  { employee_id: 'd', total_hours: 0, total_cost_cents: 12000 },
  { employee_id: 'x', total_hours: 0, total_cost_cents: 0 },
];

describe('filterLaborBreakdown', () => {
  it('leaves out an inactive employee with 0 hours and 0 cost', () => {
    expect(filterLaborBreakdown(ROWS, EMPLOYEES, false).map((r) => r.employee_id)).toEqual(['a', 'c', 'd', 'x']);
  });

  it('keeps an active employee with 0 hours, and an inactive employee with hours or cost', () => {
    const ids = filterLaborBreakdown(ROWS, EMPLOYEES, false).map((r) => r.employee_id);
    expect(ids).toContain('a');
    expect(ids).toContain('c');
    expect(ids).toContain('d');
  });

  it('keeps every row when include_inactive is true', () => {
    expect(filterLaborBreakdown(ROWS, EMPLOYEES, true)).toBe(ROWS);
  });

  it('uses is_active when the status is missing', () => {
    const rows = [{ employee_id: 'e', total_hours: 0, total_cost_cents: 0 }];
    expect(filterLaborBreakdown(rows, [{ id: 'e', is_active: false }], false)).toEqual([]);
    expect(filterLaborBreakdown(rows, [{ id: 'e' }], false)).toEqual(rows);
  });
});
