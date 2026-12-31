import Papa from 'papaparse';

import { emptyCents, MONEY_FIELDS, netPayDifference, toAmounts, toCents, type Cents, type MoneyField } from './amounts';
import { providerFields, type ProviderChoice } from './providers';
import type { NormalizedPayroll, PayrollFileResult, RunType } from './types';

type DateField = 'period_start' | 'period_end' | 'check_date';
type TextField = 'period' | DateField | 'run_type' | 'department' | 'employee';
/** What a column of the file holds. */
export type ColumnUse = TextField | MoneyField;
type Field = ColumnUse;
/** The number of the column in the file, from 0, and its use. */
export type ColumnUses = Record<number, ColumnUse>;
export type FixedDates = Partial<Record<DateField, string>>;

export interface JournalOptions extends ProviderChoice {
  /** The uses that the person selected. Without them, the known names give the uses. */
  uses?: ColumnUses;
  /** The dates that the file does not have. The person types them. */
  dates?: FixedDates;
}

export interface JournalResult extends PayrollFileResult {
  /** The column names. They can be private values when the file has no header, so they stay in the browser. */
  header: string[];
  uses: ColumnUses;
  /** The necessary columns that the file does not have. Two dates can replace the pay period. */
  missing: ColumnUse[];
}

/**
 * The column names that the import finds without help. It ignores the case.
 * NOT CONFIRMED: no real file and no provider confirmed these names. The person
 * selects each column that the import does not find. The first name is the label in messages.
 */
const COLUMN_NAMES: Record<Field, readonly string[]> = {
  // FULL_NAME and PART_NAME find the names of employees.
  employee: ['Employee name'],
  period: ['Pay Period'],
  period_start: ['Pay Period Start', 'Period Start', 'Pay Period Begin', 'Period Beginning'],
  period_end: ['Pay Period End', 'Period End', 'Period Ending'],
  check_date: ['Check Date', 'Payday', 'Pay Day', 'Pay Date', 'Payment Date'],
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
/** "Employee Total", "Kitchen Total" and "Totals for the company". A department can also have such a name. */
const SUBTOTAL_ROW = /^totals?\b|\btotals?:?$/i;
/** The net pay does not depend on these amounts, so the net pay check cannot find an error in them. */
const NOT_IN_NET_PAY: readonly MoneyField[] = ['employer_taxes', 'employer_contributions', 'cash_tips'];
const FIELDS = Object.keys(COLUMN_NAMES) as Field[];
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

function findUses(header: string[]): ColumnUses {
  const names = header.map((name) => name.trim().toLowerCase());
  const uses: ColumnUses = {};
  for (const field of FIELDS) {
    const index = names.findIndex((name) => COLUMN_NAMES[field].some((known) => known.toLowerCase() === name));
    if (index >= 0) uses[index] = field;
  }
  header.forEach((name, column) => {
    if (uses[column] === undefined && (FULL_NAME.test(name.trim()) || PART_NAME.test(name.trim()))) uses[column] = 'employee';
  });
  return uses;
}

/** The row with "Net Pay", or the first row that looks like column names. */
function findHeader(rows: string[][]): number {
  const known = rows.findIndex((row) => Object.values(findUses(row)).includes('net_pay'));
  if (known >= 0) return known;
  return rows.findIndex((row) => row.filter((cell) => cell.trim() !== '').length >= 3
    && row.every((cell) => cell.trim() === '' || (toCents(cell) === null && toDate(cell) === null)));
}

interface PayrollTotals extends Omit<NormalizedPayroll, 'departments' | 'totals'> {
  departments: Map<string, { name: string; cents: Cents; employees: Set<number>; hasUnknownPerson: boolean }>;
}

/** The name of a use, for the screen and for messages. */
export const columnLabel = (use: ColumnUse) => COLUMN_NAMES[use][0];
export const COLUMN_USES: readonly ColumnUse[] = FIELDS;
/** Many columns can hold an amount or a part of a name. Each other use has one column. */
export const canRepeat = (use: ColumnUse) => use === 'employee' || (MONEY_FIELDS as readonly string[]).includes(use);
export const TYPED_DATES: readonly DateField[] = ['period_start', 'period_end', 'check_date'];

/**
 * Read a payroll journal in the browser and reduce it to department totals.
 * `payrolls`, `errors` and `warnings` have no name, address, tax number or bank detail.
 */
export function parsePayrollJournal(text: string, options: JournalOptions): JournalResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const dates = options.dates ?? {};
  let header: string[] = [];
  let uses: ColumnUses = {};
  let missing: ColumnUse[] = [];
  const fail = (...messages: string[]): JournalResult => ({ payrolls: [], errors: messages, warnings, header, uses, missing });

  const { data: rows, errors: fileErrors } = Papa.parse<string[]>(text.replace(/^\uFEFF/, ''), { delimiter: ',' });
  // A quote that does not close hides all the rows after it.
  if (fileErrors.length > 0) {
    return fail(...fileErrors.map(({ row }) => `Row ${(row ?? 0) + 1}: a quote is not correct. Export the file again.`));
  }
  const headerIndex = findHeader(rows);
  if (headerIndex < 0) return fail('This is not a payroll journal. The file has no header row with "Net Pay".');

  header = rows[headerIndex].map((name) => name.trim());
  uses = options.uses ?? findUses(header);
  const columnsOf = (field: Field) => header.flatMap((_, column) => (uses[column] === field ? [column] : []));
  const columns = Object.fromEntries(FIELDS.map((field) => [field, columnsOf(field)])) as Record<Field, number[]>;
  const hasColumn = (field: Field) => columns[field].length > 0;
  const cell = (row: string[], field: Field) => row[columns[field][0]] ?? '';
  const isMissing = (field: Field) => !hasColumn(field) && !dates[field as DateField];
  missing = REQUIRED.filter(isMissing);
  if (!hasColumn('period')) missing.push(...(['period_start', 'period_end'] as const).filter(isMissing));
  if (dates.period_start && dates.period_end && dates.period_start > dates.period_end) return fail('The pay period is not correct.');
  if (missing.length > 0) return fail(...missing.map((field) => `The file has no "${columnLabel(field)}" column.`));

  const moneyFields = MONEY_FIELDS.filter(hasColumn);
  /** The sum of the columns with this use. Null means that a cell is not an amount. */
  const amountOf = (row: string[], field: MoneyField) => columns[field].reduce<number | null>((sum, column) => {
    const cents = toCents(row[column] ?? '');
    return sum === null || cents === null ? null : sum + cents;
  }, 0);
  const dateOf = (row: string[], field: DateField, combined?: string) =>
    (hasColumn(field) ? toDate(cell(row, field)) : (combined && toDate(combined)) || dates[field] || null);
  const known = new Set(Object.keys(uses).map(Number));
  const unknownWithAmount = new Set<number>();
  const payrolls = new Map<string, PayrollTotals>();
  const fullNames = columns.employee.filter((column) => !PART_NAME.test(header[column]));
  const nameParts = columns.employee.filter((column) => PART_NAME.test(header[column]));
  const rowName = (row: string[]) => [...nameParts, ...fullNames].map((column) => row[column] ?? '').join(' ').trim();
  const names = new Map<string, string[]>();
  const personNumbers = new Map<string, number>();
  for (const row of rows.slice(headerIndex + 1)) {
    for (const text of [nameParts.map((column) => row[column] ?? '').join(' '), ...fullNames.map((column) => row[column] ?? '')]) {
      const words = nameWords(text);
      if (words.length > 0) names.set(words.join(' '), words);
    }
  }
  /** The rows that only the name of the department shows as a subtotal. */
  const unclearRows: number[] = [];
  const isTotalRow = (row: string[], line: number) => {
    if (row.some((value) => TOTAL_ROW.test(value.trim()))) return true;
    // A department can have such a name when the row also has the name of an employee.
    const isEmployee = columns.employee.some((column) => row[column]?.trim() && !SUBTOTAL_ROW.test(row[column].trim()));
    const marks = row.flatMap((value, column) => (SUBTOTAL_ROW.test(value.trim()) ? [column] : []));
    const isOnlyDepartment = marks.every((column) => columns.department.includes(column));
    if (marks.length === 0 || (isEmployee && isOnlyDepartment)) return false;
    if (isOnlyDepartment) unclearRows.push(line);
    return true;
  };
  const dataRows: string[][] = [];
  // `starts` has the file sum at the start of the file and after each total row.
  // A total row is the sum of all rows after one of these points.
  const fileTotals = emptyCents();
  const starts = [emptyCents()];
  let endsWithTotal = false;

  for (let index = headerIndex + 1; index < rows.length; index++) {
    const row = rows[index];
    if (row.every((value) => value.trim() === '')) continue;
    const line = index + 1;
    if (isTotalRow(row, line)) {
      endsWithTotal = true;
      const wrongFields = (start: Cents) => moneyFields.filter((field) =>
        columns[field].some((column) => (row[column] ?? '').trim() !== '')
        && amountOf(row, field) !== fileTotals[field] - start[field]);
      const closest = starts.map(wrongFields).sort((a, b) => a.length - b.length)[0];
      // A row with an error also breaks the sum. Show only the first cause.
      if (errors.length === 0) {
        errors.push(...closest.map((field) =>
          `The rows do not add up to the total row for "${columns[field].map((column) => header[column]).join(' + ')}".`));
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
    dataRows.push(row);
    const rowErrors: string[] = [];

    const combined = cell(row, 'period').split(/\s+(?:-|–|to)\s+/);
    const start = dateOf(row, 'period_start', combined[0]);
    const end = dateOf(row, 'period_end', combined[1]);
    const check = dateOf(row, 'check_date');
    const runType = RUN_TYPES[cell(row, 'run_type').trim().toLowerCase()];
    if (!start || !end) rowErrors.push(`Row ${line}: the pay period is not correct.`);
    if (!check) rowErrors.push(`Row ${line}: "${COLUMN_NAMES.check_date[0]}" is not a date.`);
    if (!runType) rowErrors.push(`Row ${line}: "${COLUMN_NAMES.run_type[0]}" is not known.`);

    const amounts = emptyCents();
    for (const field of moneyFields) {
      for (const column of columns[field]) {
        const cents = toCents(row[column] ?? '');
        if (cents === null) rowErrors.push(`Row ${line}: "${header[column]}" is not an amount.`);
        else amounts[field] += cents;
      }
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
      ...providerFields(options), run_type: runType, period_start: start, period_end: end, check_date: check,
      departments: new Map(),
    };
    payrolls.set(key, payroll);
    const departmentKey = department.toLowerCase();
    const group = payroll.departments.get(departmentKey) ?? { name: department, cents: emptyCents(), employees: new Set<number>(), hasUnknownPerson: false };
    // A row with no pay hides nobody.
    if (moneyFields.some((field) => amounts[field] !== 0)) {
      const person = nameWords(rowName(row)).join(' ');
      if (!person) group.hasUnknownPerson = true;
      else if (!personNumbers.has(person)) personNumbers.set(person, personNumbers.size + 1);
      if (person) group.employees.add(personNumbers.get(person) as number);
    }
    for (const field of moneyFields) group.cents[field] += amounts[field];
    payroll.departments.set(departmentKey, group);
  }

  for (const field of NOT_IN_NET_PAY) {
    const withAmount = columns[field].filter((column) => dataRows.some((row) => toCents(row[column] ?? '')));
    const sum = sumColumn(dataRows, withAmount);
    if (sum === undefined) continue;
    const text = `The column "${header[sum]}" has the sum of the other columns for "${columnLabel(field)}". The amount can count two times.`;
    // With two equal columns, nobody knows which one is the sum. They can be two real costs.
    if (withAmount.length > 2) errors.push(`${text} Select "Not used" for it.`);
    else warnings.push(text);
  }
  if (unclearRows.length > 0) {
    warnings.push(`The import did not count these rows as pay, because their department looks like a subtotal: ${unclearRows.join(', ')}. Check them.`);
  }
  const unused = [...unknownWithAmount].map((column) =>
    `The import does not use the column "${header[column]}". Check that it is not part of the pay.`);
  if (errors.length > 0) {
    // A column with no use can be the cause of the error.
    warnings.push(...unused);
    return fail(...new Set(errors));
  }
  if (payrolls.size === 0) return fail('The file has no payroll rows.');

  if (!endsWithTotal) warnings.push('The file does not end with a total row. Check that the file is complete.');
  warnings.push(...unused);
  if (!hasColumn('employee') && hasColumn('department')) {
    warnings.push('No column holds the employee names. The departments post under "Other departments". Change the columns to select it.');
  }
  return { payrolls: [...payrolls.values()].map(toPayroll), errors, warnings, header, uses, missing };
}

/** The column that has the sum of the other columns in each row, or undefined. */
/** `columns` has only the columns with an amount. */
function sumColumn(rows: string[][], columns: number[]): number | undefined {
  if (columns.length < 2) return undefined;
  const amounts = rows.map((row) => columns.map((column) => toCents(row[column] ?? '') ?? 0));
  const index = columns.findIndex((_, i) =>
    amounts.every((cells) => 2 * cells[i] === cells.reduce((sum, cents) => sum + cents, 0)));
  return columns[index];
}

function toPayroll({ departments, ...payroll }: PayrollTotals): NormalizedPayroll {
  const totals = emptyCents();
  for (const { cents } of departments.values()) for (const field of MONEY_FIELDS) totals[field] += cents[field];
  const split = [...departments.values()]
    .sort((a, b) => (a.name < b.name ? -1 : 1))
    .map(({ name, cents, employees, hasUnknownPerson }) => ({
      department: name,
      // Without names, two checks of one person look like two persons. The server hides the pay
      // of one person, so it gets no employee and posts one shared line.
      employees: hasUnknownPerson ? [] : [...employees],
      ...toAmounts(cents),
    }));
  const isSplit = split.length > 1 || split[0].department !== NO_DEPARTMENT;
  return { ...payroll, totals: toAmounts(totals), departments: isSplit ? split : [] };
}
