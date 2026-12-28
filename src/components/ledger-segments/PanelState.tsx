import type { ReactNode } from 'react';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';

interface PanelStateProps {
  isLoading: boolean;
  error: Error | null;
  isEmpty: boolean;
  emptyText: string;
  onRetry?: () => void;
  children: ReactNode;
}

/** The loading, error and empty states of a settings list. */
export function PanelState({ isLoading, error, isEmpty, emptyText, onRetry, children }: PanelStateProps) {
  if (isLoading) {
    return (
      <div className="space-y-2" role="status" aria-label="Loading">
        {['a', 'b', 'c'].map((key) => <Skeleton key={key} className="h-12 w-full rounded-lg" />)}
      </div>
    );
  }
  if (error) {
    return (
      <div role="alert" className="flex flex-wrap items-center gap-3 text-[13px] text-destructive">
        <span>Could not load: {error.message}</span>
        {onRetry && (
          <Button type="button" variant="outline" onClick={onRetry} className="h-9 px-4 rounded-lg text-[13px] font-medium">Try again</Button>
        )}
      </div>
    );
  }
  if (isEmpty) return <p className="py-6 text-center text-[13px] text-muted-foreground">{emptyText}</p>;
  return <>{children}</>;
}
