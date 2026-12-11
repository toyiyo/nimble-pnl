/**
 * focusLynkSyncConfig.ts
 *
 * The shared Lynk setup of the two focus-backfill-sync loops: the main
 * backfill loop (focusBackfillSyncHandler.ts) and the owner backfill loop
 * (focusOwnerBackfill.ts). Change the credential rules, the time zone
 * default, or the per-connection limits here, so both loops stay the same.
 */

import { focusApiBaseUrl } from './focusLynkClient.ts';
import type { TransactionSyncConfig } from './focusTransactionSyncHandler.ts';

/** Maximum days for each connection in one run of a backfill loop. */
export const BACKFILL_MAX_DAYS_PER_CONNECTION = 5;

/** Maximum wall time for one connection in a backfill loop. */
export const BACKFILL_MAX_CONNECTION_MS = 50_000;

/** The time zone when the connection row has none. */
export const FOCUS_DEFAULT_TIMEZONE = 'America/Chicago';

/** The focus_connections columns that the Lynk setup reads. */
export interface LynkConnectionFields {
  restaurant_id: string;
  store_id: string | null;
  api_key: string | null;
  api_secret_encrypted: string | null;
  environment: string | null;
}

/**
 * Check the Lynk credentials, decrypt the API secret, and build the sync config.
 * Throws when api_key, api_secret_encrypted, or store_id is missing.
 */
export async function buildLynkSyncConfig(
  row: LynkConnectionFields,
  decrypt: (ciphertext: string) => Promise<string>,
  sandboxBaseUrl?: string,
): Promise<TransactionSyncConfig> {
  if (!row.api_key || !row.api_secret_encrypted || !row.store_id) {
    throw new Error(
      'Focus POS API credentials are incomplete (missing api_key, api_secret_encrypted, or store_id)',
    );
  }
  const apiSecret = await decrypt(row.api_secret_encrypted);
  return {
    restaurantId: row.restaurant_id,
    storeId: row.store_id,
    apiKey: row.api_key,
    apiSecret,
    baseUrl: focusApiBaseUrl(
      (row.environment as 'production' | 'sandbox') ?? 'production',
      sandboxBaseUrl,
    ),
  };
}
