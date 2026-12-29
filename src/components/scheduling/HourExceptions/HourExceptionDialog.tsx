import { useEffect, useMemo, useRef, useState } from 'react';

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

import { Store } from 'lucide-react';

import { useHourExceptionMutations } from '@/hooks/useHourExceptions';

import type { HourException, HourExceptionForm, HourExceptionFormErrors, HourExceptionKind } from '@/lib/hourExceptions';
import {
  HOUR_EXCEPTION_LABEL_MAX,
  kindNeedsTime,
  toTimeInputValue,
  validateHourExceptionForm,
} from '@/lib/hourExceptions';

const LABEL_CLASS = 'text-[12px] font-medium text-muted-foreground uppercase tracking-wider';
const INPUT_CLASS =
  'h-10 text-[14px] bg-muted/30 border-border/40 rounded-lg focus-visible:ring-1 focus-visible:ring-border';

const KIND_OPTIONS: ReadonlyArray<{ value: HourExceptionKind; label: string }> = [
  { value: 'closed', label: 'Closed all day' },
  { value: 'early_close', label: 'Closes early' },
  { value: 'late_open', label: 'Opens late' },
];

type Field = keyof HourExceptionFormErrors;

export interface HourExceptionDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  restaurantId: string;
  /** The row to edit. Null opens the dialog to add a new exception. */
  exception: HourException | null;
  /** Restaurant-local today (`YYYY-MM-DD`). The default date for a new exception. */
  defaultDate: string;
  /** Called when the dialog closes, to move focus back to the opener. */
  onCloseAutoFocus?: (event: Event) => void;
}

function initialForm(exception: HourException | null, defaultDate: string): HourExceptionForm {
  if (!exception) return { date: defaultDate, kind: 'closed', time: '', label: '' };
  let time = '';
  if (kindNeedsTime(exception.kind)) {
    time = toTimeInputValue(
      exception.kind === 'early_close' ? exception.close_time : exception.open_time,
    );
  }
  return {
    date: exception.exception_date,
    kind: exception.kind,
    time,
    label: exception.label ?? '',
  };
}

export function HourExceptionDialog({
  open,
  onOpenChange,
  restaurantId,
  exception,
  defaultDate,
  onCloseAutoFocus,
}: Readonly<HourExceptionDialogProps>) {
  const { create, update } = useHourExceptionMutations(restaurantId);
  const [form, setForm] = useState<HourExceptionForm>(() => initialForm(exception, defaultDate));
  const [touched, setTouched] = useState<Partial<Record<Field, boolean>>>({});
  // A double-click submits twice before `isPending` re-renders. This ref
  // blocks the second submit until the first mutation settles.
  const submittingRef = useRef(false);
  // Read the default date through a ref. A clock change at midnight must not reset an open draft.
  const defaultDateRef = useRef(defaultDate);
  defaultDateRef.current = defaultDate;

  // Reset the form each time the dialog opens or the target row changes.
  useEffect(() => {
    if (open) {
      setForm(initialForm(exception, defaultDateRef.current));
      setTouched({});
      submittingRef.current = false;
    }
  }, [open, exception]);

  const errors = useMemo(() => validateHourExceptionForm(form), [form]);
  const isValid = Object.keys(errors).length === 0;
  const isEdit = exception !== null;
  const pending = isEdit ? update.isPending : create.isPending;
  const needsTime = kindNeedsTime(form.kind);
  const timeLabel = form.kind === 'early_close' ? 'Close time' : 'Open time';

  const change = (field: Field, value: string) => {
    setForm((prev) => ({ ...prev, [field]: value }));
    setTouched((prev) => ({ ...prev, [field]: true }));
  };

  // Keep the dialog open while a save is pending. The save result then always belongs to this session.
  const handleOpenChange = (next: boolean) => {
    if (!next && (pending || submittingRef.current)) return;
    onOpenChange(next);
  };

  const errorFor = (field: Field) => (touched[field] ? errors[field] : undefined);

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!isValid || pending || submittingRef.current) return;
    submittingRef.current = true;
    const options = {
      onSuccess: () => onOpenChange(false),
      onSettled: () => {
        submittingRef.current = false;
      },
    };
    if (exception) {
      update.mutate({ id: exception.id, form }, options);
    } else {
      create.mutate(form, options);
    }
  };

  const dateError = errorFor('date');
  const timeError = errorFor('time');
  const labelError = errorFor('label');

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        className="max-w-lg max-h-[80vh] overflow-y-auto p-0 gap-0 border-border/40"
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <DialogHeader className="px-6 pt-6 pb-4 border-b border-border/40">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-xl bg-muted/50 flex items-center justify-center">
              <Store className="h-5 w-5 text-foreground" aria-hidden="true" />
            </div>
            <div>
              <DialogTitle className="text-[17px] font-semibold text-foreground">
                {isEdit ? 'Edit exception' : 'Add exception'}
              </DialogTitle>
              <DialogDescription className="text-[13px] text-muted-foreground mt-0.5">
                Set a day that the restaurant closes, opens late, or closes early.
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        <form onSubmit={handleSubmit} noValidate>
          <div className="px-6 py-5 space-y-5">
            <div className="space-y-2">
              <Label htmlFor="hour-exception-date" className={LABEL_CLASS}>
                Date
              </Label>
              <Input
                id="hour-exception-date"
                type="date"
                value={form.date}
                onChange={(e) => change('date', e.target.value)}
                aria-invalid={dateError ? true : undefined}
                aria-describedby={dateError ? 'hour-exception-date-error' : undefined}
                className={INPUT_CLASS}
              />
              {dateError && (
                <p id="hour-exception-date-error" className="text-[13px] text-destructive">
                  {dateError}
                </p>
              )}
            </div>

            <div className="space-y-2">
              <Label htmlFor="hour-exception-kind" className={LABEL_CLASS}>
                Kind
              </Label>
              <Select
                value={form.kind}
                onValueChange={(value) =>
                  setForm((prev) => ({ ...prev, kind: value as HourExceptionKind }))
                }
              >
                <SelectTrigger
                  id="hour-exception-kind"
                  className="h-10 text-[14px] bg-muted/30 border-border/40 rounded-lg"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {KIND_OPTIONS.map((option) => (
                    <SelectItem key={option.value} value={option.value}>
                      {option.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {needsTime && (
              <div className="space-y-2">
                <Label htmlFor="hour-exception-time" className={LABEL_CLASS}>
                  {timeLabel}
                </Label>
                <Input
                  id="hour-exception-time"
                  type="time"
                  value={form.time}
                  onChange={(e) => change('time', e.target.value)}
                  aria-invalid={timeError ? true : undefined}
                  aria-describedby={timeError ? 'hour-exception-time-error' : undefined}
                  className={INPUT_CLASS}
                />
                {timeError && (
                  <p id="hour-exception-time-error" className="text-[13px] text-destructive">
                    {timeError}
                  </p>
                )}
              </div>
            )}

            <div className="space-y-2">
              <Label htmlFor="hour-exception-label" className={LABEL_CLASS}>
                Label (optional)
              </Label>
              <Input
                id="hour-exception-label"
                value={form.label}
                maxLength={HOUR_EXCEPTION_LABEL_MAX}
                placeholder="Christmas"
                onChange={(e) => change('label', e.target.value)}
                aria-invalid={labelError ? true : undefined}
                aria-describedby={labelError ? 'hour-exception-label-error' : undefined}
                className={INPUT_CLASS}
              />
              {labelError && (
                <p id="hour-exception-label-error" className="text-[13px] text-destructive">
                  {labelError}
                </p>
              )}
            </div>
          </div>

          <DialogFooter className="px-6 py-4 border-t border-border/40 gap-2">
            <Button
              type="button"
              variant="ghost"
              onClick={() => handleOpenChange(false)}
              disabled={pending}
              className="h-9 px-4 rounded-lg text-[13px] font-medium text-muted-foreground hover:text-foreground"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={!isValid || pending}
              className="h-9 px-4 rounded-lg bg-foreground text-background hover:bg-foreground/90 text-[13px] font-medium"
            >
              {pending ? 'Saving…' : 'Save'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
