import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';

import { CalendarCheck, CalendarClock, ChevronDown, ChevronRight } from 'lucide-react';

import { AmortizationDialog } from '@/components/assets/AmortizationDialog';
import { LedgerDialog, TextField } from '@/components/assets/LedgerFormParts';
import { UndoEntryDialog } from '@/components/assets/UndoEntryDialog';
import { useLedgerAccountOptions } from '@/hooks/useLedgerAccountOptions';
import { SCHEDULE_LABELS, useMonthItems, useMonthlyEntries, useUndoMonthlyEntry } from '@/hooks/useMonthlyEntries';
import { currentMonthInput, formatMonth } from '@/lib/monthlyEntries';
import { formatAssetCurrency } from '@/types/assets';
import type { AmortizationSchedule, MonthlyRunInput, MonthSummary, ScheduleKind } from '@/hooks/useMonthlyEntries';

const KINDS = Object.keys(SCHEDULE_LABELS) as ScheduleKind[];

interface ClosedMonthDialogProps {
  group: MonthSummary;
  onOpenChange: (open: boolean) => void;
  onPost: (run: MonthlyRunInput) => Promise<unknown>;
  isSaving: boolean;
}

/** The user decides the date. The code never moves a closed month. */
function ClosedMonthDialog({ group, onOpenChange, onPost, isSaving }: Readonly<ClosedMonthDialogProps>) {
  const [date, setDate] = useState('');
  const month = formatMonth(group.entry_month);
  return (
    <LedgerDialog
      open onOpenChange={onOpenChange} icon={CalendarCheck} title={`${month} is closed`}
      description={`${group.closed_count} ${group.closed_count === 1 ? 'item has' : 'items have'} no entry`}
      submitLabel="Post on this date" canSubmit={date !== ''} isSaving={isSaving}
      onSubmit={async () => {
        try {
          await onPost({ month: group.entry_month, entryDate: date });
          onOpenChange(false);
        } catch {
          // The mutation shows the message.
        }
      }}
    >
      <p className="text-[13px] text-muted-foreground">
        Select a date in an open month. The cost of {month} then shows in that month. To keep it in {month}, open the month again.
      </p>
      <TextField id="closed-month-date" label="Entry date" type="date" value={date} onChange={setDate} />
    </LedgerDialog>
  );
}

function MonthItems({ restaurantId, month }: Readonly<{ restaurantId: string; month: string }>) {
  const { data = [], isLoading, error } = useMonthItems(restaurantId, month);
  if (isLoading) return <div className="border-t border-border/40 p-4"><Skeleton className="h-10 w-full" /></div>;
  if (error) return <p role="alert" className="border-t border-border/40 p-4 text-[13px] text-destructive">The items did not load. {error.message}</p>;
  return (
    <ul className="divide-y divide-border/40 border-t border-border/40">
      {data.map((row) => (
        <li key={row.item_id} className="flex items-center justify-between gap-3 px-4 py-2.5 text-[13px]">
          <span className="min-w-0 truncate">{row.item_name}</span>
          <span className="flex items-center gap-3 text-muted-foreground">
            <span>{row.message ?? 'Ready to post'}</span>
            <span className="tabular-nums text-foreground">{formatAssetCurrency(row.amount)}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

interface MonthlyEntriesPanelProps {
  restaurantId: string;
  canEdit: boolean;
}

export function MonthlyEntriesPanel({ restaurantId, canEdit }: Readonly<MonthlyEntriesPanelProps>) {
  const { months, schedules, autoFromMonth, isLoading, error, runMonth, saveSchedule, stopSchedule, setAuto } =
    useMonthlyEntries(restaurantId);
  const options = useLedgerAccountOptions(restaurantId);
  const { accounts, accountForRole } = options;
  const undoMonth = useUndoMonthlyEntry();
  const [toUndo, setToUndo] = useState<AmortizationSchedule | null>(null);
  const [newKind, setNewKind] = useState<ScheduleKind | null>(null);
  const [closedGroup, setClosedGroup] = useState<MonthSummary | null>(null);
  const [openMonth, setOpenMonth] = useState<string | null>(null);
  const [firstMonth, setFirstMonth] = useState(currentMonthInput());

  if (isLoading) return <div className="space-y-3"><Skeleton className="h-20 w-full" /><Skeleton className="h-20 w-full" /></div>;
  const loadError = error ?? options.error;
  if (loadError) return <p role="alert" className="text-[14px] text-destructive">The monthly entries did not load. {loadError.message}</p>;

  const isAmortization = newKind !== null && newKind !== 'landlord_allowance';

  return (
    <div className="space-y-6">
      <section className="rounded-xl border border-border/40 bg-muted/30 p-4 space-y-3">
        <div className="flex items-center justify-between gap-4">
          <div>
            <Label htmlFor="auto-monthly" className="text-[14px] font-medium text-foreground">Post each month automatically</Label>
            <p className="text-[13px] text-muted-foreground">
              {autoFromMonth
                ? `On, from ${formatMonth(autoFromMonth)}. A month posts after it ends. A closed month waits for you.`
                : 'Off. Select the first month, then turn this on.'}
            </p>
          </div>
          <Switch
            id="auto-monthly" className="data-[state=checked]:bg-foreground" checked={autoFromMonth !== null}
            disabled={!canEdit || setAuto.isPending || (autoFromMonth === null && firstMonth === '')}
            onCheckedChange={(on) => setAuto.mutate(on ? `${firstMonth}-01` : null)}
          />
        </div>
        {!autoFromMonth && canEdit && (
          <div className="max-w-[200px]">
            <TextField id="auto-first-month" label="First month" type="month" value={firstMonth} onChange={setFirstMonth} />
          </div>
        )}
      </section>

      <section className="space-y-3" aria-label="Months to post">
        <h2 className="text-[17px] font-semibold text-foreground">Months to post</h2>
        {months.length === 0 ? (
          <p className="rounded-xl border border-dashed border-border/40 p-6 text-center text-[14px] text-muted-foreground">
            No month waits. After you add equipment or a schedule, each finished month shows here with its part of the cost.
          </p>
        ) : (
          <ul className="space-y-2">
            {months.map((group) => {
              const month = formatMonth(group.entry_month);
              const isOpen = openMonth === group.entry_month;
              return (
                <li key={group.entry_month} className="rounded-xl border border-border/40 bg-background">
                  <div className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
                    <button
                      type="button" className="flex items-center gap-2 text-left" aria-expanded={isOpen}
                      onClick={() => setOpenMonth(isOpen ? null : group.entry_month)}
                    >
                      {isOpen ? <ChevronDown className="h-4 w-4" aria-hidden="true" /> : <ChevronRight className="h-4 w-4" aria-hidden="true" />}
                      <span className="text-[14px] font-medium text-foreground">{month}</span>
                      <span className="text-[13px] text-muted-foreground">
                        {group.item_count} {group.item_count === 1 ? 'item' : 'items'}, {formatAssetCurrency(group.total_amount)}
                      </span>
                      {group.closed_count > 0 && <span className="text-[11px] px-1.5 py-0.5 rounded-md bg-muted">Closed</span>}
                      {group.not_ready_count > 0 && <span className="text-[11px] px-1.5 py-0.5 rounded-md bg-muted">{group.not_ready_count} not ready</span>}
                    </button>
                    {canEdit && (
                      <div className="flex gap-2">
                        {group.due_count > 0 && (
                          <Button variant="outline" size="sm" disabled={runMonth.isPending} aria-label={`Post ${month}`} onClick={() => runMonth.mutate({ month: group.entry_month })}>
                            Post
                          </Button>
                        )}
                        {group.closed_count > 0 && (
                          <Button variant="outline" size="sm" aria-label={`Select a date for ${month}`} onClick={() => setClosedGroup(group)}>
                            Select a date
                          </Button>
                        )}
                      </div>
                    )}
                  </div>
                  {isOpen && <MonthItems restaurantId={restaurantId} month={group.entry_month} />}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="space-y-3" aria-label="Schedules">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-[17px] font-semibold text-foreground">Schedules</h2>
            <p className="text-[13px] text-muted-foreground">Costs and allowances that spread over many months.</p>
          </div>
          {canEdit && (
            <div className="flex flex-wrap gap-2">
              {KINDS.map((kind) => (
                <Button
                  key={kind} variant="outline" size="sm" aria-label={`Add schedule: ${SCHEDULE_LABELS[kind]}`}
                  disabled={options.isLoading} onClick={() => setNewKind(kind)}
                >
                  {SCHEDULE_LABELS[kind]}
                </Button>
              ))}
            </div>
          )}
        </div>
        {schedules.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border/40 p-6 text-center">
            <CalendarClock className="mx-auto mb-2 h-8 w-8 text-muted-foreground" aria-hidden="true" />
            <p className="text-[14px] font-medium text-foreground">No schedule yet</p>
            <p className="text-[13px] text-muted-foreground">
              Add one for a fee or an allowance that covers many months, for example a franchise fee for 10 years.
            </p>
          </div>
        ) : (
          <ul className="space-y-2">
            {schedules.map((s) => {
              const isDone = s.remaining_amount <= 0;
              return (
                <li key={s.schedule_id} className="flex flex-col gap-2 rounded-xl border border-border/40 p-4 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <p className="text-[14px] font-medium text-foreground">{s.name}</p>
                    <p className="text-[13px] text-muted-foreground">
                      {SCHEDULE_LABELS[s.kind as ScheduleKind]}. {s.posted_months} of {s.months} months from {formatMonth(s.start_month)}
                      {s.last_month ? `. Stopped after ${formatMonth(s.last_month)}` : ''}
                    </p>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="text-[13px] tabular-nums">{formatAssetCurrency(s.remaining_amount)} left of {formatAssetCurrency(s.total_amount)}</span>
                    {canEdit && s.last_posted_month && (
                      <Button variant="ghost" size="sm" aria-label={`Undo the last month of ${s.name}`} onClick={() => setToUndo(s)}>
                        Undo {formatMonth(s.last_posted_month)}
                      </Button>
                    )}
                    {canEdit && !isDone && !s.last_month && (
                      <Button
                        variant="ghost" size="sm" className="text-destructive hover:text-destructive/80" aria-label={`Stop ${s.name}`}
                        disabled={stopSchedule.isPending}
                        onClick={() => stopSchedule.mutate({ scheduleId: s.schedule_id, lastMonth: `${currentMonthInput()}-01` })}
                      >
                        Stop after this month
                      </Button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {newKind && (
        <AmortizationDialog
          open onOpenChange={(open) => !open && setNewKind(null)} kind={newKind} accounts={accounts}
          defaultDebitAccountId={isAmortization ? accountForRole('amortization_expense') : undefined}
          defaultCreditAccountId={isAmortization ? accountForRole('accumulated_amortization') : undefined}
          onSave={saveSchedule.mutateAsync} isSaving={saveSchedule.isPending}
        />
      )}
      {toUndo && (
        <UndoEntryDialog
          onOpenChange={(open) => !open && setToUndo(null)} item={`${toUndo.name}, ${formatMonth(toUndo.last_posted_month)}`}
          isSaving={undoMonth.isPending}
          onUndo={(reversalDate) => undoMonth.mutateAsync({
            itemType: 'schedule', itemId: toUndo.schedule_id, month: toUndo.last_posted_month, reversalDate,
          })}
        />
      )}
      {closedGroup && (
        <ClosedMonthDialog
          group={closedGroup} onOpenChange={(open) => !open && setClosedGroup(null)}
          onPost={runMonth.mutateAsync} isSaving={runMonth.isPending}
        />
      )}
    </div>
  );
}
