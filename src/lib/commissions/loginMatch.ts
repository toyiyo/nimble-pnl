// D9 setup step 2: match POS logins to employees.
// The row state comes from the saved link (D4), the D6 suggestion and the unsaved draft.

import type { PosLinkInput, PosLogin } from '@/hooks/useCommissions';

import { loginKey, posLoginTag } from './loginKey';
import { suggestEmployeeForLogin, type SuggestableEmployee } from './suggestEmployee';
import { CommissionSaveConflictError, mergeConflicts } from './versionGuard';

/** The `effective_from` of the first link version. It covers all past sales (D2, U9). */
export const FIRST_LINK_VERSION = '-infinity';

/** The changes that the manager makes on a row before "Confirm". */
export interface LoginDraft {
  employeeId?: string | null;
  earnsCommission?: boolean;
  /**
   * The login as the page showed it when the edit started. The save guard
   * compares with it, so a refetch during the edit does not hide a change by
   * another manager.
   */
  seen?: PosLogin;
}

/**
 * The login versions that a save of these rows saw: the draft snapshot, or
 * the shown login for a row with no draft.
 */
export function knownLogins(
  rows: readonly LoginMatchRow[],
  drafts: Readonly<Record<string, LoginDraft | undefined>>,
): PosLogin[] {
  return rows.map((row) => drafts[loginKey(row.login)]?.seen ?? row.login);
}

export interface LoginMatchRow {
  login: PosLogin;
  name: string;
  /** The D6 suggestion. Only a login with no link version gets one. */
  suggestedEmployeeId: string | null;
  employeeId: string | null;
  earnsCommission: boolean;
  /** True when the row shows the same values as the saved link version. */
  isSaved: boolean;
  /** True when the row shows its suggestion and nothing saved it yet. */
  showSuggested: boolean;
  canConfirm: boolean;
}

export interface EmployeeOption {
  id: string;
  label: string;
}

/** The POS name, or the POS tag when the POS sent no name. */
export function loginDisplayName(login: PosLogin): string {
  const name = login.pos_employee_name?.trim();
  return name || posLoginTag(login);
}

export function resolveLoginRow(
  login: PosLogin,
  employees: readonly SuggestableEmployee[],
  draft: LoginDraft = {},
): LoginMatchRow {
  const hasLink = login.effective_from !== null;
  const savedEarns = login.earns_commission ?? true;
  const suggestedEmployeeId = hasLink
    ? null
    : (suggestEmployeeForLogin(login.pos_employee_name ?? '', employees)?.id ?? null);

  const baseEmployeeId = hasLink ? login.employee_id : suggestedEmployeeId;
  const employeeId = draft.employeeId === undefined ? baseEmployeeId : draft.employeeId;
  const earnsCommission = draft.earnsCommission ?? savedEarns;

  const isSaved = hasLink && employeeId === login.employee_id && earnsCommission === savedEarns;
  // A login with no link and no employee has nothing to save, unless the switch excludes it.
  const hasValue = hasLink || employeeId !== null || !earnsCommission;

  return {
    login,
    name: loginDisplayName(login),
    suggestedEmployeeId,
    employeeId,
    earnsCommission,
    isSaved,
    showSuggested: !isSaved && suggestedEmployeeId !== null && employeeId === suggestedEmployeeId,
    canConfirm: !isSaved && hasValue,
  };
}

/**
 * The link version that "Confirm" saves (D2).
 * A login with no link gets the first version. A login with a link replaces its current version.
 */
export function linkInputForRow(row: LoginMatchRow): PosLinkInput {
  return {
    pos_system: row.login.pos_system,
    pos_employee_id: row.login.pos_employee_id,
    pos_employee_name: row.login.pos_employee_name,
    employee_id: row.employeeId,
    earns_commission: row.earnsCommission,
    effective_from: row.login.effective_from ?? FIRST_LINK_VERSION,
  };
}

/** The rows that "Confirm all suggestions" saves. */
export function confirmAllTargets(rows: readonly LoginMatchRow[]): LoginMatchRow[] {
  return rows.filter((row) => row.showSuggested);
}

/** The active employees, plus the linked employee with "(inactive)" when that employee is inactive. */
export function employeeOptionsForLogin(
  employees: readonly SuggestableEmployee[],
  linkedEmployeeId: string | null,
): EmployeeOption[] {
  const options: EmployeeOption[] = [];
  let inactive: EmployeeOption | null = null;
  for (const employee of employees) {
    if (employee.is_active) options.push({ id: employee.id, label: employee.name });
    else if (employee.id === linkedEmployeeId) inactive = { id: employee.id, label: `${employee.name} (inactive)` };
  }
  return inactive ? [...options, inactive] : options;
}

/**
 * The employee options of each row, by login key.
 * Rows with no inactive linked employee share one array, so memo rows do not render again.
 */
export function employeeOptionsByLogin(
  employees: readonly SuggestableEmployee[],
  rows: readonly LoginMatchRow[],
): Map<string, EmployeeOption[]> {
  const active = employeeOptionsForLogin(employees, null);
  return new Map(
    rows.map((row) => {
      const linked = employeeOptionsForLogin(employees, row.employeeId);
      return [loginKey(row.login), linked.length === active.length ? active : linked];
    }),
  );
}

/** The items that saved, and the conflict of the items that another manager changed first. */
export interface BatchSaveResult<T> {
  saved: T[];
  conflict: CommissionSaveConflictError | null;
}

/**
 * Saves the items in one call, and gives back the items that saved. The call
 * is all or nothing, so when it fails, each item saves by itself, one after
 * the other. Then one bad item does not stop the others.
 *
 * A conflict is not a failure of the call: the other items of the call saved.
 * So a conflict of the batch does not save each item again, which would give
 * false conflicts. The conflicts of the one-by-one saves merge into one error.
 * `keyOf` gives the key that `CommissionSaveConflictError.keys` uses.
 */
export async function saveInOneBatchOrEach<T>(
  items: readonly T[],
  save: (batch: T[]) => Promise<unknown>,
  keyOf: (item: T) => string,
): Promise<BatchSaveResult<T>> {
  try {
    await save([...items]);
    return { saved: [...items], conflict: null };
  } catch (error) {
    if (error instanceof CommissionSaveConflictError) {
      const conflicted = new Set(error.keys);
      return { saved: items.filter((item) => !conflicted.has(keyOf(item))), conflict: error };
    }
    // Fall through: save each item by itself.
  }
  if (items.length === 1) return { saved: [], conflict: null };
  const saved: T[] = [];
  const conflicts: CommissionSaveConflictError[] = [];
  for (const item of items) {
    try {
      await save([item]);
      saved.push(item);
    } catch (error) {
      // The caller counts the other items that did not save.
      if (error instanceof CommissionSaveConflictError) conflicts.push(error);
    }
  }
  return { saved, conflict: mergeConflicts(conflicts) };
}
