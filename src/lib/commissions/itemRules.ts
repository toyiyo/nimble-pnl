/**
 * The rows of the Items tab and the state of the single rule dialog (D9).
 */
import type {
  CommissionLine,
  CommissionRateType,
  CommissionRule,
  CommissionRuleInput,
  PreviewRule,
} from '@/hooks/useCommissions';

import { DATE_ONLY_RE, formatDateOnly } from '@/lib/dateOnly';
import { addDaysToDateStr } from '@/lib/restaurantClock';
import { formatCurrency } from '@/utils/payrollCalculations';

import { commissionItemKey, validateRate, type EditableRateType } from './ruleValidation';

/** The window of the "No sales in 30 days" warning (D9, §7). */
export const RECENT_SALES_DAYS = 30;

/** One row of the Items tab: an item with a current rule. */
export interface ItemRuleRow {
  itemKey: string;
  itemName: string;
  rateType: EditableRateType;
  rate: number;
  effectiveFrom: string;
  /**
   * The latest `effective_from` of all versions of the item, a future one
   * included. A change from an earlier date has no effect after this date.
   */
  latestEffectiveFrom: string;
  /** The count sold in the page period. `null` while the lines load. */
  soldThisPeriod: number | null;
  /** True when the 30-day lines show no sale of the item. */
  noRecentSales: boolean;
}

function ruleKey(rule: CommissionRule): string {
  return rule.item_key ?? commissionItemKey(rule.item_name);
}

/**
 * The version that the Items tab shows for one item: the version in effect
 * today, or else the first version that starts later.
 */
function shownVersion(versions: CommissionRule[], today: string): CommissionRule | undefined {
  let current: CommissionRule | undefined;
  let firstFuture: CommissionRule | undefined;
  for (const version of versions) {
    if (version.effective_from <= today) {
      if (!current || version.effective_from > current.effective_from) current = version;
    } else if (!firstFuture || version.effective_from < firstFuture.effective_from) {
      firstFuture = version;
    }
  }
  return current ?? firstFuture;
}

function quantityByKey(lines: readonly CommissionLine[]): Map<string, number> {
  const totals = new Map<string, number>();
  for (const l of lines) {
    const key = commissionItemKey(l.item_name);
    totals.set(key, (totals.get(key) ?? 0) + Number(l.quantity));
  }
  return totals;
}

/**
 * One row for each item with a current rule, sorted by name.
 * An item whose shown version is `off` has no row.
 */
export function buildItemRuleRows(
  rules: readonly CommissionRule[],
  today: string,
  periodLines: readonly CommissionLine[] | undefined,
  recentLines: readonly CommissionLine[] | undefined,
): ItemRuleRow[] {
  const versionsByKey = new Map<string, CommissionRule[]>();
  for (const rule of rules) {
    const key = ruleKey(rule);
    const list = versionsByKey.get(key);
    if (list) list.push(rule);
    else versionsByKey.set(key, [rule]);
  }

  const periodSold = periodLines ? quantityByKey(periodLines) : null;
  const recentSold = recentLines ? quantityByKey(recentLines) : null;

  const rows: ItemRuleRow[] = [];
  for (const [itemKey, versions] of versionsByKey) {
    const version = shownVersion(versions, today);
    if (!version || version.rate_type === 'off') continue;
    rows.push({
      itemKey,
      itemName: version.item_name,
      rateType: version.rate_type,
      rate: Number(version.rate),
      effectiveFrom: version.effective_from,
      latestEffectiveFrom: versions.reduce(
        (latest, v) => (v.effective_from > latest ? v.effective_from : latest),
        version.effective_from,
      ),
      soldThisPeriod: periodSold ? (periodSold.get(itemKey) ?? 0) : null,
      noRecentSales: recentSold ? (recentSold.get(itemKey) ?? 0) <= 0 : false,
    });
  }
  return rows.sort((a, b) => a.itemName.localeCompare(b.itemName, undefined, { sensitivity: 'base' }));
}

/**
 * The rules of the rows, for the 30-day sold count. The preview of
 * `get_commission_lines` has no rule date limit (D3), so a rule that starts
 * today or later still counts the sales before its start.
 */
export function recentSalesPreviewRules(rows: readonly ItemRuleRow[]): PreviewRule[] {
  return rows.map((row) => ({ item_name: row.itemName, rate_type: row.rateType, rate: row.rate }));
}

/** The 30 business days that end today, for the "No sales" warning. */
export function recentSalesRange(today: string): { start: string; end: string } {
  return { start: addDaysToDateStr(today, -(RECENT_SALES_DAYS - 1)), end: today };
}

/** The rate as text, for example "$2.00 per item" or "5% of sale". */
export function formatRuleRate(type: EditableRateType, rate: number): string {
  if (type === 'flat') {
    return `${formatCurrency(Math.round(rate * 100))} per item`;
  }
  return `${rate}% of sale`;
}

/** True when the date is before today. Such a date changes past commission. */
export function isBackdated(date: string, today: string): boolean {
  return date !== '' && date < today;
}

/** What opened the rule dialog: "Add item", "Change rate" or "Stop paying". */
export type RuleDialogTarget =
  | { mode: 'add' }
  | { mode: 'change'; row: ItemRuleRow }
  | { mode: 'stop'; row: ItemRuleRow };

/** The fields of the rule dialog, with the rate as the user typed it. */
export interface RuleDialogForm {
  itemName: string;
  rateType: CommissionRateType;
  rate: string;
  date: string;
}

/**
 * The first values of the dialog. The date is the business date of today, or
 * the latest version date of the item when that date is later.
 */
export function ruleDialogDefaults(target: RuleDialogTarget, today: string): RuleDialogForm {
  if (target.mode === 'add') return { itemName: '', rateType: 'flat', rate: '', date: today };
  const latest = target.row.latestEffectiveFrom;
  const date = latest > today ? latest : today;
  if (target.mode === 'change') {
    return { itemName: target.row.itemName, rateType: target.row.rateType, rate: String(target.row.rate), date };
  }
  return { itemName: target.row.itemName, rateType: 'off', rate: '', date };
}

export interface RuleDialogErrors {
  item?: string;
  rate?: string;
  date?: string;
}

export type RuleDialogSave = { ok: true; rule: CommissionRuleInput } | { ok: false; errors: RuleDialogErrors };

/** True for a real calendar date in the form YYYY-MM-DD. */
export function isDateOnly(value: string): boolean {
  if (!DATE_ONLY_RE.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

/**
 * Checks the dialog and builds the one rule version to save.
 * `blockedKeys` holds the keys of items with a current rule. Pass it only for "Add item".
 * `notBefore` is the latest version date of the item ("Change rate", "Stop paying").
 * A version from an earlier date would stop at that later version, so the
 * dialog does not allow it. The same date replaces that version.
 */
export function buildRuleDialogSave(
  form: RuleDialogForm,
  blockedKeys: ReadonlySet<string>,
  notBefore?: string,
): RuleDialogSave {
  const errors: RuleDialogErrors = {};
  const itemName = form.itemName.trim();
  if (itemName === '') errors.item = 'Pick an item.';
  else if (blockedKeys.has(commissionItemKey(itemName))) errors.item = 'This item has a rule. Use "Change rate".';

  let rate = 0;
  if (form.rateType !== 'off') {
    const check = validateRate(form.rateType, form.rate);
    if ('error' in check) errors.rate = check.error;
    else rate = check.rate;
  }

  if (!isDateOnly(form.date)) errors.date = 'Enter a date.';
  else if (notBefore && form.date < notBefore) {
    errors.date = `Pick ${formatDateOnly(notBefore, 'MMM d, yyyy')} or later. A later change starts on that date.`;
  }

  if (errors.item || errors.rate || errors.date) return { ok: false, errors };
  return {
    ok: true,
    rule: { item_name: itemName, rate_type: form.rateType, rate, effective_from: form.date },
  };
}
