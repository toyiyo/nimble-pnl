/**
 * The Deno side of schedule notification delivery: the loaders, the email
 * and push senders, and the mark call, for deliverClaimed().
 *
 * Each notifier uses it, so a row sends the same message whichever notifier
 * runs it:
 *   - notify-schedule-published (the UI publish and the MCP publish_week);
 *   - notify-shift-changed (an edit of a published shift);
 *   - send-shift-trade-notification (an approved trade). It replaces the text
 *     of a row that holds only the trade: see tradeApprovalNotice.ts.
 *
 * Design: docs/superpowers/specs/2026-11-28-mcp-publish-notifications-design.md
 */
import { SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { sendEmailResult, sendPaced } from './emailQueue.ts';
import { APP_URL, NOTIFICATION_FROM } from './notificationHelpers.ts';
import { sendWebPushToUser } from './webPushHelper.ts';
import { scheduleThreadHeaders, shiftBusinessDay } from './scheduleEmailThread.ts';
import { weekStartDateStr } from './labor/restaurantClock.ts';
import { chunk } from './labor/loaderQuery.ts';
import { buildScheduleChangeEmail } from './scheduleChangeEmail.ts';
import {
  emailResultToChannel,
  markNotification,
  pushResultToChannel,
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
            const channel = emailResultToChannel(result);
            if (channel === 'failed' || channel === 'uncertain') {
              console.error(`schedule notification: email failed for employee ${employee.id} [${result.status}]`, result.error);
            }
            return channel;
          }
        : null,
    sendPush: ctx.channels.push
      ? async (employee, lines, notificationId, remainingMs) => {
          if (!employee.user_id) return 'unavailable';
          const summary = summarizeLines(lines);
          const result = await sendWebPushToUser(
            ctx.serviceClient,
            employee.user_id,
            ctx.restaurantId,
            {
              title: summary.title,
              body: summary.body,
              url: '/employee/schedule',
              // The row id: a resend of the same row replaces the first push.
              tag: `schedule-notification-${notificationId}`,
            },
            // No device send starts after the run budget.
            { deadlineMs: Date.now() + remainingMs },
          );
          ctx.onPushSent?.(result.sent);
          return pushResultToChannel(result);
        }
      : null,
    mark: (id, status, channels, error, uncertain, attempt) =>
      markNotification(rpcClient, id, status, channels, error, uncertain, attempt ?? null),
  };
}
