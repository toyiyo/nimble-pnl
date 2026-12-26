/**
 * The shared limits and lists of the web-only MCP tools. The tool modules
 * check the args with these values, and mcpWebToolDefs.ts builds the tool
 * descriptions from them, so the two cannot differ.
 *
 * This file has no imports. mcpWebToolDefs.ts has no runtime imports except
 * this file, because a runtime import of a tool module makes a cycle.
 */

/** The maximum length of a free-text arg: a reason, a note. */
export const MAX_TEXT = 500;

/** The maximum number of shift changes in one batch_update_shifts call. */
export const MAX_BATCH_CHANGES = 50;

/** The trade statuses that list_shift_trades can filter on. */
export const TRADE_STATUSES = ['pending_approval', 'open', 'approved', 'rejected', 'cancelled'] as const;
/** The default and the maximum number of trades in one list_shift_trades result. */
export const TRADE_LIST_DEFAULT = 50;
export const TRADE_LIST_MAX = 200;

/** The punch types of `time_punches.punch_type`. */
export const PUNCH_TYPES = ['clock_in', 'clock_out', 'break_start', 'break_end'] as const;
/** The maximum number of punches in one punch list result. */
export const PUNCH_LIST_MAX = 100;

/** The days of a template week. Index 0 is day_offset 0. */
export const DAY_NAMES = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
/** The limits of a week template entry and of a template. */
export const TEMPLATE_MAX_BREAK_MINUTES = 480;
/** The maximum length of a template name and of an entry position. */
export const TEMPLATE_MAX_NAME = 100;
/** The maximum number of entries in one template, after an edit. */
export const TEMPLATE_MAX_ENTRIES = 100;

/** The thresholds of design D12, in minutes or hours. */
export const ATTENDANCE_RULES = {
  lateInMinutes: 10,
  earlyInMinutes: 10,
  lateOutMinutes: 30,
  earlyOutMinutes: 10,
  longDayHours: 10,
  overtimeWeekHours: 40,
} as const;

/** The default and the maximum `min_minutes` of get_coverage_gaps. */
export const COVERAGE_MIN_MINUTES_DEFAULT = 15;
export const COVERAGE_MIN_MINUTES_MAX = 240;

/**
 * The longest span of get_item_sales, in days, start and end included.
 * The SQL function public.get_item_sales has the same limit (93). Change both together.
 */
export const ITEM_SALES_MAX_SPAN_DAYS = 93;
/** The maximum number of item_filter entries of get_item_sales, and the maximum length of each. */
export const ITEM_SALES_MAX_FILTERS = 20;
export const ITEM_SALES_MAX_FILTER_CHARS = 100;
