import { useCallback, useEffect, useMemo, useState } from 'react';

import {
  Popover,
  PopoverAnchor,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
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
import { Lock, AlertTriangle } from 'lucide-react';

import { minutesToCompact, isoToLocalMinutes } from '@/lib/shiftCoverage';
import { calculateShiftHours } from '@/lib/scheduleRoster';
import { minutesToIso, minutesToHHMM, resolveOvernightMinutes } from '@/lib/shiftTimeMath';
import { updatedChangeLogKey } from '@/lib/scheduling/changeLogKey';
import { AvailabilityConflictDialog } from '@/components/scheduling/ShiftPlanner/AvailabilityConflictDialog';
import { TimelineShiftEditor, type TimelineShiftEditorValues } from './TimelineShiftEditor';

import type { Shift, Employee, ConflictCheck } from '@/types/scheduling';
import type { ValidationIssue } from '@/lib/shiftValidator';
import type { ValidationResult } from '@/lib/shiftValidator';
import type {
  UpdateTimeOutcome,
  UpdateShiftOutcome,
  CreateAtTimeOutcome,
  CreateAtTimeInput,
} from '@/hooks/useValidatedShiftMutations';
import type {
  GuardShiftChangeOptions,
  NotifyAfterDeferredCommitArgs,
} from '@/hooks/usePublishedShiftGuard';

/** Minimal shape needed to anchor the Radix popper to an arbitrary rect. */
interface VirtualAnchor {
  getBoundingClientRect: () => DOMRect;
}

/** Prefilled draft for the paint-to-create quick-add flow — mutually exclusive with `activeShift`. */
export interface TimelineCreateDraft {
  values: TimelineShiftEditorValues;
  laneContext: { position?: string | null; area?: string | null };
  /** The calendar date (YYYY-MM-DD) the draft's times are relative to. */
  businessDate: string;
}

interface TimelineShiftPopoverProps {
  /** The currently active shift to show, or null when none is selected. */
  readonly activeShift: Shift | null;
  /** Prefilled create-mode draft (paint-to-create quick-add), or null/absent when not in create mode. */
  readonly createDraft?: TimelineCreateDraft | null;
  /** Restaurant IANA timezone for displaying local times. */
  readonly tz: string;
  /** The calendar date string (YYYY-MM-DD) of the selected day. */
  readonly dateStr: string;
  /** All employees for the restaurant, forwarded to TimelineShiftEditor. */
  readonly employees: Employee[];
  /** Restaurant ID, forwarded to TimelineShiftEditor's conflict checks. */
  readonly restaurantId: string;
  /**
   * Full-week shifts (not day-scoped), used for local overlap/rest-gap warnings
   * while editing — must include adjacent days so overnight shifts spilling in
   * from the previous day, and early-next-day shifts, are still checked.
   */
  readonly existingShifts: Shift[];
  /** Called when the popover is closed or dismissed. */
  readonly onClose: () => void;
  /** Validate a time-change; returns pending issues instead of throwing. Used by the DRAG path (time-only). */
  readonly validateAndUpdateTime: (input: {
    shift: Shift;
    startIso: string;
    endIso: string;
    businessDate: string;
    allowPublished?: boolean;
  }) => Promise<UpdateTimeOutcome>;
  /** Force-apply a time change after the user confirms the conflict dialog. Used by the DRAG path (time-only). */
  readonly forceUpdateTime: (input: {
    shift: Shift;
    startIso: string;
    endIso: string;
    businessDate: string;
    allowPublished?: boolean;
  }) => Promise<UpdateTimeOutcome>;
  /**
   * Validate a full-field edit (time + employee + break + notes); returns
   * pending issues instead of throwing. Used by the edit-mode popover's Save
   * so employee/break/notes changes are never silently dropped.
   */
  readonly validateAndUpdateShift: (input: {
    shift: Shift;
    startIso: string;
    endIso: string;
    businessDate: string;
    employeeId: string;
    breakDuration: number;
    notes: string;
    allowPublished?: boolean;
  }) => Promise<UpdateShiftOutcome>;
  /** Force-apply a full-field edit after the user confirms the conflict dialog. */
  readonly forceUpdateShift: (input: {
    shift: Shift;
    startIso: string;
    endIso: string;
    businessDate: string;
    employeeId: string;
    breakDuration: number;
    notes: string;
    allowPublished?: boolean;
  }) => Promise<UpdateShiftOutcome>;
  /** Validate a create-at-time (quick-add) request; returns pending issues instead of throwing. */
  readonly validateAndCreateAtTime?: (input: CreateAtTimeInput) => Promise<CreateAtTimeOutcome>;
  /** Force-apply a create-at-time request after the user confirms the conflict dialog. */
  readonly forceCreateAtTime?: (input: CreateAtTimeInput) => Promise<boolean>;
  /**
   * Delete the given shift (immediate for unpublished shifts — the confirm gate
   * lives in this component for published shifts). Receives the full `Shift`
   * (not just its id) so the caller can capture the payload for an undo
   * affordance (design doc §Fix 1).
   */
  readonly onDelete: (shift: Shift) => void;
  /**
   * Called with the shift right after an edit-mode Save/confirm-conflicts
   * succeeds (design doc §Fix 3 — transient change highlight). Not called for
   * create — a brand-new shift's id isn't known here (assigned server-side),
   * so the highlight only ever tracks MOVE/RESIZE/EDIT commits, never CREATE.
   */
  readonly onSaved?: (shift: Shift) => void;
  /** Surfaced validation errors (e.g. a thrown lock/interval error) from the pipeline hook. */
  readonly validationResult: ValidationResult | null;
  /** Clears `validationResult` — called when the popover closes or edit mode is cancelled. */
  readonly clearValidation: () => void;
  /**
   * Virtual anchor rect for the interacted element (bar / ghost / gap segment).
   * When absent, the popover falls back to the invisible zero-size trigger.
   */
  readonly anchorRect?: DOMRect | null;
  /** The scrollable plot container, used as the Radix collision boundary. */
  readonly collisionBoundary?: Element | null;
  /**
   * The page's single `usePublishedShiftGuard` instance. Save (edit mode)
   * routes every change through this so a published shift asks for
   * confirmation before it applies.
   */
  readonly guardShiftChange: (options: GuardShiftChangeOptions) => void | Promise<void>;
  /**
   * Same guard instance's deferred-notify step. Save (edit mode) can surface
   * a conflict dialog instead of committing right away; once that conflict
   * is confirmed and the write actually lands, this fires the notify the
   * guard itself skipped.
   */
  readonly notifyAfterDeferredCommit: (
    args: NotifyAfterDeferredCommitArgs,
  ) => void | Promise<void>;
}

/** Build the initial editor values from a shift + the day's timezone. */
function shiftToEditorValues(shift: Shift, dateStr: string, tz: string): TimelineShiftEditorValues {
  const startMin = isoToLocalMinutes(shift.start_time, dateStr, tz);
  let endMin = isoToLocalMinutes(shift.end_time, dateStr, tz);
  if (endMin <= startMin) endMin += 1440;

  return {
    employeeId: shift.employee_id,
    startTime: minutesToHHMM(startMin),
    endTime: minutesToHHMM(endMin),
    breakDuration: String(shift.break_duration ?? 0),
    notes: shift.notes ?? '',
  };
}

/**
 * A single shadcn Popover that shows the details of the active shift (view mode) and,
 * on Edit, swaps in `TimelineShiftEditor` for a full edit form (edit mode).
 *
 * Per the CLAUDE.md single-dialog pattern, this is ONE instance rendered at the
 * container level (ShiftTimelineTab), controlled by `activeShift` state.  Each
 * shift bar sets the active shift via `onSelect`; this component opens/closes
 * based on whether `activeShift` is non-null.
 *
 * Anchoring (view/edit Popover only — the create form below is a centered
 * Dialog and has no anchor rect): bound to the interacted element's rect
 * (`anchorRect`) via Radix `PopoverAnchor`'s `virtualRef`; falls back to the
 * legacy zero-size trigger when no rect is supplied yet (e.g. tests, or
 * before B3 wires rect capture). `modal={false}` so it never traps focus or
 * blocks the page; the scrollable plot region is passed as `collisionBoundary`
 * so positioning stays correct inside `overflow-x-auto`.
 *
 * Conflict-dialog stacking: when Save surfaces pending issues, this component
 * stays mounted and open (still in edit mode) behind `AvailabilityConflictDialog`.
 * Escape/outside-click on the popover is suppressed while the conflict dialog is
 * open (Radix Dialog owns its own Escape handling and is topmost); confirming
 * calls `forceUpdateTime` and then closes the popover, cancelling returns to the
 * edit form without closing anything.
 */
export function TimelineShiftPopover({
  activeShift,
  createDraft,
  tz,
  dateStr,
  employees,
  restaurantId,
  existingShifts,
  onClose,
  validateAndUpdateTime,
  forceUpdateTime,
  validateAndUpdateShift,
  forceUpdateShift,
  validateAndCreateAtTime,
  forceCreateAtTime,
  onDelete,
  onSaved,
  validationResult,
  clearValidation,
  anchorRect,
  collisionBoundary,
  guardShiftChange,
  notifyAfterDeferredCommit,
}: TimelineShiftPopoverProps) {
  const [mode, setMode] = useState<'view' | 'edit'>('view');
  const [editValues, setEditValues] = useState<TimelineShiftEditorValues | null>(null);
  const [createValues, setCreateValues] = useState<TimelineShiftEditorValues | null>(
    createDraft?.values ?? null,
  );
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  // Edit-mode's own pending-conflict slot. Carries the guard's `notify`
  // choice and the employee name(s) so the deferred-commit notify below can
  // fire the manager's actual checkbox choice, not a guess, once the forced
  // write lands. A new shift (create mode, below) has no lock to guard
  // against and no guard-issued `notify`, so it keeps its own separate slot
  // instead of widening this one.
  const [pendingIssues, setPendingIssues] = useState<{
    conflicts: ConflictCheck[];
    warnings: ValidationIssue[];
    allowPublished?: boolean;
    notify: boolean;
    employeeName: string;
    secondEmployeeName?: string;
  } | null>(null);
  // Create-mode's pending-conflict slot (`TimelineCreateDialog` below) — a
  // brand-new shift has no lock and no guard `run`, so this stays the plain
  // conflicts/warnings shape rather than sharing `pendingIssues` above.
  const [createPendingIssues, setCreatePendingIssues] = useState<{
    conflicts: ConflictCheck[];
    warnings: ValidationIssue[];
  } | null>(null);
  const [saving, setSaving] = useState(false);

  const virtualAnchorRef = useMemo<{ current: VirtualAnchor | null }>(
    () => ({
      current: anchorRect
        ? { getBoundingClientRect: () => anchorRect }
        : null,
    }),
    [anchorRect],
  );

  const resetLocalState = useCallback(() => {
    setMode('view');
    setEditValues(null);
    setShowDeleteConfirm(false);
    setPendingIssues(null);
    setCreatePendingIssues(null);
    setSaving(false);
    clearValidation();
  }, [clearValidation]);

  const handleClose = useCallback(() => {
    resetLocalState();
    onClose();
  }, [resetLocalState, onClose]);

  // Re-seed create-mode local state whenever the caller stages a fresh draft
  // (a new paint gesture) — keeps the form controlled by `createValues` alone
  // once mounted, so an in-progress create form isn't left dangling if a new
  // draft replaces the old one while the popover is open.
  useEffect(() => {
    setCreateValues(createDraft?.values ?? null);
    setCreatePendingIssues(null);
  }, [createDraft]);

  const isCreateMode = !activeShift && Boolean(createDraft);

  if (!activeShift && !createDraft) return null;

  if (isCreateMode) {
    return (
      <TimelineCreateDialog
        createDraft={createDraft as TimelineCreateDraft}
        createValues={createValues}
        onChangeValues={setCreateValues}
        tz={tz}
        employees={employees}
        restaurantId={restaurantId}
        existingShifts={existingShifts}
        validateAndCreateAtTime={validateAndCreateAtTime}
        forceCreateAtTime={forceCreateAtTime}
        pendingIssues={createPendingIssues}
        setPendingIssues={setCreatePendingIssues}
        saving={saving}
        setSaving={setSaving}
        onClose={handleClose}
      />
    );
  }

  if (!activeShift) return null;

  const leftMin = isoToLocalMinutes(activeShift.start_time, dateStr, tz);
  let endMin = isoToLocalMinutes(activeShift.end_time, dateStr, tz);
  if (endMin <= leftMin) endMin += 1440;

  const startLabel = minutesToCompact(leftMin);
  const endLabel = minutesToCompact(endMin % 1440);
  const hours = calculateShiftHours(activeShift).toFixed(1);

  const statusLabel =
    activeShift.status.charAt(0).toUpperCase() + activeShift.status.slice(1);

  const isLocked = activeShift.locked;
  const isRecurring = Boolean(activeShift.is_recurring);

  const handleEditClick = () => {
    setEditValues(shiftToEditorValues(activeShift, dateStr, tz));
    setMode('edit');
  };

  const handleCancelEdit = () => {
    setMode('view');
    setEditValues(null);
    clearValidation();
  };

  const handleDeleteClick = () => {
    if (activeShift.is_published) {
      setShowDeleteConfirm(true);
    } else {
      onDelete(activeShift);
      handleClose();
    }
  };

  const handleConfirmDelete = (event: React.MouseEvent<HTMLButtonElement>) => {
    // AlertDialogAction is Radix's Dialog.Close: without preventDefault it
    // closes the dialog synchronously on click, before the mutation resolves.
    event.preventDefault();
    onDelete(activeShift);
    setShowDeleteConfirm(false);
    handleClose();
  };

  const handleSave = async () => {
    if (!editValues) return;

    const { startMin, endMin: endMinValue } = resolveOvernightMinutes(editValues.startTime, editValues.endTime);

    const startIso = minutesToIso(dateStr, startMin, tz);
    const endIso = minutesToIso(dateStr, endMinValue, tz);
    const employeeName = employees.find((e) => e.id === activeShift.employee_id)?.name ?? '';
    const isReassignment = editValues.employeeId !== activeShift.employee_id;
    const secondEmployeeName = isReassignment
      ? employees.find((e) => e.id === editValues.employeeId)?.name
      : undefined;

    setSaving(true);
    try {
      await guardShiftChange({
        shiftId: activeShift.id,
        restaurantId,
        employeeName,
        secondEmployeeName,
        run: async ({ allowPublished, notify }) => {
          const outcome = await validateAndUpdateShift({
            shift: activeShift,
            startIso,
            endIso,
            businessDate: dateStr,
            employeeId: editValues.employeeId,
            breakDuration: Number(editValues.breakDuration) || 0,
            notes: editValues.notes,
            allowPublished,
          });

          if (outcome.updated) {
            onSaved?.(activeShift);
            handleClose();
            return { changeLogKey: updatedChangeLogKey(outcome.updatedAt) };
          }

          if (outcome.pendingConflicts?.length || outcome.pendingWarnings?.length) {
            setPendingIssues({
              conflicts: outcome.pendingConflicts ?? [],
              warnings: outcome.pendingWarnings ?? [],
              allowPublished,
              notify,
              employeeName,
              secondEmployeeName,
            });
            // Nothing has committed yet — the conflict dialog still needs a
            // confirm. Tell the guard to skip its own notify step;
            // handleConfirmConflicts below fires `notifyAfterDeferredCommit`
            // once the forced write actually lands.
            return { deferred: true };
          }
        },
      });
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmConflicts = async () => {
    if (!editValues || !pendingIssues) return;

    const { startMin, endMin: endMinValue } = resolveOvernightMinutes(editValues.startTime, editValues.endTime);

    const startIso = minutesToIso(dateStr, startMin, tz);
    const endIso = minutesToIso(dateStr, endMinValue, tz);
    const startedAt = new Date().toISOString();

    setSaving(true);
    try {
      const outcome = await forceUpdateShift({
        shift: activeShift,
        startIso,
        endIso,
        businessDate: dateStr,
        employeeId: editValues.employeeId,
        breakDuration: Number(editValues.breakDuration) || 0,
        notes: editValues.notes,
        allowPublished: pendingIssues.allowPublished ?? false,
      });

      if (outcome.updated) {
        setPendingIssues(null);
        onSaved?.(activeShift);
        handleClose();
        if (pendingIssues.notify) {
          await notifyAfterDeferredCommit({
            shiftId: activeShift.id,
            employeeName: pendingIssues.employeeName,
            secondEmployeeName: pendingIssues.secondEmployeeName,
            startedAt,
            changeLogKey: updatedChangeLogKey(outcome.updatedAt),
          });
        }
      }
    } finally {
      setSaving(false);
    }
  };

  const handleCancelConflicts = () => {
    setPendingIssues(null);
  };

  const conflictDialogOpen = pendingIssues !== null;
  const conflictDialogData = pendingIssues
    ? {
        employeeName:
          employees.find((e) => e.id === editValues?.employeeId)?.name ?? 'This employee',
        conflicts: pendingIssues.conflicts,
        warnings: pendingIssues.warnings,
      }
    : null;

  return (
    <>
      <Popover
        open
        modal={false}
        onOpenChange={(open) => {
          // Suppress outside-click/Escape dismissal while a stacked dialog (the
          // conflict dialog or the published-delete confirm) is on top — the
          // popover only closes via handleClose (Save success, confirm-delete,
          // or the caller's own onClose). Without this guard, the stacked
          // dialog's portal/overlay registers as an "outside interaction" and
          // Radix would close (and reset) the popover out from under it.
          if (!open && !conflictDialogOpen && !showDeleteConfirm) handleClose();
        }}
      >
        {anchorRect ? (
          <PopoverAnchor virtualRef={virtualAnchorRef as unknown as React.RefObject<VirtualAnchor>} />
        ) : (
          // Zero-size invisible trigger fallback so Radix always has an anchor,
          // even before a caller supplies a virtual anchor rect.
          <PopoverTrigger asChild>
            <span className="sr-only" />
          </PopoverTrigger>
        )}

        <PopoverContent
          className="w-72 max-h-[85vh] overflow-y-auto p-0 gap-0 border-border/40"
          align="center"
          sideOffset={8}
          collisionBoundary={collisionBoundary ?? undefined}
        >
          {mode === 'view' ? (
            <>
              {/* Header */}
              <div className="px-4 pt-4 pb-3 border-b border-border/40">
                <div className="flex items-center gap-2">
                  <p className="text-[14px] font-semibold text-foreground truncate">
                    {activeShift.position}
                  </p>
                  {isLocked && (
                    <Lock
                      className="h-3.5 w-3.5 text-muted-foreground shrink-0"
                      aria-label="Locked shift"
                    />
                  )}
                </div>
                <p className="text-[12px] text-muted-foreground mt-0.5">
                  {startLabel} – {endLabel} · {hours}h
                </p>
              </div>

              {/* Details */}
              <div className="px-4 py-3 space-y-2">
                {activeShift.notes && (
                  <Row label="Notes" value={activeShift.notes} />
                )}
                <Row label="Status" value={statusLabel} />
                <Row label="Hours" value={`${hours}h`} />
              </div>

              {isRecurring && (
                <div className="mx-4 mb-3 flex items-start gap-2 p-2.5 rounded-lg bg-muted/50 border border-border/40">
                  <p className="text-[12px] text-muted-foreground">
                    Changes apply to this shift only
                  </p>
                </div>
              )}

              {/* Footer actions */}
              <div className="px-4 py-3 border-t border-border/40 flex items-center justify-end gap-2">
                <Button
                  variant="ghost"
                  disabled={isLocked}
                  onClick={handleDeleteClick}
                  className="h-9 px-4 rounded-lg text-[13px] font-medium text-destructive hover:text-destructive/80"
                >
                  Delete
                </Button>
                <Button
                  onClick={handleEditClick}
                  className="h-9 px-4 rounded-lg bg-foreground text-background hover:bg-foreground/90 text-[13px] font-medium"
                >
                  Edit
                </Button>
              </div>
            </>
          ) : (
            <>
              <div className="px-4 pt-4 pb-3 border-b border-border/40">
                <p className="text-[14px] font-semibold text-foreground">Edit shift</p>
                {isRecurring && (
                  <p className="text-[12px] text-muted-foreground mt-0.5">
                    Changes apply to this shift only
                  </p>
                )}
              </div>

              <div className="px-4 py-4">
                {editValues && (
                  <TimelineShiftEditor
                    mode="edit"
                    shift={activeShift}
                    employees={employees}
                    restaurantId={restaurantId}
                    dateStr={dateStr}
                    tz={tz}
                    existingShifts={existingShifts}
                    values={editValues}
                    onChange={setEditValues}
                  />
                )}

                {validationResult?.errors && validationResult.errors.length > 0 && (
                  <div className="mt-3 flex items-start gap-2 p-2.5 rounded-lg bg-destructive/10 border border-destructive/20">
                    <AlertTriangle className="h-3.5 w-3.5 text-destructive mt-0.5 shrink-0" />
                    <p className="text-[13px] text-foreground">
                      {validationResult.errors[0].message}
                    </p>
                  </div>
                )}
              </div>

              <div className="px-4 py-3 border-t border-border/40 flex items-center justify-end gap-2">
                <Button
                  variant="ghost"
                  onClick={handleCancelEdit}
                  disabled={saving}
                  className="h-9 px-4 rounded-lg text-[13px] font-medium text-muted-foreground hover:text-foreground"
                >
                  Cancel
                </Button>
                <Button
                  onClick={handleSave}
                  disabled={saving}
                  className="h-9 px-4 rounded-lg bg-foreground text-background hover:bg-foreground/90 text-[13px] font-medium"
                >
                  Save
                </Button>
              </div>
            </>
          )}
        </PopoverContent>
      </Popover>

      {/* Conflict-dialog stacking: rendered while this popover is still mounted
          and open, so Save issues never close the underlying edit form. */}
      <AvailabilityConflictDialog
        open={conflictDialogOpen}
        data={conflictDialogData}
        timezone={tz}
        onConfirm={handleConfirmConflicts}
        onCancel={handleCancelConflicts}
      />

      {/* Published-shift delete confirm — event.preventDefault() in
          handleConfirmDelete keeps the dialog open until the mutation is
          dispatched, matching DeleteRecipeDialog's convention. */}
      <AlertDialog open={showDeleteConfirm} onOpenChange={setShowDeleteConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete shift</AlertDialogTitle>
            <AlertDialogDescription>
              This shift has already been published and the employee may have seen it.
              Are you sure you want to delete it?
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleConfirmDelete}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              Delete shift
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

function Row({ label, value }: { readonly label: string; readonly value: string }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="text-[12px] font-medium text-muted-foreground uppercase tracking-wider">
        {label}
      </span>
      <span className="text-[13px] text-foreground">{value}</span>
    </div>
  );
}

interface TimelineCreateDialogProps {
  readonly createDraft: TimelineCreateDraft;
  readonly createValues: TimelineShiftEditorValues | null;
  readonly onChangeValues: (values: TimelineShiftEditorValues) => void;
  readonly tz: string;
  readonly employees: Employee[];
  readonly restaurantId: string;
  readonly existingShifts: Shift[];
  readonly validateAndCreateAtTime?: (input: CreateAtTimeInput) => Promise<CreateAtTimeOutcome>;
  readonly forceCreateAtTime?: (input: CreateAtTimeInput) => Promise<boolean>;
  readonly pendingIssues: { conflicts: ConflictCheck[]; warnings: ValidationIssue[] } | null;
  readonly setPendingIssues: (
    issues: { conflicts: ConflictCheck[]; warnings: ValidationIssue[] } | null,
  ) => void;
  readonly saving: boolean;
  readonly setSaving: (saving: boolean) => void;
  readonly onClose: () => void;
}

/**
 * Create-mode variant of the single Timeline overlay (Stage C3, revised). Rendered by
 * `TimelineShiftPopover` when `createDraft` is present and `activeShift` is null — mutually
 * exclusive with the view/edit branch, so only one overlay is ever mounted.
 *
 * Unlike the view/edit overlay (an anchored `Popover`, bound to the bar it edits), create mode
 * has no natural anchor point — it can be triggered from the top controls row, a lane's paint
 * gesture, or a gap-click on the coverage strip, and the form is tall enough (~760px with all
 * fields) that anchoring it to a small trigger pushed the "Add shift" submit button below the
 * viewport fold on short/laptop screens (verified via E2E: the button's box had y=874 in a
 * 720px-tall viewport). A centered `Dialog` is always fully in-viewport and scrolls internally
 * (`max-h-[80vh] overflow-y-auto`) instead, per the CLAUDE.md form-dialog pattern.
 *
 * Resolves the shift's `position` at commit time: the lane's own position (position-grouped
 * lane) wins; otherwise falls back to the selected employee's `position` (area-grouped lane,
 * where a shift's area is derived from its employee rather than stored directly).
 */
function TimelineCreateDialog({
  createDraft,
  createValues,
  onChangeValues,
  tz,
  employees,
  restaurantId,
  existingShifts,
  validateAndCreateAtTime,
  forceCreateAtTime,
  pendingIssues,
  setPendingIssues,
  saving,
  setSaving,
  onClose,
}: TimelineCreateDialogProps) {
  const { businessDate, laneContext } = createDraft;

  const resolvePosition = useCallback(
    (values: TimelineShiftEditorValues): string => {
      if (laneContext.position) return laneContext.position;
      const employee = employees.find((e) => e.id === values.employeeId);
      return employee?.position ?? '';
    },
    [laneContext.position, employees],
  );

  const buildIso = useCallback(
    (values: TimelineShiftEditorValues) => {
      const { startMin, endMin: endMinValue } = resolveOvernightMinutes(values.startTime, values.endTime);

      return {
        startIso: minutesToIso(businessDate, startMin, tz),
        endIso: minutesToIso(businessDate, endMinValue, tz),
      };
    },
    [businessDate, tz],
  );

  const buildCreateInput = useCallback(
    (values: TimelineShiftEditorValues): CreateAtTimeInput => {
      const { startIso, endIso } = buildIso(values);
      return {
        employeeId: values.employeeId,
        startIso,
        endIso,
        businessDate,
        position: resolvePosition(values),
        breakDuration: Number(values.breakDuration) || 0,
        notes: values.notes,
      };
    },
    [buildIso, businessDate, resolvePosition],
  );

  const handleAdd = async () => {
    if (!createValues || !validateAndCreateAtTime) return;

    setSaving(true);
    try {
      const outcome = await validateAndCreateAtTime(buildCreateInput(createValues));

      if (outcome.created) {
        onClose();
        return;
      }

      if (outcome.pendingConflicts?.length || outcome.pendingWarnings?.length) {
        setPendingIssues({
          conflicts: outcome.pendingConflicts ?? [],
          warnings: outcome.pendingWarnings ?? [],
        });
      }
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmConflicts = async () => {
    if (!createValues || !forceCreateAtTime) return;

    setSaving(true);
    try {
      const ok = await forceCreateAtTime(buildCreateInput(createValues));

      if (ok) {
        setPendingIssues(null);
        onClose();
      }
    } finally {
      setSaving(false);
    }
  };

  const handleCancelConflicts = () => {
    setPendingIssues(null);
  };

  const conflictDialogOpen = pendingIssues !== null;
  const conflictDialogData = pendingIssues
    ? {
        employeeName:
          employees.find((e) => e.id === createValues?.employeeId)?.name ?? 'This employee',
        conflicts: pendingIssues.conflicts,
        warnings: pendingIssues.warnings,
      }
    : null;

  const subtitle = laneContext.position || laneContext.area || null;

  return (
    <>
      <Dialog
        open
        onOpenChange={(open) => {
          // Suppress dismissal while the stacked conflict dialog is on top — it
          // owns Escape/outside-click while open (topmost dialog), same
          // suppression pattern as the edit-mode Popover above.
          if (!open && !conflictDialogOpen) onClose();
        }}
      >
        <DialogContent className="max-w-md max-h-[80vh] overflow-y-auto p-0 gap-0 border-border/40">
          <DialogHeader className="px-6 pt-6 pb-4 border-b border-border/40">
            <DialogTitle className="text-[17px] font-semibold text-foreground">New shift</DialogTitle>
            {subtitle && (
              <DialogDescription className="text-[13px] text-muted-foreground mt-0.5">
                {subtitle}
              </DialogDescription>
            )}
          </DialogHeader>

          <div className="px-6 py-5">
            {createValues && (
              <TimelineShiftEditor
                mode="create"
                shift={null}
                employees={employees}
                restaurantId={restaurantId}
                dateStr={businessDate}
                tz={tz}
                existingShifts={existingShifts}
                values={createValues}
                onChange={onChangeValues}
                laneContext={laneContext}
              />
            )}
          </div>

          <div className="px-6 pb-6 flex items-center justify-end gap-2">
            <Button
              variant="ghost"
              onClick={onClose}
              disabled={saving}
              className="h-9 px-4 rounded-lg text-[13px] font-medium text-muted-foreground hover:text-foreground"
            >
              Cancel
            </Button>
            <Button
              onClick={handleAdd}
              disabled={saving || !createValues?.employeeId}
              className="h-9 px-4 rounded-lg bg-foreground text-background hover:bg-foreground/90 text-[13px] font-medium"
            >
              Add shift
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <AvailabilityConflictDialog
        open={conflictDialogOpen}
        data={conflictDialogData}
        timezone={tz}
        onConfirm={handleConfirmConflicts}
        onCancel={handleCancelConflicts}
      />
    </>
  );
}
