// Gate counts for the unattended factory session. Read only. The function
// checks its own secret, FACTORY_REPORT_SECRET. See docs/factory/releases/.
import { serve } from 'https://deno.land/std@0.208.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { createGateReportResponder, FEATURES } from '../_shared/factoryGateReport.ts';

function client() {
  const url = Deno.env.get('SUPABASE_URL');
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !key) throw new Error('missing required environment variables');
  return createClient(url, key);
}

const respond = createGateReportResponder({
  secret: Deno.env.get('FACTORY_REPORT_SECRET'),
  readEnv: (name) => Deno.env.get(name),
  fetchCounts: async (feature, args) => {
    const { data, error } = await client().rpc(FEATURES[feature].rpc, args);
    if (error) throw new Error(error.message);
    return data;
  },
  fetchModeRows: async (feature, restaurantId) => {
    const query = client()
      .from('feature_releases')
      .select('restaurant_id, mode, updated_at')
      .eq('feature_key', feature);
    const { data, error } = await (restaurantId === null
      ? query.is('restaurant_id', null)
      : query.or(`restaurant_id.is.null,restaurant_id.eq.${restaurantId}`));
    if (error) throw new Error(error.message);
    return data ?? [];
  },
});

serve(respond);
