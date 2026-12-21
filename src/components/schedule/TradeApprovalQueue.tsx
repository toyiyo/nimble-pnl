import { useState, useRef, useCallback, useMemo, useEffect, type MouseEvent as ReactMouseEvent } from 'react';
import { format } from 'date-fns';
import { parseDateLocal } from '@/lib/dateUtils';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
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
import { Alert, AlertDescription } from '@/components/ui/alert';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible';
import {
  useShiftTrades,
  useApproveShiftTrade,
  useRejectShiftTrade,
  useDeleteShiftTrade,
  useManagerCancelShiftTrade,
  ShiftTrade,
} from '@/hooks/useShiftTrades';
import {
  useTradePickupRefusals,
  type TradePickupRefusal,
} from '@/hooks/useTradePickupRefusals';
import { useRestaurantClock } from '@/hooks/useRestaurantClock';
import {
  useOpenShiftClaims,
  useApproveClaimMutation,
  useRejectClaimMutation,
  OpenShiftClaimWithJoins,
} from '@/hooks/useOpenShiftClaims';
import { useRestaurantContext } from '@/contexts/RestaurantContext';
import { TentativeDraftBadge } from '@/components/schedule/TentativeDraftBadge';
import { ShiftProtectionWarning } from '@/components/scheduling/ShiftProtectionWarning';
import { supabase } from '@/integrations/supabase/client';
import { isTradeExpired } from '@/lib/shiftTradeStatus';
import { formatInstant } from '@/lib/restaurantClock';
import { formatRelativeTime } from '@/lib/reviews/relativeTime';
import { useShiftProtection } from '@/hooks/useShiftProtection';
import {
  PolicyWarningError,
  primaryFinding,
  tradeDeadlineFinding,
  type PolicyFinding,
} from '@/lib/shiftProtection';
import {
  CheckCircle,
  XCircle,
  Clock,
  ArrowRight,
  Loader2,
  AlertCircle,
  FileText,
  ChevronDown,
  ShoppingBag,
  Trash2,
  Info,
  Ban,
} from 'lucide-react';
import { Skeleton } from '@/components/ui/skeleton';

type ActionType = 'approve' | 'reject' | null;

/**
 * Discriminated union for the single list-level confirm dialog.
 * - 'single': manager clicks Remove on one expired/stale trade
 * - 'bulk': manager clicks "Remove all expired (N)"
 * - 'cancel': manager clicks "Cancel trade" on one active open trade (D8)
 */
type ConfirmTarget =
  | { type: 'single'; trade: ShiftTrade }
  | { type: 'bulk'; ids: string[] }
  | { type: 'cancel'; trade: ShiftTrade }
  | null;

/** The note limit of manager_cancel_shift_trade. */
const CANCEL_NOTE_MAX = 500;

function renderConfirmButtonContent(action: ActionType, isPending: boolean) {
  if (isPending) {
    return (
      <>
        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
        Processing...
      </>
    );
  }
  if (action === 'approve') {
    return (
      <>
        <CheckCircle className="mr-2 h-4 w-4" />
        Approve
      </>
    );
  }
  return (
    <>
      <XCircle className="mr-2 h-4 w-4" />
      Reject
    </>
  );
}

interface TradeApprovalQueueProps {
  /** Injectable for testing; defaults to `new Date()` when omitted. */
  now?: Date;
}

export const TradeApprovalQueue = ({ now: nowProp }: TradeApprovalQueueProps = {}) => {
  const { selectedRestaurant } = useRestaurantContext();
  const restaurantId = selectedRestaurant?.restaurant_id || null;

  // Fetch both pending_approval and open trades
  const { trades: pendingTrades, loading: pendingLoading } = useShiftTrades(
    restaurantId,
    'pending_approval',
    null
  );
  const { trades: openTrades, loading: openLoading } = useShiftTrades(
    restaurantId,
    'open',
    null
  );

  // Fetch open shift claims
  const { claims: allClaims, loading: claimsLoading } = useOpenShiftClaims(restaurantId);
  const pendingClaims = allClaims.filter((c) => c.status === 'pending_approval');

  const { mutate: approveTrade, isPending: isApproving } = useApproveShiftTrade();
  const { mutate: rejectTrade, isPending: isRejecting } = useRejectShiftTrade();
  const { mutate: approveClaim, isPending: isApprovingClaim } = useApproveClaimMutation();
  const { mutate: rejectClaim, isPending: isRejectingClaim } = useRejectClaimMutation();

  const [selectedTrade, setSelectedTrade] = useState<ShiftTrade | null>(null);
  const [actionType, setActionType] = useState<ActionType>(null);
  const [managerNote, setManagerNote] = useState('');
  // Shift Protection findings from a policy_warning approve response.
  // While set, the confirm button reads "Approve anyway" and retries
  // with the override.
  const [policyWarnings, setPolicyWarnings] = useState<PolicyFinding[] | null>(null);
  const { protection } = useShiftProtection(restaurantId);
  const [openSectionExpanded, setOpenSectionExpanded] = useState(true);

  // Claim dialog state
  const [selectedClaim, setSelectedClaim] = useState<OpenShiftClaimWithJoins | null>(null);
  const [claimActionType, setClaimActionType] = useState<ActionType>(null);
  const [claimNote, setClaimNote] = useState('');

  // -------------------------------------------------------------------------
  // Cleanup UI state (manager removes stale/expired trades)
  // -------------------------------------------------------------------------

  /**
   * Tracks IDs of trades whose delete is in-flight.
   * Updated in onSettled (not onSuccess) so a failed delete still clears the spinner.
   */
  const [deletingIds, setDeletingIds] = useState<Set<string>>(new Set());

  /**
   * Single confirm dialog for both single-remove and bulk-remove actions.
   * null = dialog is closed.
   */
  const [confirmTarget, setConfirmTarget] = useState<ConfirmTarget>(null);

  /**
   * Ref for focus restoration: "Remove all expired" / section header button.
   * After the bulk confirm dialog closes (which unmounts rows), we return focus
   * here so keyboard users aren't stranded on an unmounted element.
   */
  const bulkRemoveBtnRef = useRef<HTMLButtonElement>(null);

  const { mutateAsync: deleteTradeAsync } = useDeleteShiftTrade();
  const { mutate: cancelTrade, isPending: isCancelling } = useManagerCancelShiftTrade();
  const { tz } = useRestaurantClock();

  // Manager cancel (D8): the note, the Cancel buttons by trade id, the
  // trigger of the Open in Marketplace section, and the element that gets
  // focus after the dialog closes.
  const [cancelNote, setCancelNote] = useState('');
  const cancelBtnRefs = useRef(new Map<string, HTMLButtonElement>());
  const openSectionTriggerRef = useRef<HTMLDivElement>(null);
  const focusAfterCloseRef = useRef<HTMLElement | null>(null);
  // isPending renders after the click. This ref stops a second click before
  // that render from sending a second cancel.
  const cancelInFlightRef = useRef(false);

  /**
   * Ticking clock for expiration re-evaluation.
   *
   * Increments every 60 s so the partition memos re-run even when no new
   * trade data arrives (e.g. a focused tab where React Query's 30 s staleTime
   * window has already expired and no refetch is triggered). Tests inject
   * `nowProp`, bypassing this ticker entirely.
   */
  const [nowTick, setNowTick] = useState(0);
  useEffect(() => {
    if (nowProp !== undefined) return; // tests control `now` directly
    const id = setInterval(() => setNowTick((n) => n + 1), 60_000);
    return () => clearInterval(id);
  }, [nowProp]);

  /**
   * Partition open trades in a single pass.
   *
   * `now` is evaluated inside the memo (not hoisted) so it reflects the actual
   * wall-clock time at the moment `openTrades` last changed (every 30 s refetch
   * or on window focus), or at every 60 s tick of `nowTick`. `nowProp` is
   * injected in tests to fix time; in production it is `undefined` and
   * `new Date()` is called fresh each time the memo re-runs.
   */
  const { expiredOpen, activeOpen } = useMemo(() => {
    const now = nowProp ?? new Date();
    const expiredOpen: ShiftTrade[] = [];
    const activeOpen: ShiftTrade[] = [];
    for (const t of openTrades) {
      if (isTradeExpired(t.offered_shift?.start_time, now)) {
        expiredOpen.push(t);
      } else {
        activeOpen.push(t);
      }
    }
    return { expiredOpen, activeOpen };
    // nowTick is intentionally included so the partition re-evaluates every
    // 60 s while the manager keeps the page open, even without new trade data.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openTrades, nowProp, nowTick]);

  /**
   * Partition pending trades in a single pass.
   * Stale = ghost (null accepted_by) OR expired shift date.
   * Render stale trades in a "Needs cleanup" section; normal in the approve/reject section.
   */
  const { stalePending, normalPending } = useMemo(() => {
    const now = nowProp ?? new Date();
    const stalePending: ShiftTrade[] = [];
    const normalPending: ShiftTrade[] = [];
    for (const t of pendingTrades) {
      if (!t.accepted_by || isTradeExpired(t.offered_shift?.start_time, now)) {
        stalePending.push(t);
      } else {
        normalPending.push(t);
      }
    }
    return { stalePending, normalPending };
    // nowTick included for same reason as the open-trades memo above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingTrades, nowProp, nowTick]);

  /** All stale IDs for the bulk action. */
  const allStaleIds = useMemo(
    () => [...expiredOpen, ...stalePending].map((t) => t.id),
    [expiredOpen, stalePending]
  );

  const handleRemoveSingle = useCallback((trade: ShiftTrade) => {
    setConfirmTarget({ type: 'single', trade });
  }, []);

  const handleRemoveBulk = useCallback(() => {
    setConfirmTarget({ type: 'bulk', ids: allStaleIds });
  }, [allStaleIds]);

  /**
   * Fire all deletes in parallel and clear each ID's spinner independently.
   *
   * `mutateAsync` is used instead of `mutate` so that each call returns its own
   * Promise. `Promise.allSettled` guarantees that every per-ID `finally` block
   * runs even when earlier mutations complete before later ones — avoiding the
   * TQ v5 limitation where a single `useMutation` instance only tracks the
   * *latest* per-call `onSettled` option.
   */
  const handleConfirmRemove = useCallback(async () => {
    // The cancel target has its own handler (handleConfirmCancel).
    if (!confirmTarget || confirmTarget.type === 'cancel') return;

    const idsToDelete =
      confirmTarget.type === 'single' ? [confirmTarget.trade.id] : confirmTarget.ids;
    const isBulk = confirmTarget.type === 'bulk';

    setConfirmTarget(null);
    setDeletingIds((prev) => new Set([...prev, ...idsToDelete]));

    await Promise.allSettled(
      idsToDelete.map((tradeId) =>
        deleteTradeAsync({ tradeId, restaurantId: restaurantId ?? '' }).finally(() => {
          setDeletingIds((prev) => {
            const next = new Set(prev);
            next.delete(tradeId);
            return next;
          });
        })
      )
    );

    // Restore focus after bulk removal (rows are unmounted)
    if (isBulk) {
      requestAnimationFrame(() => {
        bulkRemoveBtnRef.current?.focus();
      });
    }
  }, [confirmTarget, deleteTradeAsync, restaurantId]);

  const closeConfirmDialog = useCallback(() => {
    setConfirmTarget(null);
    setCancelNote('');
  }, []);

  const activeOpenIds = useMemo(() => activeOpen.map((t) => t.id), [activeOpen]);
  const {
    refusalsByTrade,
    isLoading: refusalsLoading,
    error: refusalsError,
    refetch: refetchRefusals,
  } = useTradePickupRefusals(restaurantId, activeOpenIds);

  // Relative times follow the same 60 s tick as the partitions.
  const nowMs = useMemo(
    () => (nowProp ?? new Date()).getTime(),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [nowProp, nowTick]
  );

  const openCancelTradeDialog = useCallback((trade: ShiftTrade) => {
    setCancelNote('');
    setConfirmTarget({ type: 'cancel', trade });
  }, []);

  const setCancelBtnRef = useCallback((tradeId: string, el: HTMLButtonElement | null) => {
    if (el) cancelBtnRefs.current.set(tradeId, el);
    else cancelBtnRefs.current.delete(tradeId);
  }, []);

  /**
   * The dialog closes only on success, so the note stays after an error.
   * After a cancel the card unmounts. Focus goes to the next card's Cancel
   * button, else to the previous one, else to the section trigger.
   */
  const handleConfirmCancel = useCallback(
    (e: ReactMouseEvent) => {
      e.preventDefault();
      if (confirmTarget?.type !== 'cancel' || cancelInFlightRef.current) return;
      cancelInFlightRef.current = true;
      const tradeId = confirmTarget.trade.id;
      cancelTrade(
        { tradeId, managerNote: cancelNote },
        {
          onSettled: () => {
            cancelInFlightRef.current = false;
          },
          onSuccess: () => {
            const index = activeOpenIds.indexOf(tradeId);
            const nextId = activeOpenIds[index + 1] ?? activeOpenIds[index - 1];
            focusAfterCloseRef.current =
              (nextId ? cancelBtnRefs.current.get(nextId) : undefined) ??
              openSectionTriggerRef.current;
            setConfirmTarget(null);
            setCancelNote('');
          },
        }
      );
    },
    [confirmTarget, cancelTrade, cancelNote, activeOpenIds]
  );

  const handleConfirmDialogCloseAutoFocus = useCallback((e: Event) => {
    const target = focusAfterCloseRef.current;
    if (!target) return;
    e.preventDefault();
    focusAfterCloseRef.current = null;
    requestAnimationFrame(() => target.focus());
  }, []);

  const loading = pendingLoading || openLoading || claimsLoading;

  const handleAction = (trade: ShiftTrade, action: 'approve' | 'reject') => {
    setSelectedTrade(trade);
    setActionType(action);
    setManagerNote('');
    setPolicyWarnings(null);
  };

  const handleConfirm = async () => {
    if (!selectedTrade || !actionType) return;

    // Get current user
    const { data: { user } } = await supabase.auth.getUser();
    if (!user?.id) {
      console.error('No authenticated user');
      return;
    }

    const payload = {
      tradeId: selectedTrade.id,
      managerNote: managerNote || undefined,
      managerUserId: user.id,
    };

    if (actionType === 'approve') {
      approveTrade(
        // Findings shown: the second click is the explicit override.
        { ...payload, override: policyWarnings !== null },
        {
          onSuccess: () => {
            setSelectedTrade(null);
            setActionType(null);
            setManagerNote('');
            setPolicyWarnings(null);
          },
          onError: (error) => {
            if (error instanceof PolicyWarningError) {
              setPolicyWarnings(error.warnings);
            }
          },
        }
      );
    } else {
      rejectTrade(payload, {
        onSuccess: () => {
          setSelectedTrade(null);
          setActionType(null);
          setManagerNote('');
          setPolicyWarnings(null);
        },
      });
    }
  };

  const handleCancel = () => {
    setSelectedTrade(null);
    setActionType(null);
    setManagerNote('');
    setPolicyWarnings(null);
  };

  const handleClaimAction = (claim: OpenShiftClaimWithJoins, action: 'approve' | 'reject') => {
    setSelectedClaim(claim);
    setClaimActionType(action);
    setClaimNote('');
  };

  const handleClaimConfirm = () => {
    if (!selectedClaim || !claimActionType) return;
    const payload = { claimId: selectedClaim.id, note: claimNote || undefined };
    if (claimActionType === 'approve') {
      approveClaim(payload, {
        onSuccess: () => {
          setSelectedClaim(null);
          setClaimActionType(null);
          setClaimNote('');
        },
      });
    } else {
      rejectClaim(payload, {
        onSuccess: () => {
          setSelectedClaim(null);
          setClaimActionType(null);
          setClaimNote('');
        },
      });
    }
  };

  const handleClaimCancel = () => {
    setSelectedClaim(null);
    setClaimActionType(null);
    setClaimNote('');
  };

  if (loading) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-12 w-full" />
        <Skeleton className="h-12 w-full" />
      </div>
    );
  }

  const hasNormalPending = normalPending.length > 0;
  const hasStalePending = stalePending.length > 0;
  const hasOpenTrades = openTrades.length > 0;
  const hasExpiredOpen = expiredOpen.length > 0;
  const hasActiveOpen = activeOpen.length > 0;
  const hasPendingClaims = pendingClaims.length > 0;
  const hasAnyStale = allStaleIds.length > 0;

  return (
    <div className="space-y-6">
      {/* Pending Shift Claims Section */}
      {hasPendingClaims && (
        <>
          <Card className="border-green-200 bg-gradient-to-br from-green-50 via-emerald-50 to-transparent dark:border-green-800 dark:from-green-950/20 dark:via-emerald-950/20">
            <CardHeader>
              <div className="flex items-center gap-3">
                <CheckCircle className="h-6 w-6 text-green-600 dark:text-green-400" />
                <div className="flex-1">
                  <div className="flex items-center gap-2">
                    <CardTitle className="text-[17px] font-semibold text-green-900 dark:text-green-100">
                      Pending Shift Claims
                    </CardTitle>
                    <Badge className="bg-green-500">{pendingClaims.length}</Badge>
                  </div>
                  <CardDescription className="text-[13px] text-green-700 dark:text-green-300">
                    Employees requesting to claim open shifts
                  </CardDescription>
                </div>
              </div>
            </CardHeader>
          </Card>

          <div className="space-y-4">
            {pendingClaims.map((claim) => (
              <ClaimRequestCard
                key={claim.id}
                claim={claim}
                onApprove={() => handleClaimAction(claim, 'approve')}
                onReject={() => handleClaimAction(claim, 'reject')}
                disabled={isApprovingClaim || isRejectingClaim}
              />
            ))}
          </div>
        </>
      )}

      {/* Pending Approval Section */}
      <Card className="border-amber-200 bg-gradient-to-br from-amber-50 via-orange-50 to-transparent dark:border-amber-800 dark:from-amber-950/20 dark:via-orange-950/20">
        <CardHeader>
          <div className="flex items-center gap-3">
            <Clock className="h-6 w-6 text-amber-600 dark:text-amber-400" />
            <div className="flex-1">
              <div className="flex items-center gap-2">
                <CardTitle className="text-[17px] font-semibold text-amber-900 dark:text-amber-100">
                  Pending Approval
                </CardTitle>
                {hasNormalPending && (
                  <Badge className="bg-amber-500">{normalPending.length}</Badge>
                )}
              </div>
              <CardDescription className="text-[13px] text-amber-700 dark:text-amber-300">
                Trades accepted by employees awaiting your approval
              </CardDescription>
            </div>
          </div>
        </CardHeader>
      </Card>

      {hasNormalPending ? (
        <div className="space-y-4">
          {normalPending.map((trade) => (
            <TradeRequestCard
              key={trade.id}
              trade={trade}
              lateFinding={tradeDeadlineFinding(
                protection,
                trade.offered_shift?.start_time,
                nowProp ?? new Date()
              )}
              onApprove={() => handleAction(trade, 'approve')}
              onReject={() => handleAction(trade, 'reject')}
              disabled={isApproving || isRejecting}
            />
          ))}
        </div>
      ) : (
        <Card className="bg-gradient-to-br from-muted/50 to-transparent">
          <CardContent className="py-8 text-center">
            <CheckCircle className="mx-auto mb-3 h-10 w-10 text-muted-foreground" />
            <h3 className="mb-1 text-[15px] font-semibold text-foreground">No pending approvals</h3>
            <p className="text-[13px] text-muted-foreground">No trades awaiting your decision.</p>
          </CardContent>
        </Card>
      )}

      {/* Stale Pending (Needs cleanup) Section */}
      {hasStalePending && (
        <div className="space-y-2">
          <p className="text-[12px] font-medium text-muted-foreground uppercase tracking-wider px-1">
            Needs cleanup
          </p>
          {stalePending.map((trade) => (
            <StalePendingRow
              key={trade.id}
              trade={trade}
              isRemoving={deletingIds.has(trade.id)}
              onRemove={() => handleRemoveSingle(trade)}
            />
          ))}
        </div>
      )}

      {/* Open Marketplace Section */}
      <Collapsible open={openSectionExpanded} onOpenChange={setOpenSectionExpanded}>
        <Card className="border-blue-200 bg-gradient-to-br from-blue-50 via-sky-50 to-transparent dark:border-blue-800 dark:from-blue-950/20 dark:via-sky-950/20">
          <CollapsibleTrigger asChild>
            <CardHeader
              ref={openSectionTriggerRef}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  setOpenSectionExpanded((v) => !v);
                }
              }}
              className="cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring hover:bg-muted/50 transition-colors rounded-t-lg">
              <div className="flex items-center gap-3">
                <ShoppingBag className="h-6 w-6 text-blue-600 dark:text-blue-400" />
                <div className="flex-1">
                  <div className="flex items-center gap-2">
                    <CardTitle className="text-[17px] font-semibold text-blue-900 dark:text-blue-100">
                      Open in Marketplace
                    </CardTitle>
                    {hasOpenTrades && (
                      <Badge variant="outline" className="border-blue-300 text-blue-700 dark:border-blue-600 dark:text-blue-300">
                        {openTrades.length}
                      </Badge>
                    )}
                  </div>
                  <CardDescription className="text-[13px] text-blue-700 dark:text-blue-300">
                    Shifts posted for trade, awaiting another employee to accept
                  </CardDescription>
                </div>
                <ChevronDown className={`h-5 w-5 text-blue-600 dark:text-blue-400 transition-transform ${openSectionExpanded ? 'rotate-180' : ''}`} />
              </div>
            </CardHeader>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <CardContent className="pt-0">
              {hasOpenTrades ? (
                <div className="space-y-3">
                  {/* Expired open trades (removable) */}
                  {hasExpiredOpen && (
                    <div className="space-y-2">
                      <div className="flex items-center justify-between">
                        <p className="text-[12px] font-medium text-muted-foreground uppercase tracking-wider">
                          Expired
                        </p>
                        {/* Bulk remove button — disabled when any delete is in-flight */}
                        {hasAnyStale && (
                          <Button
                            ref={bulkRemoveBtnRef}
                            size="sm"
                            variant="outline"
                            className="h-7 text-[12px] border-destructive/40 text-destructive hover:bg-destructive/10"
                            disabled={deletingIds.size > 0}
                            onClick={handleRemoveBulk}
                          >
                            Remove all expired ({allStaleIds.length})
                          </Button>
                        )}
                      </div>
                      {expiredOpen.map((trade) => (
                        <OpenTradeCard
                          key={trade.id}
                          trade={trade}
                          tz={tz}
                          nowMs={nowMs}
                          expired
                          isRemoving={deletingIds.has(trade.id)}
                          onRemove={() => handleRemoveSingle(trade)}
                        />
                      ))}
                    </div>
                  )}

                  {/* Active (non-expired) open trades — read-only */}
                  {hasActiveOpen && (
                    <div className="space-y-2">
                      {hasExpiredOpen && (
                        <p className="text-[12px] font-medium text-muted-foreground uppercase tracking-wider">
                          Active
                        </p>
                      )}
                      {refusalsError && (
                        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/40 bg-muted/30 px-3 py-2">
                          <p className="text-[13px] text-muted-foreground">
                            Could not load pickup refusals.
                          </p>
                          <Button
                            variant="ghost"
                            className="h-8 px-3 rounded-lg text-[13px] font-medium"
                            onClick={() => refetchRefusals()}
                          >
                            Retry
                          </Button>
                        </div>
                      )}
                      {activeOpen.map((trade) => (
                        <OpenTradeCard
                          key={trade.id}
                          trade={trade}
                          tz={tz}
                          nowMs={nowMs}
                          expired={false}
                          refusals={
                            refusalsLoading || refusalsError ? undefined : refusalsByTrade[trade.id]
                          }
                          onCancel={() => openCancelTradeDialog(trade)}
                          cancelButtonRef={(el) => setCancelBtnRef(trade.id, el)}
                        />
                      ))}
                    </div>
                  )}
                </div>
              ) : (
                <div className="py-6 text-center">
                  <ShoppingBag className="mx-auto mb-3 h-8 w-8 text-muted-foreground" />
                  <p className="text-[13px] text-muted-foreground">No shifts currently in the marketplace.</p>
                </div>
              )}
            </CardContent>
          </CollapsibleContent>
        </Card>
      </Collapsible>

      {/* Bulk "Remove all expired" fallback — shown whenever there is stale work
          that the in-marketplace Expired header button does NOT already cover.
          That header button only renders when `hasExpiredOpen`, so this fallback
          handles every other case: stale pending trades alongside active-only
          open trades (hasOpenTrades but !hasExpiredOpen), or no open trades at
          all. The two placements are mutually exclusive on `hasExpiredOpen`, so
          the bulk action never vanishes while stale work exists. */}
      {!hasExpiredOpen && hasAnyStale && (
        <div className="flex justify-end">
          <Button
            ref={bulkRemoveBtnRef}
            size="sm"
            variant="outline"
            className="h-7 text-[12px] border-destructive/40 text-destructive hover:bg-destructive/10"
            disabled={deletingIds.size > 0}
            onClick={handleRemoveBulk}
          >
            Remove all expired ({allStaleIds.length})
          </Button>
        </div>
      )}

      {/* Single list-level dialog: cleanup confirm (single or bulk) and manager cancel */}
      <Dialog
        open={confirmTarget !== null}
        onOpenChange={(open) => !open && !isCancelling && closeConfirmDialog()}
      >
        <DialogContent
          className="max-w-md max-h-[80vh] overflow-y-auto p-0 gap-0 border-border/40"
          onCloseAutoFocus={handleConfirmDialogCloseAutoFocus}
        >
          {confirmTarget?.type === 'cancel' ? (
            <CancelTradeDialogBody
              trade={confirmTarget.trade}
              tz={tz}
              note={cancelNote}
              onNoteChange={setCancelNote}
              isPending={isCancelling}
              onKeep={closeConfirmDialog}
              onConfirm={handleConfirmCancel}
            />
          ) : (
          <>
          <DialogHeader className="px-6 pt-6 pb-4 border-b border-border/40">
            <div className="flex items-center gap-3">
              <div className="h-10 w-10 rounded-xl bg-destructive/10 flex items-center justify-center">
                <Trash2 className="h-5 w-5 text-destructive" />
              </div>
              <div>
                <DialogTitle className="text-[17px] font-semibold text-foreground">
                  {confirmTarget?.type === 'bulk'
                    ? `Remove ${confirmTarget.ids.length} stale trade${confirmTarget.ids.length === 1 ? '' : 's'}?`
                    : 'Remove stale trade?'}
                </DialogTitle>
                <DialogDescription className="text-[13px] text-muted-foreground mt-0.5">
                  {confirmTarget?.type === 'bulk'
                    ? `This will permanently remove ${confirmTarget.ids.length} trade${confirmTarget.ids.length === 1 ? '' : 's'}. This action cannot be undone.`
                    : 'This will permanently remove the stale trade request. This action cannot be undone.'}
                </DialogDescription>
              </div>
            </div>
          </DialogHeader>

          <div className="px-6 py-5 space-y-5">
            {confirmTarget?.type === 'single' && (
              <div className="rounded-xl border border-border/40 bg-muted/30 overflow-hidden">
                <div className="px-4 py-3 border-b border-border/40 bg-muted/50">
                  <h3 className="text-[13px] font-semibold text-foreground">Trade details</h3>
                </div>
                <div className="p-4 space-y-1 text-[14px]">
                  <p>
                    <span className="font-medium text-foreground">Posted by:</span>{' '}
                    <span className="text-muted-foreground">{confirmTarget.trade.offered_by?.name ?? 'Unknown'}</span>
                  </p>
                  {confirmTarget.trade.offered_shift && (
                    <>
                      <p>
                        <span className="font-medium text-foreground">Shift date:</span>{' '}
                        <span className="text-muted-foreground">{format(new Date(confirmTarget.trade.offered_shift.start_time), 'EEEE, MMMM d, yyyy')}</span>
                      </p>
                      {confirmTarget.trade.offered_shift.is_published === false && (
                        <TentativeDraftBadge className="mt-1" />
                      )}
                    </>
                  )}
                  <p>
                    <span className="font-medium text-foreground">Status:</span>{' '}
                    <span className="text-muted-foreground">{confirmTarget.trade.status}</span>
                  </p>
                </div>
              </div>
            )}

            {confirmTarget?.type === 'bulk' && (
              <div className="rounded-xl border border-border/40 bg-muted/30 p-4">
                <p className="text-[14px] text-muted-foreground">
                  {confirmTarget.ids.length} trade{confirmTarget.ids.length === 1 ? '' : 's'} will be permanently removed.
                </p>
              </div>
            )}

            <DialogFooter>
              <Button
                variant="outline"
                onClick={closeConfirmDialog}
                className="h-9 px-4 rounded-lg text-[13px] font-medium"
              >
                Cancel
              </Button>
              <Button
                variant="destructive"
                onClick={handleConfirmRemove}
                className="h-9 px-4 rounded-lg text-[13px] font-medium"
              >
                Remove
              </Button>
            </DialogFooter>
          </div>
          </>
          )}
        </DialogContent>
      </Dialog>

      {/* Claim Approval/Rejection Dialog */}
      <Dialog open={!!selectedClaim && !!claimActionType} onOpenChange={(open) => !open && handleClaimCancel()}>
        <DialogContent className="max-w-2xl max-h-[80vh] overflow-y-auto p-0 gap-0 border-border/40">
          <DialogHeader className="px-6 pt-6 pb-4 border-b border-border/40">
            <div className="flex items-center gap-3">
              <div className={`h-10 w-10 rounded-xl flex items-center justify-center ${
                claimActionType === 'approve' ? 'bg-green-500/10' : 'bg-destructive/10'
              }`}>
                {claimActionType === 'approve' ? (
                  <CheckCircle className="h-5 w-5 text-green-600 dark:text-green-400" />
                ) : (
                  <XCircle className="h-5 w-5 text-destructive" />
                )}
              </div>
              <div>
                <DialogTitle className="text-[17px] font-semibold text-foreground">
                  {claimActionType === 'approve' ? 'Approve Shift Claim' : 'Reject Shift Claim'}
                </DialogTitle>
                <DialogDescription className="text-[13px] text-muted-foreground mt-0.5">
                  {claimActionType === 'approve'
                    ? 'This will assign the shift to the claiming employee.'
                    : 'This will decline the claim request.'}
                </DialogDescription>
              </div>
            </div>
          </DialogHeader>

          {selectedClaim && (
            <div className="px-6 py-5 space-y-5">
              {/* Claim Summary */}
              <div className="rounded-xl border border-border/40 bg-muted/30 overflow-hidden">
                <div className="px-4 py-3 border-b border-border/40 bg-muted/50">
                  <h3 className="text-[13px] font-semibold text-foreground">Claim Summary</h3>
                </div>
                <div className="p-4 space-y-1 text-[14px]">
                  <p>
                    <span className="font-medium text-foreground">Employee:</span>{' '}
                    <span className="text-muted-foreground">{selectedClaim.employee?.name ?? 'Unknown'}</span>
                  </p>
                  <p>
                    <span className="font-medium text-foreground">Shift:</span>{' '}
                    <span className="text-muted-foreground">{selectedClaim.shift_template?.name ?? 'Unknown'}</span>
                  </p>
                  <p>
                    <span className="font-medium text-foreground">Date:</span>{' '}
                    <span className="text-muted-foreground">{format(parseDateLocal(selectedClaim.shift_date), 'EEEE, MMMM d, yyyy')}</span>
                  </p>
                  {selectedClaim.shift_template && (
                    <p>
                      <span className="font-medium text-foreground">Time:</span>{' '}
                      <span className="text-muted-foreground">{selectedClaim.shift_template.start_time} – {selectedClaim.shift_template.end_time}</span>
                    </p>
                  )}
                  <p>
                    <span className="font-medium text-foreground">Position:</span>{' '}
                    <span className="text-muted-foreground">{selectedClaim.shift_template?.position ?? selectedClaim.employee?.position ?? '—'}</span>
                  </p>
                </div>
              </div>

              {/* Manager Note */}
              <div className="space-y-2">
                <Label
                  htmlFor="claim-manager-note"
                  className="text-[12px] font-medium text-muted-foreground uppercase tracking-wider"
                >
                  Note ({claimActionType === 'reject' ? 'Recommended' : 'Optional'})
                </Label>
                <Textarea
                  id="claim-manager-note"
                  placeholder={
                    claimActionType === 'approve'
                      ? 'Optional note about this approval...'
                      : 'Explain why this claim is being rejected...'
                  }
                  value={claimNote}
                  onChange={(e) => setClaimNote(e.target.value)}
                  rows={3}
                  className="resize-none text-[14px] bg-muted/30 border-border/40 rounded-lg focus-visible:ring-1 focus-visible:ring-border"
                />
              </div>

              {claimActionType === 'approve' ? (
                <Alert className="bg-green-500/10 border-green-500/20">
                  <CheckCircle aria-hidden="true" className="h-4 w-4 text-green-600 dark:text-green-400" />
                  <AlertDescription className="text-[13px] text-green-700 dark:text-green-300">
                    The employee will be notified of your decision.
                  </AlertDescription>
                </Alert>
              ) : (
                <Alert className="border-border/40 bg-muted/30">
                  <Info aria-hidden="true" className="h-4 w-4 text-muted-foreground" />
                  <AlertDescription className="text-[13px] text-muted-foreground">
                    The employee will be notified of your decision.
                  </AlertDescription>
                </Alert>
              )}

              <DialogFooter>
                <Button
                  variant="outline"
                  onClick={handleClaimCancel}
                  disabled={isApprovingClaim || isRejectingClaim}
                  className="h-9 px-4 rounded-lg text-[13px] font-medium"
                >
                  Cancel
                </Button>
                <Button
                  onClick={handleClaimConfirm}
                  disabled={isApprovingClaim || isRejectingClaim}
                  variant={claimActionType === 'approve' ? 'default' : 'destructive'}
                  className="h-9 px-4 rounded-lg text-[13px] font-medium"
                >
                  {renderConfirmButtonContent(claimActionType, isApprovingClaim || isRejectingClaim)}
                </Button>
              </DialogFooter>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Trade Approval/Rejection Dialog */}
      <Dialog open={!!selectedTrade && !!actionType} onOpenChange={(open) => !open && handleCancel()}>
        <DialogContent className="max-w-2xl max-h-[80vh] overflow-y-auto p-0 gap-0 border-border/40">
          <DialogHeader className="px-6 pt-6 pb-4 border-b border-border/40">
            <div className="flex items-center gap-3">
              <div className={`h-10 w-10 rounded-xl flex items-center justify-center ${
                actionType === 'approve' ? 'bg-green-500/10' : 'bg-destructive/10'
              }`}>
                {actionType === 'approve' ? (
                  <CheckCircle className="h-5 w-5 text-green-600 dark:text-green-400" />
                ) : (
                  <XCircle className="h-5 w-5 text-destructive" />
                )}
              </div>
              <div>
                <DialogTitle className="text-[17px] font-semibold text-foreground">
                  {actionType === 'approve' ? 'Approve Trade Request' : 'Reject Trade Request'}
                </DialogTitle>
                <DialogDescription className="text-[13px] text-muted-foreground mt-0.5">
                  {actionType === 'approve'
                    ? 'This will transfer the shift to the accepting employee.'
                    : 'This will decline the trade request and keep the original assignment.'}
                </DialogDescription>
              </div>
            </div>
          </DialogHeader>

          {selectedTrade && (
            <div className="px-6 py-5 space-y-5">
              {/* Trade Summary */}
              <div className="rounded-xl border border-border/40 bg-muted/30 overflow-hidden">
                <div className="px-4 py-3 border-b border-border/40 bg-muted/50">
                  <h3 className="text-[13px] font-semibold text-foreground">Trade Summary</h3>
                </div>
                <div className="p-4 space-y-4">
                  <div className="flex items-center gap-2">
                    <div className="flex-1 text-center">
                      <p className="text-[12px] text-muted-foreground">From</p>
                      <p className="text-[14px] font-medium text-foreground">{selectedTrade.offered_by?.name}</p>
                      <p className="text-[12px] text-muted-foreground">
                        {selectedTrade.offered_by?.position}
                      </p>
                    </div>
                    <ArrowRight className="h-5 w-5 text-muted-foreground" />
                    <div className="flex-1 text-center">
                      <p className="text-[12px] text-muted-foreground">To</p>
                      <p className="text-[14px] font-medium text-foreground">{selectedTrade.accepted_by?.name}</p>
                      <p className="text-[12px] text-muted-foreground">
                        {selectedTrade.accepted_by?.position}
                      </p>
                    </div>
                  </div>
                  <div className="space-y-1 border-t border-border/40 pt-3 text-[14px]">
                    <p>
                      <span className="font-medium text-foreground">Date:</span>{' '}
                      <span className="text-muted-foreground">
                        {selectedTrade.offered_shift &&
                          format(new Date(selectedTrade.offered_shift.start_time), 'EEEE, MMMM d')}
                      </span>
                    </p>
                    <p>
                      <span className="font-medium text-foreground">Time:</span>{' '}
                      <span className="text-muted-foreground">
                        {selectedTrade.offered_shift &&
                          `${format(new Date(selectedTrade.offered_shift.start_time), 'h:mm a')} - ${format(new Date(selectedTrade.offered_shift.end_time), 'h:mm a')}`}
                      </span>
                    </p>
                    <p>
                      <span className="font-medium text-foreground">Position:</span>{' '}
                      <span className="text-muted-foreground">{selectedTrade.offered_shift?.position}</span>
                    </p>
                    {selectedTrade.offered_shift?.is_published === false && (
                      <TentativeDraftBadge className="mt-1" />
                    )}
                  </div>
                </div>
              </div>

              {/* Employee Reason */}
              {selectedTrade.reason && (
                <div className="rounded-xl border border-border/40 bg-muted/30 overflow-hidden">
                  <div className="px-4 py-3 border-b border-border/40 bg-muted/50">
                    <h3 className="text-[13px] font-semibold text-foreground">Employee Reason</h3>
                  </div>
                  <p className="px-4 py-3 text-[14px] text-muted-foreground">
                    {selectedTrade.reason}
                  </p>
                </div>
              )}

              {/* Manager Note */}
              <div className="space-y-2">
                <Label
                  htmlFor="manager-note"
                  className="text-[12px] font-medium text-muted-foreground uppercase tracking-wider"
                >
                  Note ({actionType === 'reject' ? 'Recommended' : 'Optional'})
                </Label>
                <Textarea
                  id="manager-note"
                  placeholder={
                    actionType === 'approve'
                      ? 'Optional note about this approval...'
                      : 'Explain why this trade is being rejected...'
                  }
                  value={managerNote}
                  onChange={(e) => setManagerNote(e.target.value)}
                  rows={3}
                  className="resize-none text-[14px] bg-muted/30 border-border/40 rounded-lg focus-visible:ring-1 focus-visible:ring-border"
                />
              </div>

              {actionType === 'approve' &&
                (policyWarnings ? (
                  <ShiftProtectionWarning
                    title="Shift protection findings"
                    messages={policyWarnings.map((warning) => warning.message)}
                    footnote='Click "Approve anyway" to approve through these findings.'
                  />
                ) : (
                  <div className="flex items-start gap-2 rounded-lg bg-green-500/10 border border-green-500/20 p-3">
                    <AlertCircle className="mt-0.5 h-4 w-4 text-green-600 dark:text-green-400 shrink-0" />
                    <p className="text-[13px] text-green-700 dark:text-green-300">
                      Both employees will be notified via email of your decision.
                    </p>
                  </div>
                ))}

              <DialogFooter>
                <Button
                  variant="outline"
                  onClick={handleCancel}
                  disabled={isApproving || isRejecting}
                  className="h-9 px-4 rounded-lg text-[13px] font-medium"
                >
                  Cancel
                </Button>
                <Button
                  onClick={handleConfirm}
                  disabled={isApproving || isRejecting}
                  variant={actionType === 'approve' ? 'default' : 'destructive'}
                  className="h-9 px-4 rounded-lg text-[13px] font-medium"
                >
                  {actionType === 'approve' && policyWarnings && !isApproving ? (
                    <>
                      <AlertCircle className="mr-2 h-4 w-4" />
                      Approve anyway
                    </>
                  ) : (
                    renderConfirmButtonContent(actionType, isApproving || isRejecting)
                  )}
                </Button>
              </DialogFooter>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
};

// Individual Trade Request Card
interface TradeRequestCardProps {
  trade: ShiftTrade;
  /** Client-side deadline finding for the "Late" chip; null when clean. */
  lateFinding: PolicyFinding | null;
  onApprove: () => void;
  onReject: () => void;
  disabled: boolean;
}

const TradeRequestCard = ({ trade, lateFinding, onApprove, onReject, disabled }: TradeRequestCardProps) => {
  if (!trade.offered_shift || !trade.offered_by || !trade.accepted_by) {
    return null;
  }

  const shiftStart = new Date(trade.offered_shift.start_time);
  const shiftEnd = new Date(trade.offered_shift.end_time);

  return (
    <Card data-testid="pending-trade" className="border-amber-200 dark:border-amber-800">
      <CardHeader className="pb-3">
        <div className="flex items-start justify-between">
          <div>
            <CardTitle className="text-[17px] font-semibold text-foreground">
              {trade.offered_shift.position}
            </CardTitle>
            {lateFinding && (
              <Badge
                variant="outline"
                className="text-[11px] font-medium bg-warning/15 text-warning border-warning/30"
              >
                Late · inside the trade window
              </Badge>
            )}
            {trade.offered_shift.is_published === false && <TentativeDraftBadge />}
            <CardDescription className="text-[13px] mt-1">
              {format(shiftStart, 'EEEE, MMMM d, yyyy')}
            </CardDescription>
          </div>
          <Badge className="bg-amber-500">Pending</Badge>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {/* Time */}
        <div className="flex items-center gap-2 text-sm">
          <Clock className="h-4 w-4 text-muted-foreground" />
          <span>
            {format(shiftStart, 'h:mm a')} - {format(shiftEnd, 'h:mm a')}
          </span>
        </div>

        {/* Trade Flow */}
        <div className="flex items-center gap-3 rounded-lg bg-muted/50 p-3">
          <div className="flex-1 text-center">
            <p className="text-xs text-muted-foreground">From</p>
            <p className="font-medium">{trade.offered_by?.name ?? 'Unknown'}</p>
            <p className="text-xs text-muted-foreground">{trade.offered_by?.position ?? ''}</p>
          </div>
          <ArrowRight className="h-5 w-5 text-muted-foreground" />
          <div className="flex-1 text-center">
            <p className="text-xs text-muted-foreground">To</p>
            <p className="font-medium">{trade.accepted_by.name}</p>
            <p className="text-xs text-muted-foreground">{trade.accepted_by.position}</p>
          </div>
        </div>

        {/* Reason */}
        {trade.reason && (
          <div className="flex items-start gap-2 rounded-md bg-blue-50 p-3 dark:bg-blue-950/20">
            <FileText className="mt-0.5 h-4 w-4 text-blue-600 dark:text-blue-400" />
            <div className="flex-1">
              <p className="text-xs font-medium text-blue-900 dark:text-blue-100">Reason:</p>
              <p className="mt-1 text-sm text-blue-700 dark:text-blue-300">{trade.reason}</p>
            </div>
          </div>
        )}

        {/* Action Buttons */}
        <div className="flex gap-2">
          <Button
            onClick={onReject}
            disabled={disabled}
            variant="outline"
            className="flex-1 border-red-200 text-red-600 hover:bg-red-50 dark:border-red-800 dark:text-red-400 dark:hover:bg-red-950/20"
          >
            <XCircle className="mr-2 h-4 w-4" />
            Reject
          </Button>
          <Button onClick={onApprove} disabled={disabled} className="flex-1">
            <CheckCircle className="mr-2 h-4 w-4" />
            Approve
          </Button>
        </div>
      </CardContent>
    </Card>
  );
};

// Claim Request Card
interface ClaimRequestCardProps {
  claim: OpenShiftClaimWithJoins;
  onApprove: () => void;
  onReject: () => void;
  disabled: boolean;
}

const ClaimRequestCard = ({ claim, onApprove, onReject, disabled }: ClaimRequestCardProps) => {
  const shiftDate = parseDateLocal(claim.shift_date);

  return (
    <Card data-testid="pending-claim" className="border-green-200 dark:border-green-800">
      <CardHeader className="pb-3">
        <div className="flex items-start justify-between">
          <div>
            <CardTitle className="text-[17px] font-semibold text-foreground">
              {claim.shift_template?.position ?? '—'}
            </CardTitle>
            <CardDescription className="text-[13px] mt-1">
              {format(shiftDate, 'EEEE, MMMM d, yyyy')}
            </CardDescription>
          </div>
          <Badge className="bg-green-500">Claim</Badge>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {/* Time */}
        {claim.shift_template && (
          <div className="flex items-center gap-2 text-sm">
            <Clock className="h-4 w-4 text-muted-foreground" />
            <span>
              {claim.shift_template.start_time} – {claim.shift_template.end_time}
            </span>
          </div>
        )}

        {/* Employee info */}
        <div className="rounded-lg bg-muted/50 p-3 text-sm">
          <p className="text-xs text-muted-foreground mb-1">Requesting employee</p>
          <p className="font-medium">{claim.employee?.name ?? 'Unknown'}</p>
          {claim.employee?.position && (
            <p className="text-xs text-muted-foreground">{claim.employee.position}</p>
          )}
        </div>

        {/* Shift name */}
        {claim.shift_template?.name && (
          <div className="flex items-start gap-2 rounded-md bg-green-50 p-3 dark:bg-green-950/20">
            <FileText className="mt-0.5 h-4 w-4 text-green-600 dark:text-green-400" />
            <div className="flex-1">
              <p className="text-xs font-medium text-green-900 dark:text-green-100">Shift Template:</p>
              <p className="mt-1 text-sm text-green-700 dark:text-green-300">{claim.shift_template.name}</p>
            </div>
          </div>
        )}

        {/* Action Buttons */}
        <div className="flex gap-2">
          <Button
            onClick={onReject}
            disabled={disabled}
            variant="outline"
            className="flex-1 border-red-200 text-red-600 hover:bg-red-50 dark:border-red-800 dark:text-red-400 dark:hover:bg-red-950/20"
          >
            <XCircle className="mr-2 h-4 w-4" />
            Reject
          </Button>
          <Button onClick={onApprove} disabled={disabled} className="flex-1">
            <CheckCircle className="mr-2 h-4 w-4" />
            Approve
          </Button>
        </div>
      </CardContent>
    </Card>
  );
};

// ---------------------------------------------------------------------------
// Shared remove button — used by both OpenTradeCard and StalePendingRow
// ---------------------------------------------------------------------------

interface RemoveButtonProps {
  isRemoving: boolean;
  onClick: () => void;
  /** Destructive-outline style (StalePendingRow) vs filled destructive (OpenTradeCard). */
  variant?: 'destructive' | 'outline-destructive';
}

const RemoveButton = ({ isRemoving, onClick, variant = 'destructive' }: RemoveButtonProps) => (
  <Button
    size="sm"
    variant={variant === 'destructive' ? 'destructive' : 'outline'}
    className={
      variant === 'outline-destructive'
        ? 'h-7 text-[12px] border-destructive/40 text-destructive hover:bg-destructive/10'
        : 'h-7 text-[12px]'
    }
    disabled={isRemoving}
    onClick={onClick}
  >
    {isRemoving ? (
      <>
        <Loader2 className="mr-1.5 h-3 w-3 animate-spin" />
        Removing…
      </>
    ) : (
      'Remove'
    )}
  </Button>
);

// Open Trade Card
interface OpenTradeCardBaseProps {
  trade: ShiftTrade;
  /** Restaurant time zone for every date on the card. */
  tz: string;
  /** Current time in ms, for the relative refusal time. */
  nowMs: number;
}

/** An expired trade: the shift started. The manager can only remove it. */
interface ExpiredOpenTradeCardProps extends OpenTradeCardBaseProps {
  expired: true;
  /** Whether a delete is currently in-flight for this specific trade. */
  isRemoving: boolean;
  /** Called when the manager clicks the Remove button. */
  onRemove: () => void;
}

/** An active trade: the manager can cancel it and see its pickup refusals. */
interface ActiveOpenTradeCardProps extends OpenTradeCardBaseProps {
  // Required, and compared with ===: with strictNullChecks off, a truthiness
  // check or an optional `false` does not narrow the union.
  expired: false;
  /** Pickup refusals of this trade, newest first. Undefined while they load or fail. */
  refusals?: readonly TradePickupRefusal[];
  /** Called when the manager clicks Cancel trade. */
  onCancel?: () => void;
  /** Receives the Cancel trade button, for the focus after a cancel. */
  cancelButtonRef?: (el: HTMLButtonElement | null) => void;
}

type OpenTradeCardProps = ExpiredOpenTradeCardProps | ActiveOpenTradeCardProps;

const OpenTradeCard = (props: OpenTradeCardProps) => {
  const { trade, tz, nowMs } = props;
  if (!trade.offered_shift || !trade.offered_by) {
    return null;
  }

  const offerer = trade.offered_by.name ?? 'Unknown';
  const shiftDay = formatInstant(trade.offered_shift.start_time, tz, 'EEE, MMM d');
  const shiftStart = formatInstant(trade.offered_shift.start_time, tz, 'h:mm a');
  const shiftEnd = formatInstant(trade.offered_shift.end_time, tz, 'h:mm a');
  const postedDay = formatInstant(trade.created_at, tz, 'MMM d');

  return (
    <div className={`flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between rounded-lg border p-4 ${
      props.expired === true
        ? 'border-border/40 bg-muted/20'
        : 'border-border/40 bg-background'
    }`}>
      <div className="flex-1 min-w-0 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[14px] font-medium text-foreground">{offerer}</span>
          <span className="text-muted-foreground">•</span>
          <span className="text-[13px] text-muted-foreground">{trade.offered_by.position ?? ''}</span>
          {props.expired === true && (
            <Badge variant="outline" className="text-xs text-muted-foreground">
              Expired
            </Badge>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-muted-foreground">
          <span>{shiftDay}</span>
          <span>
            {shiftStart} - {shiftEnd}
          </span>
          <Badge variant="outline" className="text-xs">
            {trade.offered_shift.position}
          </Badge>
          {trade.offered_shift.is_published === false && <TentativeDraftBadge />}
        </div>
        {trade.reason && (
          <p className="text-xs text-muted-foreground italic">"{trade.reason}"</p>
        )}
        {props.expired === false && props.refusals && props.refusals.length > 0 && (
          <PickupRefusalLine refusals={props.refusals} tz={tz} nowMs={nowMs} />
        )}
      </div>
      <div className="flex flex-row flex-wrap items-center justify-between gap-2 sm:flex-col sm:items-end">
        {props.expired === true ? (
          <RemoveButton isRemoving={props.isRemoving} onClick={props.onRemove} />
        ) : (
          <div className="flex items-center gap-2">
            <Badge variant="outline" className="border-border/40 text-foreground">
              Open
            </Badge>
            {props.onCancel && (
              <Button
                ref={props.cancelButtonRef}
                variant="ghost"
                className="h-9 px-4 rounded-lg text-[13px] font-medium text-destructive hover:text-destructive/80"
                aria-label={`Cancel trade for ${offerer} on ${shiftDay}`}
                onClick={props.onCancel}
              >
                Cancel trade
              </Button>
            )}
          </div>
        )}
        <p className="text-xs text-muted-foreground">
          Posted {postedDay}
        </p>
      </div>
    </div>
  );
};

// The last pickup refusal of an open trade, with the rest behind "{n} more" (D8)
interface PickupRefusalLineProps {
  refusals: readonly TradePickupRefusal[];
  tz: string;
  nowMs: number;
}

const RefusalTime = ({ at, tz, nowMs }: { at: string; tz: string; nowMs: number }) => (
  <time dateTime={at} title={formatInstant(at, tz, 'MMM d, yyyy h:mm a')}>
    {formatRelativeTime(at, nowMs)}
  </time>
);

// A refusal reason as text. A warn reason did not stop the pickup, so it
// gets a "Warning:" label.
const reasonText = (reason: PolicyFinding) =>
  reason.mode === 'warn' ? `Warning: ${reason.message}` : reason.message;

// All reasons of an earlier refusal: the block reasons first, then the warn
// reasons. Array.prototype.sort is stable, so each group keeps server order.
const refusalText = (reasons: readonly PolicyFinding[]) =>
  [...reasons]
    .sort((a, b) => Number(a.mode === 'warn') - Number(b.mode === 'warn'))
    .map(reasonText)
    .join(' ');

const PickupRefusalLine = ({ refusals, tz, nowMs }: PickupRefusalLineProps) => {
  const [expanded, setExpanded] = useState(false);
  const [last, ...earlier] = refusals;
  // The reasons hold the warn findings too. The line shows the block that
  // stopped the pickup, so a warning never shows as the cause.
  const firstReason = primaryFinding(last.reasons);
  const otherReasons = last.reasons.filter((reason) => reason !== firstReason);
  const moreCount = otherReasons.length + earlier.length;

  return (
    <div className="space-y-1">
      <p className="text-[13px] text-muted-foreground">
        <Ban className="mr-1 inline h-3.5 w-3.5 align-[-2px]" aria-hidden="true" />
        {last.employee_name} could not pick this up{' '}
        <RefusalTime at={last.updated_at} tz={tz} nowMs={nowMs} />
        : {firstReason?.message ?? 'No reason given.'}
      </p>
      {moreCount > 0 && (
        <Collapsible open={expanded} onOpenChange={setExpanded}>
          <CollapsibleTrigger asChild>
            <button
              type="button"
              className="inline-flex items-center gap-1 rounded-md text-[12px] font-medium text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              {moreCount} more
              <ChevronDown
                className={`h-3.5 w-3.5 transition-transform ${expanded ? 'rotate-180' : ''}`}
                aria-hidden="true"
              />
            </button>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <ul className="mt-1 space-y-1 border-l border-border/40 pl-3 text-[12px] text-muted-foreground">
              {otherReasons.map((reason) => (
                <li key={`last-${reason.rule}-${reason.mode}-${reason.message}`}>
                  {last.employee_name}: {reasonText(reason)}
                </li>
              ))}
              {earlier.map((refusal) => (
                <li key={`${refusal.employee_id}-${refusal.updated_at}`}>
                  {refusal.employee_name} could not pick this up{' '}
                  <RefusalTime at={refusal.updated_at} tz={tz} nowMs={nowMs} />
                  : {refusalText(refusal.reasons) || 'No reason given.'}
                </li>
              ))}
            </ul>
          </CollapsibleContent>
        </Collapsible>
      )}
    </div>
  );
};

// Body of the manager cancel dialog (D8). The note stays after an error.
interface CancelTradeDialogBodyProps {
  trade: ShiftTrade;
  tz: string;
  note: string;
  onNoteChange: (note: string) => void;
  isPending: boolean;
  onKeep: () => void;
  onConfirm: (e: ReactMouseEvent) => void;
}

const CancelTradeDialogBody = ({
  trade,
  tz,
  note,
  onNoteChange,
  isPending,
  onKeep,
  onConfirm,
}: CancelTradeDialogBodyProps) => {
  const offerer = trade.offered_by?.name ?? 'Unknown';
  const shiftDay = trade.offered_shift
    ? formatInstant(trade.offered_shift.start_time, tz, 'EEEE, MMMM d, yyyy')
    : null;

  return (
    <>
      <DialogHeader className="px-6 pt-6 pb-4 border-b border-border/40">
        <div className="flex items-center gap-3">
          <div className="h-10 w-10 rounded-xl bg-destructive/10 flex items-center justify-center">
            <Ban className="h-5 w-5 text-destructive" aria-hidden="true" />
          </div>
          <div>
            <DialogTitle className="text-[17px] font-semibold text-foreground">
              Cancel trade?
            </DialogTitle>
            <DialogDescription className="text-[13px] text-muted-foreground mt-0.5">
              The shift stays with {offerer}. {offerer} gets a notice.
            </DialogDescription>
          </div>
        </div>
      </DialogHeader>

      <div className="px-6 py-5 space-y-5">
        <div className="rounded-xl border border-border/40 bg-muted/30 p-4 space-y-1 text-[14px]">
          <p>
            <span className="font-medium text-foreground">Posted by:</span>{' '}
            <span className="text-muted-foreground">{offerer}</span>
          </p>
          {shiftDay && (
            <p>
              <span className="font-medium text-foreground">Shift date:</span>{' '}
              <span className="text-muted-foreground">{shiftDay}</span>
            </p>
          )}
        </div>

        <div className="space-y-2">
          <Label
            htmlFor="cancel-trade-note"
            className="text-[12px] font-medium text-muted-foreground uppercase tracking-wider"
          >
            Note to the employee
          </Label>
          <Textarea
            id="cancel-trade-note"
            value={note}
            onChange={(e) => onNoteChange(e.target.value)}
            maxLength={CANCEL_NOTE_MAX}
            rows={3}
            placeholder="Optional"
            className="text-[14px] bg-muted/30 border-border/40 rounded-lg focus-visible:ring-1 focus-visible:ring-border"
          />
          <p className="text-right text-[12px] text-muted-foreground" aria-live="polite">
            {note.length}/{CANCEL_NOTE_MAX}
          </p>
        </div>

        <DialogFooter>
          <Button
            variant="outline"
            onClick={onKeep}
            disabled={isPending}
            className="h-9 px-4 rounded-lg text-[13px] font-medium"
          >
            Keep trade
          </Button>
          <Button
            variant="destructive"
            onClick={onConfirm}
            disabled={isPending}
            className="h-9 px-4 rounded-lg text-[13px] font-medium"
          >
            {isPending ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
                Cancelling…
              </>
            ) : (
              'Cancel trade'
            )}
          </Button>
        </DialogFooter>
      </div>
    </>
  );
};

// Stale Pending Row (ghost or expired pending_approval trade)
interface StalePendingRowProps {
  trade: ShiftTrade;
  isRemoving: boolean;
  onRemove: () => void;
}

const StalePendingRow = ({ trade, isRemoving, onRemove }: StalePendingRowProps) => {
  if (!trade.offered_shift) return null;

  const shiftStart = new Date(trade.offered_shift.start_time);
  const isGhost = !trade.accepted_by;

  return (
    <div className="flex items-center justify-between rounded-lg border border-border/40 bg-muted/20 p-3">
      <div className="flex-1 space-y-0.5">
        <div className="flex items-center gap-2 text-[14px]">
          <span className="font-medium">{trade.offered_by?.name ?? 'Unknown'}</span>
          <span className="text-muted-foreground">•</span>
          <span className="text-muted-foreground">{trade.offered_shift.position}</span>
          {trade.offered_shift.is_published === false && <TentativeDraftBadge />}
          <Badge variant="outline" className="text-[12px] text-muted-foreground">
            {isGhost ? 'Ghost' : 'Expired'}
          </Badge>
        </div>
        <p className="text-[12px] text-muted-foreground">
          {format(shiftStart, 'EEE, MMM d, yyyy')}
          {isGhost && ' — accepter no longer exists'}
        </p>
      </div>
      <RemoveButton isRemoving={isRemoving} onClick={onRemove} variant="outline-destructive" />
    </div>
  );
};
