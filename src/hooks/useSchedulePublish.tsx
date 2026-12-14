import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { fromZonedTime } from 'date-fns-tz';
import { supabase } from '@/integrations/supabase/client';
import { SchedulePublication, Shift } from '@/types/scheduling';
import { useToast } from '@/hooks/use-toast';
import { formatLocalDate } from '@/lib/shiftInterval';
import { safeTz } from '@/lib/restaurantClock';
import { pluralize } from '@/lib/scheduling/deletionCopy';

interface PublishScheduleParams {
  restaurantId: string;
  weekStart: Date;
  weekEnd: Date;
  notes?: string;
  /**
   * Whether to notify employees. Defaults to true when absent, so every
   * existing caller keeps its current behaviour without a change.
   */
  notify?: boolean;
}

interface UnpublishScheduleParams {
  restaurantId: string;
  weekStart: Date;
  weekEnd: Date;
  reason?: string;
  /**
   * Whether to notify employees. Defaults to true when absent, so every
   * existing caller keeps its current behaviour without a change.
   */
  notify?: boolean;
}

/**
 * What the notification edge function actually managed to do.
 *
 * `unknown` is a real outcome, not a fallback for tidiness: the invoke can fail
 * before the function runs at all (offline, cold-start timeout), and claiming
 * "everyone was notified" in that case is the behaviour this change set exists
 * to remove.
 *
 * `error` is distinct from `unknown`: the function ran and answered non-2xx with
 * a body (a 500/4xx), so the fan-out returned an error. The server may not send
 * some notifications, so the manager is told to notify the team directly. The
 * schedule change itself already committed.
 */
export type NotificationOutcome =
  // `unresolved`: other employees of the week with a change that still has
  // no sent notification (0 when none; null when the check failed).
  // `noChannel`: employees of this send with no email address and no app device.
  | { status: 'sent'; sent: number; unresolved?: number | null; noChannel?: number }
  | { status: 'partial'; sent: number; failed: number; unresolved?: number | null; noChannel?: number }
  | { status: 'failed'; failed: number; unresolved?: number | null; noChannel?: number }
  | { status: 'error' }
  | { status: 'unknown'; message: string }
  | { status: 'skipped' }
  // The function ran and sent nothing: no change that it can send now, or
  // every change was skipped. `unresolved` counts employees whose changes
  // still have no sent notification (for example, after 5 failed sends).
  // `noChannel` counts employees with no email address and no app device.
  | { status: 'nothingToSend'; unresolved: number | null; noChannel?: number };

/**
 * The `unresolved` field of an answer: null = the server could not count;
 * absent or not a number = an older answer, read as 0.
 */
export function readUnresolved(value: unknown): number | null {
  if (value === null) return null;
  if (typeof value === 'number') return value;
  return 0;
}

/** A count field of an answer; absent or not a number reads as 0. */
function readCount(value: unknown): number {
  return typeof value === 'number' ? value : 0;
}

/**
 * Another request sends this notification now. That run can still fail, so
 * the outcome is unknown, not a success.
 */
const IN_PROGRESS_OUTCOME: NotificationOutcome = {
  status: 'unknown',
  message: 'Another request is sending this notification now.',
};

/** "1 other employee has" / "3 other employees have". */
function otherEmployees(n: number): string {
  return n === 1 ? '1 other employee has' : `${n} other employees have`;
}

/** "1 employee has" / "3 employees have". */
function employeesHave(n: number): string {
  return n === 1 ? '1 employee has' : `${n} employees have`;
}

interface InvokeError {
  context?: { json?: () => Promise<unknown> };
}

/**
 * Invoke a notification function and work out what really happened.
 *
 * The functions answer 502 with a structured body when any recipient failed,
 * and supabase-js turns a non-2xx into an `error` whose `context` is the raw
 * `Response` — so the counts are only reachable by re-reading it. Swallowing
 * that (which is what the old fire-and-forget `.then()` did) is what let a
 * publish where every email bounced still toast "Employees will be notified".
 */
/**
 * How long the dialog will sit with both its buttons disabled before giving up
 * on the fan-out.
 *
 * Generous on purpose: the fan-out is paced to stay under Resend's 2 req/s
 * limit, so it grows with headcount — a 60-person roster is legitimately ~30s
 * of sending, and cutting that short would report a failure that never
 * happened. But it is not unbounded: an edge function that hangs used to leave
 * Publish and Cancel disabled with no way out but a page reload.
 */
const NOTIFICATION_TIMEOUT_MS = 90_000;

export async function invokeScheduleNotification(
  functionName: string,
  body: Record<string, unknown>,
  timeoutMs: number = NOTIFICATION_TIMEOUT_MS,
): Promise<NotificationOutcome> {
  // A race, not an AbortSignal: this repo's `FunctionInvokeOptions` has only
  // `headers | method | region | body`, so there is nothing to pass a signal
  // to. The request carries on in the background after we stop waiting —
  // acceptable, because the send may well be succeeding and the alternative is
  // a stuck dialog. The outcome is 'unknown', which is exactly true.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<NotificationOutcome>((resolve) => {
    timer = setTimeout(
      () =>
        resolve({
          status: 'unknown',
          message: `Notifications did not confirm within ${Math.round(timeoutMs / 1000)}s. They may still be sending.`,
        }),
      timeoutMs,
    );
  });

  try {
    return await Promise.race([invokeAndInterpret(functionName, body), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function invokeAndInterpret(
  functionName: string,
  body: Record<string, unknown>,
): Promise<NotificationOutcome> {
  // Curated fallback for "we cannot say what happened": the invoke never
  // reached the function (offline, DNS, cold-start), or its response body was
  // already consumed or was not JSON. Both cases below return this same value,
  // so the manager-facing copy cannot drift between them. Never the raw SDK
  // string (e.g. "Failed to fetch"), which is engineering noise.
  const unreachableOutcome: NotificationOutcome = {
    status: 'unknown',
    message: 'We could not reach the notification service.',
  };

  try {
    const { data, error } = await supabase.functions.invoke(functionName, { body });

    if (!error) {
      const unresolved = readUnresolved(data?.unresolved);
      if (readCount(data?.inProgress) > 0) return IN_PROGRESS_OUTCOME;
      if (data?.nothingToSend === true) {
        return { status: 'nothingToSend', unresolved, noChannel: readCount(data?.noChannel) };
      }
      const sent = readCount(data?.sent);
      return { status: 'sent', sent, unresolved, noChannel: readCount(data?.noChannel) };
    }

    const payload = (await (error as InvokeError).context?.json?.()) as
      | {
          sent?: number;
          failed?: number;
          unresolved?: number | null;
          nothingToSend?: boolean;
          noChannel?: number;
          inProgress?: number;
        }
      | undefined;

    // `context.json()` returns undefined only when the body was unreadable
    // (already consumed, or not JSON). A body that parsed -- even to a falsy
    // value -- means the function answered, so the branches below treat it as an
    // error, not as "unreachable".
    if (payload === undefined) {
      return unreachableOutcome;
    }

    // A 409 nothingToSend: nothing went out, and some changes are open (or
    // the count failed). The server answers 409, not 200, so a tab from
    // before this answer shows its "tell your team" error, not a success.
    // A 409 inProgress: another request holds the send.
    if (payload && readCount(payload.inProgress) > 0) return IN_PROGRESS_OUTCOME;

    if (payload && payload.nothingToSend === true) {
      return {
        status: 'nothingToSend',
        unresolved: readUnresolved(payload.unresolved),
        noChannel: readCount(payload.noChannel),
      };
    }

    if (payload && typeof payload.failed === 'number' && payload.failed > 0) {
      const sent = typeof payload.sent === 'number' ? payload.sent : 0;
      const unresolved = readUnresolved(payload.unresolved);
      return sent > 0
        ? { status: 'partial', sent, failed: payload.failed, unresolved, noChannel: readCount(payload.noChannel) }
        : { status: 'failed', failed: payload.failed, unresolved, noChannel: readCount(payload.noChannel) };
    }

    // The function answered with a body, but not the { sent, failed } shape -- a
    // 500/4xx. The fan-out returned an error; the schedule RPC already committed.
    // The server may not send some notifications. Report an actionable error,
    // never the raw SDK string ("Edge Function returned a non-2xx status code"),
    // which the manager can do nothing with.
    return { status: 'error' };
  } catch {
    return unreachableOutcome;
  }
}

interface NotificationToastCopy {
  title: string;
  successDescription: string;
  /**
   * Description for the 'skipped' outcome. When absent, the toast uses
   * "No notifications were sent."
   */
  skippedDescription?: string;
}

interface ToastPayload {
  title: string;
  description: string;
  variant?: 'destructive';
}

/** The extra sentence for employees of a send that no channel can reach. */
function noChannelNote(noChannel: number | undefined): string {
  const n = noChannel ?? 0;
  if (n <= 0) return '';
  return ` ${employeesHave(n)} no email address and no app device. Please tell them directly.`;
}

/** The extra sentence for other unsent changes after a failed send. */
function unresolvedNote(unresolved: number | null | undefined): string {
  if (unresolved === null) return ' We could not check for other changes without a notification.';
  const n = unresolved ?? 0;
  if (n <= 0) return '';
  return ` ${otherEmployees(n)} a change with no sent notification.`;
}

/**
 * The mutation itself has already committed by the time notifications run, so
 * every branch reports the schedule change as done. Only the notification half
 * varies — and a manager who knows three people weren't emailed can go tell
 * them, which is the entire point.
 */
export function notificationToast(
  outcome: NotificationOutcome,
  { title, successDescription, skippedDescription }: NotificationToastCopy,
): ToastPayload {
  switch (outcome.status) {
    case 'sent':
      if (outcome.unresolved === null) {
        return {
          title: `${title} — check unsent changes`,
          description: `${successDescription} We could not check for other changes without a notification. Please tell your team about recent changes directly.${noChannelNote(outcome.noChannel)}`,
          variant: 'destructive',
        };
      }
      if ((outcome.unresolved ?? 0) > 0) {
        return {
          title: `${title} — some changes not notified`,
          description: `${successDescription} ${otherEmployees(outcome.unresolved ?? 0)} a change with no sent notification. Please tell them directly.${noChannelNote(outcome.noChannel)}`,
          variant: 'destructive',
        };
      }
      if ((outcome.noChannel ?? 0) > 0) {
        return {
          title: `${title} — some employees not notified`,
          description: `${successDescription}${noChannelNote(outcome.noChannel)}`,
          variant: 'destructive',
        };
      }
      return { title, description: successDescription };
    // The caller chose not to notify (a quiet publish). This is not a
    // failure -- the title stays the plain success title, not the
    // '-- some/nobody notified' destructive copy used for a fan-out that
    // tried and fell short.
    case 'skipped':
      return { title, description: skippedDescription ?? 'No notifications were sent.' };
    // Not a failure: nobody had a change that was not already announced.
    case 'nothingToSend':
      if (outcome.unresolved === null) {
        return {
          title: `${title} — notifications unconfirmed`,
          description: `No new notifications were sent, and we could not check for changes without a notification. Please tell your team about recent changes directly.${noChannelNote(outcome.noChannel)}`,
          variant: 'destructive',
        };
      }
      if (outcome.unresolved > 0) {
        return {
          title: `${title} — some changes not notified`,
          description: `No new notifications were sent. ${employeesHave(outcome.unresolved)} a change with no sent notification. Please tell them directly.${noChannelNote(outcome.noChannel)}`,
          variant: 'destructive',
        };
      }
      if ((outcome.noChannel ?? 0) > 0) {
        return {
          title: `${title} — some employees not notified`,
          description: `No notifications were sent. ${employeesHave(outcome.noChannel ?? 0)} no email address and no app device. Please tell them directly.`,
          variant: 'destructive',
        };
      }
      return {
        title,
        description: 'No notifications were sent. Nobody has a change since the last notification.',
      };
    case 'partial':
      return {
        title: `${title} — some employees not notified`,
        description: `${outcome.sent} notified, ${outcome.failed} could not be reached. Please contact them directly.${unresolvedNote(outcome.unresolved)}${noChannelNote(outcome.noChannel)}`,
        variant: 'destructive',
      };
    case 'failed':
      return {
        title: `${title} — nobody was notified`,
        description: `All ${outcome.failed} notification${outcome.failed !== 1 ? 's' : ''} failed to send. Please tell your team directly.${unresolvedNote(outcome.unresolved)}${noChannelNote(outcome.noChannel)}`,
        variant: 'destructive',
      };
    case 'error':
      // The title already states the schedule change committed
      // ("Schedule Published — ...") -- same as partial/failed. The description
      // stays path-neutral (this toast serves publish AND unpublish) and gives
      // the one action left: tell the team by hand.
      return {
        title: `${title} — notifications may not be sent`,
        description: 'The notification service returned an error, so some or all may not go out. Please tell your team directly.',
        variant: 'destructive',
      };
    case 'unknown':
      // Delivery is uncertain, not known-failed (offline, or a timeout where the
      // send may still be in flight), so the action is softer: check, do not
      // assume. `outcome.message` is always curated copy, never a raw SDK string.
      return {
        title: `${title} — notifications unconfirmed`,
        description: `${outcome.message} Please check with your team.`,
        variant: 'destructive',
      };
  }
}

export const useSchedulePublications = (restaurantId: string | null) => {
  const { data, isLoading, error } = useQuery({
    queryKey: ['schedule_publications', restaurantId],
    queryFn: async () => {
      if (!restaurantId) return [];

      const { data, error } = await supabase
        .from('schedule_publications')
        .select('*')
        .eq('restaurant_id', restaurantId)
        .order('published_at', { ascending: false });

      if (error) throw error;
      return data as SchedulePublication[];
    },
    enabled: !!restaurantId,
    staleTime: 30000,
    refetchOnWindowFocus: true,
    refetchOnMount: true,
  });

  return {
    publications: data || [],
    loading: isLoading,
    error,
  };
};

export const usePublishSchedule = () => {
  const queryClient = useQueryClient();
  const { toast } = useToast();

  return useMutation({
    mutationFn: async ({ restaurantId, weekStart, weekEnd, notes, notify = true }: PublishScheduleParams) => {
      // Format dates as YYYY-MM-DD (local calendar day, not UTC)
      const weekStartStr = formatLocalDate(weekStart);
      const weekEndStr = formatLocalDate(weekEnd);

      // Call the publish_schedule function
      const { data, error } = await supabase.rpc('publish_schedule', {
        p_restaurant_id: restaurantId,
        p_week_start: weekStartStr,
        p_week_end: weekEndStr,
        p_notes: notes || null,
      });

      if (error) throw error;

      const publicationId = data;

      // Awaited, unlike before. The old call was fire-and-forget with a
      // console.error, so a fan-out that reached nobody still produced a
      // "Employees will be notified" toast and the manager had no way to know.
      // `notify: false` is a quiet publish -- the caller chose not to tell
      // employees, so the invoke never happens.
      const notification: NotificationOutcome = notify
        ? await invokeScheduleNotification('notify-schedule-published', {
            publicationId,
            restaurantId,
            weekStart: weekStartStr,
            weekEnd: weekEndStr,
          })
        : { status: 'skipped' };

      return { publicationId, restaurantId, notification };
    },
    onSuccess: ({ restaurantId, notification }) => {
      // Invalidate relevant queries
      queryClient.invalidateQueries({ queryKey: ['shifts', restaurantId] });
      queryClient.invalidateQueries({ queryKey: ['schedule_publications', restaurantId] });
      // A draft trade's tentative badge reads offered_shift.is_published. Without
      // this, the badge clears only after the trade query's own 30s staleTime.
      queryClient.invalidateQueries({ queryKey: ['shift_trades', restaurantId] });
      queryClient.invalidateQueries({ queryKey: ['marketplace_trades', restaurantId] });

      toast(
        notificationToast(notification, {
          title: 'Schedule Published',
          successDescription:
            'The schedule has been published and locked. Employees have been notified.',
        }),
      );
    },
    onError: (error: Error) => {
      toast({
        title: 'Error Publishing Schedule',
        description: error.message,
        variant: 'destructive',
      });
    },
  });
};

export const useUnpublishSchedule = () => {
  const queryClient = useQueryClient();
  const { toast } = useToast();

  return useMutation({
    mutationFn: async ({
      restaurantId,
      weekStart,
      weekEnd,
      reason,
      notify = true,
    }: UnpublishScheduleParams) => {
      // Format dates as YYYY-MM-DD (local calendar day, not UTC)
      const weekStartStr = formatLocalDate(weekStart);
      const weekEndStr = formatLocalDate(weekEnd);

      // Call the unpublish_schedule function
      const { data, error } = await supabase.rpc('unpublish_schedule', {
        p_restaurant_id: restaurantId,
        p_week_start: weekStartStr,
        p_week_end: weekEndStr,
        p_reason: reason || null,
      });

      if (error) throw error;

      // PostgREST types the RPC return as nullable. A null here would make
      // `shiftCount > 0` false and quietly skip the notification, so it is
      // pinned to 0 rather than asserted away.
      const shiftCount = (data as number | null) ?? 0;

      // Nothing was actually retracted, so there is nobody to tell. Skipping
      // the invoke keeps a double-tap on Unpublish off the error path.
      // `notify: false` is a quiet unpublish -- the caller chose not to tell
      // employees, so the invoke never happens, same as usePublishSchedule.
      let notification: NotificationOutcome;
      if (!notify) {
        notification = { status: 'skipped' };
      } else if (shiftCount > 0) {
        notification = await invokeScheduleNotification('notify-schedule-unpublished', {
          restaurantId,
          weekStart: weekStartStr,
        });
      } else {
        notification = { status: 'sent', sent: 0 };
      }

      return { shiftCount, restaurantId, notification };
    },
    onSuccess: ({ shiftCount, restaurantId, notification }) => {
      // Invalidate relevant queries
      queryClient.invalidateQueries({ queryKey: ['shifts', restaurantId] });
      queryClient.invalidateQueries({ queryKey: ['schedule_publications', restaurantId] });
      queryClient.invalidateQueries({ queryKey: ['schedule_change_logs', restaurantId] });
      // Same reason as usePublishSchedule: the tentative badge must reappear as
      // soon as the shift goes back to a draft, not up to 30s later.
      queryClient.invalidateQueries({ queryKey: ['shift_trades', restaurantId] });
      queryClient.invalidateQueries({ queryKey: ['marketplace_trades', restaurantId] });

      toast(
        notificationToast(notification, {
          title: 'Schedule Unpublished',
          // Nothing was retracted means nothing was sent -- the mutation skips
          // the invoke entirely on that path. Promising a notification anyway
          // is how a manager ends up believing their team was told.
          successDescription:
            shiftCount > 0
              ? `${shiftCount} shift${shiftCount !== 1 ? 's' : ''} have been unlocked for editing. Affected employees have been told the week is being revised.`
              : 'Nothing was published for this week, so no shifts changed and nobody was notified.',
          // The 'skipped' status wins before shiftCount is read, so this needs
          // its own zero case -- same reason as successDescription above, but
          // for `notify: false` instead of the fan-out having nobody to reach.
          skippedDescription:
            shiftCount > 0
              ? `${shiftCount} ${pluralize(shiftCount, 'shift is', 'shifts are')} unlocked for editing. Nobody was notified.`
              : 'Nothing was published for this week, so nothing changed.',
        }),
      );
    },
    onError: (error: Error) => {
      toast({
        title: 'Error Unpublishing Schedule',
        description: error.message,
        variant: 'destructive',
      });
    },
  });
};

/**
 * What an employee's week actually is, as opposed to what it looks like.
 *
 * `useWeekPublicationStatus` collapses "was published, now fully retracted" into
 * the same `null` it returns for "never published" — fine for the manager, who
 * has the Publish button's own state to go by, but it is exactly the distinction
 * an employee needs. That is the incident: a week was announced, then pulled back
 * for edits, and the employee's view was indistinguishable from a week that had
 * simply never been published.
 */
export type WeekScheduleState =
  | 'not_published'
  | 'published'
  | 'published_revising'
  | 'retracted';

interface WeekScheduleStatus {
  state: WeekScheduleState | null;
  publication: SchedulePublication | null;
  publishedCount: number;
  draftCount: number;
  loading: boolean;
  error: unknown;
}

/**
 * A wrong banner is worse than no banner, so an errored or in-flight lookup
 * reports no state at all rather than guessing "not published".
 */
function deriveWeekScheduleState(
  isLoading: boolean,
  error: unknown,
  publication: SchedulePublication | null,
  publishedCount: number,
  draftCount: number
): WeekScheduleState | null {
  if (isLoading || error) return null;
  if (!publication) return 'not_published';
  // No shifts of any kind means this employee simply isn't on the roster this
  // week — not that anything was pulled back. Unpublishing flips shifts to
  // draft, it never deletes them, so a real retraction always leaves drafts
  // behind. Without this, every unscheduled employee at a published restaurant
  // would be told their schedule was withdrawn, every week they have off.
  if (publishedCount === 0 && draftCount === 0) return 'published';
  if (publishedCount === 0) return 'retracted';
  if (draftCount > 0) return 'published_revising';
  return 'published';
}

/**
 * Counts come from shifts the caller already has — `EmployeeSchedule` filters
 * the week down to `myShifts`, and the state model is defined over that
 * employee's own shifts, not the restaurant's. Passing them in also keeps this
 * query off the critical path: the day grid renders from `useShifts` while the
 * banner resolves a beat later from its own single-row lookup.
 */
export const useWeekScheduleStatus = (
  restaurantId: string | null,
  weekStart: Date,
  shifts: Pick<Shift, 'is_published'>[],
  /**
   * Whether `shifts` is still loading. Load-bearing, not cosmetic: an empty
   * array reads identically whether the employee has no shifts or the query
   * hasn't answered yet, and those map to opposite banners. With the
   * publication row already in the React Query cache, `isLoading` below is
   * false, so a retracted week would render the quiet "Published …" line and
   * then flip to the red banner once the shifts arrived.
   */
  shiftsLoading = false
): WeekScheduleStatus => {
  const weekStartStr = formatLocalDate(weekStart);

  const { data, isLoading, error } = useQuery({
    queryKey: ['week_schedule_status', restaurantId, weekStartStr],
    queryFn: async () => {
      if (!restaurantId) return null;

      // Keyed on week_start_date alone and ordered newest-first on purpose. A
      // week can carry several publication rows (every republish inserts one),
      // and unlike useWeekPublicationStatus this lookup is NOT gated on shifts
      // still being published — a retracted week has to stay findable, or state
      // D collapses back into state A and the whole distinction is lost.
      const { data, error } = await supabase
        .from('schedule_publications')
        .select('*')
        .eq('restaurant_id', restaurantId)
        .eq('week_start_date', weekStartStr)
        .order('published_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      if (error) throw error;
      return (data as SchedulePublication | null) ?? null;
    },
    enabled: !!restaurantId,
    staleTime: 30000,
    refetchOnWindowFocus: true,
  });

  const publishedCount = shifts.filter((s) => s.is_published).length;
  const draftCount = shifts.length - publishedCount;
  const loading = isLoading || shiftsLoading;
  const state = deriveWeekScheduleState(loading, error, data ?? null, publishedCount, draftCount);

  return {
    state,
    publication: data ?? null,
    publishedCount,
    draftCount,
    loading,
    error,
  };
};

export const useWeekPublicationStatus = (
  restaurantId: string | null,
  weekStart: Date,
  weekEnd: Date,
  timezone: string
) => {
  // `restaurants.timezone` is nullable and free-text, and callers may hand this
  // through before the restaurant has loaded. `fromZonedTime` answers an invalid
  // zone with an Invalid Date, whose `.toISOString()` throws — so the whole
  // badge would disappear behind a query error rather than fall back to UTC the
  // way publish_schedule itself does. Resolved once, before the key, so a
  // '' -> 'UTC' correction doesn't split the cache across two entries.
  const tz = safeTz(timezone);

  const { data, isLoading } = useQuery({
    queryKey: [
      'week_publication_status',
      restaurantId,
      weekStart.toISOString(),
      weekEnd.toISOString(),
      tz,
    ],
    queryFn: async () => {
      if (!restaurantId) return null;

      const weekStartStr = formatLocalDate(weekStart);
      const weekEndStr = formatLocalDate(weekEnd);

      // Count the same shifts publish_schedule acted on. It buckets by
      // `(start_time AT TIME ZONE restaurant_tz)::date`; this used to send the
      // browser-local midnight instants instead, so a manager in a different
      // zone from the restaurant — or anyone looking at a Sunday-evening shift,
      // which is already Monday in UTC — could see "Published" disagree with
      // what publish actually did at the week edges.
      const weekStartInstant = fromZonedTime(`${weekStartStr}T00:00:00`, tz).toISOString();
      const weekEndInstant = fromZonedTime(`${weekEndStr}T23:59:59.999`, tz).toISOString();

      const { count: publishedShiftCount, error: shiftError } = await supabase
        .from('shifts')
        .select('id', { count: 'exact', head: true })
        .eq('restaurant_id', restaurantId)
        .gte('start_time', weekStartInstant)
        .lte('start_time', weekEndInstant)
        .eq('is_published', true);

      if (shiftError) throw shiftError;

      // If no published shifts, return null (not published)
      if (!publishedShiftCount || publishedShiftCount === 0) {
        return null;
      }

      // Get the publication record if shifts are published
      const { data, error } = await supabase
        .from('schedule_publications')
        .select('*')
        .eq('restaurant_id', restaurantId)
        .eq('week_start_date', weekStartStr)
        .eq('week_end_date', weekEndStr)
        .order('published_at', { ascending: false })
        .limit(1)
        .maybeSingle();

      if (error) throw error;
      return data as SchedulePublication | null;
    },
    enabled: !!restaurantId,
    staleTime: 30000,
    refetchOnWindowFocus: true,
  });

  return {
    publication: data,
    isPublished: !!data,
    loading: isLoading,
  };
};
