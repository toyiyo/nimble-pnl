// The source of a posting from a tool call: 'connector' or 'ai'.
// Design: docs/accounting/packages/10-ai.md, "The source of a tool call".

/**
 * Call this only after auth.getUser() accepted the token: this function reads
 * the claims and does not check the signature. Supabase Auth puts `client_id`
 * in each token of an OAuth client, and a session of the app has no such claim.
 * An unknown token gives 'ai', because SQL permits less for that source.
 */
export function ledgerSourceOf(authHeader: string): 'ai' | 'connector' {
  try {
    const payload = authHeader.replace(/^Bearer\s+/i, '').split('.')[1];
    const claims: unknown = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/')));
    const clientId = (claims as { client_id?: unknown } | null)?.client_id;
    return typeof clientId === 'string' && clientId !== '' ? 'connector' : 'ai';
  } catch {
    return 'ai';
  }
}
