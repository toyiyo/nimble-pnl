/**
 * Delivery of claimed schedule notifications. Both notifiers use it:
 * notify-schedule-published (one message per employee with all of the
 * employee's pending changes) and notify-shift-changed (one change).
 *
 * Design: docs/superpowers/specs/2026-11-28-mcp-publish-notifications-design.md
 * TLA+:   specs/tla/publish-notifications/PublishNotifications.tla
 *
 * Rules that the TLA+ model checks:
 *   - Each claimed row is sent once per run, with the row id as the email
 *     Idempotency-Key and the push tag (IdemKey).
 *   - mark_schedule_notification runs only after the provider answers
 *     (RecordAfter).
 *
 * This module has no Deno imports, so Vitest covers it. The edge functions
 * own the clients, the auth checks, and the real senders.
 */
import { BUDGET_EXHAUSTED_ERROR, DEFAULT_BUDGET_MS, RESEND_DEFAULT_INTERVAL_MS } from './emailQueue.ts';

export interface ClaimedNotification {
  notification_id: string;
  employee_id: string;
  change_log_ids: string[];
  reclaimed: boolean;
  /** The attempt number of this claim: the fence that mark sends back. */
  attempt?: number | null;
}

export interface DeliveryChange {
  id: string;
  shift_id: string | null;
  change_type: string;
  changed_at: string;
  before_data: Record<string, unknown> | null;
  after_data: Record<string, unknown> | null;
}

export interface DeliveryEmployee {
  id: string;
  name: string | null;
  email: string | null;
  user_id: string | null;
}

export type ChangeKind = 'added' | 'removed' | 'changed';

export interface ChangeLine {
  shiftId: string | null;
  kind: ChangeKind;
  text: string;
  /** ISO start of the shift, for ordering. */
  sortKey: string;
}

type Snapshot = Record<string, unknown>;

const str = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);

const ownedBy = (data: Snapshot | null, employeeId: string): Snapshot | null =>
  data && str(data.employee_id) === employeeId ? data : null;

const formatDay = (iso: string, timeZone: string): string =>
  new Date(iso).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone });

const formatTime = (iso: string, timeZone: string): string =>
  new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone });

/** "Mon, Jan 7, 10:00 AM – 6:00 PM". */
function formatShiftWindow(data: Snapshot, timeZone: string): string {
  const start = str(data.start_time);
  const end = str(data.end_time);
  if (!start) return 'a shift';
  const head = `${formatDay(start, timeZone)}, ${formatTime(start, timeZone)}`;
  return end ? `${head} – ${formatTime(end, timeZone)}` : head;
}

/** "Mon, Jan 7, 10:00 AM – 6:00 PM (Server)", or null for no snapshot. */
export function describeShift(data: Snapshot | null | undefined, timeZone: string): string | null {
  if (!data || !str(data.start_time)) return null;
  const position = str(data.position);
  return `${formatShiftWindow(data, timeZone)}${position ? ` (${position})` : ''}`;
}

const isCancelled = (data: Snapshot): boolean => data.status === 'cancelled';

/**
 * One line per shift for one employee. For a shift with more than one
 * change, the line compares the first `before` with the last `after`, so
 * the employee reads the net result. A shift that the employee could not
 * see before and cannot see after (added, then deleted) gives no line.
 */
export function buildChangeLines(
  changes: DeliveryChange[],
  employeeId: string,
  timeZone: string,
): ChangeLine[] {
  const groups = new Map<string, { shiftId: string | null; changes: DeliveryChange[] }>();
  for (const c of changes) {
    const key = c.shift_id ?? `change:${c.id}`;
    const group = groups.get(key) ?? { shiftId: c.shift_id, changes: [] };
    group.changes.push(c);
    groups.set(key, group);
  }

  const lines: ChangeLine[] = [];
  for (const { shiftId, changes: list } of groups.values()) {
    list.sort((a, b) => a.changed_at.localeCompare(b.changed_at) || a.id.localeCompare(b.id));
    const first = list[0];
    const last = list[list.length - 1];
    const beforeRaw = first.change_type === 'published' ? null : ownedBy(first.before_data, employeeId);
    const afterRaw = last.change_type === 'deleted' ? null : ownedBy(last.after_data, employeeId);
    // A cancelled shift is not on the employee's schedule: a move to
    // cancelled reads as removed, and a move back reads as a new shift.
    const before = beforeRaw && !isCancelled(beforeRaw) ? beforeRaw : null;
    const after = afterRaw && !isCancelled(afterRaw) ? afterRaw : null;

    if (before && after) {
      const from = describeShift(before, timeZone);
      const to = describeShift(after, timeZone);
      lines.push({
        shiftId,
        kind: 'changed',
        text:
          from === to
            ? `Updated: ${to}`
            : `Changed: ${formatShiftWindow(before, timeZone)} → ${to}`,
        sortKey: str(after.start_time) ?? '',
      });
    } else if (after) {
      lines.push({ shiftId, kind: 'added', text: `New shift: ${describeShift(after, timeZone)}`, sortKey: str(after.start_time) ?? '' });
    } else if (before) {
      lines.push({ shiftId, kind: 'removed', text: `Removed: ${describeShift(before, timeZone)}`, sortKey: str(before.start_time) ?? '' });
    }
  }

  return lines.sort((a, b) => a.sortKey.localeCompare(b.sortKey));
}

/** Push title and body for a set of lines. */
export function summarizeLines(lines: ChangeLine[]): { title: string; body: string } {
  if (lines.length === 1) return { title: 'Schedule update', body: lines[0].text };
  return {
    title: 'Schedule update',
    body: `${lines.length} changes to your schedule. Open the app to see them.`,
  };
}

/**
 * The result of one channel send.
 *   sent        - the provider accepted it;
 *   failed      - the provider rejected it, so nothing arrived;
 *   uncertain   - no clear answer (a timeout or a 5xx); the provider can
 *                 deliver it;
 *   unavailable - the employee has no target on this channel (no push
 *                 device), so the channel was not tried;
 *   deferred    - the run budget ended before the send, so nothing left.
 */
export type ChannelResult = 'sent' | 'failed' | 'uncertain' | 'unavailable' | 'deferred';

/**
 * Map one email send result to a channel result.
 *   ok                    -> sent
 *   budget exhausted      -> deferred (the request did not leave)
 *   status 0, 409, 5xx    -> uncertain: no answer (0), a gateway error after
 *                            Resend accepted it (5xx), or a 409 for a key whose
 *                            first request is still in progress, so the
 *                            first send can arrive. An uncertain row is
 *                            retried only within 60 minutes, then in_doubt.
 *   any other status      -> failed (a clean rejection)
 */
export function emailResultToChannel(result: { ok: boolean; status: number; error?: string | null }): ChannelResult {
  if (result.ok) return 'sent';
  if (result.error === BUDGET_EXHAUSTED_ERROR) return 'deferred';
  if (result.status === 0 || result.status === 409 || result.status >= 500) return 'uncertain';
  return 'failed';
}

/**
 * Map one push send result to a channel result.
 *   a device accepted it            -> sent
 *   the device read failed          -> failed (nothing left; the next claim retries)
 *   a send with no answer           -> uncertain (it can have arrived)
 *   the deadline left a device untried -> deferred (the next claim tries all)
 *   no device                       -> unavailable
 *   every device tried and rejected -> failed
 */
export function pushResultToChannel(result: {
  sent: number;
  targets: number;
  uncertain?: number;
  lookupFailed?: boolean;
  deferred?: boolean;
}): ChannelResult {
  if (result.sent > 0) return 'sent';
  if (result.lookupFailed) return 'failed';
  if ((result.uncertain ?? 0) > 0) return 'uncertain';
  if (result.deferred) return 'deferred';
  if (result.targets === 0) return 'unavailable';
  return 'failed';
}

/** The error of a row that no channel can reach. Final, not retried. */
export const NO_CHANNEL_ERROR = 'no channel';

/**
 * A channel sender. Null when the channel is off for this restaurant.
 * `remainingMs` is what is left of the run budget, for the retry chain.
 */
export type ChannelSender =
  | ((employee: DeliveryEmployee, lines: ChangeLine[], notificationId: string, remainingMs: number) => Promise<ChannelResult>)
  | null;

/**
 * The ledger status that a run writes. `deferred` = not tried;
 * mark_schedule_notification stores it as `failed` and gives the attempt back.
 */
export type MarkStatus = 'sent' | 'skipped' | 'failed' | 'deferred';

export interface DeliverDeps {
  timeZone: string;
  loadChanges: (ids: string[]) => Promise<DeliveryChange[]>;
  loadEmployees: (ids: string[]) => Promise<DeliveryEmployee[]>;
  sendEmail: ChannelSender;
  sendPush: ChannelSender;
  /**
   * `attempt` is the fence: the mark only matches the claim of this run.
   * Resolves false when the ledger did not record the result.
   */
  mark: (
    id: string,
    status: MarkStatus,
    channels: string[],
    error: string | null,
    uncertain: boolean,
    attempt?: number | null,
  ) => Promise<boolean | void>;
  /** Minimum gap between email starts. Default: the Resend limit. */
  intervalMs?: number;
  /** Wall-clock ceiling for the run. Default: the email queue budget. */
  budgetMs?: number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

export interface DeliveryOutcome {
  notificationId: string;
  employeeId: string;
  employeeName: string | null;
  status: MarkStatus;
  channels: string[];
  lines: ChangeLine[];
  error: string | null;
  /**
   * False when mark_schedule_notification did not record the result. The
   * row stays `claimed`, and a claim after the lease takes it back.
   */
  recorded: boolean;
}

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Try one channel. A throw counts as uncertain: the request can have left. */
async function attempt(
  sender: NonNullable<ChannelSender>,
  employee: DeliveryEmployee,
  lines: ChangeLine[],
  notificationId: string,
  remainingMs: number,
  errors: string[],
): Promise<ChannelResult> {
  try {
    return await sender(employee, lines, notificationId, remainingMs);
  } catch (e) {
    errors.push(errorText(e));
    return 'uncertain';
  }
}

/**
 * Send every claimed row, then mark it. Never throws for one row: a failed
 * row is marked `failed`, so its pairs stay pending and the next claim takes
 * the row back with the same id.
 */
export async function deliverClaimed(
  claims: ClaimedNotification[],
  deps: DeliverDeps,
): Promise<DeliveryOutcome[]> {
  if (claims.length === 0) return [];

  const sleep = deps.sleep ?? realSleep;
  const now = deps.now ?? Date.now;
  const intervalMs = deps.intervalMs ?? RESEND_DEFAULT_INTERVAL_MS;
  const budgetMs = deps.budgetMs ?? DEFAULT_BUDGET_MS;
  const startedAt = now();
  const remaining = () => Math.max(0, budgetMs - (now() - startedAt));
  const outOfBudget = () => remaining() === 0;

  let changes: DeliveryChange[];
  let employees: DeliveryEmployee[];
  try {
    [changes, employees] = await Promise.all([
      deps.loadChanges([...new Set(claims.flatMap((c) => c.change_log_ids))]),
      deps.loadEmployees([...new Set(claims.map((c) => c.employee_id))]),
    ]);
  } catch (e) {
    // Nothing was sent. Give the rows back at once, so the next claim takes
    // them; a row left 'claimed' would wait for the lease, and after the
    // idempotency window it would never be sent.
    // A release that fails is logged; the loop goes on with the next row,
    // and the load error stays the error of the run.
    for (const c of claims) {
      try {
        await deps.mark(c.notification_id, 'deferred', [], `load failed: ${errorText(e)}`, false, c.attempt ?? null);
      } catch (markError) {
        console.error(`schedule notification: release failed for ${c.notification_id}: ${errorText(markError)}`);
      }
    }
    throw e;
  }
  const changeById = new Map(changes.map((c) => [c.id, c]));
  const employeeById = new Map(employees.map((e) => [e.id, e]));

  const outcomes: DeliveryOutcome[] = [];
  let lastEmailAt: number | null = null;

  for (const claim of claims) {
    const employee = employeeById.get(claim.employee_id) ?? null;
    const lines = employee
      ? buildChangeLines(
          claim.change_log_ids.map((id) => changeById.get(id)).filter((c): c is DeliveryChange => !!c),
          claim.employee_id,
          deps.timeZone,
        )
      : [];
    const base = {
      notificationId: claim.notification_id,
      employeeId: claim.employee_id,
      employeeName: employee?.name ?? null,
      lines,
    };

    const finish = async (status: MarkStatus, channels: string[], error: string | null, uncertain = false) => {
      // A mark that fails does not change the send result: the provider
      // answer stays in the outcome, and the run goes on with the next row.
      let recorded: boolean;
      try {
        recorded = (await deps.mark(claim.notification_id, status, channels, error, uncertain, claim.attempt ?? null)) !== false;
      } catch (e) {
        console.error(`schedule notification: mark failed for ${claim.notification_id}: ${errorText(e)}`);
        recorded = false;
      }
      outcomes.push({ ...base, status, channels, error, recorded });
    };

    if (outOfBudget()) {
      await finish('deferred', [], BUDGET_EXHAUSTED_ERROR);
      continue;
    }
    if (!employee) {
      await finish('failed', [], 'employee not found');
      continue;
    }
    if (lines.length === 0) {
      await finish('skipped', [], 'no visible change');
      continue;
    }

    // An employee that no channel can reach is final: a retry cannot reach
    // them, so the row is skipped, not failed (no 502, no retry, no gave_up).
    const canEmail = Boolean(deps.sendEmail && employee.email);
    const canPush = Boolean(deps.sendPush && employee.user_id);
    if (!canEmail && !canPush) {
      await finish('skipped', [], NO_CHANNEL_ERROR);
      continue;
    }

    const errors: string[] = [];
    const channels: string[] = [];
    let uncertain = false;
    let tried = false;
    let budgetSkip = false;
    const record = (channel: string, result: ChannelResult) => {
      if (result === 'sent') channels.push(channel);
      if (result === 'uncertain') uncertain = true;
      if (result === 'deferred') budgetSkip = true;
      if (result === 'sent' || result === 'failed' || result === 'uncertain') tried = true;
    };

    if (deps.sendEmail && employee.email) {
      // The gap is measured from the start of the last email.
      if (lastEmailAt !== null) {
        const wait = intervalMs - (now() - lastEmailAt);
        // Never sleep past the run budget. A row that the budget no longer
        // covers is deferred, so the next claim takes it at once.
        if (wait > 0) await sleep(Math.min(wait, remaining()));
        if (outOfBudget()) {
          await finish('deferred', [], BUDGET_EXHAUSTED_ERROR);
          continue;
        }
      }
      lastEmailAt = now();
      record('email', await attempt(deps.sendEmail, employee, lines, claim.notification_id, remaining(), errors));
    }
    // A slow push must not take the budget of the next rows.
    if (deps.sendPush && employee.user_id) {
      if (outOfBudget()) {
        budgetSkip = true;
      } else {
        record('push', await attempt(deps.sendPush, employee, lines, claim.notification_id, remaining(), errors));
      }
    }

    if (channels.length > 0) {
      await finish('sent', channels, null);
    } else if (uncertain) {
      await finish('failed', [], errors[0] ?? 'no answer from the provider', true);
    } else if (budgetSkip) {
      // A channel was not tried for lack of budget: give the attempt back,
      // so the next claim tries every channel again.
      await finish('deferred', [], BUDGET_EXHAUSTED_ERROR);
    } else if (!tried) {
      // Every channel had no target (for example, no push device).
      await finish('skipped', [], NO_CHANNEL_ERROR);
    } else {
      await finish('failed', [], errors[0] ?? 'no channel reached the employee');
    }
  }

  return outcomes;
}

/**
 * Counts by distinct employee. One employee can have two rows in a run (a
 * row taken back, plus a new row for a newer change).
 *   sent       - employees with one sent row or more;
 *   notReached - employees with one failed or deferred row or more (an
 *                employee can be in both: some changes reached them);
 *   skipped    - employees whose every row was skipped;
 *   noChannel  - employees with a row that no channel can reach (also when
 *                another row of theirs was sent).
 * failedRows and deferred count rows, for the logs. unconfirmed counts rows
 * whose result the ledger did not record.
 */
export interface OutcomeSummary {
  sent: number;
  skipped: number;
  noChannel: number;
  failedRows: number;
  deferred: number;
  unconfirmed: number;
  notReached: number;
  totalEmployees: number;
  /** 502 when an employee was not reached: the UI shows the shortfall. */
  httpStatus: 200 | 502;
}

export function summarizeOutcomes(outcomes: DeliveryOutcome[]): OutcomeSummary {
  const employeesWith = (pred: (o: DeliveryOutcome) => boolean) =>
    new Set(outcomes.filter(pred).map((o) => o.employeeId));
  const sentSet = employeesWith((o) => o.status === 'sent');
  const missSet = employeesWith((o) => o.status === 'failed' || o.status === 'deferred');
  const all = employeesWith(() => true);
  const skippedSet = new Set([...all].filter((e) => !sentSet.has(e) && !missSet.has(e)));
  // Every employee with a no-channel row, also one with a sent row in the
  // same run: a push-only employee can get row 1 by push, then have no device
  // for row 2. That row is final and its change is not sent, so the manager
  // must still see the direct-contact step.
  const noChannelSet = employeesWith((o) => o.status === 'skipped' && o.error === NO_CHANNEL_ERROR);
  const rows = (s: MarkStatus) => outcomes.filter((o) => o.status === s).length;
  return {
    sent: sentSet.size,
    skipped: skippedSet.size,
    noChannel: noChannelSet.size,
    failedRows: rows('failed'),
    deferred: rows('deferred'),
    unconfirmed: outcomes.filter((o) => o.recorded === false).length,
    notReached: missSet.size,
    totalEmployees: all.size,
    httpStatus: missSet.size > 0 ? 502 : 200,
  };
}

/** A ledger link with the status of its notification row. */
export interface LedgerLink {
  employee_id: string;
  schedule_notifications: LedgerRowState | LedgerRowState[] | null;
}

interface LedgerRowState {
  status: string;
  claimed_at?: string | null;
}

/** A claim younger than this belongs to a live run (the reclaim window). */
const LIVE_CLAIM_MS = 10 * 60 * 1000;

const rowOf = (l: LedgerLink): LedgerRowState | null =>
  Array.isArray(l.schedule_notifications) ? l.schedule_notifications[0] ?? null : l.schedule_notifications;

const isLiveClaim = (n: LedgerRowState | null, nowMs: number): boolean =>
  !!n && n.status === 'claimed' && !!n.claimed_at && nowMs - Date.parse(n.claimed_at) < LIVE_CLAIM_MS;

/**
 * Employees whose notification for this change is not done. Done means
 * `sent` or `skipped`. A live claim (another run sends it now) is not
 * counted here: inProgressEmployees counts it.
 */
export function countUnsentEmployees(links: LedgerLink[], nowMs: number = Date.now()): number {
  const open = (l: LedgerLink) => {
    const n = rowOf(l);
    if (!n) return true;
    if (n.status === 'sent' || n.status === 'skipped') return false;
    return !isLiveClaim(n, nowMs);
  };
  return new Set(links.filter(open).map((l) => l.employee_id)).size;
}

/** Employees whose notification for this change another run sends now. */
export function inProgressEmployees(links: LedgerLink[], nowMs: number = Date.now()): number {
  return new Set(links.filter((l) => isLiveClaim(rowOf(l), nowMs)).map((l) => l.employee_id)).size;
}

/**
 * After a send: the employees of the change that this run did not reach and
 * did not try (gave_up, in_doubt, or a live claim of another run). The
 * employees of this run are in its own sent and failed counts.
 */
export function unsentOtherEmployees(
  links: LedgerLink[],
  runEmployeeIds: Set<string>,
  nowMs: number = Date.now(),
): number {
  const others = links.filter((l) => !runEmployeeIds.has(l.employee_id));
  return countUnsentEmployees(others, nowMs) + inProgressEmployees(others, nowMs);
}

/**
 * The answer of notify-shift-changed when its claim found nothing free.
 *   - 200 alreadyNotified when every employee of the change is done;
 *   - 409 nothingToSend with the open count when a row is open;
 *   - 409 inProgress when another run sends a row now: that run can still
 *     fail, so this caller must not read a success.
 * A 409 makes an old client (built before the ledger) show its "tell your
 * team" error and not a success.
 */
export function emptyClaimAnswer(
  links: LedgerLink[],
  nowMs: number = Date.now(),
): { status: 200 | 409; body: Record<string, unknown> } {
  const unresolved = countUnsentEmployees(links, nowMs);
  if (unresolved > 0) {
    return { status: 409, body: nothingToSend(unresolved) as unknown as Record<string, unknown> };
  }
  const inProgress = inProgressEmployees(links, nowMs);
  if (inProgress > 0) {
    return { status: 409, body: { sent: 0, failed: 0, inProgress } };
  }
  return { status: 200, body: { sent: 0, failed: 0, alreadyNotified: true } };
}

/**
 * The HTTP status of an answer. 502 when an employee was not reached. 409
 * for nothingToSend with open changes (or an unknown count): an old client
 * reads any 2xx as "Employees have been notified", and reads a 409 with no
 * `failed` count as its "tell your team" error, which is the right action.
 */
export function notifyHttpStatus(body: NotifyScheduleResponse): 200 | 409 | 502 {
  if (body.failed > 0) return 502;
  if (body.nothingToSend && (body.unresolved === null || (body.unresolved ?? 0) > 0)) return 409;
  return 200;
}

/** One row of get_schedule_pending_notifications, as the count reads it. */
export interface PendingRow {
  employee_id: string;
  notification_id: string | null;
  state: string;
}

/**
 * Distinct employees with an open pair that this run did not claim. A pair
 * in state `sending` belongs to another live run, which reports it.
 */
export function countOpenEmployees(rows: PendingRow[], claimedIds: Set<string>): number {
  return new Set(
    rows
      .filter((p) => p.state !== 'sending')
      .filter((p) => !p.notification_id || !claimedIds.has(p.notification_id))
      .map((p) => p.employee_id),
  ).size;
}

/**
 * The most pending rows that one API read returns (the API max_rows). A read
 * asks for this many rows, and a full page means that more can exist.
 */
export const PENDING_READ_LIMIT = 1000;

/**
 * countOpenEmployees, or null (unknown) when the count cannot be sure:
 *   - the read filled a whole page: the rows after it can hold more open
 *     employees;
 *   - a pair is `sending` under a row that this run did not claim: another
 *     run holds it, and that run can still fail.
 * Rows that this run claimed are left out by id.
 */
export function openEmployeesOrUnknown(rows: PendingRow[], claimedIds: Set<string>): number | null {
  if (rows.length >= PENDING_READ_LIMIT) return null;
  const otherRunSends = rows.some(
    (p) => p.state === 'sending' && !(p.notification_id && claimedIds.has(p.notification_id)),
  );
  if (otherRunSends) return null;
  return countOpenEmployees(rows, claimedIds);
}

/**
 * The claim scope of a publish notify: the publication's own week. Null when
 * the publication is missing or is of another week (the handler answers 400).
 * The end comes from the row, never from the request, so a longer client
 * weekEnd cannot pull another week's changes into this publication.
 */
export function claimScope(
  publication: { week_start_date: string; week_end_date: string } | null,
  weekStart: string,
): { from: string; to: string } | null {
  if (!publicationMatchesWeek(publication, weekStart)) return null;
  return { from: publication.week_start_date, to: publication.week_end_date };
}

/** True when the publication row is the one of the requested week. */
export function publicationMatchesWeek(
  publication: { week_start_date: string; week_end_date: string } | null,
  weekStart: string,
): publication is { week_start_date: string; week_end_date: string } {
  return publication !== null && publication.week_start_date === weekStart;
}

/** One recipient in the notify-schedule-published answer. */
export interface NotifyRecipient {
  notificationId: string;
  employeeId: string;
  employeeName: string | null;
  status: MarkStatus;
  channels: string[];
  changes: string[];
  error: string | null;
}

/** The body of the notify-schedule-published answer (200 or 502). */
export interface NotifyScheduleResponse {
  success: boolean;
  sent: number;
  /** Employees not reached (failed or deferred), for the UI toast. */
  failed: number;
  skipped: number;
  /** Skipped employees that no channel can reach (no email, no device). */
  noChannel: number;
  deferred: number;
  /**
   * Rows whose result the ledger did not record. The send result stands; the
   * row stays `claimed`, and a claim after the lease takes it back (the
   * email under the same Idempotency-Key, the push under the same tag).
   */
  unconfirmed: number;
  pushSent: number;
  totalEmployees: number;
  /** Nothing went out and nothing failed: the claim was empty, or every row was skipped. */
  nothingToSend?: true;
  /**
   * Other employees of the week whose changes still have no sent
   * notification and that no claim takes now (gave_up or in_doubt).
   * Null when the count failed: the state is unknown.
   */
  unresolved?: number | null;
  recipients: NotifyRecipient[];
}

export function buildNotifyResponse(
  outcomes: DeliveryOutcome[],
  pushSent: number,
  unresolved: number | null = 0,
): NotifyScheduleResponse {
  const s = summarizeOutcomes(outcomes);
  return {
    success: s.httpStatus === 200,
    sent: s.sent,
    failed: s.notReached,
    skipped: s.skipped,
    noChannel: s.noChannel,
    deferred: s.deferred,
    unconfirmed: s.unconfirmed,
    pushSent,
    totalEmployees: s.totalEmployees,
    // Every row skipped: nothing went out, and the UI must not say "notified".
    ...(s.sent === 0 && s.notReached === 0 ? { nothingToSend: true as const } : {}),
    unresolved,
    recipients: outcomes.map((o) => ({
      notificationId: o.notificationId,
      employeeId: o.employeeId,
      employeeName: o.employeeName,
      status: o.status,
      channels: o.channels,
      changes: o.lines.map((l) => l.text),
      error: o.error,
    })),
  };
}

/** The answer when the claim found nothing free. */
export function nothingToSend(unresolved: number | null): NotifyScheduleResponse {
  return {
    success: true,
    sent: 0,
    failed: 0,
    skipped: 0,
    noChannel: 0,
    deferred: 0,
    unconfirmed: 0,
    pushSent: 0,
    totalEmployees: 0,
    nothingToSend: true,
    unresolved,
    recipients: [],
  };
}

export interface RpcClient {
  rpc: (
    fn: string,
    args: Record<string, unknown>,
  ) => PromiseLike<{ data: unknown; error: { message: string } | null }>;
}

export interface ClaimParams {
  restaurantId: string;
  from: string | null;
  to: string | null;
  source: 'publish' | 'shift_change';
  publicationId?: string | null;
  changeLogId?: string | null;
}

/** claim_schedule_notifications(). Service-role client only. */
export async function claimNotifications(client: RpcClient, params: ClaimParams): Promise<ClaimedNotification[]> {
  const { data, error } = await client.rpc('claim_schedule_notifications', {
    p_restaurant_id: params.restaurantId,
    p_from: params.from,
    p_to: params.to,
    p_source: params.source,
    p_publication_id: params.publicationId ?? null,
    p_change_log_id: params.changeLogId ?? null,
  });
  if (error) throw new Error(`claim_schedule_notifications failed: ${error.message}`);
  return (data ?? []) as ClaimedNotification[];
}

/** mark_schedule_notification(). Service-role client only. */
export async function markNotification(
  client: RpcClient,
  id: string,
  status: MarkStatus,
  channels: string[],
  error: string | null,
  uncertain: boolean,
  attempt: number | null = null,
): Promise<boolean> {
  const { data, error: rpcError } = await client.rpc('mark_schedule_notification', {
    p_id: id,
    p_status: status,
    p_channels: channels,
    p_error: error,
    p_uncertain: uncertain,
    p_attempt: attempt,
  });
  if (rpcError) {
    // The send is done. The row stays 'claimed': the pending tool shows it
    // as retrying, then in_doubt, and a retry inside the window uses the same
    // idempotency key.
    console.error(`mark_schedule_notification failed for ${id}: ${rpcError.message}`);
    return false;
  }
  if (data === false) {
    // The row is not 'claimed' now: another run marked it first, after a
    // take-back at the end of the lease. This run's result is lost. The lease
    // is longer than the edge wall clock, so this is rare.
    console.error(`mark_schedule_notification: row ${id} is no longer claimed by this run`);
    return false;
  }
  return true;
}
