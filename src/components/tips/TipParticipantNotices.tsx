import { useEffect, useId, useRef, useState } from 'react';

import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';

import { Undo2, UserMinus, UserPlus, Users } from 'lucide-react';

import { MAX_EXCLUSION_REASON_LENGTH as MAX_REASON_LENGTH } from '@/hooks/useTipSplits';

import type { MissingTipParticipant } from '@/utils/tipParticipants';
import { autoAddedBannerText } from '@/utils/tipParticipantText';


const labelClass = 'text-[12px] font-medium text-muted-foreground uppercase tracking-wider';
const textareaClass =
  'text-[14px] bg-muted/30 border-border/40 rounded-lg focus-visible:ring-1 focus-visible:ring-border';

export function TipAutoAddedBanner({ names }: Readonly<{ names: string[] }>) {
  if (names.length === 0) return null;
  return (
    <Alert role="status" className="bg-muted/30 border-border/40">
      <Users className="h-4 w-4" />
      <AlertDescription className="text-[13px] text-foreground">{autoAddedBannerText(names)}</AlertDescription>
    </Alert>
  );
}

/** The saved exclusions did not load. A save waits until they load. */
export function TipExclusionsErrorAlert({ onRetry }: Readonly<{ onRetry: () => void }>) {
  return (
    <Alert variant="destructive">
      <AlertDescription className="text-[13px]">
        Could not load who was left out of this split. You cannot save until they load.
      </AlertDescription>
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={onRetry}
        className="mt-2 h-8 px-3 rounded-lg text-[13px] font-medium"
      >
        Try again
      </Button>
    </Alert>
  );
}

/**
 * The people left out of this split with a reason, each with a "Put back"
 * button. It shows for each share method, so a person left out in a 'By
 * role' or 'Manual' split can come back without a change to 'Hours worked'.
 */
export function TipLeftOutList({
  people,
  onPutBack,
}: Readonly<{
  people: Array<{ id: string; name: string; reason: string }>;
  onPutBack: (id: string) => void;
}>) {
  if (people.length === 0) return null;
  return (
    <section
      aria-labelledby="tip-left-out-title"
      className="rounded-xl border border-border/40 bg-muted/30 overflow-hidden"
    >
      <div className="px-4 py-3 border-b border-border/40 bg-muted/50">
        <h3 id="tip-left-out-title" className="text-[13px] font-semibold text-foreground">
          Left out of this split
        </h3>
      </div>
      <ul className="divide-y divide-border/40">
        {people.map((person) => (
          <li key={person.id} className="flex items-center justify-between gap-3 px-4 py-2.5">
            <div className="min-w-0">
              <p className="text-[14px] font-medium text-foreground truncate">{person.name}</p>
              <p className="text-[13px] text-muted-foreground truncate">{person.reason}</p>
            </div>
            <Button
              type="button"
              variant="ghost"
              onClick={() => onPutBack(person.id)}
              aria-label={`Put ${person.name} back in tips`}
              className="h-9 px-4 rounded-lg text-[13px] font-medium text-muted-foreground hover:text-foreground shrink-0"
            >
              <Undo2 className="h-4 w-4 mr-1.5" />
              Put back
            </Button>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function NewlyAddedBadge() {
  return (
    <span className="text-[11px] px-1.5 py-0.5 rounded-md bg-muted text-muted-foreground shrink-0">
      New - added automatically
    </span>
  );
}

/**
 * Asks why an eligible employee with hours is left out of this split.
 * One instance per page. Cancel keeps the employee in the split.
 */
export function TipExclusionReasonDialog({
  employeeName,
  onCancel,
  onConfirm,
}: Readonly<{
  employeeName: string | null;
  onCancel: () => void;
  onConfirm: (reason: string) => void;
}>) {
  const [reason, setReason] = useState('');
  const fieldId = useId();

  useEffect(() => {
    if (employeeName) setReason('');
  }, [employeeName]);

  const trimmed = reason.trim();

  return (
    <Dialog open={employeeName !== null} onOpenChange={(open) => !open && onCancel()}>
      <DialogContent className="max-w-md p-0 gap-0 border-border/40">
        <DialogHeader className="px-6 pt-6 pb-4 border-b border-border/40">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-xl bg-muted/50 flex items-center justify-center">
              <UserMinus className="h-5 w-5 text-foreground" />
            </div>
            <div>
              <DialogTitle className="text-[17px] font-semibold text-foreground">
                Leave {employeeName} out of tips?
              </DialogTitle>
              <DialogDescription className="text-[13px] text-muted-foreground mt-0.5">
                {employeeName} has hours for this day. Give a reason. It is saved with the split.
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>
        <form
          className="px-6 py-5 space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (trimmed) onConfirm(trimmed);
          }}
        >
          <Label htmlFor={fieldId} className={labelClass}>
            Reason
          </Label>
          <Textarea
            id={fieldId}
            value={reason}
            maxLength={MAX_REASON_LENGTH}
            onChange={(e) => setReason(e.target.value)}
            placeholder="For example: trainee shift, not tipped"
            className={textareaClass}
          />
          <DialogFooter className="pt-3">
            <Button
              type="button"
              variant="ghost"
              onClick={onCancel}
              className="h-9 px-4 rounded-lg text-[13px] font-medium text-muted-foreground hover:text-foreground"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={!trimmed}
              className="h-9 px-4 rounded-lg bg-foreground text-background hover:bg-foreground/90 text-[13px] font-medium"
            >
              Leave out
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Stops a save that leaves out eligible employees with hours and no reason.
 * "Add them" puts them back in the split, so the shares are calculated
 * again. "Exclude anyway" needs one reason for all of them.
 */
export function MissingTipParticipantsDialog({
  missing,
  onAddThem,
  onExcludeAnyway,
  onCancel,
}: Readonly<{
  missing: MissingTipParticipant[] | null;
  onAddThem: () => void;
  onExcludeAnyway: (reason: string) => void;
  onCancel: () => void;
}>) {
  const [reason, setReason] = useState('');
  const fieldId = useId();
  const addRef = useRef<HTMLButtonElement>(null);
  const open = missing !== null && missing.length > 0;

  useEffect(() => {
    if (open) setReason('');
  }, [open]);

  const trimmed = reason.trim();

  return (
    <AlertDialog open={open} onOpenChange={(next) => !next && onCancel()}>
      <AlertDialogContent
        className="max-w-lg max-h-[80vh] overflow-y-auto border-border/40"
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          addRef.current?.focus();
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle className="text-[17px] font-semibold text-foreground">
            {missing?.length === 1 ? '1 person worked and gets no tips' : `${missing?.length ?? 0} people worked and get no tips`}
          </AlertDialogTitle>
          <AlertDialogDescription className="text-[13px] text-muted-foreground">
            These people can share in tips and have hours for this day. Add them, or give a reason to leave them out.
          </AlertDialogDescription>
        </AlertDialogHeader>

        <ul className="max-h-48 overflow-y-auto rounded-xl border border-border/40 divide-y divide-border/40">
          {missing?.map((person) => (
            <li key={person.id} className="flex items-center justify-between px-4 py-2.5">
              <span className="text-[14px] font-medium text-foreground">{person.name}</span>
              <span className="text-[13px] text-muted-foreground tabular-nums">{person.hours.toFixed(2)} h</span>
            </li>
          ))}
        </ul>

        <div className="space-y-2">
          <Label htmlFor={fieldId} className={labelClass}>
            Reason to leave them out
          </Label>
          <Textarea
            id={fieldId}
            value={reason}
            maxLength={MAX_REASON_LENGTH}
            onChange={(e) => setReason(e.target.value)}
            className={textareaClass}
          />
        </div>

        <AlertDialogFooter className="gap-2">
          <Button
            type="button"
            variant="ghost"
            onClick={onCancel}
            className="h-9 px-4 rounded-lg text-[13px] font-medium text-muted-foreground hover:text-foreground"
          >
            Cancel
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={!trimmed}
            onClick={() => onExcludeAnyway(trimmed)}
            className="h-9 px-4 rounded-lg text-[13px] font-medium text-destructive hover:text-destructive/80"
          >
            Exclude anyway
          </Button>
          <Button
            ref={addRef}
            type="button"
            onClick={onAddThem}
            className="h-9 px-4 rounded-lg bg-foreground text-background hover:bg-foreground/90 text-[13px] font-medium"
          >
            <UserPlus className="h-4 w-4 mr-1.5" />
            Add them
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
