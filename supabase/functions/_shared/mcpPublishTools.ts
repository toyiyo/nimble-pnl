// MCP connector tools for publish and schedule notifications:
//   publish_week               (write: preview, then confirmed)
//   get_week_change_log        (read)
//   get_pending_notifications  (read)
//
// Design: docs/superpowers/specs/2026-11-28-mcp-publish-notifications-design.md
// TLA+:   specs/tla/publish-notifications/PublishNotifications.tla
//
// publish_week uses the same code path as the UI publish
// (src/hooks/useSchedulePublish.tsx): the publish_schedule RPC with the
// user client, then the notify-schedule-published edge function with the
// user JWT. ai-execute-tool only dispatches here and injects the deps.
import { addDaysToDateStr, isValidTimezone } from "./labor/restaurantClock.ts";
import { restaurantDayBounds, ymdInTimeZone } from "./restaurantDate.ts";
import {
  buildChangeLines,
  describeShift,
  type DeliveryChange,
  type NotifyScheduleResponse,
} from "./scheduleNotificationDelivery.ts";

/**
 * The zone of the schedule tools: the restaurant zone, or UTC when it is
 * null, empty, or invalid. This is the rule of the SQL (publish_schedule and
 * schedule_restaurant_tz), so the preview window, the local times and the
 * `tz` field match the publish and the claim. The other AI tools fall back
 * to America/Chicago (_shared/timezone.ts); these tools must not.
 */
export function scheduleTimeZone(raw: string | null | undefined): string {
  return raw && isValidTimezone(raw) ? raw : "UTC";
}

// deno-lint-ignore no-explicit-any
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function loadScheduleTimeZone(supabase: any, restaurantId: string): Promise<string> { // supabase-js client
  const { data, error } = await supabase.from("restaurants").select("timezone").eq("id", restaurantId).maybeSingle();
  if (error) throw new Error(`Failed to load the restaurant time zone: ${error.message}`);
  return scheduleTimeZone(data?.timezone ?? null);
}

/** The answer of notify-schedule-published, as the tool reads it. */
export interface NotifyAnswer {
  status: number;
  /** NotifyScheduleResponse on 200/409/502; an `{ error }` body otherwise. */
  body: Partial<NotifyScheduleResponse> & { error?: string } | null;
}

export interface PublishToolDeps {
  /** The user client (the caller's JWT). RLS and the RPC checks apply. */
  // deno-lint-ignore no-explicit-any
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any; // supabase-js client: its generic types are not available to this shared module
  tz: string;
  now: Date;
  /** POST to notify-schedule-published with the caller's JWT. */
  invokeNotify: (body: { publicationId: string; restaurantId: string; weekStart: string; weekEnd: string }) => Promise<NotifyAnswer>;
  /** EdgeRuntime.waitUntil, when the runtime has it. */
  waitUntil?: (p: Promise<unknown>) => void;
  /**
   * The longest wait for the notify answer. The MCP forward stops at
   * FORWARD_TIMEOUT_MS (supabase/functions/mcp/index.ts), and a large send
   * runs up to DeliverDeps.budgetMs.
   */
  notifyWaitMs?: number;
  /** Epoch ms by which the tool must answer. The wait shrinks to fit it. */
  answerBy?: number;
  /** Clock for answerBy. */
  clock?: () => number;
}

type ToolResult =
  | { ok: true; data: Record<string, unknown>; evidence?: { table: string; summary: string }[] }
  | { ok: false; error: { code: string; message: string } };

const YMD = /^\d{4}-\d{2}-\d{2}$/;
const PENDING_HORIZON_DAYS = 56;
const MAX_ROWS = 300;
const DEFAULT_NOTIFY_WAIT_MS = 15_000;

const isRealDate = (s: unknown): s is string => {
  if (typeof s !== "string" || !YMD.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  // A month 13 gives an invalid Date, and toISOString would throw.
  // The round trip rejects a rolled-over day such as 2030-02-30.
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === s;
};

const invalid = (message: string): ToolResult => ({ ok: false, error: { code: "INVALID_ARGUMENTS", message } });

const rpcFailure = (code: string, message: string): ToolResult => ({
  ok: false,
  error: { code: /not authorized/i.test(message) ? "TOOL_PERMISSION_DENIED" : code, message },
});

/** "YYYY-MM-DD HH:mm" in the restaurant zone. */
export function localDateTime(iso: string | null | undefined, tz: string): string | null {
  if (!iso) return null;
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(iso));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")}`;
}

type WeekRange = { start: string; end: string };

/** The first year that weekOf accepts. */
const MIN_WEEK_YEAR = 1970;

/**
 * The schedule week is Monday to Sunday: the UI uses weekStartsOn 1
 * (src/pages/Scheduling.tsx), and no restaurant setting changes it. A week
 * that starts on another day would publish half of two UI weeks.
 */
function weekOf(weekStart: unknown): WeekRange | { error: string } {
  if (!isRealDate(weekStart)) return { error: "week_start must be a real date in YYYY-MM-DD form." };
  // Date.UTC reads the years 0-99 as 1900-1999, so the end date of such a
  // week would be wrong. No schedule is that old.
  if (Number(weekStart.slice(0, 4)) < MIN_WEEK_YEAR) {
    return { error: `week_start must be in ${MIN_WEEK_YEAR} or later.` };
  }
  if (new Date(`${weekStart}T00:00:00Z`).getUTCDay() !== 1) {
    return { error: "week_start must be a Monday: the schedule week is Monday to Sunday." };
  }
  return { start: weekStart, end: addDaysToDateStr(weekStart, 6) };
}

interface PendingRow {
  change_log_id: string;
  employee_id: string;
  employee_name: string | null;
  shift_date: string;
  change_type: string;
  changed_at: string;
  shift_id: string | null;
  shift_before: Record<string, unknown> | null;
  shift_after: Record<string, unknown> | null;
  state: "pending" | "failed" | "gave_up" | "retrying" | "in_doubt" | "sending";
  /** The ledger row that holds the pair, or null when no claim took it yet. */
  notification_id?: string | null;
}

const asChange = (r: PendingRow): DeliveryChange => ({
  id: r.change_log_id,
  shift_id: r.shift_id,
  change_type: r.change_type,
  changed_at: r.changed_at,
  before_data: r.shift_before,
  after_data: r.shift_after,
});

/** limit: a row cap for the database (null = every row of the range). */
async function loadPending(deps: PublishToolDeps, restaurantId: string, from: string, to: string, limit: number | null = null) {
  const { data, error } = await deps.supabase.rpc("get_schedule_pending_notifications", {
    p_restaurant_id: restaurantId,
    p_from: from,
    p_to: to,
    p_limit: limit,
  });
  return { rows: (data ?? []) as PendingRow[], error: error as { message: string } | null };
}

interface Recipient {
  employee_id: string;
  employee_name: string | null;
  changes: string[];
}

/** The preview reads at most this many drafts (the API max_rows). */
const DRAFT_LIMIT = 1000;

/**
 * The preview reads at most this many pending pairs (the API max_rows). A
 * full page means that more pairs can exist, so the recipient plan is
 * incomplete.
 */
const PENDING_PREVIEW_LIMIT = 1000;

interface WeekPlan {
  /** True when the week has more drafts than the preview reads. */
  truncated: boolean;
  /** True when the pending read filled a whole page: recipients can be missing. */
  pendingTruncated: boolean;
  /** The number of drafts in the week, from the exact count. */
  totalDrafts: number;
  shiftsToPublish: number;
  openShiftsToPublish: number;
  recipients: Recipient[];
  unconfirmed: { employee_id: string; employee_name: string | null; change_log_id: string }[];
}

/**
 * What a publish would send, per employee: the pending pairs that a claim
 * takes (pending, failed, retrying), plus the drafts that the publish flips
 * for active employees. Pairs that a notifier sends now (sending) are not in
 * it; in-doubt pairs are listed apart.
 */
async function previewWeek(
  deps: PublishToolDeps,
  restaurantId: string,
  week: WeekRange,
  notify: boolean,
): Promise<WeekPlan | { error: string }> {
  const bounds = restaurantDayBounds(week.start, week.end, deps.tz);
  const [draftsRes, pending] = await Promise.all([
    deps.supabase
      .from("shifts")
      // The API returns at most max_rows (1000) rows, so a longer limit cannot
      // show truncation. The exact count gives the true number of drafts.
      .select("id, employee_id, start_time, end_time, position, status", { count: "exact" })
      .eq("restaurant_id", restaurantId)
      .eq("is_published", false)
      .gte("start_time", bounds.start.toISOString())
      .lte("start_time", bounds.end.toISOString())
      .order("start_time", { ascending: true })
      .limit(DRAFT_LIMIT),
    // A quiet preview names no recipients, so it does not read the pairs.
    notify
      ? loadPending(deps, restaurantId, week.start, week.end, PENDING_PREVIEW_LIMIT)
      : Promise.resolve({ rows: [] as PendingRow[], error: null }),
  ]);
  if (draftsRes.error) return { error: `Failed to fetch shifts: ${draftsRes.error.message}` };
  if (pending.error) return { error: pending.error.message };

  const allDrafts = (draftsRes.data ?? []) as {
    // status: a cancelled draft is published too, but it gives no line, the
    // same as in delivery.
    id: string; employee_id: string | null; start_time: string; end_time: string; position: string | null;
    status: string | null;
  }[];
  const drafts = allDrafts;
  const totalDrafts = draftsRes.count ?? drafts.length;
  const truncated = totalDrafts > drafts.length;

  // Changes per employee, then per message. The claim keeps the change set of
  // an existing ledger row (a retry sends its first set again), and it puts
  // every new pair of an employee in one new row. So the preview folds the
  // changes of each row on their own, the same as the messages that go out.
  const NEW_MESSAGE = "new";
  const changesByEmployee = new Map<string, Map<string, DeliveryChange[]>>();
  const addChange = (employeeId: string, messageKey: string, change: DeliveryChange) => {
    const byMessage = changesByEmployee.get(employeeId) ?? new Map<string, DeliveryChange[]>();
    const list = byMessage.get(messageKey) ?? [];
    list.push(change);
    byMessage.set(messageKey, list);
    changesByEmployee.set(employeeId, byMessage);
  };
  const names = new Map<string, string | null>();
  const unconfirmed: { employee_id: string; employee_name: string | null; change_log_id: string }[] = [];

  if (notify) {
    for (const r of pending.rows) {
      names.set(r.employee_id, r.employee_name);
      if (r.state === "gave_up") continue;
      if (r.state === "in_doubt") {
        unconfirmed.push({ employee_id: r.employee_id, employee_name: r.employee_name, change_log_id: r.change_log_id });
        continue;
      }
      if (r.state === "sending") continue;
      addChange(r.employee_id, r.notification_id ?? NEW_MESSAGE, asChange(r));
    }
    for (const d of drafts) {
      if (!d.employee_id) continue;
      addChange(d.employee_id, NEW_MESSAGE, {
        id: `draft:${d.id}`,
        shift_id: d.id,
        change_type: "published",
        changed_at: deps.now.toISOString(),
        before_data: null,
        after_data: { ...d, is_published: true },
      });
    }
  }

  const draftEmployees = [...new Set(drafts.map((d) => d.employee_id).filter((id): id is string => !!id))];
  const active = new Set<string>(pending.rows.map((r) => r.employee_id));
  if (notify && draftEmployees.length > 0) {
    const { data, error } = await deps.supabase
      .from("employees")
      .select("id, name, status")
      .eq("restaurant_id", restaurantId)
      .in("id", draftEmployees);
    if (error) return { error: `Failed to fetch employees: ${error.message}` };
    for (const e of (data ?? []) as { id: string; name: string | null; status: string | null }[]) {
      if (!names.get(e.id)) names.set(e.id, e.name);
      // The claim notifies active employees only (schedule_change_recipients).
      if (e.status === "active") active.add(e.id);
    }
  }

  const recipients: Recipient[] = [];
  for (const [employeeId, byMessage] of changesByEmployee) {
    if (!active.has(employeeId)) continue;
    const lines = [...byMessage.values()].flatMap((changes) => buildChangeLines(changes, employeeId, deps.tz));
    if (lines.length === 0) continue;
    recipients.push({ employee_id: employeeId, employee_name: names.get(employeeId) ?? null, changes: lines.map((l) => l.text) });
  }
  recipients.sort((a, b) => (a.employee_name ?? "").localeCompare(b.employee_name ?? ""));

  return {
    truncated,
    pendingTruncated: pending.rows.length >= PENDING_PREVIEW_LIMIT,
    totalDrafts,
    shiftsToPublish: drafts.length,
    openShiftsToPublish: drafts.filter((d) => !d.employee_id).length,
    recipients,
    unconfirmed,
  };
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<{ done: true; value: T } | { done: false }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<{ done: false }>((resolve) => {
    timer = setTimeout(() => resolve({ done: false }), ms);
  });
  return Promise.race([p.then((value) => ({ done: true as const, value })), timeout]).finally(() => clearTimeout(timer));
}

export async function runPublishWeek(
  args: { week_start?: unknown; notify?: unknown; preview?: unknown; confirmed?: unknown },
  restaurantId: string,
  deps: PublishToolDeps,
): Promise<ToolResult> {
  const preview = args?.preview === true;
  const confirmed = args?.confirmed === true;
  if (!preview && !confirmed) {
    return { ok: false, error: { code: "INVALID_REQUEST", message: "Must specify preview:true or confirmed:true" } };
  }
  if (args.notify !== undefined && typeof args.notify !== "boolean") return invalid("notify must be true or false.");
  const notify = args.notify !== false;
  const week = weekOf(args.week_start);
  if ("error" in week) return invalid(week.error);

  if (preview) return previewResult(deps, restaurantId, week, notify);
  return confirmPublish(deps, restaurantId, week, notify);
}

async function previewResult(
  deps: PublishToolDeps,
  restaurantId: string,
  week: WeekRange,
  notify: boolean,
): Promise<ToolResult> {
  const plan = await previewWeek(deps, restaurantId, week, notify);
  if ("error" in plan) return { ok: false, error: { code: "PREVIEW_FAILED", message: plan.error } };

  let message: string;
  if (plan.shiftsToPublish === 0 && plan.recipients.length === 0 && plan.unconfirmed.length === 0) {
    message = `Nothing to publish and nobody to notify for ${week.start} to ${week.end}.`;
  } else if (plan.shiftsToPublish === 0 && plan.recipients.length === 0) {
    message = `Nothing to publish and no notification to send, but ${plan.unconfirmed.length} change(s) are in doubt: a send can have arrived. Ask those employees directly; nothing sends them again.`;
  } else if (!notify) {
    message = `Will publish ${plan.shiftsToPublish} shift(s). No employee gets a notification (notify: false); their changes stay pending. Please confirm to proceed.`;
  } else {
    message = `Will publish ${plan.shiftsToPublish} shift(s). ${plan.recipients.length} employee(s) are notification candidates. This preview does not check channels: the send checks each employee's email address, app devices, and notification settings, and skips an employee with no channel (the result names them). Please confirm to proceed.`;
  }
  const limits: string[] = [];
  if (plan.truncated) {
    limits.push(`The week has ${plan.totalDrafts} draft shifts, more than ${DRAFT_LIMIT}. shifts_to_publish and recipients cover the first ${DRAFT_LIMIT} only.`);
  }
  if (plan.pendingTruncated) {
    limits.push(`The week has ${PENDING_PREVIEW_LIMIT} or more pending notification pairs. recipients covers the first ${PENDING_PREVIEW_LIMIT} only, so more employees can get a notification.`);
  }
  return {
    ok: true,
    data: {
      action: "publish_week",
      preview: true,
      week,
      tz: deps.tz,
      notify,
      shifts_to_publish: plan.shiftsToPublish,
      open_shifts_to_publish: plan.openShiftsToPublish,
      recipients: plan.recipients,
      unconfirmed: plan.unconfirmed,
      ...(plan.truncated ? { total_draft_shifts: plan.totalDrafts } : {}),
      ...(limits.length > 0 ? { data_limits: limits } : {}),
      message: limits.length > 0 ? `${message} The preview is incomplete: see data_limits.` : message,
    },
    evidence: [{ table: "shifts", summary: `${plan.shiftsToPublish} draft shift(s) in ${week.start}..${week.end}` }],
  };
}

/** The wait for the notify answer, shrunk so the tool answers in time. 0 = no wait. */
function notifyWait(deps: PublishToolDeps): number {
  const max = deps.notifyWaitMs ?? DEFAULT_NOTIFY_WAIT_MS;
  if (deps.answerBy === undefined) return max;
  const left = deps.answerBy - (deps.clock ?? Date.now)();
  return Math.max(0, Math.min(max, left));
}

/** The shifts that this publish flipped: publish_schedule writes the count. */
async function publishedCount(deps: PublishToolDeps, publicationId: string): Promise<number | null> {
  const { data, error } = await deps.supabase
    .from("schedule_publications")
    .select("shift_count")
    .eq("id", publicationId)
    .limit(1);
  if (error) return null;
  const row = (data ?? [])[0] as { shift_count?: number } | undefined;
  return typeof row?.shift_count === "number" ? row.shift_count : null;
}

/**
 * publishedCount inside the time left before answerBy. The publish has
 * committed, so the answer must reach the caller with publication_id; a slow
 * count gives null.
 */
async function boundedPublishedCount(deps: PublishToolDeps, publicationId: string): Promise<number | null> {
  const count = publishedCount(deps, publicationId);
  if (deps.answerBy === undefined) return count;
  const left = deps.answerBy - (deps.clock ?? Date.now)();
  if (left <= 0) return null;
  const result = await withTimeout(count, left);
  return result.done ? result.value : null;
}

async function confirmPublish(
  deps: PublishToolDeps,
  restaurantId: string,
  week: WeekRange,
  notify: boolean,
): Promise<ToolResult> {
  // The confirm must answer inside the MCP forward timeout, so it builds no
  // recipient list. The notify answer names the real recipients.
  const { data: publicationId, error: publishError } = await deps.supabase.rpc("publish_schedule", {
    p_restaurant_id: restaurantId,
    p_week_start: week.start,
    p_week_end: week.end,
    p_notes: null,
  });
  if (publishError) return rpcFailure("PUBLISH_FAILED", publishError.message);

  const base = {
    action: "publish_week",
    confirmed: true,
    week,
    tz: deps.tz,
    publication_id: publicationId as string,
    shifts_published: await boundedPublishedCount(deps, publicationId as string),
  };

  if (!notify) {
    return {
      ok: true,
      data: { ...base, notifications: "skipped", recipients: [], message: "The schedule is published. No notifications were sent (notify: false)." },
    };
  }

  // A rejection after the publish committed is a notify error, not a tool error.
  const call: Promise<NotifyAnswer> = deps
    .invokeNotify({ publicationId: publicationId as string, restaurantId, weekStart: week.start, weekEnd: week.end })
    .catch((e: unknown) => ({ status: 0, body: { error: e instanceof Error ? e.message : String(e) } }));
  const waitMs = notifyWait(deps);
  const answer: { done: true; value: NotifyAnswer } | { done: false } =
    waitMs > 0 ? await withTimeout(call, waitMs) : { done: false };

  if (!answer.done) {
    if (deps.waitUntil) {
      deps.waitUntil(call);
    } else {
      // No EdgeRuntime (local serve, or a runtime change): nothing keeps the
      // notify call alive after this answer. Claimed rows come back after the
      // 10-minute lease, but the employees wait. Log it, so it is seen.
      console.warn("publish_week: EdgeRuntime.waitUntil is missing; the notify call can stop when the tool answers");
    }
    return {
      ok: true,
      data: {
        ...base,
        notifications: "sending",
        recipients: [],
        message:
          `The schedule is published. Notifications are still sending. Call get_pending_notifications with week_start ${week.start} in a minute to see what did not go out.`,
      },
    };
  }

  const { status, body } = answer.value;
  const rows = Array.isArray(body?.recipients) ? body.recipients : null;
  if (!body || !rows) {
    return {
      ok: true,
      data: {
        ...base,
        notifications: "error",
        recipients: [],
        message: `The schedule is published, but the notification service answered ${status}${body?.error ? ` (${body.error})` : ""}. Call get_pending_notifications with week_start ${week.start} to see who still needs a notification.`,
      },
    };
  }

  const recipients = rows.map((r) => ({
    employee_id: r.employeeId,
    employee_name: r.employeeName ?? null,
    status: r.status,
    channels: r.channels ?? [],
    changes: r.changes ?? [],
    ...(r.error && r.status !== "sent" ? { error: r.error } : {}),
  }));
  // Employee counts come from the notify answer: one employee can have two
  // rows in a run (a row taken back, plus a new row).
  const distinct = (pred: (r: { status: string }) => boolean) =>
    new Set(recipients.filter(pred).map((r) => r.employee_id)).size;
  const sent = typeof body.sent === "number" ? body.sent : distinct((r) => r.status === "sent");
  const notReached = typeof body.failed === "number"
    ? body.failed
    : distinct((r) => r.status === "failed" || r.status === "deferred");

  let notifications: string;
  let message: string;
  const unresolved = body.unresolved;
  const unconfirmed = typeof body.unconfirmed === "number" ? body.unconfirmed : 0;
  if (body.nothingToSend && unresolved === null) {
    notifications = "unknown";
    message = `The schedule is published. No new notification was sent, and the check for unsent changes failed. Call get_pending_notifications with week_start ${week.start}.`;
  } else if (body.nothingToSend && (unresolved ?? 0) > 0) {
    notifications = "unresolved";
    message = `The schedule is published. No new notification was sent, but ${unresolved} employee(s) still have a change with no sent notification. Call get_pending_notifications with week_start ${week.start} to see who needs a direct message.`;
  } else if (body.nothingToSend && (body.noChannel ?? 0) > 0) {
    notifications = "no_channel";
    message = `The schedule is published. No notification was sent: ${body.noChannel} employee(s) have no email address and no app device. Tell them directly.`;
  } else if (body.nothingToSend && recipients.length > 0) {
    notifications = "none";
    message = "The schedule is published. No notification was sent: the changes are not visible to the employees (for example, a cancelled shift).";
  } else if (body.nothingToSend) {
    notifications = "none";
    message = "The schedule is published. Nobody has a change since the last notification, so no notification was sent.";
  } else if (notReached === 0 && unconfirmed > 0) {
    // The sends went out, but the ledger did not record some of them. Those
    // rows stay claimed until the 10-minute lease ends; a claim after it can
    // send them again under the same key and tag.
    notifications = "unconfirmed";
    message = `The schedule is published. ${sent} employee(s) notified, but ${unconfirmed} notification record(s) did not save. get_pending_notifications (week_start ${week.start}) shows them as sending, then retrying after 10 minutes. Check that list before you publish again.`;
  } else if (notReached === 0) {
    notifications = "done";
    message = `The schedule is published. ${sent} employee(s) notified.`;
  } else {
    notifications = sent > 0 ? "partial" : "failed";
    message = `The schedule is published. ${sent} notified, ${notReached} not reached. They stay in get_pending_notifications (week_start ${week.start}). publish_week again retries a rejected send up to 5 times in all, and a send with no answer only within 60 minutes; after that get_pending_notifications shows it as gave_up or in_doubt, and nothing retries it.`;
  }
  if (!body.nothingToSend && unresolved === null) {
    message += ` The check for other unsent changes failed: call get_pending_notifications with week_start ${week.start}.`;
  } else if (!body.nothingToSend && (unresolved ?? 0) > 0) {
    message += ` ${unresolved} other employee(s) of the week still have a change with no sent notification: call get_pending_notifications with week_start ${week.start}.`;
  }
  // A mixed send: some employees got the notification, and others have no
  // channel. The send count stays; the direct-contact step is added.
  if (!body.nothingToSend && (body.noChannel ?? 0) > 0) {
    message += ` ${body.noChannel} employee(s) have no email address and no app device: tell them directly.`;
  }
  // A ledger mark that did not save: an empty run (a skipped row) or a
  // partial or failed run (a sent row next to a rejected one). The row stays
  // claimed until its lease ends, so the guidance is the same. The
  // "unconfirmed" branch above already says it.
  if (unconfirmed > 0 && notifications !== "unconfirmed") {
    if (notifications === "none") notifications = "unconfirmed";
    message += ` ${unconfirmed} notification record(s) did not save. get_pending_notifications (week_start ${week.start}) shows them as sending, then retrying after 10 minutes. Check that list before you publish again.`;
  }

  return {
    ok: true,
    data: {
      ...base,
      notifications,
      recipients,
      unresolved: unresolved === undefined ? 0 : unresolved,
      unconfirmed,
      message,
    },
    evidence: [{ table: "schedule_notifications", summary: `${sent} sent, ${notReached} not reached` }],
  };
}

interface ChangeLogRow {
  change_log_id: string;
  change_type: string;
  changed_at: string;
  changed_by: string | null;
  changed_by_name: string | null;
  employee_name: string | null;
  shift_before: Record<string, unknown> | null;
  shift_after: Record<string, unknown> | null;
  reason: string | null;
  tracked: boolean;
  notified_at: string | null;
  notifications: {
    employee_name: string | null;
    status: string;
    source: string;
    channels: string[] | null;
    sent_at: string | null;
  }[] | null;
  pending_employees: { employee_id: string; employee_name: string | null }[] | null;
}

/** The fields of a shift summary that the change log compares. */
const DIFF_FIELDS = ["start_time", "end_time", "position", "employee_id", "break_duration", "notes", "status"] as const;

const DIFF_NOTE_MAX = 200;

/**
 * An instant as a key with microsecond precision. Date.parse keeps whole
 * milliseconds only, and a timestamptz can differ below that. Null for a
 * value that does not parse.
 */
function instantKey(value: string): string | null {
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) return null;
  const fraction = /:\d{2}\.(\d+)/.exec(value)?.[1] ?? "";
  return `${ms}.${fraction.padEnd(6, "0").slice(3, 6)}`;
}

function emptyToNull(value: unknown): unknown {
  return value === undefined || value === null || value === "" ? null : value;
}

/** A field value for the change log: local times, short notes. */
function diffValue(field: string, value: unknown, tz: string): unknown {
  if (value === undefined || value === null || value === "") return null;
  if (field === "start_time" || field === "end_time") return localDateTime(String(value), tz);
  if (field === "notes" && typeof value === "string" && value.length > DIFF_NOTE_MAX) {
    return `${value.slice(0, DIFF_NOTE_MAX)}…`;
  }
  return value;
}

/**
 * `changed_fields`: each field that differs between the two snapshots, as
 * { from, to }. The `before` and `after` texts leave out the break, the
 * notes, and the status, so this keeps them. No entry when nothing differs
 * or a side is missing (a publish or a delete).
 */
export function changedFieldsEntry(
  before: Record<string, unknown> | null,
  after: Record<string, unknown> | null,
  tz: string,
): { changed_fields?: Record<string, { from: unknown; to: unknown; note?: string }> } {
  if (!before || !after) return {};
  const out: Record<string, { from: unknown; to: unknown; note?: string }> = {};
  for (const f of DIFF_FIELDS) {
    // Compare the full values, not the shown values: the shown notes are cut,
    // and two instants can show as the same local minute (the repeated hour
    // of a DST change). Times compare as instants, so two spellings of one
    // instant are not a change.
    const a = emptyToNull(before[f]);
    const b = emptyToNull(after[f]);
    const isTime = f === "start_time" || f === "end_time";
    const ka = isTime && typeof a === "string" ? instantKey(a) : null;
    const kb = isTime && typeof b === "string" ? instantKey(b) : null;
    const same = ka !== null && kb !== null ? ka === kb : JSON.stringify(a) === JSON.stringify(b);
    if (same) continue;
    const from = diffValue(f, before[f], tz);
    const to = diffValue(f, after[f], tz);
    if (JSON.stringify(from) !== JSON.stringify(to)) {
      out[f] = { from, to };
    } else if (isTime) {
      out[f] = { from: a, to: b, note: `Both times show as ${String(from)} local time; the values are the exact instants.` };
    } else {
      out[f] = { from, to, note: `The notes differ after the first ${DIFF_NOTE_MAX} characters.` };
    }
  }
  return Object.keys(out).length > 0 ? { changed_fields: out } : {};
}

export async function runGetWeekChangeLog(
  args: { week_start?: unknown },
  restaurantId: string,
  deps: PublishToolDeps,
): Promise<ToolResult> {
  const week = weekOf(args?.week_start);
  if ("error" in week) return invalid(week.error);

  // One row more than the tool shows, so it can say that the list is cut.
  const { data, error } = await deps.supabase.rpc("get_schedule_week_change_log", {
    p_restaurant_id: restaurantId,
    p_from: week.start,
    p_to: week.end,
    p_limit: MAX_ROWS + 1,
  });
  if (error) return rpcFailure("CHANGE_LOG_FAILED", error.message);

  const all = (data ?? []) as ChangeLogRow[];
  const rows = all.slice(0, MAX_ROWS);
  const tz = deps.tz;

  const changes = rows.map((r) => {
    const pendingFor = (r.pending_employees ?? []).map((p) => p.employee_name ?? "Unknown");
    return {
      change_log_id: r.change_log_id,
      change_type: r.change_type,
      changed_at: localDateTime(r.changed_at, tz),
      changed_by: r.changed_by ? (r.changed_by_name || "Unknown user") : "System",
      employee: r.employee_name ?? null,
      before: describeShift(r.shift_before, tz),
      ...changedFieldsEntry(r.shift_before, r.shift_after, tz),
      after: describeShift(r.shift_after, tz),
      reason: r.reason ?? null,
      notifications: (r.notifications ?? []).map((n) => ({
        employee: n.employee_name ?? null,
        status: n.status,
        source: n.source,
        channels: n.channels ?? [],
        sent_at: localDateTime(n.sent_at, tz),
      })),
      ...(pendingFor.length > 0 ? { pending_for: pendingFor } : {}),
      ...(r.tracked === false ? { tracked: false, legacy_notified_at: localDateTime(r.notified_at, tz) } : {}),
    };
  });

  return {
    ok: true,
    data: {
      week,
      tz,
      count: changes.length,
      changes,
      ...(all.length > MAX_ROWS ? { data_limits: [`The week has more than ${MAX_ROWS} changes. Only the first ${MAX_ROWS} are listed.`] } : {}),
      note:
        "Times are local to the restaurant (tz). tracked:false rows are from before the notification ledger; legacy_notified_at is the only record for them.",
    },
  };
}

export async function runGetPendingNotifications(
  args: { week_start?: unknown },
  restaurantId: string,
  deps: PublishToolDeps,
): Promise<ToolResult> {
  let from: string;
  let to: string;
  if (args?.week_start === undefined || args.week_start === null || args.week_start === "") {
    from = ymdInTimeZone(deps.now, deps.tz);
    to = addDaysToDateStr(from, PENDING_HORIZON_DAYS);
  } else {
    const week = weekOf(args.week_start);
    if ("error" in week) return invalid(week.error);
    from = week.start;
    to = week.end;
  }

  const pending = await loadPending(deps, restaurantId, from, to, MAX_ROWS + 1);
  if (pending.error) return rpcFailure("PENDING_FAILED", pending.error.message);
  const truncated = pending.rows.length > MAX_ROWS;
  const shown = pending.rows.slice(0, MAX_ROWS);

  const byState: Record<string, number> = {};
  for (const r of shown) byState[r.state] = (byState[r.state] ?? 0) + 1;

  const items = shown.map((r) => ({
    change_log_id: r.change_log_id,
    employee: r.employee_name ?? null,
    shift_date: r.shift_date,
    change_type: r.change_type,
    change: buildChangeLines([asChange(r)], r.employee_id, deps.tz)[0]?.text ?? null,
    changed_at: localDateTime(r.changed_at, deps.tz),
    state: r.state,
  }));

  return {
    ok: true,
    data: {
      range: { start: from, end: to },
      tz: deps.tz,
      count: shown.length,
      by_state: byState,
      pending: items,
      ...(truncated ? { data_limits: [`There are more than ${MAX_ROWS} pending pairs. count, by_state and pending cover the first ${MAX_ROWS} only.`] } : {}),
      message: pending.rows.length === 0
        ? `No pending notifications for ${from} to ${to}.`
        : "pending: never sent. failed: the last send failed. gave_up: 5 sends failed; nothing retries it. retrying: a send did not confirm; the next publish retries it. in_doubt: a send can have arrived, and nothing retries it. sending: a notifier sends it now. publish_week with notify sends pending, failed, and retrying ones.",
    },
  };
}
