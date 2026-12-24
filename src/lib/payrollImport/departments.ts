import { emptyCents, MONEY_FIELDS, toAmounts, type MoneyField } from './amounts';
import { WAGE_TYPES, type NormalizedPayroll, type PayrollDepartment, type WageType } from './types';

/** The server posts private departments and departments with one employee under this name. */
export const OTHER_DEPARTMENTS = 'Other departments';

const isWage = (field: MoneyField): field is WageType => (WAGE_TYPES as readonly string[]).includes(field);

/** The labels of the file that are not in the list. They stay in the browser. */
export function unknownDepartments(payrolls: NormalizedPayroll[], list: string[]): string[] {
  const known = new Set([...list, OTHER_DEPARTMENTS].map((name) => name.toLowerCase()));
  const labels = payrolls.flatMap((payroll) => payroll.departments.map(({ department }) => department));
  return [...new Set(labels.filter((label) => !known.has(label.toLowerCase())))];
}

/**
 * Replace each label with a name of the list. A label with no name goes to
 * "Other departments", so no label of the file can leave the browser.
 */
export function applyDepartmentMap(
  payroll: NormalizedPayroll,
  list: string[],
  map: Record<string, string>,
): NormalizedPayroll {
  const listed = new Map(list.map((name) => [name.toLowerCase(), name]));
  const groups = new Map<string, PayrollDepartment[]>();
  for (const row of payroll.departments) {
    const target = map[row.department] ?? row.department;
    const name = listed.get(target.toLowerCase()) ?? OTHER_DEPARTMENTS;
    groups.set(name, [...(groups.get(name) ?? []), row]);
  }
  const departments = [...groups]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([department, rows]) => {
      const cents = emptyCents();
      for (const row of rows) {
        for (const field of MONEY_FIELDS) {
          cents[field] += Math.round(((isWage(field) ? row.wages[field] : row[field]) ?? 0) * 100);
        }
      }
      return {
        department,
        // One person can work in two departments, so this is the largest group, not the sum.
        employee_count: Math.max(...rows.map((row) => row.employee_count)),
        ...toAmounts(cents),
      };
    });
  return { ...payroll, departments };
}
