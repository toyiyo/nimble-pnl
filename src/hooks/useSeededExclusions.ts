import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';

import type { SavedTipSplitExclusion } from '@/hooks/useTipSplitParticipants';

import type { SplitExcluded } from '@/utils/tipExclusions';

/**
 * Copies the stored exclusions of a saved split into the page state, one
 * time for each split (on resume or reload). A save before the copy would
 * delete the stored reasons, so `pending` stays true until the copy is done.
 * The copy occurs only after a successful read. On a read error, or while a
 * paused (offline) read has no data, `pending` stays true.
 */
export function useSeededExclusions(args: {
  splitId: string | null;
  isSuccess: boolean;
  error: unknown;
  savedExclusions: SavedTipSplitExclusion[];
  setSplitExcluded: Dispatch<SetStateAction<SplitExcluded>>;
}): { pending: boolean; resetSeed: () => void; markTouched: (employeeId: string) => void } {
  const { splitId, isSuccess, error, savedExclusions, setSplitExcluded } = args;
  // State, not a ref: a reset to null must run the effect again, also when
  // the same split is resumed a second time.
  const [seededFor, setSeededFor] = useState<string | null>(null);
  // A reset and a copy in the same commit can leave seededFor at null with
  // no change, so the effect would not run again. The epoch makes it run.
  const [epoch, setEpoch] = useState(0);
  // The people that the user included or left out before the copy. The copy
  // does not change them, so a "Put back" before the copy stays.
  const touched = useRef(new Set<string>());

  useEffect(() => {
    if (!splitId || !isSuccess || error) return;
    if (seededFor === splitId) return;
    setSeededFor(splitId);
    const toCopy = savedExclusions.filter((e) => !touched.current.has(e.employee_id));
    touched.current.clear();
    if (toCopy.length === 0) return;
    setSplitExcluded((prev) => ({
      ...Object.fromEntries(toCopy.map((e) => [e.employee_id, e.reason])),
      ...prev,
    }));
  }, [splitId, isSuccess, error, savedExclusions, seededFor, epoch, setSplitExcluded]);

  const resetSeed = useCallback(() => {
    touched.current.clear();
    setSeededFor(null);
    setEpoch((n) => n + 1);
  }, []);

  const pending = splitId !== null && seededFor !== splitId;
  const markTouched = useCallback(
    (employeeId: string) => {
      if (pending) touched.current.add(employeeId);
    },
    [pending],
  );

  return { pending, resetSeed, markTouched };
}
