import { readFileSync } from 'node:fs';
import path from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { parsePayrollJournal } from '@/lib/payrollImport/payrollJournal';

const parseGustoJournal = (text: string) => parsePayrollJournal(text, { provider: 'gusto' });

const CSV = readFileSync(path.resolve(__dirname, '../fixtures/gusto-payroll-journal.csv'), 'utf8');
const PRIVATE = /quill|zelda|fennimore|otto|brambleby|ida\b|invented way|000-00|xxxx/i;

afterEach(() => vi.restoreAllMocks());

describe('parseGustoJournal', () => {
  it('reduces the file to department totals', () => {
    const { payrolls, errors, warnings } = parseGustoJournal(CSV);
    expect(errors).toEqual([]);
    expect(warnings).toEqual([]);
    expect(payrolls).toEqual([
      {
        provider: 'gusto',
        run_type: 'regular',
        period_start: '2026-03-02',
        period_end: '2026-03-15',
        check_date: '2026-03-20',
        totals: {
          wages: { regular: 1500, overtime: 100 }, paycheck_tips: 300, cash_tips: 40,
          employer_taxes: 150, employee_taxes: 350, employer_contributions: 0,
          deductions: 50, reimbursements: 20, net_pay: 1520,
        },
        departments: [
          {
            department: 'Front', employees: [2, 3], wages: { regular: 500 }, paycheck_tips: 300, cash_tips: 40,
            employer_taxes: 60, employee_taxes: 150, employer_contributions: 0,
            deductions: 0, reimbursements: 20, net_pay: 670,
          },
          {
            department: 'Kitchen', employees: [1], wages: { regular: 1000, overtime: 100 }, paycheck_tips: 0, cash_tips: 0,
            employer_taxes: 90, employee_taxes: 200, employer_contributions: 0,
            deductions: 50, reimbursements: 0, net_pay: 850,
          },
        ],
      },
    ]);
  });

  it('gives the same result when the rows have a different order', () => {
    const lines = CSV.trim().split('\n');
    const swapped = [...lines.slice(0, 3), lines[5], lines[3], lines[4], lines[6]].join('\n');
    // The employee numbers follow the file. The server does not keep or compare them.
    const amounts = (csv: string) => parseGustoJournal(csv).payrolls.map((payroll) => ({
      ...payroll, departments: payroll.departments.map((department) => ({ ...department, employees: department.employees.length })),
    }));
    expect(amounts(swapped)).toEqual(amounts(CSV));
  });

  it('keeps no private value in the result, a message or the console', () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m));
    const broken = CSV.replace('$850.00', '$851.00').replace('$420.10', 'Zelda Quill');
    for (const text of [CSV, broken, CSV.replace('03/20/2026', 'Quill'), CSV.replace(/Department/, 'Team')]) {
      expect(JSON.stringify(parseGustoJournal(text))).not.toMatch(PRIVATE);
    }
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });

  it('gives the row and the column of an amount that is not a number', () => {
    const { payrolls, errors } = parseGustoJournal(CSV.replace('$420.10', 'abc'));
    expect(payrolls).toEqual([]);
    expect(errors).toEqual(['Row 5: "Net Pay" is not an amount.']);
  });

  it('refuses a row that does not agree with its net pay', () => {
    const { payrolls, errors } = parseGustoJournal(CSV.replace('$850.00', '$851.00').replace('$1,520.00', '$1,521.00'));
    expect(payrolls).toEqual([]);
    expect(errors).toEqual(['Row 4: the net pay does not agree with the other amounts.']);
  });

  it('refuses a file when the total row does not agree', () => {
    const { errors } = parseGustoJournal(CSV.replace('$1,520.00', '$1,519.00'));
    expect(errors).toEqual(['The rows do not add up to the total row for "Net Pay".']);
  });

  it('names the missing columns', () => {
    const { payrolls, errors } = parseGustoJournal(CSV.replace('Check Date', 'Something'));
    expect(payrolls).toEqual([]);
    expect(errors).toEqual(['The file has no "Check Date" column.']);
  });

  it('warns about an unknown column that has amounts', () => {
    const lines = CSV.trim().split('\n');
    const extra = lines.map((l, i) => (i < 2 ? l : i === 2 ? `${l},Mystery Pay` : `${l},$5.00`)).join('\n');
    const { payrolls, warnings } = parseGustoJournal(extra);
    expect(payrolls).toHaveLength(1);
    expect(warnings).toEqual(['The import does not use the column "Mystery Pay". Check that it is not part of the pay.']);
  });

  it('reads two payrolls, ISO dates, parentheses and a combined pay period', () => {
    const csv = [
      'Employee,Pay Period,Payday,Regular Earnings,Employee Taxes,Employer Taxes,Net Pay',
      'A,2026-03-02 - 2026-03-15,2026-03-20,100.00,10.00,5.00,90.00',
      'A,2026-03-16 - 2026-03-29,2026-04-03,(100.00),(10.00),(5.00),(90.00)',
    ].join('\n');
    const { payrolls, errors } = parseGustoJournal(csv);
    expect(errors).toEqual([]);
    expect(payrolls.map((p) => [p.period_start, p.check_date, p.departments.length, p.totals.net_pay])).toEqual([
      ['2026-03-02', '2026-03-20', 0, 90],
      ['2026-03-16', '2026-04-03', 0, -90],
    ]);
  });

  it('has no rounding error in the totals', () => {
    const header = 'Employee,Pay Period Start,Pay Period End,Check Date,Regular Earnings,Employee Taxes,Employer Taxes,Net Pay';
    const rows = Array.from({ length: 30 }, () => 'A,03/02/2026,03/15/2026,03/20/2026,0.10,0.00,0.00,0.10');
    expect(parseGustoJournal([header, ...rows].join('\n')).payrolls[0].totals.wages.regular).toBe(3);
  });

  it('refuses a file with no payroll', () => {
    expect(parseGustoJournal('').errors).toEqual(['This is not a payroll journal. The file has no header row with "Net Pay".']);
  });

  it('refuses a file with a quote that does not close', () => {
    const { payrolls, errors } = parseGustoJournal(CSV.replace('1 Invented Way', '"1 Invented Way'));
    expect(payrolls).toEqual([]);
    expect(errors[0]).toMatch(/^Row \d+: a quote is not correct\./);
  });

  it('does not count a total row with a check date as an employee', () => {
    const dated = CSV.replace('Total,,,,,,,', 'Total,,,,03/02/2026,03/15/2026,03/20/2026,');
    expect(parseGustoJournal(dated).payrolls).toEqual(parseGustoJournal(CSV).payrolls);
  });

  it('accepts a total row for each payroll and one for the file', () => {
    const rows = CSV.trim().split('\n');
    const later = rows.slice(3).map((row) => row.replace(/03\/20\/2026/, '03/21/2026'));
    const grand = 'Grand Total,,,,,,,,"$3,000.00",,$200.00,$600.00,$80.00,$40.00,$700.00,$100.00,$300.00,,"$3,040.00",,,';
    const { payrolls, errors } = parseGustoJournal([...rows, ...later, grand].join('\n'));
    expect(errors).toEqual([]);
    expect(payrolls).toHaveLength(2);
  });

  it('names the employer tax column when it is missing, and warns about each unknown amount', () => {
    expect(parseGustoJournal(CSV.replace('Employer Taxes', 'Employer Social Security Total')).errors)
      .toEqual(['The file has no "Employer Taxes" column.']);
    const { warnings } = parseGustoJournal(CSV.replace('Employer Contributions', 'Total Employer Contributions')
      .replace('$90.00,,', '$90.00,$75.00,'));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('"Total Employer Contributions"');
  });

  it('warns when the file has no total row', () => {
    const { payrolls, warnings } = parseGustoJournal(CSV.trim().split('\n').slice(0, -1).join('\n'));
    expect(payrolls).toHaveLength(1);
    expect(warnings).toEqual(['The file does not end with a total row. Check that the file is complete.']);
  });

  it('refuses a row that a comma moved into different columns', () => {
    const header = 'Employee,Pay Period,Check Date,Regular Earnings,Employee Taxes,Employer Taxes,Net Pay,Home Address,Department';
    const row = 'A,2026-03-02 - 2026-03-15,2026-03-20,100.00,10.00,5.00,90.00,1 Invented Way, Apt 4,Kitchen';
    expect(parseGustoJournal(`${header}\n${row}`)).toMatchObject({ payrolls: [], errors: ['Row 2: the row has more cells than the header.'] });
  });

  it('refuses a department with the name of an employee or with a long number', () => {
    for (const name of ['Zelda Quill', '"Quill, Zelda"', 'zelda  quill', 'Zelda Quill (Manager)']) {
      expect(parseGustoJournal(CSV.replace('Zelda,Kitchen', `Zelda,${name}`)).errors)
        .toEqual(['Row 4: the department has the name of an employee.']);
    }
    expect(parseGustoJournal(CSV.replace('Zelda,Kitchen', 'Zelda,000-00-0000')).errors)
      .toEqual(['Row 4: the department has four or more digits.']);
  });

  it('puts "Kitchen" and "kitchen" in one department', () => {
    const { payrolls } = parseGustoJournal(CSV.replace('Ida,Front', 'Ida,front'));
    expect(payrolls[0].departments.map((d) => d.department)).toEqual(['Front', 'Kitchen']);
  });

  it('warns when rows follow the last total row', () => {
    const rows = CSV.trim().split('\n');
    const { payrolls, warnings } = parseGustoJournal([...rows, rows[3].replace('03/20/2026', '03/27/2026')].join('\n'));
    expect(payrolls).toHaveLength(2);
    expect(warnings).toEqual(['The file does not end with a total row. Check that the file is complete.']);
  });

  it('finds a total label in the department column', () => {
    const dated = CSV.replace('Total,,,,,,,', ',,Total,,03/02/2026,03/15/2026,03/20/2026,');
    expect(parseGustoJournal(dated).payrolls).toEqual(parseGustoJournal(CSV).payrolls);
  });

  it('accepts two levels of totals after one payroll', () => {
    const rows = CSV.trim().split('\n');
    const later = rows.slice(3, 6).map((row) => row.replace('03/20/2026', '03/27/2026'));
    const total = rows[6];
    expect(parseGustoJournal([...rows, ...later, total, total.replace('Total', 'Payroll Total')].join('\n')).errors).toEqual([]);
  });

  it('accepts a department that is also a last name', () => {
    const { payrolls, errors } = parseGustoJournal(CSV.replace('Quill,Zelda,Kitchen', 'Cook,Zelda,Cook'));
    expect(errors).toEqual([]);
    expect(payrolls[0].departments.map((d) => d.department)).toEqual(['Cook', 'Front']);
  });

  it('does not count an employee who has no pay', () => {
    const { payrolls } = parseGustoJournal([
      'Employee,Department,Pay Period,Payday,Regular Earnings,Employee Taxes,Employer Taxes,Net Pay',
      'A,Bar,2026-03-02 - 2026-03-15,2026-03-20,777.00,0,0,777.00',
      'B,Bar,2026-03-02 - 2026-03-15,2026-03-20,0,0,0,0',
    ].join('\n'));
    expect(payrolls[0].departments[0].employees).toEqual([1]);
  });
});
