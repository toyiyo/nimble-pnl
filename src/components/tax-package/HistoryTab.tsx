import { Button } from '@/components/ui/button';
import { ReportState } from '@/components/tax-package/ReportState';
import { useRestaurantClock } from '@/hooks/useRestaurantClock';
import { useLedgerHistory, type HistoryEvent } from '@/hooks/useTaxPackage';
import { labelOf } from '@/lib/taxPackage/sections';

function detail(event: HistoryEvent): string {
  if (event.event_type === 'tax_line_changed') {
    return `${event.old_values?.tax_line ?? 'No tax line'} to ${event.new_values?.tax_line ?? 'No tax line'}`;
  }
  if (event.event_type === 'account_changed') {
    return `${event.new_values?.account_code} ${event.new_values?.account_name}`;
  }
  return [event.new_values?.entry_date, event.new_values?.description, event.reason].filter(Boolean).join(', ');
}

export function HistoryTab({ restaurantId }: { restaurantId: string }) {
  const { formatInstant } = useRestaurantClock();
  const { data, isLoading, error, refetch, hasNextPage, fetchNextPage, isFetchingNextPage } = useLedgerHistory(restaurantId);
  const events = data?.pages.flat() ?? [];
  return (
    <ReportState isLoading={isLoading} error={data ? null : error} isEmpty={!events.length} emptyText="No changes to the books yet." onRetry={() => refetch()}>
      <ul aria-label="History of the books" className="divide-y divide-border/40 rounded-xl border border-border/40">
        {events.map((event) => (
          <li key={event.id} className="flex flex-col gap-1 px-4 py-3 md:flex-row md:items-baseline md:justify-between">
            <div className="min-w-0">
              <p className="text-[14px] font-medium text-foreground">{labelOf(event.event_type)}</p>
              <p className="text-[13px] text-muted-foreground">{detail(event)}</p>
            </div>
            <p className="shrink-0 text-[13px] text-muted-foreground">{labelOf(event.source)}, {formatInstant(event.created_at, 'MMM d, yyyy h:mm a')}</p>
          </li>
        ))}
      </ul>
      {hasNextPage && (
        <Button variant="outline" className="mt-3 h-9 rounded-lg text-[13px]" disabled={isFetchingNextPage} onClick={() => fetchNextPage()}>
          Show older changes
        </Button>
      )}
    </ReportState>
  );
}
