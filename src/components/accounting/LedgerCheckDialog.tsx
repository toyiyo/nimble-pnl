import { memo, useMemo, useRef, useState } from 'react';

import { useVirtualizer } from '@tanstack/react-virtual';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';

import { CheckCircle2, ClipboardCheck } from 'lucide-react';

import { useLedgerCheck } from '@/hooks/useLedgerCheck';
import type { LedgerCheckRow, LedgerIssue, LedgerRepairAction } from '@/hooks/useLedgerCheck';

import { formatCurrency } from '@/lib/utils';

const ISSUE_LABEL: Record<LedgerIssue, string> = {
  no_entry: 'Categorized, but no ledger entry',
  bank_line_gone: 'Entry of a deleted transaction',
  not_balanced: 'Debits and credits differ',
  more_than_one_entry: 'More than one active entry',
  entry_without_category: 'Entry of a transaction with no category',
  category_differs: 'Entry has a different category',
  automatic_adjustment: 'Automatic adjustment to equity',
};

const ACTION_LABEL: Record<LedgerRepairAction, string> = {
  post: 'Repair: post the entry',
  replace: 'Repair: replace the entry',
  reverse: 'Repair: reverse the entry',
  closed_month: 'In a closed month',
  needs_person: 'Needs your decision',
};

const LedgerCheckRowView = memo(function LedgerCheckRowView({ row }: { row: LedgerCheckRow }) {
  return (
    <div className="flex items-center justify-between gap-3 px-1 py-2 border-b border-border/40">
      <div className="min-w-0">
        <p className="text-[14px] font-medium text-foreground truncate">{row.description}</p>
        <p className="text-[13px] text-muted-foreground truncate">
          {row.entryDate} · {ISSUE_LABEL[row.issue]}
        </p>
      </div>
      <div className="text-right shrink-0">
        <p className="text-[14px] font-medium text-foreground">{formatCurrency(row.amount)}</p>
        <p className="text-[13px] text-muted-foreground">
          {row.action ? ACTION_LABEL[row.action] : 'Not in the preview'}
        </p>
      </div>
    </div>
  );
});

function LedgerCheckList({ rows }: { rows: LedgerCheckRow[] }) {
  const parentRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 60,
    overscan: 10,
  });

  return (
    // A scroll area needs focus, so that the keyboard can scroll it.
    <div ref={parentRef} tabIndex={0} role="region" aria-label="Ledger faults" className="h-[40vh] overflow-y-auto">
      <div className="relative" style={{ height: virtualizer.getTotalSize() }}>
        {virtualizer.getVirtualItems().map((item) => (
          <div
            key={rows[item.index].key}
            data-index={item.index}
            ref={virtualizer.measureElement}
            className="absolute left-0 top-0 w-full"
            style={{ transform: `translateY(${item.start}px)` }}
          >
            <LedgerCheckRowView row={rows[item.index]} />
          </div>
        ))}
      </div>
    </div>
  );
}

function LedgerCheckReport({ restaurantId }: { restaurantId: string }) {
  const { data, isLoading, error } = useLedgerCheck(restaurantId, true);

  const counts = useMemo(() => {
    const byIssue = new Map<LedgerIssue, number>();
    for (const { issue } of data ?? []) byIssue.set(issue, (byIssue.get(issue) ?? 0) + 1);
    return [...byIssue];
  }, [data]);

  if (isLoading) {
    return (
      <div className="space-y-3" role="status">
        <span className="sr-only">The ledger check runs</span>
        <Skeleton className="h-8 w-full" />
        <Skeleton className="h-8 w-full" />
        <Skeleton className="h-8 w-full" />
      </div>
    );
  }
  if (error) {
    return (
      <p role="alert" className="text-[14px] text-destructive">
        The ledger check failed. Close this window and try again.
      </p>
    );
  }
  if (!data?.length) {
    return (
      <div className="flex flex-col items-center gap-2 py-8 text-center">
        <CheckCircle2 className="h-6 w-6 text-foreground" aria-hidden="true" />
        <p className="text-[14px] font-medium text-foreground">No faults found</p>
        <p className="text-[13px] text-muted-foreground">Each categorized transaction has one correct entry.</p>
      </div>
    );
  }
  return (
    <>
      <ul className="space-y-1.5">
        {counts.map(([issue, count]) => (
          <li key={issue} className="flex items-center justify-between text-[14px] text-foreground">
            <span>{ISSUE_LABEL[issue]}</span>
            <span className="text-[11px] px-1.5 py-0.5 rounded-md bg-muted">{count}</span>
          </li>
        ))}
      </ul>
      <LedgerCheckList rows={data} />
    </>
  );
}

/** A read-only report for owners. It changes no data, and it runs no repair. */
export function LedgerCheckDialog({ restaurantId }: { restaurantId: string }) {
  const [open, setOpen] = useState(false);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">
          <ClipboardCheck className="h-4 w-4 mr-2" aria-hidden="true" />
          Check ledger
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-2xl max-h-[80vh] overflow-y-auto p-0 gap-0 border-border/40">
        <DialogHeader className="px-6 pt-6 pb-4 border-b border-border/40">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 shrink-0 rounded-xl bg-muted/50 flex items-center justify-center">
              <ClipboardCheck className="h-5 w-5 text-foreground" aria-hidden="true" />
            </div>
            <div>
              <DialogTitle className="text-[17px] font-semibold text-foreground">Ledger check</DialogTitle>
              <DialogDescription className="text-[13px] text-muted-foreground mt-0.5">
                Compares your bank transactions with your books. This report changes nothing.
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>
        <div className="px-6 py-5 space-y-5">
          {open && <LedgerCheckReport restaurantId={restaurantId} />}
        </div>
      </DialogContent>
    </Dialog>
  );
}
