import { PRODUCTION_SUPABASE_URL, SUPABASE_URL } from '@/integrations/supabase/client';

/**
 * Production uses the EasyShiftHQ domain: Vercel proxies /mcp to the mcp edge
 * function (vercel.json). Other environments use the function URL directly.
 */
export const CONNECTOR_PUBLIC_URL = 'https://app.easyshifthq.com/mcp';
export const CONNECTOR_URL =
  SUPABASE_URL === PRODUCTION_SUPABASE_URL ? CONNECTOR_PUBLIC_URL : `${SUPABASE_URL}/functions/v1/mcp`;
