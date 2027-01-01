import { generateHeader, formatDateTime } from '../_shared/emailTemplates.ts';
import { serve } from "https://deno.land/std@0.208.0/http/server.ts";
import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { sendEmailResult, sendPaced } from "../_shared/emailQueue.ts";
import { truncateError } from "../_shared/emailSendSummary.ts";
import { sendWebPushToUser, sendWebPushToUsers } from '../_shared/webPushHelper.ts';
import { NOTIFICATION_FROM } from '../_shared/notificationHelpers.ts';
import { selectBroadcastPushUserIds } from '../_shared/webPushFanout.ts';
import { resolveCreatedTradeEmailRecipients, type DirectedTarget } from '../_shared/tradeEmailAudience.ts';
import { resolveChannels, type SupabaseLike } from '../_shared/resolveChannels.ts';
import { TRADE_ACTION_TYPE } from '../_shared/notificationActionTypes.ts';
import { tentativeEmailBlock, tentativePushBody } from '../_shared/draftTradeNote.ts';
import { safeTz } from '../_shared/timezone.ts';
import { deliverClaimed, emailResultToChannel, emptyClaimAnswer, pushResultToChannel, type ClaimedNotification, type LedgerLink } from '../_shared/scheduleNotificationDelivery.ts';
import { makeDeliverDeps } from '../_shared/scheduleNotificationSenders.ts';
import { approvalDeps, approvalEmailCounts, claimApproval, type ApprovalClient } from '../_shared/tradeApprovalNotice.ts';
import {
  buildWithdrawnNotice,
  checkWithdrawnTrade,
  type WithdrawnCancelReason,
  type WithdrawnNotice,
} from '../_shared/tradeWithdrawnNotice.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

// Single source of truth for the in-app deep link every shift-trade notification (email
// button, FCM data.route, and both web-push payloads) points at.
const EMPLOYEE_SHIFTS_ROUTE = '/employee/shifts';

interface RequestBody {
  tradeId: string;
  // `withdrawn`: a manager cancel or a shift reassign cancelled the trade (D7, D4).
  action: 'created' | 'accepted' | 'approved' | 'rejected' | 'cancelled' | 'withdrawn';
}

type FixedAction = Exclude<RequestBody['action'], 'withdrawn'>;

interface EmailContent {
  subject: (employeeName?: string) => string;
  heading: string;
  statusColor: string;
  statusText: string;
  message: (employeeName?: string, shiftDetails?: string) => string;
}

const ACTION_CONTENT: Record<FixedAction, EmailContent> = {
  created: {
    subject: (employeeName) => `New Shift Trade Available from ${employeeName ?? 'Employee'}`,
    heading: 'New Shift Available for Trade',
    statusColor: '#3b82f6',
    statusText: 'Available',
    message: (employeeName, shiftDetails) => `${employeeName ?? 'An employee'} has posted a shift available for trade${shiftDetails ? `: ${shiftDetails}` : ''}.`,
  },
  accepted: {
    subject: () => 'Shift Trade Request Pending Approval',
    heading: 'Shift Trade Pending Approval',
    statusColor: '#f59e0b',
    statusText: 'Pending Approval',
    message: (employeeName, shiftDetails) => `${employeeName ?? 'An employee'} has accepted a shift trade request${shiftDetails ? ` for ${shiftDetails}` : ''}. Manager approval required.`,
  },
  approved: {
    subject: () => 'Shift Trade Approved',
    heading: 'Your Shift Trade Has Been Approved',
    statusColor: '#10b981',
    statusText: 'Approved',
    message: (_, shiftDetails) => `Your shift trade has been approved by management. ${shiftDetails ? `The shift (${shiftDetails}) has been reassigned.` : 'The shift has been reassigned.'}`,
  },
  rejected: {
    subject: () => 'Shift Trade Rejected',
    heading: 'Shift Trade Request Rejected',
    statusColor: '#ef4444',
    statusText: 'Rejected',
    message: (_, shiftDetails) => `A shift trade request has been rejected by management${shiftDetails ? ` for ${shiftDetails}` : ''}.`,
  },
  cancelled: {
    subject: () => 'Shift Trade Cancelled',
    heading: 'Shift Trade Has Been Cancelled',
    statusColor: '#6b7280',
    statusText: 'Cancelled',
    message: (employeeName, shiftDetails) => `${employeeName ?? 'The employee'} has cancelled their shift trade request${shiftDetails ? ` for ${shiftDetails}` : ''}.`,
  },
};

const buildEmails = async (
  supabase: SupabaseClient,
  restaurantId: string,
  action: FixedAction,
  offeredByEmployeeEmail?: string,
  acceptedByEmployeeEmail?: string,
  directedTarget: DirectedTarget | null = null
) => {
  const emails: string[] = [];

  // Notify based on action
  if (action === 'created') {
    // Notify all active employees about new marketplace trade — but only for OPEN trades.
    // A DIRECTED trade (target_employee_id set) is private to its target, so skip this
    // broadcast query entirely and resolve recipients from directedTarget instead.
    let broadcastEmails: string[] = [];
    if (!directedTarget) {
      const { data: employees } = await supabase
        .from('employees')
        .select('email')
        .eq('restaurant_id', restaurantId)
        .eq('is_active', true)
        .not('email', 'is', null);

      if (employees) {
        broadcastEmails = employees
          .map((emp: { email: string | null }) => emp.email)
          .filter((email: string | null): email is string => !!email);
      }
    }
    emails.push(...resolveCreatedTradeEmailRecipients(directedTarget, broadcastEmails));
  } else if (action === 'accepted') {
    // Notify managers about pending approval
    const { data: managers } = await supabase
      .from('user_restaurants')
      .select('user_id')
      .eq('restaurant_id', restaurantId)
      .in('role', ['owner', 'manager']);

    if (managers && managers.length > 0) {
      const managerUserIds = managers.map((m: { user_id: string }) => m.user_id);
      const { data: managerProfiles } = await supabase
        .from('profiles')
        .select('email')
        .in('user_id', managerUserIds);
      
      if (managerProfiles) {
        managerProfiles.forEach((profile: { email: string | null }) => {
          if (profile.email) emails.push(profile.email);
        });
      }
    }

    // Notify original employee
    if (offeredByEmployeeEmail) emails.push(offeredByEmployeeEmail);
  } else if (action === 'approved') {
    // Notify both employees involved
    if (offeredByEmployeeEmail) emails.push(offeredByEmployeeEmail);
    if (acceptedByEmployeeEmail) emails.push(acceptedByEmployeeEmail);
  } else if (action === 'rejected') {
    // Notify both employees
    if (offeredByEmployeeEmail) emails.push(offeredByEmployeeEmail);
    if (acceptedByEmployeeEmail) emails.push(acceptedByEmployeeEmail);
  } else if (action === 'cancelled') {
    // Notify accepting employee if someone had accepted
    if (acceptedByEmployeeEmail) emails.push(acceptedByEmployeeEmail);
  }

  return [...new Set(emails)];
};

// HTML escape function to prevent XSS
const escapeHtml = (str: string): string => {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
};

// Wraps a withdrawn notice in the email content shape. The message is plain
// text, so escape it here: generateEmailHtml inserts message() as HTML.
const withdrawnEmailContent = (notice: WithdrawnNotice): EmailContent => ({
  subject: () => notice.subject,
  heading: notice.heading,
  statusColor: notice.statusColor,
  statusText: notice.statusText,
  message: () => escapeHtml(notice.message),
});

const generateEmailHtml = (
  content: EmailContent,
  employeeName: string,
  shiftDetails: { startTime: string; endTime: string; position: string; isPublished?: boolean | null } | null,
  restaurantName: string,
  managerNote?: string
) => {
  // Escape all user-provided content
  const safeEmployeeName = escapeHtml(employeeName);
  const safeRestaurantName = escapeHtml(restaurantName);
  const safeManagerNote = managerNote ? escapeHtml(managerNote) : undefined;
  
  const appUrl = "https://app.easyshifthq.com/employee/shifts";
  
  return `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(content.subject(safeEmployeeName))}</title>
</head>
<body style="margin: 0; padding: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; background-color: #f3f4f6;">
  <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; max-width: 600px; margin: 0 auto; background-color: #ffffff;">
    ${generateHeader()}
    
    <!-- Content -->
    <div style="padding: 40px 32px; background-color: #ffffff;">
      <h1 style="color: #1f2937; font-size: 24px; font-weight: 600; margin: 0 0 16px 0; line-height: 1.3;">${escapeHtml(content.heading)}</h1>
      
      <!-- Status Badge -->
      <div style="margin-bottom: 24px;">
        <span style="background-color: ${content.statusColor}; color: white; padding: 6px 14px; border-radius: 6px; font-size: 14px; font-weight: 600;">${content.statusText}</span>
      </div>
      
      <p style="color: #4b5563; line-height: 1.6; font-size: 16px; margin: 0 0 24px 0;">
        ${content.message(safeEmployeeName, shiftDetails ? `${escapeHtml(shiftDetails.position)}` : undefined)}
      </p>
      
      ${shiftDetails ? `
      <!-- Shift Details Card -->
      <div style="background: linear-gradient(135deg, #f0fdf4 0%, #dcfce7 100%); padding: 24px; border-radius: 12px; margin: 24px 0; border-left: 4px solid #10b981;">
        <table style="width: 100%; border-collapse: collapse;">
          <tr>
            <td style="padding: 6px 0; color: #4b5563; font-size: 14px; font-weight: 600;">Restaurant:</td>
            <td style="padding: 6px 0; color: #1f2937; font-size: 14px; text-align: right;">${safeRestaurantName}</td>
          </tr>
          <tr>
            <td style="padding: 6px 0; color: #4b5563; font-size: 14px; font-weight: 600;">Position:</td>
            <td style="padding: 6px 0; color: #1f2937; font-size: 14px; text-align: right;">${escapeHtml(shiftDetails.position)}</td>
          </tr>
          <tr>
            <td style="padding: 6px 0; color: #4b5563; font-size: 14px; font-weight: 600;">Start:</td>
            <td style="padding: 6px 0; color: #1f2937; font-size: 14px; text-align: right;">${escapeHtml(shiftDetails.startTime)}</td>
          </tr>
          <tr>
            <td style="padding: 6px 0; color: #4b5563; font-size: 14px; font-weight: 600;">End:</td>
            <td style="padding: 6px 0; color: #1f2937; font-size: 14px; text-align: right;">${escapeHtml(shiftDetails.endTime)}</td>
          </tr>
        </table>
      </div>
      ` : ''}
      ${shiftDetails ? tentativeEmailBlock(shiftDetails.isPublished) : ''}

      ${safeManagerNote ? `
      <!-- Manager Note -->
      <div style="background-color: #fef3c7; border-left: 4px solid #f59e0b; border-radius: 4px; padding: 16px; margin: 24px 0;">
        <p style="margin: 0 0 8px; color: #92400e; font-size: 14px; font-weight: 600;">
          Manager Note:
        </p>
        <p style="margin: 0; color: #78350f; font-size: 14px; line-height: 1.5;">
          ${safeManagerNote}
        </p>
      </div>
      ` : ''}
      
      <div style="text-align: center; margin: 32px 0;">
        <a href="${appUrl}" 
           style="background-color: #059669; background: linear-gradient(135deg, #10b981 0%, #059669 100%); color: #ffffff !important; padding: 14px 32px; text-decoration: none; border-radius: 8px; display: inline-block; font-weight: 600; font-size: 16px; box-shadow: 0 4px 12px rgba(16, 185, 129, 0.3); mso-padding-alt: 14px 32px; border: 2px solid #059669;">
          <span style="color: #ffffff !important;">View Available Trades</span>
        </a>
      </div>
      
      <p style="color: #6b7280; font-size: 14px; margin: 32px 0 0 0; line-height: 1.6;">
        If you have any questions about shift trades, please contact your manager.
      </p>
    </div>
    
    <!-- Footer -->
    <div style="background-color: #f9fafb; padding: 24px 32px; border-radius: 0 0 8px 8px; border-top: 1px solid #e5e7eb;">
      <p style="color: #6b7280; font-size: 13px; text-align: center; margin: 0; line-height: 1.5;">
        <strong style="color: #4b5563;">EasyShiftHQ</strong><br>
        Restaurant Operations Management System
      </p>
      <p style="color: #9ca3af; font-size: 12px; text-align: center; margin: 12px 0 0 0;">
        © ${new Date().getFullYear()} EasyShiftHQ. All rights reserved.
      </p>
      <p style="color: #9ca3af; font-size: 12px; text-align: center; margin: 8px 0 0 0;">
        This is an automated notification. Please do not reply to this email.
      </p>
    </div>
  </div>
</body>
</html>
  `;
};

const handler = async (req: Request): Promise<Response> => {
  // Handle CORS preflight requests
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    // Check the Resend API key. The paced send below needs it.
    const resendApiKey = Deno.env.get("RESEND_API_KEY");
    if (!resendApiKey) {
      console.error('RESEND_API_KEY is not set');
      return new Response(
        JSON.stringify({ error: 'Email service not configured' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const authHeader = req.headers.get('Authorization');
    if (!authHeader) {
      return new Response(
        JSON.stringify({ error: 'Missing authorization header' }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Create Supabase client
    const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
    const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
    const supabase = createClient(supabaseUrl, supabaseServiceKey, {
      global: { headers: { Authorization: authHeader } }
    });
    // Bare service-role client (no Authorization override) for data/notification reads —
    // the JWT-scoped `supabase` client above runs every `.from()` as the caller
    // (`authenticated`), which silently no-ops against `web_push_subscriptions` RLS
    // (`USING (auth.uid() = user_id)`) for anyone but the caller. `admin` is used for
    // all data access after auth; `supabase` stays limited to `auth.getUser()`.
    const admin = createClient(supabaseUrl, supabaseServiceKey);

    // Verify user authentication
    const { data: { user }, error: userError } = await supabase.auth.getUser();
    if (userError || !user) {
      return new Response(
        JSON.stringify({ error: 'Unauthorized' }),
        { status: 401, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Parse request body
    const { tradeId, action }: RequestBody = await req.json();

    if (!tradeId || !action) {
      return new Response(
        JSON.stringify({ error: 'Missing required fields: tradeId, action' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    console.log(`Processing shift trade notification: tradeId=${tradeId}, action=${action}`);

    // Fetch trade details with employee and shift information.
    //
    // This read stays on `supabase` (the caller's JWT), NOT `admin`. The
    // shift_trades SELECT policy (20260713000000) makes a DIRECTED trade visible
    // only to its target, offerer, or accepter, so this RLS-filtered read IS the
    // participant authorization gate: a non-participant gets zero rows and a 404.
    // With `admin`, a same-restaurant non-participant could read a private trade.
    // The response would then include the target's email.
    //
    // The embeds name only ungated columns (`name`, `user_id`). They must NOT
    // name `email`: this read runs as `authenticated`, and migration
    // 20260806110000 revoked SELECT on `employees.email` from that role, so an
    // embed on it raises 42501 and aborts the whole query. The two participant
    // emails are resolved separately via `admin`, after the gates below.
    const { data: trade, error: tradeError } = await supabase
      .from('shift_trades')
      .select(`
        *,
        offered_shift:shifts!offered_shift_id(
          employee_id,
          start_time,
          end_time,
          position,
          is_published
        ),
        offered_by:employees!offered_by_employee_id(
          name,
          user_id
        ),
        accepted_by:employees!accepted_by_employee_id(
          name,
          user_id
        ),
        restaurant:restaurants(
          name,
          timezone
        )
      `)
      .eq('id', tradeId)
      .single();

    if (tradeError || !trade) {
      console.error('Error fetching trade:', tradeError);
      return new Response(
        JSON.stringify({ error: 'Trade not found' }),
        { status: 404, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Caller authorization: any authenticated user could otherwise POST an arbitrary
    // tradeId and trigger notifications (including the broadcast) for a restaurant
    // they have no membership in. Verify the caller belongs to this trade's restaurant.
    const { data: membership, error: membershipError } = await admin
      .from('user_restaurants')
      .select('role')
      .eq('user_id', user.id)
      .eq('restaurant_id', trade.restaurant_id)
      .maybeSingle();
    if (membershipError) {
      // Distinguish a transient DB failure from a genuine "not a member" so auth
      // failures caused by an infra hiccup are auditable, not silently indistinguishable
      // from a real 403.
      console.error('Error checking caller membership:', membershipError);
    }
    if (!membership) {
      return new Response(
        JSON.stringify({ error: 'Forbidden' }),
        { status: 403, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // A `withdrawn` notice is true only for a trade that a manager or a shift
    // reassign cancelled. Refuse any other trade, so a co-worker who can read an
    // open trade cannot send a false "a manager removed your trade" message.
    if (action === 'withdrawn') {
      const refusal = checkWithdrawnTrade(trade);
      if (refusal) {
        return new Response(
          JSON.stringify({ error: refusal.error }),
          { status: refusal.status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }
    }

    // The same rule for `approved`: the notice is true only for an approved trade.
    if (action === 'approved' && trade.status !== 'approved') {
      return new Response(
        JSON.stringify({ error: 'The trade is not approved.' }),
        { status: 409, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Independent per-channel gating (email/push may be toggled separately).
    const ch = await resolveChannels(
      admin as unknown as SupabaseLike,
      trade.restaurant_id,
      TRADE_ACTION_TYPE[action]
    );

    // Build shift details object
    const shift = trade.offered_shift;
    // Matches the `restaurants.timezone` column default and Clover/Shift4 fallback.
    const restaurantTimezone = trade.restaurant?.timezone || 'America/Chicago';
    const shiftDetails = shift
      ? {
          startTime: formatDateTime(shift.start_time, restaurantTimezone),
          endTime: formatDateTime(shift.end_time, restaurantTimezone),
          position: shift.position,
          isPublished: shift.is_published
        }
      : null;

    const restaurantName = trade.restaurant?.name || 'Your Restaurant';
    const offeredByName = trade.offered_by?.name || 'Employee';
    const acceptedByName = trade.accepted_by?.name || '';

    // Resolve the directed-trade target's employee row once — via `admin`, since reading
    // under RLS with the JWT-scoped `supabase` client can silently return zero rows for
    // another employee's row. One query serves both the email target (below) and the push
    // target (further down), instead of two round-trips for the same row. Deliberately omits
    // `.eq('is_active', true)`: a directed trade should still notify its target even if a
    // race deactivated them.
    const isDirectedCreate = action === 'created' && !!trade.target_employee_id;
    let directedTargetEmployee: { email: string | null; user_id: string | null } | null = null;
    if (isDirectedCreate) {
      const { data: t, error: targetErr } = await admin
        .from('employees')
        .select('email, user_id')
        .eq('id', trade.target_employee_id)
        .eq('restaurant_id', trade.restaurant_id)
        .maybeSingle();
      if (targetErr) {
        console.error('Error resolving directed-trade target:', targetErr);
      }
      directedTargetEmployee = t ?? null;
    }
    const directedTarget: DirectedTarget | null = isDirectedCreate
      ? { email: directedTargetEmployee?.email ?? null }
      : null;

    // Resolve the two participant emails via `admin`. The embeds above no longer
    // carry `email` (the JWT-scoped trade read cannot select it -- 42501), so read
    // it here as service_role, after the participant gate (the trade read) and the
    // membership gate. `offered_by_employee_id`/`accepted_by_employee_id` come from
    // the `select('*')` on shift_trades above.
    // Skip for 'created': the created branch of buildEmails reads directedTarget
    // and its own broadcast query, never these two participant emails. The lookup
    // would run on the most frequent action for nothing.
    const participantIds = action === 'created'
      ? []
      : [
          trade.offered_by_employee_id,
          trade.accepted_by_employee_id,
        ].filter((id): id is string => !!id);
    const emailByEmployeeId = new Map<string, string>();
    if (participantIds.length > 0) {
      // Scope to the trade's restaurant. `admin` bypasses RLS, so a malformed
      // trade row that points at an employee in another tenant must not resolve
      // that employee's email here.
      const { data: participantRows, error: participantErr } = await admin
        .from('employees')
        .select('id, email')
        .in('id', participantIds)
        .eq('restaurant_id', trade.restaurant_id);
      if (participantErr) {
        console.error('Error resolving participant emails:', participantErr);
      }
      participantRows?.forEach((row: { id: string; email: string | null }) => {
        if (row.email) emailByEmployeeId.set(row.id, row.email);
      });
    }
    const offeredByEmail = trade.offered_by_employee_id
      ? emailByEmployeeId.get(trade.offered_by_employee_id)
      : undefined;
    const acceptedByEmail = trade.accepted_by_employee_id
      ? emailByEmployeeId.get(trade.accepted_by_employee_id)
      : undefined;

    // A `withdrawn` notice has its own text for each participant (D7, D4).
    // The offerer and the accepter can read different text when a manager
    // gave the shift to the accepter.
    const withdrawnFor = (recipient: 'offerer' | 'accepter'): WithdrawnNotice =>
      buildWithdrawnNotice({
        cancelReason: trade.cancel_reason as WithdrawnCancelReason,
        recipient,
        shiftLabel: shift?.position ?? undefined,
        accepterName: acceptedByName,
        accepterHasShift:
          !!trade.accepted_by_employee_id && shift?.employee_id === trade.accepted_by_employee_id,
        managerNote: trade.manager_note,
      });

    // Get appropriate content for action — used by both the email below AND the push block
    // further down, so it's computed unconditionally (recipients being empty must not skip
    // the push channel, e.g. a directed trade whose target has no email on file).
    const content = action === 'withdrawn' ? withdrawnEmailContent(withdrawnFor('offerer')) : ACTION_CONTENT[action];
    const employeeName = action === 'accepted' ? acceptedByName : offeredByName;

    // An approval also writes a schedule change. Send it through the
    // notification ledger, so the next publish does not send it again and a
    // failed send stays on the pending list. Null: no ledger row can carry
    // this notice (for example, a draft shift), so the code below sends it.
    // With both channels off, do not claim: the publish notice still goes out.
    const approval = action === 'approved' && (ch.email || ch.push)
      ? await claimApproval(admin as unknown as ApprovalClient, trade)
      : null;
    if (approval) {
      const counts = await sendApprovalNotice({
        admin,
        tradeId,
        restaurantId: trade.restaurant_id,
        restaurantName,
        timeZone: safeTz(trade.restaurant?.timezone),
        resendApiKey,
        channels: { email: ch.email, push: ch.push },
        subject: content.subject(),
        html: generateEmailHtml(content, employeeName, shiftDetails, restaurantName, trade.manager_note),
        ...approval,
      });
      return new Response(
        JSON.stringify({ success: true, ...counts }),
        { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Determine recipients based on action. `admin`, not `supabase`: buildEmails
    // reads `employees.email` for the open-trade broadcast, which the caller's
    // role cannot select. It runs only after both gates above. A `withdrawn`
    // notice builds its own per-participant list below.
    const recipients = action === 'withdrawn' ? [] : await buildEmails(
      admin,
      trade.restaurant_id,
      action,
      offeredByEmail,
      acceptedByEmail,
      directedTarget
    );

    // One email job per recipient.
    const emailJobs: { to: string; subject: string; html: () => string }[] = [];
    if (action === 'withdrawn') {
      const seen = new Set<string>();
      const roles: ['offerer' | 'accepter', string | undefined][] = [
        ['offerer', offeredByEmail],
        ['accepter', acceptedByEmail],
      ];
      for (const [role, to] of roles) {
        if (!to || seen.has(to)) continue;
        seen.add(to);
        const notice = withdrawnFor(role);
        emailJobs.push({
          to,
          subject: notice.subject,
          html: () =>
            generateEmailHtml(withdrawnEmailContent(notice), employeeName, shiftDetails, restaurantName, notice.managerNote),
        });
      }
    } else {
      let sharedHtml: string | undefined;
      const html = () =>
        (sharedHtml ??= generateEmailHtml(content, employeeName, shiftDetails, restaurantName, trade.manager_note));
      for (const to of recipients) {
        emailJobs.push({ to, subject: content.subject(employeeName), html });
      }
    }

    // Email fan-out counts for the response. No single message id: each recipient
    // gets its own send below.
    let emailSentCount = 0;
    let emailFailedCount = 0;

    if (ch.email && emailJobs.length > 0) {
      console.log(`Sending shift trade notification to ${emailJobs.length} recipients`);

      // One send per recipient, paced under Resend's 2/s limit. A single
      // `to: recipients` call puts every address in one shared header, so each
      // recipient reads all the others -- a roster leak on an open trade. Pacing
      // also avoids the 429s a bare loop hits on a large roster.
      const emailResults = await sendPaced(
        emailJobs,
        (job) =>
          sendEmailResult(
            resendApiKey,
            'EasyShiftHQ <notifications@easyshifthq.com>',
            job.to,
            job.subject,
            job.html()
          ),
        { label: `shift-trade-${action} ${tradeId}` }
      );

      emailSentCount = emailResults.filter((r) => r.ok).length;
      emailFailedCount = emailResults.length - emailSentCount;

      for (const result of emailResults) {
        if (!result.ok) {
          // Redact the Resend body before it reaches the log. Function logs are
          // readable outside the tenant, and Resend can echo the recipient
          // address back inside an error. truncateError strips any address and
          // bounds the length. Keep the status and the attempt count.
          const detail = result.error ? truncateError(result.error) : `HTTP ${result.status}`;
          console.error(
            `Failed to send shift trade email after ${result.attempts} attempt(s) [${result.status}]: ${detail}`
          );
        }
      }
    } else {
      // No email recipients (e.g. a directed trade whose target has no email on file) — this
      // is not an error. Fall through so the push block below still runs; it's the only
      // channel that can reach the target.
      console.warn('No email recipients; continuing to push');
    }

    // Send push notifications to the relevant employees based on action
    const pushUserIds: string[] = [];

    if (ch.push) {
      if (action === 'created') {
        // Push on a newly-offered trade. A DIRECTED trade ("Specific Coworker",
        // target_employee_id set) is hidden from non-targets by the marketplace filter
        // (client-side; not RLS-enforced — see task_35a15d77) — so it must push ONLY
        // that employee, never the whole team, or we'd leak/noise a private offer. An
        // OPEN marketplace trade (target_employee_id null) broadcasts to active
        // employees, minus the poster.
        // Bulk fan-out (single subscription lookup + bounded concurrency). Email
        // recipients above are unaffected; this only adds the push channel. The
        // whole block is wrapped so a failure at any step degrades to a logged,
        // skipped push instead of turning the already-sent email into a false 500.
        try {
          let broadcastTargets: string[];
          if (trade.target_employee_id) {
            // Reuses the directed-target row resolved above (email lookup) instead of a
            // second query for the same employee.
            broadcastTargets = selectBroadcastPushUserIds(
              directedTargetEmployee ? [directedTargetEmployee] : [],
              trade.offered_by?.user_id,
            );
          } else {
            const { data: activeEmployees, error: employeesError } = await admin
              .from('employees')
              .select('user_id')
              .eq('restaurant_id', trade.restaurant_id)
              .eq('is_active', true)
              .not('user_id', 'is', null);
            if (employeesError) {
              console.error('Error fetching active employees for broadcast push:', employeesError);
            }
            broadcastTargets = selectBroadcastPushUserIds(activeEmployees ?? [], trade.offered_by?.user_id);
          }
          await sendWebPushToUsers(admin, broadcastTargets, trade.restaurant_id, {
            title: content.heading,
            body: tentativePushBody('A teammate offered a shift for trade. Tap to view.', shift?.is_published),
            url: EMPLOYEE_SHIFTS_ROUTE,
            tag: `trade-created-${tradeId}`,
          });
        } catch (e) {
          console.error('Broadcast web push failed:', e);
        }
      } else if (action === 'accepted') {
        // Notify the employee who offered the shift
        if (trade.offered_by?.user_id) pushUserIds.push(trade.offered_by.user_id);
      } else if (action === 'approved' || action === 'rejected') {
        // Notify both involved employees
        if (trade.offered_by?.user_id) pushUserIds.push(trade.offered_by.user_id);
        if (trade.accepted_by?.user_id) pushUserIds.push(trade.accepted_by.user_id);
      } else if (action === 'cancelled') {
        // Notify the employee who had accepted
        if (trade.accepted_by?.user_id) pushUserIds.push(trade.accepted_by.user_id);
      } else if (action === 'withdrawn') {
        // Notify the offerer, and the accepter if one exists (D7).
        if (trade.offered_by?.user_id) pushUserIds.push(trade.offered_by.user_id);
        if (trade.accepted_by?.user_id) pushUserIds.push(trade.accepted_by.user_id);
      }

      for (const userId of [...new Set(pushUserIds)]) {
        // A `withdrawn` push uses the notice for this user. The generic FCM
        // body ("Someone wants to trade a shift with you") is wrong for it.
        const notice = action === 'withdrawn'
          ? withdrawnFor(userId === trade.accepted_by?.user_id ? 'accepter' : 'offerer')
          : null;
        try {
          await fetch(`${supabaseUrl}/functions/v1/send-push-notification`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${supabaseServiceKey}`,
            },
            body: JSON.stringify({
              user_id: userId,
              title: notice ? 'Shift Trade Update' : 'Shift Trade Request',
              body: notice ? notice.subject : 'Someone wants to trade a shift with you',
              data: { route: EMPLOYEE_SHIFTS_ROUTE },
            }),
          });
        } catch (e) {
          console.error('Push notification failed:', e);
        }

        try {
          await sendWebPushToUser(admin, userId, trade.restaurant_id, {
            title: 'Shift Trade Update',
            body: tentativePushBody(notice ? notice.body : content.subject(employeeName), shift?.is_published),
            url: EMPLOYEE_SHIFTS_ROUTE,
            tag: `trade-${action}-${tradeId}`,
          });
        } catch (e) {
          console.error('Web push failed:', e);
        }
      }
    }

    // Return counts, never the recipient list: any employee with an open tradeId
    // could call action:'created' and read the roster from the response.
    return new Response(
      JSON.stringify({ success: true, email_sent: emailSentCount, email_failed: emailFailedCount }),
      { headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );

  } catch (error: unknown) {
    console.error('Unexpected error:', error);
    return new Response(
      JSON.stringify({ error: 'Internal server error', details: error instanceof Error ? error.message : String(error) }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
};

interface ApprovalNotice {
  admin: SupabaseClient;
  tradeId: string;
  restaurantId: string;
  restaurantName: string;
  timeZone: string;
  resendApiKey: string;
  channels: { email: boolean; push: boolean };
  subject: string;
  html: string;
  changeLogId: string;
  claims: ClaimedNotification[];
}

/** Send a claimed approval to each employee, and mark each ledger row. */
async function sendApprovalNotice(notice: ApprovalNotice): Promise<{ email_sent: number; email_failed: number }> {
  const { admin, tradeId, restaurantId, channels, changeLogId, claims } = notice;
  let emailsTried = 0;
  const deps = approvalDeps(
    makeDeliverDeps({
      serviceClient: admin,
      restaurantId,
      restaurantName: notice.restaurantName,
      timeZone: notice.timeZone,
      resendApiKey: notice.resendApiKey,
      channels,
    }),
    {
      sendEmail: async (employee, _lines, notificationId, remainingMs) => {
        const [result] = await sendPaced(
          [employee],
          () =>
            sendEmailResult(
              notice.resendApiKey, NOTIFICATION_FROM, employee.email ?? '', notice.subject, notice.html, undefined,
              { idempotencyKey: notificationId }
            ),
          { intervalMs: 0, budgetMs: remainingMs, label: `shift-trade-approved ${notificationId}` }
        );
        if (!result.ok) {
          const detail = result.error ? truncateError(result.error) : `HTTP ${result.status}`;
          console.error(`Failed to send shift trade approval email [${result.status}]: ${detail}`);
        }
        return emailResultToChannel(result);
      },
      sendPush: async (employee, _lines, notificationId, remainingMs) => {
        if (!employee.user_id) return 'unavailable';
        const result = await sendWebPushToUser(
          admin,
          employee.user_id,
          restaurantId,
          {
            title: 'Shift Trade Update',
            body: notice.subject,
            url: EMPLOYEE_SHIFTS_ROUTE,
            tag: `schedule-notification-${notificationId}`,
          },
          { deadlineMs: Date.now() + remainingMs }
        );
        return pushResultToChannel(result);
      },
    },
    claims,
    changeLogId,
    channels.email && channels.push,
    () => { emailsTried++; }
  );

  if (claims.length === 0) {
    // Another run has this change or finished it. Log the ledger state.
    const { data: links, error: linkError } = await admin
      .from('schedule_notification_changes')
      .select('employee_id, schedule_notifications!inner(status, claimed_at)')
      .eq('change_log_id', changeLogId)
      .eq('restaurant_id', restaurantId);
    console.log(
      `Trade approval ${tradeId}: nothing to claim`,
      linkError ? linkError.message : JSON.stringify(emptyClaimAnswer((links ?? []) as LedgerLink[]).body)
    );
  }
  const outcomes = await deliverClaimed(claims, deps);
  if (outcomes.some((o) => o.status === 'sent')) {
    // The same stamp as notify-shift-changed: the first send of the change.
    const { error: stampError } = await admin
      .from('schedule_change_logs')
      .update({ notified_at: new Date().toISOString() })
      .eq('id', changeLogId)
      .eq('restaurant_id', restaurantId)
      .is('notified_at', null);
    if (stampError) console.error(`Trade approval: failed to stamp notified_at on ${changeLogId}`, stampError);
  }
  return approvalEmailCounts(outcomes, emailsTried);
}

serve(handler);
