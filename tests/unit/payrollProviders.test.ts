import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { parsePayrollJournal } from '@/lib/payrollImport/payrollJournal';
import { fromPayrollTotals, type PayrollTotalsInput } from '@/lib/payrollImport/payrollTotals';
import { PAYROLL_PROVIDERS, providerError, providerLabel } from '@/lib/payrollImport/providers';

const root = path.resolve(__dirname, '../..');

describe('payroll providers', () => {
  it('has the same keys and names as the database', () => {
    const migrations = path.join(root, 'supabase/migrations');
    const sql = readdirSync(migrations).sort().map((file) => readFileSync(path.join(migrations, file), 'utf8'))
      .filter((text) => text.includes('FUNCTION public.payroll_known_providers()')).at(-1) ?? '';
    const body = sql.slice(sql.indexOf('FUNCTION public.payroll_known_providers()'));
    const rows = [...body.slice(0, body.indexOf('$$;')).matchAll(/^\s+\('(\w+)',\s+'([^']+)',/gm)].map(([, key, label]) => [key, label]);
    expect(rows.length).toBeGreaterThan(10);
    expect(PAYROLL_PROVIDERS.map(({ key, label }) => [key, label])).toEqual(rows);
  });

  it('shows the name of each provider', () => {
    expect(providerLabel({ provider: 'adp' })).toBe('ADP');
    expect(providerLabel({ provider: 'other', provider_name: 'Blue Harbor Pay' })).toBe('Blue Harbor Pay');
    expect(providerLabel(null)).toBeNull();
  });

  it('needs a provider, and a name for a provider that is not in the list', () => {
    expect(providerError(null)).toBe('Select the payroll provider.');
    expect(providerError({ provider: 'other', provider_name: ' ' })).toBe('Type the name of the payroll provider.');
    expect(providerError({ provider: 'other', provider_name: 'Blue Harbor Pay' })).toBeNull();
    expect(providerError({ provider: 'paychex' })).toBeNull();
  });

  it.each([
    'src/pages/PayrollLedger.tsx', 'src/lib/accounting/setupSteps.ts',
    'src/components/payroll-ledger/ImportPayrollDialog.tsx', 'src/components/payroll-ledger/PayrollTotalsForm.tsx',
    'src/components/payroll-ledger/OldPayrollLines.tsx', 'src/components/payroll-ledger/PayrollProviderFields.tsx',
    'src/components/payroll-ledger/ColumnMapForm.tsx', 'src/content/help/financials-and-accounting/accounting-start.md',
  ])('%s does not name one provider', (file) => {
    expect(readFileSync(path.join(root, file), 'utf8')).not.toMatch(/gusto/i);
  });
});

describe('fromPayrollTotals', () => {
  const SOURCE: PayrollTotalsInput = {
    provider: 'other', provider_name: ' Blue Harbor Pay ', payroll_id: ' Run 12 ', off_cycle: false, check_date: '2026-03-20',
    pay_period: { start_date: '2026-03-02', end_date: '2026-03-15' },
    totals: { gross_pay: '1000', employee_taxes: '200', employer_taxes: '100', net_pay: '800' },
  };

  it('keeps the name and the text id of a provider that is not in the list', () => {
    expect(fromPayrollTotals(SOURCE).payroll).toMatchObject({ provider: 'other', provider_name: 'Blue Harbor Pay', source_payroll_id: 'Run 12' });
  });

  it('sends no name for a known provider', () => {
    expect(fromPayrollTotals({ ...SOURCE, provider: 'adp' }).payroll).not.toHaveProperty('provider_name');
  });

  it('refuses an id with no number, a long id and a social security number', () => {
    for (const payroll_id of ['Zelda Quill', `1${'x'.repeat(64)}`, '000-00-0000', '000.00/0000', '000000000', '<b>1']) {
      expect(fromPayrollTotals({ ...SOURCE, provider: 'adp', payroll_id }).errors).toEqual(['The ADP payroll id is not correct.']);
    }
  });
});

describe('parsePayrollJournal for each provider', () => {
  const OTHER = { provider: 'other', provider_name: 'Blue Harbor Pay' } as const;
  // Invented report: no dates, and three tax columns with names that the app does not know.
  const REPORT = [
    'Invented Taco Test LLC',
    'Worker,Dept,Gross,FIT,FICA EE,FICA ER,Take Home',
    'Zelda Quill,Kitchen,"1,000.00",100.00,76.50,76.50,823.50',
    'Otto Fennimore,Front,500.00,50.00,38.25,38.25,411.75',
    'Report totals,,"1,500.00",150.00,114.75,114.75,"1,235.25"',
  ].join('\n');
  const DATES = { period_start: '2026-03-02', period_end: '2026-03-15', check_date: '2026-03-20' };

  it('gives the header when it does not find a necessary column', () => {
    const { payrolls, errors, header, missing } = parsePayrollJournal(REPORT, OTHER);
    expect(payrolls).toEqual([]);
    expect(errors).toContain('The file has no "Net Pay" column.');
    expect(header).toEqual(['Worker', 'Dept', 'Gross', 'FIT', 'FICA EE', 'FICA ER', 'Take Home']);
    expect(missing).toEqual(['check_date', 'employee_taxes', 'employer_taxes', 'net_pay', 'period_start', 'period_end']);
  });

  it('uses the columns and the dates that the person selects, and adds two columns with one use', () => {
    const { payrolls, errors, warnings, missing } = parsePayrollJournal(REPORT, {
      ...OTHER, dates: DATES,
      uses: { 0: 'employee', 1: 'department', 2: 'other', 3: 'employee_taxes', 4: 'employee_taxes', 5: 'employer_taxes', 6: 'net_pay' },
    });
    expect([errors, warnings, missing]).toEqual([[], [], []]);
    expect(payrolls).toHaveLength(1);
    expect(payrolls[0]).toMatchObject({
      ...OTHER, ...DATES, run_type: 'regular',
      totals: { wages: { other: 1500 }, employee_taxes: 264.75, employer_taxes: 114.75, net_pay: 1235.25 },
    });
    expect(payrolls[0].departments.map(({ department }) => department)).toEqual(['Front', 'Kitchen']);
  });

  it('checks the total row against the sum of the selected columns', () => {
    const { errors } = parsePayrollJournal(REPORT.replace('114.75,114.75', '114.00,114.75'), {
      ...OTHER, dates: DATES, uses: { 2: 'other', 3: 'employee_taxes', 4: 'employee_taxes', 5: 'employer_taxes', 6: 'net_pay' },
    });
    expect(errors).toEqual(['The rows do not add up to the total row for "FIT + FICA EE".']);
  });

  it('finds known names in a file of a different provider', () => {
    const { payrolls, errors } = parsePayrollJournal([
      'Employee,Pay Period,Check Date,Regular Earnings,Employee Taxes,Employer Taxes,Net Pay',
      'A,2026-03-02 - 2026-03-15,2026-03-20,100.00,10.00,5.00,90.00',
    ].join('\n'), { provider: 'paychex' });
    expect(errors).toEqual([]);
    expect(payrolls[0]).toMatchObject({ provider: 'paychex', totals: { net_pay: 90 } });
    expect(payrolls[0]).not.toHaveProperty('provider_name');
  });

  it('does not count a subtotal row as pay', () => {
    const header = 'Employee,Department,Pay Period,Check Date,Regular Earnings,Employee Taxes,Employer Taxes,Net Pay';
    const { payrolls, errors } = parsePayrollJournal([
      header, 'A,Bar,2026-03-02 - 2026-03-15,2026-03-20,100,10,5,90', 'Bar Total,,,,100,10,5,90',
      'B,Host,2026-03-02 - 2026-03-15,2026-03-20,200,20,10,180', 'Host Total,,,,200,20,10,180', 'Totals for the company,,,,300,30,15,270',
    ].join('\n'), OTHER);
    expect(errors).toEqual([]);
    expect(payrolls[0].totals.net_pay).toBe(270);
  });

  const HEADER = 'Employee,Department,Pay Period,Check Date,Regular Earnings,Employee Taxes,Net Pay';
  const row = (name: string, department: string, more: string) => `${name},${department},2026-03-02 - 2026-03-15,2026-03-20,100,10,90,${more}`;

  it('sends no employee when no column holds the names, so the pay of one person stays hidden', () => {
    const csv = [`${HEADER.replace('Employee,', 'Team Member,')},Employer Taxes`, row('Zelda', 'Manager', '5'), row('Zelda', 'Manager', '5'), row('Otto', 'Bar', '5')].join('\n');
    const { payrolls, warnings } = parsePayrollJournal(csv, OTHER);
    expect(payrolls[0].departments.map(({ employees }) => employees)).toEqual([[], []]);
    expect(warnings).toContain('No column holds the employee names. The departments post under "Other departments". Change the columns to select it.');
    const named = parsePayrollJournal(csv.replace('Team Member', 'Employee'), OTHER);
    expect(named.payrolls[0].departments.map(({ employees }) => employees)).toEqual([[2], [1]]);
  });

  it('refuses an employer tax column that has the sum of the other columns', () => {
    const csv = [`${HEADER},Employer FICA,Employer FUTA,Employer Taxes`, row('A', 'Bar', '7,1,8'), row('B', 'Bar', '14,2,16')].join('\n');
    const uses = { 0: 'employee', 1: 'department', 2: 'period', 3: 'check_date', 4: 'regular', 5: 'employee_taxes', 6: 'net_pay' } as const;
    expect(parsePayrollJournal(csv, { ...OTHER, uses: { ...uses, 7: 'employer_taxes', 8: 'employer_taxes', 9: 'employer_taxes' } }).errors)
      .toEqual(['The column "Employer Taxes" has the sum of the other columns for "Employer Taxes". The amount can count two times. Select "Not used" for it.']);
    const { payrolls, errors } = parsePayrollJournal(csv, { ...OTHER, uses: { ...uses, 7: 'employer_taxes', 8: 'employer_taxes' } });
    expect(errors).toEqual([]);
    expect(payrolls[0].totals.employer_taxes).toBe(24);
  });

  it('warns about two employer columns that are equal in each row', () => {
    const csv = [`${HEADER},Medical,Dental,Employer Taxes`, row('A', 'Bar', '50,50,5')].join('\n');
    const { payrolls, warnings } = parsePayrollJournal(csv, {
      ...OTHER, uses: { 0: 'employee', 2: 'period', 3: 'check_date', 4: 'regular', 5: 'employee_taxes', 6: 'net_pay', 7: 'employer_contributions', 8: 'employer_contributions', 9: 'employer_taxes' },
    });
    expect(payrolls).toHaveLength(1);
    expect(warnings[0]).toContain('The amount can count two times.');
  });

  it('does not refuse two equal costs when a third column is zero', () => {
    const csv = [`${HEADER},Employer Taxes,Match,Health,Dental`, row('A', 'Bar', '5,100,100,0'), row('B', 'Bar', '5,50,50,0')].join('\n');
    const { payrolls, errors, warnings } = parsePayrollJournal(csv, { ...OTHER, uses: {
      0: 'employee', 2: 'period', 3: 'check_date', 4: 'regular', 5: 'employee_taxes', 6: 'net_pay', 7: 'employer_taxes',
      8: 'employer_contributions', 9: 'employer_contributions', 10: 'employer_contributions',
    } });
    expect(errors).toEqual([]);
    expect(payrolls[0].totals.employer_contributions).toBe(300);
    expect(warnings[0]).toContain('The amount can count two times.');
  });

  it('does not count the subtotal of an employee as pay', () => {
    const csv = [`${HEADER},Employer Taxes,Note`, row('Lee Kim', 'Bar', '5,'), row('Lee Kim', 'Bar', '5,'),
      'Lee Kim,Bar,,,200,20,180,10,Employee Total', row('Ana Paz', 'Bar', '5,'), 'Grand Total,,,,300,30,270,15,'].join('\n');
    const { payrolls, errors } = parsePayrollJournal(csv, OTHER);
    expect(errors).toEqual([]);
    expect(payrolls[0].totals.net_pay).toBe(270);
  });

  it('sends no employee for a department with a row that has pay and no name', () => {
    const csv = [`${HEADER},Employer Taxes`, row('Lee Kim', 'Office', '5'), row('', 'Office', '5'), row('Ana Paz', 'Bar', '5')].join('\n');
    expect(parsePayrollJournal(csv, OTHER).payrolls[0].departments.map(({ department, employees }) => [department, employees]))
      .toEqual([['Bar', [2]], ['Office', []]]);
  });

  it('names a row that only its department shows as a subtotal', () => {
    const csv = [`${HEADER},Employer Taxes`, row('', 'Kitchen', '5'), row('', 'Total Wine', '5')].join('\n');
    const { payrolls, warnings } = parsePayrollJournal(csv, OTHER);
    expect(payrolls[0].totals.net_pay).toBe(90);
    expect(warnings).toContain('The import did not count these rows as pay, because their department looks like a subtotal: 3. Check them.');
  });

  it('accepts a department with a name such as "Total Wine"', () => {
    const { payrolls, errors } = parsePayrollJournal([`${HEADER},Employer Taxes`, row('A', 'Total Wine', '5')].join('\n'), { provider: 'gusto' });
    expect(errors).toEqual([]);
    expect(payrolls[0].departments[0].department).toBe('Total Wine');
  });

  it('names the unused column when the net pay does not agree', () => {
    const { errors, warnings } = parsePayrollJournal(
      [`${HEADER.replace('Regular Earnings', 'Base')},Employer Taxes`, row('A', 'Bar', '5')].join('\n'), OTHER);
    expect(errors).toEqual(['Row 2: the net pay does not agree with the other amounts.']);
    expect(warnings).toEqual(['The import does not use the column "Base". Check that it is not part of the pay.']);
  });

  it('refuses typed dates in the wrong order', () => {
    const { errors } = parsePayrollJournal(REPORT, {
      ...OTHER, dates: { ...DATES, period_start: '2026-03-16' },
      uses: { 2: 'other', 3: 'employee_taxes', 4: 'employee_taxes', 5: 'employer_taxes', 6: 'net_pay' },
    });
    expect(errors).toEqual(['The pay period is not correct.']);
  });
});
