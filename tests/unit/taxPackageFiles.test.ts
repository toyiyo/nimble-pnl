import { describe, expect, it } from 'vitest';
import * as XLSX from 'xlsx';
import { buildTaxArchive } from '@/lib/taxPackage/archive';
import { buildTaxPdf } from '@/lib/taxPackage/pdf';
import { safeText, TAX_PACKAGE_SECTIONS } from '@/lib/taxPackage/sections';
import type { LoadedTaxPackage, TaxSectionKey } from '@/lib/taxPackage/types';
import { buildTaxWorkbook } from '@/lib/taxPackage/workbook';

const KEYS: TaxSectionKey[] = [
  'adjusted_trial_balance', 'trial_balance', 'income_statement', 'balance_sheet', 'cash_flow', 'general_ledger',
  'sales_tax', 'tax_lines', 'equipment', 'loans', 'bank_reconciliations',
];

function makePackage(): LoadedTaxPackage {
  const missing: Partial<Record<TaxSectionKey, string>> = {
    loans: 'No loan register exists',
  };
  const rows: LoadedTaxPackage['rows'] = {
    adjusted_trial_balance: [
      { line_type: 'account', account_code: '6500', account_name: '=HYPERLINK("http://example.com")', account_type: 'expense',
        before_debit: 0, before_credit: 0, adjustment_debit: 300, adjustment_credit: 0, after_debit: 300, after_credit: 0 },
      { line_type: 'total', account_name: 'Total', before_debit: 1082.5, before_credit: 1082.5, adjustment_debit: 300, adjustment_credit: 300, after_debit: 1082.5, after_credit: 1082.5 },
    ],
    trial_balance: [{ account_code: '1000', account_name: '@Cash', account_type: 'asset', debit_balance: 762.5, credit_balance: 0 }],
    income_statement: [{ section: 'sales', line_type: 'total', line_key: 'net_sales', account_name: 'Net sales', amount: 1000 }],
    balance_sheet: [{ section: 'assets', line_type: 'total', line_key: 'total_assets', account_name: 'Total assets', amount: 762.5 }],
    cash_flow: [{ section: 'operating', line_type: 'total', line_key: 'net_operating', account_name: 'Net operating', amount: -25.75 }],
    general_ledger: [
      { account_code: '1000', account_name: 'Cash', entry_date: '2025-03-05', entry_number: '-JE-1', description: '+1 refund', debit: 12.34, credit: 0, running_balance: 12.34, entry_kind: 'standard', entry_source: 'user', reference_type: 'test' },
    ],
    sales_tax: [
      { side: 'register', line_key: 'gross_sales', pos_system: '', amount: 100, is_available: true, note: '' },
      { side: 'register', line_key: 'sales_with_no_tax', pos_system: '', amount: null, is_available: false, note: 'toast does not give taxable sales' },
    ],
    tax_lines: [
      { line_type: 'account', tax_form: null, tax_line: null, account_code: '1000', account_name: 'Cash', account_type: 'asset', debit_balance: 762.5, credit_balance: 0 },
    ],
    equipment: [{ line_type: 'asset', asset_name: 'Test Oven', purchase_date: '2024-07-01', purchase_cost: 1200, depreciation_in_period: 500, accumulated_depreciation: 1100, net_book_value: 100 }],
    loans: [],
    bank_reconciliations: [
      { line_type: 'report', account_name: 'Test Checking', bank: 'Test Bank 1111', statement_date: '2025-11-30', start_balance: 0, cleared_total: 100, end_balance: 100, uncleared_total: 30, ledger_balance: 130, changes_after: null },
      { line_type: 'missing', account_name: 'Test Savings', bank: 'Test Bank 2222', note: 'No completed reconciliation in this period' },
    ],
  };
  return {
    header: {
      id: 'p1', restaurant_name: 'Test Taqueria', period_start: '2025-01-01', period_end: '2025-12-31', created_at: '2026-01-15T10:00:00Z', is_period_over: false,
      months: [{ month: '2025-11', is_closed: true }, { month: '2025-12', is_closed: false }],
      manifest: KEYS.map((section) => ({
        section, status: missing[section] ? 'not_available' : 'ready', reason: missing[section] ?? '',
        page_count: 1, row_count: rows[section].length,
      })),
    },
    rows,
  };
}

const read = (bytes: Uint8Array) => XLSX.read(bytes, { type: 'array', cellFormula: true });
const grid = (book: XLSX.WorkBook, sheet: string) => XLSX.utils.sheet_to_json<unknown[]>(book.Sheets[sheet], { header: 1 });
const sheetOf = (key: TaxSectionKey) => TAX_PACKAGE_SECTIONS.find((s) => s.key === key)!.sheetName;

describe('the Excel file of the tax package', () => {
  const book = read(buildTaxWorkbook(makePackage()));

  it('has a contents sheet and one sheet for each section', () => {
    expect(TAX_PACKAGE_SECTIONS.map((s) => s.key)).toEqual(KEYS);
    expect(book.SheetNames).toEqual(['Contents', ...TAX_PACKAGE_SECTIONS.map((s) => s.sheetName)]);
  });

  it('names a section that is not available, with the reason', () => {
    const contents = grid(book, 'Contents').flat().join('|');
    expect(contents).toContain('Loan balances|Not available|No loan register exists');
    expect(grid(book, sheetOf('loans')).flat().join('|')).toContain('Not available: No loan register exists');
  });

  it('shows the state of each month and warns for a period that is not over', () => {
    const contents = grid(book, 'Contents').flat().join('|');
    expect(contents).toContain('2025-11|Closed');
    expect(contents).toContain('2025-12|Open');
    expect(contents).toContain('Warning: this period is not over');
  });

  it('has the same amounts as the section, as numbers', () => {
    const pkg = makePackage();
    for (const section of TAX_PACKAGE_SECTIONS) {
      const money = section.columns.filter((c) => c.kind === 'money').map((c) => c.key);
      const want = pkg.rows[section.key].flatMap((row) => money.map((key) => row[key]).filter((v) => typeof v === 'number'));
      const got = grid(book, section.sheetName).flat().filter((v) => typeof v === 'number');
      expect(got, section.key).toEqual(want);
    }
  });

  it('shows "Not available" for a line with no data, not zero', () => {
    const row = grid(book, sheetOf('sales_tax')).find((r) => r.includes('Sales with no tax'));
    expect(row).toContain('Not available');
    expect(row).not.toContain(0);
  });

  it('shows an account that has no tax line', () => {
    expect(grid(book, sheetOf('tax_lines')).flat()).toContain('No tax line');
  });

  it('makes no formula from a text cell that starts with = + - or @', () => {
    const texts: string[] = [];
    for (const name of book.SheetNames) {
      for (const [address, cell] of Object.entries(book.Sheets[name])) {
        if (address.startsWith('!')) continue;
        expect(cell.f, `${name}!${address}`).toBeUndefined();
        if (cell.t === 's') texts.push(cell.v as string);
      }
    }
    expect(texts.filter((t) => /^[=+\-@\t\r]/.test(t))).toEqual([]);
    expect(texts).toContain('\'=HYPERLINK("http://example.com")');
    expect(texts).toContain("'+1 refund");
  });
});

describe('safeText', () => {
  it.each(['=1+1', ' =1+1', '\n=1+1', '\u00a0@x', '\t-1', '+1', '\r\n  +1', '\ufeff=1'])('stops the formula in %j', (value) => {
    expect(safeText(value)).toBe(`'${value}`);
  });
  it.each(['Rent', '1-2', ' a = b', ''])('does not change %j', (value) => {
    expect(safeText(value)).toBe(value);
  });
});

describe('the PDF file of the tax package', () => {
  const text = new TextDecoder('latin1').decode(buildTaxPdf(makePackage()));

  it('has each section title', () => {
    for (const section of TAX_PACKAGE_SECTIONS) expect(text, section.key).toContain(section.title);
  });
  it('has the same amounts as the sections', () => {
    for (const amount of ['1,082.50', '762.50', '1,000.00', '-25.75', '1,200.00', '1,100.00']) expect(text).toContain(amount);
  });
  it('shows the open months and the warning', () => {
    expect(text).toContain('Closed months: 1 of 2. Open: 2025-12');
    expect(text).toContain('Warning: this period is not over');
  });
  it('names the sections that are not available', () => {
    expect(text).toContain('Not available: No loan register exists');
    expect(text).toMatch(/Test Savings|Savings/);
  });
  it('sends the reader to the Excel file for the general ledger lines', () => {
    expect(text).toContain('The Excel file has the 1 lines of this section.');
  });
});

describe('the ZIP file of the tax package', () => {
  it('holds one Excel file and one PDF file', () => {
    const { fileName, bytes } = buildTaxArchive(makePackage());
    expect(fileName).toBe('tax-package-test-taqueria-2025-01-01-to-2025-12-31.zip');
    const zip = XLSX.CFB.read(bytes, { type: 'array' });
    // The reader adds a marker entry that is not in the file, and it sorts the names.
    const names = zip.FileIndex.filter((f) => f.size > 0 && f.name !== '\u0001Sh33tJ5').map((f) => f.name);
    expect(names.sort()).toEqual(['tax-package-test-taqueria-2025-01-01-to-2025-12-31.pdf', 'tax-package-test-taqueria-2025-01-01-to-2025-12-31.xlsx']);
    const xlsx = zip.FileIndex.find((f) => f.name.endsWith('.xlsx'))!;
    expect(read(new Uint8Array(xlsx.content as Uint8Array)).SheetNames).toHaveLength(12);
  });
});
