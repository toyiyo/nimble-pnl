// D9 People tab: one row for each POS name, with the U9 link versions.
// The first save of a name saves at once. A later change asks for "Starts on".

import type { PosLinkInput, PosLogin } from '@/hooks/useCommissions';

import { formatDateOnly } from '@/lib/dateOnly';

import { isDateOnly } from './itemRules';
import { FIRST_LINK_VERSION, linkInputForRow, resolveLoginRow, type LoginDraft, type LoginMatchRow } from './loginMatch';
import type { SuggestableEmployee } from './suggestEmployee';

/** The POS names with no saved match first, then by name. The input array does not change. */
export function sortPeopleRows(rows: readonly LoginMatchRow[]): LoginMatchRow[] {
  return [...rows].sort((a, b) => {
    const aMatched = a.login.employee_id != null ? 1 : 0;
    const bMatched = b.login.employee_id != null ? 1 : 0;
    if (aMatched !== bMatched) return aMatched - bMatched;
    return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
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
  if (login.effective_from == null) {
    return row.canConfirm ? { kind: 'save', link: linkInputForRow(row) } : { kind: 'draft' };
  }
  return {
    kind: 'ask',
    change: {
      pos_employee_id: login.pos_employee_id,
      pos_employee_name: login.pos_employee_name,
      employee_id: row.employeeId,
      earns_commission: row.earnsCommission,
      name: row.name,
      currentFrom: login.effective_from,
    },
  };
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

/** The link version that the "Starts on" dialog saves. */
export function buildLinkChange(change: PendingLinkChange, startsOn: string): PosLinkInput {
  return {
    pos_employee_id: change.pos_employee_id,
    pos_employee_name: change.pos_employee_name,
    employee_id: change.employee_id,
    earns_commission: change.earns_commission,
    effective_from: startsOn,
  };
}
