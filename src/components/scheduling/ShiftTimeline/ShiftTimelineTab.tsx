import { useState, useMemo, useCallback, useRef, useEffect, type ReactNode } from 'react';
import { useSearchParamState } from '@/hooks/useSearchParamState';
import { dayParam, timelineGroupParam } from '@/lib/schedulingUrlParams';

import { Skeleton } from '@/components/ui/skeleton';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { ToastAction } from '@/components/ui/toast';

import { CalendarOff, Plus } from 'lucide-react';

import { isoToLocalMinutes } from '@/lib/shiftCoverage';
import {
  summarizeCoverageHours,
  buildVerdict,
  summarizeAreaCoverage,
  mergeUnderStaffedRange,
} from '@/lib/coverageSummary';
import { classifyHour } from '@/lib/coverageChartModel';
import { useWeekStaffingSuggestions } from '@/hooks/useWeekStaffingSuggestions';
import { useValidatedShiftMutations } from '@/hooks/useValidatedShiftMutations';
import { useCreateShift } from '@/hooks/useShifts';
import { useToast } from '@/hooks/use-toast';
import { useRestaurantContext } from '@/contexts/RestaurantContext';
import { computeAvgHourlyRateCents, computeMinStaffFromCrew, hasHourlyWageData } from '@/lib/staffingCalculator';
import { useTimelineModel, computeCoverage } from './useTimelineModel';
import { CoverageVerdict } from './CoverageVerdict';
import { CoverageChart } from './CoverageChart';
import { CoverageReceipt } from './CoverageReceipt';
import { CoverageDemandInfo } from './CoverageDemandInfo';
import { SplhSlider } from './SplhSlider';
import { AreaCoverageStrips } from './AreaCoverageStrips';
import { TimelineAxis } from './TimelineAxis';
import { TimelineLane, type LanePaintContext } from './TimelineLane';
import { NowIndicator } from './NowIndicator';
import { TimelineShiftPopover, type TimelineCreateDraft } from './TimelineShiftPopover';
import { AvailabilityConflictDialog, type ConflictDialogData } from '@/components/scheduling/ShiftPlanner/AvailabilityConflictDialog';
import { formatDayLabel } from '@/lib/shiftInterval';
import { minutesToIso } from '@/lib/shiftTimeMath';
import { updatedChangeLogKey } from '@/lib/scheduling/changeLogKey';

import type { Shift, Employee, StaffingSettings } from '@/types/scheduling';
import type { CoverageHour } from '@/lib/coverageSummary';
import type { GroupByMode } from '@/lib/scheduleGrouping';
import type { EffectiveAvailability } from '@/lib/effectiveAvailability';
import { buildDraftShiftValues, mergeDraftShift, type PaintRange, type DragShiftDraft } from '@/lib/timelineDraft';
import type { ShiftMinuteRange } from '@/lib/timelineDragMath';
import type {
  GuardShiftChangeOptions,
  NotifyAfterDeferredCommitArgs,
} from '@/hooks/usePublishedShiftGuard';

// ─── Constants (Fix 2 — visible "Add shift" button) ────────────────────────────

/**
 * Default 10:00–18:00 range dropped by the visible "Add shift" button (clamped
 * into the day's window). Starts at 10:00 (600) rather than 09:00 (540) so it
 * survives unclamped on an empty day: `deriveWindow` (src/lib/timelineModel.ts)
 * returns a 10:00–23:00 fallback window when a day has zero shifts, and a
 * range starting before that window's start would otherwise get silently
 * shrunk by `clampRangeToWindow` before the popover ever opens.
 */
const DEFAULT_ADD_RANGE: PaintRange = { startMin: 10 * 60, endMin: 18 * 60 };

/** How long a bar shows its transient change-highlight ring (design doc §Fix 3). */
const HIGHLIGHT_DURATION_MS = 2000;

/**
 * Roles allowed to persist the on-chart SPLH slider's target via Save (design
 * doc §Design-review resolutions #6 — "Save-gate authz: no clean precedent,
 * define deliberately"). There is no shared role-gate helper for this ad-hoc
 * style of check in the codebase yet — `TimePunchesManager.tsx` and
 * `Inventory.tsx` each inline this exact same three-role array, so this
 * mirrors that established (if uncentralized) convention rather than
 * introducing a new one. Live preview (the slider itself) and Reset are
 * NEVER gated — every role can drag/reset, only Save is restricted.
 */
const SPLH_SAVE_ROLES = ['owner', 'manager', 'operations_manager'];

/** Clamp a minute range into `window`, preserving its duration where possible. */
function clampRangeToWindow(range: PaintRange, window: { startMin: number; endMin: number }): PaintRange {
  const duration = Math.min(range.endMin - range.startMin, window.endMin - window.startMin);
  let startMin = Math.min(Math.max(range.startMin, window.startMin), window.endMin - duration);
  startMin = Math.max(startMin, window.startMin);
  const endMin = startMin + duration;
  return { startMin, endMin };
}

// ─── Types ────────────────────────────────────────────────────────────────────

interface ShiftTimelineTabProps {
  /** Shifts for the whole week — this component filters to the selected day. */
  readonly shifts: Shift[];
  /** All employees for the restaurant (used for group labels + joining). */
  readonly employees: Employee[];
  /** 7-element array of YYYY-MM-DD strings for the current week. */
  readonly weekDays: string[];
  /** Restaurant ID, forwarded to useWeekStaffingSuggestions. */
  readonly restaurantId: string;
  /** Restaurant IANA timezone (e.g. "America/Chicago"). */
  readonly tz: string;
  /**
   * Per-employee effective availability (recurring + exception overrides) for
   * the visible week, keyed by employee id then day-of-week — computed once
   * in `ShiftPlannerTab` (Task 4) and shared with the sidebar strip so the
   * two views can't drift apart. Optional/backward-compatible: omitted, no
   * bar renders the outside-availability marker (design doc §3c).
   */
  readonly availabilityByEmployee?: Map<string, Map<number, EffectiveAvailability>>;
  /** Forwarded from the parent's isLoading state. */
  readonly loading: boolean;
  /** Forwarded from the parent's error state; renders an inline message. */
  readonly error: Error | null;
  /**
   * The page's single `usePublishedShiftGuard` instance. Every change to an
   * existing shift — drag-move, drag-resize, and the popover's edit-save —
   * must run through this so a published shift asks for confirmation first.
   */
  readonly guardShiftChange: (options: GuardShiftChangeOptions) => void | Promise<void>;
  /**
   * Same guard instance's deferred-notify step. A drag-commit or the
   * popover's edit-save can surface a conflict dialog instead of committing
   * right away; once that conflict is confirmed and the write actually
   * lands, this fires the notify the guard itself skipped.
   */
  readonly notifyAfterDeferredCommit: (
    args: NotifyAfterDeferredCommitArgs,
  ) => void | Promise<void>;
  /**
   * Optional line under each day selector label (e.g., the daily labor cost
   * %). It renders inside the day button, so it must not be focusable.
   */
  readonly renderDayFooter?: (day: string, selected: boolean) => ReactNode;
}

/**
 * Single union state driving the ONE `TimelineShiftPopover` instance across every
 * entry point (edit via bar click; quick-add via paint/gap-click/keyboard "Add
 * shift" button). Mutually exclusive by construction — never two
 * popovers/overlays mounted at once.
 *
 * `create`'s `draft` + `laneContext` are produced either by `TimelineLane`'s paint
 * layer (C2, `laneContext` always present) or by the coverage strip's gap-click
 * (E, `laneContext` is `null` — no lane context: employee picker unfiltered,
 * position blank) and resolved into `TimelineShiftPopover`'s `createDraft` prop
 * via the `createDraft` memo below, which maps the lane's grouping key to
 * `position` or `area` depending on `groupBy` when a lane context is present.
 */
type ActiveOverlay =
  | { mode: 'edit'; shift: Shift; anchorRect: DOMRect | null }
  | {
      mode: 'create';
      draft: PaintRange;
      laneContext: LanePaintContext | null;
    }
  | null;

// ─── Constants ────────────────────────────────────────────────────────────────

/** Minimum pixels per hour for the plot width so bars are never illegibly narrow. */
const MIN_PX_PER_HOUR = 80;

// ─── Helpers ─────────────────────────────────────────────────────────────────

/**
 * Returns today's YYYY-MM-DD string using the host local date (best-effort — the
 * planner header already determines the week with a similar host-date anchor, so
 * we match that convention here for the initial day selection only).
 */
function todayStr(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * Pick the best default selected day: today if it falls within the week,
 * otherwise the first day of the week.
 */
function defaultDay(weekDays: string[]): string {
  const today = todayStr();
  return weekDays.includes(today) ? today : (weekDays[0] ?? today);
}

/**
 * Filter the week's shifts to those that start on `dayStr` in the restaurant's
 * local timezone. Uses `isoToLocalMinutes` so that late-evening shifts in
 * timezones west of UTC (e.g. 23:30 CDT stored as 04:30Z next day) are
 * correctly attributed to their local calendar day rather than silently dropped.
 *
 * A shift is included when its local start minute falls within [0, 1440) for
 * the given day (i.e. it starts on that calendar day in the restaurant's TZ).
 */
function filterToDay(shifts: Shift[], dayStr: string, tz: string): Shift[] {
  return shifts.filter((s) => {
    const startMin = isoToLocalMinutes(s.start_time, dayStr, tz);
    return startMin >= 0 && startMin < 1440;
  });
}

/** Lane context resolved for the `create` overlay's `TimelineCreateDraft`. */
interface ResolvedLaneContext {
  position: string | null;
  area: string | null;
}

/**
 * Resolve a lane's grouping key into `{ position, area }` for the `create`
 * overlay: `laneKey` maps to `position` when grouped by position, or `area`
 * when grouped by area (a shift's area is derived from its employee, never
 * stored directly). `laneKey === null` means no lane context at all
 * (gap-click entry point) — both resolve to null so the employee picker is
 * unfiltered and position starts blank.
 */
export function resolveLaneContext(laneKey: string | null, groupBy: GroupByMode): ResolvedLaneContext {
  if (laneKey === null) return { position: null, area: null };
  if (groupBy === 'position') return { position: laneKey, area: null };
  return { position: null, area: laneKey };
}

/**
 * Turns the on-chart SPLH slider's local preview state into the
 * `settingsOverrides` argument `useWeekStaffingSuggestions` expects (design
 * doc §B/§E). `sliderTarget === null` means "no live preview — use the saved
 * settings", which must produce `null` rather than `{ target_splh: undefined
 * }`: the hook filters `undefined` override values out of the merge, but a
 * bare `null` here skips the merge (and the `dateRange`/query-key
 * recomputation it would otherwise trigger) entirely.
 */
export function resolveSettingsOverrides(sliderTarget: number | null): Partial<StaffingSettings> | null {
  return sliderTarget === null ? null : { target_splh: sliderTarget };
}

/**
 * Default hour for the pinned `CoverageReceipt` before the manager has
 * explicitly clicked a chart column (design doc §C: "defaults to the worst
 * crit hour, else first hour"). Classifies every hour via `classifyHour` (not
 * `h.delta`/`h.needed`) so the default can never disagree with the chart's
 * own kind, including under a live-preview `minStaff` that hasn't
 * round-tripped through the recommendation pipeline. Among multiple `crit`
 * hours, picks the largest demand deficit (`demand - scheduled`), earliest
 * `startMin` breaking ties (first strictly-greater deficit wins, so an
 * equal-or-lesser later deficit never displaces an earlier one). Returns
 * `null` for an empty `hours` array (no coverage data at all yet).
 */
export function pickDefaultHour(hours: CoverageHour[], minStaff: number): CoverageHour | null {
  if (hours.length === 0) return null;

  let worst: CoverageHour | null = null;
  let worstDeficit = -Infinity;
  for (const h of hours) {
    if (classifyHour(h, minStaff) !== 'crit') continue;
    const deficit = (h.demand ?? 0) - h.scheduled;
    if (deficit > worstDeficit) {
      worst = h;
      worstDeficit = deficit;
    }
  }
  return worst ?? hours[0];
}

/**
 * Full weekday name (e.g. "Monday") for a `YYYY-MM-DD` day string — feeds the
 * pinned `CoverageReceipt`'s "Avg {weekday} sales" row and nodata copy (design
 * doc §C). Noon-anchored (matches `dayStringToDow` in `staffingApply.ts`) so a
 * host timezone west of UTC never rolls the date back a day when parsed.
 */
function weekdayKeyForDay(day: string): string {
  return new Date(`${day}T12:00:00`).toLocaleDateString('en-US', { weekday: 'long' });
}

// ─── Component ────────────────────────────────────────────────────────────────

/**
 * Container for the Timeline view.
 *
 * - Day selector: one button per weekday; defaults to today (or weekDays[0]).
 * - Group-by toggle: Area | Position (shadcn ToggleGroup type="single").
 * - Three-state rendering: loading → skeleton bands; error → inline message;
 *   empty → "No shifts scheduled" copy; data → full timeline.
 * - Layout: horizontally-scrollable plot whose inner width is
 *   `max(100%, span × MIN_PX_PER_HOUR)` so bars are readable on narrow screens.
 * - Single TimelineShiftPopover instance controlled by `activeShift` state.
 */
export function ShiftTimelineTab({
  shifts,
  employees,
  weekDays,
  restaurantId,
  tz,
  availabilityByEmployee,
  loading,
  error,
  guardShiftChange,
  notifyAfterDeferredCommit,
  renderDayFooter,
}: ShiftTimelineTabProps) {
  // ── Local state ────────────────────────────────────────────────────────────
  const [selectedDayState, setSelectedDay] = useSearchParamState(dayParam);
  // Derive the effective day so navigating to a different week (weekDays prop
  // changes) never leaves a stale date selected — fall back to the week's default
  // when the stored day is outside the current week.
  const selectedDay = weekDays.includes(selectedDayState) ? selectedDayState : defaultDay(weekDays);
  const [groupBy, setGroupBy] = useSearchParamState(timelineGroupParam);
  // Single union overlay state (design doc "Overlay state machine") — edit mode is
  // wired here; create mode's producer (paint/gap-click) lands in Stage C.
  const [activeOverlay, setActiveOverlay] = useState<ActiveOverlay>(null);
  // The chart's roving-tabindex selection (Stage 3.1's `CoverageChart` props).
  // `null` means "no explicit click yet" — the pinned `CoverageReceipt` below
  // falls back to `pickDefaultHour` (design doc §C) in that case. `CoverageChart`
  // itself is fed `selectedHour?.startMin` (the resolved value, below) rather
  // than this raw state directly, so the chart's own tabIndex=0 column always
  // agrees with whichever hour the receipt is actually showing — including the
  // `pickDefaultHour` fallback before any explicit click.
  const [selectedStartMin, setSelectedStartMin] = useState<number | null>(null);
  // On-chart SPLH slider's live-preview value (design doc §B/§E). `null` means
  // "no preview — use the saved `target_splh`"; a number is the in-progress
  // drag value, fed to `useWeekStaffingSuggestions` via `settingsOverrides` so
  // the whole pipeline (chart/receipt/verdict) redraws off ONE source of
  // truth. Not yet wired to a slider UI (Stage 4.1's `SplhSlider` render lands
  // in the next task) — this only satisfies the state/plumbing half of the
  // contract.
  const [sliderTarget, setSliderTarget] = useState<number | null>(null);

  // ── Drag-move / edge-resize draft (Stage D2/D3) ───────────────────────────
  // The in-flight drafted range for a bar currently being dragged/resized, or
  // null when no drag is in progress. Merged into the model input below so
  // the coverage chart/verdict/status strip update live during the drag
  // (design doc §4 "Draft state"). Never written to React Query/localStorage —
  // plain React state, cleared on commit/cancel.
  const [dragDraft, setDragDraft] = useState<DragShiftDraft | null>(null);
  // Pending conflict/warning issues surfaced by a drag-commit release, shown
  // via the same AvailabilityConflictDialog the edit popover stacks (design
  // doc §4 "Commit path"). Cancel snaps back (clears the draft without
  // committing); confirm calls forceUpdateTime.
  const [dragConflict, setDragConflict] = useState<{
    shift: Shift;
    startIso: string;
    endIso: string;
    conflicts: ConflictDialogData['conflicts'];
    warnings: ConflictDialogData['warnings'];
    allowPublished: boolean;
    // Carried from the guard's `run` call so the deferred-commit notify
    // below can fire the manager's actual checkbox choice, not a guess.
    notify: boolean;
    employeeName: string;
  } | null>(null);

  // ── Transient change highlight (Fix 3) ─────────────────────────────────────
  // The id of the shift most recently moved/resized/edited, or null. Cleared
  // automatically ~2s after being set. Never set for brand-new CREATEd shifts
  // (their id is unknown client-side until the list refetches).
  const [recentlyChangedShiftId, setRecentlyChangedShiftId] = useState<string | null>(null);
  const highlightTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flashHighlight = useCallback((shiftId: string) => {
    if (highlightTimeoutRef.current !== null) {
      clearTimeout(highlightTimeoutRef.current);
    }
    setRecentlyChangedShiftId(shiftId);
    highlightTimeoutRef.current = setTimeout(() => {
      setRecentlyChangedShiftId(null);
      highlightTimeoutRef.current = null;
    }, HIGHLIGHT_DURATION_MS);
  }, []);

  // Clear any in-flight highlight timeout on unmount so it never fires a
  // setState against an unmounted component.
  useEffect(() => {
    return () => {
      if (highlightTimeoutRef.current !== null) {
        clearTimeout(highlightTimeoutRef.current);
      }
    };
  }, []);

  // ── Restaurant role (drives the SPLH slider's Save-gate — Stage 5.3) ───────
  const { selectedRestaurant } = useRestaurantContext();

  // ── Staffing recommendations ───────────────────────────────────────────────
  // Memoized on `sliderTarget` alone (not recreated on every unrelated
  // re-render, e.g. rAF-throttled drag-draft updates while a slider preview
  // is active) so `useWeekStaffingSuggestions`'s internal `activeSettings`/
  // `daySuggestions` memos — keyed on this object by reference — don't
  // recompute the whole week's staffing pipeline unless the preview value
  // itself changes.
  const settingsOverrides = useMemo(() => resolveSettingsOverrides(sliderTarget), [sliderTarget]);
  const { daySuggestions, activeSettings, updateSettings, isSaving } = useWeekStaffingSuggestions(
    restaurantId,
    weekDays,
    settingsOverrides,
  );

  const dayRecommendations = useMemo(() => {
    const result = daySuggestions.get(selectedDay);
    return result?.recommendations ?? [];
  }, [daySuggestions, selectedDay]);

  // ── Filter shifts to the selected day ─────────────────────────────────────
  const dayShifts = useMemo(() => filterToDay(shifts, selectedDay, tz), [shifts, selectedDay, tz]);

  // ── Validated mutation pipeline — the single instance shared by the popover's
  // edit/delete flows. The timeline only uses the `*AtTime` create variants and
  // `validateAndUpdateTime`/`forceUpdateTime` for drag/edit — it has no reassign
  // UI, so `validateAndReassign`/`forceReassign`/`validateAndCreate`/`forceCreate`
  // are intentionally not destructured here.
  // `silentDelete: true` suppresses the pipeline's own generic delete toast —
  // `deleteShiftWithUndo` below shows the ONE toast with the Undo action
  // instead (design doc §Fix 1 — avoid double-toasting).
  // Toasts on update/create success/failure still come from the underlying
  // useShifts mutation hooks — this component only calls useToast directly
  // for the undo-delete flow.
  // Uses the full-week `shifts` (not `dayShifts`) so overlap/rest-gap checks also
  // see overnight shifts spilling in from the previous day and early-next-day
  // shifts spilling out from this one — a day-scoped array would miss both.
  const {
    validateAndCreateAtTime,
    forceCreateAtTime,
    validateAndUpdateTime,
    forceUpdateTime,
    validateAndUpdateShift,
    forceUpdateShift,
    deleteShiftAsync,
    validationResult,
    clearValidation,
  } = useValidatedShiftMutations(restaurantId, shifts, { silentDelete: true });

  // ── Undo-delete flow (Fix 1 + Fix B — critical data-integrity fixes) ──────
  // Re-creates via useCreateShift directly (not the validated pipeline — the
  // shift existed moments ago, no re-validation needed on Undo). `silent:
  // true` suppresses useCreateShift's own "Shift created" toast; the "Shift
  // restored" toast below stands in for it.
  const createShift = useCreateShift({ silent: true });
  const { toast } = useToast();

  const deleteShiftWithUndo = useCallback(
    async (shift: Shift) => {
      // Await the lock-guarded delete BEFORE offering undo: if the delete
      // fails (or the shift is locked), the mutation's own onError toast
      // already fired — showing our own "Shift deleted" + Undo toast here
      // would let the user "undo" a delete that never happened, duplicating
      // the still-existing shift.
      try {
        await deleteShiftAsync(shift.id);
      } catch {
        return;
      }

      // One-shot guard (Fix B): a double-click on Undo must never create the
      // shift twice. `alreadyUndone` is captured per-toast in this closure.
      let alreadyUndone = false;

      const handleUndo = () => {
        if (alreadyUndone) return;
        alreadyUndone = true;
        dismiss();

        void createShift
          .mutateAsync({
            restaurant_id: shift.restaurant_id,
            employee_id: shift.employee_id,
            start_time: shift.start_time,
            end_time: shift.end_time,
            position: shift.position,
            break_duration: shift.break_duration,
            notes: shift.notes,
            status: shift.status,
            is_published: shift.is_published,
            locked: shift.locked,
            source: shift.source,
            shift_template_id: shift.shift_template_id,
            // Fix C — preserve recurrence series linkage on restore, but
            // deliberately OMIT recurrence_pattern: useCreateShift only takes
            // the createRecurringShifts (whole-series) branch when BOTH
            // recurrence_pattern AND is_recurring are truthy (see
            // src/hooks/useShifts.tsx). Undo must restore exactly the ONE
            // deleted shift, not regenerate its entire series.
            is_recurring: shift.is_recurring,
            recurrence_parent_id: shift.recurrence_parent_id,
          })
          .then(() => {
            toast({ title: 'Shift restored' });
          })
          .catch(() => {
            // Restore failed — useCreateShift's own onError toast surfaces the
            // failure to the user; swallow here so the rejection isn't unhandled.
          });
      };

      const { dismiss } = toast({
        title: 'Shift deleted',
        action: (
          <ToastAction altText="Undo shift delete" onClick={handleUndo}>
            Undo
          </ToastAction>
        ),
      });
    },
    [deleteShiftAsync, createShift, toast],
  );

  // ── Timeline model (pure transform) ───────────────────────────────────────
  // Fix 1 (bar-jumping regression): lanes + window are derived from the
  // STABLE, committed `dayShifts` only — never from the in-flight drag draft.
  // Previously the draft was merged in BEFORE this call, so `assignRows`'
  // first-fit row-packing (src/lib/timelineModel.ts) re-sorted by start_time
  // and re-packed EVERY bar's row on every rAF frame (bars visibly jumped
  // rows/hopped around), and `deriveWindow` rescaled the horizontal axis
  // mid-drag. The dragged bar's own live horizontal position still comes from
  // its `dragState` in TimelineBar (`displayLeftMin = dragState?.startMin ??
  // leftMin`, via this stable `model.window`'s minToPct) — so drag feedback
  // stays smooth without lanes/window ever moving.
  const model = useTimelineModel(dayShifts, employees, selectedDay, tz, groupBy, dayRecommendations, availabilityByEmployee);

  // ── Live-drag coverage (Stage D2, preserved) ───────────────────────────────
  // The lanes/window above are frozen, but the coverage chart/verdict/status
  // strip should still show the drag's live effect ("watch the gap fill while
  // dragging"). Compute coverage for the DRAFTED shifts against the frozen
  // `model.window` — never rebuilding lanes — so this recomputes cheaply on
  // every rAF frame. When there's no drag in progress, reuse `model.coverage`/
  // `model.demand` directly (zero extra work).
  const liveCoverage = useMemo(() => {
    if (!dragDraft) return { coverage: model.coverage, demand: model.demand };
    const draftedShifts = mergeDraftShift(dayShifts, dragDraft, selectedDay, tz);
    return computeCoverage(draftedShifts, selectedDay, tz, model.window, dayRecommendations);
  }, [dragDraft, dayShifts, selectedDay, tz, model.window, model.coverage, model.demand, dayRecommendations]);

  // ── Hourly coverage summary + verdict (feeds the new coverage panel) ───────
  const targetSplh = activeSettings?.target_splh ?? null;
  // Effective minimum-staff floor for the chart's demand/floor split (Stage 3.1's
  // `minStaff` prop) — same `min_crew`-then-`min_staff` fallback the hook and
  // `StaffingOverlay` already use, so the chart never disagrees with the
  // recommendation pipeline about what "the floor" means.
  const minStaff = computeMinStaffFromCrew(activeSettings?.min_crew ?? null, activeSettings?.min_staff ?? 0);
  // Average hourly wage across the restaurant's employees, in dollars (design
  // doc §B: `avgWage = computeAvgHourlyRateCents(employees)/100`) — feeds the
  // `SplhSlider`'s implied-labor readout (`pct = avgWage ÷ target_splh × 100`)
  // and its labor-consistent notch, rendered below (Stage 5.3).
  const avgWage = computeAvgHourlyRateCents(employees) / 100;
  // Whether `avgWage` is real roster data or computeAvgHourlyRateCents's $15/hr
  // fallback — gates every implied-labor readout (design §4a).
  const hasWageData = hasHourlyWageData(employees);
  // Target labor % from staffing settings — drives the slider pill's
  // over/under-target threshold and its notch label. Falls back to the same
  // default `useStaffingSettings` seeds a restaurant with (DEFAULTS.target_labor_pct)
  // when `activeSettings` hasn't loaded yet — same pattern as `lookbackWeeks` below.
  const targetLaborPct = activeSettings?.target_labor_pct ?? 22;
  const hourlySummary = useMemo(
    () => summarizeCoverageHours(liveCoverage.coverage, liveCoverage.demand, model.window, dayRecommendations),
    [liveCoverage.coverage, liveCoverage.demand, model.window, dayRecommendations],
  );
  const verdict = useMemo(() => buildVerdict(hourlySummary, minStaff), [hourlySummary, minStaff]);

  // ── Pinned CoverageReceipt inputs (Stage 5.2) ──────────────────────────────
  // The receipt panel's driving hour: the explicitly-clicked chart column when
  // one is selected AND still present in this render's `hourlySummary` (a
  // stale `selectedStartMin` left over from a previous day/window falls back
  // to `pickDefaultHour` below, same as no selection at all), else the worst
  // `crit` hour, else the first hour (design doc §C).
  const selectedHour: CoverageHour | null = useMemo(() => {
    const explicit = selectedStartMin === null
      ? undefined
      : hourlySummary.find((h) => h.startMin === selectedStartMin);
    return explicit ?? pickDefaultHour(hourlySummary, minStaff);
  }, [hourlySummary, selectedStartMin, minStaff]);
  // Weekday name for the receipt's "Avg {weekday} sales" row/nodata copy.
  const weekdayKey = weekdayKeyForDay(selectedDay);
  // Lookback window (weeks) surfaced in the receipt's nodata aside — falls
  // back to the same default `useStaffingSettings` seeds a restaurant with
  // (src/hooks/useStaffingSettings.ts `DEFAULTS.lookback_weeks`) when
  // `activeSettings` hasn't loaded yet.
  const lookbackWeeks = activeSettings?.lookback_weeks ?? 4;

  // ── SPLH slider Save-gate authz (Stage 5.3) ────────────────────────────────
  // Design doc §Design-review resolutions #6: reuse the ad-hoc inline role
  // predicate other surfaces already use (see `SPLH_SAVE_ROLES` above) rather
  // than inventing a new gate — `Save` is hidden for every role outside this
  // set, but the slider drag (live preview) and Reset stay available to
  // everyone regardless of `selectedRestaurant`/role.
  const canSaveSplhTarget = SPLH_SAVE_ROLES.includes(selectedRestaurant?.role ?? '');

  const handleSplhChange = useCallback((value: number) => {
    setSliderTarget(value);
  }, []);

  const handleSplhReset = useCallback(() => {
    setSliderTarget(null);
  }, []);

  const handleSplhSave = useCallback(async () => {
    if (sliderTarget === null) return;
    // Capture the value being persisted: the native range input isn't
    // disabled during the save (only the Save button is), so the user can
    // keep dragging before the request resolves. Only clear the override if
    // `sliderTarget` still equals what we saved — otherwise a newer in-flight
    // drag value would be silently discarded, snapping the UI back to the
    // just-persisted (older) value.
    const savedValue = sliderTarget;
    try {
      await updateSettings({ target_splh: savedValue });
      setSliderTarget((current) => (current === savedValue ? null : current));
      toast({ title: 'SPLH target saved' });
    } catch {
      toast({ title: 'Failed to save SPLH target', variant: 'destructive' });
    }
  }, [sliderTarget, updateSettings, toast]);

  // ── Per-area coverage summary (only when grouped by area) ──────────────────
  const areaCoverage = useMemo(
    () =>
      groupBy === 'area'
        ? summarizeAreaCoverage(dayShifts, employees, selectedDay, tz, model.window)
        : [],
    [groupBy, dayShifts, employees, selectedDay, tz, model.window],
  );

  // ── Geometry helper ────────────────────────────────────────────────────────
  const minToPct = useCallback(
    (min: number) =>
      ((min - model.window.startMin) / (model.window.endMin - model.window.startMin)) * 100,
    [model.window.startMin, model.window.endMin],
  );

  // ── Plot width ─────────────────────────────────────────────────────────────
  const spanHours = (model.window.endMin - model.window.startMin) / 60;
  const plotMinWidth = spanHours * MIN_PX_PER_HOUR;

  // ── Callbacks ──────────────────────────────────────────────────────────────
  const handlePopoverClose = useCallback(() => setActiveOverlay(null), []);

  /**
   * Anchor-rect capture for edit mode: `TimelineBar`/`TimelineLane`'s `onSelect`
   * contract is `(shift) => void` (pinned by existing tests — see
   * tests/unit/timelineBarLabel.test.tsx / timelineComponents.test.tsx), so the
   * rect can't be threaded through that prop without a breaking signature change.
   * Instead, a click-capture listener on the lanes wrapper (below) runs in the
   * capture phase — BEFORE `TimelineBar`'s own onClick calls onSelect — and
   * stashes the clicked bar's rect in a ref that `handleSelectShift` reads
   * synchronously afterward. `closest('button')` finds the bar element (each bar
   * renders as a `<button>`); a click that reaches onSelect without a bar
   * ancestor shouldn't happen (only TimelineBar calls onSelect), but if it did,
   * the popover still opens, anchored on the legacy zero-size fallback trigger.
   */
  const pendingAnchorRectRef = useRef<DOMRect | null>(null);
  const handleLanesClickCapture = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    const barEl = (event.target as HTMLElement).closest('button');
    pendingAnchorRectRef.current = barEl ? barEl.getBoundingClientRect() : null;
  }, []);
  const handleSelectShift = useCallback((shift: Shift) => {
    setActiveOverlay({ mode: 'edit', shift, anchorRect: pendingAnchorRectRef.current });
  }, []);

  /**
   * Paint-to-create commit (C2): a lane's paint gesture (drag/click) or its
   * visually-hidden "Add shift" button committed a range. Stage the `create`
   * overlay with that range + lane context. The `create` variant of
   * `ActiveOverlay` carries no `anchorRect` (the create form renders as a
   * centered Dialog, not an anchored popover — see `TimelineCreateDialog`);
   * that field only exists on the `edit` variant, still used by the popover.
   */
  const handlePaintCommit = useCallback((draft: PaintRange, laneContext: LanePaintContext) => {
    setActiveOverlay({ mode: 'create', draft, laneContext });
  }, []);

  /**
   * Gap-click commit (Stage E): a short (`delta < 0`) coverage-strip cell was
   * clicked. `mergeUnderStaffedRange` expands the clicked hour into the
   * contiguous understaffed run containing it (design doc §5 — adjacency is
   * computed within the single day-wide hourly status strip; the merged range
   * never crosses a covered/no-demand hour). Opens the same `create` overlay
   * as paint-to-create, but with `laneContext: null` — no lane context, so the
   * form's employee picker is unfiltered and position starts blank.
   */
  const handleGapClick = useCallback(
    (startMin: number) => {
      const range = mergeUnderStaffedRange(hourlySummary, startMin);
      setActiveOverlay({ mode: 'create', draft: range, laneContext: null });
    },
    [hourlySummary],
  );

  /**
   * Visible "Add shift" button (Fix 2): opens the same `create` overlay as
   * paint-to-create/gap-click, seeded with a default 10:00–18:00 range
   * clamped into the day's visible window, no lane context (unfiltered
   * employee picker, blank position). No `anchorRect` here: the create form
   * now renders as a centered `Dialog` (see `TimelineCreateDialog` in
   * TimelineShiftPopover.tsx) since the tall form's submit button was landing
   * below the viewport fold when anchored to a small trigger on short/laptop
   * screens.
   */
  const handleAddShiftClick = useCallback(() => {
    const range = clampRangeToWindow(DEFAULT_ADD_RANGE, model.window);
    setActiveOverlay({ mode: 'create', draft: range, laneContext: null });
  }, [model.window]);

  /**
   * Live drag-draft update (Stage D2): `TimelineBar` calls this on every
   * rAF-throttled pointermove frame with the in-flight range, and once more
   * with `null` when the gesture ends/cancels. Feeds `liveCoverage` above so
   * coverage recomputes live during the drag — lanes/window are unaffected.
   */
  const handleBarDraftChange = useCallback((shiftId: string, range: ShiftMinuteRange | null) => {
    setDragDraft(range ? { shiftId, startMin: range.startMin, endMin: range.endMin } : null);
  }, []);

  /**
   * Drag/resize release (Stage D3): builds ISO instants via `minutesToIso`
   * and routes through `guardShiftChange`. A published shift shows the
   * confirm dialog first; an unpublished shift runs straight away. Either
   * way `run` calls the same `validateAndUpdateTime` pipeline the edit
   * popover's Save uses. On success the draft is cleared (the mutation's own
   * optimistic `setQueriesData` update means the bar never jumps waiting for
   * a refetch). On pending conflicts/warnings, the draft is KEPT (so the bar
   * stays at the drafted position while the dialog is open) and the shared
   * `AvailabilityConflictDialog` opens; cancel snaps back by clearing the
   * draft, confirm force-applies the same ISO instants.
   */
  const handleBarDragCommit = useCallback(
    async (shiftId: string, range: ShiftMinuteRange) => {
      const shift = dayShifts.find((s) => s.id === shiftId);
      if (!shift) {
        setDragDraft(null);
        return;
      }

      const startIso = minutesToIso(selectedDay, range.startMin, tz);
      const endIso = minutesToIso(selectedDay, range.endMin, tz);
      const employeeName = employees.find((e) => e.id === shift.employee_id)?.name ?? '';

      await guardShiftChange({
        shiftId: shift.id,
        restaurantId,
        employeeName,
        run: async ({ allowPublished, notify }) => {
          const outcome = await validateAndUpdateTime({
            shift,
            startIso,
            endIso,
            businessDate: selectedDay,
            allowPublished,
          });

          if (outcome.updated) {
            setDragDraft(null);
            flashHighlight(shiftId);
            return { changeLogKey: updatedChangeLogKey(outcome.updatedAt) };
          }

          if (outcome.pendingConflicts?.length || outcome.pendingWarnings?.length) {
            setDragConflict({
              shift,
              startIso,
              endIso,
              conflicts: outcome.pendingConflicts ?? [],
              warnings: outcome.pendingWarnings ?? [],
              allowPublished,
              notify,
              employeeName,
            });
            // Nothing has committed yet — the conflict dialog still needs a
            // confirm. Tell the guard to skip its own notify step; the
            // confirm path below fires `notifyAfterDeferredCommit` once the
            // forced write actually lands.
            return { deferred: true };
          }

          // Validation failed outright (e.g. an interval-construction error)
          // with no pending issues to confirm — snap back rather than leave
          // a dangling draft.
          setDragDraft(null);
        },
      });
    },
    [
      dayShifts,
      selectedDay,
      tz,
      validateAndUpdateTime,
      flashHighlight,
      guardShiftChange,
      employees,
      restaurantId,
    ],
  );

  const handleDragConflictCancel = useCallback(() => {
    setDragConflict(null);
    setDragDraft(null);
  }, []);

  const handleDragConflictConfirm = useCallback(async () => {
    if (!dragConflict) return;
    const { shift, startIso, endIso, allowPublished, notify, employeeName } = dragConflict;
    const startedAt = new Date().toISOString();
    const outcome = await forceUpdateTime({ shift, startIso, endIso, businessDate: selectedDay, allowPublished });
    if (outcome.updated) {
      setDragConflict(null);
      setDragDraft(null);
      flashHighlight(shift.id);
      if (notify) {
        await notifyAfterDeferredCommit({
          shiftId: shift.id,
          employeeName,
          startedAt,
          changeLogKey: updatedChangeLogKey(outcome.updatedAt),
        });
      }
    }
  }, [dragConflict, forceUpdateTime, selectedDay, flashHighlight, notifyAfterDeferredCommit]);

  const dragConflictData: ConflictDialogData | null = dragConflict
    ? {
        employeeName: employees.find((e) => e.id === dragConflict.shift.employee_id)?.name ?? 'This employee',
        conflicts: dragConflict.conflicts,
        warnings: dragConflict.warnings,
      }
    : null;

  /**
   * Resolve the `create` overlay into `TimelineShiftPopover`'s `createDraft`
   * prop: the lane's grouping key maps to `laneContext.position` when grouped
   * by position, or `laneContext.area` when grouped by area (a shift's area
   * is derived from its employee, never stored directly — see the design
   * doc's "Paint-to-create + quick-add popover" section). `buildDraftShiftValues`
   * derives the initial editor values (+ prefilled position) from the
   * committed minute range.
   *
   * Gap-click (Stage E) commits with `laneContext: null` — no lane, so both
   * `position` and `area` resolve to `null` (employee picker unfiltered,
   * position starts blank; `TimelineShiftEditor`/`TimelineCreatePopoverContent`
   * already treat `laneContext.position`/`.area` as optional/nullable).
   */
  const createDraft: TimelineCreateDraft | null = useMemo(() => {
    if (activeOverlay?.mode !== 'create') return null;

    const laneKey = activeOverlay.laneContext?.key ?? null;
    const resolvedLaneContext = resolveLaneContext(laneKey, groupBy);

    return {
      values: buildDraftShiftValues(activeOverlay.draft, { laneContext: resolvedLaneContext }),
      laneContext: resolvedLaneContext,
      businessDate: selectedDay,
    };
  }, [activeOverlay, groupBy, selectedDay]);

  /**
   * Edit-mode Save success (Fix 3): flashes the transient highlight on the
   * edited shift's bar. Never fired for create — `TimelineShiftPopover` only
   * calls `onSaved` from its edit-mode Save/confirm-conflicts success paths.
   */
  const handleShiftSaved = useCallback(
    (shift: Shift) => {
      flashHighlight(shift.id);
    },
    [flashHighlight],
  );

  // ── Loading state ──────────────────────────────────────────────────────────
  // Mirrors the loaded-data layout (design doc §States "Loading", resolution #9):
  // day-picker row -> [slider panel -> chart -> axis -> lane rows] alongside a
  // pinned receipt column, matching the real SplhSlider/CoverageChart/
  // TimelineAxis/CoverageReceipt arrangement so nothing jump-shifts once data
  // lands.
  if (loading) {
    return (
      <div className="space-y-3" aria-busy="true" aria-label="Loading timeline">
        <div className="flex items-center gap-2">
          {['s0','s1','s2','s3','s4','s5','s6'].map((k) => (
            <Skeleton key={k} className="h-8 w-16 rounded-lg" />
          ))}
        </div>

        <div className="flex flex-col gap-3 lg:flex-row lg:items-start">
          {/* Scrollable chart column: slider panel -> chart -> axis -> lanes */}
          <div className="flex-1 min-w-0 space-y-2">
            <Skeleton
              data-testid="skeleton-splh-slider"
              className="h-16 w-full rounded-xl"
            />
            <Skeleton
              data-testid="skeleton-coverage-chart"
              className="h-40 w-full rounded-xl"
            />
            <Skeleton
              data-testid="skeleton-timeline-axis"
              className="h-6 w-full rounded-lg"
            />
            {['l0','l1','l2'].map((k) => (
              <Skeleton key={k} className="h-10 w-full rounded-xl" />
            ))}
          </div>

          {/* Pinned receipt column — same lg:w-[320px] lg:shrink-0 contract
              as the real CoverageReceipt panel. */}
          <div
            data-testid="skeleton-receipt-column"
            className="lg:w-[320px] lg:shrink-0"
          >
            <Skeleton
              data-testid="skeleton-coverage-receipt"
              className="h-64 w-full rounded-xl"
            />
          </div>
        </div>
      </div>
    );
  }

  // ── Error state ────────────────────────────────────────────────────────────
  if (error) {
    return (
      <div className="flex flex-col items-center justify-center py-16 text-center">
        <div className="h-10 w-10 rounded-xl bg-destructive/10 flex items-center justify-center mb-3">
          <CalendarOff className="h-5 w-5 text-destructive" />
        </div>
        <p className="text-[15px] font-medium text-foreground">Failed to load timeline</p>
        <p className="text-[13px] text-muted-foreground mt-1">{error.message}</p>
      </div>
    );
  }

  // ── Day selector + group-by controls ──────────────────────────────────────
  const controls = (
    <div className="flex flex-wrap items-center justify-between gap-3 pb-2 border-b border-border/40">
      {/* Day selector — fieldset/legend provides a semantic group for the day buttons */}
      <fieldset aria-label="Select day" className="flex items-center gap-1 overflow-x-auto pb-0.5 border-0 p-0 m-0">
        {weekDays.map((day) => (
          <button
            key={day}
            type="button"
            onClick={() => setSelectedDay(day)}
            aria-pressed={day === selectedDay}
            className={`
              shrink-0 px-3 min-h-8 py-1 flex flex-col items-center justify-center rounded-lg text-[12px] font-medium transition-colors
              ${day === selectedDay
                ? 'bg-foreground text-background'
                : 'text-muted-foreground hover:text-foreground hover:bg-muted/50'
              }
            `}
          >
            {formatDayLabel(day).split(',')[0]}
            {renderDayFooter?.(day, day === selectedDay)}
          </button>
        ))}
      </fieldset>

      <div className="flex items-center gap-2">
        {/* Group-by toggle */}
        <ToggleGroup
          type="single"
          value={groupBy}
          onValueChange={(v) => { if (v === 'area' || v === 'position') setGroupBy(v); }}
          className="h-8"
          aria-label="Group shifts by"
        >
          <ToggleGroupItem value="area" className="h-8 px-3 text-[12px]">
            Area
          </ToggleGroupItem>
          <ToggleGroupItem value="position" className="h-8 px-3 text-[12px]">
            Position
          </ToggleGroupItem>
        </ToggleGroup>

        {/* Visible "Add shift" button (Fix 2) — opens the create overlay for
            the selected day with a default 09:00-17:00 range, no lane context. */}
        <button
          type="button"
          onClick={handleAddShiftClick}
          className="h-9 px-4 rounded-lg bg-foreground text-background hover:bg-foreground/90 text-[13px] font-medium inline-flex items-center gap-1.5"
        >
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          Add shift
        </button>
      </div>
    </div>
  );

  // ── Empty-lane sentinel: shown inside the data layout when no shifts exist ───
  // We do NOT bail out early here: even with zero lanes, the coverage panel must
  // render so managers can see demand shortfalls on a fully unstaffed day.
  // The empty state message is inlined below the coverage panel instead.
  const noShiftsMessage =
    model.lanes.length === 0 ? (
      <div className="flex flex-col items-center justify-center py-16 text-center">
        <div className="h-10 w-10 rounded-xl bg-muted/50 flex items-center justify-center mb-3">
          <CalendarOff className="h-5 w-5 text-muted-foreground" />
        </div>
        <p className="text-[15px] font-medium text-foreground">No shifts scheduled</p>
        <p className="text-[13px] text-muted-foreground mt-1">
          Switch to Plan to add coverage.
        </p>
      </div>
    ) : null;

  // ── Data state — full timeline ─────────────────────────────────────────────
  return (
    <div className="space-y-3">
      {controls}

      {/* Coverage panel + timeline: the scrollable chart/axis/lanes column on
          the left, the pinned CoverageReceipt outside the horizontal scroll
          on the right (stacked below on narrow/mobile viewports) — design doc
          §E "new flex layout". */}
      <div className="flex flex-col gap-3 lg:flex-row lg:items-start">
        {/* Horizontally-scrollable plot region */}
        <div className="flex-1 min-w-0 overflow-x-auto rounded-xl border border-border/40">
          <div style={{ minWidth: `max(100%, ${plotMinWidth}px)` }}>

            {/* Coverage panel — verdict/demand-info header → chart → area
                strips. No horizontal padding here: `CoverageChart` carries its
                own internal `pl`-equivalent gutter (see below), while
                `AreaCoverageStrips` (which has no gutter of its own) still
                needs its `pl-[120px]` wrapper to start at the same left
                offset as `TimelineAxis` and the shift lanes below, so the
                chart/strips/axis all share one x-scale. */}
            <div className="pt-4 pb-1 space-y-3 px-0">
              {/* Chart header: plain-language verdict + demand explainer
                  (folds CoverageVerdict/CoverageDemandInfo directly above the
                  chart now that the old Area/Delta view toggle is gone). */}
              <div className="flex items-start justify-between gap-3 flex-wrap px-4">
                <CoverageVerdict verdict={verdict} />
                <CoverageDemandInfo />
              </div>

              {/* On-chart SPLH slider + implied-labor readout (design doc §B)
                  — sits above the chart. Hidden entirely when there's no
                  target to preview yet (`activeSettings` not loaded), same as
                  the design doc's "No demand configured" state. Save is
                  gated to owner/manager/operations_manager (Stage 5.3); the
                  live preview + Reset stay available to every role. */}
              {targetSplh !== null && (
                <div className="mx-4 rounded-xl border border-border/40 bg-muted/30 p-4">
                  <SplhSlider
                    value={sliderTarget ?? targetSplh}
                    wage={avgWage}
                    hasWageData={hasWageData}
                    targetLaborPct={targetLaborPct}
                    canSave={canSaveSplhTarget}
                    isSaving={isSaving}
                    onChange={handleSplhChange}
                    onSave={handleSplhSave}
                    onReset={handleSplhReset}
                  />
                </div>
              )}

              {/* Coverage chart — no external offset here: CoverageChart already
                  renders its own internal sticky `w-[120px]` y-axis gutter
                  before its plot region (design doc §Design-review resolutions
                  #3), so wrapping it in an extra `pl-[120px]` would double the
                  offset and misalign the chart's columns against the axis
                  ticks/lanes below. */}
              <CoverageChart
                hours={hourlySummary}
                minStaff={minStaff}
                minToPct={minToPct}
                selectedStartMin={selectedHour?.startMin ?? null}
                onSelect={setSelectedStartMin}
                onQuickAdd={handleGapClick}
              />

              {/* Per-area scheduled strips — only when grouped by area */}
              {groupBy === 'area' && (
                <div className="pl-[120px]">
                  <AreaCoverageStrips areas={areaCoverage} />
                </div>
              )}
            </div>

            {/* Hour axis */}
            <div className="relative pl-[120px]">
              <TimelineAxis window={model.window} minToPct={minToPct} />
            </div>

            {/* Lanes + NowIndicator overlay, or empty-day message */}
            {noShiftsMessage ?? (
              <div className="relative" onClickCapture={handleLanesClickCapture}>
                {/* NowIndicator sits over the lanes plot region, offset for label column */}
                <div className="absolute top-0 bottom-0 left-[120px] right-0 pointer-events-none">
                  <NowIndicator
                    dateStr={selectedDay}
                    tz={tz}
                    window={model.window}
                    minToPct={minToPct}
                  />
                </div>

                {model.lanes.map((lane) => (
                  <TimelineLane
                    key={lane.key}
                    lane={lane}
                    minToPct={minToPct}
                    window={model.window}
                    onSelect={handleSelectShift}
                    onPaintCommit={handlePaintCommit}
                    onBarDraftChange={handleBarDraftChange}
                    onBarDragCommit={handleBarDragCommit}
                    highlightedShiftId={recentlyChangedShiftId}
                    availabilityByEmployee={availabilityByEmployee}
                    dateStr={selectedDay}
                    tz={tz}
                  />
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Pinned receipt — outside the scrollable region so it never scrolls
            out of view horizontally; stacks below the chart on mobile
            (design doc §E/§C). Hidden only when there's no coverage data at
            all (`pickDefaultHour` returns null for an empty hourlySummary). */}
        {selectedHour && (
          <div className="lg:w-[320px] lg:shrink-0">
            <CoverageReceipt
              hour={selectedHour}
              minStaff={minStaff}
              weekdayKey={weekdayKey}
              wage={avgWage}
              hasWageData={hasWageData}
              lookbackWeeks={lookbackWeeks}
              onQuickAdd={handleGapClick}
            />
          </div>
        )}
      </div>

      {/* Single popover instance per CLAUDE.md pattern — driven entirely by the
          activeOverlay union so edit/create/null are mutually exclusive. */}
      <TimelineShiftPopover
        activeShift={activeOverlay?.mode === 'edit' ? activeOverlay.shift : null}
        createDraft={createDraft}
        anchorRect={activeOverlay?.mode === 'edit' ? activeOverlay.anchorRect : null}
        tz={tz}
        dateStr={selectedDay}
        employees={employees}
        restaurantId={restaurantId}
        existingShifts={shifts}
        onClose={handlePopoverClose}
        validateAndUpdateTime={validateAndUpdateTime}
        forceUpdateTime={forceUpdateTime}
        validateAndUpdateShift={validateAndUpdateShift}
        forceUpdateShift={forceUpdateShift}
        validateAndCreateAtTime={validateAndCreateAtTime}
        forceCreateAtTime={forceCreateAtTime}
        onDelete={deleteShiftWithUndo}
        onSaved={handleShiftSaved}
        validationResult={validationResult}
        clearValidation={clearValidation}
        guardShiftChange={guardShiftChange}
        notifyAfterDeferredCommit={notifyAfterDeferredCommit}
      />

      {/* Drag-commit conflict dialog (Stage D3) — the same AvailabilityConflictDialog
          the edit popover stacks, mounted separately here since a bar drag never
          opens the popover. Mutually exclusive with the popover's own instance in
          practice: dragging a bar doesn't set activeOverlay. */}
      <AvailabilityConflictDialog
        open={dragConflict !== null}
        data={dragConflictData}
        timezone={tz}
        onConfirm={handleDragConflictConfirm}
        onCancel={handleDragConflictCancel}
      />
    </div>
  );
}
