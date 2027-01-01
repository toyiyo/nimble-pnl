import { useState, useMemo, useCallback, useRef, memo, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useVirtualizer } from '@tanstack/react-virtual';

import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible';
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
import {
  EmployeePageHeader,
  NoRestaurantState,
  EmployeePageSkeleton,
  EmployeeNotLinkedState,
} from '@/components/employee';
import { EnableNotificationsBanner } from '@/components/EnableNotificationsBanner';
import { OpenShiftCard } from '@/components/scheduling/OpenShiftCard';
import { ClaimConfirmDialog } from '@/components/scheduling/ClaimConfirmDialog';
import { ShiftProtectionWarning } from '@/components/scheduling/ShiftProtectionWarning';
import { TentativeDraftBadge } from '@/components/schedule/TentativeDraftBadge';

import {
  AlertTriangle,
  Bell,
  Briefcase,
  Calendar,
  Clock,
  MapPin,
  User,
  ChevronDown,
  ChevronUp,
  CheckCircle,
  Home,
  XCircle,
  type LucideIcon,
} from 'lucide-react';

import { useRestaurantContext } from '@/contexts/RestaurantContext';
import { useRestaurantClock } from '@/hooks/useRestaurantClock';
import { useCurrentEmployee } from '@/hooks/useCurrentEmployee';
import { useMarketplaceRange } from '@/hooks/useMarketplaceRange';
import { useAvailableShifts, AvailableShiftItem } from '@/hooks/useAvailableShifts';
import { useOpenShiftClaims, useClaimOpenShift } from '@/hooks/useOpenShiftClaims';
import { useMyShifts } from '@/hooks/useShifts';
import { useAcceptShiftTrade } from '@/hooks/useShiftTrades';
import { useShiftProtection } from '@/hooks/useShiftProtection';
import { usePermissions } from '@/hooks/usePermissions';
import { useTradeDeepLink } from '@/hooks/useTradeDeepLink';
import { useTradePickupFindings, soonestTradeIds } from '@/hooks/useTradePickupFindings';

import type { MarketplaceTrade } from '@/hooks/useShiftTrades';
import type { OpenShift, OpenShiftClaim } from '@/types/scheduling';
import type { TradeLinkSource } from '@/lib/tradeDeepLink';

import { format } from 'date-fns';
import { formatInstant } from '@/lib/restaurantClock';
import { getAreaMismatch, type AreaMismatch } from '@/lib/shiftTradeArea';
import { hasScheduleConflict } from '@/lib/openShiftHelpers';
import { tradeDeadlineFinding, type PolicyFinding } from '@/lib/shiftProtection';
import { parseDateLocal } from '@/lib/dateUtils';
import { cn } from '@/lib/utils';

// ---- Memoized trade card (no hooks) ----

interface TradeCardProps {
  trade: MarketplaceTrade;
  onAccept: (tradeId: string) => void;
  isAccepting: boolean;
  currentEmployeeId: string;
  areaMismatch?: AreaMismatch | null;
  /** The deep link points at this trade. */
  isHighlighted: boolean;
  highlightSource: TradeLinkSource | null;
  /** The restaurant's time zone. All date and time labels use it, not the viewer's. */
  timezone: string;
  /** The server pickup findings of the viewer for this trade (D2c). Stable reference. */
  findings: readonly PolicyFinding[];
}

const NO_FINDINGS: readonly PolicyFinding[] = Object.freeze([]);

const HIGHLIGHT_SOURCE_LABEL: Record<TradeLinkSource, { icon: LucideIcon; text: string }> = {
  reminder: { icon: Bell, text: 'From your reminder' },
  home: { icon: Home, text: 'From your home screen' },
};

function formatTradeTime(startTime: string, endTime: string, timezone: string): string {
  const startLabel = formatInstant(startTime, timezone, 'h:mm a');
  const endLabel = formatInstant(endTime, timezone, 'h:mm a');
  return `${startLabel} - ${endLabel}`;
}

const TradeCard = memo(function TradeCard({
  trade,
  onAccept,
  isAccepting,
  currentEmployeeId,
  areaMismatch,
  isHighlighted,
  highlightSource,
  timezone,
  findings,
}: TradeCardProps) {
  if (!trade?.offered_shift) return null;

  const isPast = new Date(trade.offered_shift.start_time) < new Date();
  const dateLabel = formatInstant(trade.offered_shift.start_time, timezone, 'EEE, MMM d');
  const timeLabel = formatTradeTime(
    trade.offered_shift.start_time,
    trade.offered_shift.end_time,
    timezone,
  );
  const name = trade.offered_by?.name ?? 'teammate';

  const mismatchId = `area-mismatch-${trade.id}`;
  const blockId = `pickup-block-${trade.id}`;
  const blockFinding = findings.find((f) => f.mode === 'block');
  const warnFindings = findings.filter((f) => f.mode === 'warn');
  const sourceLabel = highlightSource ? HIGHLIGHT_SOURCE_LABEL[highlightSource] : null;

  return (
    <div
      data-trade-id={trade.id}
      // The deep link focuses this root. `ring-inset` stops the scroll
      // container from clipping the ring.
      tabIndex={isHighlighted ? -1 : undefined}
      aria-current={isHighlighted ? 'true' : undefined}
      className={cn(
        'group flex flex-col gap-2 p-4 rounded-xl border border-border/40 bg-background hover:border-border transition-colors',
        isPast && 'opacity-60',
        isHighlighted && 'outline-none ring-2 ring-inset ring-foreground',
      )}
    >
      {/* Row 1: shift info + action button */}
      <div className="flex items-center justify-between">
        <div className="min-w-0 space-y-1.5">
          {isHighlighted && sourceLabel && (
            <div className="flex items-center gap-1.5 text-[12px] text-muted-foreground">
              <sourceLabel.icon className="h-3.5 w-3.5" aria-hidden="true" />
              {sourceLabel.text}
            </div>
          )}
          <span className="text-[11px] px-1.5 py-0.5 rounded-md bg-amber-500/10 text-amber-600 font-medium">
            SHIFT TRADE
          </span>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-muted-foreground">
            <span className="flex items-center gap-1">
              <Calendar className="h-3.5 w-3.5" aria-hidden="true" />
              {dateLabel}
            </span>
            <span className="flex items-center gap-1">
              <Clock className="h-3.5 w-3.5" aria-hidden="true" />
              {timeLabel}
            </span>
            <span className="flex items-center gap-1">
              <MapPin className="h-3.5 w-3.5" aria-hidden="true" />
              {trade.offered_shift.position}
            </span>
            {trade.offered_shift.is_published === false && <TentativeDraftBadge />}
          </div>
          <div className="flex items-center gap-1.5 text-[13px] text-muted-foreground">
            <User className="h-3.5 w-3.5" aria-hidden="true" />
            <span>From: {name}</span>
          </div>
          {trade.reason && (
            <div className="text-[12px] text-muted-foreground italic">{trade.reason}</div>
          )}
        </div>

        <div className="ml-4 flex-shrink-0">
          {(() => {
            if (trade.status === 'pending_approval') {
              return (
                <span className="text-[11px] px-1.5 py-0.5 rounded-md bg-amber-500/10 text-amber-600 font-medium">
                  Pending Approval
                </span>
              );
            }
            if (blockFinding) {
              return (
                <Button
                  disabled
                  className="h-9 px-4 rounded-lg bg-foreground text-background hover:bg-foreground/90 text-[13px] font-medium"
                  aria-label={`Accept trade from ${name} on ${dateLabel}`}
                  aria-describedby={blockId}
                >
                  Accept
                </Button>
              );
            }
            if (areaMismatch) {
              return (
                <Button
                  onClick={() => onAccept(trade.id)}
                  disabled={isPast || isAccepting}
                  className="h-9 px-4 rounded-lg bg-foreground text-background hover:bg-foreground/90 text-[13px] font-medium"
                  aria-label={`Claim anyway — trade from ${name} on ${dateLabel}`}
                  aria-describedby={mismatchId}
                >
                  {isAccepting ? 'Claiming...' : 'Claim anyway'}
                </Button>
              );
            }
            return (
              <Button
                onClick={() => onAccept(trade.id)}
                disabled={isPast || isAccepting}
                className="h-9 px-4 rounded-lg bg-foreground text-background hover:bg-foreground/90 text-[13px] font-medium"
                aria-label={`Accept trade from ${name} on ${dateLabel}`}
              >
                {isAccepting ? 'Accepting...' : 'Accept'}
              </Button>
            );
          })()}
          {trade.target_employee_id === currentEmployeeId && (
            <div className="text-[11px] text-muted-foreground mt-1">Offered to you</div>
          )}
        </div>
      </div>

      {/* A server block finding: the viewer cannot pick up this trade. */}
      {blockFinding && (
        <div
          id={blockId}
          className="flex items-start gap-2 p-2.5 rounded-lg bg-destructive/10 border border-destructive/20 text-destructive"
        >
          <XCircle className="h-4 w-4 mt-0.5 flex-shrink-0" aria-hidden="true" />
          <span className="text-[13px]">You can't pick this up: {blockFinding.message}</span>
        </div>
      )}

      {/* Server warn findings: the accept asks for a confirm first. */}
      {!blockFinding && warnFindings.length > 0 && (
        <div className="flex items-start gap-2 p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/20">
          <AlertTriangle
            className="h-4 w-4 text-warning-strong mt-0.5 flex-shrink-0"
            aria-hidden="true"
          />
          <div className="space-y-0.5">
            {warnFindings.map((f) => (
              <p key={f.rule} className="text-[13px] text-warning-strong">
                {f.message}
              </p>
            ))}
          </div>
        </div>
      )}

      {/* Row 2: area-mismatch warning panel (full-width, only when mismatch) */}
      {areaMismatch && (
        <div
          id={mismatchId}
          className="flex items-start gap-2 p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/20"
        >
          <AlertTriangle
            className="h-4 w-4 text-amber-600 mt-0.5 flex-shrink-0"
            aria-hidden="true"
          />
          <span className="text-[13px] text-amber-600">
            This is a {areaMismatch.offeredArea} shift — you work {areaMismatch.claimerArea}.
          </span>
        </div>
      )}
    </div>
  );
}, (prev, next) => {
  return (
    prev.trade?.id === next.trade?.id &&
    prev.trade?.status === next.trade?.status &&
    prev.trade?.offered_shift?.is_published === next.trade?.offered_shift?.is_published &&
    prev.trade?.offered_shift?.start_time === next.trade?.offered_shift?.start_time &&
    prev.trade?.offered_shift?.end_time === next.trade?.offered_shift?.end_time &&
    prev.trade?.offered_shift?.position === next.trade?.offered_shift?.position &&
    prev.isAccepting === next.isAccepting &&
    prev.currentEmployeeId === next.currentEmployeeId &&
    prev.areaMismatch?.offeredArea === next.areaMismatch?.offeredArea &&
    prev.areaMismatch?.claimerArea === next.areaMismatch?.claimerArea &&
    prev.isHighlighted === next.isHighlighted &&
    prev.highlightSource === next.highlightSource &&
    prev.timezone === next.timezone &&
    prev.findings === next.findings
  );
});

// ---- Claim status badge ----

function claimStatusBadge(status: OpenShiftClaim['status']) {
  switch (status) {
    case 'approved':
      return (
        <span className="flex items-center gap-1 text-[11px] px-1.5 py-0.5 rounded-md bg-emerald-500/10 text-emerald-600 font-medium">
          <CheckCircle className="h-3 w-3" aria-hidden="true" />
          Approved
        </span>
      );
    case 'rejected':
      return (
        <span className="flex items-center gap-1 text-[11px] px-1.5 py-0.5 rounded-md bg-destructive/10 text-destructive font-medium">
          <XCircle className="h-3 w-3" aria-hidden="true" />
          Rejected
        </span>
      );
    case 'cancelled':
      return (
        <span className="text-[11px] px-1.5 py-0.5 rounded-md bg-muted text-muted-foreground font-medium">
          Cancelled
        </span>
      );
    default:
      return (
        <span className="flex items-center gap-1 text-[11px] px-1.5 py-0.5 rounded-md bg-amber-500/10 text-amber-600 font-medium">
          <Clock className="h-3 w-3" aria-hidden="true" />
          Pending
        </span>
      );
  }
}

// ---- Feed body: loading, error, empty or the list ----

function ShiftsFeedBody({
  loading,
  error,
  isEmpty,
  onRetry,
  renderList,
}: {
  loading: boolean;
  error: boolean;
  isEmpty: boolean;
  onRetry: () => void;
  renderList: () => ReactNode;
}) {
  if (loading) {
    return (
      <div className="space-y-3">
        <Skeleton className="h-[100px] w-full rounded-xl" />
        <Skeleton className="h-[100px] w-full rounded-xl" />
        <Skeleton className="h-[100px] w-full rounded-xl" />
      </div>
    );
  }

  // Without this state, a failed load reads as "No shifts available".
  if (error) {
    return (
      <div className="flex flex-col items-center justify-center gap-3 py-16 text-center">
        <AlertTriangle className="h-6 w-6 text-destructive" aria-hidden="true" />
        <h3 className="text-[14px] font-medium text-foreground">Could not load shifts.</h3>
        <Button
          variant="outline"
          onClick={onRetry}
          className="h-9 px-4 rounded-lg text-[13px] font-medium"
        >
          Try again
        </Button>
      </div>
    );
  }

  if (isEmpty) {
    return (
      <div className="flex flex-col items-center justify-center py-16 text-center">
        <Briefcase className="h-12 w-12 text-muted-foreground mb-4" aria-hidden="true" />
        <h3 className="text-[14px] font-medium text-foreground mb-1">No shifts available</h3>
        <p className="text-[13px] text-muted-foreground max-w-sm">
          There are currently no open shifts or trades. Check back later.
        </p>
      </div>
    );
  }

  return <>{renderList()}</>;
}

// ---- Main page ----

export default function AvailableShiftsPage() {
  const { selectedRestaurant } = useRestaurantContext();
  const restaurantId = selectedRestaurant?.restaurant_id ?? null;
  const { tz } = useRestaurantClock();
  const { currentEmployee, loading: empLoading, error: empError } = useCurrentEmployee(restaurantId);

  const { start: weekStart, end: weekEnd } = useMarketplaceRange();

  const {
    items,
    loading: feedLoading,
    error: feedError,
    refetch: refetchFeed,
  } = useAvailableShifts(
    restaurantId,
    currentEmployee?.id ?? null,
    weekStart,
    weekEnd,
    tz,
  );
  const { claims, loading: claimsLoading } = useOpenShiftClaims(restaurantId, currentEmployee?.id);
  const claimMutation = useClaimOpenShift();
  const { mutate: acceptTrade, isPending: isAcceptingTrade } = useAcceptShiftTrade();

  // The server pickup findings (D2c). The same 100 soonest ids as the Home
  // card and the nav badge, so all three share one request.
  const findingsTradeIds = useMemo(
    () =>
      soonestTradeIds(
        items.flatMap((i) => (i.type === 'trade' && i.trade ? [i.trade] : [])),
      ),
    [items],
  );
  const { findings: pickupFindings } = useTradePickupFindings(
    restaurantId,
    currentEmployee?.id ?? null,
    findingsTradeIds,
  );

  // Employee's existing shifts for conflict detection
  const { shifts: myShifts, loading: myShiftsLoading } = useMyShifts(
    restaurantId,
    currentEmployee?.id ?? null,
    weekStart,
    weekEnd,
  );
  const employeeShifts = useMemo(() => {
    return myShifts.filter((s) => s.status !== 'cancelled');
  }, [myShifts]);

  // Conflict map: template_id-date -> boolean
  const conflictMap = useMemo(() => {
    const map = new Map<string, boolean>();
    for (const item of items) {
      if (item.type !== 'open_shift' || !item.openShift) continue;
      const os = item.openShift;
      const shiftDate = os.shift_date; // YYYY-MM-DD

      map.set(
        item.key,
        hasScheduleConflict(shiftDate, os.start_time, os.end_time, employeeShifts, tz),
      );
    }
    return map;
  }, [items, employeeShifts, tz]);

  // Claim dialog state (single dialog pattern)
  const [claimTarget, setClaimTarget] = useState<OpenShift | null>(null);

  const handleClaim = useCallback((openShift: OpenShift) => {
    setClaimTarget(openShift);
  }, []);

  const handleConfirmClaim = useCallback(async () => {
    if (!claimTarget || !restaurantId || !currentEmployee) return;
    await claimMutation.mutateAsync({
      restaurantId,
      templateId: claimTarget.template_id,
      shiftDate: claimTarget.shift_date,
      employeeId: currentEmployee.id,
    });
    setClaimTarget(null);
  }, [claimTarget, restaurantId, currentEmployee, claimMutation]);

  const [acceptingTradeId, setAcceptingTradeId] = useState<string | null>(null);

  // Shift Protection: show the deadline rule BEFORE the accept commits.
  // A capability holder is exempt from block, matching the server.
  const { protection } = useShiftProtection(restaurantId);
  const { hasCapability, isResolved } = usePermissions();
  const isExemptFromBlock = isResolved && hasCapability('edit:scheduling');
  const [tradeConfirm, setTradeConfirm] = useState<{
    tradeId: string;
    findings: PolicyFinding[];
    blocked: boolean;
  } | null>(null);

  const performAcceptTrade = useCallback((tradeId: string) => {
    if (!currentEmployee?.id) return;
    setAcceptingTradeId(tradeId);
    acceptTrade(
      { tradeId, acceptingEmployeeId: currentEmployee.id },
      {
        // The hook shows the toasts. The page only clears its own state.
        onSettled: () => {
          setAcceptingTradeId(null);
          setTradeConfirm(null);
        },
      },
    );
  }, [currentEmployee, acceptTrade]);

  const handleAcceptTrade = useCallback((tradeId: string) => {
    const tradeItem = items.find((i) => i.type === 'trade' && i.trade?.id === tradeId);
    // The deadline rule stays on the client with the live clock. The RPC
    // does not return it (D2c).
    const deadline = tradeDeadlineFinding(
      protection,
      tradeItem?.trade?.offered_shift?.start_time,
      new Date()
    );
    const serverWarnings = (pickupFindings[tradeId] ?? []).filter((f) => f.mode === 'warn');
    const findings = deadline ? [deadline, ...serverWarnings] : serverWarnings;
    if (findings.length > 0) {
      setTradeConfirm({
        tradeId,
        findings,
        blocked: deadline?.mode === 'block' && !isExemptFromBlock,
      });
      return;
    }
    performAcceptTrade(tradeId);
  }, [items, protection, pickupFindings, isExemptFromBlock, performAcceptTrade]);

  // Claims collapsible
  const [claimsOpen, setClaimsOpen] = useState(false);

  // Virtualized list
  const parentRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => 100,
    overscan: 5,
  });

  const loading = feedLoading || myShiftsLoading;

  // All hooks stay above the early returns below.
  const { highlightedTradeId, highlightSource } = useTradeDeepLink({
    items,
    loading,
    error: !!feedError,
    employeeLoading: empLoading,
    employeeError: !!empError,
    hasEmployee: !!currentEmployee,
    listRef: parentRef,
    virtualizer,
  });

  // Early returns
  if (!selectedRestaurant) return <NoRestaurantState />;
  if (empLoading) return <EmployeePageSkeleton />;
  if (!currentEmployee) return <EmployeeNotLinkedState />;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row gap-4 justify-between items-start sm:items-center">
        <EmployeePageHeader
          icon={Briefcase}
          title="Available Shifts"
          subtitle="Open shifts and trades you can pick up"
        />
        <Link to="/employee/schedule" className="w-full sm:w-auto">
          <Button variant="outline" className="w-full sm:w-auto border-primary/20 hover:bg-primary/5">
            <Calendar className="h-4 w-4 mr-2" aria-hidden="true" />
            My Schedule
          </Button>
        </Link>
      </div>

      <EnableNotificationsBanner />

      {/* Feed */}
      <div className="space-y-3">
        <div className="flex items-center gap-2">
          <h2 className="text-[17px] font-semibold text-foreground">Shifts Available</h2>
          {!loading && !feedError && (
            <span className="text-[11px] px-1.5 py-0.5 rounded-md bg-muted font-medium">
              {items.length}
            </span>
          )}
        </div>

        <ShiftsFeedBody
          loading={loading}
          error={!!feedError}
          isEmpty={items.length === 0}
          onRetry={() => refetchFeed()}
          renderList={() => (
            <div
              ref={parentRef}
              className="max-h-[60vh] overflow-y-auto"
            >
              <div
                style={{
                  height: `${virtualizer.getTotalSize()}px`,
                  width: '100%',
                  position: 'relative',
                }}
              >
                {virtualizer.getVirtualItems().map((virtualRow) => {
                  const item = items[virtualRow.index];
                  return (
                    <div
                      key={item.key}
                      data-index={virtualRow.index}
                      ref={virtualizer.measureElement}
                      style={{
                        position: 'absolute',
                        top: 0,
                        left: 0,
                        width: '100%',
                        transform: `translateY(${virtualRow.start}px)`,
                      }}
                    >
                      <div className="pb-3">
                        {item.type === 'open_shift' && item.openShift ? (
                          <OpenShiftCard
                            openShift={item.openShift}
                            hasConflict={conflictMap.get(item.key) ?? false}
                            onClaim={handleClaim}
                            isClaiming={claimMutation.isPending && claimTarget?.template_id === item.openShift.template_id && claimTarget?.shift_date === item.openShift.shift_date}
                          />
                        ) : item.type === 'trade' && item.trade ? (
                          <TradeCard
                            trade={item.trade}
                            onAccept={handleAcceptTrade}
                            isAccepting={isAcceptingTrade && acceptingTradeId === item.trade.id}
                            currentEmployeeId={currentEmployee.id}
                            areaMismatch={getAreaMismatch(item.trade.offered_by?.area, currentEmployee.area)}
                            isHighlighted={highlightedTradeId === item.trade.id}
                            highlightSource={highlightedTradeId === item.trade.id ? highlightSource : null}
                            timezone={tz}
                            findings={pickupFindings[item.trade.id] ?? NO_FINDINGS}
                          />
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        />
      </div>

      {/* My Claims section */}
      {!claimsLoading && claims.length > 0 && (
        <Collapsible open={claimsOpen} onOpenChange={setClaimsOpen}>
          <CollapsibleTrigger asChild>
            <button
              className="flex items-center gap-2 w-full text-left"
              aria-label={claimsOpen ? 'Collapse my claims' : 'Expand my claims'}
            >
              <h2 className="text-[17px] font-semibold text-foreground">My Claims</h2>
              <span className="text-[11px] px-1.5 py-0.5 rounded-md bg-muted font-medium">
                {claims.length}
              </span>
              {claimsOpen ? (
                <ChevronUp className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
              ) : (
                <ChevronDown className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
              )}
            </button>
          </CollapsibleTrigger>
          <CollapsibleContent className="mt-3 space-y-2">
            {claims.map((claim) => (
              <div
                key={claim.id}
                className="flex items-center justify-between p-3 rounded-xl border border-border/40 bg-background"
              >
                <div className="min-w-0 space-y-1">
                  <div className="text-[14px] font-medium text-foreground">
                    {claim.shift_template?.name ?? 'Shift'}
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-muted-foreground">
                    <span className="flex items-center gap-1">
                      <Calendar className="h-3.5 w-3.5" aria-hidden="true" />
                      {format(parseDateLocal(claim.shift_date), 'EEE, MMM d')}
                    </span>
                    {claim.shift_template && (
                      <span className="flex items-center gap-1">
                        <MapPin className="h-3.5 w-3.5" aria-hidden="true" />
                        {claim.shift_template.position}
                      </span>
                    )}
                  </div>
                </div>
                <div className="ml-4 flex-shrink-0">
                  {claimStatusBadge(claim.status)}
                </div>
              </div>
            ))}
          </CollapsibleContent>
        </Collapsible>
      )}

      {/* Shift Protection: late-trade confirmation */}
      <AlertDialog open={!!tradeConfirm} onOpenChange={(open) => { if (!open) setTradeConfirm(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Accept this trade?</AlertDialogTitle>
            <AlertDialogDescription>
              A shift protection rule applies to this trade.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {tradeConfirm && (
            <ShiftProtectionWarning
              id="accept-trade-policy-warning"
              messages={tradeConfirm.findings.map((f) => f.message)}
              footnote={
                tradeConfirm.blocked
                  ? 'A shift protection rule closed this trade for accepts.'
                  : 'A manager must still approve this trade.'
              }
            />
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isAcceptingTrade}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                if (tradeConfirm) performAcceptTrade(tradeConfirm.tradeId);
              }}
              disabled={isAcceptingTrade || tradeConfirm?.blocked}
              aria-describedby={tradeConfirm?.blocked ? 'accept-trade-policy-warning' : undefined}
            >
              {isAcceptingTrade ? 'Accepting…' : 'Accept anyway'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Claim confirmation dialog */}
      <ClaimConfirmDialog
        open={!!claimTarget}
        onOpenChange={(open) => { if (!open) setClaimTarget(null); }}
        openShift={claimTarget}
        onConfirm={handleConfirmClaim}
        isPending={claimMutation.isPending}
      />
    </div>
  );
}
