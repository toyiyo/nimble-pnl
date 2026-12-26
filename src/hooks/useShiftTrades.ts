import { useQuery, useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { supabase } from '@/integrations/supabase/client';
import { useToast } from '@/hooks/use-toast';
import { AUTO_EXPIRED_NOTE, type ShiftTradeCancelReason } from '@/lib/shiftTradeStatus';
import {
  PickupRefusedError,
  PolicyWarningError,
  shiftProtectionErrorToast,
  throwIfPolicyBlocked,
  type PolicyFinding,
  type RpcPolicyResult,
} from '@/lib/shiftProtection';

export interface ShiftTrade {
  id: string;
  restaurant_id: string;
  offered_shift_id: string;
  offered_by_employee_id: string;
  requested_shift_id: string | null;
  target_employee_id: string | null;
  accepted_by_employee_id: string | null;
  status: 'open' | 'pending_approval' | 'approved' | 'rejected' | 'cancelled';
  // Why a trade is cancelled. NULL for other statuses and for a cancel by the offerer.
  cancel_reason?: ShiftTradeCancelReason | null;
  reason: string | null;
  manager_note: string | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  created_at: string;
  updated_at: string;
  // Relations
  offered_shift?: {
    id: string;
    // The current holder of the shift. Optional: not every query selects it.
    employee_id?: string | null;
    start_time: string;
    end_time: string;
    position: string;
    break_duration: number;
    is_published: boolean;
  };
  offered_by?: {
    id: string;
    name: string;
    email: string | null;
    position: string;
    area: string | null;
  };
  accepted_by?: {
    id: string;
    name: string;
    email: string | null;
    position: string;
  };
  target_employee?: {
    id: string;
    name: string;
    position: string;
  };
}

export type ShiftTradeStatus = ShiftTrade['status'];

/**
 * A row from `useMarketplaceTrades`. The marketplace query does not select
 * the review columns, so the type does not carry them. The query drops a
 * row without its shift or its poster, so both relations are always set.
 */
export type MarketplaceTrade = Omit<
  ShiftTrade,
  'manager_note' | 'reviewed_by' | 'reviewed_at' | 'offered_shift' | 'offered_by'
> & {
  offered_shift: NonNullable<ShiftTrade['offered_shift']>;
  offered_by: NonNullable<ShiftTrade['offered_by']>;
  hasConflict?: boolean;
};

/**
 * Guard against ghost joins: drop trades whose poster or shift row was deleted.
 * Structurally typed (not `ShiftTrade`) because useMarketplaceTrades filters
 * supabase-inferred rows whose `status: string` is wider than the union.
 */
export const hasValidJoins = (t: { offered_by?: unknown; offered_shift?: unknown }) =>
  t.offered_by != null && t.offered_shift != null;

type ShiftTradeNotificationAction =
  | 'created'
  | 'accepted'
  | 'approved'
  | 'rejected'
  | 'cancelled'
  | 'withdrawn';

export const sendShiftTradeNotification = async (
  tradeId: string,
  action: ShiftTradeNotificationAction
) => {
  try {
    await supabase.functions.invoke('send-shift-trade-notification', {
      body: { tradeId, action },
    });
  } catch (emailError) {
    console.error('Failed to send notification:', emailError);
  }
};

const executeShiftTradeAction = async ({
  rpc,
  params,
  tradeId,
  action,
  failureMessage,
}: {
  rpc:
    | 'accept_shift_trade'
    | 'approve_shift_trade'
    | 'reject_shift_trade'
    | 'cancel_shift_trade'
    | 'manager_cancel_shift_trade';
  params: Record<string, unknown>;
  tradeId: string;
  action: Exclude<ShiftTradeNotificationAction, 'created'>;
  failureMessage: string;
}) => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data, error } = await supabase.rpc(rpc, params as any);

  if (error) throw error;

  // A policy_warning response throws PolicyWarningError (findings attached)
  // BEFORE the notification call, so no email fires for a blocked action.
  const result = data as RpcPolicyResult | null;
  throwIfPolicyBlocked(result, failureMessage);

  await sendShiftTradeNotification(tradeId, action);

  return result;
};

/**
 * Invalidate every shift-trade query family in one place.
 *
 * All trade mutations must call this instead of hand-listing keys — a missed
 * key silently desyncs whichever view reads it (this is how the "My shift
 * trades" card would go stale).
 */
export const invalidateShiftTradeQueries = (queryClient: QueryClient) => {
  void queryClient.invalidateQueries({ queryKey: ['shift_trades'] });
  void queryClient.invalidateQueries({ queryKey: ['marketplace_trades'] });
  void queryClient.invalidateQueries({ queryKey: ['my_trade_activity'] });
  void queryClient.invalidateQueries({ queryKey: ['trade_pickup_findings'] });
};

/**
 * Hook to fetch shift trades for a restaurant
 * @param restaurantId - Restaurant ID
 * @param status - Optional status filter ('open', 'pending_approval', etc.)
 * @param employeeId - Optional employee ID to filter trades involving specific employee
 */
export const useShiftTrades = (
  restaurantId: string | null,
  status?: ShiftTrade['status'] | ShiftTrade['status'][],
  employeeId?: string | null
) => {
  const { data, isLoading, error } = useQuery({
    queryKey: ['shift_trades', restaurantId, status, employeeId],
    queryFn: async () => {
      if (!restaurantId) return [];

      let query = supabase
        .from('shift_trades')
        .select(`
          *,
          offered_shift:shifts!offered_shift_id(
            id,
            start_time,
            end_time,
            position,
            break_duration,
            is_published
          ),
          offered_by:employees!offered_by_employee_id(
            id,
            name,
            position
          ),
          accepted_by:employees!accepted_by_employee_id(
            id,
            name,
            position
          ),
          target_employee:employees!target_employee_id(
            id,
            name,
            position
          )
        `)
        .eq('restaurant_id', restaurantId);

      if (status) {
        if (Array.isArray(status)) {
          query = query.in('status', status);
        } else {
          query = query.eq('status', status);
        }
      }

      if (employeeId) {
        query = query.or(
          `offered_by_employee_id.eq.${employeeId},accepted_by_employee_id.eq.${employeeId},target_employee_id.eq.${employeeId}`
        );
      }

      const { data, error } = await query.order('created_at', { ascending: false });

      if (error) throw error;
      return (data as ShiftTrade[]).filter(hasValidJoins);
    },
    enabled: !!restaurantId,
    staleTime: 30000, // 30 seconds
    refetchOnWindowFocus: true,
    refetchOnMount: true,
  });

  return {
    trades: data || [],
    loading: isLoading,
    error,
  };
};

/** Statuses shown in the "My shift trades" activity view. The list does
 * not include `cancelled`: the poster withdrew the trade. The
 * exceptions: an AUTO-EXPIRED trade (cancelled + manager_note
 * 'auto_expired', set only by expire_stale_shift_trades), and a cancel by a
 * manager or by a shift reassign (cancel_reason). The parties must see why
 * the trade closed. */
const MY_TRADE_ACTIVITY_STATUSES: ShiftTradeStatus[] = [
  'open',
  'pending_approval',
  'approved',
  'rejected',
];

const MY_TRADE_ACTIVITY_STATUS_FILTER =
  `status.in.(${MY_TRADE_ACTIVITY_STATUSES.join(',')}),` +
  `and(status.eq.cancelled,manager_note.eq.${AUTO_EXPIRED_NOTE}),` +
  `and(status.eq.cancelled,cancel_reason.in.(manager,shift_reassigned))`;

/**
 * Trades the employee is a party to (poster or claimant), across the active
 * lifecycle plus a bounded window of recently-resolved outcomes.
 *
 * @param resolvedWithinDays - approved/rejected trades are included only when
 *   reviewed_at is within this many days (default 7), enforced server-side.
 */
export const useMyTradeActivity = (
  restaurantId: string | null,
  employeeId: string | null,
  resolvedWithinDays = 7
) => {
  const { data, isLoading, isError, error } = useQuery({
    // The cutoff is intentionally NOT in the key: the key stays stable while
    // every refetch recomputes a fresh window inside queryFn.
    queryKey: ['my_trade_activity', restaurantId, employeeId, resolvedWithinDays],
    queryFn: async () => {
      const cutoffIso = new Date(
        Date.now() - resolvedWithinDays * 24 * 60 * 60 * 1000
      ).toISOString();

      const { data, error } = await supabase
        .from('shift_trades')
        .select(`
          id,
          restaurant_id,
          offered_shift_id,
          offered_by_employee_id,
          requested_shift_id,
          target_employee_id,
          accepted_by_employee_id,
          status,
          cancel_reason,
          reason,
          manager_note,
          reviewed_by,
          reviewed_at,
          created_at,
          updated_at,
          offered_shift:shifts!offered_shift_id(
            id,
            employee_id,
            start_time,
            end_time,
            position,
            break_duration,
            is_published
          ),
          offered_by:employees!offered_by_employee_id(
            id,
            name,
            position,
            area
          ),
          accepted_by:employees!accepted_by_employee_id(
            id,
            name,
            position
          )
        `)
        .eq('restaurant_id', restaurantId!)
        // The two .or() calls below are INTENTIONALLY separate: PostgREST ANDs
        // sibling or= params. Merging them into one comma-joined .or() would
        // silently flip the semantics to a single big OR. Both interpolated
        // values are non-user-controlled (employeeId is a UUID from our own
        // employees table; cutoffIso is Date.toISOString() output), so the
        // comma/paren-sensitive .or() syntax cannot be broken by them.
        .or(
          `offered_by_employee_id.eq.${employeeId},accepted_by_employee_id.eq.${employeeId}`
        )
        // Sibling .or() params AND together (see the comment above), so
        // this stays one OR group: the active statuses, or an auto-expired
        // cancel. Auto-expiry sets reviewed_at, so the recency window below
        // bounds expired rows the same way as approved/rejected ones.
        .or(MY_TRADE_ACTIVITY_STATUS_FILTER)
        .or(`reviewed_at.is.null,reviewed_at.gte.${cutoffIso}`)
        .order('created_at', { ascending: false });

      if (error) throw error;
      return (data as ShiftTrade[]).filter(hasValidJoins);
    },
    enabled: !!restaurantId && !!employeeId,
    staleTime: 30000,
    refetchOnWindowFocus: true,
    refetchOnMount: true,
  });

  return {
    trades: data || [],
    loading: isLoading,
    isError,
    error,
  };
};

/**
 * Input for posting a shift trade. Shared by the self-service insert
 * (useCreateShiftTrade) and the manager RPC (useCreateShiftTradeForEmployee).
 */
export type CreateShiftTradeInput = {
  restaurant_id: string;
  offered_shift_id: string;
  offered_by_employee_id: string;
  target_employee_id?: string | null;
  reason?: string;
};

/**
 * Hook to create a new shift trade request
 */
export const useCreateShiftTrade = () => {
  const queryClient = useQueryClient();
  const { toast } = useToast();

  return useMutation({
    mutationFn: async (trade: CreateShiftTradeInput) => {
      const { data, error } = await supabase
        .from('shift_trades')
        .insert(trade)
        .select(`
          *,
          offered_shift:shifts!offered_shift_id(start_time, end_time, position),
          offered_by:employees!offered_by_employee_id(name)
        `)
        .single();

      if (error) throw error;

      // Send notification email (non-blocking for failures)
      await sendShiftTradeNotification(data.id, 'created');

      return data;
    },
    onSuccess: () => {
      invalidateShiftTradeQueries(queryClient);
      queryClient.invalidateQueries({ queryKey: ['shifts'] });
      toast({
        title: 'Shift trade posted',
        description: 'Your shift has been posted to the trade marketplace.',
      });
    },
    onError: (error: Error) => {
      const blocked = shiftProtectionErrorToast(error);
      toast({
        title: blocked?.title ?? 'Error posting trade',
        description: blocked?.description ?? error.message,
        variant: 'destructive',
      });
    },
  });
};

/**
 * Hook for an owner or a manager to post an employee's shift for trade.
 *
 * The RLS INSERT policy on shift_trades requires the offerer to be the caller's
 * own employee, so a manager cannot insert directly. This hook calls the
 * SECURITY DEFINER RPC create_shift_trade_for_employee, which checks the caller
 * is an owner or a manager and then does the insert. The trade then follows the
 * existing accept -> approve flow.
 */
export const useCreateShiftTradeForEmployee = () => {
  const queryClient = useQueryClient();
  const { toast } = useToast();

  return useMutation({
    mutationFn: async (trade: CreateShiftTradeInput) => {
      const { data, error } = await supabase.rpc('create_shift_trade_for_employee', {
        p_restaurant_id: trade.restaurant_id,
        p_offered_shift_id: trade.offered_shift_id,
        p_offered_by_employee_id: trade.offered_by_employee_id,
        p_target_employee_id: trade.target_employee_id ?? null,
        p_reason: trade.reason ?? null,
      });

      if (error) throw error;

      const tradeId = data as string;

      // Send notification email (non-blocking for failures)
      await sendShiftTradeNotification(tradeId, 'created');

      return tradeId;
    },
    onSuccess: () => {
      invalidateShiftTradeQueries(queryClient);
      queryClient.invalidateQueries({ queryKey: ['shifts'] });
      toast({
        title: 'Shift posted for trade',
        description: 'The shift is now available for a coworker to claim.',
      });
    },
    onError: (error: Error) => {
      const blocked = shiftProtectionErrorToast(error);
      toast({
        title: blocked?.title ?? 'Error posting trade',
        description: blocked?.description ?? error.message,
        variant: 'destructive',
      });
    },
  });
};

/**
 * A pickup refusal lists every reason. The block reasons come first. The
 * warn reasons follow under a "Warning:" label, because they did not stop
 * the accept. Another error shows its message.
 */
const acceptErrorDescription = (error: Error): string => {
  if (!(error instanceof PickupRefusedError) || error.reasons.length === 0) {
    return error.message;
  }
  const messagesOf = (mode: PolicyFinding['mode']) =>
    error.reasons.filter((reason) => reason.mode === mode).map((reason) => reason.message);
  const blocks = messagesOf('block');
  const head = blocks.length > 0 ? blocks.join(' ') : error.message;
  // With no block reason, error.message is a warn text. Do not show it twice.
  const warnings = messagesOf('warn').filter((message) => message !== head);
  return warnings.length > 0 ? `${head} Warning: ${warnings.join(' ')}` : head;
};

/**
 * Hook to accept a shift trade (employee accepting marketplace or directed trade)
 */
export const useAcceptShiftTrade = () => {
  const queryClient = useQueryClient();
  const { toast } = useToast();

  return useMutation({
    mutationFn: async ({
      tradeId,
      acceptingEmployeeId,
    }: {
      tradeId: string;
      acceptingEmployeeId: string;
    }) => {
      return executeShiftTradeAction({
        rpc: 'accept_shift_trade',
        params: {
          p_trade_id: tradeId,
          p_accepting_employee_id: acceptingEmployeeId,
        },
        tradeId,
        action: 'accepted',
        failureMessage: 'Failed to accept trade',
      });
    },
    onSuccess: () => {
      invalidateShiftTradeQueries(queryClient);
      toast({
        title: 'Trade request sent',
        description: 'Your request has been sent to management for approval.',
      });
    },
    onError: (error: Error) => {
      if (error instanceof PickupRefusedError) {
        // The card then shows the block reason from the new findings.
        void queryClient.invalidateQueries({ queryKey: ['trade_pickup_findings'] });
      }
      toast({
        title: 'Cannot accept trade',
        description: acceptErrorDescription(error),
        variant: 'destructive',
      });
    },
  });
};

/**
 * Hook to approve a shift trade (manager only)
 */
export const useApproveShiftTrade = () => {
  const queryClient = useQueryClient();
  const { toast } = useToast();

  return useMutation({
    mutationFn: async ({
      tradeId,
      managerNote,
      managerUserId,
      override,
    }: {
      tradeId: string;
      managerNote?: string;
      managerUserId: string;
      /** Retry through a policy_warning response ("Approve anyway"). */
      override?: boolean;
    }) => {
      return executeShiftTradeAction({
        rpc: 'approve_shift_trade',
        params: {
          p_trade_id: tradeId,
          p_manager_user_id: managerUserId,
          p_manager_note: managerNote || null,
          p_override: override ?? false,
        },
        tradeId,
        action: 'approved',
        failureMessage: 'Failed to approve trade',
      });
    },
    onSuccess: () => {
      invalidateShiftTradeQueries(queryClient);
      queryClient.invalidateQueries({ queryKey: ['shifts'] });
      toast({
        title: 'Trade approved',
        description: 'The shift has been reassigned successfully.',
      });
    },
    onError: (error: Error) => {
      // A PolicyWarningError is not a failure toast: the approval queue
      // renders the findings with an "Approve anyway" action instead.
      if (error instanceof PolicyWarningError) return;
      toast({
        title: 'Error approving trade',
        description: error.message,
        variant: 'destructive',
      });
    },
  });
};

/**
 * Hook to reject a shift trade (manager only)
 */
export const useRejectShiftTrade = () => {
  const queryClient = useQueryClient();
  const { toast } = useToast();

  return useMutation({
    mutationFn: async ({
      tradeId,
      managerNote,
      managerUserId,
    }: {
      tradeId: string;
      managerNote?: string;
      managerUserId: string;
    }) => {
      return executeShiftTradeAction({
        rpc: 'reject_shift_trade',
        params: {
          p_trade_id: tradeId,
          p_manager_user_id: managerUserId,
          p_manager_note: managerNote || null,
        },
        tradeId,
        action: 'rejected',
        failureMessage: 'Failed to reject trade',
      });
    },
    onSuccess: () => {
      invalidateShiftTradeQueries(queryClient);
      toast({
        title: 'Trade rejected',
        description: 'The trade request has been rejected.',
      });
    },
    onError: (error: Error) => {
      toast({
        title: 'Error rejecting trade',
        description: error.message,
        variant: 'destructive',
      });
    },
  });
};

/**
 * Hook to cancel a shift trade (employee who posted it)
 */
export const useCancelShiftTrade = () => {
  const queryClient = useQueryClient();
  const { toast } = useToast();

  return useMutation({
    mutationFn: async ({ tradeId, employeeId }: { tradeId: string; employeeId: string }) => {
      return executeShiftTradeAction({
        rpc: 'cancel_shift_trade',
        params: {
          p_trade_id: tradeId,
          p_employee_id: employeeId,
        },
        tradeId,
        action: 'cancelled',
        failureMessage: 'Failed to cancel trade',
      });
    },
    onSuccess: () => {
      invalidateShiftTradeQueries(queryClient);
      toast({
        title: 'Trade cancelled',
        description: 'Your shift trade has been cancelled.',
      });
    },
    onError: (error: Error) => {
      toast({
        title: 'Error cancelling trade',
        description: error.message,
        variant: 'destructive',
      });
    },
  });
};

/**
 * Hook for managers to cancel an open trade (D8). The shift stays with the
 * offerer. The notifier sends the `withdrawn` notice. An empty note is
 * sent as null.
 */
export const useManagerCancelShiftTrade = () => {
  const queryClient = useQueryClient();
  const { toast } = useToast();

  return useMutation({
    mutationFn: async ({ tradeId, managerNote }: { tradeId: string; managerNote?: string | null }) => {
      return executeShiftTradeAction({
        rpc: 'manager_cancel_shift_trade',
        params: {
          p_trade_id: tradeId,
          p_manager_note: managerNote?.trim() || null,
        },
        tradeId,
        action: 'withdrawn',
        failureMessage: 'Failed to cancel trade',
      });
    },
    onSuccess: () => {
      invalidateShiftTradeQueries(queryClient);
      toast({ title: 'Trade cancelled' });
    },
    onError: (error: Error) => {
      // The usual cause is a trade that changed (trade_not_open). Refresh the
      // manager lists, so the card does not show a stale Open trade.
      void queryClient.invalidateQueries({ queryKey: ['shift_trades'] });
      void queryClient.invalidateQueries({ queryKey: ['marketplace_trades'] });
      toast({
        title: 'Cannot cancel trade',
        description: error.message,
        variant: 'destructive',
      });
    },
  });
};

/**
 * Hook for managers to hard-delete a stale or expired shift-trade request.
 *
 * Design constraints (see design doc §1):
 * - Only deletes rows whose status is still 'open' or 'pending_approval'.
 *   If a trade was approved between the click and the execute, the `.in()`
 *   filter turns the DELETE into a safe no-op (PostgREST returns no error).
 * - No notification email: removal is janitorial, not a decision that affects
 *   shift ownership (the shift never moved).
 * - No ['shifts'] invalidation: ownership is only transferred in
 *   approve_shift_trade, which is a separate code path.
 */
export const useDeleteShiftTrade = () => {
  const queryClient = useQueryClient();
  const { toast } = useToast();

  return useMutation({
    mutationFn: async ({ tradeId, restaurantId }: { tradeId: string; restaurantId: string }) => {
      const { error } = await supabase
        .from('shift_trades')
        .delete()
        .eq('id', tradeId)
        .eq('restaurant_id', restaurantId)
        // Guard: never hard-delete an approved/rejected audit record, even
        // though the manager DELETE RLS policy technically permits it. If the
        // trade was approved between click and execute, this is a safe no-op.
        .in('status', ['open', 'pending_approval']);
      if (error) throw error;
      return { tradeId };
    },
    onSuccess: () => {
      // The shift never moved (ownership only transfers in approve_shift_trade),
      // so NO ['shifts'] invalidation is needed here.
      invalidateShiftTradeQueries(queryClient);
      toast({ title: 'Trade removed', description: 'The stale trade request was removed.' });
    },
    onError: (error: Error) => {
      toast({ title: 'Error removing trade', description: error.message, variant: 'destructive' });
    },
  });
};

/**
 * Hook to get marketplace trades (available for any employee to accept)
 * Filters out trades where current employee has conflicts
 *
 * `options.enabled` (default true) lets a caller hold the query until it
 * knows the employee. Without it, a page with no employee still sends a
 * request.
 */
export const useMarketplaceTrades = (
  restaurantId: string | null,
  currentEmployeeId: string | null,
  options: { enabled?: boolean } = {}
) => {
  const enabled = options.enabled ?? true;
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['marketplace_trades', restaurantId, currentEmployeeId],
    queryFn: async (): Promise<MarketplaceTrade[]> => {
      if (!restaurantId) return [];

      const nowIso = new Date().toISOString();

      // Get open trades (marketplace or not targeted at specific employee).
      // Explicit columns in place of `*` keep the badge query small. The
      // inner embed lets the server drop trades whose shift already ended.
      let query = supabase
        .from('shift_trades')
        .select(`
          id,
          restaurant_id,
          offered_shift_id,
          offered_by_employee_id,
          requested_shift_id,
          target_employee_id,
          accepted_by_employee_id,
          status,
          reason,
          created_at,
          updated_at,
          offered_shift:shifts!offered_shift_id!inner(
            id,
            start_time,
            end_time,
            position,
            break_duration,
            is_published
          ),
          offered_by:employees!offered_by_employee_id(
            id,
            name,
            position,
            area
          )
        `)
        .eq('restaurant_id', restaurantId)
        .eq('status', 'open')
        .gt('offered_shift.end_time', nowIso);

      // Filter by target employee if provided
      if (currentEmployeeId) {
        query = query.or(`target_employee_id.is.null,target_employee_id.eq.${currentEmployeeId}`);
      } else {
        // If no current employee, only show marketplace trades (no specific target)
        query = query.is('target_employee_id', null);
      }

      // Both reads need only the employee id, so send them at the same time.
      // Only a shift that ends after now can overlap an open future trade.
      const [tradesResult, shiftsResult] = await Promise.all([
        query.order('created_at', { ascending: false }),
        currentEmployeeId
          ? supabase
              .from('shifts')
              .select('start_time, end_time')
              .eq('employee_id', currentEmployeeId)
              .gte('end_time', nowIso)
              .in('status', ['scheduled', 'confirmed'])
          : Promise.resolve({ data: null, error: null }),
      ]);

      const { data: trades, error: tradesError } = tradesResult;
      if (tradesError) throw tradesError;

      // The generated types read `status` as `string`, which is wider than the union.
      const validTrades = (trades || []).filter(hasValidJoins) as unknown as MarketplaceTrade[];

      if (!currentEmployeeId || validTrades.length === 0) {
        return validTrades;
      }

      const { data: employeeShifts, error: shiftsError } = shiftsResult;
      if (shiftsError) throw shiftsError;

      // Filter out trades that would create conflicts
      const filteredTrades = validTrades.map((trade) => {
        const hasConflict = employeeShifts?.some((shift) => {
          const tradeStart = new Date(trade.offered_shift.start_time);
          const tradeEnd = new Date(trade.offered_shift.end_time);
          const shiftStart = new Date(shift.start_time);
          const shiftEnd = new Date(shift.end_time);

          // Check for overlap
          return (
            (tradeStart >= shiftStart && tradeStart < shiftEnd) ||
            (tradeEnd > shiftStart && tradeEnd <= shiftEnd) ||
            (tradeStart <= shiftStart && tradeEnd >= shiftEnd)
          );
        });

        return {
          ...trade,
          hasConflict: !!hasConflict,
        };
      });

      return filteredTrades;
    },
    enabled: enabled && !!restaurantId,
    staleTime: 30000,
    refetchOnWindowFocus: true,
  });

  return {
    trades: data || [],
    loading: isLoading,
    error,
    refetch,
  };
};
