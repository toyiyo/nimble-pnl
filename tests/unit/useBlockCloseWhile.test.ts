import { describe, expect, it } from 'vitest';
import { renderHook } from '@testing-library/react';

import { useBlockCloseWhile } from '@/hooks/useBlockCloseWhile';

describe('useBlockCloseWhile', () => {
  it('blocks a close and prevents the escape and outside events while busy', () => {
    const { result } = renderHook(() => useBlockCloseWhile(true));
    const escape = new Event('keydown', { cancelable: true });
    const outside = new Event('pointerdown', { cancelable: true });
    result.current.contentProps.onEscapeKeyDown(escape);
    result.current.contentProps.onInteractOutside(outside);
    expect(escape.defaultPrevented).toBe(true);
    expect(outside.defaultPrevented).toBe(true);
    expect(result.current.blocksClose(false)).toBe(true);
    expect(result.current.blocksClose(true)).toBe(false);
  });

  it('allows a close and the events when not busy', () => {
    const { result } = renderHook(() => useBlockCloseWhile(false));
    const escape = new Event('keydown', { cancelable: true });
    result.current.contentProps.onEscapeKeyDown(escape);
    expect(escape.defaultPrevented).toBe(false);
    expect(result.current.blocksClose(false)).toBe(false);
  });
});
