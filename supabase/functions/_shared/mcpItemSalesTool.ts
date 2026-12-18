/**
 * The MCP tool get_item_sales: item and modifier sales by day or week, with
 * the POS login of each line. The tool only reads.
 * Design: docs/superpowers/specs/2026-12-10-mcp-get-item-sales-design.md D4, D5.
 *
 * The SQL function public.get_item_sales does the totals and the pages
 * (D3). This module checks the args, calls the function with the offset of
 * the cursor, and cuts the page so that the JSON text stays small.
 */

import { ITEM_SALES_MAX_FILTER_CHARS, ITEM_SALES_MAX_FILTERS, ITEM_SALES_MAX_SPAN_DAYS } from './mcpWebToolLimits.ts';
import {
  fail,
  failFromRpc,
  hasMappedSqlstate,
  isPlainObject,
  isRealDay,
  runHandler,
  type ToolResult,
  type WebToolContext,
} from './mcpWriteFlow.ts';
import { daysBetweenYmd } from './restaurantDate.ts';

type Row = Record<string, unknown>;

export const ITEM_SALES_TOOL_NAME = 'get_item_sales';
/** The p_limit of each SQL call. */
export const ITEM_SALES_SQL_LIMIT = 500;
/**
 * The complete JSON text of one page (header, filters, rows, totals, notes)
 * stays under this many characters. The rest of the 40,000-character tool
 * limit (MAX_TOOL_TEXT_CHARS in mcpHandler.ts) is for the response wrapper.
 */
export const ITEM_SALES_PAGE_CHARS = 38_000;
/**
 * A text cell (item, parent item, employee) keeps at most this many characters.
 * A POS name has no length limit, so without the cap one row could be larger
 * than the page limit. With the cap, each row fits in a page.
 */
export const ITEM_SALES_MAX_CELL_CHARS = 500;
/**
 * The largest offset of a cursor. p_offset of the SQL function is a Postgres
 * int. A larger value fails in SQL with SQLSTATE 22003, which the tool does
 * not map to a tool error.
 */
const MAX_CURSOR_OFFSET = 2_147_483_647;

export interface ItemSalesArgs {
  start_date: string;
  end_date: string;
  item_filter: string[];
  group_by: 'day' | 'week';
  include_modifiers: boolean;
  include_employee: boolean;
  /** The offset from the cursor. 0 when there is no cursor. */
  offset: number;
}

type HashedArgs = Omit<ItemSalesArgs, 'offset'>;

interface SqlTotals {
  quantity?: number;
  sales?: number;
  discounts?: number;
  unknown_employee_lines?: number;
  unnamed_employee_lines?: number;
  unmatched_order_lines?: number;
}

export interface ItemSalesSqlResult {
  total_rows?: number;
  totals?: SqlTotals;
  sources?: string[];
  /** True when an active Focus connection has no api_key. */
  daily_report_focus?: boolean;
  /** The employees_sync_status of the Toast connection: ok, no_access or error. */
  toast_employees_sync_status?: string | null;
  rows?: Row[];
}

// Keep this a type alias, not an interface. A type alias gets an implicit index
// signature, so getItemSales can return the page as Record<string, unknown>.
export type ItemSalesPage = {
  window: { start_date: string; end_date: string; group_by: 'day' | 'week' };
  filters: string[];
  columns: string[];
  rows: unknown[][];
  totals: { quantity: number; sales: number; discounts: number; rows: number };
  page: { rows_in_page: number; total_rows: number; next_cursor: string | null };
  notes: string[];
};

function invalid(message: string): never {
  return fail('INVALID_ARGUMENTS', message);
}

function readFilters(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) invalid('item_filter must be an array of text.');
  if (value.length > ITEM_SALES_MAX_FILTERS) invalid(`item_filter can have at most ${ITEM_SALES_MAX_FILTERS} entries.`);
  return value.map((f) => {
    if (typeof f !== 'string') invalid('Each item_filter entry must be text.');
    const t = f.trim();
    if (t.length < 1 || t.length > ITEM_SALES_MAX_FILTER_CHARS) {
      invalid(`Each item_filter entry must have 1 to ${ITEM_SALES_MAX_FILTER_CHARS} characters.`);
    }
    return t;
  });
}

function readBoolDefaultTrue(args: Row, key: string): boolean {
  const v = args[key];
  if (v === undefined || v === null) return true;
  if (typeof v !== 'boolean') invalid(`${key} must be true or false.`);
  return v;
}

/** The hash of all args except the cursor (FNV-1a, 32 bits, hex). */
function argsHash(a: HashedArgs): string {
  const text = JSON.stringify([
    a.start_date,
    a.end_date,
    a.item_filter,
    a.group_by,
    a.include_modifiers,
    a.include_employee,
  ]);
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

/** The cursor of the next page: base64 JSON `{ o: offset, h: args hash }`. */
export function encodeCursor(offset: number, args: HashedArgs): string {
  return btoa(JSON.stringify({ o: offset, h: argsHash(args) }));
}

/** The offset of a cursor. A bad cursor, or a cursor of other args, gives INVALID_ARGUMENTS. */
export function decodeCursor(cursor: unknown, args: HashedArgs): number {
  const bad = 'cursor is not valid for these arguments. Start again without a cursor.';
  if (typeof cursor !== 'string' || cursor.length === 0) invalid(bad);
  let parsed: unknown;
  try {
    parsed = JSON.parse(atob(cursor));
  } catch {
    invalid(bad);
  }
  if (!isPlainObject(parsed)) invalid(bad);
  const { o, h } = parsed;
  if (typeof o !== 'number' || !Number.isInteger(o) || o < 0 || o > MAX_CURSOR_OFFSET) invalid(bad);
  if (h !== argsHash(args)) invalid(bad);
  return o;
}

/** Checks the args and sets the defaults. A bad arg gives INVALID_ARGUMENTS. */
export function parseItemSalesArgs(args: Row): ItemSalesArgs {
  const { start_date, end_date } = args;
  if (!isRealDay(start_date) || !isRealDay(end_date)) invalid('start_date and end_date must be real YYYY-MM-DD dates.');
  if (end_date < start_date) invalid('end_date must be on or after start_date.');
  if (daysBetweenYmd(start_date, end_date) + 1 > ITEM_SALES_MAX_SPAN_DAYS) {
    invalid(`The range must be ${ITEM_SALES_MAX_SPAN_DAYS} days or fewer.`);
  }
  const groupBy = args.group_by ?? 'day';
  if (groupBy !== 'day' && groupBy !== 'week') invalid('group_by must be day or week.');
  const hashed: HashedArgs = {
    start_date,
    end_date,
    item_filter: readFilters(args.item_filter),
    group_by: groupBy,
    include_modifiers: readBoolDefaultTrue(args, 'include_modifiers'),
    include_employee: readBoolDefaultTrue(args, 'include_employee'),
  };
  const offset = args.cursor === undefined || args.cursor === null ? 0 : decodeCursor(args.cursor, hashed);
  return { ...hashed, offset };
}

function num(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : Number(value ?? 0) || 0;
}

/** Cuts a long text to ITEM_SALES_MAX_CELL_CHARS characters. The last character is an ellipsis. */
function cell(value: unknown): unknown {
  if (value === undefined) return null;
  if (typeof value !== 'string' || value.length <= ITEM_SALES_MAX_CELL_CHARS) return value;
  let end = ITEM_SALES_MAX_CELL_CHARS - 1;
  // Do not keep the first half of a surrogate pair without its second half.
  const last = value.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end--;
  return `${value.slice(0, end)}\u2026`;
}

function toColumns(r: Row, withEmployee: boolean): unknown[] {
  const head = [r.period_start, r.source, r.line_type, r.item_name, r.parent_item_name].map(cell);
  const emp = withEmployee ? [r.pos_employee_id, r.pos_employee_name].map(cell) : [];
  return [...head, ...emp, num(r.quantity), num(r.sales), num(r.discounts)];
}

interface NoteInput {
  sources: string[];
  unknownLines: number;
  unnamedLines: number;
  employeesSyncStatus: string | null;
  args: ItemSalesArgs;
  dailyReportFocus: boolean;
}

function buildNotes({ sources, unknownLines, unnamedLines, employeesSyncStatus, args, dailyReportFocus }: NoteInput): string[] {
  const notes = [
    'Focus sales are gross line prices. Discounts are in a separate column and are negative numbers.',
    args.include_modifiers
      ? 'A modifier has its own row. Its price is not in the row of its parent item.'
      : 'Modifier rows are not included, so the modifier prices are not in the rows or the totals.',
  ];
  if (args.group_by === 'week') {
    notes.push('A week period starts on the Monday of the ISO week. The first and last weeks can be partial.');
  }
  const hasToast = sources.includes('toast');
  const noEmployee = sources.filter((s) => s !== 'focus' && s !== 'toast');
  if (noEmployee.length > 0) {
    notes.push(`These sources have no modifier rows and no employee split: ${noEmployee.join(', ')}.`);
  }
  if (hasToast) notes.push('Toast has no modifier rows.');
  const hasFocus = sources.includes('focus');
  const focusUnknown = hasToast ? 0 : unknownLines;
  if (args.include_employee && hasToast) {
    notes.push('Toast gives one server for each order. Every line on the order gets that server.');
    if (unnamedLines > 0) {
      notes.push(`${unnamedLines} Toast lines have a server with no name. The employee_id is the Toast GUID.`);
    }
    if (unknownLines > 0 && hasFocus) {
      // The SQL total does not split Focus and Toast lines. Name both causes.
      notes.push(`${unknownLines} lines have no employee (Focus: no POS login. Toast: no server, online orders).`);
    } else if (unknownLines > 0) {
      notes.push(`${unknownLines} Toast lines have no server (online orders).`);
    }
    if (employeesSyncStatus === 'no_access') {
      notes.push('Toast employee names are not available. Add the labor.employees:read scope to the Toast credentials.');
    }
  }
  if (args.include_employee && focusUnknown > 0) {
    notes.push(`${focusUnknown} Focus lines have an unknown employee (no POS login).`);
  }
  if (dailyReportFocus) {
    notes.push(
      'This restaurant has a Focus connection on the daily-report path. That path has no item lines, so its Focus sales are not in this result.',
    );
  }
  notes.push('The rows can move between pages when the sales data changes between calls.');
  return notes;
}

/**
 * The tool output of one SQL page. It measures the page without rows (with
 * the largest cursor it can have), then adds rows while the whole page JSON
 * stays under ITEM_SALES_PAGE_CHARS. It always adds at least one row, so
 * each page moves the cursor. The worst case still fits: 20 filters of 100
 * escaped characters (12,000) plus one row of capped escaped cells (about
 * 15,000) plus the header and notes.
 */
export function buildItemSalesPage(args: ItemSalesArgs, result: ItemSalesSqlResult): ItemSalesPage {
  const withEmployee = args.include_employee;
  const columns = ['period', 'source', 'type', 'item', 'parent_item'];
  if (withEmployee) columns.push('employee_id', 'employee_name');
  columns.push('quantity', 'sales', 'discounts');

  const totalRows = num(result.total_rows);
  const totals = result.totals ?? {};
  const page: ItemSalesPage = {
    window: { start_date: args.start_date, end_date: args.end_date, group_by: args.group_by },
    filters: args.item_filter,
    columns,
    rows: [],
    totals: { quantity: num(totals.quantity), sales: num(totals.sales), discounts: num(totals.discounts), rows: totalRows },
    page: { rows_in_page: 0, total_rows: totalRows, next_cursor: encodeCursor(Math.max(totalRows, args.offset), args) },
    notes: buildNotes({
      sources: Array.isArray(result.sources) ? result.sources : [],
      unknownLines: num(totals.unknown_employee_lines),
      unnamedLines: num(totals.unnamed_employee_lines),
      employeesSyncStatus: typeof result.toast_employees_sync_status === 'string' ? result.toast_employees_sync_status : null,
      args,
      dailyReportFocus: result.daily_report_focus === true,
    }),
  };

  // The page without rows already holds "[]" and the largest cursor, so each
  // row adds its own JSON text plus one comma, and the rows_in_page digits.
  let chars = JSON.stringify(page).length + String(ITEM_SALES_SQL_LIMIT).length;
  const sqlRows = Array.isArray(result.rows) ? result.rows : [];
  for (const r of sqlRows) {
    const row = toColumns(r, withEmployee);
    const add = JSON.stringify(row).length + (page.rows.length > 0 ? 1 : 0);
    if (page.rows.length > 0 && chars + add >= ITEM_SALES_PAGE_CHARS) break;
    page.rows.push(row);
    chars += add;
  }

  const nextOffset = args.offset + page.rows.length;
  page.page = {
    rows_in_page: page.rows.length,
    total_rows: totalRows,
    next_cursor: page.rows.length > 0 && nextOffset < totalRows ? encodeCursor(nextOffset, args) : null,
  };
  return page;
}

async function getItemSales(rawArgs: Row, ctx: WebToolContext): Promise<ToolResult> {
  const args = parseItemSalesArgs(rawArgs);
  const { data, error } = await ctx.supabase.rpc('get_item_sales', {
    p_restaurant_id: ctx.restaurantId,
    p_start_date: args.start_date,
    p_end_date: args.end_date,
    p_filters: args.item_filter,
    p_group_by: args.group_by,
    p_include_modifiers: args.include_modifiers,
    p_include_employee: args.include_employee,
    p_offset: args.offset,
    p_limit: ITEM_SALES_SQL_LIMIT,
  });
  if (error) {
    if (hasMappedSqlstate(error)) failFromRpc(error, 'get_item_sales');
    throw new Error(`get_item_sales failed: ${error.message ?? 'unknown error'}`);
  }
  // All fields are optional, so TypeScript does not check their types here.
  // buildItemSalesPage checks each field at run time.
  const result: ItemSalesSqlResult = isPlainObject(data) ? data : {};
  return { ok: true, data: buildItemSalesPage(args, result) };
}

/** The entry of the item_sales tool group. The dispatcher checks the gate first. */
export function runItemSalesTool(name: string, args: Row, ctx: WebToolContext): Promise<ToolResult> {
  return runHandler(async () => {
    if (name !== ITEM_SALES_TOOL_NAME) return fail('INVALID_ARGUMENTS', `${name} is not an item sales tool.`);
    return getItemSales(args, ctx);
  });
}
