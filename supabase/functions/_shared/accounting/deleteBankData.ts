// Delete the transactions of a disconnected bank, in batches. The SQL function
// reverses each ledger entry first. Lines with an entry in a closed month stay.
import type { RpcClient } from './bankCategorize.ts';

export interface DeleteBankDataResult {
  deleted: number;
  remaining: number;
  keptClosedMonth: number;
}

const BATCH_SIZE = 500;

export async function deleteBankData(client: RpcClient, connectedBankId: string): Promise<DeleteBankDataResult> {
  const total: DeleteBankDataResult = { deleted: 0, remaining: 0, keptClosedMonth: 0 };
  for (;;) {
    const { data, error } = await client.rpc('delete_connected_bank_data', {
      p_connected_bank_id: connectedBankId,
      p_limit: BATCH_SIZE,
    });
    if (error) throw new Error(error.message);
    const batch = data as { deleted: number; remaining: number; kept_closed_month: number };
    total.deleted += batch.deleted;
    total.remaining = batch.remaining;
    total.keptClosedMonth = batch.kept_closed_month;
    // Each batch must delete a line. If not, a new call cannot help.
    if (batch.remaining === 0 || batch.deleted === 0) return total;
  }
}
