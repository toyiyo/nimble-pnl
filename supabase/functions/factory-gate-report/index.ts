// The gate of a release step for the unattended factory session. Read only. The
// function checks its own secret, FACTORY_REPORT_SECRET. See docs/FEATURE_RELEASES.md.
import { serve } from 'https://deno.land/std@0.208.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { createGateReportResponder } from '../_shared/factoryGateReport.ts';

function client() {
  const url = Deno.env.get('SUPABASE_URL');
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !key) throw new Error('missing required environment variables');
  return createClient(url, key);
}

const respond = createGateReportResponder({
  secret: Deno.env.get('FACTORY_REPORT_SECRET'),
  readEnv: (name) => Deno.env.get(name),
  fetchGate: async (feature, step, evidence) => {
    const { data, error } = await client().rpc('feature_gate', { p_key: feature, p_step: step, p_evidence: evidence });
    if (error) throw new Error(error.message);
    return data;
  },
});

serve(respond);
