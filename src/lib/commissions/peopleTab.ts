// D9 People tab: one row for each POS name, with the U9 link versions.
// The first save of a name saves at once. A later change asks for "Starts on".

import type { PosLinkInput, PosLogin } from '@/hooks/useCommissions';

import { formatDateOnly } from '@/lib/dateOnly';

import { loginKey } from './loginKey';
import { isDateOnly, recentSalesRange } from './itemRules';
import { FIRST_LINK_VERSION, linkInputForRow, resolveLoginRow, type LoginDraft, type LoginMatchRow } from './loginMatch';
import type { SuggestableEmployee } from './suggestEmployee';

/** The POS names with no saved match first, then by name. The input array does not change. */
export function sortPeopleRows(rows: readonly LoginMatchRow[]): LoginMatchRow[] {
  return [...rows].sort((a, b) => {
    const aMatched = a.login.employee_id === null ? 0 : 1;
    const bMatched = b.login.employee_id === null ? 0 : 1;
    if (aMatched !== bMatched) return aMatched - bMatched;
    const byName = a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
    if (byName !== 0) return byName;
    if (a.login.pos_system !== b.login.pos_system) return a.login.pos_system < b.login.pos_system ? -1 : 1;
    return loginKey(a.login).localeCompare(loginKey(b.login));
  });
}

/** A change to a saved match. The dialog adds the "Starts on" date. */
export type PendingLinkChange = Omit<PosLinkInput, 'effective_from'> & {
  /** The display name of the POS login, for the dialog text. */
  name: string;
  /** The `effective_from` of the current version. */
  currentFrom: string;
};

export type PeopleChangePlan =
  | { kind: 'none' }
  | { kind: 'draft' }
  | { kind: 'save'; link: PosLinkInput }
  | { kind: 'ask'; change: PendingLinkChange };

/**
 * What a change on a People row does (D2, U9).
 * - A login with no link saves the first version at once.
 * - A login with a link asks for the "Starts on" date of the new version.
 * - A first change with nothing to save stays a draft on the row.
 */
export function planPeopleChange(
  login: PosLogin,
  employees: readonly SuggestableEmployee[],
  draft: LoginDraft,
): PeopleChangePlan {
  const row = resolveLoginRow(login, employees, draft);
  if (row.isSaved) return { kind: 'none' };
  const currentFrom = login.effective_from;
  if (currentFrom === null) {
    return row.canConfirm ? { kind: 'save', link: linkInputForRow(row) } : { kind: 'draft' };
  }
  const { effective_from, ...link } = linkInputForRow(row);
  return { kind: 'ask', change: { ...link, name: row.name, currentFrom } };
}

/**
 * Checks the "Starts on" date. A date before the current version would not show
 * after that version starts, so it is not allowed.
 */
export function validateStartsOn(value: string, currentFrom: string): string | null {
  if (!isDateOnly(value)) return 'Pick a start date.';
  if (currentFrom !== FIRST_LINK_VERSION && value < currentFrom) {
    return `Pick ${formatDateOnly(currentFrom, 'MMM d, yyyy')} or later. The current setting starts on that date.`;
  }
  return null;
}

/**
 * The first sale date of the People tab: 30 days back, or the start of the
 * page pay period when it is earlier. Then each POS name with an unpaid line
 * in that period has a row, and the manager can match it.
 */
export function peopleSalesSince(today: string, periodStart: string): string {
  const recent = recentSalesRange(today).start;
  return periodStart < recent ? periodStart : recent;
}

/** "in 30 days", or "since Oct 1, 2026" for an earlier start. */
export function salesWindowLabel(since: string, today: string): string {
  return since === recentSalesRange(today).start ? 'in 30 days' : `since ${formatDateOnly(since, 'MMM d, yyyy')}`;
}

/**
 * The text for a scheduled link version, or null with none. `employeeNames`
 * maps an employee id to the name.
 */
export function scheduledChangeText(
  login: PosLogin,
  employeeNames: ReadonlyMap<string, string>,
): string | null {
  const next = login.next_change;
  if (!next) return null;
  const date = formatDateOnly(next.effective_from, 'MMM d, yyyy');
  if (!next.earns_commission) return `No commission from ${date}.`;
  if (next.employee_id === null) return `No employee match from ${date}.`;
  const name = employeeNames.get(next.employee_id) ?? 'another employee';
  return `Changes to ${name} on ${date}.`;
}

/** The link version that the "Starts on" dialog saves. */
export function buildLinkChange(change: PendingLinkChange, startsOn: string): PosLinkInput {
  const { name, currentFrom, ...link } = change;
  return { ...link, effective_from: startsOn };
}
