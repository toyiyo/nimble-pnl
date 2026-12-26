import type { ReactNode } from 'react';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';

import { errorText } from '@/hooks/useJournalEntries';

export function LoadingRows() {
  return (
    <div className="space-y-2" role="status" aria-label="Loading">
      {[0, 1, 2].map((row) => <Skeleton key={row} className="h-16 w-full rounded-xl" />)}
    </div>
  );
}

export function LoadError({ error, onRetry }: Readonly<{ error: unknown; onRetry: () => void }>) {
  return (
    <div role="alert" className="p-6 rounded-xl border border-border/40 text-center space-y-3">
      <p className="text-[14px] font-medium text-foreground">The data did not load.</p>
      <p className="text-[13px] text-muted-foreground">{errorText(error)}</p>
      <Button variant="outline" size="sm" onClick={onRetry}>Try again</Button>
    </div>
  );
}

export function EmptyState({ title, children }: Readonly<{ title: string; children: ReactNode }>) {
  return (
    <div className="p-10 rounded-xl border border-dashed border-border/60 text-center">
      <p className="text-[14px] font-medium text-foreground">{title}</p>
      <p className="text-[13px] text-muted-foreground mt-1">{children}</p>
    </div>
  );
}

interface PagerProps {
  page: number;
  hasMore: boolean;
  onPrevious: () => void;
  onNext: () => void;
}

export function Pager({ page, hasMore, onPrevious, onNext }: Readonly<PagerProps>) {
  if (page === 0 && !hasMore) return null;
  return (
    <nav className="flex items-center justify-end gap-3" aria-label="Pages">
      <Button variant="outline" size="sm" disabled={page === 0} onClick={onPrevious}>Previous</Button>
      <span className="text-[13px] text-muted-foreground">Page {page + 1}</span>
      <Button variant="outline" size="sm" disabled={!hasMore} onClick={onNext}>Next</Button>
    </nav>
  );
}
