import { useState } from 'react';

import { Button } from '@/components/ui/button';

import { useOldReconciledMarks, useReconciliationMutations } from '@/hooks/useBankReconciliations';

import { formatDateOnly } from '@/lib/dateOnly';
import { formatCurrency } from '@/lib/utils';

const formatCount = (n: number) => new Intl.NumberFormat('en-US').format(n);

/**
 * Bank lines with a reconciled flag and no saved report. Nobody can categorize
 * or exclude them, so the owner reads the list and then clears the flags.
 */
export function OldReconciledMarks({ restaurantId, isOwner }: Readonly<{ restaurantId: string | undefined; isOwner: boolean }>) {
  const { data: marks, error } = useOldReconciledMarks(restaurantId, isOwner);
  const { clearOldMarks } = useReconciliationMutations(restaurantId);
  // The confirm is for one list only. A different list needs a new confirm.
  const [confirmToken, setConfirmToken] = useState<string | null>(null);

  if (error) return <p role="alert" className="text-[13px] text-destructive">The list of old reconciled marks did not load: {error.message}</p>;
  if (!marks?.length) return null;

  const { preview_token: token, total_count: count } = marks[0];
  const label = `${formatCount(count)} old ${count === 1 ? 'mark' : 'marks'}`;
  const handleClear = async () => {
    try {
      await clearOldMarks.mutateAsync(token);
    } catch {
      // The mutation shows the error and loads the list again.
    }
    setConfirmToken(null);
  };

  return (
    <section className="rounded-xl border border-border/40 overflow-hidden" aria-label="Old reconciled marks">
      <div className="px-4 py-3 border-b border-border/40 bg-muted/50">
        <h3 className="text-[13px] font-semibold text-foreground">Old reconciled marks</h3>
      </div>
      <div className="p-4 space-y-3">
        <p className="text-[13px] text-muted-foreground">
          These bank lines have a reconciled mark, but no saved report proves them. You cannot categorize or exclude a line with this mark.
        </p>
        <ul className="max-h-60 overflow-y-auto space-y-1 text-[13px] text-foreground">
          {marks.slice(0, 50).map((m) => (
            <li key={m.bank_transaction_id}>
              {m.description}, {formatDateOnly(m.entry_date)}: {formatCurrency(m.amount)}{!m.is_categorized && ', no category'}
            </li>
          ))}
        </ul>
        {count > 50 && <p className="text-[13px] text-foreground">And {formatCount(count - 50)} more.</p>}
        {confirmToken === token ? (
          <div className="space-y-3 rounded-xl border border-border/40 bg-muted/30 p-4">
            <p className="text-[13px] text-foreground">
              This clears {label}. It does not change a category, an amount or an entry in your books. You cannot put the marks back.
            </p>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={() => setConfirmToken(null)} className="h-9 px-4 rounded-lg text-[13px] font-medium text-muted-foreground hover:text-foreground">Cancel</Button>
              <Button type="button" disabled={clearOldMarks.isPending} onClick={handleClear} className="h-9 px-4 rounded-lg bg-foreground text-background hover:bg-foreground/90 text-[13px] font-medium">Confirm clear</Button>
            </div>
          </div>
        ) : (
          <Button type="button" variant="outline" onClick={() => setConfirmToken(token)} className="h-9 px-4 rounded-lg text-[13px] font-medium">Clear {label}</Button>
        )}
      </div>
    </section>
  );
}
