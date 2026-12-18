# Toast order server: employee on Toast sales — design

Date: 2026-12-17. Branch: `feature/toast-order-server`. STE-aligned.
Revision 2: changed after the Phase 2.5 design review (section 8).

## 1. Goal

Give each Toast sale an employee, so that:

- `get_item_sales` returns `employee_id` and `employee_name` for Toast lines,
  as it does for Focus lines (PR #910).
- The commissions feature (PR #916) pays commission on Toast sales.

Limit: Toast has one server for each order (`order.server`). A selection
(line) has no server field (`docs/ToastDocumentation.md`, the `Selection`
schema). The order server gets the credit for every line on the order.

## 2. User decisions

| # | Decision |
|---|----------|
| U1 | Get names from the Toast labor API. When Toast refuses the call, keep the GUID. The manager links the GUID to an employee by hand on the commissions page. |
| U2 | A missing name never makes a report or a sync fail. |

## 3. Facts (current code)

| # | Fact | Source |
|---|------|--------|
| F1 | The processor writes the full Toast order to `toast_orders.raw_json`. | `supabase/functions/_shared/toastOrderProcessor.ts:119-134` |
| F2 | `toast_orders` is unique on `(restaurant_id, toast_order_guid)`. | `supabase/migrations/20251116100100_toast_integration.sql:46` |
| F3 | Toast sale rows in `unified_sales` set `external_order_id = toast_order_guid`. | `supabase/migrations/20260815090400_toast_rollup_watermark_skip.sql` (newest `sync_toast_to_unified_sales`) |
| F4 | `get_item_sales` reads non-Focus sales from `unified_sales` and returns NULL employee for them. | `supabase/migrations/20261210120100_get_item_sales.sql:119-142` |
| F5 | `get_item_sales` counts `unknown_employee_lines` for Focus only. | `supabase/migrations/20261210120100_get_item_sales.sql:174-175` |
| F6 | `pos_employee_links.pos_system` has `CHECK (pos_system IN ('focus'))`. The constraint name is `pos_employee_links_pos_system_check`. | `supabase/migrations/20261215120000_commissions_tables.sql:64` |
| F7 | `get_commission_lines` reads links with `pos_system = 'focus'`, partitions links by `pos_employee_id`, and reads lines from `focus_order_items` only. Flat rules count rows (`count(*) FILTER (WHERE net > 0)`). | `supabase/migrations/20261215120100_get_commission_lines.sql:140-205` |
| F8 | `list_pos_logins` reads links with `pos_system = 'focus'`. It uses `DISTINCT ON (pel.pos_employee_id)`. | `supabase/migrations/20261215120200_commission_helper_rpcs.sql:110-136` |
| F9 | `useSavePosLink` writes and updates links with `pos_system: 'focus'`. | `src/hooks/useCommissions.ts:443`, `:468` |
| F10 | The bulk sync gets a token, syncs orders, then the unified sales, for each connection. | `supabase/functions/toast-bulk-sync/index.ts:261-294` |
| F11 | Toast calls send the `Toast-Restaurant-External-ID` header. | `supabase/functions/toast-bulk-sync/index.ts:145` |
| F12 | The OAuth flow asks for `orders:read menus:read payments:read restaurant:read`. | `supabase/functions/toast-oauth/index.ts:69-74` |
| F13 | The employee endpoint needs the scope `labor.employees:read`. `labor:read` does not include employees. | `docs/ToastDocumentation.md:13015-13016` |
| F14 | The MCP notes say non-Focus sources have "no employee split". | `supabase/functions/_shared/mcpItemSalesTool.ts:214-216` |
| F15 | The MCP tool text says Toast has "no employee split". | `supabase/functions/_shared/mcpWebToolDefs.ts:541-545` |
| F16 | `get_item_sales` checks `view:pos_sales`. The commission tables check `view:payroll`. | `20261210120100_get_item_sales.sql:46`, `20261215120000_commissions_tables.sql:161` |
| F17 | The commission tables revoke from `anon`, `PUBLIC` and `authenticated`, then grant. | `20261215120000_commissions_tables.sql:216-221` |
| F18 | The commissions page shows the `no-pos` view when `focus_connected` is false. | `src/lib/commissions/commissionsPageState.ts:42`, `20261215120100_get_commission_lines.sql:100`, `:222` |
| F19 | Focus excludes voided orders from commission (`AND NOT fo.is_voided`). | `20261215120100_get_commission_lines.sql:168` |
| F20 | The UI keys a login by `pos_employee_id` alone in about 30 places. The list is in D7. | Frontend review, section 8 |

## 4. Production data (read-only queries, 2026-12-17)

| # | Fact | Query |
|---|------|-------|
| P1 | 3 Toast restaurants. 32,340 orders. 31,972 have `raw_json->'server'->>'guid'`. | `SELECT count(*) FILTER (WHERE raw_json->'server'->>'guid' IS NOT NULL) FROM toast_orders` |
| P2 | `server.externalId` is empty on all 31,972 orders. The order gives a GUID and no name. | `... WHERE NULLIF(raw_json->'server'->>'externalId','') IS NOT NULL` → 0 |
| P3 | At Alamo Ranch, all 368 orders with no server have `source = 'API'` (online orders). | `GROUP BY raw_json->>'source'` |
| P4 | No table stores Toast employee names. `pos_employee_links` has 18 rows, all `focus`. | `information_schema.tables`, `SELECT pos_system, count(*) FROM pos_employee_links GROUP BY 1` |
| P5 | `toast_orders` is 221 MB. `raw_json` is 4,770 bytes on average. | `pg_total_relation_size`, `avg(pg_column_size(raw_json))` |
| P6 | 1,317 orders have `voided = true`. 95 have `deleted = true`. | `(raw_json->>'voided')::boolean` |
| P7 | 13 `unified_sales` sale rows are on voided orders. 54 are on deleted orders. | join `unified_sales` → `toast_orders` |
| P8 | 2,819 of 124,176 item rows have `quantity > 1`. 10,756 have a `discount_amount`. | `toast_order_items` |

## 5. Design

### D1. Generated columns on `toast_orders`

Own migration file:

```sql
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE public.toast_orders
  ADD COLUMN IF NOT EXISTS server_guid text
    GENERATED ALWAYS AS (NULLIF(raw_json->'server'->>'guid', '')) STORED,
  ADD COLUMN IF NOT EXISTS order_voided boolean
    GENERATED ALWAYS AS (
      COALESCE((raw_json->>'voided')::boolean, false)
      OR COALESCE((raw_json->>'deleted')::boolean, false)) STORED;
COMMIT;
```

- No processor change and no backfill job. The past orders get the values
  when the ALTER runs (F1).
- The ALTER rewrites 221 MB (P5) under `ACCESS EXCLUSIVE`. The rewrite runs
  in a few seconds. The bulk sync runs every 2 hours, so a short block is
  safe. `lock_timeout` stops a long wait for the lock.
- The only writer is `toastOrderProcessor.ts:119`. Its column list does not
  name the new columns, so the upsert does not change.
- No new index. Readers join on the F2 unique key.

### D2. Table `toast_employees`

| Column | Type | Rule |
|--------|------|------|
| `restaurant_id` | uuid NOT NULL FK `restaurants` ON DELETE CASCADE | |
| `toast_employee_guid` | text NOT NULL | Toast `employee.guid`. |
| `display_name` | text NULL | Made in the edge function (D3). NULL when Toast gives no name. Never `''` (CHECK `display_name <> ''`). |
| `deleted` | boolean NOT NULL DEFAULT false | Toast `deleted`. |
| `synced_at` | timestamptz NOT NULL DEFAULT now() | |

- PRIMARY KEY `(restaurant_id, toast_employee_guid)`.
- We store the display name only. No wages, jobs, email or phone.
- RLS on. SELECT policy:
  `user_has_capability(restaurant_id,'view:pos_sales') OR user_has_capability(restaurant_id,'view:payroll')`.
  So staff and kiosk users cannot read the names (F16).
- No INSERT, UPDATE or DELETE policy. Only the service role writes.
- Grants as F17: REVOKE ALL FROM `anon`, `PUBLIC`, `authenticated`. Then
  GRANT SELECT TO `authenticated`.

### D3. Name sync: `syncToastEmployees`

New file `supabase/functions/_shared/toastEmployeeSync.ts`.

- `GET https://ws-api.toasttab.com/labor/v1/employees` with the access
  token and the F11 header. Use a 5-second timeout. One call gives all
  employees of the restaurant.
- Name rule: `chosenName` or `firstName`, then `lastName`. Trim. An empty
  result is NULL.
- One upsert call with an array, `onConflict: 'restaurant_id,toast_employee_guid'`.
- New columns on `toast_connections`:
  - `employees_synced_at timestamptz` — the time of the last try.
  - `employees_sync_status text CHECK IN ('ok','no_access','error')`.
- Status rule:
  - HTTP 2xx → `ok`.
  - HTTP 403 → `no_access`. The credentials have no `labor.employees:read` (F13).
  - HTTP 401, 5xx, timeout, bad body → `error`.
- Retry rule: after `ok` or `no_access`, wait 24 hours. After `error`, wait
  1 hour.
- Call sites: `processConnection` in `toast-bulk-sync`, after the token and
  before the orders (F10). Also `toast-sync-data` (manual sync). Both use
  the same retry rule.
- The function catches every error and logs it. The order sync continues (U2).
- Add `labor.employees:read` to the OAuth scope list (F12). Add it to the
  setup wizard text in `src/components/pos/ToastSetupWizard.tsx`.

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
- `pos_employee_name` = `te.display_name`. NULL when the name is not known.
- Totals (all for Toast only):
  - `unknown_employee_lines`: the order has no server (`tor.id IS NOT NULL AND tor.server_guid IS NULL`). Focus lines also count here, as today (F5).
  - `unnamed_employee_lines`: a GUID and no name.
  - `unmatched_order_lines`: no `toast_orders` row (`tor.id IS NULL`).
- Sales totals do not change. D4 does not add the void filter. P7 shows
  67 sale rows on voided orders. That is a defect in
  `sync_toast_to_unified_sales`, out of scope (section 6).

### D5. MCP text

- `mcpItemSalesTool.ts` (F14): delete Toast from the "no employee split"
  list. New notes:
  - "Toast gives one server for each order. Every line on the order gets that server."
  - "N Toast lines have a server with no name. The employee_id is the Toast GUID."
  - "N Toast lines have no server (online orders)."
  - "Toast employee names are not available. Add the labor.employees:read scope to the Toast credentials." (only when `employees_sync_status = 'no_access'`)
- `mcpWebToolDefs.ts` (F15): say that Focus and Toast have the employee.

### D6. Commissions SQL: Toast as a second POS

- Migration: `DROP CONSTRAINT IF EXISTS pos_employee_links_pos_system_check`,
  then `ADD CONSTRAINT ... CHECK (pos_system IN ('focus','toast'))` (F6).
- `get_commission_lines` (F7):
  - Add `pos_system` to the `links` partition, to `groups`, to the `priced`
    join and to each result row.
  - New Toast lines source. Read `toast_order_items` JOIN `toast_orders`, as
    the Focus branch reads `focus_order_items`. Do not read `unified_sales`.
    - `business_date` = `tor.order_date`.
    - `pos_employee_id` = `tor.server_guid`. `pos_employee_name` = `te.display_name`.
    - Filters: `NOT toi.is_voided`, `NOT tor.order_voided` (F19, P6),
      `toi.total_price > 0`.
    - `net` = `GREATEST(toi.total_price, 0)`. Toast `total_price` is already net of discounts (`toastOrderProcessor.ts:154`). Do not subtract `discount_amount` again.
    - `quantity` = `toi.quantity` (P8). The Focus branch keeps 1 for each row.
  - `groups` uses `sum(quantity) FILTER (WHERE net > 0)` for both POS systems.
  - A Toast line with no server gets the new status `online`. It earns no
    commission and does not count in `unknown_login_cents`.
  - New result flag: `toast_connected` (an active `toast_connections` row).
    `focus_item_feed` stays Focus only.
- `list_pos_logins` (F8): add `pos_system` to `DISTINCT ON`, the `sales`
  group and the `entries` join. Return Toast logins with
  `toast_employees.display_name` as `pos_employee_name`.
- `list_commission_item_candidates`: add Toast item names from
  `toast_order_items`.
- Item key: the same `commission_item_key(item_name)`. One rule matches the
  item on both POS systems. This is intended (section 7).

### D7. Commissions UI: the login key

- New helper `loginKey(login) = \`${pos_system}:${pos_employee_id}\`` in
  `src/lib/commissions/loginKey.ts`.
- Add `pos_system` to the types `PosLogin`, `CommissionLine` and
  `PosLinkInput` (`useCommissions.ts:39`, `:50`, `:87`).
- Use `loginKey` for every Map, Set, draft, saving id, React key, DOM id
  and `onChange` argument at these places:
  - `useCommissions.ts:443-480`: write `link.pos_system`. Filter the update
    on it. Select `pos_system` in the upsert result and key `saved` on both.
  - `versionGuard.ts:77-80`: `seenLinkVersion` matches on both fields.
  - `loginMatch.ts:32`, `:97`, `:136`: `linkInputForRow` copies `pos_system`.
  - `LoginMatchRow.tsx:33-51`, `LoginMatchStep.tsx:53-187`.
  - `PeopleTab.tsx:69-287`.
  - `commissionPayouts.ts:58-78`: `countUnmatchedNames` and the row key.
- Labels: one helper `posLoginTag(login)` replaces the fixed `Focus #` text at
  `loginMatch.ts:54-57`, `LoginMatchRow.tsx:40`, `PeopleTab.tsx:79` and
  `commissionPayouts.ts:67`.
  - Focus: `Focus #<id>` (no change).
  - Toast: `Toast server <first 8 GUID characters>` in `font-mono`. The full
    GUID goes in `title` and in the combobox `aria-label`.
  - `LoginMatchRow` also shows the sale count and the last sale date, so
    the manager can tell two unnamed servers apart.
- POS badge: show it only when the logins have two POS systems. Compute
  `hasBothPos` one time in `PeopleTab` and `LoginMatchStep`. Pass it as a
  boolean prop to the memo rows. Class:
  `text-[11px] px-1.5 py-0.5 rounded-md bg-muted text-muted-foreground`.
  The badge text is `Focus` or `Toast`. No POS colours.
- Combobox `aria-label`: `Employee for ${name} (${pos})`.
- Sort (`peopleTab.ts:20`): name, then `pos_system`, then `loginKey`.
- Page gate (F18): `commissionsPageState.ts` shows `no-pos` only when
  `focus_connected` and `toast_connected` are both false. Change
  `mergeCommissionLines.ts:15-16` and the `CommissionLinesResult` type
  (`useCommissions.ts:67-70`).
- Empty state for a Toast-only People list: "No Toast sales with a server yet."
- Name sync status: when `employees_sync_status = 'no_access'`, the People
  tab shows one line: "Toast does not send employee names. Add the
  labor.employees:read scope to your Toast API credentials, or link each
  server by hand."
- `suggestEmployee.ts:30-34` returns null for an empty name. `loginMatch.ts:69`
  passes `''` for a NULL name. So an unnamed server gets no suggestion.

### D8. Tests

- pgTAP:
  - `server_guid` and `order_voided` from `raw_json`.
  - `toast_employees`: a kiosk member reads 0 rows. A manager reads rows.
    The CHECK refuses `''`.
  - `get_item_sales`: a Toast line with a name, with a GUID only, with no
    server, and with no `toast_orders` row.
  - The CHECK accepts `toast`.
  - `get_commission_lines`: a Toast line, a Focus line, the same
    `pos_employee_id` on both POS systems (two rows, not one), a voided
    order (no commission), `quantity = 3` on a flat rule, a discount on a
    percent rule, a line with no server (`online`).
  - `list_pos_logins`: Toast rows and the same id on both POS systems.
- Vitest:
  - `syncToastEmployees`: 200 → `ok`; 403 → `no_access`; 401 and 500 →
    `error`; the 24-hour and 1-hour skips; a blank name → NULL.
  - The MCP notes.
  - The same id on both POS systems for `seenLinkVersion`, `knownLogins`,
    `employeeOptionsByLogin`, `countUnmatchedNames` and the payout row key.
  - `posLoginTag` for Focus and Toast. `useSavePosLink` writes `pos_system`.
  - `commissionsPageState` for a Toast-only restaurant.

## 6. Not in scope

- Line-level credit. Toast has no server on a selection.
- Square, Clover, Revel, Shift4.
- A UI button to retry the name sync. The sync retries on its own.
- The 67 `unified_sales` rows on voided or deleted Toast orders (P7). This
  is a separate defect in `sync_toast_to_unified_sales`. It changes sales
  totals, so it gets its own change.

## 7. Risks

| Risk | Effect | Control |
|------|--------|---------|
| The customer credentials have no `labor.employees:read` (F13). | Names stay NULL. | U1 fallback. The People tab and the MCP notes tell the owner the cause. |
| The D1 rewrite waits on a lock. | Migration fails. | `SET LOCAL lock_timeout = '5s'`. Run it again. |
| An employee left before the first name sync. | Old orders show the GUID. | Manual link. |
| One rule key matches an item name on both POS systems. | One rule pays on both. | Intended. A restaurant with two POS systems sells the same menu. |

## 8. Design review changes (revision 2)

| Finding | Change |
|---------|--------|
| Supabase M1: wrong scope | F13, D3 scope and wizard text, D7 status line. |
| Supabase M2: voided orders | D1 `order_voided`, D6 filters, P6. |
| Supabase M3: Toast base | D6 reads `toast_order_items` with quantity and discount. |
| Supabase M4, Frontend critical: login key | D6 SQL keys, D7 `loginKey`. |
| Supabase M5: name RLS | D2 capability policy. |
| Supabase M6: empty name | D2 name made in the edge function, CHECK `<> ''`. |
| Supabase M7: 24-hour rule | D3 status and retry rules. |
| Supabase M8: two "unknown" cases | D4 three totals. |
| Supabase m1–m8 | D1 `SET LOCAL` and own file, D2 grants, D6 constraint name, D6 `online` status, section 7, D3 batch upsert, D8, F3. |
| Frontend major: page gate | D7 page gate, D6 `toast_connected`. |
| Frontend major: labels, badge, sort | D7. |
| Frontend minor: badge style, aria, empty state | D7. |
