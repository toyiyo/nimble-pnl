import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { StatusBadge } from '@/components/sales-posting/StatusBadge';
import { WAITING_DAYS_LIMIT } from '@/hooks/useSalesPosting';
import { formatDateOnly } from '@/lib/dateOnly';
import { daysThatNeedAPerson, differenceLabel, registerDifference, sourceLabel, type PosSalesDay } from '@/lib/salesPostingUi';
import { formatCurrency } from '@/lib/utils';

interface DaysTabProps {
  days: PosSalesDay[];
  canEdit: boolean;
  isApproving: boolean;
  onApprove: (day: PosSalesDay) => void;
  onOpenAccounts: () => void;
  onOpenSources: () => void;
  onAcceptSales: (day: PosSalesDay) => void;
}

const showDate = (date: string) => formatDateOnly(date, 'MMM d, yyyy');
const dayKey = (day: PosSalesDay) => `${day.sale_date}:${day.pos_source}`;

function waitingTitle(count: number): string {
  if (count === 1) return '1 day needs you';
  return count < WAITING_DAYS_LIMIT ? `${count} days need you` : `${count} or more days need you`;
}

export function DaysTab({ days, canEdit, isApproving, onApprove, onOpenAccounts, onOpenSources, onAcceptSales }: Readonly<DaysTabProps>) {
  const [dayToApprove, setDayToApprove] = useState<PosSalesDay | null>(null);
  const waiting = useMemo(() => daysThatNeedAPerson(days), [days]);
  const newestFirst = useMemo(() => [...days].sort((a, b) => b.sale_date.localeCompare(a.sale_date)), [days]);

  if (days.length === 0) {
    return (
      <div className="rounded-xl border border-border/40 bg-muted/30 p-8 text-center">
        <p className="text-[14px] font-medium text-foreground">No day has an entry yet.</p>
        <p className="text-[13px] text-muted-foreground mt-1">
          Complete days post automatically in the morning. You can also press Post now.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {waiting.length > 0 && (
        <section aria-labelledby="waiting-days" className="space-y-2">
          <h2 id="waiting-days" className="text-[17px] font-semibold text-foreground">
            {waitingTitle(waiting.length)}
          </h2>
          <ul className="space-y-2">
            {waiting.map((day) => (
              <li
                key={dayKey(day)}
                className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-xl border border-border/40 bg-background"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[14px] font-medium text-foreground">{showDate(day.sale_date)}</span>
                    <span className="text-[13px] text-muted-foreground">{sourceLabel(day.pos_source)}</span>
                    <StatusBadge status={day.status} />
                  </div>
                  <p className="text-[13px] text-muted-foreground mt-1 break-words">
                    {day.status === 'waiting_difference' ? differenceLabel(day.difference) : day.message}
                    {day.journal_entry_id && '. The earlier entry of this day is still in your books.'}
                  </p>
                </div>
                {day.status === 'waiting_difference' && canEdit && (
                  <Button
                    variant="outline"
                    className="h-9 px-4 rounded-lg text-[13px] font-medium shrink-0"
                    onClick={() => setDayToApprove(day)}
                    disabled={isApproving}
                    aria-label={`Accept the difference of ${showDate(day.sale_date)}, ${sourceLabel(day.pos_source)}`}
                  >
                    Accept difference
                  </Button>
                )}
                {day.status === 'waiting_acceptance' && canEdit && (
                  <div className="flex gap-2 shrink-0">
                    <Button asChild variant="ghost" className="h-9 px-4 rounded-lg text-[13px] font-medium">
                      <Link to="/pos-sales">Read the sales</Link>
                    </Button>
                    <Button
                      variant="outline"
                      className="h-9 px-4 rounded-lg text-[13px] font-medium"
                      onClick={() => onAcceptSales(day)}
                      disabled={isApproving}
                      aria-label={`Accept the added sales of ${showDate(day.sale_date)}, ${sourceLabel(day.pos_source)}`}
                    >
                      Accept sales
                    </Button>
                  </div>
                )}
                {day.status === 'waiting_source' && (
                  <Button
                    variant="outline"
                    className="h-9 px-4 rounded-lg text-[13px] font-medium shrink-0"
                    onClick={onOpenSources}
                  >
                    Choose the register
                  </Button>
                )}
                {day.status === 'waiting_setup' && (
                  <Button
                    variant="outline"
                    className="h-9 px-4 rounded-lg text-[13px] font-medium shrink-0"
                    onClick={onOpenAccounts}
                  >
                    Choose accounts
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section aria-labelledby="all-days" className="space-y-2">
        <h2 id="all-days" className="text-[17px] font-semibold text-foreground">Latest days</h2>
        <div className="rounded-xl border border-border/40 overflow-x-auto">
          <table className="w-full text-left">
            <thead className="bg-muted/50">
              <tr className="text-[12px] font-medium text-muted-foreground uppercase tracking-wider">
                <th scope="col" className="px-4 py-2 font-medium">Day</th>
                <th scope="col" className="px-4 py-2 font-medium">Register</th>
                <th scope="col" className="px-4 py-2 font-medium">Status</th>
                <th scope="col" className="px-4 py-2 font-medium">Payments</th>
                <th scope="col" className="px-4 py-2 font-medium text-right">Our total</th>
                <th scope="col" className="px-4 py-2 font-medium text-right">Register total</th>
              </tr>
            </thead>
            <tbody>
              {newestFirst.map((day) => (
                <tr key={dayKey(day)} className="border-t border-border/40 text-[14px] text-foreground">
                  <td className="px-4 py-2 whitespace-nowrap">{showDate(day.sale_date)}</td>
                  <td className="px-4 py-2">{sourceLabel(day.pos_source)}</td>
                  <td className="px-4 py-2"><StatusBadge status={day.status} /></td>
                  <td className="px-4 py-2 text-[13px] text-muted-foreground">{differenceLabel(day.difference)}</td>
                  <td className="px-4 py-2 text-right whitespace-nowrap">
                    {day.our_total === null ? '—' : formatCurrency(day.our_total)}
                  </td>
                  <td className="px-4 py-2 text-right whitespace-nowrap">
                    {day.register_total === null ? '—' : formatCurrency(day.register_total)}
                    {Boolean(registerDifference(day)) && (
                      <span className="block text-[13px] text-destructive">
                        {formatCurrency(registerDifference(day) ?? 0)} different
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <AlertDialog open={dayToApprove !== null} onOpenChange={(open) => !open && setDayToApprove(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Accept this difference?</AlertDialogTitle>
            <AlertDialogDescription>
              {dayToApprove && `${showDate(dayToApprove.sale_date)}: ${differenceLabel(dayToApprove.difference)}. `}
              The day posts, and the difference goes to your cash over and short account. It does not change your sales.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => dayToApprove && onApprove(dayToApprove)}>Accept and post</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
