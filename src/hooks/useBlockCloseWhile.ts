import { useCallback, useMemo } from 'react';

/**
 * Keeps a Radix dialog open while `busy` is true. Spread `contentProps` on
 * `DialogContent`, and call `blocksClose(nextOpen)` first in `onOpenChange`.
 */
export function useBlockCloseWhile(busy: boolean) {
  const preventWhileBusy = useCallback(
    (event: Event) => {
      if (busy) event.preventDefault();
    },
    [busy],
  );
  const blocksClose = useCallback((nextOpen: boolean) => !nextOpen && busy, [busy]);

  return useMemo(
    () => ({
      contentProps: { onEscapeKeyDown: preventWhileBusy, onInteractOutside: preventWhileBusy },
      blocksClose,
    }),
    [preventWhileBusy, blocksClose],
  );
}
