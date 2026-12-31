// Public health check for Grafana Synthetic Monitoring. It takes no input and
// returns `{"ok": boolean}` only.
import { serve } from 'https://deno.land/std@0.208.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { truncateError } from '../_shared/emailSendSummary.ts';
import { createHealthResponder } from '../_shared/punchRemindersHealth.ts';

async function check(): Promise<boolean> {
  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!supabaseUrl || !serviceRoleKey) {
    console.error('auto-bank-transfers-health: missing required environment variables');
    return false;
  }
  const { data, error } = await createClient(supabaseUrl, serviceRoleKey).rpc('auto_bank_transfers_health', {
    p_now: new Date().toISOString(),
  });
  if (error) {
    console.error('auto-bank-transfers-health: check failed:', truncateError(error.message));
    return false;
  }
  return data === true;
}

// One responder for each instance, so the 30 s cache holds between requests.
const respond = createHealthResponder(check, () => Date.now());

serve(async (req) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD' } });
  }
  const response = await respond();
  return req.method === 'HEAD' ? new Response(null, response) : response;
});
