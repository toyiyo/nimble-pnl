/**
 * The ledger path of the shift trade approval notice.
 *
 * An approval moves a shift to another employee, so the trigger
 * log_shift_change writes a schedule_change_logs row. The publish notifier
 * sends each change that has no ledger row. This module claims the change
 * before the trade notice goes out and marks each employee after the
 * provider answers. So a later publish does not send the change again, and a
 * failed send stays on the pending list.
 *
 * Design: docs/superpowers/specs/2027-01-01-trade-notice-ledger-and-shift-alerts-design.md
 * TLA+:   specs/tla/publish-notifications/PublishNotifications.tla (a Worker)
 *
 * This module has no Deno imports, so Vitest covers it.
 */
import {
  claimNotifications,
  NO_CHANNEL_ERROR,
  type ClaimedNotification,
  type DeliverDeps,
  type DeliveryOutcome,
  type RpcClient,
} from './scheduleNotificationDelivery.ts';

export interface ApprovedTrade {
  restaurant_id: string;
  offered_shift_id: string | null;
  offered_by_employee_id: string | null;
  accepted_by_employee_id: string | null;
  status: string | null;
  reviewed_at: string | null;
}

interface ChangeLookup {
  eq(column: string, value: unknown): ChangeLookup;
  limit(count: number): PromiseLike<{ data: { id: string }[] | null; error: { message: string } | null }>;
}

/** The part of the service-role client that this module uses. */
export interface ApprovalClient extends RpcClient {
  from(table: string): { select(columns: string): ChangeLookup };
}

/**
 * The change row that the approval wrote, or null when it wrote none (a
 * draft shift, or a trade that is not approved). approve_shift_trade sets
 * reviewed_at to NOW() and changes the shift in the same transaction, and
 * changed_at defaults to NOW(), so the two instants are equal.
 *
 * The change must also move the shift from the offerer to the accepter. The
 * INSERT policy of shift_trades lets an employee write their own trade row
 * with any status and reviewed_at, so those two fields are not proof.
 */
export async function findApprovalChange(client: ApprovalClient, trade: ApprovedTrade): Promise<string | null> {
  if (trade.status !== 'approved' || !trade.offered_shift_id || !trade.reviewed_at) return null;
  if (!trade.offered_by_employee_id || !trade.accepted_by_employee_id) return null;
  const { data, error } = await client
    .from('schedule_change_logs')
    .select('id')
    .eq('restaurant_id', trade.restaurant_id)
    .eq('shift_id', trade.offered_shift_id)
    .eq('changed_at', trade.reviewed_at)
    .eq('change_type', 'updated')
    .eq('tracked', true)
    .eq('before_data->>employee_id', trade.offered_by_employee_id)
    .eq('after_data->>employee_id', trade.accepted_by_employee_id)
    .limit(1);
  if (error) throw new Error(`Failed to read the change of the trade: ${error.message}`);
  return data?.[0]?.id ?? null;
}

/**
 * Claim the change of an approved trade. Null means that the ledger cannot
 * carry this notice, so the caller sends it directly: no change row exists,
 * or the lookup or the claim failed. An empty array means that another run
 * has the change or finished it, so the caller sends nothing.
 */
export async function claimApproval(
  client: ApprovalClient,
  trade: ApprovedTrade,
): Promise<{ changeLogId: string; claims: ClaimedNotification[] } | null> {
  try {
    const changeLogId = await findApprovalChange(client, trade);
    if (!changeLogId) return null;
    const claims = await claimNotifications(client, {
      restaurantId: trade.restaurant_id,
      from: null,
      to: null,
      source: 'shift_change',
      changeLogId,
    });
    return { changeLogId, claims };
  } catch (e) {
    // A second notice at the next publish is better than no notice now.
    console.error('Trade approval: the ledger claim failed, so the notice goes out directly:', e);
    return null;
  }
}

/**
 * The delivery of an approval. `base` is makeDeliverDeps(): its loaders, its
 * mark, and its schedule text. `trade` holds the senders with the trade text.
 *
 * - A row that a publish claimed first can hold more changes than this trade.
 *   That row keeps the schedule text, so the employee reads every change.
 * - `allChannelsOn` is false when the restaurant turned off email or push for
 *   trade approvals. Then "no channel" is not final: the publish notice can
 *   use the other channel. The row is deferred and stays pending.
 * - `onEmailTried` runs after each email, with the trade or the schedule text.
 */
export function approvalDeps(
  base: DeliverDeps,
  trade: Pick<DeliverDeps, 'sendEmail' | 'sendPush'>,
  claims: ClaimedNotification[],
  changeLogId: string,
  allChannelsOn: boolean,
  onEmailTried: () => void = () => undefined,
): DeliverDeps {
  const onlyThisTrade = new Set(
    claims.filter((c) => c.change_log_ids.every((id) => id === changeLogId)).map((c) => c.notification_id),
  );
  const pick = (own: DeliverDeps['sendEmail'], schedule: DeliverDeps['sendEmail']): DeliverDeps['sendEmail'] =>
    own && schedule
      ? (employee, lines, id, remainingMs) =>
          (onlyThisTrade.has(id) ? own : schedule)(employee, lines, id, remainingMs)
      : null;
  const sendEmail = pick(trade.sendEmail, base.sendEmail);
  return {
    ...base,
    sendEmail: sendEmail && (async (...args) => {
      const result = await sendEmail(...args);
      onEmailTried();
      return result;
    }),
    sendPush: pick(trade.sendPush, base.sendPush),
    mark: (id, status, channels, error, uncertain, attempt) =>
      status === 'skipped' && error === NO_CHANNEL_ERROR && !allChannelsOn
        ? base.mark(id, 'deferred', channels, error, uncertain, attempt)
        : base.mark(id, status, channels, error, uncertain, attempt),
  };
}

/** Email counts for the response, which the MCP tools and the web app read. */
export function approvalEmailCounts(outcomes: DeliveryOutcome[], emailsTried: number): {
  email_sent: number;
  email_failed: number;
} {
  const sent = outcomes.filter((o) => o.channels.includes('email')).length;
  return { email_sent: sent, email_failed: Math.max(0, emailsTried - sent) };
}
