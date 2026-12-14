import type { TipSplitExclusionInput } from '@/hooks/useTipSplits';
import { hasTipHours, type ResolvedTipParticipants } from '@/utils/tipParticipants';

/** Employee id to the reason that leaves them out of a split. An empty reason means "left out, no hours". */
export type SplitExcluded = Record<string, string>;

/** The ids of the people that are left out with a reason that is not blank. */
export function reasonedExclusionIds(excluded: SplitExcluded): string[] {
  return Object.keys(excluded).filter((id) => excluded[id].trim());
}

/**
 * The exclusions to store with a split. Each reason that is not blank is
 * kept, also for a person with no hours now: a resumed split can show 0
 * hours for a person that was left out before, and the save replaces all
 * the stored rows.
 */
export function exclusionsToStore(excluded: SplitExcluded): TipSplitExclusionInput[] {
  return reasonedExclusionIds(excluded).map((employee_id) => ({
    employee_id,
    reason: excluded[employee_id].trim(),
  }));
}

/**
 * The `exclusions` value of a save. With no reason to store and no stored
 * row to delete, it is undefined, so the save does not touch the
 * tip_split_exclusions table at all.
 *
 * `storedCount` is null when the page knows no split id. The save can still
 * update a split of that date, so the stored rows are unknown. Then:
 * - If the user changed the exclusions in this session (for example a "Put
 *   back" right after the first save), send the list, also when it is empty.
 * - If the user changed nothing, send undefined. Another editor can create
 *   the split of that date with exclusions, and the save must keep them.
 */
export function exclusionsToSend(
  excluded: SplitExcluded,
  storedCount: number | null,
  changedInSession: boolean,
): TipSplitExclusionInput[] | undefined {
  const rows = exclusionsToStore(excluded);
  if (rows.length > 0) return rows;
  if (storedCount === null) return changedInSession ? rows : undefined;
  return storedCount === 0 ? undefined : rows;
}

/** People left out with a reason, in employee list order, for the "Left out" list. */
export function leftOutWithReason(
  excluded: SplitExcluded,
  employees: ReadonlyArray<{ id: string; name: string }>,
): Array<{ id: string; name: string; reason: string }> {
  return employees
    .filter((e) => excluded[e.id]?.trim())
    .map((e) => ({ id: e.id, name: e.name, reason: excluded[e.id].trim() }));
}

/**
 * Is the employee a row of the hours grid? Everyone in the split, the saved
 * team, everyone left out, and everyone with hours. A team member with 0
 * hours stays after an uncheck, so the user can include the person again.
 */
export function isTipGridEmployee(
  id: string,
  ctx: {
    selectedIds: ReadonlySet<string>;
    savedTeamIds: ReadonlySet<string>;
    excluded: SplitExcluded;
    hoursByEmployee: Record<string, number>;
  },
): boolean {
  return (
    ctx.selectedIds.has(id) ||
    ctx.savedTeamIds.has(id) ||
    id in ctx.excluded ||
    hasTipHours(ctx.hoursByEmployee, id)
  );
}

/**
 * The people that the "added to tips" banner names. When the previous split
 * did not load, nobody is "new", so the banner names everyone that the
 * system added (with hours, not in the saved team). It then shows no badges.
 */
export function tipBannerEmployeeIds(
  resolved: Pick<ResolvedTipParticipants, 'autoAddedIds' | 'newlyAddedIds'>,
  previousFailed: boolean,
): string[] {
  return previousFailed ? resolved.autoAddedIds : resolved.newlyAddedIds;
}

/** A stable text form of the hours, to see if they changed. */
export function hoursSignature(hours: Record<string, number>): string {
  return Object.keys(hours)
    .filter((id) => hours[id] !== 0)
    .sort((a, b) => a.localeCompare(b))
    .map((id) => `${id}:${hours[id]}`)
    .join('|');
}

/**
 * A stable key for the set of tip-eligible people. The missing-people prompt
 * keeps the key, so a refetch that changes who is eligible makes the
 * captured shares old.
 */
export function eligibleSignature(employees: ReadonlyArray<{ id: string }>): string {
  return employees
    .map((e) => e.id)
    .sort((a, b) => a.localeCompare(b))
    .join('|');
}

/** Why a save must wait for the stored exclusions, or null when it can go on. */
export function exclusionsSaveBlock(state: {
  exclusionsError: unknown;
  exclusionsPending: boolean;
  /** The read of today's split. Its id selects the stored exclusions. */
  splitLookupError: unknown;
  splitLookupPending: boolean;
}): 'error' | 'pending' | null {
  if (state.exclusionsError || state.splitLookupError) return 'error';
  if (state.exclusionsPending || state.splitLookupPending) return 'pending';
  return null;
}
