import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { ReasonForm } from '@/components/banking/ReasonForm';

import { AlertTriangle, CheckCircle2, Circle, Loader2, Lock, MinusCircle } from 'lucide-react';

import { useRestaurantContext } from '@/contexts/RestaurantContext';
import { useCloseChecklist, useCloseMonths, useMonthCloseMutations } from '@/hooks/useMonthClose';
import { useRestaurantClock } from '@/hooks/useRestaurantClock';

import type { CloseCheck } from '@/hooks/useMonthClose';

import { formatDateOnly } from '@/lib/dateOnly';

const TITLES: Record<string, string> = {
  reconciliations: 'All accounts are reconciled',
  uncategorized: 'No bank line without a category',
  clearing_accounts: 'Clearing accounts are explained',
  payroll: 'Payroll is posted',
  depreciation: 'Depreciation is posted',
  trial_balance: 'The trial balance agrees',
};
const STATES = {
  open: { Icon: Circle, text: 'open', className: 'text-destructive' },
  warning: { Icon: AlertTriangle, text: 'done, with a warning', className: 'text-foreground' },
  done: { Icon: CheckCircle2, text: 'done', className: 'text-muted-foreground' },
  not_applicable: { Icon: MinusCircle, text: 'does not apply', className: 'text-muted-foreground' },
};
const monthName = (day: string) => formatDateOnly(day, 'MMMM yyyy');

interface ChecklistItem {
  key: string;
  canWaive: boolean;
  /** The sum for the open months. The close sends it with the reason. */
  openCount: number;
  state: 'open' | 'warning' | 'done' | 'not_applicable';
  /** One line for each month that is open, or one line in total. */
  details: string[];
}

/** One item for each check, for one or more months. */
function groupChecks(checks: CloseCheck[], showMonth: boolean): ChecklistItem[] {
  return Object.keys(TITLES).map((key) => {
    const rows = checks.filter((c) => c.check_key === key);
    const open = rows.filter((c) => c.status === 'open');
    let state: ChecklistItem['state'] = 'done';
    if (open.length > 0) state = 'open';
    else if (rows.every((c) => c.status === 'not_applicable')) state = 'not_applicable';
    // An item that is ok can still have a count, for example lines that are not on a statement yet.
    else if (rows.some((c) => c.count > 0)) state = 'warning';
    return {
      key,
      state,
      canWaive: open.every((c) => c.can_waive),
      openCount: open.reduce((sum, c) => sum + c.count, 0),
      details: open.length > 0
        ? open.map((c) => (showMonth ? `${monthName(c.period_start)}: ${c.detail}` : c.detail))
        : rows.slice(-1).map((c) => c.detail),
    };
  });
}

function ChecklistBody({ month, isOwner, onClosed }: Readonly<{ month: string; isOwner: boolean; onClosed: () => void }>) {
  const { selectedRestaurant } = useRestaurantContext();
  const restaurantId = selectedRestaurant?.restaurant_id;
  const { data: checks, isLoading, error } = useCloseChecklist(restaurantId, month);
  const { close } = useMonthCloseMutations(restaurantId);
  const [reasons, setReasons] = useState<Record<string, string>>({});

  if (error) return <p role="alert" className="px-6 py-5 text-[13px] text-destructive">{error.message}</p>;
  if (isLoading || !checks) return <div className="px-6 py-5" aria-busy="true"><Skeleton className="h-48 w-full" /></div>;

  const months = [...new Set(checks.map((c) => c.period_start))];
  const items = groupChecks(checks, months.length > 1);
  const open = items.filter((i) => i.state === 'open');
  const canClose = open.every((i) => i.canWaive && reasons[i.key]?.trim());

  const handleClose = async () => {
    try {
      await close.mutateAsync({
        month,
        reasons: Object.fromEntries(open.map((i) => [i.key, { reason: reasons[i.key].trim(), count: i.openCount }])),
        includeEarlier: months.length > 1,
      });
      onClosed();
    } catch {
      // The mutation shows the error and loads the checklist again.
    }
  };

  return (
    <div className="px-6 py-5 space-y-5">
      {months.length > 1 && (
        <p className="text-[13px] text-foreground">
          Months close in order. This closes {months.length} months, from {monthName(months[0])} to {monthName(month)}.
        </p>
      )}
      <ul className="space-y-4">
        {items.map((item) => {
          const { Icon, text, className } = STATES[item.state];
          return (
            <li key={item.key} className="flex gap-3">
              <Icon className={`h-5 w-5 shrink-0 ${className}`} aria-hidden="true" />
              <div className="flex-1 min-w-0 space-y-1">
                <p className="text-[14px] font-medium text-foreground">
                  {TITLES[item.key]}
                  <span className="sr-only">: {text}</span>
                </p>
                {item.details.map((d) => <p key={d} className="text-[13px] text-muted-foreground break-words">{d}</p>)}
                {isOwner && item.state === 'open' && item.canWaive && (
                  <div className="pt-1 space-y-1">
                    <Label htmlFor={`reason-${item.key}`} className="text-[12px] font-medium text-muted-foreground uppercase tracking-wider">
                      Reason to continue
                    </Label>
                    <Input
                      id={`reason-${item.key}`}
                      value={reasons[item.key] ?? ''}
                      onChange={(event) => setReasons((old) => ({ ...old, [item.key]: event.target.value }))}
                      className="h-10 text-[14px] bg-muted/30 border-border/40 rounded-lg focus-visible:ring-1 focus-visible:ring-border"
                    />
                  </div>
                )}
              </div>
            </li>
          );
        })}
      </ul>
      {isOwner ? (
        <div className="flex justify-end">
          <Button disabled={!canClose || close.isPending} onClick={handleClose} className="h-9 px-4 rounded-lg bg-foreground text-background hover:bg-foreground/90 text-[13px] font-medium">
            {close.isPending && <Loader2 className="h-4 w-4 mr-2 animate-spin" aria-hidden="true" />}
            {months.length > 1 ? `Close ${months.length} months` : `Close ${monthName(month)}`}
          </Button>
        </div>
      ) : (
        <p className="text-[13px] text-muted-foreground">Only an owner can close the month.</p>
      )}
    </div>
  );
}

export function MonthClosePanel() {
  const { selectedRestaurant } = useRestaurantContext();
  const restaurantId = selectedRestaurant?.restaurant_id;
  const isOwner = selectedRestaurant?.role === 'owner';
  const { data: months, isLoading, error } = useCloseMonths(restaurantId);
  const { reopen } = useMonthCloseMutations(restaurantId);
  const { formatInstant } = useRestaurantClock();
  const [reviewMonth, setReviewMonth] = useState<string | null>(null);
  const [reopenMonth, setReopenMonth] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);

  // Months reopen from the last one, so only that one has the button.
  const lastClosed = months?.find((m) => m.is_closed)?.period_start;

  const handleReopen = async (reason: string) => {
    if (!reopenMonth) return;
    try {
      await reopen.mutateAsync({ month: reopenMonth, reason });
      setReopenMonth(null);
    } catch {
      // The mutation shows the error.
    }
  };

  return (
    <section className="rounded-xl border border-border/40 overflow-hidden" aria-label="Month close">
      <div className="px-4 py-3 border-b border-border/40 bg-muted/50">
        <h3 className="text-[13px] font-semibold text-foreground">Month close</h3>
      </div>
      {error ? (
        <p role="alert" className="p-4 text-[13px] text-destructive">{error.message}</p>
      ) : isLoading ? (
        <div className="p-4 space-y-3" aria-busy="true"><Skeleton className="h-10 w-full" /><Skeleton className="h-10 w-full" /></div>
      ) : !months?.length ? (
        <p className="p-8 text-center text-[14px] text-muted-foreground">No complete month has activity yet.</p>
      ) : (
        <ul>
          {months.slice(0, showAll ? undefined : 6).map((m) => (
            <li key={m.period_start} className="p-4 border-b border-border/40 last:border-b-0 space-y-3">
              <div className="flex items-center justify-between gap-4">
                <div>
                  <p className="text-[14px] font-medium text-foreground">{monthName(m.period_start)}</p>
                  <p className="text-[13px] text-muted-foreground">
                    {m.is_closed ? `Closed${m.closed_at ? ` ${formatInstant(m.closed_at, 'MMM d, yyyy')}` : ''}` : 'Open'}
                  </p>
                </div>
                {m.is_closed && isOwner && m.period_start === lastClosed && reopenMonth !== m.period_start && (
                  <Button variant="ghost" onClick={() => setReopenMonth(m.period_start)} aria-label={`Reopen ${monthName(m.period_start)}`} className="h-9 px-4 rounded-lg text-[13px] font-medium text-muted-foreground hover:text-foreground">
                    Reopen
                  </Button>
                )}
                {!m.is_closed && (
                  <Button variant="outline" onClick={() => setReviewMonth(m.period_start)} aria-label={`Review ${monthName(m.period_start)}`} className="h-9 px-4 rounded-lg text-[13px] font-medium">
                    Review
                  </Button>
                )}
              </div>
              {reopenMonth === m.period_start && (
                <ReasonForm confirmLabel="Reopen month" isPending={reopen.isPending} onConfirm={handleReopen} onCancel={() => setReopenMonth(null)} />
              )}
            </li>
          ))}
        </ul>
      )}
      {!showAll && (months?.length ?? 0) > 6 && (
        <Button variant="ghost" onClick={() => setShowAll(true)} className="w-full h-10 rounded-none text-[13px] text-muted-foreground hover:text-foreground">
          Show all {months!.length} months
        </Button>
      )}

      <Dialog open={!!reviewMonth} onOpenChange={(open) => { if (!open) setReviewMonth(null); }}>
        <DialogContent className="max-w-2xl max-h-[85vh] overflow-y-auto p-0 gap-0 border-border/40">
          <DialogHeader className="px-6 pt-6 pb-4 border-b border-border/40">
            <div className="flex items-center gap-3">
              <div className="h-10 w-10 rounded-xl bg-muted/50 flex items-center justify-center">
                <Lock className="h-5 w-5 text-foreground" aria-hidden="true" />
              </div>
              <div className="text-left">
                <DialogTitle className="text-[17px] font-semibold text-foreground">Close {reviewMonth && monthName(reviewMonth)}</DialogTitle>
                <DialogDescription className="text-[13px] text-muted-foreground mt-0.5">A closed month accepts no new entry</DialogDescription>
              </div>
            </div>
          </DialogHeader>
          {reviewMonth && <ChecklistBody key={reviewMonth} month={reviewMonth} isOwner={isOwner} onClosed={() => setReviewMonth(null)} />}
        </DialogContent>
      </Dialog>
    </section>
  );
}
