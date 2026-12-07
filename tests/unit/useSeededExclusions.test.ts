import { describe, expect, it } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useState } from 'react';

import { useSeededExclusions } from '@/hooks/useSeededExclusions';
import type { SavedTipSplitExclusion } from '@/hooks/useTipSplitParticipants';

import { exclusionsToSend, type SplitExcluded } from '@/utils/tipExclusions';

interface Props {
  splitId: string | null;
  isLoading: boolean;
  error: unknown;
  savedExclusions: SavedTipSplitExclusion[];
}

const STORED: SavedTipSplitExclusion[] = [{ employee_id: 'trainee', reason: 'trainee shift' }];

function setup(initial: Props) {
  return renderHook(
    (props: Props) => {
      const [excluded, setExcluded] = useState<SplitExcluded>({});
      const seed = useSeededExclusions({ ...props, setSplitExcluded: setExcluded });
      return { excluded, setExcluded, ...seed };
    },
    { initialProps: initial },
  );
}

describe('useSeededExclusions', () => {
  it('copies the stored reasons on resume, and the next save keeps them', () => {
    const { result } = setup({ splitId: 's1', isLoading: false, error: null, savedExclusions: STORED });

    expect(result.current.pending).toBe(false);
    expect(result.current.excluded).toEqual({ trainee: 'trainee shift' });
    // The save sends the stored row again, so the replace keeps it.
    expect(exclusionsToSend(result.current.excluded, STORED.length)).toEqual([
      { employee_id: 'trainee', reason: 'trainee shift' },
    ]);
  });

  it('stays pending while the stored reasons load', () => {
    const { result, rerender } = setup({ splitId: 's1', isLoading: true, error: null, savedExclusions: [] });
    expect(result.current.pending).toBe(true);
    expect(result.current.excluded).toEqual({});

    rerender({ splitId: 's1', isLoading: false, error: null, savedExclusions: STORED });
    expect(result.current.pending).toBe(false);
    expect(result.current.excluded).toEqual({ trainee: 'trainee shift' });
  });

  it('stays pending and copies nothing on a read error', () => {
    const { result } = setup({ splitId: 's1', isLoading: false, error: new Error('denied'), savedExclusions: [] });
    expect(result.current.pending).toBe(true);
    expect(result.current.excluded).toEqual({});
  });

  it('does not overwrite a reason that the user changed', () => {
    const { result, rerender } = setup({ splitId: 's1', isLoading: false, error: null, savedExclusions: STORED });
    act(() => result.current.setExcluded({ trainee: 'new reason' }));
    rerender({ splitId: 's1', isLoading: false, error: null, savedExclusions: [...STORED] });
    expect(result.current.excluded).toEqual({ trainee: 'new reason' });
  });

  it('copies again after a reset, for a second resume of the same split', () => {
    const { result } = setup({ splitId: 's1', isLoading: false, error: null, savedExclusions: STORED });
    act(() => result.current.setExcluded({}));
    act(() => result.current.resetSeed());
    expect(result.current.excluded).toEqual({ trainee: 'trainee shift' });
  });

  it('is not pending for a new split', () => {
    const { result } = setup({ splitId: null, isLoading: false, error: null, savedExclusions: [] });
    expect(result.current.pending).toBe(false);
  });
});
