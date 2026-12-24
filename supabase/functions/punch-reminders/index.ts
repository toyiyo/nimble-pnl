import { serve } from 'https://deno.land/std@0.208.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { corsHeaders } from '../_shared/cors.ts';
import { NOTIFICATION_FROM, APP_URL } from '../_shared/notificationHelpers.ts';
import { sendEmailResult } from '../_shared/emailQueue.ts';
import { sendWebPushToUsers } from '../_shared/webPushHelper.ts';
import { isServiceRoleBearer } from '../_shared/cronAuth.ts';
import { truncateError } from '../_shared/emailSendSummary.ts';
import { resolveChannels, type SupabaseLike } from '../_shared/resolveChannels.ts';
import {
  runPunchReminders,
  type PunchCandidateRow,
  type PunchClaim,
  type PunchManager,
} from '../_shared/punchRemindersHandler.ts';

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

const rpcError = (error: { message: string } | null) => (error ? { message: error.message } : null);

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }
  if (req.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed' }, 405);
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  const resendApiKey = Deno.env.get('RESEND_API_KEY');
  if (!supabaseUrl || !serviceRoleKey || !resendApiKey) {
    console.error('punch-reminders: missing required environment variables');
    return jsonResponse({ error: 'Server configuration error' }, 500);
  }

  // Only pg_cron (with the service-role key) may run this function.
  if (!isServiceRoleBearer(req.headers.get('authorization'), serviceRoleKey)) {
    return jsonResponse({ error: 'Unauthorized' }, 401);
  }

  try {
    const supabase = createClient(supabaseUrl, serviceRoleKey);

    const result = await runPunchReminders({
      fetchCandidates: async (nowIso, limit, after) => {
        const { data, error } = await supabase.rpc('get_punch_reminder_candidates', {
          p_now: nowIso,
          p_limit: limit,
          p_after_due_at: after?.due_at ?? null,
          p_after_shift_id: after?.shift_id ?? null,
          p_after_kind: after?.kind ?? null,
        });
        return { data: data as PunchCandidateRow[] | null, error: rpcError(error) };
      },
      claim: async (nowIso, shiftId, employeeId, kind) => {
        const { data, error } = await supabase.rpc('claim_punch_reminder', {
          p_now: nowIso,
          p_shift_id: shiftId,
          p_employee_id: employeeId,
          p_kind: kind,
        });
        return { data: (data as PunchClaim[] | null)?.[0] ?? null, error: rpcError(error) };
      },
      finish: async (id, outcome) => {
        const { data, error } = await supabase.rpc('finish_punch_reminder', { p_id: id, p_outcome: outcome });
        return { data: data as boolean | null, error: rpcError(error) };
      },
      fetchManagers: async (restaurantId, employeeId) => {
        const { data, error } = await supabase.rpc('get_punch_reminder_managers', {
          p_restaurant_id: restaurantId,
          p_employee_id: employeeId,
        });
        return { data: data as PunchManager[] | null, error: rpcError(error) };
      },
      resolveChannels: (restaurantId, type) =>
        resolveChannels(supabase as unknown as SupabaseLike, restaurantId, type),
      sendPush: async (userIds, restaurantId, payload) => {
        const { sent, skipped } = await sendWebPushToUsers(supabase, userIds, restaurantId, payload);
        return { sent, skipped };
      },
      sendEmail: (to, subject, html) => sendEmailResult(resendApiKey, NOTIFICATION_FROM, to, subject, html),
      now: () => Date.now(),
      appUrl: APP_URL,
    });

    return jsonResponse(result, result.error ? 500 : 200);
  } catch (error) {
    console.error('punch-reminders:', truncateError(error instanceof Error ? error.message : 'unknown error'));
    return jsonResponse({ error: 'Internal error' }, 500);
  }
});
