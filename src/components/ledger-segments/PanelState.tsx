import type { ReactNode } from 'react';

import { Skeleton } from '@/components/ui/skeleton';

interface PanelStateProps {
  isLoading: boolean;
  error: Error | null;
  isEmpty: boolean;
  emptyText: string;
  children: ReactNode;
}

/** The loading, error and empty states of a settings list. */
export function PanelState({ isLoading, error, isEmpty, emptyText, children }: PanelStateProps) {
  if (isLoading) {
    return (
      <div className="space-y-2" role="status" aria-label="Loading">
        {['a', 'b', 'c'].map((key) => <Skeleton key={key} className="h-12 w-full rounded-lg" />)}
      </div>
    );
  }
  if (error) return <p role="alert" className="text-[13px] text-destructive">Could not load: {error.message}</p>;
  if (isEmpty) return <p className="py-6 text-center text-[13px] text-muted-foreground">{emptyText}</p>;
  return <>{children}</>;
}
