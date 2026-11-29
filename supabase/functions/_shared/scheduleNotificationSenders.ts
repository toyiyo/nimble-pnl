/**
 * The Deno side of schedule notification delivery: the loaders, the email
 * and push senders, and the mark call, for deliverClaimed().
 *
 * Both notifiers use it, so a row sends the same message whichever notifier
 * runs it:
 *   - notify-schedule-published (the UI publish and the MCP publish_week);
 *   - notify-shift-changed (an edit of a published shift).
 *
 * Design: docs/superpowers/specs/2026-11-28-mcp-publish-notifications-design.md
 */
import { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { BUDGET_EXHAUSTED_ERROR, sendEmailResult, sendPaced } from './emailQueue.ts';
import { APP_URL, NOTIFICATION_FROM } from './notificationHelpers.ts';
import { sendWebPushToUser } from './webPushHelper.ts';
import { scheduleThreadHeaders, shiftBusinessDay } from './scheduleEmailThread.ts';
import { weekStartDateStr } from './labor/restaurantClock.ts';
import { chunk } from './labor/loaderQuery.ts';
import { buildScheduleChangeEmail } from './scheduleChangeEmail.ts';
import {
  markNotification,
  summarizeLines,
  type DeliverDeps,
  type DeliveryChange,
  type DeliveryEmployee,
  type RpcClient,
} from './scheduleNotificationDelivery.ts';

const SCHEDULE_URL = `${APP_URL}/employee/schedule`;

/** PostgREST sends `.in()` in the URL. 100 UUIDs are less than the URL limit. */
const ID_CHUNK = 100;

export interface SenderContext {
  serviceClient: SupabaseClient;
  restaurantId: string;
  restaurantName: string;
  timeZone: string;
  resendApiKey: string | undefined;
  channels: { email: boolean; push: boolean };
  /** Counts push deliveries, for the response. */
  onPushSent?: (count: number) => void;
}


/**
 * Thread the email with the other schedule emails of the week. The header
 * comes from the row's first shift date alone, so a retry of the row sends
 * the same body under the same Idempotency-Key.
 */
function threadHeaders(ctx: SenderContext, startIso: string): Record<string, string> | undefined {
  const day = shiftBusinessDay(startIso, ctx.timeZone);
  return day ? scheduleThreadHeaders(ctx.restaurantId, weekStartDateStr(day)) : undefined;
}

export function makeDeliverDeps(ctx: SenderContext): DeliverDeps {
  const rpcClient = ctx.serviceClient as unknown as RpcClient;
  const apiKey = ctx.resendApiKey;

  /** Read rows of this restaurant by id, in parallel chunks. */
  const selectByIds = async <T>(table: string, columns: string, ids: string[]): Promise<T[]> => {
    const parts = await Promise.all(
      chunk(ids, ID_CHUNK).map(async (part) => {
        const { data, error } = await ctx.serviceClient
          .from(table)
          .select(columns)
          .eq('restaurant_id', ctx.restaurantId)
          .in('id', part);
        if (error) throw new Error(`Failed to fetch ${table}: ${error.message}`);
        return (data ?? []) as T[];
      }),
    );
    return parts.flat();
  };

  return {
    timeZone: ctx.timeZone,
    loadChanges: (ids) =>
      selectByIds<DeliveryChange>('schedule_change_logs', 'id, shift_id, change_type, changed_at, before_data, after_data', ids),
    // A service-role read keeps the column grants: migration 20260806110000
    // revoked SELECT on employees.email from `authenticated`. Each caller
    // checks the user's access before it gets here.
    loadEmployees: (ids) => selectByIds<DeliveryEmployee>('employees', 'id, name, email, user_id', ids),
    sendEmail:
      ctx.channels.email && apiKey
        ? async (employee, lines, notificationId, remainingMs) => {
            if (!employee.email) return 'failed';
            const email = buildScheduleChangeEmail({
              employeeName: employee.name ?? 'there',
              restaurantName: ctx.restaurantName,
              lines,
              appUrl: SCHEDULE_URL,
            });
            const headers = lines[0]?.sortKey ? threadHeaders(ctx, lines[0].sortKey) : undefined;
            // sendPaced for its 429 backoff; deliverClaimed owns the pacing.
            const [result] = await sendPaced(
              [employee],
              () =>
                sendEmailResult(apiKey, NOTIFICATION_FROM, employee.email ?? '', email.subject, email.html, headers, {
                  idempotencyKey: notificationId,
                }),
              // The retry chain stays inside what is left of the run budget.
              { intervalMs: 0, budgetMs: remainingMs, label: `schedule-notification ${notificationId}` },
            );
            if (result.ok) return 'sent';
            // The budget ended before the request left: nothing was sent.
            if (result.error === BUDGET_EXHAUSTED_ERROR) return 'deferred';
            console.error(`schedule notification: email failed for employee ${employee.id} [${result.status}]`, result.error);
            // Status 0 (no answer: a timeout or a network error) or a 5xx
            // (a gateway error after Resend accepted it): the email can arrive.
            return result.status === 0 || result.status >= 500 ? 'uncertain' : 'failed';
          }
        : null,
    sendPush: ctx.channels.push
      ? async (employee, lines, notificationId) => {
          if (!employee.user_id) return 'unavailable';
          const summary = summarizeLines(lines);
          const result = await sendWebPushToUser(ctx.serviceClient, employee.user_id, ctx.restaurantId, {
            title: summary.title,
            body: summary.body,
            url: '/employee/schedule',
            // The row id: a resend of the same row replaces the first push.
            tag: `schedule-notification-${notificationId}`,
          });
          ctx.onPushSent?.(result.sent);
          if (result.sent > 0) return 'sent';
          // No device (or push not configured): the channel was not tried.
          return result.targets === 0 ? 'unavailable' : 'failed';
        }
      : null,
    mark: (id, status, channels, error, uncertain) =>
      markNotification(rpcClient, id, status, channels, error, uncertain),
  };
}
