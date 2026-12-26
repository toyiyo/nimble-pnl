import { describe, expect, it } from 'vitest';

import { omitIdleInactive } from '../../supabase/functions/_shared/labor/omitIdleInactive';

const row = (employee_id: string, total_hours: number, total_cost_cents: number) => ({
  employee_id,
  total_hours,
  total_cost_cents,
});

describe('omitIdleInactive', () => {
  const employees = [
    { id: 'active-idle', status: 'active', is_active: true },
    { id: 'inactive-idle', status: 'inactive', is_active: false },
    { id: 'terminated-worked', status: 'terminated', is_active: false },
    { id: 'inactive-salary-cost', status: 'inactive', is_active: false },
    { id: 'flag-only', is_active: false },
  ];

  it('drops only inactive employees with no hours and no cost', () => {
    const out = omitIdleInactive(employees, [
      row('active-idle', 0, 0),
      row('inactive-idle', 0, 0),
      row('terminated-worked', 4, 4000),
      row('inactive-salary-cost', 0, 10000),
      row('flag-only', 0, 0),
    ]);

    expect(out.map((r) => r.employee_id)).toEqual([
      'active-idle',
      'terminated-worked',
      'inactive-salary-cost',
    ]);
  });

  it('keeps a row whose employee is not in the list', () => {
    expect(omitIdleInactive([], [row('unknown', 0, 0)])).toHaveLength(1);
  });

  it('reads the status when is_active is absent', () => {
    const out = omitIdleInactive(
      [
        { id: 'status-active', status: 'active' },
        { id: 'status-inactive', status: 'inactive' },
      ],
      [row('status-active', 0, 0), row('status-inactive', 0, 0)],
    );
    expect(out.map((r) => r.employee_id)).toEqual(['status-active']);
  });

  it('treats a null status and a null is_active as active', () => {
    const out = omitIdleInactive(
      [{ id: 'nulls', status: null, is_active: null }, { id: 'omitted' }],
      [row('nulls', 0, 0), row('omitted', 0, 0)],
    );
    expect(out.map((r) => r.employee_id)).toEqual(['nulls', 'omitted']);
  });

  it('returns an empty list for empty summaries', () => {
    expect(omitIdleInactive(employees, [])).toEqual([]);
  });
});
