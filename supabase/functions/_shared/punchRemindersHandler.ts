/**
 * The punch reminder worker logic, with injected dependencies.
 * Design: docs/superpowers/specs/2026-12-24-punch-reminders-design.md, 6.2.
 *
 * pg_cron calls the worker every 5 minutes. The order for one candidate is:
 * time budget check, read the push targets, claim, channel check, send, finish.
 * A crash after the claim loses one reminder. A crash never sends two.
 *
 * Logs contain counts, ids and status codes only. They never contain a name,
 * an email address or message text.
 */

import { sendPaced, type EmailSendResult } from './emailQueue.ts';
import { truncateError } from './emailSendSummary.ts';
import { PUNCH_REMINDER_TYPE } from './notificationActionTypes.ts';
import { buildPunchReminder, type PunchReminderKind } from './punchReminderContent.ts';
import type { NotificationType } from './resolveChannels.ts';
import type { RpcResult } from './rpcResult.ts';

/** Stop the loop after this much wall-clock time, so the next run takes the rest. */
export const RUN_BUDGET_MS = 60_000;
export const CANDIDATE_LIMIT = 200;
export const MAX_CANDIDATE_PAGES = 10;
/** More candidates than this for one restaurant in one run get no message. */
export const STORM_LIMIT = 20;
/** The email budget does not go below this, so a claimed row gets a real try. */
const MIN_EMAIL_BUDGET_MS = 15_000;

/** The database gives no candidate and no claim in mode `off`. Only `on` sends. */
export type PunchReminderMode = 'record' | 'on';

/** One row of `get_punch_reminder_candidates`. */
export interface PunchCandidateRow {
  shift_id: string;
  restaurant_id: string;
  restaurant_name: string | null;
  employee_id: string;
  employee_name: string | null;
  employee_user_id: string | null;
  employee_email: string | null;
  kind: PunchReminderKind;
  due_at: string;
  start_time: string;
  end_time: string;
  timezone: string | null;
  has_old_open_punch: boolean;
  /** The mode at read time. The worker uses the mode that the claim returns. */
  mode: PunchReminderMode;
}

export type PunchCandidateCursor = Pick<PunchCandidateRow, 'due_at' | 'shift_id' | 'kind'>;

/** The ledger row and the data that the claim checked. */
export interface PunchClaim
  extends Pick<
    PunchCandidateRow,
    | 'restaurant_name'
    | 'employee_name'
    | 'employee_user_id'
    | 'employee_email'
    | 'start_time'
    | 'end_time'
    | 'timezone'
    | 'has_old_open_punch'
  > {
  id: string;
  mode: PunchReminderMode;
}

export interface PunchManager {
  user_id: string;
  email: string | null;
}

export type PunchOutcome = 'sent' | 'no_channel' | 'failed' | 'held';

export interface PunchReminderDeps {
  fetchCandidates: (
    nowIso: string,
    limit: number,
    after: PunchCandidateCursor | null,
  ) => Promise<RpcResult<PunchCandidateRow[]>>;
  /** No data and no error means: do not send. */
  claim: (
    nowIso: string,
    shiftId: string,
    employeeId: string,
    kind: PunchReminderKind,
  ) => Promise<RpcResult<PunchClaim>>;
  finish: (id: string, outcome: PunchOutcome) => Promise<RpcResult<boolean>>;
  fetchManagers: (restaurantId: string, employeeId: string) => Promise<RpcResult<PunchManager[]>>;
  resolveChannels: (restaurantId: string, type: NotificationType) => Promise<{ email: boolean; push: boolean }>;
  sendPush: (
    userIds: string[],
    restaurantId: string,
    payload: { title: string; body: string; url: string; tag: string },
  ) => Promise<{
    sent: number;
    skipped: number;
    failed?: number;
    lookupFailed?: boolean;
    notConfigured?: boolean;
  }>;
  sendEmail: (to: string, subject: string, html: string) => Promise<EmailSendResult>;
  now: () => number;
  sleep?: (ms: number) => Promise<void>;
  log?: (line: string) => void;
  logError?: (line: string) => void;
  appUrl: string;
}

export interface PunchReminderResult {
  candidates: number;
  /** Ledger rows taken in mode `on`. */
  claimed: number;
  /** Ledger rows written in mode `record`. */
  recorded: number;
  sent: number;
  noChannel: number;
  failed: number;
  held: number;
  deferred: number;
  error?: string;
}

interface Run {
  deps: PunchReminderDeps;
  result: PunchReminderResult;
  startedAt: number;
  channels: Map<string, Promise<{ email: boolean; push: boolean }>>;
  logError: (line: string) => void;
}

interface Targets {
  userIds: string[];
  emails: Array<{ userId: string | null; email: string }>;
}

/** Read all the pages first. The storm guard counts over the full run. */
async function fetchAllCandidates(run: Run): Promise<PunchCandidateRow[] | null> {
  const nowIso = new Date(run.startedAt).toISOString();
  const rows: PunchCandidateRow[] = [];
  let after: PunchCandidateCursor | null = null;

  for (let page = 0; page < MAX_CANDIDATE_PAGES; page++) {
    const { data, error } = await run.deps.fetchCandidates(nowIso, CANDIDATE_LIMIT, after);
    if (error) {
      run.result.error = truncateError(error.message);
      run.logError(`punch-reminders: candidate read failed: ${run.result.error}`);
      return null;
    }
    rows.push(...(data ?? []));
    if (!data || data.length < CANDIDATE_LIMIT) return rows;
    const last = data[data.length - 1];
    after = { due_at: last.due_at, shift_id: last.shift_id, kind: last.kind };
  }
  run.logError(`punch-reminders: page limit reached at ${rows.length} candidates`);
  return rows;
}

function stormRestaurants(rows: PunchCandidateRow[]): Set<string> {
  const counts = new Map<string, number>();
  for (const row of rows) counts.set(row.restaurant_id, (counts.get(row.restaurant_id) ?? 0) + 1);
  return new Set([...counts].filter(([, count]) => count > STORM_LIMIT).map(([id]) => id));
}

/** The reminder for the employee goes to the employee. */
function employeeTargets(row: PunchCandidateRow): Targets {
  return {
    userIds: row.employee_user_id ? [row.employee_user_id] : [],
    emails: row.employee_email ? [{ userId: row.employee_user_id, email: row.employee_email }] : [],
  };
}

/** Returns null when the manager read fails. The caller then does not claim. */
async function readTargets(run: Run, row: PunchCandidateRow): Promise<Targets | null> {
  if (row.kind !== 'clock_in_manager') return employeeTargets(row);
  const { data, error } = await run.deps.fetchManagers(row.restaurant_id, row.employee_id);
  if (error) {
    run.logError(
      `punch-reminders: manager read failed for shift ${row.shift_id}: ${truncateError(error.message)}`,
    );
    return null;
  }
  const managers = data ?? [];
  return {
    userIds: managers.map((m) => m.user_id),
    emails: managers.flatMap((m) => (m.email ? [{ userId: m.user_id, email: m.email }] : [])),
  };
}

function channelsFor(run: Run, row: PunchCandidateRow): Promise<{ email: boolean; push: boolean }> {
  const type = PUNCH_REMINDER_TYPE[row.kind];
  const key = `${row.restaurant_id}:${type}`;
  let decision = run.channels.get(key);
  if (!decision) {
    decision = run.deps.resolveChannels(row.restaurant_id, type);
    run.channels.set(key, decision);
  }
  return decision;
}

/** Sends on each open channel. One channel that works gives `sent`. */
async function send(run: Run, row: PunchCandidateRow, targets: Targets): Promise<PunchOutcome> {
  const { deps } = run;
  const channels = await channelsFor(run, row);
  const content = buildPunchReminder(
    {
      kind: row.kind,
      shiftId: row.shift_id,
      restaurantId: row.restaurant_id,
      employeeName: row.employee_name,
      restaurantName: row.restaurant_name,
      startTime: row.start_time,
      endTime: row.end_time,
      timezone: row.timezone,
      hasOldOpenPunch: row.has_old_open_punch,
      minutesLate: Math.max(0, Math.floor((deps.now() - Date.parse(row.start_time)) / 60_000)),
    },
    deps.appUrl,
  );

  let delivered = false;
  let errored = false;

  if (channels.push && targets.userIds.length > 0) {
    try {
      const push = await deps.sendPush(targets.userIds, row.restaurant_id, content.push);
      delivered = push.sent > 0;
      // These failures do not throw. A user with no device is not a failure.
      if (push.failed || push.lookupFailed || push.notConfigured) {
        errored = true;
        run.logError(`punch-reminders: push failed for shift ${row.shift_id}`);
      }
    } catch {
      // The error text can contain personal data, so it does not go to the log.
      errored = true;
      run.logError(`punch-reminders: push failed for shift ${row.shift_id}`);
    }
  }

  if (channels.email && targets.emails.length > 0) {
    const results = await sendPaced(
      targets.emails,
      (to) => deps.sendEmail(to.email, content.email.subject, content.email.html),
      {
        sleep: deps.sleep,
        now: deps.now,
        budgetMs: Math.max(RUN_BUDGET_MS - (deps.now() - run.startedAt), MIN_EMAIL_BUDGET_MS),
        label: 'punch-reminders',
      },
    );
    for (const sendResult of results) {
      if (sendResult.ok) {
        delivered = true;
      } else {
        // HTTP 400 or 422: Resend rejects the address. That is no channel,
        // not a fault of the system. All other statuses are failures.
        if (sendResult.status !== 400 && sendResult.status !== 422) errored = true;
        run.logError(
          `punch-reminders: email failed for shift ${row.shift_id} user ${sendResult.recipient.userId}: HTTP ${sendResult.status}`,
        );
      }
    }
  }

  if (delivered) return 'sent';
  return errored ? 'failed' : 'no_channel';
}

const OUTCOME_COUNTER = {
  sent: 'sent',
  no_channel: 'noChannel',
  failed: 'failed',
  held: 'held',
} as const;

async function finish(run: Run, id: string, outcome: PunchOutcome): Promise<void> {
  run.result[OUTCOME_COUNTER[outcome]]++;
  const { data, error } = await run.deps.finish(id, outcome);
  if (error || !data) {
    const reason = error ? truncateError(error.message) : 'no row changed';
    run.logError(`punch-reminders: finish failed for row ${id} (${outcome}): ${reason}`);
  }
}

/** Returns the claim only when the worker must send or hold. */
async function claimCandidate(run: Run, row: PunchCandidateRow): Promise<PunchClaim | null> {
  const { data: claim, error } = await run.deps.claim(
    new Date(run.deps.now()).toISOString(),
    row.shift_id,
    row.employee_id,
    row.kind,
  );
  if (error) {
    run.result.failed++;
    run.logError(`punch-reminders: claim failed for shift ${row.shift_id}: ${truncateError(error.message)}`);
    return null;
  }
  if (!claim) return null;
  if (claim.mode !== 'on') {
    run.result.recorded++;
    return null;
  }
  run.result.claimed++;
  return claim;
}

/** A held candidate gets a ledger row and no message, so it needs no targets. */
async function holdCandidate(run: Run, row: PunchCandidateRow): Promise<void> {
  const claim = await claimCandidate(run, row);
  if (claim) await finish(run, claim.id, 'held');
}

async function processCandidate(run: Run, row: PunchCandidateRow): Promise<void> {
  const targets = await readTargets(run, row);
  if (!targets) {
    run.result.failed++;
    return;
  }

  const claim = await claimCandidate(run, row);
  if (!claim) return;
  const { id, mode, ...checked } = claim;
  // The shift or the employee can change after the candidate read.
  const fresh: PunchCandidateRow = { ...row, ...checked, mode };
  const freshTargets = row.kind === 'clock_in_manager' ? targets : employeeTargets(fresh);

  let outcome: PunchOutcome;
  try {
    outcome = await send(run, fresh, freshTargets);
  } catch (err) {
    outcome = 'failed';
    run.logError(`punch-reminders: send failed for row ${id}: ${errorName(err)}`);
  }
  await finish(run, id, outcome);
}

const errorName = (err: unknown): string => (err instanceof Error ? err.name : 'unknown error');

export async function runPunchReminders(deps: PunchReminderDeps): Promise<PunchReminderResult> {
  const log = deps.log ?? console.log;
  const run: Run = {
    deps,
    result: {
      candidates: 0, claimed: 0, recorded: 0, sent: 0, noChannel: 0, failed: 0, held: 0, deferred: 0,
    },
    startedAt: deps.now(),
    channels: new Map(),
    logError: deps.logError ?? console.error,
  };

  const rows = await fetchAllCandidates(run);
  if (!rows) return run.result;
  run.result.candidates = rows.length;

  // Held candidates go first. If the run budget stops a storm part way, the
  // next run can count 20 or fewer and send the rest.
  const storm = stormRestaurants(rows);
  const isHeld = (row: PunchCandidateRow) => storm.has(row.restaurant_id);
  const ordered = [...rows.filter(isHeld), ...rows.filter((row) => !isHeld(row))];

  for (const [index, row] of ordered.entries()) {
    if (deps.now() - run.startedAt >= RUN_BUDGET_MS) {
      run.result.deferred = ordered.length - index;
      break;
    }
    try {
      if (isHeld(row)) {
        await holdCandidate(run, row);
      } else {
        await processCandidate(run, row);
      }
    } catch (err) {
      run.result.failed++;
      run.logError(`punch-reminders: candidate failed for shift ${row.shift_id}: ${errorName(err)}`);
    }
  }

  log(`punch-reminders: ${JSON.stringify(run.result)}`);
  return run.result;
}
