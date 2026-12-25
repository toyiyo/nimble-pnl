// The warning in a preview when the account needs a person: owner equity,
// accumulated depreciation, clearing, a loan. Design: docs/accounting/packages/10-ai.md
import type { RpcClient } from './bankCategorize.ts';

export async function accountWarning(
  client: RpcClient,
  restaurantId: string,
  account: { id: string; account_name: string },
  source: 'ai' | 'connector',
): Promise<string | null> {
  const { data, error } = await client.rpc('account_needs_person', {
    p_restaurant_id: restaurantId,
    p_account_id: account.id,
  });
  if (error) throw new Error(`Failed to check the account: ${error.message}`);
  if (data !== true) return null;
  // SQL refuses the source 'ai' (LG008). A connector change has a person who confirms it.
  return source === 'ai'
    ? `AI cannot use the account "${account.account_name}". Select it on the Banking page.`
    : `WARNING: "${account.account_name}" is an equity, clearing, loan or accumulated depreciation account. ` +
      'A person must select it. Ask the user to confirm this account by name before you confirm.';
}
