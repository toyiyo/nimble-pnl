import { useState } from 'react';

import { useLedgerHistory } from '@/hooks/useLedgerHistory';

import { HistoryList } from './HistoryList';
import { EmptyState, LoadError, LoadingRows, Pager } from './TabStates';

export function HistoryTab({ restaurantId }: Readonly<{ restaurantId: string }>) {
  // The start id of each page that the user opened. The first page has none.
  const [starts, setStarts] = useState<(number | null)[]>([null]);
  const { data, isLoading, error, refetch } = useLedgerHistory(restaurantId, starts[starts.length - 1]);

  if (isLoading) return <LoadingRows />;
  if (error) return <LoadError error={error} onRetry={refetch} />;
  if (!data?.rows.length) return <EmptyState title="No history">The history starts with the first entry. Nobody can change it.</EmptyState>;
  return (
    <div className="space-y-4">
      <p className="text-[13px] text-muted-foreground">Nobody can change or delete a row of this history.</p>
      <HistoryList rows={data.rows} />
      <Pager
        page={starts.length - 1}
        hasMore={data.hasMore}
        onPrevious={() => setStarts(starts.slice(0, -1))}
        onNext={() => setStarts([...starts, data.rows[data.rows.length - 1].id])}
      />
    </div>
  );
}
