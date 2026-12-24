import * as XLSX from 'xlsx';

import type { SegmentStatementData } from './segmentStatement';

export interface SegmentSheetOptions {
  title: string;
  restaurantName: string;
  /** YYYY-MM-DD */
  from: string;
  to: string;
  /** true: Shared amounts are divided between the brands. false: they stay in Shared. */
  divided: boolean;
}

type SheetCell = string | number;

const MONEY_FORMAT = '#,##0.00;(#,##0.00)';
const PERCENT_FORMAT = '0.00%';
const HEADER_ROWS = 5;
const LABEL_COLUMNS = 2;

/** The same rows and amounts as the page. The first two columns are the code and the label. */
export function buildSegmentSheet(statement: SegmentStatementData, options: SegmentSheetOptions): SheetCell[][] {
  const { columns, lines, shares, undividedMonths } = statement;
  const rows: SheetCell[][] = [
    [options.title],
    [options.restaurantName],
    [`${options.from} to ${options.to}`],
    [],
    ['Code', 'Line', ...columns.map((column) => column.name)],
  ];

  let hasWarning = false;
  for (const line of lines) {
    if (line.type === 'not_in_layout' && !hasWarning) {
      hasWarning = true;
      rows.push([], ['', 'Not in the layout']);
    }
    const cells = columns.map((column): SheetCell => {
      const cell = line.cells[column.key];
      if (!cell) return '';
      return options.divided ? cell.amount : cell.direct;
    });
    rows.push([line.code, line.label, ...(Object.keys(line.cells).length > 0 ? cells : [])]);
  }

  if (shares.length > 0) rows.push([]);
  for (const share of shares) {
    rows.push(['', share.label, ...columns.map((column) => share.cells[column.key]?.amount ?? 0)]);
  }
  if (undividedMonths.length > 0) {
    rows.push(['', `Not divided, because net sales are not positive. The amounts stay in Shared: ${undividedMonths.join(', ')}`]);
  }
  return rows;
}

export function buildSegmentWorkbook(statement: SegmentStatementData, options: SegmentSheetOptions): XLSX.WorkBook {
  const rows = buildSegmentSheet(statement, options);
  const shareLabels = new Set(statement.shares.map((share) => share.label));
  const sheet = XLSX.utils.aoa_to_sheet(rows);
  rows.forEach((row, r) => {
    if (r < HEADER_ROWS) return;
    const format = shareLabels.has(String(row[1])) ? PERCENT_FORMAT : MONEY_FORMAT;
    row.forEach((value, c) => {
      if (c < LABEL_COLUMNS || typeof value !== 'number') return;
      const cell = sheet[XLSX.utils.encode_cell({ r, c })] as XLSX.CellObject | undefined;
      if (cell) cell.z = format;
    });
  });
  sheet['!cols'] = [{ wch: 10 }, { wch: 36 }, ...statement.columns.map(() => ({ wch: 16 }))];

  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, 'Income statement');
  return workbook;
}

export function downloadSegmentWorkbook(statement: SegmentStatementData, options: SegmentSheetOptions): void {
  XLSX.writeFile(buildSegmentWorkbook(statement, options), `income-statement-by-brand_${options.from}_${options.to}.xlsx`);
}
