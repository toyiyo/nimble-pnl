import type { TipSplitExclusionInput } from '@/hooks/useTipSplits';

/** Employee id to the reason that leaves them out of a split. */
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
