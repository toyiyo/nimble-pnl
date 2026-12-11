# MCP tool `get_item_sales`: design

Date: 2026-12-10. Branch: `claude/mcp-get-item-sales-tool-8qrex4`. STE-aligned.
Revision 2: the Phase 2.5 review findings are in this text (§8).

## 1. Goal

Add the connector tool
`get_item_sales(restaurant_id, start_date, end_date, item_filter[], group_by, include_modifiers, include_employee)`.

The tool returns the quantity and the sales of every item and modifier that
matches a filter. It has no top-N limit. A filter is a case-insensitive
substring, for example `"waffle"`, `"rnd"`, `"rect"`, `"cupcake"`.
`include_employee` splits each count by the POS login. The commission payouts
use this split.

## 2. Decisions from the user (2026-12-10)

| # | Question | Answer |
|---|----------|--------|
| U1 | POS scope | Focus: items, all modifiers, employee. Other POS: items from `unified_sales` only. The result says that modifiers and employee are not available for them. |
| U2 | Employee identity | The Focus POS login id and name, as the POS sends them. No mapping to `employees`. |
| U3 | Old days | Re-read the last 90 days, so that old days get the employee. |
| U4 | Big results | Page with a cursor. The tool never drops a row. |

## 3. Facts about the existing code

| # | Fact | Source |
|---|------|--------|
| F1 | `focus_order_items` has one row per item line or modifier line, with `is_modifier`, `parent_key`, `price`, `name`, `discount_amount`. It has no quantity column and no employee column. | `supabase/migrations/20260701120000_focus_transactions.sql:46-69` |
| F2 | The Focus feed sends `OwnerID` and `OwnerName` on each `CheckItemRecord`. A modifier line has `<ItemKey>` (its parent) and `<Level>1</Level>`, and no `<FlagsSub>`. The sample has the item `Lg Rnd Custom` ($39.99), the $1.99 modifier `Waffle Bowl`, and a marker line `End of item` with no price. | `tests/fixtures/focus-datafeed-sample.xml` |
| F3 | `parseItem` reads `Key`, `RecordNumber`, `ID`, `GuestCheckName`, `ReportGroupID`, `Price`, `ItemKey`, `FlagsSub`, `FlagsKitchenComment`, `DiscountAmount`. It drops `OwnerID` and `OwnerName`. `isModifier` is `FlagsSub === 'Y'`, so it is false for the real sample. | `supabase/functions/_shared/focusDatafeedParser.ts:125-138` |
| F4 | `upsertItems` writes the parsed lines with one upsert per check, on conflict `(restaurant_id, business_date, focus_check_id, item_key)`. It skips kitchen-comment lines (customer PII). No code deletes `focus_order_items` rows. | `supabase/functions/_shared/focusTransactionSyncHandler.ts:204-239` |
| F5 | The Focus sale row in `unified_sales` has quantity 1 and total = `price`. The sync takes a line only when `price IS NOT NULL AND price != 0 AND NOT _focus_is_fee_item(name)`. A voided check has no sale rows. | `supabase/migrations/20260719154500_focus_fee_classification.sql:214-223`, `:287-304` |
| F6 | `_focus_is_fee_item(text)` is IMMUTABLE SQL, reads no table, and is not SECURITY DEFINER. Only `service_role` can execute it. | `20260719154500_focus_fee_classification.sql:16-28` |
| F7 | `focus_orders` has `is_voided` and the unique key `(restaurant_id, business_date, focus_check_id)`. | `src/integrations/supabase/types.ts` (`focus_orders.Row`), `20260701120000_focus_transactions.sql:33-35` |
| F8 | Every member of the restaurant can SELECT `focus_order_items` and `unified_sales`. | `20260701120000_focus_transactions.sql:153-161`, `supabase/migrations/20251031010736_41ce38d5-19a1-4945-8e83-c886ebc471f3.sql:13-23` |
| F9 | `split_pos_sale` keeps the base row and adds child rows (`parent_sale_id` = base). Each child copies the full `quantity` and gets the name `item_name || ' - ' || description`. The children add up to the base `total_price`. | `supabase/migrations/20251122170000_fix_split_pos_sale_cleanup.sql:108-118` |
| F10 | The incremental Focus sync skips a Lynk connection while `initial_sync_done` is false. | `supabase/migrations/20260704200320_focus_sync_frequency.sql:53`, `supabase/functions/_shared/focusBulkSyncHandler.ts:232-238` |
| F11 | `focus-backfill-sync` reads connections with `is_active`, `initial_sync_done = false`, and an `api_key`. It runs `processBackfillBatch` (cursor 0 = yesterday, 5 days for each connection) and writes the cursor with a compare-and-set on the read cursor. | `supabase/functions/_shared/focusBackfillSyncHandler.ts:171-185`, `:294-306`, `supabase/functions/_shared/focusBackfillBatch.ts:39`, `:113` |
| F12 | The incremental Lynk sync reads today and, when it is stale, yesterday. | `supabase/functions/_shared/focusBulkSyncHandler.ts:287-294` |
| F13 | The web tools have one table with the gate and the module of each tool. A gate is a capability or a role. | `supabase/functions/_shared/mcpWebToolDefs.ts:26-29`, `:545-567` |
| F14 | `runWebTool` sends a call to the runner of its group. The dispatcher calls `webToolGateDenial` before it reads data. | `supabase/functions/_shared/mcpWebTools.ts:27-70`, `supabase/functions/ai-execute-tool/index.ts:3947` |
| F15 | `view:pos_sales` is held by owner, manager, operations_manager, chef, and collaborator_operations_manager. | `supabase/migrations/20260723120000_add_collaborator_operations_manager_role.sql:133` |
| F16 | The connector cuts a tool text at 40,000 characters. | `supabase/functions/_shared/mcpHandler.ts:40`, `:280-281` |
| F17 | The connector shows a title for each tool from a map. | `supabase/functions/_shared/mcpHandler.ts:64` |
| F18 | PostgREST returns at most 1,000 rows from one request. | `supabase/config.toml:9` |

## 4. Design

### D1. Store the POS login on each Focus line

- Migration 1: add `pos_employee_id text` and `pos_employee_name text` (both
  nullable, no default, so no table rewrite) to `focus_order_items`. The
  migration starts with `SET lock_timeout = '5s'`.
- `parseItem` reads `OwnerID` and `OwnerName` into `ownerId` and `ownerName`.
- `upsertItems` writes them into the two new columns.
- A line with no `OwnerID` gets NULL. The tool shows NULL as the employee
  `unknown`.

The item line is the correct level. Each line keeps the login that rang it (F2).

### D2. Fill the 90 old days with a separate cursor (U3)

The first design reset `initial_sync_done`. That stops the incremental sync
for each Focus restaurant until its re-read ends (F10). So this design does
not touch `initial_sync_done`.

- Migration 1 adds to `focus_connections`:
  `owner_backfill_cursor int NOT NULL DEFAULT 0` and
  `owner_backfill_done boolean NOT NULL DEFAULT false`.
- `focus-backfill-sync` gets a second loop after its main loop. The second
  loop uses the wall time that is left, for at most 2 connections. It reads
  connections with `is_active`, `api_key IS NOT NULL`, `initial_sync_done`,
  `NOT owner_backfill_done`, and `connection_status <> 'error'`, oldest
  `last_sync_time` first. A connection in error makes no progress and keeps an
  old `last_sync_time`, so without the skip it would hold a slot on each tick.
- For each connection it calls `processBackfillBatch` with
  `syncCursor = owner_backfill_cursor`. The upsert (F4) fills the login on the
  existing lines. It does not change any other value.
- Final pass: when the cursor reaches 90, one more step re-reads cursor 0
  (yesterday). Then it sets `owner_backfill_done`.
- It writes only `owner_backfill_cursor` and `owner_backfill_done`, with a
  compare-and-set on the read `owner_backfill_cursor`. It does not write
  `connection_status`, `last_error`, `sync_cursor`, `initial_sync_done`, or
  `last_sync_time`. An error is logged, and the next tick tries the same day.
- It does not run the `unified_sales` rollup. The re-read changes no value
  that the rollup reads.

Why this order is safe:
- The second loop is in the new edge code. It cannot run before the new
  parser deploys, so a re-read never uses the old parser.
- An old edge worker can still run for a few minutes after the deploy. It can
  add a new line of today or yesterday with no login (F12). An upsert that
  omits the new columns keeps their values on existing lines. The final pass
  re-reads yesterday at least 18 ticks (90 minutes) after the first tick, so
  it fills such a line. The TLA+ model in §5 checks this.
- A new connection gets `owner_backfill_done = false` too. After its first
  backfill ends, the second loop re-reads its 90 days one time. The cost is
  accepted: it is the safe choice when the connection row is made before the
  deploy.

Cost: about 90 Lynk day requests for each Focus connection, one time, at
most 2 connections each 5 minutes. The incremental sync runs the whole time.

### D3. One SQL function does the totals and the pages

`public.get_item_sales(p_restaurant_id uuid, p_start_date date, p_end_date date,
p_filters text[], p_group_by text, p_include_modifiers boolean,
p_include_employee boolean, p_offset int, p_limit int) RETURNS jsonb`

- `LANGUAGE plpgsql STABLE SECURITY INVOKER`, `SET search_path = public`.
  RLS of the caller applies (F8).
- It returns one `jsonb` value, so the 1,000-row cap of F18 does not apply.
- EXECUTE for `authenticated` only. REVOKE from `PUBLIC` and `anon`.
- `GRANT EXECUTE ON _focus_is_fee_item(text) TO authenticated` (F6). The
  function is pure and reads no table.
- Checks, in this order:
  - `user_has_capability(p_restaurant_id, 'view:pos_sales')` is false:
    raise `42501`. Without this check, any member could read the sales of each
    login with the REST API, because the table RLS lets every member read (F8).
  - `p_group_by` not in (`day`, `week`), `p_end_date < p_start_date`, a span
    over 93 days, `p_offset < 0`, or `p_limit` not in 1..1000: raise `22023`.

The result:

```json
{ "total_rows": 0,
  "totals": { "quantity": 0, "sales": 0, "discounts": 0, "unknown_employee_lines": 0 },
  "sources": ["focus"],
  "rows": [ { "period_start": "...", "source": "...", "line_type": "...",
              "item_name": "...", "parent_item_name": null,
              "pos_employee_id": null, "pos_employee_name": null,
              "quantity": 0, "sales": 0, "discounts": 0 } ] }
```

`rows` holds the groups from `p_offset`, at most `p_limit`. `total_rows` and
`totals` cover all groups. `sources` lists the sources with at least one line
in the range.

| Column | Meaning |
|--------|---------|
| `period_start` | The day, or the Monday of the ISO week: `date_trunc('week', d::timestamp)::date`. |
| `source` | `focus`, or the `pos_system` of `unified_sales`. |
| `line_type` | `item` or `modifier` (an output constant for the other POS). |
| `item_name` | The line name. |
| `parent_item_name` | For a modifier: the name of its parent line. Else NULL. |
| `pos_employee_id`, `pos_employee_name` | Only when `p_include_employee`. Else NULL. |
| `quantity` | Focus: count of lines. Other POS: `SUM(quantity)`. |
| `sales` | Focus: `SUM(COALESCE(price, 0))`. Other POS: `SUM(total_price)`. |
| `discounts` | Focus: `SUM(discount_amount)`. Focus sends it as a negative number. Other POS: 0. |

**Focus part.** `focus_order_items foi` joined to `focus_orders fo` on the
unique key (F7). A line is a modifier when
`foi.parent_key IS NOT NULL OR foi.is_modifier` (F2, F3). The filters:
- `business_date` in the range,
- `NOT fo.is_voided`,
- `NOT _focus_is_fee_item(foi.name)` (same rule as F5),
- `lower(foi.name) <> 'end of item'` (the marker line of F2),
- an item line needs `price IS NOT NULL AND price <> 0` (same rule as F5),
- a modifier line is in only when `p_include_modifiers`. It can have a NULL or
  zero price. This is the point of U1: `unified_sales` drops these lines (F5).

The parent name comes from a LEFT JOIN on `(restaurant_id, business_date,
focus_check_id, item_key = parent_key)`.

So with modifiers off, the Focus item lines are the same lines as the Focus
sale rows of `unified_sales`, except that a priced modifier is not counted
as an item.

**Other POS part.** `unified_sales us` with `us.pos_system <> 'focus'`,
`us.adjustment_type IS NULL`, `lower(coalesce(us.item_type, 'sale')) = 'sale'`,
and `us.parent_sale_id IS NULL`. The base row of a split sale keeps the
original name, quantity, and total, so a split does not change the counts
(F9). No employee, no modifier.

**Filter.** A line matches when `p_filters` is empty or NULL, or when its own
name matches one filter: `name ILIKE '%' || f || '%'`. The function escapes
`\`, `%`, and `_` in each filter, so a filter is a plain substring. A modifier
matches on its own name, not on the parent name.

**Sort.** `period_start, source, line_type, item_name, parent_item_name,
pos_employee_name, pos_employee_id`, with NULLS FIRST. The sort is total, so
the pages are stable while the data does not change.

### D4. The tool: a web tool with the `view:pos_sales` gate

- New module `supabase/functions/_shared/mcpItemSalesTool.ts`, group
  `item_sales`, in the table of F13. Gate: `{ capability: 'view:pos_sales' }`.
- The `WebToolGate` capability type adds `view:pos_sales`.
- The tool only reads, so it is not in `WEB_WRITE_TOOL_NAMES`.
- `mcpHandler.ts` gets the title `Get item sales` (F17).

**Arguments.**

| Arg | Rule | Default |
|-----|------|---------|
| `start_date`, `end_date` | Real `YYYY-MM-DD`. End not before start. Span at most 93 days. | Required. |
| `item_filter` | Array of 0–20 strings. Each is trimmed, 1–100 characters. | `[]` (all items) |
| `group_by` | `day` or `week`. | `day` |
| `include_modifiers` | Boolean. | `true` |
| `include_employee` | Boolean. | `true` |
| `cursor` | The `next_cursor` of the last page. | none |

A bad arg gives the in-band `INVALID_ARGUMENTS` error. The SQL `22023` also
gives `INVALID_ARGUMENTS`. The SQL `42501` gives `TOOL_PERMISSION_DENIED`.

**Output (compact columns, like `get_hourly_sales`).**

```json
{
  "window": { "start_date": "...", "end_date": "...", "group_by": "day" },
  "filters": ["waffle"],
  "columns": ["period", "source", "type", "item", "parent_item",
              "employee_id", "employee_name", "quantity", "sales", "discounts"],
  "rows": [["2026-12-01","focus","modifier","Waffle Bowl","Gotta HI CYO","17","ANA",12,23.88,0]],
  "totals": { "quantity": 0, "sales": 0, "discounts": 0, "rows": 0 },
  "page": { "rows_in_page": 0, "total_rows": 0, "next_cursor": null },
  "notes": []
}
```

- `totals` covers all rows of all pages, so one page gives the totals.
- When `include_employee` is false, the employee columns are not in
  `columns` and not in the rows.
- `notes` says: Focus sales are gross line prices; discounts are separate and
  negative; a modifier has its own row and its price is not in the item row;
  a non-Focus POS has no modifier and no employee split; the number of lines
  with an `unknown` employee, when it is not 0; the rows can move between
  pages when the data changes.

### D5. Pages (U4)

- The handler calls the SQL function with `p_offset` from the cursor and
  `p_limit = 500`. The aggregation runs once for each page, in SQL. The span
  cap of 93 days bounds its cost.
- The handler adds rows to the page while the complete page JSON (header,
  filters, rows, totals, notes) stays under 38,000 characters. The rest of the
  40,000 limit (F16) is for the response wrapper. When it stops before row
  500, the next offset is the first row that it did not add. (PR #910 review:
  the first version counted only the rows, and escaped filters could push a
  page past 40,000.)
- `next_cursor` is base64 JSON `{ "o": <offset>, "h": <args hash> }`. The hash
  covers all args except `cursor`. A cursor with another hash, or a bad
  cursor, gives `INVALID_ARGUMENTS`.

### D6. Not in scope

- Modifiers and employee for Toast, Square, Clover, Revel, Shift4 (U1).
- A map from the POS login to an EasyShiftHQ employee (U2).
- A web UI for item sales.
- Restaurants on the dormant Focus daily-report path (`api_key IS NULL`) get
  no Focus rows. Their `unified_sales` rows are `pos_system = 'focus'`
  aggregates with no item detail. A note says this when such a connection
  exists.

## 5. TLA+ check

D2 adds a cursor and a second writer of the same rows, so the `run-tla`
triggers match. Model: `specs/tla/focus-owner-backfill/FocusOwnerBackfill.tla`.

- Actors: two overlapping backfill ticks (read cursor, re-read one day, CAS
  the cursor), an old-code worker that adds a yesterday line with no login
  for a short time after the deploy, and the new bulk sync.
- Invariant `DoneMeansFilled`: when `owner_backfill_done` is true, every day
  has its login.
- `FocusOwnerBackfill.cfg` (final pass on): pass, 254 distinct states.
- `FocusOwnerBackfill_NoFinalPass.cfg` (final pass off): violation, as
  expected, 147 distinct states. An old worker adds a line with no login after
  day 1 is re-read, and the backfill then says done.

The model does not cover `initial_sync_done`: D2 never writes it, so the
incremental sync (F10) is not changed.

## 6. Tests

- Vitest: the parser reads `OwnerID` and `OwnerName`; `upsertItems` writes
  them.
- Vitest: the second backfill loop — it reads only `initial_sync_done` rows
  with `NOT owner_backfill_done`; it writes only the two owner columns with a
  CAS; the final pass re-reads cursor 0 before done; an error does not move
  the cursor and does not write `connection_status`; it uses only the time
  that is left.
- Vitest: arg checks, filter list, cursor encode and decode, page split under
  38,000 characters (whole page), all rows over all pages, totals, columns without
  employee, notes, `22023` and `42501` mapping.
- Vitest: registry and gate (`view:pos_sales`), tool title, tool list for
  staff and kiosk.
- pgTAP `get_item_sales`: filter by substring and case; an escaped `%`;
  voided check out; fee item out; `End of item` out; zero-price item out;
  zero-price modifier in, with its parent name; a modifier with `parent_key`
  and `is_modifier = false`; modifiers off; employee split and NULL; week
  bucket on Monday; other-POS rows; a split sale gives the same quantity,
  name, and sales as before the split; offset and limit; `total_rows` and
  totals over all groups; a user without `view:pos_sales` gets `42501`;
  `22023` for a bad `group_by` and a span over 93 days.
- pgTAP: the new columns and their defaults.

## 7. E2E exception

This change adds a connector tool and no page, dialog, or route. The seam is
the edge function `ai-execute-tool`, which Playwright does not drive in this
repo. The unit tests call the handler with a fake client, and pgTAP tests the
SQL function under RLS.

## 8. Review fold-in (Phase 2.5, Supabase reviewer)

| Finding | Severity | Result |
|---------|----------|--------|
| F9 was false; split children counted two times | critical | Fixed: F9 corrected; other-POS part uses `parent_sale_id IS NULL`. |
| PostgREST cap of 1,000 rows | critical | Fixed: `jsonb` result with `p_offset`, `p_limit` (D3, D5). |
| The `initial_sync_done` reset stops the incremental sync | critical | Fixed: separate cursor (D2). |
| Real modifiers have `is_modifier = false` | major | Fixed: modifier = `parent_key IS NOT NULL OR is_modifier`; `End of item` out. |
| Zero-price item lines counted | major | Fixed: item lines need a non-zero price. |
| Reset races the bulk sync | major | Fixed by D2: no shared column. |
| Deploy order | major | Fixed by D2: the re-read is in the new edge code. |
| Full-range rollup during the reset | major | Fixed by D2: no rollup change. |
| The gate is only in the edge layer | major | Fixed: `42501` check in SQL. The base tables stay readable by members (F8); this is not new. |
| Cost of a 366-day span | major | Fixed: span cap 93 days. |
| `LANGUAGE sql` cannot raise | minor | Fixed: plpgsql. |
| `date_trunc` on `date` | minor | Fixed: cast to `timestamp`. |
| `line_type` filter wording | minor | Fixed: output constant. |
| Sign of `discounts` | minor | Fixed: column table and notes. |
| Legacy daily-report path | minor | Fixed: §D6 and a note. |
| Lock on `ALTER TABLE` | minor | Fixed: `lock_timeout`. |
| Wrong line numbers | minor | Fixed in §3. |

## 9. Decided trade-offs (PR #910 review, decided by the owner on 2026-12-11)

| Finding | Decision | Reason |
|---------|----------|--------|
| CodeRabbit 4883406781: every member can read `pos_employee_id` and `pos_employee_name` of `focus_order_items` through REST, without `view:pos_sales`. | Accepted as is. | Members can already read every sale line and its price (F8). No app screen reads this table. `get_item_sales` still checks `view:pos_sales`. |
| CodeRabbit 4883406766: the owner backfill re-reads old days with the full sync. A Focus check that changed after its day can change stored prices or payments, and the rollup does not run for old days. | Accepted as is. | The initial backfill has the same behavior. A late change to a check that is more than 3 days old is rare. A manual re-sync of the day fixes `unified_sales`. |
