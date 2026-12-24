import * as XLSX from 'xlsx';

/**
 * The layout of the franchise export. The database checks each layout again
 * (ledger_export_layout_error in 20261226091000_income_statement_by_segment.sql).
 */

export const LAYOUT_SECTIONS = {
  sales: 'Sales accounts',
  cogs: 'Cost of goods sold accounts',
  labor: 'Labor accounts',
  controllable: 'Controllable expense accounts',
  non_controllable: 'Non-controllable expense accounts',
  other: 'Other income and expense accounts',
} as const;

export const LAYOUT_TOTALS = {
  net_sales: 'Net sales',
  total_cogs: 'Total cost of goods sold',
  gross_profit: 'Gross profit',
  total_labor: 'Total labor',
  prime_cost: 'Prime cost',
  total_controllable: 'Total controllable expenses',
  total_non_controllable: 'Total non-controllable expenses',
  operating_income: 'Operating income',
  total_other: 'Total other',
  net_income: 'Net income',
} as const;

export type LayoutSection = keyof typeof LAYOUT_SECTIONS;
export type LayoutTotal = keyof typeof LAYOUT_TOTALS;

interface LayoutRowBase {
  label?: string;
  code?: string;
  /** Change the sign of the row. */
  negate?: boolean;
}
export type LayoutRow = LayoutRowBase & (
  | { type: 'heading' }
  | { type: 'section'; section: LayoutSection }
  | { type: 'accounts'; account_ids: string[] }
  | { type: 'total'; line_key: LayoutTotal }
  | { type: 'shares' }
  | { type: 'blank' }
);
export type LayoutRowType = LayoutRow['type'];

export interface ExportLayout {
  version: 1;
  rows: LayoutRow[];
}

export interface LayoutLabel {
  code: string;
  label: string;
}

interface LayoutAccount {
  id: string;
  account_code: string;
  account_name: string;
}

const MAX_ROWS = 500;
const MAX_LABEL = 200;
const MAX_CODE = 50;
const ROW_TYPES: readonly string[] = ['heading', 'section', 'accounts', 'total', 'shares', 'blank'];
const NOT_A_LAYOUT = 'This file is not an export layout';

function isLayout(value: unknown): value is ExportLayout {
  if (typeof value !== 'object' || value === null) return false;
  const { rows } = value as { rows?: unknown };
  return Array.isArray(rows) && rows.length > 0 && rows.every((row: unknown) => {
    if (typeof row !== 'object' || row === null) return false;
    const { type, account_ids: accountIds } = row as { type?: unknown; account_ids?: unknown };
    return typeof type === 'string' && ROW_TYPES.includes(type) && (type !== 'accounts' || Array.isArray(accountIds));
  });
}

export function layoutFromJson(text: string): ExportLayout {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(NOT_A_LAYOUT);
  }
  if (!isLayout(parsed)) throw new Error(NOT_A_LAYOUT);
  return parsed;
}

const normalize = (text: string) => text.trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** Propose a line for each label. A label with no match becomes a heading, and the owner sets it. */
export function layoutFromLabels(labels: readonly LayoutLabel[], accounts: readonly LayoutAccount[]): ExportLayout {
  const totals = new Map(Object.entries(LAYOUT_TOTALS).map(([key, name]) => [normalize(name), key as LayoutTotal]));
  const used = new Set<string>();

  const rows = labels.slice(0, MAX_ROWS).map(({ code, label }): LayoutRow => {
    const base = { label: label.slice(0, MAX_LABEL), ...(code ? { code: code.slice(0, MAX_CODE) } : {}) };
    const total = totals.get(normalize(label));
    if (total) return { type: 'total', ...base, line_key: total };
    const account = accounts.find((a) => !used.has(a.id) && code !== '' && a.account_code === code)
      ?? accounts.find((a) => !used.has(a.id) && normalize(a.account_name) === normalize(label));
    if (!account) return { type: 'heading', ...base };
    used.add(account.id);
    return { type: 'accounts', ...base, account_ids: [account.id] };
  });
  return { version: 1, rows };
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
