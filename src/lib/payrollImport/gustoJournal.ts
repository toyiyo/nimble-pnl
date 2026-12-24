import Papa from 'papaparse';

import {
  AMOUNT_FIELDS,
  WAGE_TYPES,
  type AmountField,
  type NormalizedPayroll,
  type PayrollFileResult,
  type RunType,
  type WageType,
} from './types';

type TextField = 'period' | 'period_start' | 'period_end' | 'check_date' | 'run_type' | 'department';
type MoneyField = WageType | AmountField;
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

/** Columns that hold numbers but are not part of the entry. */
const NOT_PAY = /hours|rate|gross|total|employer cost|check amount|check number|zip|ssn|social security number|phone|account|\bid\b/i;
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
const TOTAL_ROW = /^(grand |payroll |company )?totals?$/i;
const MONEY_FIELDS: readonly MoneyField[] = [...WAGE_TYPES, ...AMOUNT_FIELDS];
const FIELDS = Object.keys(GUSTO_COLUMNS) as Field[];
const NO_DEPARTMENT = 'No department';

const isWage = (field: MoneyField): field is WageType => (WAGE_TYPES as readonly string[]).includes(field);

/** "$1,234.50" or "(12.00)" to cents. An empty cell is 0. Null means "not an amount". */
function toCents(cell: string): number | null {
  const text = cell.replace(/[$,\s]/g, '');
  if (text === '' || text === '-') return 0;
  const match = /^(\()?(-)?(\d*)(?:\.(\d{1,2}))?(\))?$/.exec(text);
  if (!match || Boolean(match[1]) !== Boolean(match[5]) || (!match[3] && !match[4])) return null;
  const cents = Number(match[3] || '0') * 100 + Number((match[4] ?? '').padEnd(2, '0'));
  return cents !== 0 && (match[1] || match[2]) ? -cents : cents;
}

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

type Cents = Record<MoneyField, number>;
const emptyCents = () => Object.fromEntries(MONEY_FIELDS.map((field) => [field, 0])) as Cents;

interface PayrollTotals extends Omit<NormalizedPayroll, 'departments'> {
  departments: Map<string, Cents>;
}

/**
 * Read a Gusto payroll journal in the browser and reduce it to department
 * totals. No name, address, tax number or bank detail is in the result.
 */
export function parseGustoJournal(text: string): PayrollFileResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const fail = (...messages: string[]): PayrollFileResult => ({ payrolls: [], errors: messages, warnings });

  const { data: rows } = Papa.parse<string[]>(text.replace(/^\uFEFF/, ''), { delimiter: ',' });
  const headerIndex = rows.findIndex((row) => findColumns(row).net_pay !== undefined);
  if (headerIndex < 0) return fail('This is not a payroll journal. The file has no header row with "Net Pay".');

  const header = rows[headerIndex];
  const columns = findColumns(header);
  const cell = (row: string[], field: Field) => (columns[field] === undefined ? '' : (row[columns[field]] ?? ''));
  const missing: Field[] = columns.check_date === undefined ? ['check_date'] : [];
  if (columns.period === undefined) {
    if (columns.period_start === undefined) missing.push('period_start');
    if (columns.period_end === undefined) missing.push('period_end');
  }
  if (missing.length > 0) return fail(...missing.map((field) => `The file has no "${GUSTO_COLUMNS[field][0]}" column.`));

  const moneyFields = MONEY_FIELDS.filter((field) => columns[field] !== undefined);
  const known = new Set(Object.values(columns));
  const unknownWithAmount = new Set<number>();
  const payrolls = new Map<string, PayrollTotals>();
  const fileTotals = emptyCents();
  let totalRow: string[] | null = null;

  for (let index = headerIndex + 1; index < rows.length; index++) {
    const row = rows[index];
    if (row.every((value) => value.trim() === '')) continue;
    if (row.some((value, column) => !known.has(column) && TOTAL_ROW.test(value.trim()))
        && cell(row, 'check_date').trim() === '') {
      totalRow = row;
      continue;
    }
    const line = index + 1;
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

    if (rowErrors.length === 0) {
      const wages = WAGE_TYPES.reduce((sum, type) => sum + amounts[type], 0);
      const net = wages + amounts.paycheck_tips + amounts.reimbursements - amounts.employee_taxes - amounts.deductions;
      if (net !== amounts.net_pay) rowErrors.push(`Row ${line}: the net pay does not agree with the other amounts.`);
    }
    for (const field of moneyFields) fileTotals[field] += amounts[field];
    if (rowErrors.length > 0 || !start || !end || !check || !runType) {
      errors.push(...rowErrors);
      continue;
    }

    const key = [start, end, check, runType].join('|');
    const payroll = payrolls.get(key) ?? {
      provider: 'gusto' as const, run_type: runType, period_start: start, period_end: end, check_date: check,
      departments: new Map<string, Cents>(),
    };
    payrolls.set(key, payroll);
    const department = cell(row, 'department').trim() || NO_DEPARTMENT;
    const totals = payroll.departments.get(department) ?? emptyCents();
    for (const field of moneyFields) totals[field] += amounts[field];
    payroll.departments.set(department, totals);
  }

  if (errors.length === 0 && totalRow) {
    for (const field of moneyFields) {
      const total = cell(totalRow, field);
      if (total.trim() !== '' && toCents(total) !== fileTotals[field]) {
        errors.push(`The rows do not add up to the total row for "${header[columns[field] as number].trim()}".`);
      }
    }
  }
  if (errors.length > 0) return fail(...errors);
  if (payrolls.size === 0) return fail('The file has no payroll rows.');

  for (const column of unknownWithAmount) {
    warnings.push(`The import does not use the column "${header[column].trim()}". Check that it is not part of the pay.`);
  }
  return { payrolls: [...payrolls.values()].map(toPayroll), errors, warnings };
}

function toPayroll({ departments, ...payroll }: PayrollTotals): NormalizedPayroll {
  return {
    ...payroll,
    departments: [...departments.entries()]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([department, cents]) => ({
        department,
        wages: Object.fromEntries(
          MONEY_FIELDS.filter((field) => isWage(field) && cents[field] !== 0).map((field) => [field, cents[field] / 100]),
        ),
        ...(Object.fromEntries(AMOUNT_FIELDS.map((field) => [field, cents[field] / 100])) as Record<AmountField, number>),
      })),
  };
}
