import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '@/hooks/useAuth';
import { useRestaurantContext } from '@/contexts/RestaurantContext';
import { useEmployees } from '@/hooks/useEmployees';
import { useTimePunches } from '@/hooks/useTimePunches';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Checkbox } from '@/components/ui/checkbox';
import { format, startOfDay, endOfDay } from 'date-fns';
import { useToast } from '@/hooks/use-toast';
import { useTipPoolSettings, type TipSource, type ShareMethod, type SplitCadence, type PoolingModel } from '@/hooks/useTipPoolSettings';
import { useTipContributionPools } from '@/hooks/useTipContributionPools';
import { useTipSplits, type TipSplitWithItems } from '@/hooks/useTipSplits';
import { useTipSplitParticipants } from '@/hooks/useTipSplitParticipants';
import { useResetOnChange } from '@/hooks/useResetOnChange';
import { useSeededExclusions } from '@/hooks/useSeededExclusions';
import { useTipPayouts, type CreatePayoutsInput } from '@/hooks/useTipPayouts';
import { usePOSTipsForDate } from '@/hooks/usePOSTips';
import { useAutoSaveTipSettings } from '@/hooks/useAutoSaveTipSettings';
import { useTipServerEarnings } from '@/hooks/useTipServerEarnings';
import { useDebouncedValue } from '@/hooks/useDebouncedValue';
import { TipReviewScreen } from '@/components/tips/TipReviewScreen';
import { TipEntryDialog } from '@/components/tips/TipEntryDialog';
import { TipServerEntrySheet } from '@/components/tips/TipServerEntrySheet';
import { POSTipImporter } from '@/components/tips/POSTipImporter';
import { EmployeeDeclaredTips } from '@/components/tips/EmployeeDeclaredTips';
import { DisputeManager } from '@/components/tips/DisputeManager';
import { RecentTipSplits } from '@/components/tips/RecentTipSplits';
import { TipHistoricalEntry } from '@/components/tips/TipHistoricalEntry';
import { TipDraftsList } from '@/components/tips/TipDraftsList';
import { TipPeriodTimeline } from '@/components/tips/TipPeriodTimeline';
import { TipPeriodSummary } from '@/components/tips/TipPeriodSummary';
import { TipPayoutSheet } from '@/components/tips/TipPayoutSheet';
import { LockPeriodDialog } from '@/components/tips/LockPeriodDialog';
import { TipPoolSettingsDialog } from '@/components/tips/TipPoolSettingsDialog';
import { TipDistribution } from '@/components/tips/TipDistribution';
import {
  MissingTipParticipantsDialog,
  NewlyAddedBadge,
  TipAutoAddedBanner,
  TipExclusionReasonDialog,
  TipExclusionsErrorAlert,
  TipLeftOutList,
} from '@/components/tips/TipParticipantNotices';
import { formatCurrencyFromCents, formatAppliedRuleLabel, ruleAppliesTo, calculateTipSplitByHours, calculateTipSplitByRole, filterTipEligible, calculateTipSplitEven, calculatePercentagePoolAllocations, calculateTipSplitWithGuarantees, type PercentageAllocationResult, type GuaranteedParticipant, type RoleAllocationRule, type TipShare } from '@/utils/tipPooling';
import { hoursFromPunches, mergeManualHours } from '@/utils/tipHours';
import { hasTipHours, missingTipParticipants, resolveTipParticipants, type MissingTipParticipant } from '@/utils/tipParticipants';
import {
  eligibleSignature,
  exclusionsSaveBlock,
  exclusionsToSend,
  hoursSignature,
  isTipGridEmployee,
  leftOutWithReason,
  reasonedExclusionIds,
  tipBannerEmployeeIds,
  type SplitExcluded,
} from '@/utils/tipExclusions';
import { shouldHydrateTipSettings, tipSettingsKey, type TipSettingsFields } from '@/utils/tipSettingsSync';
import { bufferPunchFetchRange } from '@/utils/punchWindow';
import { Info, Settings, RefreshCw, Clock, DollarSign } from 'lucide-react';
import { supabase } from '@/integrations/supabase/client';

const defaultWeights: Record<string, number> = {
  'Server': 1,
  'Bartender': 1,
  'Runner': 1,
  'Host': 1,
};

type ViewMode = 'overview' | 'daily' | 'distribution';

type ShareRow = { employeeId: string; name: string; amountCents: number };

export function Tips() {
  // ============ Context Hooks ============
  const { loading } = useAuth();
  const { selectedRestaurant } = useRestaurantContext();
  const restaurantId = selectedRestaurant?.restaurant_id || null;
  const { toast } = useToast();

  // ============ State Hooks ============
  const [showSetup, setShowSetup] = useState(false);
  const [lockDialogOpen, setLockDialogOpen] = useState(false);
  const [viewMode, setViewMode] = useState<ViewMode>('overview');
  const [selectedDate, setSelectedDate] = useState(new Date());
  const [periodOffset, setPeriodOffset] = useState(0); // 0 = current week, -1 = previous, +1 = next
  const [payoutSheetSplit, setPayoutSheetSplit] = useState<TipSplitWithItems | null>(null);

  // ============ Memoized Date Calculations ============
  // Period dates for Overview mode (weekly view, Monday start to align with payroll)
  const { periodStart, periodEnd, periodStartStr, periodEndStr } = useMemo(() => {
    const now = new Date();
    const day = now.getDay();
    // Calculate days since Monday (Monday = 0, Tuesday = 1, ..., Sunday = 6)
    const daysSinceMonday = day === 0 ? 6 : day - 1;
    const baseStart = new Date(now);
    baseStart.setDate(now.getDate() - daysSinceMonday); // Monday as start
    baseStart.setHours(0, 0, 0, 0);

    const start = new Date(baseStart);
    start.setDate(baseStart.getDate() + periodOffset * 7);

    const end = new Date(start);
    end.setDate(start.getDate() + 6);
    end.setHours(23, 59, 59, 999);

    return {
      periodStart: start,
      periodEnd: end,
      periodStartStr: format(start, 'yyyy-MM-dd'),
      periodEndStr: format(end, 'yyyy-MM-dd'),
    };
  }, [periodOffset]);

  // Selected date for Daily Entry mode
  const today = format(selectedDate, 'yyyy-MM-dd');
  // Use local timezone-aware boundaries to match TimePunchesManager behavior
  const todayStart = useMemo(() => startOfDay(selectedDate), [selectedDate]);
  const todayEnd = useMemo(() => endOfDay(selectedDate), [selectedDate]);

  // ============ Data Fetching Hooks ============
  const { employees, loading: employeesLoading } = useEmployees(restaurantId, { status: 'active' });
  const {
    settings,
    updateSettings,
    isUpdating: isUpdatingSettings,
    isLoading: settingsLoading,
  } = useTipPoolSettings(restaurantId);
  const {
    pools: contributionPools,
    createPool,
    updatePool,
    deletePool,
    totalContributionPercentage,
  } = useTipContributionPools(restaurantId, settings?.id ?? null);
  // Fetch punches for the selected service day, widened by the overnight buffer
  // so a shift that clocks out after midnight is paired whole. Hours are then
  // attributed to the clock-in day via calculateWorkedHoursForClockInDay.
  const { fetchStart: punchFetchStart, fetchEnd: punchFetchEnd } = useMemo(
    () => bufferPunchFetchRange(todayStart, todayEnd),
    [todayStart, todayEnd],
  );
  const { punches } = useTimePunches(restaurantId, undefined, punchFetchStart, punchFetchEnd);

  // Query for Daily Entry mode - single day
  const {
    saveTipSplit,
    isSaving,
    splits: dailySplits,
    isSuccess: dailySplitsLoaded,
    error: dailySplitsError,
    refetch: refetchDailySplits,
  } = useTipSplits(restaurantId, today, today);

  // Query for Overview mode - full period range
  const {
    splits: periodSplits,
    isLoading: periodSplitsLoading,
    error: periodSplitsError,
  } = useTipSplits(restaurantId, periodStartStr, periodEndStr);

  // Payouts for the current period
  const {
    payouts,
    createPayouts,
    isCreating: isCreatingPayouts,
    deletePayout,
    isLoading: payoutsLoading,
    error: payoutsError,
  } = useTipPayouts(restaurantId, periodStartStr, periodEndStr);

  // Use appropriate splits based on view mode. Daily Entry is the only mode
  // scoped to a single day (today); Overview and Distribution both operate
  // on the full period.
  const splits = viewMode === 'daily' ? dailySplits : periodSplits;

  // Get existing split ID for current day (used for saving server earnings)
  const currentDaySplitId = useMemo(() => {
    return dailySplits?.find(s => s.split_date === today)?.id ?? null;
  }, [dailySplits, today]);

  // Server earnings hook for percentage contribution model
  const { saveServerEarnings } = useTipServerEarnings(currentDaySplitId);

  // ============ Computed Values ============
  // Period validation stats for lock button
  const periodValidation = useMemo(() => {
    if (!periodSplits) {
      return { canLock: false, approved: 0, drafts: 0, withShares: 0, total: 0 };
    }

    const relevantSplits = periodSplits.filter(s => {
      const d = new Date(s.split_date + 'T00:00:00');
      return d >= periodStart && d <= periodEnd && s.status !== 'archived';
    });

    const approved = relevantSplits.filter(s => s.status === 'approved');
    const drafts = relevantSplits.filter(s => s.status === 'draft');
    const withShares = approved.filter(s => s.items && s.items.length > 0);

    return {
      canLock: approved.length > 0 && drafts.length === 0 && withShares.length === approved.length,
      approved: approved.length,
      drafts: drafts.length,
      withShares: withShares.length,
      total: relevantSplits.length,
    };
  }, [periodSplits, periodStart, periodEnd]);

  // ============ Handlers ============
  // A user-initiated date change starts the new date fresh: drop manual-edit
  // tracking so hours re-derive from the newly-selected date's punches.
  const handleSelectDate = (date: Date) => {
    setSelectedDate(date);
    setIsResumingDraft(false);   // Allow Effect 2 to repopulate from the new date's punches
    setAutoCalculatedHours({});
    setHoursByEmployee({});
    resetSplitExclusions(null);
  };

  // Navigate to Daily Entry for a specific day (from Overview timeline click)
  const handleDayClick = (date: Date) => {
    handleSelectDate(date);
    setViewMode('daily');
  };

  // Open payout sheet for a specific split
  const handleRecordPayout = (split: TipSplitWithItems) => {
    setPayoutSheetSplit(split);
  };

  // Confirm payout creation
  const handleConfirmPayout = async (input: CreatePayoutsInput) => {
    try {
      await createPayouts(input);
      setPayoutSheetSplit(null);
    } catch {
      // Error already surfaced via mutation's onError toast; keep sheet open for retry
    }
  };

  // Lock all approved splits in the period (creates payroll snapshot)
  const handleLockPeriod = async () => {
    if (!restaurantId || !periodSplits) return;

    // Only lock approved splits that have employee shares
    const splitsToLock = periodSplits.filter(s => {
      const d = new Date(s.split_date + 'T00:00:00');
      return d >= periodStart && d <= periodEnd &&
        s.status === 'approved' &&
        s.items && s.items.length > 0;
    });

    if (splitsToLock.length === 0) {
      toast({
        title: 'Cannot lock period',
        description: 'No approved tips with employee allocations found.',
        variant: 'destructive',
      });
      return;
    }

    for (const split of splitsToLock) {
      await supabase
        .from('tip_splits')
        .update({ status: 'archived' })
        .eq('id', split.id);
    }

    setLockDialogOpen(false);
    toast({
      title: 'Period locked for payroll',
      description: `${splitsToLock.length} day(s) locked. Tips are now included in payroll.`,
    });
  };

  const { tipData: posTipData, hasTips: hasPOSTips } = usePOSTipsForDate(restaurantId, today);

  const [tipSource, setTipSource] = useState<TipSource>(settings?.tip_source || 'manual');
  const [shareMethod, setShareMethod] = useState<ShareMethod>(settings?.share_method || 'hours');
  const [splitCadence, setSplitCadence] = useState<SplitCadence>(settings?.split_cadence || 'daily');
  const [poolingModel, setPoolingModel] = useState<PoolingModel>(settings?.pooling_model || 'full_pool');
  const [tipAmount, setTipAmount] = useState<number | null>(null);
  const [hoursByEmployee, setHoursByEmployee] = useState<Record<string, string>>({});
  const [isResumingDraft, setIsResumingDraft] = useState(false);
  const [autoCalculatedHours, setAutoCalculatedHours] = useState<Record<string, boolean>>({}); // Track which hours are auto-calculated
  // Latest autoCalculatedHours, read inside Effect 2's setState updater WITHOUT adding
  // it as an effect dependency (which would re-run the effect on every keystroke).
  // Mutating a ref in the render body is the standard "latest ref" idiom and is
  // StrictMode-safe for read-only data.
  const autoCalculatedHoursRef = useRef(autoCalculatedHours);
  autoCalculatedHoursRef.current = autoCalculatedHours;
  const [roleWeights, setRoleWeights] = useState<Record<string, number>>(settings?.role_weights || defaultWeights);
  const [rolePercentages, setRolePercentages] = useState<Record<string, RoleAllocationRule>>(
    settings?.role_percentages || {},
  );
  const [selectedEmployees, setSelectedEmployees] = useState<Set<string>>(new Set());
  // Per-split include state. It is separate from selectedEmployees, which is
  // the saved team list and autosaves to tip_pool_settings.
  const [splitExcluded, setSplitExcluded] = useState<SplitExcluded>({});
  const [resumedSplitId, setResumedSplitId] = useState<string | null>(null);
  const [pendingExclusion, setPendingExclusion] = useState<{ id: string; name: string } | null>(null);
  const [missingPrompt, setMissingPrompt] = useState<{
    status: 'approved' | 'draft';
    shares: ShareRow[];
    missing: MissingTipParticipant[];
    /** The hours when the prompt opened. The shares belong to these hours. */
    hoursKey: string;
    /** The tip-eligible people when the prompt opened. */
    eligibleKey: string;
  } | null>(null);
  // Bumped by "Add them". It is the review screen key, so the screen mounts
  // again and drops any hand edit that set a person to $0.
  const [shareResetKey, setShareResetKey] = useState(0);
  const [showReview, setShowReview] = useState(false);
  const [serverEntryOpen, setServerEntryOpen] = useState(false);
  const [percentageResult, setPercentageResult] = useState<PercentageAllocationResult | null>(null);

  const eligibleEmployees = useMemo(() => filterTipEligible(employees), [employees]);

  // Key of the local settings state, synced in the render body (the same
  // "latest ref" idiom as autoCalculatedHoursRef) so the hydration effect can
  // read it without a re-run on every edit.
  const localSettingsKeyRef = useRef('');
  localSettingsKeyRef.current = tipSettingsKey({
    tipSource,
    shareMethod,
    splitCadence,
    poolingModel,
    roleWeights,
    rolePercentages,
    enabledEmployeeIds: selectedEmployees,
  });
  // Key of the last settings row copied into local state. null = none yet for
  // this restaurant.
  const hydratedSettingsKeyRef = useRef<string | null>(null);
  useEffect(() => {
    hydratedSettingsKeyRef.current = null;
  }, [restaurantId]);

  useEffect(() => {
    if (settings === undefined) return; // query not resolved yet

    const incoming = {
      tipSource: settings?.tip_source || 'manual',
      shareMethod: settings?.share_method || 'hours',
      splitCadence: settings?.split_cadence || 'daily',
      poolingModel: settings?.pooling_model || 'full_pool',
      roleWeights: settings?.role_weights || defaultWeights,
      rolePercentages: settings?.role_percentages || {},
      enabledEmployeeIds: settings?.enabled_employee_ids ?? [],
    } satisfies TipSettingsFields;
    const incomingKey = tipSettingsKey(incoming);

    // Do not copy a refetched row over an edit the autosave has not written yet.
    if (
      !shouldHydrateTipSettings({
        lastHydratedKey: hydratedSettingsKeyRef.current,
        localKey: localSettingsKeyRef.current,
        incomingKey,
      })
    ) {
      return;
    }
    hydratedSettingsKeyRef.current = incomingKey;

    if (settings) {
      setTipSource(incoming.tipSource);
      setShareMethod(incoming.shareMethod);
      setSplitCadence(incoming.splitCadence);
      setRoleWeights(incoming.roleWeights);
      setRolePercentages(incoming.rolePercentages);
      setPoolingModel(incoming.poolingModel);
      if (settings.enabled_employee_ids?.length) {
        setSelectedEmployees(new Set(settings.enabled_employee_ids));
      }
    }
  }, [settings]);

  // Auto-calculate hours from time punches when share method is 'hours'
  useEffect(() => {
    if (shareMethod !== 'hours' || !punches?.length) return;

    const calculatedHours = hoursFromPunches(
      eligibleEmployees.map(emp => emp.id),
      punches,
      todayStart,
      todayEnd,
    );

    if (Object.keys(calculatedHours).length > 0) {
      // Track which entries are actually written vs preserved (manual).
      // Must be computed inside the updater so it reflects the same prev snapshot.
      const writtenFlags: Record<string, boolean> = {};
      setHoursByEmployee(prev => {
        const updated = { ...prev };
        // Only update values that haven't been manually edited
        Object.keys(calculatedHours).forEach(empId => {
          if (!prev[empId] || prev[empId] === '0') {
            updated[empId] = calculatedHours[empId];
            writtenFlags[empId] = true;
          }
          // If autoCalculated[empId] is already explicitly false (manual edit),
          // do NOT promote it back to true — respect the user's override.
        });
        return updated;
      });
      // Only mark entries that were actually written as auto-calculated;
      // preserve any existing explicit-false (manually edited) flags.
      if (Object.keys(writtenFlags).length > 0) {
        setAutoCalculatedHours(prev => ({ ...prev, ...writtenFlags }));
      }
    }
  }, [punches, shareMethod, todayStart, todayEnd, eligibleEmployees]);

  useEffect(() => {
    if (eligibleEmployees.length && !settings?.enabled_employee_ids?.length) {
      setSelectedEmployees(new Set(eligibleEmployees.map(e => e.id)));
    }
    
    // Resuming a saved split: keep its saved hours, and fill punch hours only
    // for eligible employees with no saved item, so a reopened split picks
    // up a person who was missed.
    if (isResumingDraft) {
      const fromPunches = hoursFromPunches(eligibleEmployees.map(emp => emp.id), punches, todayStart, todayEnd);
      setHoursByEmployee(prev => {
        const missing = Object.keys(fromPunches).filter(id => !(id in prev));
        if (missing.length === 0) return prev;
        const next = { ...prev };
        missing.forEach(id => { next[id] = fromPunches[id]; });
        return next;
      });
      return;
    }
    
    // Refresh punch-derived hours with the SAME rule as Effect 1 and the
    // Recalculate button. A second pairing rule here once wrote "0.00" over
    // their values: useTimePunches returns punches newest first, and that rule
    // looked for each clock_out after its clock_in in array order.
    // An employee with no punches gets '0'.
    const punchDerived: Record<string, string> = {
      ...Object.fromEntries(eligibleEmployees.map(emp => [emp.id, '0'])),
      ...hoursFromPunches(eligibleEmployees.map(emp => emp.id), punches, todayStart, todayEnd),
    };

    // Refresh punch-derived hours but NEVER clobber a value the manager typed.
    // (Effect 1 uses a value-based bootstrap guard; this flag-based guard is the
    // full-refresh equivalent — intentionally different predicates.)
    setHoursByEmployee(prev =>
      mergeManualHours(punchDerived, prev, autoCalculatedHoursRef.current),
    );
  }, [eligibleEmployees, settings, punches, isResumingDraft, todayStart, todayEnd]);

  const shareMethodLabels: Record<ShareMethod, string> = {
    hours: 'By hours worked',
    role: 'By role',
    manual: 'Manual',
  };

  const splitCadenceLabels: Record<SplitCadence, string> = {
    daily: 'Every day',
    weekly: 'Every week',
    shift: 'Per shift',
  };

  const numericHours = useMemo(() => {
    const out: Record<string, number> = {};
    Object.entries(hoursByEmployee).forEach(([id, value]) => {
      out[id] = Number.parseFloat(value || '0') || 0;
    });
    return out;
  }, [hoursByEmployee]);

  const exclusionSplitId = resumedSplitId ?? currentDaySplitId;
  const {
    previousSplitEmployeeIds,
    isPreviousLoading,
    previousError,
    savedExclusions,
    isExclusionsSuccess,
    exclusionsError,
    refetchExclusions,
  } = useTipSplitParticipants(restaurantId, today, exclusionSplitId);

  // Seed the stored exclusions once per saved split (resume or reload). A
  // save before the seed would delete the stored reasons.
  const {
    pending: exclusionsPending,
    resetSeed: resetExclusionSeed,
    markTouched: markExclusionTouched,
  } = useSeededExclusions({
    splitId: exclusionSplitId,
    isSuccess: isExclusionsSuccess,
    error: exclusionsError,
    savedExclusions,
    setSplitExcluded,
  });
  // With no split id, the stored rows are unknown (null): the save then
  // sends the list, so a "Put back" deletes a stored row.
  const storedExclusionCount = exclusionSplitId ? savedExclusions.length : null;
  // True after the user includes or leaves out a person for this split. With
  // no split id, only a changed list replaces the stored rows of that date.
  const [exclusionsChanged, setExclusionsChanged] = useState(false);
  const noteExclusionChange = (employeeId: string) => {
    markExclusionTouched(employeeId);
    setExclusionsChanged(true);
  };

  /**
   * Start the exclusions of a new split: drop the include state of the last
   * split, seed again, and point the seed at `nextSplitId` (null: today's
   * split). A missed step leaks the exclusions of one split into another.
   */
  const resetSplitExclusions = (nextSplitId: string | null) => {
    setSplitExcluded({});
    setExclusionsChanged(false);
    resetExclusionSeed();
    setResumedSplitId(nextSplitId);
  };

  // A resumed split and its exclusions belong to one restaurant. Clear them
  // when the user picks another restaurant.
  useResetOnChange(restaurantId, () => resetSplitExclusions(null));

  const resolvedParticipants = useMemo(
    () =>
      resolveTipParticipants({
        employees: eligibleEmployees,
        savedTeamIds: Array.from(selectedEmployees),
        hoursByEmployee: numericHours,
        excludedIds: Object.keys(splitExcluded),
        // The badge waits for the previous split. On error, no badge.
        previousSplitEmployeeIds: isPreviousLoading || previousError ? null : previousSplitEmployeeIds,
      }),
    [eligibleEmployees, selectedEmployees, numericHours, splitExcluded, isPreviousLoading, previousError, previousSplitEmployeeIds],
  );

  const participants = useMemo(() => {
    const selected = new Set(resolvedParticipants.selectedIds);
    return eligibleEmployees.filter(e => selected.has(e.id));
  }, [eligibleEmployees, resolvedParticipants]);

  // The hours grid: everyone in the split, the saved team, and everyone left
  // out (shown muted, so they can be put back).
  const hoursGridEmployees = useMemo(() => {
    const ctx = {
      selectedIds: new Set(resolvedParticipants.selectedIds),
      savedTeamIds: selectedEmployees,
      excluded: splitExcluded,
      hoursByEmployee: numericHours,
    };
    return eligibleEmployees.filter(e => isTipGridEmployee(e.id, ctx));
  }, [eligibleEmployees, resolvedParticipants, selectedEmployees, splitExcluded, numericHours]);

  const newlyAddedIds = useMemo(() => new Set(resolvedParticipants.newlyAddedIds), [resolvedParticipants]);
  // On a previous-split read error, the banner names everyone the system
  // added, with no badges.
  const bannerNames = useMemo(() => {
    const ids = new Set(tipBannerEmployeeIds(resolvedParticipants, !!previousError));
    return eligibleEmployees.filter(e => ids.has(e.id)).map(e => e.name);
  }, [eligibleEmployees, resolvedParticipants, previousError]);

  // People left out with a reason. The review screen lists them with a
  // "Put back" button, for each share method.
  const leftOutPeople = useMemo(
    () => leftOutWithReason(splitExcluded, eligibleEmployees),
    [splitExcluded, eligibleEmployees],
  );

  const totalTipsCents = tipAmount || 0;

  const distributeRemainder = useCallback(
    (poolCents: number, subset: GuaranteedParticipant[]): TipShare[] => {
      if (shareMethod === 'hours') {
        return calculateTipSplitByHours(
          poolCents,
          subset.map(p => ({ id: p.id, name: p.name, hours: p.hours ?? 0 })),
        );
      }
      if (shareMethod === 'role') {
        return calculateTipSplitByRole(
          poolCents,
          subset.map(p => ({
            id: p.id,
            name: p.name,
            role: p.role ?? '',
            weight: roleWeights[p.role ?? ''] || 1,
          })),
        );
      }
      return calculateTipSplitEven(poolCents, subset.map(p => ({ id: p.id, name: p.name })));
    },
    [shareMethod, roleWeights],
  );

  // Bind today's pool configuration to the shared eligibility predicate. The
  // allocator and the badge in the hours grid both go through this, so the UI
  // can never advertise a guarantee the split does not honour.
  const appliesRule = useCallback(
    (rule: RoleAllocationRule | undefined, hours: number): boolean =>
      ruleAppliesTo(rule, { poolingModel, shareMethod, hours }),
    [poolingModel, shareMethod],
  );

  const guaranteedParticipants = useMemo<GuaranteedParticipant[]>(
    () =>
      participants.map(p => {
        const hours = Number.parseFloat(hoursByEmployee[p.id] || '0') || 0;
        const rule = p.position ? rolePercentages[p.position] : undefined;
        return {
          id: p.id,
          name: p.name,
          hours,
          role: p.position,
          rule: appliesRule(rule, hours) ? rule : undefined,
        };
      }),
    [participants, hoursByEmployee, rolePercentages, appliesRule],
  );

  const guaranteedResult = useMemo(
    () => calculateTipSplitWithGuarantees(totalTipsCents, guaranteedParticipants, distributeRemainder),
    [totalTipsCents, guaranteedParticipants, distributeRemainder],
  );

  const previewShares = guaranteedResult.shares;

  // Debounce the *display* only. The underlying hours state stays immediate so
  // typing, manual-edit flags, and autosave are unaffected; without this a
  // keystroke in one row visibly re-renders every other row's percentage.
  const displayShares = useDebouncedValue(guaranteedResult.shares, 200);

  const displayByEmployee = useMemo(
    () => new Map(displayShares.map(s => [s.employeeId, s])),
    [displayShares],
  );

  const handleContinueToReview = (amountCents: number) => {
    setTipAmount(amountCents);
    setShowReview(true);
  };

  const handleResumeDraft = async (splitId: string) => {
    // First try to find in current splits
    let split = splits?.find(s => s.id === splitId);
    
    // If not found (historical split), fetch it directly
    if (!split && restaurantId) {
      const { data } = await supabase
        .from('tip_splits')
        .select(`
          *,
          items:tip_split_items(
            *,
            employee:employees(name, position)
          )
        `)
        .eq('id', splitId)
        .single();
      
      if (data) {
        split = data as TipSplitWithItems;
      }
    }
    
    if (!split) {
      toast({
        title: 'Error',
        description: 'Could not load split data',
        variant: 'destructive',
      });
      return;
    }

    // For drafts: populate form for editing
    // For approved: populate form in read-only preview (can view but not re-approve)
    setTipAmount(split.total_amount);
    // Parse date as local noon to avoid timezone shifting the day
    setSelectedDate(new Date(split.split_date + 'T12:00:00'));
    // Clear stale manual-edit flags from any prior date's session so Effect 2
    // cannot treat the previous session's flag state as belonging to this draft.
    setAutoCalculatedHours({});
    setShareMethod(split.share_method || 'hours');

    // Populate hours from items
    const hours: Record<string, string> = {};
    split.items?.forEach(item => {
      hours[item.employee_id] = (item.hours_worked ?? 0).toString();
    });

    // Load this split's saved exclusions, not the ones of the last split.
    resetSplitExclusions(split.id);

    // Set flag to prevent hours recalculation from overwriting saved hours
    setIsResumingDraft(true);
    setHoursByEmployee(hours);
    
    setShowReview(true);
  };

  /** Eligible people with hours, no share and no reason. */
  const missingFor = (shares: ShareRow[], excluded: SplitExcluded): MissingTipParticipant[] =>
    missingTipParticipants({
      employees: eligibleEmployees,
      hoursByEmployee: numericHours,
      shareCentsByEmployee: Object.fromEntries(shares.map(s => [s.employeeId, s.amountCents])),
      excludedIds: reasonedExclusionIds(excluded),
    });

  /**
   * A save stops when an eligible employee with hours gets $0 and has no
   * reason. The percentage contribution model pays from server earnings, so
   * it has no such check.
   */
  // The lookup of today's split is still in flight. An error is not pending:
  // the save then stops with a retry, so the buttons stay on.
  const splitLookupPending = !!restaurantId && !dailySplitsLoaded && !dailySplitsError;

  /**
   * True when the saved exclusions of the split are loaded. Otherwise show a
   * toast (and a retry on an error), and return false: a save now would
   * delete the stored reasons.
   */
  const exclusionsReady = (): boolean => {
    const block = exclusionsSaveBlock({
      exclusionsError,
      exclusionsPending,
      splitLookupError: dailySplitsError,
      splitLookupPending,
    });
    if (block === 'error') {
      toast({
        title: 'Could not load the saved exclusions',
        description: 'Try again before you save, so the stored reasons are kept.',
        variant: 'destructive',
      });
      if (dailySplitsError) void refetchDailySplits();
      if (exclusionsError) void refetchExclusions();
      return false;
    }
    if (block === 'pending') {
      toast({
        title: 'Loading the saved exclusions',
        description: 'Try again in a moment.',
      });
      return false;
    }
    return true;
  };

  const requestSave = (status: 'approved' | 'draft', shares: ShareRow[]) => {
    if (!exclusionsReady()) return;
    if (poolingModel === 'full_pool') {
      const missing = missingFor(shares, splitExcluded);
      if (missing.length > 0) {
        setMissingPrompt({
          status,
          shares,
          missing,
          hoursKey: hoursSignature(numericHours),
          eligibleKey: eligibleSignature(eligibleEmployees),
        });
        return;
      }
    }
    saveSplit(status, shares, splitExcluded);
  };

  const saveSplit = (status: 'approved' | 'draft', shares: ShareRow[], excluded: SplitExcluded) => {
    if (status === 'approved') saveApproved(shares, excluded);
    else saveDraft(shares, excluded);
  };

  const withoutIds = (prev: SplitExcluded, ids: Set<string>): SplitExcluded =>
    Object.fromEntries(Object.entries(prev).filter(([id]) => !ids.has(id)));

  const handleApprove = (shares: ShareRow[]) => requestSave('approved', shares);
  const handleSaveDraft = (shares: ShareRow[]) => requestSave('draft', shares);

  const handleAddMissing = () => {
    if (!missingPrompt) return;
    const ids = new Set(missingPrompt.missing.map(m => m.id));
    setSplitExcluded(prev => withoutIds(prev, ids));
    setShareResetKey(k => k + 1);
    setMissingPrompt(null);
    toast({
      title: 'Added to tips',
      description: 'The shares are calculated again. Review them, then save.',
    });
  };

  const handleExcludeMissing = (reason: string) => {
    if (!missingPrompt) return;
    // A refetch while the prompt was open can point at a new split whose
    // exclusions are not loaded. Keep the prompt open until they load: the
    // next click then builds the list from the loaded reasons.
    if (!exclusionsReady()) return;
    const next: SplitExcluded = { ...splitExcluded };
    missingPrompt.missing.forEach(m => { next[m.id] = reason; });
    setSplitExcluded(next);
    const { status, shares, hoursKey, eligibleKey } = missingPrompt;
    // A data refresh while the prompt was open changed the hours or the
    // eligible people. The shares of the prompt are then old: calculate them
    // again before a save.
    if (
      hoursSignature(numericHours) !== hoursKey ||
      eligibleSignature(eligibleEmployees) !== eligibleKey
    ) {
      setShareResetKey(k => k + 1);
      setMissingPrompt(null);
      toast({
        title: 'The hours or the team changed',
        description: 'The shares are calculated again. Review them, then save.',
      });
      return;
    }
    // Check again with the new reasons.
    const stillMissing = missingFor(shares, next);
    if (stillMissing.length > 0) {
      setMissingPrompt({ status, shares, missing: stillMissing, hoursKey, eligibleKey });
      return;
    }
    setMissingPrompt(null);
    saveSplit(status, shares, next);
  };

  /**
   * Put a person that was left out with a reason back in the split. The review
   * screen uses the new shares, and shows a message if they replace an edit.
   */
  const handlePutBack = (id: string) => {
    noteExclusionChange(id);
    setSplitExcluded(prev => withoutIds(prev, new Set([id])));
  };

  // noteExclusionChange runs only when a change takes effect. A reason
  // dialog that the manager cancels changes nothing, so the saved reason of
  // that person still loads.
  const handleToggleParticipant = (emp: { id: string; name: string }, include: boolean) => {
    if (include) {
      noteExclusionChange(emp.id);
      setSplitExcluded(prev => withoutIds(prev, new Set([emp.id])));
      return;
    }
    if (hasTipHours(numericHours, emp.id)) {
      setPendingExclusion(emp);
      return;
    }
    noteExclusionChange(emp.id);
    setSplitExcluded(prev => ({ ...prev, [emp.id]: '' }));
  };

  const saveApproved = (shares: ShareRow[], excluded: SplitExcluded) => {
    if (!restaurantId) return;

    saveTipSplit({
      split_date: today,
      total_amount: totalTipsCents,
      share_method: shareMethod,
      tip_source: tipSource,
      shares,
      status: 'approved',
      exclusions: exclusionsToSend(excluded, storedExclusionCount, exclusionsChanged),
    }, {
      onSuccess: async (splitId) => {
        // Save percentage contribution data (server earnings + pool allocations)
        if (poolingModel === 'percentage_contribution' && percentageResult && splitId) {
          try {
            // Save server earnings
            const earningsInput = percentageResult.serverResults.map(sr => ({
              employee_id: sr.employeeId,
              earned_amount: sr.earnedAmountCents,
              retained_amount: sr.retainedAmountCents,
              refunded_amount: sr.refundedAmountCents,
            }));
            await saveServerEarnings({ splitId, earnings: earningsInput });

            // Save pool allocations
            const poolAllocations = percentageResult.poolResults.map(pr => ({
              tip_split_id: splitId,
              pool_id: pr.poolId,
              total_contributed: pr.totalContributed,
              total_distributed: pr.totalDistributed,
              total_refunded: pr.totalRefunded,
            }));

            if (poolAllocations.length > 0) {
              // Delete existing allocations for this split, then insert new ones
              await supabase
                .from('tip_pool_allocations')
                .delete()
                .eq('tip_split_id', splitId);

              const { error: allocError } = await supabase
                .from('tip_pool_allocations')
                .insert(poolAllocations);

              if (allocError) {
                console.error('Error saving pool allocations:', allocError);
              }
            }
          } catch (err) {
            console.error('Error saving percentage contribution data:', err);
            // Non-blocking: the main split was saved successfully
          }
        }

        toast({
          title: 'Tips approved',
          description: `Successfully distributed ${formatCurrencyFromCents(totalTipsCents)} to ${shares.length} employees.`,
        });
        setTipAmount(null);
        setShowReview(false);
        setIsResumingDraft(false);
        setPercentageResult(null);
        setResumedSplitId(null);
      },
      onError: (error) => {
        console.error('Error approving tips:', error);
        toast({
          title: 'Error',
          description: 'Failed to save tip split. Please try again.',
          variant: 'destructive',
        });
      },
    });
  };

  const saveDraft = (shares: ShareRow[], excluded: SplitExcluded) => {
    if (!restaurantId) return;

    saveTipSplit({
      split_date: today,
      total_amount: totalTipsCents,
      share_method: shareMethod,
      tip_source: tipSource,
      shares,
      status: 'draft',
      exclusions: exclusionsToSend(excluded, storedExclusionCount, exclusionsChanged),
    }, {
      onSuccess: () => {
        toast({
          title: 'Draft saved',
          description: 'You can review and approve this later.',
        });
        setShowReview(false);
        setIsResumingDraft(false);
        setPercentageResult(null);
      },
      onError: (error) => {
        console.error('Error saving draft:', error);
        toast({
          title: 'Error',
          description: 'Failed to save draft. Please try again.',
          variant: 'destructive',
        });
      },
    });
  };

  const handleSaveSettings = useCallback(() => {
    if (!restaurantId) return;

    updateSettings({
      tip_source: tipSource,
      share_method: shareMethod,
      split_cadence: splitCadence,
      role_weights: roleWeights,
      role_percentages: rolePercentages,
      enabled_employee_ids: Array.from(selectedEmployees),
      pooling_model: poolingModel,
    });
  }, [restaurantId, selectedEmployees, shareMethod, splitCadence, tipSource, roleWeights, rolePercentages, poolingModel, updateSettings]);

  useAutoSaveTipSettings({
    settings,
    tipSource,
    shareMethod,
    splitCadence,
    roleWeights,
    rolePercentages,
    selectedEmployees,
    poolingModel,
    isSaving: isUpdatingSettings,
    onSave: handleSaveSettings,
  });

  if (loading || employeesLoading || settingsLoading) {
    return null;
  }

  if (showReview && totalTipsCents > 0) {
    const isPercentageContribution = poolingModel === 'percentage_contribution';

    return (
      <div className="space-y-6">
        <header className="space-y-1">
          <Button
            variant="ghost"
            onClick={() => setShowReview(false)}
            className="mb-2 h-9 rounded-lg text-[13px] font-medium text-muted-foreground hover:text-foreground"
          >
            ← Back to entry
          </Button>
          <p className="text-[13px] text-muted-foreground">Dashboard → Tips → Review</p>
          <h1 className="text-[17px] font-semibold text-foreground">Review Tip Split</h1>
        </header>

        {/* Tip amount adjustment — skip for percentage contribution (amount comes from server earnings) */}
        {!isPercentageContribution && (
          <Card className="max-w-md">
            <CardHeader>
              <CardTitle>Tip amount</CardTitle>
              <CardDescription>Adjust before approving.</CardDescription>
            </CardHeader>
            <CardContent>
              <Label htmlFor="tipAmount" className="sr-only">Tip amount</Label>
              <Input
                id="tipAmount"
                type="number"
                step="0.01"
                min="0"
                value={(totalTipsCents / 100).toString()}
                onChange={e => {
                  const cents = Math.round(Number.parseFloat(e.target.value || '0') * 100);
                  setTipAmount(cents);
                }}
              />
            </CardContent>
          </Card>
        )}

        {exclusionsError && <TipExclusionsErrorAlert onRetry={() => refetchExclusions()} />}

        {!isPercentageContribution && <TipAutoAddedBanner names={bannerNames} />}
        {!isPercentageContribution && <TipLeftOutList people={leftOutPeople} onPutBack={handlePutBack} />}

        <TipExclusionReasonDialog
          employeeName={pendingExclusion?.name ?? null}
          onCancel={() => setPendingExclusion(null)}
          onConfirm={(reason) => {
            if (pendingExclusion) {
              noteExclusionChange(pendingExclusion.id);
              setSplitExcluded(prev => ({ ...prev, [pendingExclusion.id]: reason }));
            }
            setPendingExclusion(null);
          }}
        />

        <MissingTipParticipantsDialog
          missing={missingPrompt?.missing ?? null}
          onAddThem={handleAddMissing}
          onExcludeAnyway={handleExcludeMissing}
          onCancel={() => setMissingPrompt(null)}
        />

        {/* Hours worked and the include checkboxes, for every share method:
            auto-include uses the hours for each method, so a manager must be
            able to leave out an auto-added person. Skip for percentage
            contribution (hours are handled per-pool). */}
        {!isPercentageContribution && (
          <Card>
            <CardHeader>
              <div className="flex items-center justify-between">
                <div>
                  <CardTitle>{shareMethod === 'hours' ? 'Hours worked' : 'Who gets tips'}</CardTitle>
                  <CardDescription>
                    {shareMethod === 'hours'
                      ? 'Hours auto-calculated from time punches. You can manually override any value.'
                      : 'People with hours are added. Clear a box to leave a person out, with a reason.'}
                  </CardDescription>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    const fromPunches = hoursFromPunches(
                      eligibleEmployees.map(emp => emp.id),
                      punches,
                      todayStart,
                      todayEnd,
                    );
                    const calculatedHours: Record<string, string> = {};
                    const autoFlags: Record<string, boolean> = {};

                    eligibleEmployees.forEach(emp => {
                      const hasPunches = emp.id in fromPunches;
                      calculatedHours[emp.id] = hasPunches ? fromPunches[emp.id] : '0';
                      autoFlags[emp.id] = hasPunches;
                    });

                    setHoursByEmployee(calculatedHours);
                    setAutoCalculatedHours(autoFlags);
                    toast({
                      title: 'Hours recalculated',
                      description: 'All hours have been recalculated from time punches.',
                    });
                  }}
                >
                  <RefreshCw className="h-4 w-4 mr-2" />
                  Recalculate from punches
                </Button>
              </div>
            </CardHeader>
            <CardContent>
              <p className="text-[13px] text-muted-foreground mb-3">
                {`Pool ${formatCurrencyFromCents(totalTipsCents)} · ${participants.length} ${participants.length === 1 ? 'person' : 'people'}`}
              </p>
              <div className="grid md:grid-cols-2 gap-3">
                {hoursGridEmployees.map(emp => {
                  const isAutoCalculated = autoCalculatedHours[emp.id];
                  const employeePunches = punches?.filter(p => p.employee_id === emp.id) || [];
                  const hasPunches = employeePunches.length > 0;
                  const isIncluded = !(emp.id in splitExcluded);

                  return (
                    <div key={emp.id} className={`space-y-1 ${isIncluded ? '' : 'opacity-60'}`}>
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <Checkbox
                            checked={isIncluded}
                            onCheckedChange={(checked) => handleToggleParticipant(emp, checked === true)}
                            aria-label={`Include ${emp.name} in tips`}
                          />
                          <Label htmlFor={`hours-${emp.id}`} className="flex items-center gap-1.5 min-w-0">
                            <span className="truncate">{emp.name}</span>
                            {isIncluded && newlyAddedIds.has(emp.id) && <NewlyAddedBadge />}
                            {isAutoCalculated && hasPunches && (
                              <Clock className="h-3 w-3 text-muted-foreground shrink-0" aria-label="Auto-calculated from time punches" />
                            )}
                            {(() => {
                              const rule = emp.position ? rolePercentages[emp.position] : undefined;
                              const hours = numericHours[emp.id] ?? 0;
                              if (!rule || !appliesRule(rule, hours)) return null;
                              return (
                                <span className="text-[11px] px-1.5 py-0.5 rounded-md bg-muted text-muted-foreground shrink-0">
                                  {formatAppliedRuleLabel(rule)}
                                </span>
                              );
                            })()}
                          </Label>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          {!isIncluded && (
                            <span className="text-[13px] text-muted-foreground">Left out</span>
                          )}
                          {!hasPunches && (
                            <span className="text-xs text-muted-foreground">No punches</span>
                          )}
                          {(() => {
                            const share = displayByEmployee.get(emp.id);
                            if (!share || totalTipsCents <= 0) return null;
                            const pct = (share.amountCents / totalTipsCents) * 100;
                            return (
                              <span className="text-[13px] text-muted-foreground tabular-nums">
                                {pct.toFixed(1)}% · {formatCurrencyFromCents(share.amountCents)}
                                {share.lifted && (
                                  <span className="ml-1" aria-label="Guaranteed minimum applied">
                                    ↑
                                  </span>
                                )}
                              </span>
                            );
                          })()}
                        </div>
                      </div>
                      <Input
                        id={`hours-${emp.id}`}
                        type="number"
                        step="0.1"
                        min="0"
                        value={hoursByEmployee[emp.id] ?? '0'}
                        onChange={e => {
                          setHoursByEmployee(prev => ({
                            ...prev,
                            [emp.id]: e.target.value,
                          }));
                          // Mark as manually edited
                          setAutoCalculatedHours(prev => ({
                            ...prev,
                            [emp.id]: false,
                          }));
                        }}
                        className={isAutoCalculated && hasPunches ? 'border-primary/50' : ''}
                      />
                    </div>
                  );
                })}
              </div>
              {punches && punches.length > 0 && (
                <Alert className="mt-4">
                  <Info className="h-4 w-4" />
                  <AlertDescription>
                    Found {punches.length} time punch{punches.length === 1 ? '' : 'es'} for {format(selectedDate, 'MMM d, yyyy')}.
                    Hours are automatically calculated and can be manually adjusted if needed.
                  </AlertDescription>
                </Alert>
              )}
            </CardContent>
          </Card>
        )}

        <TipReviewScreen
          key={shareResetKey}
          totalTipsCents={totalTipsCents}
          initialShares={isPercentageContribution && percentageResult ? percentageResult.splitItems : previewShares}
          shareMethod={shareMethod}
          poolingModel={poolingModel}
          serverResults={percentageResult?.serverResults}
          poolResults={percentageResult?.poolResults}
          scaledDownFactor={isPercentageContribution ? null : guaranteedResult.scaledDownFactor}
          redistributedLeftoverCents={isPercentageContribution ? 0 : guaranteedResult.redistributedLeftoverCents}
          onApprove={handleApprove}
          onSaveDraft={handleSaveDraft}
          isSaving={isSaving}
          isSaveBlocked={exclusionsPending || splitLookupPending}
        />
      </div>
    );
  }

  // Shared period navigation for the period-scoped tabs (Overview + Distribution),
  // so a manager can page through weeks without switching back to Overview.
  const periodNav = (
    <div className="flex items-center justify-between pb-2">
      <Button variant="ghost" aria-label="Previous period" onClick={() => setPeriodOffset(o => o - 1)} className="h-9 rounded-lg text-[13px] font-medium">
        ← Previous
      </Button>
      <span className="text-[14px] font-semibold text-foreground">
        {`Week of ${periodStart.toLocaleDateString()} - ${periodEnd.toLocaleDateString()}`}
      </span>
      <Button variant="ghost" aria-label="Next period" onClick={() => setPeriodOffset(o => o + 1)} disabled={periodOffset >= 0} className="h-9 rounded-lg text-[13px] font-medium">
        Next →
      </Button>
    </div>
  );

  return (
    <div className="space-y-6">
      <header className="flex items-center justify-between">
        <div className="space-y-1">
          <p className="text-[13px] text-muted-foreground">Dashboard → Tips</p>
          <h1 className="text-[17px] font-semibold text-foreground">Tips</h1>
          <p className="text-[13px] text-muted-foreground max-w-2xl">
            Simple, trust-building tip splits. One choice at a time, with a live preview.
          </p>
        </div>
        <Button
          variant="ghost"
          aria-label="Setup"
          className="h-9 rounded-lg gap-2"
          onClick={() => setShowSetup(true)}
        >
          <Settings className="h-5 w-5" />
        </Button>
      </header>

      {/* Setup/Settings Dialog */}
      <TipPoolSettingsDialog
        open={showSetup}
        onClose={() => setShowSetup(false)}
        poolingModel={poolingModel}
        onPoolingModelChange={setPoolingModel}
        tipSource={tipSource}
        shareMethod={shareMethod}
        splitCadence={splitCadence}
        roleWeights={roleWeights}
        rolePercentages={rolePercentages}
        selectedEmployees={selectedEmployees}
        eligibleEmployees={eligibleEmployees}
        isLoading={settingsLoading}
        onTipSourceChange={setTipSource}
        onShareMethodChange={setShareMethod}
        onSplitCadenceChange={setSplitCadence}
        onRoleWeightsChange={setRoleWeights}
        onRolePercentagesChange={setRolePercentages}
        onSelectedEmployeesChange={setSelectedEmployees}
        contributionPools={contributionPools}
        onCreatePool={createPool}
        onUpdatePool={updatePool}
        onDeletePool={deletePool}
        totalContributionPercentage={totalContributionPercentage}
      />

      {restaurantId && <DisputeManager restaurantId={restaurantId} />}

      {/* Apple-style underline tabs */}
      <div className="flex border-b border-border/40">
        {(['overview', 'daily', 'distribution'] as const).map((mode) => {
          const labels: Record<ViewMode, string> = { overview: 'Overview', daily: 'Daily Entry', distribution: 'Distribution' };
          return (
            <button
              key={mode}
              type="button"
              onClick={() => setViewMode(mode)}
              className={`relative px-0 py-3 mr-6 text-[14px] font-medium transition-colors ${
                viewMode === mode ? 'text-foreground' : 'text-muted-foreground hover:text-foreground'
              }`}
            >
              {labels[mode]}
              {viewMode === mode && (
                <div className="absolute bottom-0 left-0 right-0 h-[2px] bg-foreground" />
              )}
            </button>
          );
        })}
      </div>

      {viewMode === 'overview' && (
        <div className="space-y-6">
          {/* Period navigation controls */}
          {periodNav}

          {/* Payroll integration guidance */}
          <Alert>
            <Info className="h-4 w-4" />
            <AlertDescription>
              <strong>How tips flow to payroll:</strong> Click a day to enter tips → Review employee allocations → Approve → Lock period when ready for payroll.
              Only <strong>approved</strong> tips with employee allocations appear in payroll reports.
            </AlertDescription>
          </Alert>

          {/* Period summary card */}
          <TipPeriodSummary
            splits={periodSplits}
            startDate={periodStart}
            endDate={periodEnd}
            isLoading={periodSplitsLoading}
            shareMethod={shareMethod}
            onViewDistribution={() => setViewMode('distribution')}
          />

          {/* Timeline visualization - clicking navigates to Daily Entry */}
          <TipPeriodTimeline
            startDate={periodStart}
            endDate={periodEnd}
            splits={periodSplits}
            onDayClick={handleDayClick}
            isLoading={periodSplitsLoading}
            payouts={payouts}
            onRecordPayout={handleRecordPayout}
          />

          {/* Lock period section with validation feedback */}
          <Card className="rounded-xl border-border/40">
            <CardContent className="pt-6">
              <div className="flex items-center justify-between">
                <div className="space-y-1">
                  <p className="text-[14px] font-medium text-foreground">Ready for payroll?</p>
                  <p className="text-[13px] text-muted-foreground">
                    {periodValidation.approved} approved, {periodValidation.drafts} drafts
                    {periodValidation.drafts > 0 && (
                      <span className="text-yellow-600"> — approve all drafts first</span>
                    )}
                    {periodValidation.approved > 0 && periodValidation.withShares < periodValidation.approved && (
                      <span className="text-destructive"> — some approved tips have no employee allocations</span>
                    )}
                  </p>
                </div>
                <Button
                  onClick={() => setLockDialogOpen(true)}
                  aria-label="Lock tips for this period"
                  disabled={!periodValidation.canLock}
                  className="h-9 px-4 rounded-lg bg-foreground text-background hover:bg-foreground/90 text-[13px] font-medium"
                >
                  Lock for payroll
                </Button>
              </div>
            </CardContent>
          </Card>

          {/* Lock period dialog */}
          <LockPeriodDialog
            open={lockDialogOpen}
            periodLabel={`Week of ${periodStart.toLocaleDateString()}`}
            onConfirm={handleLockPeriod}
            onCancel={() => setLockDialogOpen(false)}
            loading={isSaving}
          />
        </div>
      )}

      {viewMode === 'daily' && (
        <>
          <TipHistoricalEntry 
            currentDate={selectedDate} 
            onDateSelected={handleSelectDate}
          />

          {/* Saved drafts section */}
          {restaurantId && (
            <TipDraftsList
              restaurantId={restaurantId}
              onResumeDraft={handleResumeDraft}
            />
          )}

          {/* Employee-declared tips section */}
          {restaurantId && (
            <EmployeeDeclaredTips
              restaurantId={restaurantId}
              date={today}
              onImport={(totalCents) => {
                setTipAmount(totalCents);
                handleContinueToReview(totalCents);
              }}
            />
          )}

          {poolingModel === 'percentage_contribution' ? (
            <>
              <Card className="rounded-xl border-border/40">
                <CardHeader className="pb-3">
                  <div className="flex items-center gap-3">
                    <div className="h-10 w-10 rounded-xl bg-muted/50 flex items-center justify-center">
                      <DollarSign className="h-5 w-5 text-foreground" />
                    </div>
                    <div>
                      <CardTitle className="text-[17px] font-semibold text-foreground">Enter server tips</CardTitle>
                      <CardDescription className="text-[13px]">
                        {format(selectedDate, 'EEEE, MMMM d, yyyy')} — {contributionPools.length} active pool{contributionPools.length !== 1 ? 's' : ''} ({totalContributionPercentage}% total)
                      </CardDescription>
                    </div>
                  </div>
                </CardHeader>
                <CardContent>
                  <Button
                    onClick={() => setServerEntryOpen(true)}
                    className="h-9 rounded-lg bg-foreground text-background hover:bg-foreground/90 text-[13px] font-medium"
                  >
                    Enter server tips
                  </Button>
                </CardContent>
              </Card>

              <TipServerEntrySheet
                open={serverEntryOpen}
                date={selectedDate}
                servers={participants}
                onCalculate={(earnings) => {
                  // Build workers from time punches for pool distribution
                  const poolWorkers = participants
                    .filter(e => punches?.some(p => p.employee_id === e.id))
                    .map(e => ({
                      employeeId: e.id,
                      name: e.name,
                      hoursWorked: Number.parseFloat(hoursByEmployee[e.id] || '0') || 0,
                      role: e.position || '',
                    }));

                  // Also include any employees from pool eligible lists who worked but aren't participants
                  const allEligibleIds = new Set(contributionPools.flatMap(p => p.eligible_employee_ids));
                  const additionalWorkers = employees
                    .filter(e => allEligibleIds.has(e.id) && !participants.some(p => p.id === e.id))
                    .filter(e => punches?.some(p => p.employee_id === e.id))
                    .map(e => ({
                      employeeId: e.id,
                      name: e.name,
                      hoursWorked: Number.parseFloat(hoursByEmployee[e.id] || '0') || 0,
                      role: e.position || '',
                    }));

                  const allWorkers = [...poolWorkers, ...additionalWorkers];

                  const serverEarnings = earnings.map(e => ({
                    employeeId: e.employeeId,
                    name: e.name,
                    earnedAmountCents: e.amountCents,
                  }));

                  const pools = contributionPools.map(p => ({
                    id: p.id,
                    name: p.name,
                    contributionPercentage: Number(p.contribution_percentage),
                    shareMethod: p.share_method as 'hours' | 'role' | 'even',
                    eligibleEmployeeIds: p.eligible_employee_ids,
                    roleWeights: (p.role_weights || {}) as Record<string, number>,
                  }));

                  const result = calculatePercentagePoolAllocations(serverEarnings, pools, allWorkers);
                  setPercentageResult(result);
                  setTipAmount(serverEarnings.reduce((s, e) => s + e.earnedAmountCents, 0));
                  setServerEntryOpen(false);
                  setShowReview(true);
                }}
                onClose={() => setServerEntryOpen(false)}
              />
            </>
          ) : tipSource === 'pos' && hasPOSTips && posTipData ? (
            <POSTipImporter
              tipData={posTipData}
              onImport={handleContinueToReview}
              onEdit={() => setTipSource('manual')}
            />
          ) : (
            <Card className="rounded-xl border-border/40">
              <CardHeader className="pb-3">
                <div className="flex items-center gap-3">
                  <div className="h-10 w-10 rounded-xl bg-muted/50 flex items-center justify-center">
                    <DollarSign className="h-5 w-5 text-foreground" />
                  </div>
                  <div>
                    <CardTitle className="text-[17px] font-semibold text-foreground">Enter tips</CardTitle>
                    <CardDescription className="text-[13px]">
                      {format(selectedDate, 'EEEE, MMMM d, yyyy')}
                    </CardDescription>
                  </div>
                </div>
              </CardHeader>
              <CardContent>
                <TipEntryDialog onContinue={handleContinueToReview} />
                {tipSource === 'pos' && !hasPOSTips && (
                  <Alert className="mt-4">
                    <Info className="h-4 w-4" />
                    <AlertDescription>
                      No POS tips found for today. You can enter them manually or wait for POS sync.
                    </AlertDescription>
                  </Alert>
                )}
              </CardContent>
            </Card>
          )}

          {restaurantId && (
            <RecentTipSplits 
              restaurantId={restaurantId} 
              onEditSplit={handleResumeDraft}
              currentDate={today}
            />
          )}

          <Card className="rounded-xl border-border/40">
            <CardContent className="pt-6">
              <div className="grid md:grid-cols-3 gap-4">
                <div>
                  <p className="text-[12px] font-medium text-muted-foreground uppercase tracking-wider">Tip source</p>
                  <p className="text-[14px] font-medium text-foreground mt-1">{tipSource === 'manual' ? 'Manual entry' : 'POS import'}</p>
                </div>
                <div>
                  <p className="text-[12px] font-medium text-muted-foreground uppercase tracking-wider">Share method</p>
                  <p className="text-[14px] font-medium text-foreground mt-1">
                    {shareMethodLabels[shareMethod]}
                  </p>
                </div>
                <div>
                  <p className="text-[12px] font-medium text-muted-foreground uppercase tracking-wider">Split cadence</p>
                  <p className="text-[14px] font-medium text-foreground mt-1">
                    {splitCadenceLabels[splitCadence]}
                  </p>
                </div>
              </div>
            </CardContent>
          </Card>
        </>
      )}

      {viewMode === 'distribution' && (
        <div className="space-y-6">
          {/* Period navigation controls (shared with Overview) */}
          {periodNav}

          <TipDistribution
            splits={periodSplits}
            payouts={payouts}
            isLoading={periodSplitsLoading || payoutsLoading}
            isError={!!periodSplitsError || !!payoutsError}
            onNavigateToOverview={() => setViewMode('overview')}
          />
        </div>
      )}

      {/* Tip Payout Sheet */}
      {payoutSheetSplit && (
        <TipPayoutSheet
          key={payoutSheetSplit.id}
          open
          onClose={() => setPayoutSheetSplit(null)}
          split={payoutSheetSplit}
          existingPayouts={payouts.filter(p => p.tip_split_id === payoutSheetSplit.id)}
          onConfirm={handleConfirmPayout}
          onDeletePayout={deletePayout}
          isSubmitting={isCreatingPayouts}
        />
      )}
    </div>
  );
};

export default Tips;
