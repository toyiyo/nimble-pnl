# Toast Order Server Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. In this repository, Phases 4–9 run through the Workflow tool with `scriptPath` `<repo-root>/.claude/workflows/dev-build-and-ship.js`.

**Goal:** Give each Toast sale its order server, so that `get_item_sales` and the commissions feature work for Toast restaurants.

**Architecture:** A generated column reads the server GUID from `toast_orders.raw_json`. A new edge helper copies Toast employee names into `toast_employees`. The SQL readers join both. The commissions UI keys each login on `pos_system:pos_employee_id`.

**Tech Stack:** PostgreSQL (Supabase migrations, pgTAP), Deno edge functions, React 18 + TypeScript, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-17-toast-order-server-design.md` (revision 2). Section and item numbers below (D1–D8, F1–F20, P1–P8) refer to it.

## Global Constraints

- All text (comments, commit messages, UI copy) is STE-aligned English.
- Migrations: new files with timestamps after `20261215120200`. Use `20261217120000` … `20261217120500`, in the task order below.
- Grant pattern on new tables and RPCs: `REVOKE ALL … FROM anon, PUBLIC; REVOKE ALL … FROM authenticated;` then the GRANT (F17).
- Toast employee name visibility: `user_has_capability(restaurant_id,'view:pos_sales') OR user_has_capability(restaurant_id,'view:payroll')`.
- `display_name` is NULL or a non-empty trimmed string. Never `''`.
- Name sync status values: `'ok'`, `'no_access'`, `'error'`. Retry after 24 h for `ok` and `no_access`, after 1 h for `error`. HTTP timeout 5 s.
- Toast commission line: `net = GREATEST(total_price, 0)` (total_price is already net of discounts), `quantity = toi.quantity`, exclude `toi.is_voided` and `tor.order_voided`.
- UI: semantic tokens only. Badge class `text-[11px] px-1.5 py-0.5 rounded-md bg-muted text-muted-foreground`.
- Stage files by explicit path. Never `git add -A`.
- Regenerate types after the schema tasks (`/sync-types`): `src/integrations/supabase/types.ts`, `src/types/supabase.ts`.

## Review Focus

1. **The same `pos_employee_id` on Focus and Toast in one restaurant.** Two logins, two links, two commission rows. Pinned in Task 4 (SQL) and Task 7 (UI).
2. **A Toast order that Toast later voids or deletes.** No commission for its lines. Pinned in Task 1 (`order_voided`) and Task 4.
3. **Toast refuses the employee call (403) for every restaurant today** (F12 scope is missing). Reports still return the GUID, the owner sees the cause. Pinned in Task 2 and Task 8.
4. **A restaurant with Toast only.** The commissions page opens, not the `no-pos` view. Pinned in Task 8.
5. **A Toast item with `quantity = 3` on a flat rule.** Commission is 3 × rate, not 1 × rate. Pinned in Task 4.

---

### Task 1: Schema — generated columns, `toast_employees`, sync status columns

**Files:**
- Create: `supabase/migrations/20261217120000_toast_orders_server_guid.sql` (D1 only, its own file)
- Create: `supabase/migrations/20261217120100_toast_employees.sql` (D2, plus the two `toast_connections` columns from D3)
- Test: `supabase/tests/toast_order_server.test.sql`

**Interfaces:**
- Produces: `toast_orders.server_guid text`, `toast_orders.order_voided boolean` (generated, stored).
- Produces: table `public.toast_employees(restaurant_id uuid, toast_employee_guid text, display_name text NULL, deleted boolean, synced_at timestamptz)`, PK `(restaurant_id, toast_employee_guid)`, CHECK `display_name <> ''`.
- Produces: `toast_connections.employees_synced_at timestamptz NULL`, `toast_connections.employees_sync_status text NULL CHECK IN ('ok','no_access','error')`.

- [ ] **Step 1: Write the failing pgTAP test** `toast_order_server.test.sql` with:
  - `is(server_guid, 'g-1')` for `raw_json = '{"server":{"guid":"g-1"}}'`; `is(server_guid, NULL)` for `{"server":{"guid":""}}` and for `{}`.
  - `is(order_voided, true)` for `{"voided":true}` and for `{"deleted":true}`; `false` for `{}`.
  - `throws_ok` an insert into `toast_employees` with `display_name = ''` (SQLSTATE `23514`).
  - RLS: as a kiosk member of the restaurant, `is((SELECT count(*) FROM toast_employees), 0::bigint)`; as a manager, count is 1.
  - As `authenticated`, `throws_ok` an INSERT into `toast_employees` (`42501`).
  - `throws_ok` an UPDATE of `toast_connections.employees_sync_status` to `'bad'` (`23514`).
- [ ] **Step 2: Run** `npm run test:db -- supabase/tests/toast_order_server.test.sql`. Expected: FAIL, column `server_guid` does not exist.
- [ ] **Step 3: Write the two migrations.** The D1 file is exactly the block in spec D1 (`BEGIN; SET LOCAL lock_timeout = '5s'; ALTER … ; COMMIT;`). The D2 file creates the table, enables RLS, adds the one SELECT policy from Global Constraints, applies the grant pattern with `GRANT SELECT … TO authenticated`, and adds the two `toast_connections` columns.
- [ ] **Step 4: Run** `npm run db:reset && npm run test:db -- supabase/tests/toast_order_server.test.sql`. Expected: PASS.
- [ ] **Step 5: Commit** the two migrations and the test file.

### Task 2: Edge helper `syncToastEmployees`

**Files:**
- Create: `supabase/functions/_shared/toastEmployeeSync.ts`
- Modify: `supabase/functions/toast-bulk-sync/index.ts:261-294` (call it in `processConnection`, after the token, before the orders)
- Modify: `supabase/functions/toast-sync-data/index.ts` (call it after the access token is ready, before the order fetch)
- Test: `tests/unit/toastEmployeeSync.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export type ToastEmployeeSyncStatus = 'ok' | 'no_access' | 'error';
  export function toastDisplayName(e: { chosenName?: string|null; firstName?: string|null; lastName?: string|null }): string | null;
  export function shouldSyncEmployees(now: Date, syncedAt: string | null, status: ToastEmployeeSyncStatus | null): boolean;
  export async function syncToastEmployees(args: {
    supabase: SupabaseClient; connectionId: string; restaurantId: string;
    toastRestaurantGuid: string; accessToken: string;
    syncedAt: string | null; status: ToastEmployeeSyncStatus | null;
    fetchImpl?: typeof fetch; now?: Date;
  }): Promise<{ skipped: boolean; status?: ToastEmployeeSyncStatus; count?: number }>;
  ```
- `syncToastEmployees` never throws.

- [ ] **Step 1: Write the failing tests:**
  - `toastDisplayName({chosenName:'Jo', firstName:'Joanna', lastName:'Ruiz'})` → `'Jo Ruiz'`; `({firstName:' Ana ', lastName:null})` → `'Ana'`; `({firstName:'  ', lastName:''})` → `null`.
  - `shouldSyncEmployees`: `null` syncedAt → true; `ok` 23 h ago → false; `ok` 25 h ago → true; `no_access` 23 h ago → false; `error` 59 min ago → false; `error` 61 min ago → true.
  - `syncToastEmployees` with a fake `fetchImpl`: 200 with 2 employees → one `upsert` call with an array of 2 rows and `onConflict: 'restaurant_id,toast_employee_guid'`, status `ok`; 403 → `no_access`, no upsert; 401 and 500 → `error`; `fetchImpl` that rejects (abort) → `error`; in all four the `toast_connections` update writes `employees_sync_status` and `employees_synced_at`. The request URL is `https://ws-api.toasttab.com/labor/v1/employees` with header `Toast-Restaurant-External-ID`.
  - A skip case: status `ok` 1 h ago → `{skipped:true}` and `fetchImpl` is not called.
- [ ] **Step 2: Run** `npx vitest run tests/unit/toastEmployeeSync.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement** the helper. Use `AbortController` with a 5000 ms timeout. Catch every error, `console.error` it, and write `error`.
- [ ] **Step 4: Wire the two call sites.** Read `employees_synced_at` and `employees_sync_status` in the connection SELECT. Do not `await` a result that can stop the order sync; the helper does not throw, so a plain `await` is safe.
- [ ] **Step 5: Run** the test file and `npm run typecheck`. Expected: PASS.
- [ ] **Step 6: Commit.**

### Task 3: `get_item_sales` — Toast employee and three counts

**Files:**
- Create: `supabase/migrations/20261217120200_get_item_sales_toast_server.sql` (`CREATE OR REPLACE` of the function in `20261210120100_get_item_sales.sql`, same signature and grants)
- Test: `supabase/tests/get_item_sales.test.sql` (add cases, raise `plan(N)`)

**Interfaces:**
- Consumes: Task 1 columns and table.
- Produces: result rows have `pos_employee_id = tor.server_guid` and `pos_employee_name = te.display_name` for Toast. Totals add `unnamed_employee_lines int` and `unmatched_order_lines int`. `unknown_employee_lines` also counts Toast lines whose order has no server.

- [ ] **Step 1: Add failing cases** for one Toast restaurant with four `unified_sales` rows: (a) order with server `g-1` and a `toast_employees` name `'Ana Ruiz'` → `employee_id='g-1'`, `employee_name='Ana Ruiz'`; (b) server `g-2`, no name → `employee_id='g-2'`, name NULL; (c) order with no server; (d) `external_order_id` with no `toast_orders` row. Assert `unknown_employee_lines=1`, `unnamed_employee_lines=1`, `unmatched_order_lines=1`. Assert sales totals equal the sum of all four rows (no void filter).
- [ ] **Step 2: Run** `npm run test:db -- supabase/tests/get_item_sales.test.sql`. Expected: FAIL.
- [ ] **Step 3: Write the migration** with the two LEFT JOINs from spec D4 in the `unified_sales` branch (F4, `:119-142`).
- [ ] **Step 4: Run** the test. Expected: PASS. Also run the existing Focus cases in the same file: PASS.
- [ ] **Step 5: Commit.**

### Task 4: Commission SQL — Toast as a second POS

**Files:**
- Create: `supabase/migrations/20261217120300_pos_employee_links_toast.sql` (`DROP CONSTRAINT IF EXISTS pos_employee_links_pos_system_check`, then `ADD CONSTRAINT pos_employee_links_pos_system_check CHECK (pos_system IN ('focus','toast'))`)
- Create: `supabase/migrations/20261217120400_get_commission_lines_toast.sql` (`CREATE OR REPLACE get_commission_lines`)
- Create: `supabase/migrations/20261217120500_commission_helper_rpcs_toast.sql` (`CREATE OR REPLACE list_pos_logins`, `list_commission_item_candidates`)
- Test: `supabase/tests/get_commission_lines.test.sql`, `supabase/tests/commission_helper_rpcs.test.sql`, `supabase/tests/commissions_tables.test.sql`

**Interfaces:**
- Consumes: Task 1.
- Produces: every `get_commission_lines` row and every `list_pos_logins` row has `pos_system text` (`'focus'|'toast'`). `get_commission_lines` result adds `toast_connected boolean`. A Toast line with no server has status `'online'`, earns 0, and is not in `unknown_login_cents`.

- [ ] **Step 1: Add failing pgTAP cases:**
  - `commissions_tables`: `lives_ok` insert of a link with `pos_system='toast'`; `throws_ok` with `'square'`.
  - `get_commission_lines`, one restaurant with Focus and Toast:
    - Focus login `'17'` and Toast server `'17'` linked to two different employees → two rows, each to its own employee.
    - Toast item `quantity=3`, flat rule rate 4 → commission 12.
    - Toast item `total_price=15`, `discount_amount=5`, percent rule 10 → commission 1.50.
    - Toast line on an order with `raw_json.voided=true` → no row. Line with `is_voided=true` → no row.
    - Toast line on an order with no server → status `'online'`, commission 0, `unknown_login_cents` unchanged.
    - `toast_connected = true` when an active `toast_connections` row exists.
  - `commission_helper_rpcs`: `list_pos_logins` returns Focus `'17'` and Toast `'17'` as two rows with their `pos_system`; Toast row name from `toast_employees`. `list_commission_item_candidates` includes a Toast item name.
- [ ] **Step 2: Run** the three test files. Expected: FAIL.
- [ ] **Step 3: Write the three migrations.** Follow spec D6. Put `pos_system` in the `links` PARTITION BY, the `groups` GROUP BY, the `priced` join, `DISTINCT ON`, the `sales` group and the `entries` join. Change `groups` to `sum(quantity) FILTER (WHERE net > 0)`; the Focus source sets `quantity = 1`. Keep the existing grants.
- [ ] **Step 4: Run** the three test files and the full `npm run test:db`. Expected: PASS.
- [ ] **Step 5: Commit.**

### Task 5: Regenerate types

**Files:**
- Modify: `src/integrations/supabase/types.ts`, `src/types/supabase.ts`

- [ ] **Step 1: Run** the `sync-types` skill against the local database after `npm run db:reset`.
- [ ] **Step 2: Run** `npm run typecheck`. Expected: PASS, or only errors in files that Tasks 7–8 change. Fix those in Tasks 7–8.
- [ ] **Step 3: Commit** the two type files.

### Task 6: MCP text

**Files:**
- Modify: `supabase/functions/_shared/mcpItemSalesTool.ts:214-216`
- Modify: `supabase/functions/_shared/mcpWebToolDefs.ts:541-545`
- Test: `tests/unit/mcpItemSalesTool.test.ts`

**Interfaces:**
- Consumes: Task 3 totals `unnamed_employee_lines`, `unmatched_order_lines`; `toast_connections.employees_sync_status`.

- [ ] **Step 1: Add failing tests:** a Toast result with `unnamed_employee_lines=4` gives the note `"4 Toast lines have a server with no name. The employee_id is the Toast GUID."`; `unknown_employee_lines=2` on Toast gives `"2 Toast lines have no server (online orders)."`; status `no_access` gives the scope note from spec D5; Toast no longer appears in the "no employee split" note.
- [ ] **Step 2: Run** `npx vitest run tests/unit/mcpItemSalesTool.test.ts`. Expected: FAIL.
- [ ] **Step 3: Change** the notes and the tool text to the exact strings in spec D5.
- [ ] **Step 4: Run** the test. Expected: PASS.
- [ ] **Step 5: Commit.**

### Task 7: Commissions UI — login key, labels, badge

**Files:**
- Create: `src/lib/commissions/loginKey.ts`
- Modify: `src/hooks/useCommissions.ts:39,50,87,443-480`
- Modify: `src/lib/commissions/versionGuard.ts:77-80`, `loginMatch.ts:32,54-57,69,97,136`, `commissionPayouts.ts:58-78`, `peopleTab.ts:20`
- Modify: `src/components/commissions/LoginMatchRow.tsx`, `LoginMatchStep.tsx`, `PeopleTab.tsx` (line lists in spec D7)
- Test: `tests/unit/loginKey.test.ts`, `commissionVersionGuard.test.ts`, `loginMatch.test.ts`, `commissionPayouts.test.ts`, `commissionPeopleTab.test.ts`, `useCommissions.test.ts`

**Interfaces:**
- Consumes: Task 4 `pos_system` on `PosLogin` and `CommissionLine`.
- Produces:
  ```ts
  export type PosSystem = 'focus' | 'toast';
  export function loginKey(l: { pos_system: PosSystem; pos_employee_id: string }): string; // 'toast:abc'
  export function posLoginTag(l: { pos_system: PosSystem; pos_employee_id: string }): string; // 'Focus #17' | 'Toast server 1a2b3c4d'
  export function hasBothPos(logins: readonly { pos_system: PosSystem }[]): boolean;
  ```
  `PosLinkInput` gets `pos_system: PosSystem`.

- [ ] **Step 1: Write failing tests:**
  - `loginKey({pos_system:'toast',pos_employee_id:'17'})` → `'toast:17'`. `posLoginTag` Focus `'17'` → `'Focus #17'`; Toast `'1a2b3c4d-5e6f'` → `'Toast server 1a2b3c4d'`. `hasBothPos` true only with both.
  - Same id `'17'` on both POS systems: `seenLinkVersion` returns the right link for each; `knownLogins` and `employeeOptionsByLogin` keep two entries; `countUnmatchedNames` counts two; payout row keys differ.
  - `useSavePosLink` sends `pos_system: 'toast'` for a Toast row and filters its update on `pos_system`.
  - People tab sort: equal names sort by `pos_system`, then `loginKey`.
- [ ] **Step 2: Run** the six test files. Expected: FAIL.
- [ ] **Step 3: Implement** `loginKey.ts`, then replace every key, label and the hardcoded `'focus'` at the cited lines. In `PeopleTab` and `LoginMatchStep`, compute `hasBothPos` once and pass a boolean prop to the memo rows. Render the badge (class in Global Constraints) only when it is true. Toast tags use `font-mono` with the full GUID in `title`. Combobox `aria-label` is `` `Employee for ${name} (${pos})` ``. `LoginMatchRow` shows the sale count and the last sale date.
- [ ] **Step 4: Run** the six test files and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit.**

### Task 8: Commissions page gate, status line, OAuth scope

**Files:**
- Modify: `src/lib/commissions/commissionsPageState.ts:42`, `src/lib/commissions/mergeCommissionLines.ts:15-16`, `src/hooks/useCommissions.ts:67-70`
- Modify: `src/components/commissions/PeopleTab.tsx` (empty state and status line)
- Modify: `supabase/functions/toast-oauth/index.ts:69-74` (add `labor.employees:read`)
- Modify: `src/components/pos/ToastSetupWizard.tsx` (scope list text)
- Modify: `src/hooks/useToastConnection.ts` (select `employees_sync_status`)
- Test: `tests/unit/commissionsPageState.test.ts`, `tests/unit/mergeCommissionLines.test.ts`

- [ ] **Step 1: Write failing tests:** `focusConnected=false, toastConnected=true` → not `'no-pos'`; both false → `'no-pos'`. `mergeCommissionLines` carries `toast_connected` (true if any page has it).
- [ ] **Step 2: Run** both files. Expected: FAIL.
- [ ] **Step 3: Implement.** Copy, exact:
  - Empty Toast People list: `No Toast sales with a server yet.`
  - Status `no_access`: `Toast does not send employee names. Add the labor.employees:read scope to your Toast API credentials, or link each server by hand.` (`text-[13px] text-muted-foreground`).
- [ ] **Step 4: Run** both files, `npm run typecheck`, `npm run lint`. Expected: PASS.
- [ ] **Step 5: Commit.**

### Task 9: Full verification

- [ ] **Step 1: Run** `npm run test`, `npm run test:db`, `npm run typecheck`, `npm run lint`, `npm run build`. Expected: all PASS.
- [ ] **Step 2:** In the preview, open the commissions page for a seeded Toast-only restaurant. Confirm the People tab lists Toast servers with the tag, and no badge. Seed one Focus login too and confirm the badge shows.
