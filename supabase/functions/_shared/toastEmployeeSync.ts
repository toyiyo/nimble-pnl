// Sync Toast employees into toast_employees. The helper never throws.
// A failure must not stop the order sync that calls it.

export type ToastEmployeeSyncStatus = 'ok' | 'no_access' | 'error';

const TOAST_API_BASE = 'https://ws-api.toasttab.com';
const TIMEOUT_MS = 5000;
const HOUR_MS = 3600 * 1000;
const RETRY_AFTER_MS: Record<ToastEmployeeSyncStatus, number> = {
  ok: 24 * HOUR_MS,
  no_access: 24 * HOUR_MS,
  error: HOUR_MS,
};

// Minimal client type. The edge functions import SupabaseClient from esm.sh.
// deno-lint-ignore no-explicit-any
type SupabaseLike = { from: (table: string) => any }; // eslint-disable-line @typescript-eslint/no-explicit-any

interface ToastEmployee {
  guid?: string;
  chosenName?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  deleted?: boolean;
}

export function toastDisplayName(e: {
  chosenName?: string | null;
  firstName?: string | null;
  lastName?: string | null;
}): string | null {
  const first = (e.chosenName ?? '').trim() || (e.firstName ?? '').trim();
  const last = (e.lastName ?? '').trim();
  const name = [first, last].filter(Boolean).join(' ');
  return name === '' ? null : name;
}

export function shouldSyncEmployees(
  now: Date,
  syncedAt: string | null,
  status: ToastEmployeeSyncStatus | null,
): boolean {
  if (!syncedAt || !status) return true;
  const last = new Date(syncedAt).getTime();
  if (Number.isNaN(last)) return true;
  return now.getTime() - last >= RETRY_AFTER_MS[status];
}

export async function syncToastEmployees(args: {
  supabase: SupabaseLike;
  connectionId: string;
  restaurantId: string;
  toastRestaurantGuid: string;
  accessToken: string;
  syncedAt: string | null;
  status: ToastEmployeeSyncStatus | null;
  fetchImpl?: typeof fetch;
  now?: Date;
}): Promise<{ skipped: boolean; status?: ToastEmployeeSyncStatus; count?: number }> {
  const now = args.now ?? new Date();
  if (!shouldSyncEmployees(now, args.syncedAt, args.status)) return { skipped: true };

  const fetchImpl = args.fetchImpl ?? fetch;
  let status: ToastEmployeeSyncStatus = 'error';
  let count: number | undefined;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    let res: Response;
    let body: unknown = null;
    try {
      res = await fetchImpl(`${TOAST_API_BASE}/labor/v1/employees`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${args.accessToken}`,
          'Toast-Restaurant-External-ID': args.toastRestaurantGuid,
          'Content-Type': 'application/json',
        },
        signal: controller.signal,
      });
      // Keep the timer active until the body is read.
      if (res.ok) body = await res.json();
    } finally {
      clearTimeout(timer);
    }

    if (res.status === 403) {
      status = 'no_access';
    } else if (!res.ok) {
      console.error(`Toast employees fetch failed: HTTP ${res.status}`);
    } else {
      if (!Array.isArray(body)) throw new Error('Toast employees response is not an array');
      const employees: ToastEmployee[] = body;
      // One row for each guid. A repeated guid makes the upsert fail.
      const byGuid = new Map<string, ToastEmployee>();
      for (const e of employees) if (e.guid) byGuid.set(e.guid, e);
      const rows = [...byGuid.values()].map((e) => ({
        restaurant_id: args.restaurantId,
        toast_employee_guid: e.guid as string,
        display_name: toastDisplayName(e),
        deleted: e.deleted === true,
        synced_at: now.toISOString(),
      }));
      if (rows.length > 0) {
        const { error } = await args.supabase
          .from('toast_employees')
          .upsert(rows, { onConflict: 'restaurant_id,toast_employee_guid' });
        if (error) throw new Error(error.message);
      }
      status = 'ok';
      count = rows.length;
    }
  } catch (err) {
    console.error('Toast employee sync error:', err);
    status = 'error';
    count = undefined;
  }

  try {
    const { error } = await args.supabase
      .from('toast_connections')
      .update({ employees_sync_status: status, employees_synced_at: now.toISOString() })
      .eq('id', args.connectionId);
    if (error) console.error('Toast employee status write failed:', error.message);
  } catch (err) {
    console.error('Toast employee status write error:', err);
  }

  return count === undefined ? { skipped: false, status } : { skipped: false, status, count };
}

export interface ToastEmployeeConnection {
  id: string;
  restaurant_id: string;
  toast_restaurant_guid: string;
  employees_synced_at?: string | null;
  employees_sync_status?: ToastEmployeeSyncStatus | null;
}

export function syncToastEmployeesForConnection(args: {
  supabase: SupabaseLike;
  connection: ToastEmployeeConnection;
  accessToken: string;
}): ReturnType<typeof syncToastEmployees> {
  const { supabase, connection, accessToken } = args;
  return syncToastEmployees({
    supabase,
    connectionId: connection.id,
    restaurantId: connection.restaurant_id,
    toastRestaurantGuid: connection.toast_restaurant_guid,
    accessToken,
    syncedAt: connection.employees_synced_at ?? null,
    status: connection.employees_sync_status ?? null,
  });
}
