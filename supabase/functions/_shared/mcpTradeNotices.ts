/**
 * The trade notices of the MCP tools. The shift tools and the trade tools
 * call the trade notifier (send-shift-trade-notification) through this module.
 * Design: docs/superpowers/specs/2026-12-20-shift-trade-gaps-design.md D4, D9.
 *
 * This module imports no MCP module at run time (only a type), so
 * mcpScheduleWriteTools.ts and mcpShiftBatchTools.ts can both use it.
 */

import type { Client } from './mcpWriteFlow.ts';

/** The trade notifier gets this long for one trade. The trade is saved before the call. */
export const NOTIFY_TIMEOUT_MS = 8_000;
/** D4: the most notices that run at the same time. */
export const NOTICE_LIMIT = 5;
/** D4: one deadline for all the notices of one write. */
export const NOTICE_DEADLINE_MS = 20_000;

const DEADLINE_NOTE = 'The notice deadline passed before this notice started. Tell the employee directly.';
const READ_FAILED_NOTE =
  'The write is saved. The read of the trades after the write failed, so no notice went out. Check the trades with list_shift_trades.';

export type TradeAction = 'approved' | 'rejected' | 'withdrawn';

export interface NotifyResult {
  /** no_email: the notifier answered, but sent and failed no email (for example, email is off). */
  notification: 'sent' | 'partial' | 'failed' | 'no_email';
  emails?: { sent: number; failed: number };
}

export interface TradeNotice extends NotifyResult {
  trade_id: string;
  note?: string;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * The trade notifier, as useShiftTrades.ts calls it. A failure does not undo
 * the trade. The notifier answers HTTP 200 also when an email fails, so the
 * result reads `email_sent` and `email_failed`.
 */
export async function notifyTrade(
  supabase: Client,
  tradeId: string,
  action: TradeAction,
  timeoutMs: number = NOTIFY_TIMEOUT_MS,
): Promise<NotifyResult> {
  try {
    const { data, error } = await supabase.functions.invoke('send-shift-trade-notification', {
      body: { tradeId, action },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (error) {
      console.error(`[mcp] trade ${tradeId} ${action}: the notification failed`, error);
      return { notification: 'failed' };
    }
    const answer = isObject(data) ? data : {};
    if (typeof answer.email_sent !== 'number' || typeof answer.email_failed !== 'number') return { notification: 'sent' };
    const emails = { sent: answer.email_sent, failed: answer.email_failed };
    // Zero failures is not proof of a send: with no attempt, say so.
    if (emails.sent === 0 && emails.failed === 0) return { notification: 'no_email', emails };
    if (emails.failed === 0) return { notification: 'sent', emails };
    console.error(`[mcp] trade ${tradeId} ${action}: ${emails.failed} of ${emails.sent + emails.failed} emails failed`, emails);
    return { notification: emails.sent === 0 ? 'failed' : 'partial', emails };
  } catch (err) {
    console.error(`[mcp] trade ${tradeId} ${action}: the notification failed`, err);
    return { notification: 'failed' };
  }
}

/**
 * D4: after a shift write, sends `withdrawn` for each trade of `tradeIds`
 * that the reassign trigger cancelled. `tradeIds` are the open or pending
 * trades that the write found before it ran, so no clock compare is needed.
 * At most NOTICE_LIMIT notices run at the same time, with one deadline of
 * NOTICE_DEADLINE_MS. This function never throws: the write is saved.
 */
export async function sendWithdrawnNotices(
  supabase: Client,
  restaurantId: string,
  tradeIds: string[],
): Promise<TradeNotice[]> {
  if (tradeIds.length === 0) return [];
  // The deadline starts before the read, so a stalled read cannot use more
  // than the whole notice budget.
  const deadline = Date.now() + NOTICE_DEADLINE_MS;
  let ids: string[];
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const read = supabase
      .from('shift_trades')
      .select('id, status, cancel_reason')
      .eq('restaurant_id', restaurantId)
      .in('id', tradeIds);
    const expired = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('the notice deadline passed during the read')), NOTICE_DEADLINE_MS);
    });
    const res = await Promise.race([read, expired]);
    if (res.error) throw new Error(res.error.message);
    const rows = (res.data ?? []) as { id: string; status: string; cancel_reason: string | null }[];
    ids = rows.filter((r) => r.status === 'cancelled' && r.cancel_reason === 'shift_reassigned').map((r) => r.id);
  } catch (err) {
    console.error('[mcp] the read of the reassigned trades failed', err);
    return tradeIds.map((id) => ({ trade_id: id, notification: 'failed', note: READ_FAILED_NOTE }));
  } finally {
    clearTimeout(timer);
  }

  const out: TradeNotice[] = new Array(ids.length);
  let next = 0;
  const worker = async () => {
    while (next < ids.length) {
      const i = next++;
      const left = deadline - Date.now();
      out[i] = left <= 0
        ? { trade_id: ids[i], notification: 'failed', note: DEADLINE_NOTE }
        : { trade_id: ids[i], ...(await notifyTrade(supabase, ids[i], 'withdrawn', Math.min(NOTIFY_TIMEOUT_MS, left))) };
    }
  };
  await Promise.all(Array.from({ length: Math.min(NOTICE_LIMIT, ids.length) }, worker));
  return out;
}
