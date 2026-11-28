import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

// Migration 20260806110000 revoked SELECT on `employees.email` (and other PII/pay
// columns) from the `authenticated` role. Two notifier edge functions read the
// roster to fan out schedule and shift-trade emails. When a notifier reads
// `employees` with a client that carries the caller's JWT, PostgREST runs the
// read as `authenticated`. A `select` on `email` then raises 42501 "permission
// denied for table employees" and aborts the whole request. The manager then
// sees an engineering error with no action.
//
// Each notifier already holds an authorization gate that does NOT depend on the
// roster read (see the assertions below). So each notifier may read the email
// column with its bare service-role client, AFTER that gate. These guards pin
// each read to the correct client, so a later refactor cannot silently route an
// email read back through the JWT client and break the page again.
//
// This guard mirrors tests/unit/employeesSecureViewReaders.test.ts (#738): it
// scans source text, not runtime behavior, because the failure is a role/column
// mismatch that a unit test with a mocked client cannot reproduce.

const readSource = (relativePath: string): string =>
  readFileSync(resolve(__dirname, '../..', relativePath), 'utf8');

const NOTIFY_PUBLISHED = 'supabase/functions/notify-schedule-published/index.ts';
const SHIFT_TRADE = 'supabase/functions/send-shift-trade-notification/index.ts';

describe('notify-schedule-published reads the roster as service_role', () => {
  const source = readSource(NOTIFY_PUBLISHED);

  it("ends the claim scope at the publication's week_end_date, not the client weekEnd", () => {
    // A client weekEnd past the publication week would pull another week's
    // changes into this publication's ledger rows.
    expect(source).toContain('.select("week_start_date, week_end_date")');
    expect(source).toContain('const claimEnd: string = publication.week_end_date;');
    expect(source).toMatch(/p_to:\s*claimEnd/);
    expect(source).toMatch(/\bto:\s*claimEnd/);
    expect(source).not.toMatch(/\bto:\s*weekEnd\b/);
  });

  it('constructs a bare service-role client (no Authorization override)', () => {
    // A bare client — SERVICE_ROLE_KEY and no `global.headers.Authorization` —
    // runs as `service_role`, which keeps its column grants. The block ends at
    // `);` right after the key, so no JWT overrides the role.
    expect(source).toContain(
      'const serviceClient = createClient(\n' +
        '      Deno.env.get("SUPABASE_URL") ?? "",\n' +
        '      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? ""\n' +
        '    );'
    );
  });

  it('hands the service-role client to the delivery factory', () => {
    // The roster read moved into makeDeliverDeps (scheduleNotificationSenders.ts).
    // The authorization gate here is an explicit owner/manager role check on
    // `user_restaurants` (independent of this read).
    expect(source).toMatch(/makeDeliverDeps\(\{\s*serviceClient,/);
  });

  it('does NOT read the roster with the JWT-scoped client', () => {
    // The regression: this exact read ran as `authenticated`, named `email`, and
    // raised 42501.
    // Any query on employees through the JWT-scoped client, with or without
    // an await in front of it.
    expect(source).not.toMatch(/\bsupabase\s*\.from\(\s*["']employees["']\s*\)/);
  });
});

describe('the schedule notification senders read employees as service_role', () => {
  const source = readSource('supabase/functions/_shared/scheduleNotificationSenders.ts');

  it('reads employees (with email) through ctx.serviceClient', () => {
    expect(source).toMatch(/await ctx\.serviceClient\s*\.from\(table\)/);
    expect(source).toContain("selectByIds<DeliveryEmployee>('employees', 'id, name, email, user_id', ids)");
  });
});

describe('send-shift-trade-notification keeps the trade read gated but resolves email as service_role', () => {
  const source = readSource(SHIFT_TRADE);

  it('constructs a bare service-role client named admin', () => {
    expect(source).toContain('const admin = createClient(supabaseUrl, supabaseServiceKey);');
  });

  it('CRITICAL: reads the trade row with the JWT-scoped client, NOT admin', () => {
    // CRITICAL privacy property. The `shift_trades` SELECT policy
    // (20260713000000) makes a DIRECTED trade visible only to its target,
    // offerer, or accepter. That RLS-filtered read IS the participant
    // authorization gate. With `admin`, a same-restaurant non-participant could
    // read a private trade, and the function would then send the target's email
    // to them — the exact leak that migration closed.
    expect(source).toContain(
      "const { data: trade, error: tradeError } = await supabase\n      .from('shift_trades')"
    );
    expect(source).not.toContain(
      "const { data: trade, error: tradeError } = await admin\n      .from('shift_trades')"
    );
  });

  it('names no gated column inside any employees embed', () => {
    // A PostgREST embed reads the base `employees` table as the caller's role.
    // An `email` column in an embed on the JWT-scoped trade read raises 42501
    // and aborts the whole query. Keep the embeds to ungated columns (`name`,
    // `user_id`); resolve `email` separately via `admin`.
    // The guard must scan at least one embed, or a renamed field would disarm it.
    const embeddedColumns = [...source.matchAll(/employees![a-z_]+\(([^)]*)\)/g)].map((m) => m[1]);
    expect(embeddedColumns).not.toHaveLength(0);
    const embedded = embeddedColumns.join(',');
    expect(new RegExp('\\bemail\\b').test(embedded)).toBe(false);
  });

  it('builds the recipient list with admin so it can read the gated email column', () => {
    // buildEmails reads `employees.email` for the open-trade broadcast and must
    // run as service_role. It is reached only after the trade read (participant
    // gate) and the membership gate above.
    expect(source).toContain('await buildEmails(\n      admin,');
    expect(source).not.toContain('await buildEmails(\n      supabase,');
  });

  it('scopes the participant email lookup to the trade tenant and skips created', () => {
    // This function has leaked employee emails three times: the directed-trade
    // RLS gap, the service-role read, and this fold. `admin` bypasses RLS, so two
    // source invariants stop the next leak, and a mocked-client test sees neither.
    //
    // 1. The participant email lookup, keyed by `participantIds`, must re-apply
    //    the tenant filter RLS gave the old embed. Without it, a malformed
    //    cross-tenant employee_id resolves and receives a real email.
    expect(source).toContain(
      ".in('id', participantIds)\n        .eq('restaurant_id', trade.restaurant_id);"
    );
    // 2. `participantIds` must stay gated on the action. The `created` branch
    //    never reads the two participant emails, so the lookup must skip it.
    expect(source).toContain("const participantIds = action === 'created'");
  });

  it('sends one email per recipient and returns counts, not the roster', () => {
    // S1: a single `to: recipients` Resend call put every address in one shared
    // header, so each recipient read the whole roster on an open trade. The send
    // must stay per-recipient through the paced helper, and the old Resend client
    // must be gone.
    expect(source).toContain('await sendPaced(');
    expect(source).not.toContain('new Resend');
    expect(source).not.toContain('resend.emails.send');
    // The response must return counts, never the recipient list or a message id
    // the caller could read back as a roster.
    expect(source).toContain('email_sent: emailSentCount, email_failed: emailFailedCount');
    expect(source).not.toContain('emailId');
  });
});
