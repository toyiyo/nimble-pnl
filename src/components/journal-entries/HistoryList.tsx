import { useMemo } from 'react';

import { useChartOfAccounts } from '@/hooks/useChartOfAccounts';
import type { LedgerHistoryRow } from '@/hooks/useLedgerHistory';
import { useRestaurantClock } from '@/hooks/useRestaurantClock';
import { useRestaurantContext } from '@/contexts/RestaurantContext';
import { historyChange, historyEventLabel } from '@/lib/journalEntryLabels';

import { LoadingRows } from './TabStates';
import { badgeClass } from './styles';

/** The history rows: who did what, when, the old value and the new value. */
export function HistoryList({ rows }: Readonly<{ rows: LedgerHistoryRow[] }>) {
  const { selectedRestaurant } = useRestaurantContext();
  const { accounts, loading } = useChartOfAccounts(selectedRestaurant?.restaurant_id ?? null);
  const { formatInstant } = useRestaurantClock();
  const names = useMemo(() => new Map(accounts.map((a) => [a.id, `${a.account_code} ${a.account_name}`])), [accounts]);

  if (loading) return <LoadingRows />;
  if (rows.length === 0) return <p className="text-[13px] text-muted-foreground">No history.</p>;
  return (
    <ol className="divide-y divide-border/40 rounded-xl border border-border/40">
      {rows.map((row) => {
        const changes = historyChange(row, names);
        return (
          <li key={row.id} className="px-4 py-3 space-y-1">
            <div className="flex flex-wrap items-center gap-2 text-[14px]">
              <span className="font-medium text-foreground">{historyEventLabel(row.event_type)}</span>
              {row.entry_number && <span className={badgeClass}>{row.entry_number}</span>}
              {row.source !== 'user' && <span className={badgeClass}>{row.source}</span>}
              <span className="ml-auto text-[13px] text-muted-foreground">{formatInstant(row.created_at, 'MMM d, yyyy h:mm a')}</span>
            </div>
            <p className="text-[13px] text-muted-foreground">
              {row.actor_name ?? 'EasyShiftHQ'}{row.reason && <> · {row.reason}</>}
            </p>
            {changes.length > 0 && (
              <ul className="text-[13px] text-muted-foreground">
                {changes.map((change) => <li key={change} className="break-words">{change}</li>)}
              </ul>
            )}
          </li>
        );
      })}
    </ol>
  );
}
