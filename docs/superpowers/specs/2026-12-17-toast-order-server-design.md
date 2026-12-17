# Toast order server: employee on Toast sales — design

Date: 2026-12-17. Branch: `feature/toast-order-server`. STE-aligned.

## 1. Goal

Give each Toast sale an employee, so that:

- `get_item_sales` returns `employee_id` and `employee_name` for Toast lines,
  as it does for Focus lines (PR #910).
- The commissions feature (PR #916) pays commission on Toast sales.

Limit: Toast has one server for each order. The order server gets the credit
for every line on the order. A second employee who adds a line to the check
gets no credit.

## 2. User decisions

| # | Decision |
|---|----------|
| U1 | Get names from the Toast labor API. When Toast refuses the call, keep the GUID. The manager links the GUID to an employee by hand on the commissions page. |
| U2 | A missing name never makes a report or a sync fail. |

## 3. Facts (current code and data)

| # | Fact | Source |
|---|------|--------|
| F1 | The processor writes the full Toast order to `toast_orders.raw_json`. | `supabase/functions/_shared/toastOrderProcessor.ts:119-134` |
| F2 | `toast_orders` is unique on `(restaurant_id, toast_order_guid)`. | `supabase/migrations/20251116100100_toast_integration.sql:46` |
| F3 | Toast sale rows in `unified_sales` set `external_order_id = toast_order_guid`. | `supabase/migrations/20260529130000_unified_sales_sold_at.sql` (Part 2, the `INSERT ... SELECT toi.restaurant_id, 'toast', toi.toast_order_guid` row) |
| F4 | `get_item_sales` reads non-Focus sales from `unified_sales` and returns NULL employee for them. | `supabase/migrations/20261210120100_get_item_sales.sql:119-142` |
| F5 | `get_item_sales` counts `unknown_employee_lines` for Focus only. | `supabase/migrations/20261210120100_get_item_sales.sql:174-175` |
| F6 | `pos_employee_links.pos_system` has `CHECK (pos_system IN ('focus'))`. | `supabase/migrations/20261215120000_commissions_tables.sql:64` |
| F7 | `get_commission_lines` reads links with `pos_system = 'focus'` and lines from `focus_order_items` only. | `supabase/migrations/20261215120100_get_commission_lines.sql:140-160` |
| F8 | `list_pos_logins` reads links with `pos_system = 'focus'`. | `supabase/migrations/20261215120200_commission_helper_rpcs.sql:119`, `:133` |
| F9 | `useSavePosLink` writes and updates links with `pos_system: 'focus'`. | `src/hooks/useCommissions.ts:443`, `:468` |
| F10 | The bulk sync gets a token, syncs orders, then the unified sales, for each connection. | `supabase/functions/toast-bulk-sync/index.ts:261-294` |
| F11 | Toast calls send the `Toast-Restaurant-External-ID` header. | `supabase/functions/toast-bulk-sync/index.ts:145` |
| F12 | The OAuth flow asks for `orders:read menus:read payments:read restaurant:read`. Sync uses `TOAST_MACHINE_CLIENT` credentials that the customer makes. | `supabase/functions/toast-oauth/index.ts:69-74`, `supabase/functions/toast-sync-data/index.ts:82` |
| F13 | The MCP notes say non-Focus sources have "no employee split". | `supabase/functions/_shared/mcpItemSalesTool.ts:214-216` |
| F14 | The MCP tool text says Toast has "no employee split". | `supabase/functions/_shared/mcpWebToolDefs.ts:541-545` |

Production data (read-only query, 2026-12-17):

| # | Fact |
|---|------|
| P1 | 3 Toast restaurants, 32,340 orders. 31,972 orders have `raw_json->'server'` as an object with a `guid`. |
| P2 | `server.externalId` is empty on all 31,972 orders. So the order gives a GUID and no name. |
| P3 | At Alamo Ranch, 368 orders have no server. All 368 have `source = 'API'` (online orders). |
| P4 | No table stores Toast employee names. `pos_employee_links` has 18 rows, all `focus`. |
| P5 | We cannot see from the database if a customer's credentials include the labor scope. |

## 4. Design

### D1. Column `toast_orders.server_guid`

```sql
SET lock_timeout = '5s';
ALTER TABLE public.toast_orders
  ADD COLUMN IF NOT EXISTS server_guid text
  GENERATED ALWAYS AS (NULLIF(raw_json->'server'->>'guid', '')) STORED;
```

- A generated column needs no change to the processor and no backfill job.
  The past orders get the value when the ALTER runs (F1, P1).
- The ALTER rewrites the table. The table has about 32,000 rows, so the
  rewrite is short. The `lock_timeout` stops a long wait behind the sync.
- No new index. Readers join on the F2 unique key and read the column.

### D2. Table `toast_employees`

| Column | Type | Rule |
|--------|------|------|
| `restaurant_id` | uuid NOT NULL FK `restaurants` ON DELETE CASCADE | |
| `toast_employee_guid` | text NOT NULL | Toast `employee.guid`. |
| `first_name`, `last_name`, `chosen_name` | text | From Toast. |
| `display_name` | text GENERATED: `btrim(COALESCE(NULLIF(chosen_name,''), first_name) \|\| ' ' \|\| COALESCE(last_name,''))` STORED | |
| `deleted` | boolean NOT NULL DEFAULT false | Toast `deleted`. |
| `synced_at` | timestamptz NOT NULL DEFAULT now() | |

- PRIMARY KEY `(restaurant_id, toast_employee_guid)`.
- RLS on. SELECT for members of the restaurant (`user_restaurants`), the same rule as
  `toast_orders` (`supabase/migrations/20251116100100_toast_integration.sql:189-194`). No INSERT, UPDATE or DELETE policy: only the service role
  writes.
- REVOKE ALL FROM `anon`, `PUBLIC`. GRANT SELECT TO `authenticated`.
- We store names only. We do not store wages, jobs, email or phone.

### D3. Name sync: `syncToastEmployees`

New file `supabase/functions/_shared/toastEmployeeSync.ts`.

- `GET https://ws-api.toasttab.com/labor/v1/employees` with the access token
  and the F11 header. One call returns all employees of the restaurant.
- Upsert into `toast_employees` with `onConflict: 'restaurant_id,toast_employee_guid'`.
- Result is one of: `ok`, `no_access` (HTTP 401 or 403), `error`.
- New columns on `toast_connections`:
  - `employees_synced_at timestamptz` — the time of the last try.
  - `employees_sync_status text CHECK IN ('ok','no_access','error')`.
- Call site: `processConnection` in `toast-bulk-sync`, after the token and
  before the orders (F10). Run it only when `employees_synced_at` is NULL or
  older than 24 hours. So the labor API gets at most one call per restaurant
  per day.
- Also call it from `toast-sync-data` (the manual sync) with the same 24-hour
  rule.
- A throw or a bad status inside `syncToastEmployees` is caught and logged.
  The order sync continues (U2).
- A 401 is not retried with a new token here. The order fetch already handles
  token refresh. The next day's run tries again.

### D4. `get_item_sales`: Toast employee

Change the `unified_sales` branch (F4):

```sql
LEFT JOIN public.toast_orders tor
  ON us.pos_system = 'toast'
 AND tor.restaurant_id = us.restaurant_id
 AND tor.toast_order_guid = us.external_order_id
LEFT JOIN public.toast_employees te
  ON te.restaurant_id = tor.restaurant_id
 AND te.toast_employee_guid = tor.server_guid
```

- `pos_employee_id` = `tor.server_guid` when `p_include_employee`.
- `pos_employee_name` = `te.display_name` when `p_include_employee`. NULL when
  the name is not known.
- `unknown_employee` = `us.pos_system = 'toast' AND tor.server_guid IS NULL`.
- `unknown_employee_lines` counts Focus and Toast (F5).
- Other POS systems keep NULL.
- New total `unnamed_employee_lines`: Toast lines with a GUID and no name.

### D5. MCP text

- `mcpItemSalesTool.ts` notes (F13): Toast is not in the "no employee split"
  list. New notes:
  - "Toast gives one server for each order. Every line on the order gets that server."
  - "N Toast lines have a server with no name. The employee_id is the Toast GUID."
  - "N Toast lines have no server (online orders)."
- `mcpWebToolDefs.ts` tool text (F14): say Focus and Toast have the employee.

### D6. Commissions: Toast as a second POS

- Migration: change the F6 CHECK to `pos_system IN ('focus','toast')`.
- `get_commission_lines` (F7): add a `toast` branch to `lines` from
  `unified_sales` + `toast_orders` (D4 join), with the same filters as D4.
  The `links` CTE partitions by `(pos_system, pos_employee_id)` and the join
  matches on both columns. Each result row gets `pos_system`.
- Item key: the same `commission_item_key(item_name)`. So one rule "Sm Rnd"
  matches the item on both POS systems.
- `list_pos_logins` (F8): return Toast logins too, with `pos_system` and the
  `toast_employees.display_name` as `pos_employee_name`. The key of a login is
  `(pos_system, pos_employee_id)`.
- `useSavePosLink` (F9): write `link.pos_system`, and filter the update on it.
  The type `PosLinkInput` gets `pos_system`.
- UI (`LoginMatchRow`, `PeopleTab`): when the name is NULL, show
  "Toast server" and the first 8 characters of the GUID. Show a small POS
  badge (`Focus` / `Toast`) only when the restaurant has both.
- `suggestEmployee`: no name means no suggestion. No other change.

### D7. Tests

- pgTAP: `toast_orders.server_guid` from `raw_json`; `toast_employees` RLS;
  `get_item_sales` Toast employee, name, NULL name, no server; the CHECK
  accepts `toast`; `get_commission_lines` with a Toast line, a Focus line and
  the same `pos_employee_id` on both POS systems; `list_pos_logins` Toast rows.
- Vitest: `syncToastEmployees` (ok, 403 → `no_access`, 500 → `error`, the
  24-hour skip); the MCP notes; `useSavePosLink` writes `pos_system`;
  the unnamed GUID label.

## 5. Not in scope

- Line-level credit. Toast has no server on a selection.
- Square, Clover, Revel, Shift4.
- A button to retry the name sync from the UI. The daily run retries.
- An owner message when `employees_sync_status = 'no_access'`. Follow-up.

## 6. Risks

| Risk | Effect | Control |
|------|--------|---------|
| The customer credentials have no labor scope (P5). | Names stay NULL. | U1 fallback: GUID + manual link. D3 status column shows the cause. |
| The table rewrite in D1 waits on a lock. | Migration fails. | `lock_timeout = '5s'`; run it again. |
| An employee left before the first name sync. | Old orders show the GUID. | Manual link. |
