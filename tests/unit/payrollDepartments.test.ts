import { describe, expect, it } from 'vitest';

import { emptyCents, toAmounts } from '@/lib/payrollImport/amounts';
import { applyDepartmentMap, unknownDepartments } from '@/lib/payrollImport/departments';
import type { NormalizedPayroll } from '@/lib/payrollImport/types';

const row = (department: string, dollars: number, employees: number[]) => ({
  department, employees, ...toAmounts({ ...emptyCents(), regular: dollars * 100, net_pay: dollars * 100 }),
});
const PAYROLL: NormalizedPayroll = {
  provider: 'gusto', run_type: 'regular', period_start: '2026-03-02', period_end: '2026-03-15', check_date: '2026-03-20',
  totals: toAmounts({ ...emptyCents(), regular: 60_30, net_pay: 60_30 }),
  departments: [row('BAR', 10.1, [1, 2]), row('Jane Example', 20.1, [1]), row('Line Cooks', 30.1, [3, 4])],
};
const LIST = ['Bar', 'Kitchen'];

describe('payroll departments', () => {
  it('finds each label that is not in the list', () => {
    expect(unknownDepartments([PAYROLL, PAYROLL], LIST)).toEqual(['Jane Example', 'Line Cooks']);
  });

  it('sends a label with no choice to the shared line, so it does not leave the browser', () => {
    const mapped = applyDepartmentMap(PAYROLL, LIST, { 'Line Cooks': 'Kitchen' });
    expect(mapped.departments.map((d) => [d.department, d.wages.regular, d.employees])).toEqual([
      ['Bar', 10.1, [1, 2]], ['Kitchen', 30.1, [3, 4]], ['Other departments', 20.1, [1]],
    ]);
    expect(JSON.stringify(mapped)).not.toMatch(/jane|example|line cooks/i);
    expect(mapped.totals).toEqual(PAYROLL.totals);
  });

  it('refuses a choice that is not in the list', () => {
    const mapped = applyDepartmentMap(PAYROLL, LIST, { 'Jane Example': 'Jane Example' });
    expect(JSON.stringify(mapped)).not.toMatch(/jane/i);
  });

  it('adds up two labels with the same choice, with no rounding error', () => {
    const mapped = applyDepartmentMap(PAYROLL, LIST, { 'Jane Example': 'Bar', 'Line Cooks': 'Bar' });
    expect(mapped.departments).toHaveLength(1);
    expect(mapped.departments[0]).toMatchObject({ department: 'Bar', employees: [1, 2, 3, 4], wages: { regular: 60.3 }, net_pay: 60.3 });
  });
});
