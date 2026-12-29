/**
 * The income statement by brand, as the page and the Excel file show it.
 * SQL makes every amount and every total (get_segment_export). This file only
 * puts the rows in a table. It adds nothing up.
 */

import { formatDateOnly } from '@/lib/dateOnly';
import { joinWords } from '@/lib/salesPostingSetup';

export type SegmentRowType = 'heading' | 'account' | 'total' | 'share' | 'blank' | 'not_in_layout' | 'reconciliation';
export type SegmentColumnType = 'segment' | 'shared' | 'total';

export interface SegmentExportRow {
  row_order: number;
  row_type: SegmentRowType;
  code: string | null;
  label: string;
  account_id: string | null;
  line_key: string | null;
  column_order: number | null;
  column_type: SegmentColumnType | null;
  segment_id: string | null;
  segment_name: string | null;
  amount: number | null;
  direct_amount: number | null;
}

export interface SegmentColumn {
  key: string;
  type: SegmentColumnType;
  name: string;
}

export interface SegmentCell {
  amount: number;
  direct: number;
}

export interface SegmentLine {
  order: number;
  type: SegmentRowType;
  code: string;
  label: string;
  cells: Record<string, SegmentCell>;
}

export interface SegmentShare {
  /** YYYY-MM */
  month: string;
  label: string;
  cells: Record<string, SegmentCell>;
}

export interface SegmentStatementData {
  columns: SegmentColumn[];
  lines: SegmentLine[];
  shares: SegmentShare[];
  /** Months with no positive net sales. Their Shared amounts are not divided. */
  undividedMonths: string[];
}

/** The page and the Excel file show this text with divided amounts. */
export const ROUNDING_NOTE = 'Shared amounts round to cents in each report. '
  + 'For one brand, the reports of two parts of a month can differ from the full month by one or two cents.';

const SHARE_PREFIX = 'share:';

export function pivotSegmentRows(rows: readonly SegmentExportRow[]): SegmentStatementData {
  const columns = new Map<number, SegmentColumn>();
  const lines = new Map<number, SegmentLine>();
  const shares = new Map<string, SegmentShare>();

  const sorted = [...rows].sort(
    (a, b) => a.row_order - b.row_order || (a.column_order ?? 0) - (b.column_order ?? 0),
  );
  for (const row of sorted) {
    const month = row.row_type === 'share' ? (row.line_key ?? '').slice(SHARE_PREFIX.length) : null;
    let cells: Record<string, SegmentCell>;
    if (month !== null) {
      const share = shares.get(month) ?? { month, label: row.label, cells: {} };
      shares.set(month, share);
      cells = share.cells;
    } else {
      const line = lines.get(row.row_order)
        ?? { order: row.row_order, type: row.row_type, code: row.code ?? '', label: row.label, cells: {} };
      lines.set(row.row_order, line);
      cells = line.cells;
    }
    if (row.column_type === null || row.column_order === null) continue;
    const key = row.segment_id ?? row.column_type;
    columns.set(row.column_order, { key, type: row.column_type, name: row.segment_name ?? '' });
    cells[key] = { amount: Number(row.amount ?? 0), direct: Number(row.direct_amount ?? 0) };
  }

  const shareList = [...shares.values()];
  return {
    columns: [...columns.entries()].sort(([a], [b]) => a - b).map(([, column]) => column),
    lines: [...lines.values()],
    shares: shareList,
    undividedMonths: shareList.filter((share) => share.cells.shared?.amount === 1).map((share) => share.month),
  };
}

/** "2026-05" becomes "May 2026". */
export const monthName = (month: string) => formatDateOnly(`${month}-01`, 'MMMM yyyy');
export const monthNames = (months: readonly string[]) => joinWords(months.map(monthName));

/**
 * The two reasons for a month that is not divided. withoutBrand: the month has sales, but
 * no sale has a brand. withoutSales: the sales of the brands are zero or less.
 */
export function undividedCauses({ shares, undividedMonths, columns }: SegmentStatementData): { withoutBrand: string[]; withoutSales: string[] } {
  const brands = columns.filter((column) => column.type === 'segment');
  const isUnbranded = (month: string) => {
    const cells = shares.find((share) => share.month === month)?.cells ?? {};
    return (cells.shared?.direct ?? 0) > 0 && brands.every(({ key }) => (cells[key]?.direct ?? 0) === 0);
  };
  return {
    withoutBrand: undividedMonths.filter(isUnbranded),
    withoutSales: undividedMonths.filter((month) => !isUnbranded(month)),
  };
}
