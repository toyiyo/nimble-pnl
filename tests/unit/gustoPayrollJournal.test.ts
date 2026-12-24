import { readFileSync } from 'node:fs';
import path from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { parseGustoJournal } from '@/lib/payrollImport/gustoJournal';

const CSV = readFileSync(path.resolve(__dirname, '../fixtures/gusto-payroll-journal.csv'), 'utf8');
const PRIVATE = /quill|zelda|fennimore|otto|brambleby|ida\b|invented way|000-00|xxxx/i;

afterEach(() => vi.restoreAllMocks());

describe('parseGustoJournal', () => {
  it('reduces the file to department totals', () => {
    const { payrolls, errors } = parseGustoJournal(CSV);
    expect(errors).toEqual([]);
    expect(payrolls).toEqual([
      {
        provider: 'gusto',
        run_type: 'regular',
        period_start: '2026-03-02',
        period_end: '2026-03-15',
        check_date: '2026-03-20',
        departments: [
          {
            department: 'Front', wages: { regular: 500 }, paycheck_tips: 300, cash_tips: 40,
            employer_taxes: 60, employee_taxes: 150, employer_contributions: 0,
            deductions: 0, reimbursements: 20, net_pay: 670,
          },
          {
            department: 'Kitchen', wages: { regular: 1000, overtime: 100 }, paycheck_tips: 0, cash_tips: 0,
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
    expect(parseGustoJournal(swapped).payrolls).toEqual(parseGustoJournal(CSV).payrolls);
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
    expect(payrolls.map((p) => [p.period_start, p.check_date, p.departments[0].department, p.departments[0].net_pay])).toEqual([
      ['2026-03-02', '2026-03-20', 'No department', 90],
      ['2026-03-16', '2026-04-03', 'No department', -90],
    ]);
  });

  it('has no rounding error in the totals', () => {
    const header = 'Employee,Pay Period Start,Pay Period End,Check Date,Regular Earnings,Employee Taxes,Net Pay';
    const rows = Array.from({ length: 30 }, () => 'A,03/02/2026,03/15/2026,03/20/2026,0.10,0.00,0.10');
    expect(parseGustoJournal([header, ...rows].join('\n')).payrolls[0].departments[0].wages.regular).toBe(3);
  });

  it('refuses a file with no payroll', () => {
    expect(parseGustoJournal('').errors).toEqual(['This is not a payroll journal. The file has no header row with "Net Pay".']);
  });
});
