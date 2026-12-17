import type { CommissionLine, CommissionLinesResult } from '@/hooks/useCommissions';

import { loginKey, posLoginTag } from './loginKey';

/** One item inside a payout row. Money is in cents. */
export interface PayoutItem {
  itemName: string;
  quantity: number;
  netSalesCents: number;
  cents: number;
}

/** One row of the Payouts tab: an employee, or a POS name in a folded group (D9). */
export interface PayoutRow {
  key: string;
  name: string;
  quantity: number;
  netSalesCents: number;
  cents: number;
  items: PayoutItem[];
}

export type PayoutGroupStatus = 'excluded' | 'unmatched' | 'unknown_login';

/** A folded group at the end of the Payouts tab for the lines that payroll does not pay. */
export interface PayoutGroup {
  status: PayoutGroupStatus;
  label: string;
  description?: string;
  cents: number;
  rows: PayoutRow[];
}

export interface PayoutTotals {
  quantity: number;
  netSalesCents: number;
  cents: number;
}

/** The Payouts tab data: paid rows, folded groups, the totals row, and the banner values. */
export interface CommissionPayouts {
  rows: PayoutRow[];
  groups: PayoutGroup[];
  totals: PayoutTotals;
  unmatchedNames: number;
  unmatchedCents: number;
}

/** The folded groups in the D9 order. */
const GROUPS: ReadonlyArray<Pick<PayoutGroup, 'status' | 'label' | 'description'>> = [
  { status: 'excluded', label: 'Not paid: turned off for this person' },
  { status: 'unmatched', label: 'No match' },
  { status: 'unknown_login', label: 'Seller not known', description: 'Your POS sent no seller for these sales.' },
];

export const UNKNOWN_EMPLOYEE = 'Unknown employee';

/** The count of distinct POS names with unmatched lines, for the no-match banner. */
export function countUnmatchedNames(lines: readonly CommissionLine[]): number {
  const keys = new Set<string>();
  for (const line of lines) {
    if (line.status === 'unmatched' && line.pos_employee_id) keys.add(lineLoginKey(line, line.pos_employee_id));
  }
  return keys.size;
}

function lineLoginKey(line: CommissionLine, posEmployeeId: string): string {
  return loginKey({ pos_system: line.pos_system, pos_employee_id: posEmployeeId });
}

function toCents(dollars: number): number {
  return Math.round(dollars * 100);
}

function posLabel(line: CommissionLine): string {
  const name = line.pos_employee_name?.trim() || 'POS name';
  return line.pos_employee_id ? `${name} · ${posLoginTag({ pos_system: line.pos_system, pos_employee_id: line.pos_employee_id })}` : name;
}

function posRowKey(line: CommissionLine): string {
  return `pos:${line.pos_employee_id ? lineLoginKey(line, line.pos_employee_id) : ''}`;
}

/** The row key and the row name of a line. Paid rows group by employee, other rows by POS login. */
function rowIdentity(line: CommissionLine, employeeNames: ReadonlyMap<string, string>): { key: string; name: string } {
  if (line.status === 'paid') {
    const key = line.employee_id ?? posRowKey(line);
    return { key, name: (line.employee_id && employeeNames.get(line.employee_id)) || UNKNOWN_EMPLOYEE };
  }
  if (line.status === 'unknown_login') return { key: 'unknown_login', name: 'No seller' };
  const employeeName = line.employee_id ? employeeNames.get(line.employee_id) : undefined;
  return { key: posRowKey(line), name: employeeName ?? posLabel(line) };
}

function byPayout<T extends { cents: number }>(nameOf: (value: T) => string) {
  return (a: T, b: T) => b.cents - a.cents || nameOf(a).localeCompare(nameOf(b));
}

/** Groups lines into rows. Each row sums its lines and keeps one entry for each item. */
function buildRows(lines: CommissionLine[], employeeNames: ReadonlyMap<string, string>): PayoutRow[] {
  const rows = new Map<string, PayoutRow & { itemMap: Map<string, PayoutItem> }>();
  for (const line of lines) {
    const { key, name } = rowIdentity(line, employeeNames);
    let row = rows.get(key);
    if (!row) {
      row = { key, name, quantity: 0, netSalesCents: 0, cents: 0, items: [], itemMap: new Map() };
      rows.set(key, row);
    }
    const netSalesCents = toCents(line.net_sales);
    row.quantity += line.quantity;
    row.netSalesCents += netSalesCents;
    row.cents += line.commission_cents;

    const item = row.itemMap.get(line.item_name) ?? { itemName: line.item_name, quantity: 0, netSalesCents: 0, cents: 0 };
    item.quantity += line.quantity;
    item.netSalesCents += netSalesCents;
    item.cents += line.commission_cents;
    row.itemMap.set(line.item_name, item);
  }

  return [...rows.values()]
    .map(({ itemMap, ...row }) => ({
      ...row,
      items: [...itemMap.values()].sort(byPayout<PayoutItem>((i) => i.itemName)),
    }))
    .sort(byPayout<PayoutRow>((r) => r.name));
}

/**
 * Groups the D3 lines of `get_commission_lines` for the Payouts tab (D9).
 * Paid lines make one row for each employee. The other lines fold into groups.
 * The paid and unmatched amounts come from the RPC totals, so they match payroll.
 */
export function buildCommissionPayouts(
  result: CommissionLinesResult | undefined,
  employeeNames: ReadonlyMap<string, string>,
): CommissionPayouts {
  if (!result) {
    return { rows: [], groups: [], totals: { quantity: 0, netSalesCents: 0, cents: 0 }, unmatchedNames: 0, unmatchedCents: 0 };
  }

  const rows = buildRows(result.lines.filter((l) => l.status === 'paid'), employeeNames);

  const groups: PayoutGroup[] = [];
  for (const group of GROUPS) {
    const groupLines = result.lines.filter((l) => l.status === group.status);
    if (groupLines.length === 0) continue;
    const groupRows = buildRows(groupLines, employeeNames);
    groups.push({ ...group, cents: groupRows.reduce((sum, r) => sum + r.cents, 0), rows: groupRows });
  }

  return {
    rows,
    groups,
    totals: {
      quantity: rows.reduce((sum, r) => sum + r.quantity, 0),
      netSalesCents: rows.reduce((sum, r) => sum + r.netSalesCents, 0),
      cents: result.totals.paid_cents,
    },
    unmatchedNames: countUnmatchedNames(result.lines),
    unmatchedCents: result.totals.unmatched_cents,
  };
}
