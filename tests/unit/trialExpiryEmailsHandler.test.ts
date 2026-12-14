import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  runTrialExpiryEmails,
  isDefiniteResendRejection,
  type TrialEmailRow,
  type TrialEmailDeps,
  type SendEmailFn,
  type ClaimFn,
  type ClaimKey,
  type MarkSentFn,
  type ReleaseFn,
  type TelemetryFn,
} from '../../supabase/functions/_shared/trialExpiryEmailsHandler';
import { verifyUnsubscribe } from '../../supabase/functions/_shared/unsubscribeToken';

const SECRET = 'unit-secret';
const APP_URL = 'https://app.example.com';
const FROM = 'Test <test@example.com>';

function row(over: Partial<TrialEmailRow> = {}): TrialEmailRow {
  return {
    restaurant_id: 'r-1',
    user_id: 'u-1',
    email: 'op@example.com',
    full_name: 'Operator One',
    trial_day: 7,
    activated: false,
    email_type: 'halfway',
    ...over,
  };
}

interface SendCall {
  to: string;
  subject: string;
  html: string;
  text: string;
}

interface LedgerRow {
  id: string;
  restaurant_id: string;
  user_id: string;
  email_type: string;
  variant: string;
  trial_day_at_send: number;
  resend_message_id: string | null;
}

// In-memory stand-in for trial_emails_sent. The UNIQUE key is
// (restaurant_id, user_id, email_type), as in the migration.
function makeLedger() {
  const rows = new Map<string, LedgerRow>();
  const keyOf = (k: ClaimKey) => `${k.restaurant_id}|${k.user_id}|${k.email_type}`;
  const findById = (id: string) => [...rows.entries()].find(([, r]) => r.id === id);
  let nextId = 0;

  const claim: ClaimFn = async (row) => {
    const key = keyOf(row);
    if (rows.has(key)) return { id: null, error: null };
    const id = `claim-${++nextId}`;
    rows.set(key, { ...row, id, resend_message_id: null });
    return { id, error: null };
  };

  const markSent: MarkSentFn = async (claimId, messageId) => {
    const hit = findById(claimId);
    if (hit) hit[1].resend_message_id = messageId;
    return { error: null };
  };

  const release: ReleaseFn = async (claimId) => {
    const hit = findById(claimId);
    if (hit && hit[1].resend_message_id === null) rows.delete(hit[0]);
    return { error: null };
  };

  return { rows, claim, markSent, release };
}

function makeDeps(opts: {
  candidates?: TrialEmailRow[];
  sendImpl?: SendEmailFn;
  claimImpl?: ClaimFn;
  markSentImpl?: MarkSentFn;
  releaseImpl?: ReleaseFn;
  telemetryImpl?: TelemetryFn;
  ledger?: ReturnType<typeof makeLedger>;
} = {}) {
  const sendCalls: SendCall[] = [];
  const telemetry: Array<{ event: string; props: Record<string, unknown> }> = [];
  const ledger = opts.ledger ?? makeLedger();

  const fetchCandidates = vi
    .fn()
    .mockResolvedValue({ data: opts.candidates ?? [], error: null });

  const send: SendEmailFn = opts.sendImpl ?? (async (msg) => {
    sendCalls.push({ to: msg.to, subject: msg.subject, html: msg.html, text: msg.text });
    return { id: `resend-${sendCalls.length}`, error: null };
  });

  const capture: TelemetryFn = opts.telemetryImpl ?? (async (input) => {
    telemetry.push({ event: input.event, props: input.properties ?? {} });
  });

  const deps: TrialEmailDeps = {
    fetchCandidates,
    send,
    claim: opts.claimImpl ?? ledger.claim,
    markSent: opts.markSentImpl ?? ledger.markSent,
    release: opts.releaseImpl ?? ledger.release,
    capture,
    fromEmail: FROM,
    appUrl: APP_URL,
    unsubscribeSecret: SECRET,
  };

  const ledgerRows = () => [...ledger.rows.values()];

  return { deps, sendCalls, ledger, ledgerRows, telemetry, fetchCandidates };
}

describe('runTrialExpiryEmails', () => {
  let env: ReturnType<typeof makeDeps>;

  beforeEach(() => {
    env = makeDeps();
  });

  it('returns count=0 with no candidates', async () => {
    const { deps } = env;
    const out = await runTrialExpiryEmails(deps);
    expect(out.count).toBe(0);
    expect(out.results).toEqual([]);
  });

  it('uses activated variant when row.activated=true', async () => {
    env = makeDeps({ candidates: [row({ activated: true, email_type: 'halfway' })] });
    const out = await runTrialExpiryEmails(env.deps);
    expect(out.results[0].variant).toBe('activated');
    expect(env.ledgerRows()[0].variant).toBe('activated');
  });

  it('uses not_activated variant when row.activated=false', async () => {
    env = makeDeps({ candidates: [row({ activated: false, email_type: '3_days' })] });
    const out = await runTrialExpiryEmails(env.deps);
    expect(out.results[0].variant).toBe('not_activated');
    expect(env.ledgerRows()[0].variant).toBe('not_activated');
  });

  it('sends to row.email with rendered subject/html/text', async () => {
    env = makeDeps({ candidates: [row({ email: 'recipient@op.com' })] });
    await runTrialExpiryEmails(env.deps);
    expect(env.sendCalls).toHaveLength(1);
    expect(env.sendCalls[0].to).toBe('recipient@op.com');
    expect(env.sendCalls[0].subject.length).toBeGreaterThan(0);
    expect(env.sendCalls[0].html).toContain('<');
    expect(env.sendCalls[0].text).not.toMatch(/<[^>]+>/);
  });

  it('records the sent email with resend_message_id and trial_day_at_send', async () => {
    env = makeDeps({ candidates: [row({ trial_day: 11, email_type: '3_days' })] });
    await runTrialExpiryEmails(env.deps);
    expect(env.ledgerRows()).toHaveLength(1);
    expect(env.ledgerRows()[0]).toMatchObject({
      restaurant_id: 'r-1',
      user_id: 'u-1',
      email_type: '3_days',
      trial_day_at_send: 11,
      resend_message_id: 'resend-1',
    });
  });

  it('captures trial_email_sent telemetry per send', async () => {
    env = makeDeps({ candidates: [row({ activated: true, email_type: 'tomorrow' })] });
    await runTrialExpiryEmails(env.deps);
    expect(env.telemetry).toHaveLength(1);
    expect(env.telemetry[0].event).toBe('trial_email_sent');
    expect(env.telemetry[0].props).toMatchObject({
      email_type: 'tomorrow',
      variant: 'activated',
      restaurant_id: 'r-1',
    });
  });

  it('embeds an unsubscribe URL with a verifiable HMAC token', async () => {
    env = makeDeps({ candidates: [row({ user_id: 'u-99' })] });
    await runTrialExpiryEmails(env.deps);
    const html = env.sendCalls[0].html;
    const m = html.match(/unsubscribe\?token=([^&]+)&amp;list=trial_lifecycle/);
    expect(m).not.toBeNull();
    const verified = await verifyUnsubscribe(decodeURIComponent(m![1]), SECRET);
    expect(verified).toEqual({ user_id: 'u-99', list: 'trial_lifecycle' });
  });

  it('marks the row as error and releases the claim when send fails', async () => {
    const failingSend: SendEmailFn = async () => ({
      id: null,
      error: { message: 'resend down', definite: true },
    });
    env = makeDeps({ candidates: [row()], sendImpl: failingSend });
    const out = await runTrialExpiryEmails(env.deps);
    expect(out.results[0].status).toBe('error');
    expect(out.results[0].error).toMatch(/resend/i);
    expect(env.ledgerRows()).toHaveLength(0);
    expect(env.telemetry).toHaveLength(0);
  });

  it('continues processing siblings after one row fails', async () => {
    let n = 0;
    const sometimesFail: SendEmailFn = async (msg) => {
      n++;
      if (n === 1) return { id: null, error: { message: 'first failed', definite: true } };
      return { id: `ok-${n}`, error: null };
    };
    env = makeDeps({
      candidates: [row({ user_id: 'u-1' }), row({ user_id: 'u-2' })],
      sendImpl: sometimesFail,
    });
    const out = await runTrialExpiryEmails(env.deps);
    expect(out.count).toBe(2);
    expect(out.results[0].status).toBe('error');
    expect(out.results[1].status).toBe('sent');
    expect(env.ledgerRows()).toHaveLength(1);
    expect(env.ledgerRows()[0].user_id).toBe('u-2');
  });

  it('does not throw when telemetry capture rejects', async () => {
    const broken: TelemetryFn = async () => {
      throw new Error('posthog blew up');
    };
    env = makeDeps({ candidates: [row()], telemetryImpl: broken });
    const out = await runTrialExpiryEmails(env.deps);
    expect(out.results[0].status).toBe('sent');
  });

  it('returns count=0 and surfaces an error when fetchCandidates fails', async () => {
    const deps: TrialEmailDeps = {
      ...env.deps,
      fetchCandidates: async () => ({ data: null, error: { message: 'rpc broke' } }),
    };
    const out = await runTrialExpiryEmails(deps);
    expect(out.count).toBe(0);
    expect(out.error).toMatch(/rpc/);
  });

  it('reports sent with record_error when markSent fails, and keeps the claim', async () => {
    const failingMark: MarkSentFn = async () => ({ error: { message: 'update timed out' } });
    env = makeDeps({ candidates: [row()], markSentImpl: failingMark });
    const out = await runTrialExpiryEmails(env.deps);
    expect(out.results[0].status).toBe('sent');
    expect(out.results[0].record_error).toMatch(/timed out/);
    expect(env.telemetry).toHaveLength(1);
    // The claim row stays, so a second run on the same day sends nothing.
    const again = await runTrialExpiryEmails(env.deps);
    expect(again.results[0].status).toBe('skipped');
    expect(env.sendCalls).toHaveLength(1);
  });

  it('claims the row before it sends', async () => {
    const order: string[] = [];
    const ledger = makeLedger();
    env = makeDeps({
      candidates: [row()],
      ledger,
      claimImpl: async (r) => {
        order.push('claim');
        return ledger.claim(r);
      },
      sendImpl: async () => {
        order.push('send');
        return { id: 'resend-1', error: null };
      },
      markSentImpl: async (claimId, id) => {
        order.push('markSent');
        return ledger.markSent(claimId, id);
      },
    });
    await runTrialExpiryEmails(env.deps);
    expect(order).toEqual(['claim', 'send', 'markSent']);
  });

  it('skips the email when a different run owns the claim', async () => {
    env = makeDeps({ candidates: [row()] });
    await env.ledger.claim({
      restaurant_id: 'r-1',
      user_id: 'u-1',
      email_type: 'halfway',
      variant: 'not_activated',
      trial_day_at_send: 7,
    });
    const out = await runTrialExpiryEmails(env.deps);
    expect(out.count).toBe(1);
    expect(out.results[0].status).toBe('skipped');
    expect(env.sendCalls).toHaveLength(0);
    expect(env.telemetry).toHaveLength(0);
  });

  it('sends one email when two runs overlap on the same candidates', async () => {
    const ledger = makeLedger();
    const sends: string[] = [];
    const send: SendEmailFn = async (msg) => {
      sends.push(msg.to);
      // Let the other run go forward while this send waits on Resend.
      await new Promise((resolve) => setTimeout(resolve, 0));
      return { id: `resend-${sends.length}`, error: null };
    };
    const candidates = [row()];
    const runA = makeDeps({ candidates, ledger, sendImpl: send });
    const runB = makeDeps({ candidates, ledger, sendImpl: send });

    const [a, b] = await Promise.all([
      runTrialExpiryEmails(runA.deps),
      runTrialExpiryEmails(runB.deps),
    ]);

    expect(sends).toHaveLength(1);
    expect([a.results[0].status, b.results[0].status].sort()).toEqual(['sent', 'skipped']);
    expect(runA.ledgerRows()).toHaveLength(1);
    expect(runA.ledgerRows()[0].resend_message_id).toBe('resend-1');
  });

  it('does not send when the claim fails', async () => {
    const failingClaim: ClaimFn = async () => ({
      id: null,
      error: { message: 'connection reset' },
    });
    env = makeDeps({ candidates: [row()], claimImpl: failingClaim });
    const out = await runTrialExpiryEmails(env.deps);
    expect(out.results[0].status).toBe('error');
    expect(out.results[0].error).toMatch(/connection reset/);
    expect(env.sendCalls).toHaveLength(0);
    expect(env.telemetry).toHaveLength(0);
  });

  it('lets a later run send after a send failure released the claim', async () => {
    let attempts = 0;
    const flakySend: SendEmailFn = async () => {
      attempts++;
      if (attempts === 1) return { id: null, error: { message: 'invalid from', definite: true } };
      return { id: 'resend-ok', error: null };
    };
    env = makeDeps({ candidates: [row()], sendImpl: flakySend });
    const first = await runTrialExpiryEmails(env.deps);
    expect(first.results[0].status).toBe('error');
    expect(env.ledgerRows()).toHaveLength(0);

    const second = await runTrialExpiryEmails(env.deps);
    expect(second.results[0].status).toBe('sent');
    expect(env.ledgerRows()[0].resend_message_id).toBe('resend-ok');
  });

  it('keeps the claim when a send has no message id and no error', async () => {
    env = makeDeps({
      candidates: [row()],
      sendImpl: async () => ({ id: null, error: null }),
    });
    const out = await runTrialExpiryEmails(env.deps);
    expect(out.results[0].status).toBe('error');
    expect(out.results[0].error).toBe('unknown send error');
    expect(out.results[0].claim_kept).toBe(true);
    expect(env.ledgerRows()).toHaveLength(1);
  });

  it('keeps the claim when the send result is unknown (timeout, 5xx)', async () => {
    const release = vi.fn<ReleaseFn>(async () => ({ error: null }));
    env = makeDeps({
      candidates: [row()],
      sendImpl: async () => ({ id: null, error: { message: 'resend 503', definite: false } }),
      releaseImpl: release,
    });
    const out = await runTrialExpiryEmails(env.deps);
    expect(out.results[0].status).toBe('error');
    expect(out.results[0].claim_kept).toBe(true);
    expect(release).not.toHaveBeenCalled();
    // Resend can already have sent the email, so a second run must not send it.
    const again = await runTrialExpiryEmails(env.deps);
    expect(again.results[0].status).toBe('skipped');
  });

  it('releases the claim by its id', async () => {
    const release = vi.fn<ReleaseFn>(async () => ({ error: null }));
    env = makeDeps({
      candidates: [row()],
      sendImpl: async () => ({ id: null, error: { message: 'bad address', definite: true } }),
      releaseImpl: release,
    });
    await runTrialExpiryEmails(env.deps);
    // The mock release does not delete the row, so the claim id is still there.
    expect(release).toHaveBeenCalledWith(env.ledgerRows()[0].id);
  });

  it('reports error and continues when the claim throws', async () => {
    let n = 0;
    const throwOnce: ClaimFn = async (r) => {
      n++;
      if (n === 1) throw new Error('fetch failed');
      return env.ledger.claim(r);
    };
    env = makeDeps({
      candidates: [row({ user_id: 'u-1' }), row({ user_id: 'u-2' })],
      claimImpl: throwOnce,
    });
    const out = await runTrialExpiryEmails(env.deps);
    expect(out.results[0].status).toBe('error');
    expect(out.results[0].error).toMatch(/fetch failed/);
    expect(out.results[1].status).toBe('sent');
    expect(env.sendCalls).toHaveLength(1);
  });

  it('reports sent with record_error when markSent throws', async () => {
    env = makeDeps({
      candidates: [row()],
      markSentImpl: async () => {
        throw new Error('socket hang up');
      },
    });
    const out = await runTrialExpiryEmails(env.deps);
    expect(out.results[0].status).toBe('sent');
    expect(out.results[0].record_error).toMatch(/socket hang up/);
    expect(env.ledgerRows()).toHaveLength(1);
  });

  it('keeps the claim when the release throws', async () => {
    env = makeDeps({
      candidates: [row()],
      sendImpl: async () => ({ id: null, error: { message: 'bad address', definite: true } }),
      releaseImpl: async () => {
        throw new Error('socket hang up');
      },
    });
    const out = await runTrialExpiryEmails(env.deps);
    expect(out.results[0].status).toBe('error');
    expect(out.results[0].release_error).toMatch(/socket hang up/);
    expect(out.results[0].claim_kept).toBe(true);
    expect(env.ledgerRows()).toHaveLength(1);
  });

  it('reports release_error and keeps the claim when the release fails', async () => {
    const failingRelease: ReleaseFn = async () => ({ error: { message: 'delete denied' } });
    env = makeDeps({
      candidates: [row()],
      sendImpl: async () => ({ id: null, error: { message: 'resend down', definite: true } }),
      releaseImpl: failingRelease,
    });
    const out = await runTrialExpiryEmails(env.deps);
    expect(out.results[0].status).toBe('error');
    expect(out.results[0].error).toMatch(/resend down/);
    expect(out.results[0].release_error).toMatch(/delete denied/);
    expect(out.results[0].claim_kept).toBe(true);
    // The claim stays, so no later run sends this email.
    expect(env.ledgerRows()).toHaveLength(1);
  });
});

describe('isDefiniteResendRejection', () => {
  it.each(['validation_error', 'invalid_from_address', 'rate_limit_exceeded', 'invalid_api_key'])(
    'treats %s as a definite rejection',
    (name) => {
      expect(isDefiniteResendRejection(name)).toBe(true);
    }
  );

  it.each(['application_error', 'internal_server_error', 'some_new_error', '', null, undefined])(
    'treats %s as an unknown result',
    (name) => {
      expect(isDefiniteResendRejection(name)).toBe(false);
    }
  );
});
