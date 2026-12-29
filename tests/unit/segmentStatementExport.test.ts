import { describe, it, expect } from 'vitest';
import * as XLSX from 'xlsx';
import { monthNames, undividedCauses, ROUNDING_NOTE, pivotSegmentRows, type SegmentExportRow } from '@/lib/accounting/segmentStatement';
import { buildFranchiseWorkbook, buildSegmentSheet, buildSegmentWorkbook, labelsFromWorkbook } from '@/lib/accounting/segmentWorkbook';
import { layoutFromJson, layoutFromLabels } from '@/lib/accounting/exportLayout';

const COLUMNS = [
  { column_order: 1, column_type: 'segment', segment_id: 's1', segment_name: 'Noodle Example' },
  { column_order: 2, column_type: 'segment', segment_id: 's2', segment_name: 'Taco Example' },
  { column_order: 3, column_type: 'shared', segment_id: null, segment_name: 'Shared' },
  { column_order: 4, column_type: 'total', segment_id: null, segment_name: 'Total' },
] as const;

function line(
  row_order: number, row_type: SegmentExportRow['row_type'], label: string,
  amounts: number[], direct: number[], extra: Partial<SegmentExportRow> = {},
): SegmentExportRow[] {
  return COLUMNS.map((column, i) => ({
    row_order, row_type, label, code: null, account_id: null, line_key: null,
    ...column, amount: amounts[i], direct_amount: direct[i], ...extra,
  }));
}
function textRow(row_order: number, row_type: SegmentExportRow['row_type'], label: string): SegmentExportRow {
  return {
    row_order, row_type, label, code: null, account_id: null, line_key: null,
    column_order: null, column_type: null, segment_id: null, segment_name: null, amount: null, direct_amount: null,
  };
}

const rows: SegmentExportRow[] = [
  // The order of the input must not matter.
  ...line(4, 'share', 'Share of net sales 2026-03', [0.6667, 0.3333, 0, 1], [600, 300, 0, 900], { line_key: 'share:2026-03' }),
  ...line(5, 'share', 'Share of net sales 2026-05', [0, 0, 1, 1], [0, 0, 0, 0], { line_key: 'share:2026-05' }),
  textRow(1, 'heading', 'Non-controllable'),
  ...line(2, 'account', 'Rent', [66.67, 33.33, 100, 200], [0, 0, 200, 200], { code: '6903', account_id: 'a6' }),
  ...line(3, 'total', 'Net income', [318.33, 241.67, -100, 460], [385, 265, -190, 460], { line_key: 'net_income' }),
];

const options = {
  title: 'Income statement by brand', restaurantName: 'Example Kitchen',
  from: '2026-03-01', to: '2026-05-31', divided: true,
};

describe('pivotSegmentRows', () => {
  const statement = pivotSegmentRows(rows);

  it('puts the columns and the lines in the order of the server', () => {
    expect(statement.columns.map((c) => c.name)).toEqual(['Noodle Example', 'Taco Example', 'Shared', 'Total']);
    expect(statement.lines.map((l) => l.label)).toEqual(['Non-controllable', 'Rent', 'Net income']);
  });

  it('keeps the shares apart from the money lines', () => {
    expect(statement.shares.map((s) => s.month)).toEqual(['2026-03', '2026-05']);
    expect(statement.shares[0].cells.s1.amount).toBe(0.6667);
  });

  it('lists the months that are not divided', () => {
    expect(statement.undividedMonths).toEqual(['2026-05']);
  });

  it('separates sales with no brand from brands with no sales', () => {
    const share = (month: string, sales: number[]) => line(9, 'share', `Share of net sales ${month}`, [0, 0, 1, 1], sales, { line_key: `share:${month}` });
    const months = pivotSegmentRows([
      ...share('2026-01', [0, 0, 900, 900]), ...share('2026-02', [0, 0, 0, 0]), ...share('2026-03', [-20, 0, 900, 880]), ...share('2026-04', [50, -50, 0, 0]),
    ]);
    expect(undividedCauses(months)).toEqual({ withoutBrand: ['2026-01'], withoutSales: ['2026-02', '2026-03', '2026-04'] });
    expect(monthNames(['2026-01', '2026-02', '2026-03'])).toBe('January 2026, February 2026 and March 2026');
    const text = buildSegmentSheet(months, options).flat().filter((c) => typeof c === 'string' && c.startsWith('Not divided'));
    expect(text).toEqual([
      'Not divided: the sales of January 2026 have no brand, location or department. The total is correct. The amounts stay in Shared.',
      'Not divided: no column has sales above zero in February 2026, March 2026 and April 2026. The amounts stay in Shared.',
    ]);
  });

  it('gives an empty statement for no rows', () => {
    expect(pivotSegmentRows([])).toEqual({ columns: [], lines: [], shares: [], undividedMonths: [] });
  });
});

describe('the Excel export', () => {
  const statement = pivotSegmentRows(rows);

  it('has the same rows and amounts as the page', () => {
    const sheet = buildSegmentSheet(statement, options);
    const rent = sheet.find((r) => r[1] === 'Rent');
    const net = sheet.find((r) => r[1] === 'Net income');
    expect(rent).toEqual(['6903', 'Rent', 66.67, 33.33, 100, 200]);
    expect(net).toEqual(['', 'Net income', 318.33, 241.67, -100, 460]);
  });

  it('shows the amounts before the division when the page does', () => {
    const sheet = buildSegmentSheet(statement, { ...options, divided: false });
    expect(sheet.find((r) => r[1] === 'Rent')).toEqual(['6903', 'Rent', 0, 0, 200, 200]);
  });

  it('writes the percentages and names the months that are not divided', () => {
    const sheet = buildSegmentSheet(statement, options);
    expect(sheet.find((r) => r[1] === 'Share of net sales 2026-03')).toEqual(['', 'Share of net sales 2026-03', 0.6667, 0.3333, 0, 1]);
    expect(sheet.flat().some((c) => typeof c === 'string' && c.includes('May 2026') && c.includes('Shared'))).toBe(true);
  });

  it('says that Shared amounts round in each report, only when they are divided', () => {
    const hasNote = (divided: boolean) => buildSegmentSheet(statement, { ...options, divided }).flat().includes(ROUNDING_NOTE);
    expect(hasNote(true)).toBe(true);
    expect(hasNote(false)).toBe(false);
  });

  it('writes numbers, not text, and survives a round trip', () => {
    const workbook = buildSegmentWorkbook(statement, options);
    const again = XLSX.read(XLSX.write(workbook, { type: 'array', bookType: 'xlsx' }), { type: 'array', cellNF: true });
    const sheet = again.Sheets[again.SheetNames[0]];
    const cells = Object.entries(sheet).filter(([ref]) => !ref.startsWith('!')).map(([, cell]) => cell as XLSX.CellObject);
    expect(cells.find((c) => c.v === 66.67)).toMatchObject({ t: 'n', z: '#,##0.00;(#,##0.00)' });
    expect(cells.find((c) => c.v === 0.6667)).toMatchObject({ t: 'n', z: '0.00%' });
  });
});

describe('the franchise workbook', () => {
  const statement = pivotSegmentRows([
    ...line(1, 'account', 'Revenue', [600, 0, 0, 600], [600, 0, 0, 600], { code: 'N1' }),
    ...line(2, 'reconciliation', 'Net income in the books', [500, 0, 0, 500], [500, 0, 0, 500], { line_key: 'book_net_income' }),
  ]);

  it('has one sheet for each brand and one reconciliation sheet, with legal names', () => {
    const long = 'A very long brand name / with a slash and more';
    const workbook = buildFranchiseWorkbook(
      [{ name: long, statement }, { name: long, statement }, { name: 'Reconciliation', statement }], statement, options,
    );
    expect(workbook.SheetNames).toHaveLength(4);
    expect(new Set(workbook.SheetNames.map((n) => n.toLowerCase())).size).toBe(4);
    expect(workbook.SheetNames.every((n) => n.length <= 31 && !/[[\]:*?/\\]/.test(n))).toBe(true);
    expect(workbook.SheetNames[3]).toBe('Reconciliation');
  });

  it('puts a title above the reconciliation rows', () => {
    const labels = buildSegmentSheet(statement, options).map((r) => r[1]);
    expect(labels.indexOf('Reconciliation')).toBe(labels.indexOf('Net income in the books') - 1);
  });
});

describe('the layout files', () => {
  const accounts = [
    { id: 'a4', account_code: '6901', account_name: 'Test Labor' },
    { id: 'a6', account_code: '6903', account_name: 'Test Rent' },
  ];

  it('reads a JSON layout', () => {
    const layout = { version: 1, rows: [{ type: 'blank' }] };
    expect(layoutFromJson(JSON.stringify(layout))).toEqual(layout);
  });

  it('refuses a file that is not a layout', () => {
    expect(() => layoutFromJson('{"rows": 1}')).toThrow('This file is not an export layout');
    expect(() => layoutFromJson('nothing')).toThrow('This file is not an export layout');
  });

  it('proposes a line for each label of a spreadsheet', () => {
    const layout = layoutFromLabels(
      [{ code: '', label: 'Net Sales' }, { code: '6901', label: 'Crew' }, { code: '', label: 'test rent' }, { code: '', label: 'Royalty' }],
      accounts,
    );
    expect(layout.rows).toEqual([
      { type: 'total', label: 'Net Sales', line_key: 'net_sales' },
      { type: 'accounts', label: 'Crew', code: '6901', account_ids: ['a4'] },
      { type: 'accounts', label: 'test rent', account_ids: ['a6'] },
      { type: 'heading', label: 'Royalty' },
    ]);
  });

  it('uses each account one time', () => {
    const layout = layoutFromLabels([{ code: '', label: 'Test Rent' }, { code: '', label: 'Test Rent' }], accounts);
    expect(layout.rows.filter((r) => r.type === 'accounts')).toHaveLength(1);
  });

  it('reads the code and the label of each row of a spreadsheet, without the amounts', () => {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
      ['Example report'], [], [6901, 'Crew', 12.5], [null, 'Net Sales', 99], ['Royalty', 5],
    ]), 'S');
    expect(labelsFromWorkbook(workbook)).toEqual([
      { code: '', label: 'Example report' }, { code: '6901', label: 'Crew' },
      { code: '', label: 'Net Sales' }, { code: '', label: 'Royalty' },
    ]);
  });
});
