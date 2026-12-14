import { formatDateOnly } from '@/lib/dateOnly';

// Pure helpers for the item sales goals page (design section 8).

export type GoalTargetType = 'units' | 'percent';
export type GoalPeriod = 'week' | 'month';

/** One period of a goal, as get_sales_goal_progress returns it (design 7.1). */
export interface SalesGoalPeriodProgress {
  start: string;
  end: string;
  is_current: boolean;
  units: number;
  total_units: number;
  target_units: number;
  share_pct: number | null;
  met: boolean;
  days_elapsed?: number | null;
  days_total?: number | null;
  expected_units?: number | null;
}

/** One goal, as get_sales_goal_progress returns it. periods[0] is the current period. */
export interface SalesGoalProgress {
  id: string;
  updated_at: string;
  name: string;
  item_names: string[];
  pos_system: string | null;
  target_type: GoalTargetType;
  target_value: number;
  period: GoalPeriod;
  periods: SalesGoalPeriodProgress[];
}

/** One row of get_sales_goal_item_options (design 7.2). */
export interface ItemOptionRow {
  item_name: string;
  pos_system: string | null;
  units: number;
}

/** One picker option. The same name on two POS systems is one option. */
export interface ItemOption {
  name: string;
  units: number;
  posSystems: string[];
  hasSales: boolean;
}

export interface GoalFormValues {
  name: string;
  itemNames: string[];
  targetType: GoalTargetType | '';
  targetValue: string;
  period: GoalPeriod | '';
}

type GoalFormErrors = Partial<
  Record<'name' | 'items' | 'targetType' | 'target' | 'period', string>
>;

type PaceStatus =
  | { kind: 'met'; text: string }
  | { kind: 'on_pace'; text: string }
  | { kind: 'behind'; text: string; unitsBehind: number }
  | { kind: 'on_target'; text: string }
  | { kind: 'below_target'; text: string };

export const GOAL_NAME_MAX = 80;
const GOAL_ITEMS_MAX = 50;
// target_value is numeric(12,2): 10 whole digits and 2 decimals.
const GOAL_UNITS_MAX = 9_999_999_999;
const ITEM_OPTIONS_LIMIT = 100;
const FALLBACK_TIMEZONE = 'America/Chicago';

const POS_LABELS: Record<string, string> = {
  focus: 'Focus',
  shift4: 'Shift4',
  toast: 'Toast',
  square: 'Square',
  clover: 'Clover',
  revel: 'Revel',
  resy: 'Resy',
  manual: 'Manual',
  manual_upload: 'Upload',
};

const numberFormat = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });

/** Formats a number with thousands separators and at most 2 decimals. */
export function formatNumber(value: number): string {
  return numberFormat.format(value);
}

/** Formats a share of units with 1 decimal: "8.0%". Null shows as 0.0%. */
export function formatShare(sharePct: number | null): string {
  return `${(sharePct ?? 0).toFixed(1)}%`;
}

/**
 * Label for a POS value on the goals page (design 8.8). Null means all POS.
 * An unknown value shows as is. It differs from posLabel in posColors.ts.
 */
export function goalPosLabel(posSystem: string | null): string {
  if (posSystem === null) return 'All POS';
  return POS_LABELS[posSystem] ?? posSystem;
}

/** Pace text for the current period, or null when there is no current period. */
export function paceStatus(goal: SalesGoalProgress): PaceStatus | null {
  const current = goal.periods[0];
  if (!current?.is_current) return null;

  if (goal.target_type === 'percent') {
    return current.met
      ? { kind: 'on_target', text: 'On target' }
      : { kind: 'below_target', text: 'Below target' };
  }

  if (current.met) return { kind: 'met', text: 'Goal met' };

  const expected = current.expected_units ?? 0;
  if (current.units >= expected) return { kind: 'on_pace', text: 'On pace' };

  const unitsBehind = Math.ceil(expected - current.units);
  const unitWord = unitsBehind === 1 ? 'unit' : 'units';
  return {
    kind: 'behind',
    text: `Behind pace by ${formatNumber(unitsBehind)} ${unitWord}`,
    unitsBehind,
  };
}

/** Big number on the card: "412 / 1,000 units" or "8.0% / 15% of units". */
export function formatGoalHeadline(
  goal: SalesGoalProgress,
  period: SalesGoalPeriodProgress,
): string {
  if (goal.target_type === 'percent') {
    return `${formatShare(period.share_pct)} / ${formatNumber(goal.target_value)}% of units`;
  }
  return `${formatNumber(period.units)} / ${formatNumber(goal.target_value)} units`;
}

/** Second line on the card: the other form of the goal. */
export function formatSecondaryLine(
  goal: SalesGoalProgress,
  period: SalesGoalPeriodProgress,
): string {
  if (goal.target_type === 'percent') {
    return `${formatNumber(period.units)} of ${formatNumber(period.target_units)} units needed`;
  }
  return `${formatShare(period.share_pct)} of all units`;
}

/** The database keeps 2 decimals. A third decimal would round with no message. */
function hasAtMostTwoDecimals(value: number): boolean {
  const scaled = value * 100;
  return Math.abs(scaled - Math.round(scaled)) < 1e-6;
}

function parseTarget(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === '') return null;
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : null;
}

/** Checks the goal form (design 8.5). An empty object means the form is valid. */
export function validateGoalForm(values: GoalFormValues): GoalFormErrors {
  const errors: GoalFormErrors = {};

  const name = values.name.trim();
  if (name === '') errors.name = 'Enter a name.';
  else if (name.length > GOAL_NAME_MAX) errors.name = `Use ${GOAL_NAME_MAX} characters or fewer.`;

  if (values.itemNames.length === 0) errors.items = 'Select at least one item.';
  else if (values.itemNames.length > GOAL_ITEMS_MAX) {
    errors.items = `Select ${GOAL_ITEMS_MAX} items or fewer.`;
  }

  if (values.targetType === '') errors.targetType = 'Select a goal type.';

  const target = parseTarget(values.targetValue);
  if (target === null) {
    errors.target = 'Enter a target.';
  } else if (values.targetType === 'units' && (!Number.isInteger(target) || target < 1)) {
    errors.target = 'Enter a whole number of 1 or more.';
  } else if (values.targetType === 'units' && target > GOAL_UNITS_MAX) {
    errors.target = `Enter ${formatNumber(GOAL_UNITS_MAX)} or less.`;
  } else if (values.targetType === 'percent' && (target < 0.1 || target > 100)) {
    errors.target = 'Enter a percent from 0.1 to 100.';
  } else if (values.targetType === 'percent' && !hasAtMostTwoDecimals(target)) {
    errors.target = 'Use 2 decimals or fewer.';
  }

  if (values.period === '') errors.period = 'Select a period.';

  return errors;
}

/**
 * Groups the option rows by item name across POS systems, in the order of
 * first appearance. Saved items with no sales go at the end.
 */
export function mergeItemOptions(rows: ItemOptionRow[], savedNames: string[]): ItemOption[] {
  const byName = new Map<string, ItemOption>();
  for (const row of rows) {
    let option = byName.get(row.item_name);
    if (!option) {
      option = { name: row.item_name, units: 0, posSystems: [], hasSales: true };
      byName.set(row.item_name, option);
    }
    option.units += Number(row.units) || 0;
    if (row.pos_system !== null && !option.posSystems.includes(row.pos_system)) {
      option.posSystems.push(row.pos_system);
    }
  }
  for (const name of savedNames) {
    if (!byName.has(name)) {
      byName.set(name, { name, units: 0, posSystems: [], hasSales: false });
    }
  }
  return [...byName.values()];
}

/** Case-insensitive substring filter. Shows at most `limit` matches. */
export function filterItemOptions(
  options: ItemOption[],
  query: string,
  limit: number = ITEM_OPTIONS_LIMIT,
): { items: ItemOption[]; hasMore: boolean } {
  const needle = query.trim().toLowerCase();
  const matches = needle
    ? options.filter((option) => option.name.toLowerCase().includes(needle))
    : options;
  return { items: matches.slice(0, limit), hasMore: matches.length > limit };
}

/** "Dec 7 – Dec 13" for a week, "November 2026" for a month. */
export function periodLabel(period: GoalPeriod, start: string, end: string): string {
  if (period === 'month') return formatDateOnly(start, 'MMMM yyyy');
  return `${formatDateOnly(start, 'MMM d')} – ${formatDateOnly(end, 'MMM d')}`;
}

/**
 * The restaurant time zone. It uses the same fallback as
 * public._sales_goal_local_today: America/Chicago for an empty or invalid zone.
 */
export function resolveGoalTimeZone(timeZone: string | null | undefined): string {
  if (!timeZone) return FALLBACK_TIMEZONE;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return timeZone;
  } catch {
    return FALLBACK_TIMEZONE;
  }
}
