import { describe, it, expect, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useStableHandlers } from '@/hooks/useStableHandlers';

describe('useStableHandlers', () => {
  it('returns wrappers with one identity across renders', () => {
    const { result, rerender } = renderHook(
      ({ onA }: { onA: (value: string) => void }) => useStableHandlers({ onA }),
      { initialProps: { onA: vi.fn() } },
    );
    const first = result.current;
    const firstOnA = first.onA;

    rerender({ onA: vi.fn() });

    expect(result.current).toBe(first);
    expect(result.current.onA).toBe(firstOnA);
  });

  it('calls the newest handler with the same arguments', () => {
    const oldHandler = vi.fn();
    const newHandler = vi.fn();
    const { result, rerender } = renderHook(
      ({ onA }: { onA: (id: string, value: number) => void }) => useStableHandlers({ onA }),
      { initialProps: { onA: oldHandler } },
    );

    rerender({ onA: newHandler });
    result.current.onA('item-1', 42);

    expect(oldHandler).not.toHaveBeenCalled();
    expect(newHandler).toHaveBeenCalledWith('item-1', 42);
  });

  it('wraps every key of the first render', () => {
    const onA = vi.fn();
    const onB = vi.fn();
    const { result } = renderHook(() => useStableHandlers({ onA, onB }));

    result.current.onA();
    result.current.onB();

    expect(onA).toHaveBeenCalledTimes(1);
    expect(onB).toHaveBeenCalledTimes(1);
  });
});
