/**
 * The access check of each edge function. A new function must have a row here.
 * The service role skips row level security, so the code of the function is the
 * only check.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = resolve(process.cwd(), 'supabase/functions');

const MANAGER = /\[\s*(['"])owner\1,\s*(['"])manager\2\s*\]/;
const OWNER = /role\s*!==\s*(['"])owner\1/;
const FOCUS = /FOCUS_ALLOWED_ROLES = new Set\(\['owner', 'manager'\]\)/;
const caller = (capabilities: string) => new RegExp(`checkCaller\\(\\{[\\s\\S]*?capabilities: ${capabilities.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`);

type Kind =
  | 'books'      // writes the books or POS data for a user: a role or a capability that a view-only user does not have
  | 'staff'      // schedule, team and settings: a role or a capability
  | 'signed'     // a webhook or a link with a signature, a secret or a token
  | 'schedule'   // a scheduled job. It has no user and no restaurant argument that gives access
  | 'read'       // no write: row level security or the member check of the caller applies
  | 'self';      // only data of the caller

// The guard and its return. The name of the helper alone also matches the import.
const SERVICE_ROLE_GUARD = /if \(!isServiceRoleBearer\(.*\)\) \{\s*return [^;]*401/;

const FUNCTIONS: Record<string, { kind: Kind; proof: RegExp; file?: string }> = {
  // The books, the bank and the POS data
  'ai-categorize-pos-sales': { kind: 'books', proof: MANAGER },
  'ai-categorize-transactions': { kind: 'books', proof: /p_capability: 'edit:transactions'/ },
  'ai-suggest-categorization-rules': { kind: 'books', proof: MANAGER },
  'apply-categorization-rules': { kind: 'books', proof: MANAGER },
  'categorize-uncategorized-transactions': { kind: 'books', proof: MANAGER },
  'bulk-recalculate-pnl': { kind: 'books', proof: caller('POS_SYNC_CAPABILITIES') },
  'trigger-pnl-calculation': { kind: 'books', proof: caller('POS_SYNC_CAPABILITIES') },
  'clover-sync-data': { kind: 'books', proof: caller('POS_SYNC_CAPABILITIES') },
  'square-sync-data': { kind: 'books', proof: caller('POS_SYNC_CAPABILITIES') },
  'toast-sync-data': { kind: 'books', proof: caller('POS_SYNC_CAPABILITIES') },
  'revel-sync-data': { kind: 'books', proof: caller('POS_SYNC_CAPABILITIES') },
  'shift4-sync-data': { kind: 'books', proof: MANAGER },
  'focus-sync-data': { kind: 'books', proof: /FOCUS_ALLOWED_ROLES\.has\(membership\.role\)/, file: '_shared/focusSyncDataHandler.ts' },
  'clover-webhook-register': { kind: 'books', proof: caller("['view:integrations']") },
  'square-webhook-register': { kind: 'books', proof: caller("['view:integrations']") },
  'test-square-webhooks': { kind: 'books', proof: caller('[]') },
  'revel-test-connection': { kind: 'books', proof: caller("['view:integrations']") },
  'revel-connect': { kind: 'books', proof: MANAGER },
  'shift4-connect': { kind: 'books', proof: MANAGER },
  'focus-save-connection': { kind: 'books', proof: FOCUS, file: '_shared/focusSaveConnectionHandler.ts' },
  'focus-test-connection': { kind: 'books', proof: FOCUS, file: '_shared/focusTestConnectionHandler.ts' },
  'focus-list-restaurants': { kind: 'books', proof: /FOCUS_ALLOWED_ROLES\.has\(membership\.role\)/, file: '_shared/focusListRestaurantsHandler.ts' },
  'toast-fetch-locations': { kind: 'books', proof: MANAGER },
  'toast-save-credentials': { kind: 'books', proof: MANAGER },
  'toast-save-webhook-secret': { kind: 'books', proof: MANAGER },
  'toast-test-connection': { kind: 'books', proof: MANAGER },
  'process-asset-document': { kind: 'books', proof: caller("['edit:assets']") },
  'process-expense-invoice': { kind: 'books', proof: caller("['edit:expenses', 'edit:pending_outflows']") },
  'process-bank-statement': { kind: 'books', proof: /BANK_STATEMENT_PROCESS_ROLES/ },
  'process-receipt': { kind: 'books', proof: /RECEIPT_PROCESS_ROLES/ },
  'stripe-sync-transactions': { kind: 'books', proof: caller("['edit:transactions']") },
  'stripe-refresh-balance': { kind: 'books', proof: caller("['edit:transactions']") },
  'stripe-disconnect-bank': { kind: 'books', proof: MANAGER },
  'stripe-financial-connections-session': { kind: 'books', proof: MANAGER },
  'stripe-verify-connection-session': { kind: 'books', proof: MANAGER },
  'stripe-create-customer': { kind: 'books', proof: MANAGER },
  'stripe-create-invoice': { kind: 'books', proof: MANAGER },
  'stripe-send-invoice': { kind: 'books', proof: MANAGER },
  'stripe-sync-invoice-status': { kind: 'books', proof: MANAGER },
  'stripe-create-account-session': { kind: 'books', proof: OWNER },
  'stripe-create-connected-account': { kind: 'books', proof: /role !== ["']owner["']/, file: '_shared/createConnectedAccountHandler.ts' },
  'stripe-create-login-link': { kind: 'books', proof: OWNER },
  'stripe-create-onboarding-link': { kind: 'books', proof: OWNER },
  'stripe-customer-portal': { kind: 'books', proof: OWNER },
  'stripe-subscription-checkout': { kind: 'books', proof: OWNER },
  'ai-execute-tool': { kind: 'books', proof: /canUseTool\(tool_name, userRestaurant\.role\)/ },
  mcp: { kind: 'books', proof: /user_restaurants/ },

  // The staff
  'broadcast-open-shifts': { kind: 'staff', proof: MANAGER },
  'create-kiosk-service-account': { kind: 'staff', proof: MANAGER },
  'generate-schedule': { kind: 'staff', proof: MANAGER },
  'notify-open-shift-claim': { kind: 'staff', proof: /CLAIM_REVIEWER_ROLES\.includes/ },
  'notify-pin-changed': { kind: 'staff', proof: /roleRow\.role !== 'manager'/ },
  'notify-schedule-published': { kind: 'staff', proof: MANAGER },
  'notify-schedule-unpublished': { kind: 'staff', proof: /verifyRestaurantPermission/ },
  'notify-shift-changed': { kind: 'staff', proof: /p_capability: "edit:scheduling"/ },
  'send-shift-notification': { kind: 'staff', proof: MANAGER },
  'send-team-invitation': { kind: 'staff', proof: /INVITABLE_ROLES/ },
  'sling-save-credentials': { kind: 'staff', proof: MANAGER },
  'sling-test-connection': { kind: 'staff', proof: MANAGER },
  'sling-sync-data': { kind: 'staff', proof: caller("['edit:scheduling']") },
  'update-enterprise-settings': { kind: 'staff', proof: /Only restaurant owners/ },

  // A signature, a secret or a token
  'accept-invitation': { kind: 'signed', proof: /inviterMayInvite/ },
  'signup-with-invitation': { kind: 'signed', proof: /invitation/i },
  'validate-invitation': { kind: 'signed', proof: /token/ },
  'clover-oauth': { kind: 'signed', proof: /OAUTH_STATE_SECRET/ },
  'square-oauth': { kind: 'signed', proof: /OAUTH_STATE_SECRET/ },
  'toast-oauth': { kind: 'signed', proof: /OAUTH_STATE_SECRET/ },
  'clover-webhooks': { kind: 'signed', proof: /401/ },
  'revel-webhook': { kind: 'signed', proof: /verifyRevelSignature/ },
  'review-public': { kind: 'signed', proof: /verifyReviewToken/ },
  'scim-v2': { kind: 'signed', proof: /[Aa]uthorization/ },
  'shift4-webhooks': { kind: 'signed', proof: /secretKey/ },
  'square-webhooks': { kind: 'signed', proof: /computedSignature/ },
  'stripe-financial-connections-webhook': { kind: 'signed', proof: /constructEventAsync/ },
  'stripe-invoice-webhook': { kind: 'signed', proof: /constructEventAsync/ },
  'stripe-subscription-webhook': { kind: 'signed', proof: /constructEvent/ },
  'toast-webhook': { kind: 'signed', proof: /computedSignature/ },
  'unsubscribe-email': { kind: 'signed', proof: /token/ },
  'send-push-notification': { kind: 'signed', proof: /Bearer \$\{serviceRoleKey\}/ },
  // Read only. The caller sends the secret of the factory session.
  'factory-gate-report': {
    kind: 'signed',
    proof: /isServiceRoleBearer\(req\.headers\.get\('Authorization'\), secret as string\);\s*if \(!isAllowed\) return [^;]*401/,
    file: '_shared/factoryGateReport.ts',
  },

  // Scheduled jobs
  'bank-reauth-notices': { kind: 'schedule', proof: /Unauthorized/ },
  'shift-trade-reminders': { kind: 'schedule', proof: SERVICE_ROLE_GUARD },
  'punch-reminders': { kind: 'schedule', proof: SERVICE_ROLE_GUARD },
  // Public health check. It has no argument and returns only `{"ok": boolean}`.
  'punch-reminders-health': {
    kind: 'read',
    proof: /JSON\.stringify\(\{ ok \}\)/,
    file: '_shared/punchRemindersHealth.ts',
  },
  'auto-bank-transfers-health': {
    kind: 'read',
    proof: /JSON\.stringify\(\{ ok \}\)/,
    file: '_shared/punchRemindersHealth.ts',
  },
  'trial-expiry-emails': { kind: 'schedule', proof: /Unauthorized/ },
  'sling-bulk-sync': { kind: 'schedule', proof: /Unauthorized/ },
  'focus-backfill-sync': { kind: 'schedule', proof: /cron/ },
  'focus-bulk-sync': { kind: 'schedule', proof: /cron/ },
  'revel-bulk-sync': { kind: 'schedule', proof: /cron/ },
  'shift4-bulk-sync': { kind: 'schedule', proof: /cron/i },
  'square-periodic-sync': { kind: 'schedule', proof: /square_connections/ },
  'toast-bulk-sync': { kind: 'schedule', proof: /toast_connections/ },

  // No write to the data of a restaurant
  'ai-chat-stream': { kind: 'read', proof: /user_restaurants/ },
  'enhance-product-ai': { kind: 'read', proof: /OPENROUTER_API_KEY/ },
  'enhanced-ocr': { kind: 'read', proof: /OPENROUTER_API_KEY/ },
  'grok-ocr': { kind: 'read', proof: /OPENROUTER_API_KEY/ },
  'grok-recipe-enhance': { kind: 'read', proof: /OPENROUTER_API_KEY/ },
  'web-search': { kind: 'read', proof: /search/ },
  'generate-scim-token': { kind: 'read', proof: /authorization/i },
  'notify-availability-reminder': { kind: 'read', proof: /user_restaurants/, file: '_shared/availabilityReminderHandler.ts' },
  'notify-integration-disconnect': { kind: 'read', proof: /Unauthorized/ },
  'proxy-receipt-file': { kind: 'read', proof: /headers: \{ Authorization: authHeader \}/ },
  'send-shift-trade-notification': { kind: 'read', proof: /user_restaurants/ },
  'send-time-off-notification': { kind: 'read', proof: /time_off/ },

  'manage-web-push-subscription': { kind: 'self', proof: /getUser\(\)/ },
};

const names = readdirSync(ROOT, { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && existsSync(resolve(ROOT, entry.name, 'index.ts')))
  .map((entry) => entry.name);

describe('the access check of each edge function', () => {
  it('has one row for each function', () => {
    expect(Object.keys(FUNCTIONS).sort()).toEqual([...names].sort());
  });

  it.each(Object.entries(FUNCTIONS))('%s has its check', (name, { proof, file }) => {
    expect(readFileSync(resolve(ROOT, file ?? `${name}/index.ts`), 'utf8')).toMatch(proof);
  });
});
