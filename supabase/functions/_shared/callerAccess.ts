// The access check of an edge function that writes with the service role.
//
// The service role skips row level security, so the function must check the
// caller. A membership is not sufficient: some roles can only read.
//
// No Deno imports: the unit tests run this file in Node.
import { isServiceRoleBearer } from './cronAuth.ts';

/** A user who can start a sync or a new calculation of the register data. */
export const POS_SYNC_CAPABILITIES: readonly string[] = ['edit:transactions', 'view:pos_sales'];

interface RpcClient {
  // deno-lint-ignore no-explicit-any
  rpc(name: string, args: { p_restaurant_id: string; p_capability: string }): PromiseLike<{ data: any; error: { message: string } | null }>;
}

export interface CheckCallerInput {
  authHeader: string | null;
  serviceRoleKey: string;
  /** A user needs a restaurant. The service role does not. */
  restaurantId: string | null | undefined;
  /** One of these is sufficient. An empty list permits only the service role. */
  capabilities: readonly string[];
  /** A client with the token of the caller. */
  userClient: () => RpcClient;
}

export type CallerCheck = { ok: true; isService: boolean } | { ok: false; status: 401 | 403; error: string };

/** Accept the service role, or a user who has one of the capabilities in the restaurant. */
export async function checkCaller(input: CheckCallerInput): Promise<CallerCheck> {
  if (isServiceRoleBearer(input.authHeader, input.serviceRoleKey)) return { ok: true, isService: true };
  if (!input.authHeader) return { ok: false, status: 401, error: 'Sign in first' };
  if (input.restaurantId) {
    const client = input.userClient();
    for (const capability of input.capabilities) {
      const { data, error } = await client.rpc('user_has_capability', { p_restaurant_id: input.restaurantId, p_capability: capability });
      if (!error && data === true) return { ok: true, isService: false };
    }
  }
  return { ok: false, status: 403, error: 'You do not have permission for this action' };
}
