import { useEffect, useLayoutEffect, useRef } from 'react';

/**
 * Calls `reset` when `value` changes after the first render. It does not
 * call it on the first render.
 */
export function useResetOnChange<T>(value: T, reset: () => void): void {
  const previous = useRef(value);
  const resetRef = useRef(reset);
  // Store the latest callback after commit, not during render: a render that
  // React discards must not change the ref.
  useLayoutEffect(() => {
    resetRef.current = reset;
  });
  useEffect(() => {
    if (Object.is(previous.current, value)) return;
    previous.current = value;
    resetRef.current();
  }, [value]);
}
