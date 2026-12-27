import type { ReactNode } from 'react';

import { Skeleton } from '@/components/ui/skeleton';

interface LoadStateProps {
  queries: { isLoading: boolean; error: Error | null }[];
  children: ReactNode;
}

/** Shows the children only when each read has its data. */
export function LoadState({ queries, children }: Readonly<LoadStateProps>) {
  const failed = queries.find((query) => query.error);
  if (failed?.error) return <LoadError message={failed.error.message} />;
  if (queries.some((query) => query.isLoading)) return <Skeleton className="h-64 w-full rounded-xl" />;
  return <>{children}</>;
}

export function LoadError({ message }: Readonly<{ message: string }>) {
  return (
    <div role="alert" className="rounded-xl border border-destructive/30 bg-destructive/5 p-6 text-center">
      <p className="text-[14px] font-medium text-destructive">Sales Posting could not load.</p>
      <p className="text-[13px] text-muted-foreground mt-1">{message}</p>
    </div>
  );
}
