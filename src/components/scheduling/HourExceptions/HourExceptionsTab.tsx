import { useCallback, useMemo, useRef, useState, type MouseEvent } from 'react';

import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';

import { Pencil, Plus, Store, Trash2 } from 'lucide-react';

import { useHourExceptions } from '@/hooks/useHourExceptions';
import { useRestaurantClock } from '@/hooks/useRestaurantClock';

import type { HourException, HourExceptionKind } from '@/lib/hourExceptions';
import { describeHourException, hourExceptionToneClass } from '@/lib/hourExceptions';
import { formatDateOnly } from '@/lib/dateOnly';
import { cn } from '@/lib/utils';

import { DeleteHourExceptionDialog } from './DeleteHourExceptionDialog';
import { HourExceptionDialog } from './HourExceptionDialog';

const KIND_BADGE_TEXT: Record<HourExceptionKind, string> = {
  closed: 'Closed',
  early_close: 'Closes early',
  late_open: 'Opens late',
};

const PRIMARY_BUTTON =
  'h-9 px-4 rounded-lg bg-foreground text-background hover:bg-foreground/90 text-[13px] font-medium';

export interface HourExceptionsTabProps {
  restaurantId: string;
  /** True when the user has `edit:scheduling`. RLS stays the real gate. */
  canManage: boolean;
}

export function HourExceptionsTab({ restaurantId, canManage }: Readonly<HourExceptionsTabProps>) {
  const { today } = useRestaurantClock();
  const { exceptions, loading, error, refetch } = useHourExceptions(restaurantId);
  const [showPast, setShowPast] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<HourException | null>(null);
  const [deleting, setDeleting] = useState<HourException | null>(null);
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  // The button that opened a dialog. The dialogs have no Radix trigger, so focus returns here by hand.
  const openerRef = useRef<HTMLElement | null>(null);

  const visible = useMemo(
    () => (showPast ? exceptions : exceptions.filter((ex) => ex.exception_date >= today)),
    [exceptions, showPast, today],
  );

  // Use the clicked button, not document.activeElement. Safari on macOS does not focus a button on click.
  const openAdd = useCallback((event: MouseEvent<HTMLElement>) => {
    openerRef.current = event.currentTarget;
    setEditing(null);
    setDialogOpen(true);
  }, []);

  const openEdit = useCallback((ex: HourException, event: MouseEvent<HTMLElement>) => {
    openerRef.current = event.currentTarget;
    setEditing(ex);
    setDialogOpen(true);
  }, []);

  const focusAfterDelete = useCallback(() => {
    (addButtonRef.current ?? headingRef.current)?.focus();
  }, []);

  const restoreFocus = useCallback(
    (event: Event) => {
      event.preventDefault();
      const opener = openerRef.current;
      openerRef.current = null;
      // The empty-state Add button is gone after the first add. Then use the fallback.
      if (opener?.isConnected) opener.focus();
      else focusAfterDelete();
    },
    [focusAfterDelete],
  );

  const openDelete = useCallback((ex: HourException, event: MouseEvent<HTMLElement>) => {
    openerRef.current = event.currentTarget;
    setDeleting(ex);
  }, []);

  const addButton = (withRef: boolean) => (
    <Button
      ref={withRef ? addButtonRef : undefined}
      onClick={openAdd}
      className={PRIMARY_BUTTON}
    >
      <Plus className="h-4 w-4 mr-1.5" aria-hidden="true" />
      Add exception
    </Button>
  );

  let body: React.ReactNode;
  if (loading) {
    body = (
      <div data-testid="hour-exceptions-loading" className="space-y-2">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-[72px] w-full rounded-xl" />
        ))}
      </div>
    );
  } else if (error) {
    body = (
      <div className="flex items-center justify-between gap-3 p-4 rounded-xl border border-border/40 bg-muted/30">
        <p className="text-[13px] text-muted-foreground">The hour exceptions did not load.</p>
        <Button
          variant="outline"
          onClick={() => refetch()}
          className="h-9 px-4 rounded-lg text-[13px] font-medium"
        >
          Retry
        </Button>
      </div>
    );
  } else if (visible.length === 0) {
    body = (
      <div className="flex flex-col items-center gap-3 p-8 rounded-xl border border-border/40 bg-muted/30 text-center">
        <Store className="h-6 w-6 text-muted-foreground" aria-hidden="true" />
        <p className="text-[14px] font-medium text-foreground">
          {showPast ? 'No hour exceptions' : 'No upcoming hour exceptions'}
        </p>
        <p className="text-[13px] text-muted-foreground">
          The restaurant keeps its normal hours on every day.
        </p>
        {canManage && addButton(false)}
      </div>
    );
  } else {
    body = (
      <ul className="space-y-2">
        {visible.map((ex) => {
          const shortDate = formatDateOnly(ex.exception_date, 'EEE, MMM d');
          return (
            <li
              key={ex.id}
              className="group flex items-center justify-between gap-3 rounded-xl border border-border/40 bg-background hover:border-border transition-colors p-4"
            >
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[14px] font-medium text-foreground">
                    {formatDateOnly(ex.exception_date, 'EEE, MMM d, yyyy')}
                  </span>
                  <span className={cn('text-[11px] px-1.5 py-0.5 rounded-md', hourExceptionToneClass(ex.kind))}>
                    {KIND_BADGE_TEXT[ex.kind]}
                  </span>
                </div>
                {ex.kind !== 'closed' && (
                  <p className="text-[13px] text-muted-foreground">{describeHourException(ex)}</p>
                )}
                {ex.label && <p className="text-[13px] text-muted-foreground truncate">{ex.label}</p>}
              </div>
              {canManage && (
                <div className="flex items-center gap-1 shrink-0 transition-opacity sm:opacity-0 sm:group-hover:opacity-100 focus-within:opacity-100">
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={`Edit ${shortDate}`}
                    onClick={(event) => openEdit(ex, event)}
                    className="h-8 w-8 rounded-lg text-muted-foreground hover:text-foreground"
                  >
                    <Pencil className="h-4 w-4" aria-hidden="true" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={`Delete ${shortDate}`}
                    onClick={(event) => openDelete(ex, event)}
                    className="h-8 w-8 rounded-lg text-destructive hover:text-destructive/80"
                  >
                    <Trash2 className="h-4 w-4" aria-hidden="true" />
                  </Button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2
            ref={headingRef}
            tabIndex={-1}
            className="text-[17px] font-semibold text-foreground outline-none"
          >
            Hours
          </h2>
          <p className="text-[13px] text-muted-foreground">
            Days that the restaurant closes, opens late, or closes early.
          </p>
        </div>
        {canManage && addButton(true)}
      </div>

      <div className="flex items-center gap-2">
        <Switch
          id="hour-exceptions-show-past"
          checked={showPast}
          onCheckedChange={setShowPast}
          className="data-[state=checked]:bg-foreground"
        />
        <Label htmlFor="hour-exceptions-show-past" className="text-[13px] text-muted-foreground">
          Show past
        </Label>
      </div>

      {body}

      {canManage && (
        <>
          <HourExceptionDialog
            open={dialogOpen}
            onOpenChange={setDialogOpen}
            restaurantId={restaurantId}
            exception={editing}
            defaultDate={today}
            onCloseAutoFocus={restoreFocus}
          />
          <DeleteHourExceptionDialog
            open={deleting !== null}
            onOpenChange={(open) => {
              if (!open) setDeleting(null);
            }}
            restaurantId={restaurantId}
            exception={deleting}
            onDeleted={focusAfterDelete}
            onCloseAutoFocus={restoreFocus}
          />
        </>
      )}
    </div>
  );
}
