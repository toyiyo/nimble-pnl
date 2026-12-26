import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { errorText } from '@/components/tax-package/shared';

interface ReportStateProps {
  isLoading: boolean;
  error: unknown;
  isEmpty: boolean;
  emptyText: string;
  onRetry: () => void;
  children: ReactNode;
}

/** The loading, error and empty states of each tab. */
export function ReportState({ isLoading, error, isEmpty, emptyText, onRetry, children }: ReportStateProps) {
  if (isLoading) return <Skeleton aria-label="Loading" className="h-64 w-full rounded-xl" />;
  if (error) {
    return (
      <div role="alert" className="flex flex-col items-start gap-3 rounded-xl border border-border/40 bg-muted/30 p-4">
        <p className="text-[14px] font-medium text-foreground">Could not load this report.</p>
        <p className="text-[13px] text-muted-foreground">{errorText(error)}</p>
        <Button variant="outline" onClick={onRetry} className="h-9 rounded-lg text-[13px] font-medium">Try again</Button>
      </div>
    );
  }
  if (isEmpty) return <p className="py-16 text-center text-[14px] text-muted-foreground">{emptyText}</p>;
  return <>{children}</>;
}
