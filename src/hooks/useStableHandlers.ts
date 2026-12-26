import { useLayoutEffect, useMemo, useRef } from 'react';

// `never[]` accepts a handler with any parameter list. A wrapper passes its arguments
// through without a change, so the parameter types stay the same as in T.
type Handler = (...args: never[]) => void;

/**
 * Returns wrappers with one identity for the life of the component. Each wrapper calls the
 * newest handler, so a memoized child that gets the wrappers does not re-render.
 *
 * Contract: the key set must not change. The hook makes the wrappers from the keys of the
 * first render only. A key that is added later does not get a wrapper.
 */
export function useStableHandlers<T extends Record<string, Handler>>(handlers: T): T {
  const latestRef = useRef(handlers);

  // Write the ref after commit (the useEvent pattern). A render that React discards
  // then cannot leave handlers from uncommitted state in the ref.
  useLayoutEffect(() => {
    latestRef.current = handlers;
  });

  return useMemo(() => {
    const stable = {} as { [K in keyof T]: T[K] };
    for (const key of Object.keys(latestRef.current) as Array<keyof T>) {
      // The cast is safe: the wrapper forwards the same arguments to the handler at `key`.
      stable[key] = ((...args: never[]) => latestRef.current[key](...args)) as T[typeof key];
    }
    return stable;
  }, []);
}
