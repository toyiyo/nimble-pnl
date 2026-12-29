import { describe, it, expect, vi } from 'vitest';
import {
  runPunchReminders,
  CANDIDATE_LIMIT,
  MAX_CANDIDATE_PAGES,
  RUN_BUDGET_MS,
  STORM_LIMIT,
  type PunchCandidateCursor,
  type PunchCandidateRow,
  type PunchReminderDeps,
  type PunchReminderMode,
} from '../../supabase/functions/_shared/punchRemindersHandler';

const NOW_MS = Date.parse('2026-07-15T15:17:30Z');
const NAME = 'Maria Lopez';

function candidate(over: Partial<PunchCandidateRow> = {}): PunchCandidateRow {
  return {
    shift_id: 'shift-1',
    restaurant_id: 'rest-1',
    restaurant_name: 'Blue Fig',
    employee_id: 'emp-1',
    employee_name: NAME,
    employee_user_id: 'user-emp',
    employee_email: 'maria@example.com',
    kind: 'clock_in_employee',
    due_at: '2026-07-15T15:05:00Z',
    start_time: '2026-07-15T15:00:00Z',
    end_time: '2026-07-15T23:00:00Z',
    timezone: 'America/Chicago',
    has_old_open_punch: false,
    mode: 'on',
    ...over,
  };
}

const many = (n: number, over: Partial<PunchCandidateRow> = {}): PunchCandidateRow[] =>
  Array.from({ length: n }, (_, i) => candidate({ ...over, shift_id: `${over.restaurant_id ?? 'rest-1'}-shift-${i}` }));

interface Opts {
  candidates?: PunchCandidateRow[];
  pages?: Array<PunchCandidateRow[] | 'error'>;
  /** A string, so a test can give a mode that the types do not permit. */
  claimMode?: string | null;
  claimError?: string;
  /** The data that the claim checked, when it is not the same as the candidate. */
  claimData?: Partial<PunchCandidateRow>;
  channels?: { email: boolean; push: boolean };
  managers?: Array<{ user_id: string; email: string | null }>;
  managersError?: string;
  pushSent?: number;
  pushFailure?: { failed?: number; lookupFailed?: boolean; notConfigured?: boolean };
  pushThrows?: (shiftId: string) => boolean;
  emailStatus?: number;
  resolveThrows?: boolean;
  finishResult?: boolean;
}

function makeEnv(opts: Opts = {}) {
  const calls: string[] = [];
  const logs: string[] = [];
  const pushCalls: Array<{ userIds: string[]; restaurantId: string; body: string; tag: string }> = [];
  const emailCalls: Array<{ to: string; subject: string }> = [];
  const cursors: Array<PunchCandidateCursor | null> = [];
  const clock = { ms: NOW_MS };
  const pages = opts.pages ? [...opts.pages] : [opts.candidates ?? [candidate()]];

  const deps: PunchReminderDeps = {
    fetchCandidates: vi.fn(async (_nowIso, _limit, after) => {
      cursors.push(after);
      const page = pages.shift() ?? [];
      if (page === 'error') return { data: null, error: { message: 'db down' } };
      return { data: page, error: null };
    }),
    claim: vi.fn(async (_nowIso, shiftId) => {
      calls.push(`claim:${shiftId}`);
      if (opts.claimError) return { data: null, error: { message: opts.claimError } };
      const mode = opts.claimMode === undefined ? 'on' : opts.claimMode;
      if (!mode) return { data: null, error: null };
      const row = (opts.candidates ?? [candidate()]).find((c) => c.shift_id === shiftId) ?? candidate();
      const {
        restaurant_name, employee_name, employee_user_id, employee_email,
        start_time, end_time, timezone, has_old_open_punch,
      } = { ...row, ...opts.claimData };
      return {
        data: {
          id: `row-${shiftId}`, mode: mode as PunchReminderMode,
          restaurant_name, employee_name, employee_user_id, employee_email,
          start_time, end_time, timezone, has_old_open_punch,
        },
        error: null,
      };
    }),
    finish: vi.fn(async (id, outcome) => {
      calls.push(`finish:${id}:${outcome}`);
      return { data: opts.finishResult ?? true, error: null };
    }),
    fetchManagers: vi.fn(async () => {
      calls.push('managers');
      if (opts.managersError) return { data: null, error: { message: opts.managersError } };
      return { data: opts.managers ?? [{ user_id: 'user-mgr', email: 'mgr@example.com' }], error: null };
    }),
    resolveChannels: vi.fn(async (_restaurantId, type) => {
      calls.push(`channels:${type}`);
      if (opts.resolveThrows) throw new Error('channel read failed');
      return opts.channels ?? { email: true, push: true };
    }),
    sendPush: vi.fn(async (userIds, restaurantId, payload) => {
      calls.push('push');
      if (opts.pushThrows?.(payload.tag)) throw new Error(`push down for ${NAME} maria@example.com`);
      pushCalls.push({ userIds, restaurantId, body: payload.body, tag: payload.tag });
      return { sent: opts.pushSent ?? userIds.length, skipped: 0, ...opts.pushFailure };
    }),
    sendEmail: vi.fn(async (to, subject) => {
      calls.push('email');
      emailCalls.push({ to, subject });
      const status = opts.emailStatus ?? 200;
      return status === 200 ? { ok: true, status } : { ok: false, status, error: `bad address ${to} ${NAME}` };
    }),
    now: () => clock.ms,
    sleep: async () => {},
    log: (line) => logs.push(line),
    logError: (line) => logs.push(line),
    appUrl: 'https://app.easyshifthq.com',
  };
  return { deps, calls, logs, pushCalls, emailCalls, cursors, clock };
}

describe('runPunchReminders: order of one candidate', () => {
  it('claims, then sends, then finishes', async () => {
    const env = makeEnv();
    const result = await runPunchReminders(env.deps);
    expect(env.calls).toEqual([
      'claim:shift-1',
      'channels:late_clock_in',
      'push',
      'email',
      'finish:row-shift-1:sent',
    ]);
    expect(result).toEqual({
      candidates: 1, claimed: 1, recorded: 0, sent: 1, noChannel: 0, failed: 0, held: 0, deferred: 0,
    });
    expect(env.pushCalls[0]).toMatchObject({
      userIds: ['user-emp'],
      restaurantId: 'rest-1',
      tag: 'punch-clock_in_employee-shift-1',
    });
    expect(env.emailCalls[0].to).toBe('maria@example.com');
  });

  it('claims with the current time and the candidate key', async () => {
    const env = makeEnv();
    await runPunchReminders(env.deps);
    expect(env.deps.claim).toHaveBeenCalledWith(
      new Date(NOW_MS).toISOString(), 'shift-1', 'emp-1', 'clock_in_employee',
    );
  });

  it('sends nothing when the claim gives no row', async () => {
    const env = makeEnv({ claimMode: null });
    const result = await runPunchReminders(env.deps);
    expect(env.calls).toEqual(['claim:shift-1']);
    expect(result).toMatchObject({ claimed: 0, sent: 0, recorded: 0 });
  });

  it.each(['record', 'off', 'ON'])('stops after the claim in mode %s, also when the candidate says on', async (claimMode) => {
    const env = makeEnv({ claimMode });
    const result = await runPunchReminders(env.deps);
    expect(env.calls).toEqual(['claim:shift-1']);
    expect(result).toMatchObject({ claimed: 0, recorded: 1, sent: 0 });
  });

  it('reads the managers before the claim and uses the missed_clock_out type for clock-out', async () => {
    const env = makeEnv({
      candidates: [
        candidate({ kind: 'clock_in_manager' }),
        candidate({ shift_id: 'shift-2', kind: 'clock_out_employee' }),
      ],
    });
    await runPunchReminders(env.deps);
    expect(env.calls.slice(0, 3)).toEqual(['managers', 'claim:shift-1', 'channels:late_clock_in']);
    expect(env.calls).toContain('channels:missed_clock_out');
    expect(env.pushCalls[0].userIds).toEqual(['user-mgr']);
    expect(env.emailCalls[0].to).toBe('mgr@example.com');
    // 17 min 30 s after the start gives 17.
    expect(env.pushCalls[0].body).toContain('17 minutes ago');
  });

  it('never gives a negative number of minutes', async () => {
    const env = makeEnv({
      candidates: [candidate({ kind: 'clock_in_manager', start_time: '2026-07-15T16:00:00Z' })],
    });
    await runPunchReminders(env.deps);
    expect(env.pushCalls[0].body).toContain('0 minutes ago');
  });

  it('reads the channels one time for each restaurant and type', async () => {
    const env = makeEnv({ candidates: many(3) });
    await runPunchReminders(env.deps);
    expect(env.deps.resolveChannels).toHaveBeenCalledTimes(1);
  });
});

describe('runPunchReminders: outcomes', () => {
  it.each([
    ['no login and no email', { candidates: [candidate({ employee_user_id: null, employee_email: null })] }],
    ['both channels off', { channels: { email: false, push: false } }],
    ['no device and no email', { candidates: [candidate({ employee_email: null })], pushSent: 0 }],
    ['no manager', { candidates: [candidate({ kind: 'clock_in_manager' })], managers: [] }],
  ] as Array<[string, Opts]>)('%s gives no_channel', async (_label, opts) => {
    const env = makeEnv(opts);
    const result = await runPunchReminders(env.deps);
    expect(env.calls).toContain('finish:row-shift-1:no_channel');
    expect(env.calls).not.toContain('email');
    expect(result).toMatchObject({ claimed: 1, noChannel: 1, sent: 0, failed: 0 });
  });

  it('gives sent when the push throws and the email succeeds', async () => {
    const env = makeEnv({ pushThrows: () => true });
    const result = await runPunchReminders(env.deps);
    expect(env.calls).toContain('finish:row-shift-1:sent');
    expect(result).toMatchObject({ sent: 1, failed: 0 });
  });

  it('gives failed when the push throws and the email fails', async () => {
    const env = makeEnv({ pushThrows: () => true, emailStatus: 422 });
    const result = await runPunchReminders(env.deps);
    expect(env.calls).toContain('finish:row-shift-1:failed');
    expect(result).toMatchObject({ sent: 0, failed: 1 });
  });

  it('gives failed when the channel read throws after the claim', async () => {
    const env = makeEnv({ resolveThrows: true });
    const result = await runPunchReminders(env.deps);
    expect(env.calls).toContain('finish:row-shift-1:failed');
    expect(result.failed).toBe(1);
  });

  it('logs a finish that changes no row', async () => {
    const env = makeEnv({ finishResult: false });
    await runPunchReminders(env.deps);
    expect(env.logs.join('\n')).toContain('finish failed');
  });
});

describe('runPunchReminders: push failures that do not throw', () => {
  const pushOnly = { email: false, push: true };

  it.each([
    ['a refused send', { failed: 1 }],
    ['a failed subscription read', { lookupFailed: true }],
    ['missing VAPID keys', { notConfigured: true }],
  ] as Array<[string, NonNullable<Opts['pushFailure']>]>)('%s gives failed', async (_label, pushFailure) => {
    const env = makeEnv({ channels: pushOnly, pushSent: 0, pushFailure });
    const result = await runPunchReminders(env.deps);
    expect(env.calls).toContain('finish:row-shift-1:failed');
    expect(result).toMatchObject({ failed: 1, noChannel: 0 });
  });

  it('gives sent when the push fails and the email succeeds', async () => {
    const env = makeEnv({ pushSent: 0, pushFailure: { failed: 1 } });
    await runPunchReminders(env.deps);
    expect(env.calls).toContain('finish:row-shift-1:sent');
  });

  it('gives sent when one device accepts and one device fails', async () => {
    const env = makeEnv({ channels: pushOnly, pushSent: 1, pushFailure: { failed: 1 } });
    await runPunchReminders(env.deps);
    expect(env.calls).toContain('finish:row-shift-1:sent');
  });
});

describe('runPunchReminders: email rejection', () => {
  const emailOnly = { email: true, push: false };

  it.each([400, 422])('HTTP %i (bad address) gives no_channel', async (emailStatus) => {
    const env = makeEnv({ channels: emailOnly, emailStatus });
    const result = await runPunchReminders(env.deps);
    expect(env.calls).toContain('finish:row-shift-1:no_channel');
    expect(result).toMatchObject({ noChannel: 1, failed: 0 });
    expect(env.logs.join('\n')).toContain(`HTTP ${emailStatus}`);
  });

  it.each([0, 401, 403, 429, 500])('HTTP %i gives failed', async (emailStatus) => {
    const env = makeEnv({ channels: emailOnly, emailStatus });
    const result = await runPunchReminders(env.deps);
    expect(env.calls).toContain('finish:row-shift-1:failed');
    expect(result).toMatchObject({ noChannel: 0, failed: 1 });
  });
});

describe('runPunchReminders: errors before the claim', () => {
  it('does not claim when the manager read fails, and continues', async () => {
    const env = makeEnv({
      candidates: [candidate({ kind: 'clock_in_manager' }), candidate({ shift_id: 'shift-2' })],
      managersError: 'db down',
    });
    const result = await runPunchReminders(env.deps);
    expect(env.calls).not.toContain('claim:shift-1');
    expect(env.calls).toContain('finish:row-shift-2:sent');
    expect(result).toMatchObject({ failed: 1, sent: 1 });
  });

  it('counts a claim error and sends nothing', async () => {
    const env = makeEnv({ claimError: 'db down' });
    const result = await runPunchReminders(env.deps);
    expect(env.calls).toEqual(['claim:shift-1']);
    expect(result).toMatchObject({ claimed: 0, failed: 1 });
  });

  it('continues when one candidate throws', async () => {
    const env = makeEnv({ candidates: [candidate(), candidate({ shift_id: 'shift-2' })] });
    const claim = env.deps.claim;
    env.deps.claim = vi.fn(async (...args: Parameters<PunchReminderDeps['claim']>) => {
      if (args[1] === 'shift-1') throw new Error('network');
      return claim(...args);
    });
    const result = await runPunchReminders(env.deps);
    expect(env.calls).toContain('finish:row-shift-2:sent');
    expect(result).toMatchObject({ failed: 1, sent: 1 });
  });

  it.each([
    ['the first page', ['error'] as Opts['pages']],
    ['a later page', [many(CANDIDATE_LIMIT), 'error'] as Opts['pages']],
  ])('sends nothing and reports the error when %s fails', async (_label, pages) => {
    const env = makeEnv({ pages });
    const result = await runPunchReminders(env.deps);
    expect(env.calls).toEqual([]);
    expect(result.error).toBe('db down');
  });
});

describe('runPunchReminders: storm guard', () => {
  it('holds 21 candidates of one restaurant and still sends for a second restaurant', async () => {
    const env = makeEnv({
      candidates: [candidate({ restaurant_id: 'rest-2', shift_id: 'other' }), ...many(STORM_LIMIT + 1)],
    });
    const result = await runPunchReminders(env.deps);
    expect(result).toMatchObject({ candidates: 22, claimed: 22, held: 21, sent: 1 });
    expect(env.pushCalls).toHaveLength(1);
    expect(env.pushCalls[0].restaurantId).toBe('rest-2');
    expect(env.emailCalls).toHaveLength(1);
    expect(env.calls.filter((c) => c.endsWith(':held'))).toHaveLength(21);
    // The held rows come first, so the run budget cannot leave a part of them.
    expect(env.calls[0]).toBe('claim:rest-1-shift-0');
  });

  it('does not hold 20 candidates', async () => {
    const env = makeEnv({ candidates: many(STORM_LIMIT) });
    const result = await runPunchReminders(env.deps);
    expect(result).toMatchObject({ held: 0, sent: 20 });
  });

  it('counts over all the pages, not one page', async () => {
    const page1 = [...many(CANDIDATE_LIMIT - 11, { restaurant_id: 'rest-2' }), ...many(11)];
    const page2 = many(10, { restaurant_id: 'rest-1' }).map((c) => ({ ...c, shift_id: `${c.shift_id}-b` }));
    const env = makeEnv({ pages: [page1, page2] });
    const result = await runPunchReminders(env.deps);
    // rest-2 has CANDIDATE_LIMIT - 11 rows. rest-1 has 11 + 10 rows.
    expect(result.held).toBe(CANDIDATE_LIMIT - 11 + 21);
    expect(env.pushCalls).toHaveLength(0);
    const last = page1[page1.length - 1];
    expect(env.cursors).toEqual([null, { due_at: last.due_at, shift_id: last.shift_id, kind: last.kind }]);
  });

  it('records, and does not hold, a candidate in record mode', async () => {
    const env = makeEnv({ candidates: many(STORM_LIMIT + 1), claimMode: 'record' });
    const result = await runPunchReminders(env.deps);
    expect(result).toMatchObject({ recorded: 21, held: 0 });
    expect(env.deps.finish).not.toHaveBeenCalled();
  });
});

describe('runPunchReminders: budget and logs', () => {
  it('defers the rest when the run budget is used up, with no claim', async () => {
    const env = makeEnv({ candidates: many(3) });
    const sendPush = env.deps.sendPush;
    env.deps.sendPush = vi.fn(async (...args: Parameters<PunchReminderDeps['sendPush']>) => {
      env.clock.ms += RUN_BUDGET_MS;
      return sendPush(...args);
    });
    const result = await runPunchReminders(env.deps);
    expect(result).toMatchObject({ claimed: 1, deferred: 2 });
    expect(env.deps.claim).toHaveBeenCalledTimes(1);
  });

  it('stops at 10 full pages and logs it', async () => {
    const pages = Array.from({ length: MAX_CANDIDATE_PAGES + 1 }, () => many(CANDIDATE_LIMIT));
    const env = makeEnv({ pages, claimMode: null });
    const result = await runPunchReminders(env.deps);
    expect(env.deps.fetchCandidates).toHaveBeenCalledTimes(10);
    expect(result.candidates).toBe(10 * CANDIDATE_LIMIT);
    expect(env.logs).toContain(`punch-reminders: page limit reached at ${10 * CANDIDATE_LIMIT} candidates`);
  });

  it('gives a claimed row 15 seconds for email after the run budget, then starts no email', async () => {
    const env = makeEnv({
      candidates: [candidate({ kind: 'clock_in_manager' })],
      managers: Array.from({ length: 5 }, (_, i) => ({ user_id: `mgr-${i}`, email: `mgr-${i}@example.com` })),
    });
    const { sendPush, sendEmail } = env.deps;
    env.deps.sendPush = vi.fn(async (...args: Parameters<PunchReminderDeps['sendPush']>) => {
      env.clock.ms += RUN_BUDGET_MS;
      return sendPush(...args);
    });
    env.deps.sendEmail = vi.fn(async (...args: Parameters<PunchReminderDeps['sendEmail']>) => {
      env.clock.ms += 5_000;
      return sendEmail(...args);
    });
    await runPunchReminders(env.deps);
    // The emails start at 0, 5 and 10 seconds. At 15 seconds no time remains.
    expect(env.emailCalls.map((c) => c.to)).toEqual(['mgr-0@example.com', 'mgr-1@example.com', 'mgr-2@example.com']);
  });

  it('logs no name and no email address', async () => {
    const env = makeEnv({
      candidates: [candidate(), candidate({ shift_id: 'shift-2', kind: 'clock_in_manager' })],
      pushThrows: () => true,
      emailStatus: 422,
    });
    await runPunchReminders(env.deps);
    const text = env.logs.join('\n');
    expect(env.logs.length).toBeGreaterThan(0);
    expect(text).not.toContain('Maria');
    expect(text).not.toContain('@');
  });
});

describe('runPunchReminders: data of the claim', () => {
  const claimData: Partial<PunchCandidateRow> = {
    employee_name: 'Ana Ruiz',
    employee_user_id: 'user-new',
    employee_email: 'ana@example.com',
    start_time: '2026-07-15T14:00:00Z',
  };

  it('writes the message from the claim result, not from the candidate', async () => {
    const env = makeEnv({ claimData });
    await runPunchReminders(env.deps);
    expect(env.pushCalls[0].userIds).toEqual(['user-new']);
    expect(env.emailCalls[0].to).toBe('ana@example.com');
    // 14:00Z is 9:00 in Chicago.
    expect(env.pushCalls[0].body).toContain('9:00');
    expect(env.pushCalls[0].body).not.toContain('10:00');
  });

  it('keeps the managers as the targets of a manager reminder', async () => {
    const env = makeEnv({ candidates: [candidate({ kind: 'clock_in_manager' })], claimData });
    await runPunchReminders(env.deps);
    expect(env.pushCalls[0].userIds).toEqual(['user-mgr']);
    expect(env.emailCalls[0].subject).toContain('Ana');
  });
});
