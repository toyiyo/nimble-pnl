import { useCallback, useEffect, useState, type Dispatch, type SetStateAction } from 'react';

import type { SavedTipSplitExclusion } from '@/hooks/useTipSplitParticipants';

import type { SplitExcluded } from '@/utils/tipExclusions';

/**
 * Copies the stored exclusions of a saved split into the page state, one
 * time for each split (on resume or reload). A save before the copy would
 * delete the stored reasons, so `pending` stays true until the copy is done.
 * On a read error the copy does not occur, and `pending` stays true.
 */
export function useSeededExclusions(args: {
  splitId: string | null;
  isLoading: boolean;
  error: unknown;
  savedExclusions: SavedTipSplitExclusion[];
  setSplitExcluded: Dispatch<SetStateAction<SplitExcluded>>;
}): { pending: boolean; resetSeed: () => void } {
  const { splitId, isLoading, error, savedExclusions, setSplitExcluded } = args;
  // State, not a ref: a reset to null must run the effect again, also when
  // the same split is resumed a second time.
  const [seededFor, setSeededFor] = useState<string | null>(null);

  useEffect(() => {
    if (!splitId || isLoading || error) return;
    if (seededFor === splitId) return;
    setSeededFor(splitId);
    if (savedExclusions.length === 0) return;
    setSplitExcluded((prev) => ({
      ...Object.fromEntries(savedExclusions.map((e) => [e.employee_id, e.reason])),
      ...prev,
    }));
  }, [splitId, isLoading, error, savedExclusions, seededFor, setSplitExcluded]);

  const resetSeed = useCallback(() => setSeededFor(null), []);
  return { pending: splitId !== null && seededFor !== splitId, resetSeed };
}
