import { describe, expect, it } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useEffect, useState } from 'react';

import { useSeededExclusions } from '@/hooks/useSeededExclusions';
import type { SavedTipSplitExclusion } from '@/hooks/useTipSplitParticipants';

import { exclusionsToSend, type SplitExcluded } from '@/utils/tipExclusions';

interface Props {
  splitId: string | null;
  isSuccess: boolean;
  error: unknown;
  savedExclusions: SavedTipSplitExclusion[];
  /** Calls resetSeed in an effect of the same commit, after the seed effect. */
  resetNow?: boolean;
}

const STORED: SavedTipSplitExclusion[] = [{ employee_id: 'trainee', reason: 'trainee shift' }];

function setup(initial: Props) {
  return renderHook(
    ({ resetNow, ...props }: Props) => {
      const [excluded, setExcluded] = useState<SplitExcluded>({});
      const seed = useSeededExclusions({ ...props, setSplitExcluded: setExcluded });
      const { resetSeed } = seed;
      useEffect(() => {
        if (resetNow) resetSeed();
      }, [resetNow, resetSeed]);
      return { excluded, setExcluded, ...seed };
    },
    { initialProps: initial },
  );
}

describe('useSeededExclusions', () => {
  it('copies the stored reasons on resume, and the next save keeps them', () => {
    const { result } = setup({ splitId: 's1', isSuccess: true, error: null, savedExclusions: STORED });

    expect(result.current.pending).toBe(false);
    expect(result.current.excluded).toEqual({ trainee: 'trainee shift' });
    // The save sends the stored row again, so the replace keeps it.
    expect(exclusionsToSend(result.current.excluded, STORED.length, false)).toEqual([
      { employee_id: 'trainee', reason: 'trainee shift' },
    ]);
  });

  it('stays pending until the read succeeds', () => {
    const { result, rerender } = setup({ splitId: 's1', isSuccess: false, error: null, savedExclusions: [] });
    expect(result.current.pending).toBe(true);
    expect(result.current.excluded).toEqual({});

    rerender({ splitId: 's1', isSuccess: true, error: null, savedExclusions: STORED });
    expect(result.current.pending).toBe(false);
    expect(result.current.excluded).toEqual({ trainee: 'trainee shift' });
  });

  it('stays pending for a paused (offline) read that has no data', () => {
    // A paused query has isLoading false and no data. Only success opens the gate.
    const { result } = setup({ splitId: 's1', isSuccess: false, error: null, savedExclusions: [] });
    expect(result.current.pending).toBe(true);
  });

  it('stays pending and copies nothing on a read error', () => {
    const { result } = setup({ splitId: 's1', isSuccess: false, error: new Error('denied'), savedExclusions: [] });
    expect(result.current.pending).toBe(true);
    expect(result.current.excluded).toEqual({});
  });

  it('does not overwrite a reason that the user changed', () => {
    const { result, rerender } = setup({ splitId: 's1', isSuccess: true, error: null, savedExclusions: STORED });
    act(() => result.current.setExcluded({ trainee: 'new reason' }));
    rerender({ splitId: 's1', isSuccess: true, error: null, savedExclusions: [...STORED] });
    expect(result.current.excluded).toEqual({ trainee: 'new reason' });
  });

  it('keeps a person out of the copy when the user put them back before it', () => {
    const { result, rerender } = setup({ splitId: 's1', isSuccess: false, error: null, savedExclusions: [] });
    act(() => result.current.markTouched('trainee'));
    rerender({ splitId: 's1', isSuccess: true, error: null, savedExclusions: STORED });
    expect(result.current.pending).toBe(false);
    expect(result.current.excluded).toEqual({});
  });

  it('copies the saved reason of a person that was not marked (a cancelled reason dialog)', () => {
    const { result, rerender } = setup({ splitId: 's1', isSuccess: false, error: null, savedExclusions: [] });
    act(() => result.current.markTouched('someone-else'));
    rerender({ splitId: 's1', isSuccess: true, error: null, savedExclusions: STORED });
    expect(result.current.excluded).toEqual({ trainee: 'trainee shift' });
  });

  it('copies again after a reset, for a second resume of the same split', () => {
    const { result } = setup({ splitId: 's1', isSuccess: true, error: null, savedExclusions: STORED });
    act(() => result.current.setExcluded({}));
    act(() => result.current.resetSeed());
    expect(result.current.excluded).toEqual({ trainee: 'trainee shift' });
  });

  it('is not stuck pending when the copy and a reset occur in the same commit', () => {
    const { result, rerender } = setup({ splitId: 's1', isSuccess: false, error: null, savedExclusions: [] });
    rerender({ splitId: 's1', isSuccess: true, error: null, savedExclusions: STORED, resetNow: true });
    expect(result.current.pending).toBe(false);
  });

  it('is not pending for a new split', () => {
    const { result } = setup({ splitId: null, isSuccess: false, error: null, savedExclusions: [] });
    expect(result.current.pending).toBe(false);
  });
});
