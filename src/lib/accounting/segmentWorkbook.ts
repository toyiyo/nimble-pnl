import * as XLSX from 'xlsx';

import type { LayoutLabel } from './exportLayout';
import { monthNames, ROUNDING_NOTE, undividedCauses, type SegmentStatementData } from './segmentStatement';

export interface SegmentSheetOptions {
  title: string;
  restaurantName: string;
  /** YYYY-MM-DD */
  from: string;
  to: string;
  /** true: Shared amounts are divided between the brands. false: they stay in Shared. */
  divided: boolean;
}

export interface FranchiseSheet {
  name: string;
  statement: SegmentStatementData;
}

type SheetCell = string | number;
interface SheetRow {
  cells: SheetCell[];
  isShare?: boolean;
}

const MONEY_FORMAT = '#,##0.00;(#,##0.00)';
const PERCENT_FORMAT = '0.00%';
const LABEL_COLUMNS = 2;
/** Excel refuses a longer sheet name, and these characters. */
const MAX_SHEET_NAME = 31;
const BAD_SHEET_CHARS = /[[\]:*?/\\]/g;
/** The title above the first row of a type. */
const BLOCK_TITLES: Partial<Record<string, string>> = {
  not_in_layout: 'Not in the layout',
  reconciliation: 'Reconciliation',
};

function sheetRows(statement: SegmentStatementData, options: SegmentSheetOptions): SheetRow[] {
  const { columns, lines, shares } = statement;
  const rows: SheetRow[] = [
    { cells: [options.title] },
    { cells: [options.restaurantName] },
    { cells: [`${options.from} to ${options.to}`] },
    { cells: [] },
    { cells: ['Code', 'Line', ...columns.map((column) => column.name)] },
  ];

  const started = new Set<string>();
  for (const line of lines) {
    const title = BLOCK_TITLES[line.type];
    if (title && !started.has(line.type)) {
      started.add(line.type);
      rows.push({ cells: [] }, { cells: ['', title] });
    }
    const amounts = columns.map((column): SheetCell => {
      const cell = line.cells[column.key];
      if (!cell) return '';
      return options.divided ? cell.amount : cell.direct;
    });
    rows.push({ cells: [line.code, line.label, ...(Object.keys(line.cells).length > 0 ? amounts : [])] });
  }

  if (shares.length > 0) rows.push({ cells: [] });
  for (const share of shares) {
    rows.push({ isShare: true, cells: ['', share.label, ...columns.map((column) => share.cells[column.key]?.amount ?? 0)] });
  }
  if (options.divided && shares.length > 0) rows.push({ cells: ['', ROUNDING_NOTE] });
  const { withoutBrand, withoutSales } = undividedCauses(statement);
  if (withoutBrand.length > 0) {
    rows.push({ cells: ['', `Not divided: the sales of ${monthNames(withoutBrand)} have no brand, location or department. The total is correct. The amounts stay in Shared.`] });
  }
  if (withoutSales.length > 0) {
    rows.push({ cells: ['', `Not divided: no column has sales above zero in ${monthNames(withoutSales)}. The amounts stay in Shared.`] });
  }
  return rows;
}

/** The same rows and amounts as the page. The first two columns are the code and the label. */
export function buildSegmentSheet(statement: SegmentStatementData, options: SegmentSheetOptions): SheetCell[][] {
  return sheetRows(statement, options).map((row) => row.cells);
}

function makeSheet(statement: SegmentStatementData, options: SegmentSheetOptions): XLSX.WorkSheet {
  const rows = sheetRows(statement, options);
  const sheet = XLSX.utils.aoa_to_sheet(rows.map((row) => row.cells));
  rows.forEach((row, r) => row.cells.forEach((value, c) => {
    if (c < LABEL_COLUMNS || typeof value !== 'number') return;
    const cell = sheet[XLSX.utils.encode_cell({ r, c })] as XLSX.CellObject | undefined;
    if (cell) cell.z = row.isShare ? PERCENT_FORMAT : MONEY_FORMAT;
  }));
  sheet['!cols'] = [{ wch: 10 }, { wch: 36 }, ...statement.columns.map(() => ({ wch: 16 }))];
  return sheet;
}

export function buildSegmentWorkbook(statement: SegmentStatementData, options: SegmentSheetOptions): XLSX.WorkBook {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, makeSheet(statement, options), 'Income statement');
  return workbook;
}

/** One sheet for each brand layout, and one with the reconciliation of the restaurant. */
export function buildFranchiseWorkbook(
  sheets: readonly FranchiseSheet[], reconciliation: SegmentStatementData, options: SegmentSheetOptions,
): XLSX.WorkBook {
  const workbook = XLSX.utils.book_new();
  const summaryName = 'Reconciliation';
  const used = new Set([summaryName.toLowerCase()]);
  for (const { name, statement } of sheets) {
    const base = name.replace(BAD_SHEET_CHARS, ' ').trim() || 'Brand';
    let sheetName = base.slice(0, MAX_SHEET_NAME);
    for (let n = 2; used.has(sheetName.toLowerCase()); n += 1) {
      const suffix = ` ${n}`;
      sheetName = base.slice(0, MAX_SHEET_NAME - suffix.length) + suffix;
    }
    used.add(sheetName.toLowerCase());
    XLSX.utils.book_append_sheet(workbook, makeSheet(statement, { ...options, title: name }), sheetName);
  }
  XLSX.utils.book_append_sheet(workbook, makeSheet(reconciliation, { ...options, title: summaryName }), summaryName);
  return workbook;
}

export function downloadWorkbook(workbook: XLSX.WorkBook, options: SegmentSheetOptions): void {
  const name = options.title.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  XLSX.writeFile(workbook, `${name}_${options.from}_${options.to}.xlsx`);
}

export function readWorkbook(data: ArrayBuffer): XLSX.WorkBook {
  return XLSX.read(data, { type: 'array' });
}

/**
 * Read the code and the label of each row of the first sheet. The amounts stay
 * in the browser: the app does not keep them.
 */
export function labelsFromWorkbook(workbook: XLSX.WorkBook): LayoutLabel[] {
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  if (!sheet) return [];
  const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: '' });
  const labels: LayoutLabel[] = [];
  for (const row of rows) {
    const index = row.findIndex((cell) => typeof cell === 'string' && /[a-z]/i.test(cell));
    if (index === -1) continue;
    const before = row.slice(0, index).map((cell) => String(cell).trim()).find((cell) => cell !== '');
    labels.push({ code: before ?? '', label: String(row[index]).trim() });
  }
  return labels;
}
