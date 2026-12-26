import Papa from 'papaparse';

import { emptyCents, MONEY_FIELDS, netPayDifference, toAmounts, toCents, type Cents, type MoneyField } from './amounts';
import type { NormalizedPayroll, PayrollFileResult, RunType } from './types';

type TextField = 'period' | 'period_start' | 'period_end' | 'check_date' | 'run_type' | 'department';
type Field = TextField | MoneyField;

/**
 * The column names of the Gusto payroll journal CSV, in lower case.
 * NOT CONFIRMED: no real file and no Gusto page confirmed these names.
 * A real header row changes only this map. The first name is the label in messages.
 */
export const GUSTO_COLUMNS: Record<Field, readonly string[]> = {
  period: ['Pay Period'],
  period_start: ['Pay Period Start', 'Period Start'],
  period_end: ['Pay Period End', 'Period End'],
  check_date: ['Check Date', 'Payday', 'Pay Day', 'Payment Date'],
  run_type: ['Payroll Type', 'Run Type'],
  department: ['Department'],
  regular: ['Regular Earnings', 'Regular (Amount)', 'Regular Pay'],
  overtime: ['Overtime Earnings', 'Overtime (Amount)', 'Overtime Pay'],
  double_overtime: ['Double Overtime Earnings', 'Double Overtime (Amount)', 'Double Overtime Pay'],
  salary: ['Salary', 'Salary Earnings'],
  pto: ['Paid Time Off', 'PTO', 'Vacation'],
  sick: ['Sick', 'Sick Pay'],
  holiday: ['Holiday', 'Holiday Pay'],
  bonus: ['Bonus'],
  commission: ['Commission'],
  correction: ['Correction Payment'],
  other: ['Other Earnings', 'Additional Earnings'],
  paycheck_tips: ['Paycheck Tips'],
  cash_tips: ['Cash Tips'],
  employer_taxes: ['Employer Taxes', 'Total Employer Taxes'],
  employee_taxes: ['Employee Taxes', 'Total Employee Taxes'],
  employer_contributions: ['Employer Contributions', 'Company Contributions'],
  deductions: ['Employee Deductions', 'Deductions', 'Total Employee Deductions'],
  reimbursements: ['Reimbursements', 'Reimbursement'],
  net_pay: ['Net Pay'],
};

/** These columns hold numbers that are not part of the entry. Each other unknown amount gives a warning. */
const NOT_PAY = /\b(hours|rate|ssn|zip|phone|id)\b|^gross (pay|earnings)$|^(bank )?account( number)?$|^check number$|^social security number$|address/i;
/** The import cannot make a correct entry without these columns. */
const REQUIRED: readonly Field[] = ['check_date', 'employee_taxes', 'employer_taxes', 'net_pay'];
/** The parser uses these columns only to keep a full name out of the department. */
const FULL_NAME = /^(employee|(employee |full |legal )?name)$/i;
const PART_NAME = /^(first|last) name$/i;
const RUN_TYPES: Record<string, RunType> = {
  '': 'regular',
  regular: 'regular',
  'off-cycle': 'off_cycle',
  'off cycle': 'off_cycle',
  bonus: 'bonus',
  correction: 'correction',
  dismissal: 'termination',
  termination: 'termination',
};
const TOTAL_ROW = /^(grand |payroll |company )?totals?:?$/i;
const FIELDS = Object.keys(GUSTO_COLUMNS) as Field[];
const NO_DEPARTMENT = 'No department';

/** The words of a name in one fixed order. The server uses the same rule. */
const nameWords = (text: string) => text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean).sort((a, b) => a.localeCompare(b));

/** All words of a name are in the label. One word, for example "Cook", needs an equal label. */
const hasName = (label: string[], name: string[]) =>
  (name.length > 1 || label.length === name.length) && name.every((word) => label.includes(word));

/** "03/02/2026" or "2026-03-02" to "2026-03-02". Null means "not a date". */
function toDate(cell: string): string | null {
  const text = cell.trim();
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
  const iso = us ? `${us[3]}-${us[1].padStart(2, '0')}-${us[2].padStart(2, '0')}` : text;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const date = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(iso) ? iso : null;
}

function findColumns(header: string[]): Partial<Record<Field, number>> {
  const names = header.map((name) => name.trim().toLowerCase());
  const columns: Partial<Record<Field, number>> = {};
  for (const field of FIELDS) {
    const index = names.findIndex((name) => GUSTO_COLUMNS[field].some((known) => known.toLowerCase() === name));
    if (index >= 0) columns[field] = index;
  }
  return columns;
}

interface PayrollTotals extends Omit<NormalizedPayroll, 'departments' | 'totals'> {
  departments: Map<string, { name: string; cents: Cents; employees: Set<number> }>;
}

/** The rows of the screen text: the import needs these columns. */
export const REQUIRED_COLUMN_LABELS = ['Pay Period', ...REQUIRED.map((field) => GUSTO_COLUMNS[field][0])];

/**
 * Read a Gusto payroll journal in the browser and reduce it to department
 * totals. No name, address, tax number or bank detail is in the result.
 */
export function parseGustoJournal(text: string): PayrollFileResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const fail = (...messages: string[]): PayrollFileResult => ({ payrolls: [], errors: messages, warnings });

  const { data: rows, errors: fileErrors } = Papa.parse<string[]>(text.replace(/^\uFEFF/, ''), { delimiter: ',' });
  // A quote that does not close hides all the rows after it.
  if (fileErrors.length > 0) {
    return fail(...fileErrors.map(({ row }) => `Row ${(row ?? 0) + 1}: a quote is not correct. Export the file again.`));
  }
  const headerIndex = rows.findIndex((row) => findColumns(row).net_pay !== undefined);
  if (headerIndex < 0) return fail('This is not a payroll journal. The file has no header row with "Net Pay".');

  const header = rows[headerIndex];
  const columns = findColumns(header);
  const cell = (row: string[], field: Field) => (columns[field] === undefined ? '' : (row[columns[field]] ?? ''));
  const missing = REQUIRED.filter((field) => columns[field] === undefined);
  if (columns.period === undefined) {
    if (columns.period_start === undefined) missing.push('period_start');
    if (columns.period_end === undefined) missing.push('period_end');
  }
  if (missing.length > 0) return fail(...missing.map((field) => `The file has no "${GUSTO_COLUMNS[field][0]}" column.`));

  const moneyFields = MONEY_FIELDS.filter((field) => columns[field] !== undefined);
  const known = new Set(Object.values(columns));
  const unknownWithAmount = new Set<number>();
  const payrolls = new Map<string, PayrollTotals>();
  const columnsLike = (pattern: RegExp) => header.flatMap((name, column) => (pattern.test(name.trim()) ? [column] : []));
  const nameParts = columnsLike(PART_NAME);
  const fullNames = columnsLike(FULL_NAME);
  const rowName = (row: string[]) => [...nameParts, ...fullNames].map((column) => row[column] ?? '').join(' ').trim();
  const names = new Map<string, string[]>();
  const personNumbers = new Map<string, number>();
  for (const row of rows.slice(headerIndex + 1)) {
    for (const text of [nameParts.map((column) => row[column] ?? '').join(' '), ...fullNames.map((column) => row[column] ?? '')]) {
      const words = nameWords(text);
      if (words.length > 0) names.set(words.join(' '), words);
    }
  }
  // `starts` has the file sum at the start of the file and after each total row.
  // A total row is the sum of all rows after one of these points.
  const fileTotals = emptyCents();
  const starts = [emptyCents()];
  let endsWithTotal = false;

  for (let index = headerIndex + 1; index < rows.length; index++) {
    const row = rows[index];
    if (row.every((value) => value.trim() === '')) continue;
    const line = index + 1;
    if (row.some((value) => TOTAL_ROW.test(value.trim()))) {
      endsWithTotal = true;
      const wrongFields = (start: Cents) => moneyFields.filter((field) =>
        cell(row, field).trim() !== '' && toCents(cell(row, field)) !== fileTotals[field] - start[field]);
      const closest = starts.map(wrongFields).sort((a, b) => a.length - b.length)[0];
      // A row with an error also breaks the sum. Show only the first cause.
      if (errors.length === 0) {
        errors.push(...closest.map((field) =>
          `The rows do not add up to the total row for "${header[columns[field] as number].trim()}".`));
      }
      starts.push({ ...fileTotals });
      continue;
    }
    endsWithTotal = false;
    // A comma with no quotes moves each later cell into a wrong column.
    if (row.slice(header.length).some((value) => value.trim() !== '')) {
      errors.push(`Row ${line}: the row has more cells than the header.`);
      continue;
    }
    const rowErrors: string[] = [];

    const combined = cell(row, 'period').split(/\s+(?:-|–|to)\s+/);
    const start = toDate(columns.period_start === undefined ? combined[0] : cell(row, 'period_start'));
    const end = toDate(columns.period_end === undefined ? (combined[1] ?? '') : cell(row, 'period_end'));
    const check = toDate(cell(row, 'check_date'));
    const runType = RUN_TYPES[cell(row, 'run_type').trim().toLowerCase()];
    if (!start || !end) rowErrors.push(`Row ${line}: the pay period is not correct.`);
    if (!check) rowErrors.push(`Row ${line}: "${GUSTO_COLUMNS.check_date[0]}" is not a date.`);
    if (!runType) rowErrors.push(`Row ${line}: "${GUSTO_COLUMNS.run_type[0]}" is not known.`);

    const amounts = emptyCents();
    for (const field of moneyFields) {
      const cents = toCents(cell(row, field));
      if (cents === null) rowErrors.push(`Row ${line}: "${header[columns[field] as number].trim()}" is not an amount.`);
      else amounts[field] = cents;
    }
    row.forEach((value, column) => {
      if (!known.has(column) && !NOT_PAY.test(header[column] ?? '') && toCents(value)) unknownWithAmount.add(column);
    });

    if (rowErrors.length === 0 && netPayDifference(amounts) !== 0) {
      rowErrors.push(`Row ${line}: the net pay does not agree with the other amounts.`);
    }
    const department = cell(row, 'department').trim() || NO_DEPARTMENT;
    const labelWords = nameWords(department);
    if ([...names.values()].some((name) => hasName(labelWords, name))) rowErrors.push(`Row ${line}: the department has the name of an employee.`);
    if (department.replace(/\D/g, '').length >= 4) rowErrors.push(`Row ${line}: the department has four or more digits.`);
    for (const field of moneyFields) fileTotals[field] += amounts[field];
    if (rowErrors.length > 0 || !start || !end || !check || !runType) {
      errors.push(...rowErrors);
      continue;
    }

    const key = [start, end, check, runType].join('|');
    const payroll = payrolls.get(key) ?? {
      provider: 'gusto' as const, run_type: runType, period_start: start, period_end: end, check_date: check,
      departments: new Map(),
    };
    payrolls.set(key, payroll);
    const departmentKey = department.toLowerCase();
    const group = payroll.departments.get(departmentKey) ?? { name: department, cents: emptyCents(), employees: new Set<number>() };
    // With no name column, each row is one employee. A row with no pay hides nobody.
    if (moneyFields.some((field) => amounts[field] !== 0)) {
      const person = nameWords(rowName(row)).join(' ') || `row ${line}`;
      if (!personNumbers.has(person)) personNumbers.set(person, personNumbers.size + 1);
      group.employees.add(personNumbers.get(person) as number);
    }
    for (const field of moneyFields) group.cents[field] += amounts[field];
    payroll.departments.set(departmentKey, group);
  }

  if (errors.length > 0) return fail(...new Set(errors));
  if (payrolls.size === 0) return fail('The file has no payroll rows.');

  if (!endsWithTotal) warnings.push('The file does not end with a total row. Check that the file is complete.');
  for (const column of unknownWithAmount) {
    warnings.push(`The import does not use the column "${header[column].trim()}". Check that it is not part of the pay.`);
  }
  return { payrolls: [...payrolls.values()].map(toPayroll), errors, warnings };
}

function toPayroll({ departments, ...payroll }: PayrollTotals): NormalizedPayroll {
  const totals = emptyCents();
  for (const { cents } of departments.values()) for (const field of MONEY_FIELDS) totals[field] += cents[field];
  const split = [...departments.values()]
    .sort((a, b) => (a.name < b.name ? -1 : 1))
    .map(({ name, cents, employees }) => ({ department: name, employees: [...employees], ...toAmounts(cents) }));
  const isSplit = split.length > 1 || split[0].department !== NO_DEPARTMENT;
  return { ...payroll, totals: toAmounts(totals), departments: isSplit ? split : [] };
}
