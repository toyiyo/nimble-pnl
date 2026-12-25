import { describe, it, expect } from 'vitest';
import { measureMonth, formatReport, type MeasureInput, type MeasureLine } from '../../supabase/functions/_shared/accounting/aiMeasure';
import { assertLocalDatabase, EXPORT_SQL, localPsqlEnv, resolveReportPath } from '../../dev-tools/measure-ai-lib';

const accounts = [
  { id: 'food', code: '5100', name: 'Food Cost', type: 'cogs', description: null, needsPerson: false, isBank: false },
  { id: 'rent', code: '6020', name: 'Rent', type: 'expense', description: null, needsPerson: false, isBank: false },
];
let n = 0;
const line = (date: string, vendor: string, treatment: string | null, extra: Partial<MeasureLine> = {}): MeasureLine => ({
  id: `m${n++}`, date, amount: -80, description: vendor, merchantName: null, bankId: 'bank-1', bankName: 'Test Bank',
  brand: null, transfers: [], openItems: [], rule: null, approvedTreatment: treatment, ...extra,
});
const past = (vendor: string, treatment: string, count: number) =>
  Array.from({ length: count }, (_, i) => line(`2026-01-${String(i + 1).padStart(2, '0')}`, vendor, treatment));
const input = (lines: MeasureLine[], extra: Partial<MeasureInput> = {}): MeasureInput => ({
  accounts, lines, closedMonths: ['2026-02'], ...extra,
});

describe('measureMonth', () => {
  it('gives the accuracy by account and by confidence level', async () => {
    const report = await measureMonth(input([
      ...past('SAMPLE PRODUCE', 'account:food', 4), ...past('DEMO LANDLORD', 'account:rent', 4),
      line('2026-02-03', 'SAMPLE PRODUCE', 'account:food'),
      line('2026-02-04', 'SAMPLE PRODUCE', 'account:rent'),
      line('2026-02-05', 'DEMO LANDLORD', 'account:rent'),
      line('2026-02-06', 'NEW VENDOR', 'account:food'),
    ]), '2026-02');
    expect(report.lines).toBe(4);
    expect(report.byConfidence.high).toEqual({ lines: 3, correct: 2 });
    expect(report.byAccount.find((a) => a.treatment === 'account:rent')).toMatchObject({ lines: 2, correct: 1 });
    expect(report.sentToPerson).toBe(1);
    expect(report.targetMet).toBe(false);
  });

  it('does not use the hidden month or a later month as history', async () => {
    const report = await measureMonth(input([
      line('2026-02-01', 'SAMPLE PRODUCE', 'account:food'), line('2026-02-02', 'SAMPLE PRODUCE', 'account:food'),
      line('2026-02-03', 'SAMPLE PRODUCE', 'account:food'), line('2026-02-04', 'SAMPLE PRODUCE', 'account:food'),
      ...['01', '02', '03', '04'].map((d) => line(`2026-03-${d}`, 'SAMPLE PRODUCE', 'account:food')),
    ]), '2026-02');
    expect(report.lines).toBe(4);
    expect(report.sentToPerson).toBe(4);
  });

  it('does not use a rule that changed in or after the hidden month', async () => {
    const rule = (changedAt: string) => ({ id: 'r', name: 'r', accountId: 'food', splitLines: null, changedAt });
    const report = await measureMonth(input([
      line('2026-02-03', 'VENDOR ONE', 'account:food', { rule: rule('2026-02-10') }),
      line('2026-02-03', 'VENDOR TWO', 'account:food', { rule: rule('2026-01-10') }),
    ]), '2026-02');
    expect(report.sentToPerson).toBe(1);
    expect(report.byConfidence.medium).toEqual({ lines: 1, correct: 1 });
  });

  it('never gives the approved answer of the hidden month to the predictor', async () => {
    const seen: unknown[] = [];
    await measureMonth(input([line('2026-02-03', 'NEW VENDOR', 'account:food')]), '2026-02', async (body) => {
      seen.push(body);
      return { proposals: [] };
    });
    expect(seen).toHaveLength(1);
    expect(JSON.stringify(seen)).not.toContain('approvedTreatment');
  });

  it('refuses a month that is not closed', async () => {
    await expect(measureMonth(input([line('2026-04-03', 'X', 'account:food')]), '2026-04')).rejects.toThrow(/not closed/);
  });

  it('does not count a line with no approved answer', async () => {
    expect((await measureMonth(input([line('2026-02-03', 'X', null)]), '2026-02')).lines).toBe(0);
  });

  it('prints the target line', async () => {
    const report = await measureMonth(input([
      ...past('SAMPLE PRODUCE', 'account:food', 4), line('2026-02-03', 'SAMPLE PRODUCE', 'account:food')]), '2026-02');
    const text = formatReport(report);
    expect(text).toContain('Target: 95% correct for high confidence lines. Result: 100.0% (1 of 1). Target met.');
    expect(text).toContain('5100 Food Cost');
  });
});

describe('resolveReportPath', () => {
  it('refuses a path in the repository', () => {
    expect(() => resolveReportPath('/work/repo/out/report.txt', '/work/repo', '/work/repo')).toThrow(/outside the repository/);
    expect(() => resolveReportPath('report.txt', '/work/repo', '/work/repo/sub')).toThrow(/outside the repository/);
  });
  it('accepts a path outside the repository', () => {
    expect(resolveReportPath('/work/reports/r.txt', '/work/repo', '/work/repo')).toBe('/work/reports/r.txt');
    expect(resolveReportPath('../repo-reports/r.txt', '/work/repo', '/work/repo')).toBe('/work/repo-reports/r.txt');
  });
});

describe('EXPORT_SQL', () => {
  it('reads in one read-only transaction and writes nothing', () => {
    const statements = EXPORT_SQL.split(';').map((part) => part.trim()).filter(Boolean);
    expect(statements).toHaveLength(3);
    expect(statements[0]).toBe('BEGIN READ ONLY');
    expect(statements[2]).toBe('ROLLBACK');
    expect(EXPORT_SQL).not.toMatch(/\b(insert|update|delete|truncate|alter|create|drop|copy|call|do)\b/i);
  });
});

describe('localPsqlEnv', () => {
  it('deletes each PG setting, because it can replace the host', () => {
    expect(localPsqlEnv({ PATH: '/bin', PGHOSTADDR: '192.0.2.1', PGSERVICE: 'remote', PGPASSWORD: 'x' })).toEqual({
      PATH: '/bin', PGPASSWORD: 'x', PGOPTIONS: '-c default_transaction_read_only=on',
    });
  });
});

describe('assertLocalDatabase', () => {
  it.each(['postgresql://postgres:postgres@127.0.0.1:54322/postgres', 'postgresql://postgres@localhost/postgres'])(
    'accepts %s', (url) => expect(() => assertLocalDatabase(url)).not.toThrow());
  it.each(['postgresql://postgres@db.example.com/postgres', 'postgresql://postgres@localhost/postgres?host=db.example.com',
    'postgresql://postgres@localhost/postgres?%68ost=db.example.com', 'postgresql://postgres@localhost/postgres?service=remote'])(
    'refuses %s', (url) => expect(() => assertLocalDatabase(url)).toThrow(/on this machine/));
});
