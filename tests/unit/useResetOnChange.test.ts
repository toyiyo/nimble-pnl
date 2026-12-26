import { describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';

import { useResetOnChange } from '@/hooks/useResetOnChange';

describe('useResetOnChange', () => {
  it('does not reset on the first render', () => {
    const reset = vi.fn();
    renderHook(() => useResetOnChange('r1', reset));
    expect(reset).not.toHaveBeenCalled();
  });

  it('resets once when the value changes, and not when it stays the same', () => {
    const reset = vi.fn();
    const { rerender } = renderHook(({ id }) => useResetOnChange(id, reset), { initialProps: { id: 'r1' } });
    rerender({ id: 'r1' });
    expect(reset).not.toHaveBeenCalled();
    rerender({ id: 'r2' });
    expect(reset).toHaveBeenCalledTimes(1);
    rerender({ id: 'r2' });
    expect(reset).toHaveBeenCalledTimes(1);
  });
});
