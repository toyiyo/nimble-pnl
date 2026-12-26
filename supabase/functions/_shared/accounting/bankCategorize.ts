// Categorize bank transactions for the AI chat and the Claude connector. It
// calls bulk_categorize_bank_transactions, the same SQL function as the
// Banking page, so each path posts the same ledger entry.

export interface RpcClient {
  rpc(
    name: string,
    args: Record<string, unknown>,
  ): PromiseLike<{ data: unknown; error: { message: string } | null }>;
}

export interface SkippedTransaction {
  id: string;
  reason: string;
}

export interface CategorizeResult {
  changed: number;
  unchanged: number;
  skipped: SkippedTransaction[];
}

interface BulkRow {
  categorized_count: number;
  reclassified_count: number;
  unchanged_count: number;
  skipped: SkippedTransaction[];
}

/** The limit of bulk_categorize_bank_transactions. */
const CHUNK_SIZE = 500;

export async function categorizeBankTransactions(
  client: RpcClient,
  restaurantId: string,
  transactionIds: string[],
  categoryId: string,
  source: 'ai' | 'connector',
): Promise<CategorizeResult> {
  const ids = [...new Set(transactionIds)];
  const result: CategorizeResult = { changed: 0, unchanged: 0, skipped: [] };
  let failure: string | null = null;

  for (let i = 0; i < ids.length; i += CHUNK_SIZE) {
    const { data, error } = await client.rpc('bulk_categorize_bank_transactions', {
      p_transaction_ids: ids.slice(i, i + CHUNK_SIZE),
      p_category_id: categoryId,
      p_restaurant_id: restaurantId,
      p_skip_rebuild: true,
      p_source: source,
    });
    if (error) {
      failure = error.message;
      break;
    }
    const row = data as BulkRow;
    result.changed += row.categorized_count + row.reclassified_count;
    result.unchanged += row.unchanged_count;
    result.skipped.push(...row.skipped);
  }

  // One refresh of the account balances for all chunks. The entries are
  // already correct when this call fails, so a failure is only a log line.
  if (result.changed > 0) {
    const { error } = await client.rpc('rebuild_account_balances', { p_restaurant_id: restaurantId });
    if (error) console.error('rebuild_account_balances failed:', error.message);
  }

  if (failure !== null) {
    throw new Error(
      result.changed > 0
        ? `Categorized ${result.changed} transactions, then failed: ${failure}`
        : failure,
    );
  }
  return result;
}

/** The ids go into the URL of a read. 150 UUIDs stay below the 8 KB limit of the gateway. */
const FETCH_CHUNK_SIZE = 150;

/** Read rows by id with short requests. The result has each row one time. */
export async function fetchInChunks<Row>(
  ids: string[],
  fetchChunk: (ids: string[]) => PromiseLike<{ data: Row[] | null; error: { message: string } | null }>,
): Promise<Row[]> {
  const unique = [...new Set(ids)];
  const rows: Row[] = [];
  for (let i = 0; i < unique.length; i += FETCH_CHUNK_SIZE) {
    const { data, error } = await fetchChunk(unique.slice(i, i + FETCH_CHUNK_SIZE));
    if (error) throw new Error(error.message);
    rows.push(...(data ?? []));
  }
  return rows;
}

const SKIP_TEXT: Record<string, string> = {
  closed_period: 'in a closed month',
  excluded: 'excluded or a transfer',
  split: 'split across categories',
  reconciled: 'reconciled',
  not_found: 'not found',
};

/** For example "2 in a closed month, 1 reconciled". */
export function describeSkipped(skipped: SkippedTransaction[]): string {
  const counts = new Map<string, number>();
  for (const { reason } of skipped) {
    const text = SKIP_TEXT[reason] ?? 'not possible to post';
    counts.set(text, (counts.get(text) ?? 0) + 1);
  }
  return [...counts].map(([text, n]) => `${n} ${text}`).join(', ');
}
