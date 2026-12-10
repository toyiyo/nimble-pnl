# MCP tool `get_item_sales`: design

Date: 2026-12-10. Branch: `claude/mcp-get-item-sales-tool-8qrex4`. STE-aligned.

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
| U3 | Old days | Re-sync the last 90 days, so that old days get the employee. |
| U4 | Big results | Page with a cursor. The tool never drops a row. |

## 3. Facts about the existing code

| # | Fact | Source |
|---|------|--------|
| F1 | `focus_order_items` has one row per item line or modifier line, with `is_modifier`, `parent_key`, `price`, `name`, `discount_amount`. It has no quantity column and no employee column. | `supabase/migrations/20260701120000_focus_transactions.sql:46-69` |
| F2 | The Focus feed sends `OwnerID` and `OwnerName` on each `CheckItemRecord`. | `tests/fixtures/focus-datafeed-sample.xml` (first `<Check>`) |
| F3 | `parseItem` reads `Key`, `RecordNumber`, `ID`, `GuestCheckName`, `ReportGroupID`, `Price`, `ItemKey`, `FlagsSub`, `FlagsKitchenComment`, `DiscountAmount`. It drops `OwnerID` and `OwnerName`. | `supabase/functions/_shared/focusDatafeedParser.ts:122-135` |
| F4 | `upsertItems` writes the parsed lines on conflict `(restaurant_id, business_date, focus_check_id, item_key)`. It skips kitchen-comment lines (they hold customer PII). | `supabase/functions/_shared/focusTransactionSyncHandler.ts:204-239` |
| F5 | The Focus sale row in `unified_sales` has quantity 1 and total = `price`, one row per line with a non-zero price. A fee item (`_focus_is_fee_item`) is not a sale. A voided check has no sale rows. | `supabase/migrations/20260719154500_focus_fee_classification.sql:63-93`, `:136-142`, `:204-219` |
| F6 | `_focus_is_fee_item(text)` is IMMUTABLE. Only `service_role` can execute it. | `20260719154500_focus_fee_classification.sql:16-28` |
| F7 | `focus_orders` has `is_voided` and the unique key `(restaurant_id, business_date, focus_check_id)`. | `src/integrations/supabase/types.ts` (`focus_orders.Row`), `20260701120000_focus_transactions.sql:33-35` |
| F8 | Members of the restaurant can SELECT `focus_order_items`. | `20260701120000_focus_transactions.sql:153-161` |
| F9 | `get_top_sold_items` counts `unified_sales` rows with `adjustment_type IS NULL`, `item_type` `sale`, and no split child. It is SECURITY INVOKER. | `supabase/migrations/20260814142000_get_top_sold_items.sql:1-28` |
| F10 | The 90-day Focus backfill runs from cron for each connection with `is_active`, `initial_sync_done = false`, and an `api_key`. It moves `sync_cursor` and sets `initial_sync_done` at the end. | `supabase/functions/_shared/focusBackfillSyncHandler.ts:11-20`, `supabase/functions/_shared/focusBackfillBatch.ts:36-37` |
| F11 | The web tools have one table with the gate and the module of each tool. A gate is a capability or a role. | `supabase/functions/_shared/mcpWebToolDefs.ts:26-29`, `:545-567` |
| F12 | `runWebTool` sends a call to the runner of its group. `webToolGateDenial` checks the gate before the dispatcher reads data. | `supabase/functions/_shared/mcpWebTools.ts:27-70`, `supabase/functions/ai-execute-tool/index.ts:3934-3937` |
| F13 | `view:pos_sales` is held by owner, manager, operations_manager, chef, and collaborator_operations_manager. | `supabase/migrations/20260723120000_add_collaborator_operations_manager_role.sql:133` |
| F14 | The connector cuts a tool text at 40,000 characters. | `supabase/functions/_shared/mcpHandler.ts:40`, `:280-281` |
| F15 | The connector shows a title for each tool from a map. | `supabase/functions/_shared/mcpHandler.ts:64` |
| F16 | The web UI reads `initial_sync_done` to show a "backfill running" banner. | `src/components/FocusSync.tsx:160`, `src/hooks/useFocusConnection.tsx:70` |

## 4. Design

### D1. Store the POS login on each Focus line

- Migration: add `pos_employee_id text` and `pos_employee_name text` (both
  nullable) to `focus_order_items`.
- `parseItem` reads `OwnerID` and `OwnerName` into `ownerId` and `ownerName`.
- `upsertItems` writes them into the two new columns.
- A line with no `OwnerID` gets NULL. The tool shows NULL as the employee
  `unknown`.

The item line is the correct level. A check can move between servers, and
each line keeps the login that rang it (F2).

### D2. Fill the 90 old days (U3)

The same migration runs:

```sql
UPDATE public.focus_connections
SET initial_sync_done = false, sync_cursor = 0
WHERE is_active AND api_key IS NOT NULL;
```

The existing backfill cron (F10) then reads the last 90 days again. The
upsert (F4) fills the new columns on the existing rows. No new code path.

Side effects (accepted):
- The web UI shows the "backfill running" banner until the backfill ends (F16).
- The Lynk API gets about 90 day requests for each Focus restaurant, spread
  over the cron runs (5 days for each connection, each 5 minutes).
- Until a day is re-read, its lines show the employee `unknown`.

### D3. One SQL function does the totals

`public.get_item_sales(p_restaurant_id uuid, p_start_date date, p_end_date date,
p_filters text[], p_group_by text, p_include_modifiers boolean,
p_include_employee boolean)`

- `LANGUAGE sql STABLE SECURITY INVOKER`, `SET search_path = public`.
  RLS of the caller applies (F8, F9).
- EXECUTE for `authenticated` only (same grants as F9).
- `GRANT EXECUTE ON _focus_is_fee_item(text) TO authenticated` (F6). The
  function is pure and reads no table.
- It raises SQLSTATE `22023` for `p_group_by` not in (`day`, `week`) or for
  `p_end_date < p_start_date`.

It returns one row for each group:

| Column | Meaning |
|--------|---------|
| `period_start` | The day, or the Monday of the ISO week (`date_trunc('week', d)`). |
| `source` | `focus` or the `pos_system` of `unified_sales`. |
| `line_type` | `item` or `modifier`. |
| `item_name` | The line name. |
| `parent_item_name` | For a modifier: the name of its parent line. Else NULL. |
| `pos_employee_id`, `pos_employee_name` | Only when `p_include_employee`. Else NULL. |
| `quantity` | Focus: count of lines. Other POS: `SUM(quantity)`. |
| `sales` | Focus: `SUM(COALESCE(price, 0))`. Other POS: `SUM(total_price)`. |
| `discounts` | Focus: `SUM(discount_amount)`. Other POS: 0. |

**Focus part.** `focus_order_items` joined to `focus_orders` on the unique
key (F7), with:
- `business_date` in the range,
- `NOT fo.is_voided`,
- `NOT _focus_is_fee_item(foi.name)` (same rule as F5),
- `is_modifier = false` unless `p_include_modifiers`,
- the parent name from a LEFT JOIN on `(restaurant_id, business_date,
  focus_check_id, item_key = parent_key)`.

A Focus modifier with a NULL or zero price is counted with sales 0. This is
the point of U1: `unified_sales` drops these lines (F5).

**Other POS part.** `unified_sales` with `pos_system <> 'focus'`, the same
filters as `get_top_sold_items` (F9), and `line_type = 'item'`. No employee,
no modifier.

**Filter.** A line matches when `p_filters` is empty or NULL, or when its own
`item_name` matches one filter by `ILIKE '%' || f || '%'`. The function escapes
`\`, `%`, `_` in each filter, so that a filter is a plain substring. A modifier
matches on its own name, not on the parent name.

**Sort.** `period_start, source, line_type, item_name, parent_item_name,
pos_employee_name, pos_employee_id` (NULLS FIRST). The sort is total, so the
pages are stable while the data does not change.

### D4. The tool: a web tool with the `view:pos_sales` gate

- New module `supabase/functions/_shared/mcpItemSalesTool.ts`, group
  `item_sales`, in the table of F11. Gate: `{ capability: 'view:pos_sales' }`.
- The `WebToolGate` capability type adds `view:pos_sales`.
- The tool only reads, so it is not in `WEB_WRITE_TOOL_NAMES`.
- `mcpHandler.ts` gets the title `Get item sales` (F15).

**Arguments.**

| Arg | Rule | Default |
|-----|------|---------|
| `start_date`, `end_date` | Real `YYYY-MM-DD`. End not before start. Span at most 366 days. | Required. |
| `item_filter` | Array of 0–20 strings. Each is trimmed, 1–100 characters. | `[]` (all items) |
| `group_by` | `day` or `week`. | `day` |
| `include_modifiers` | Boolean. | `true` |
| `include_employee` | Boolean. | `true` |
| `cursor` | The `next_cursor` of the last page. | none |

A bad arg gives the in-band `INVALID_ARGUMENTS` error.

**Output (compact columns, like `get_hourly_sales`).**

```json
{
  "window": { "start_date": "...", "end_date": "...", "group_by": "day" },
  "filters": ["waffle"],
  "columns": ["period", "source", "type", "item", "parent_item",
              "employee_id", "employee_name", "quantity", "sales", "discounts"],
  "rows": [["2026-12-01","focus","item","Waffle Bowl",null,"16","ANA",12,59.88,0]],
  "totals": { "quantity": 0, "sales": 0, "discounts": 0, "rows": 0 },
  "page": { "rows_in_page": 0, "total_rows": 0, "next_cursor": null },
  "notes": []
}
```

- `totals` covers all rows of all pages, so one page is enough for a total.
- When `include_employee` is false, the two employee columns are not in
  `columns` and not in the rows.
- `notes` says: Focus sales are gross line prices, discounts are separate;
  a modifier has its own row and its price is not in the item row; other POS
  have no modifier and no employee split; `unknown` employee lines exist
  (with their count) until the backfill reads the day again.

### D5. Pages (U4)

- The handler calls the SQL function once for each page and gets all the
  group rows. The group count is small (items × periods × logins), not the
  line count.
- It adds rows to the page while the JSON text stays under 30,000 characters.
  The rest of the 40,000 limit (F14) is for the header, the totals, and the
  notes.
- `next_cursor` is base64 JSON `{ "o": <offset>, "h": <args hash> }`. The hash
  covers all args except `cursor`. A cursor with another hash, or a bad
  cursor, gives `INVALID_ARGUMENTS`.
- If the data changes between two pages, the rows can move. A note says this.

### D6. Not in scope

- Modifiers and employee for Toast, Square, Clover, Revel, Shift4 (U1).
- A map from the POS login to an EasyShiftHQ employee (U2).
- A web UI for item sales.

## 5. TLA+ check

The `run-tla` triggers include cursors and retries. This design adds no new
concurrent writer and no new state machine. The page cursor is a read-only
offset. The backfill reuses the existing cron and CAS (F10). No TLA+ model is
necessary.

## 6. Tests

- Vitest: parser reads `OwnerID` and `OwnerName`; `upsertItems` writes them.
- Vitest: arg checks, filter list, cursor encode and decode, page split under
  30,000 characters, totals, columns without employee, notes.
- Vitest: registry and gate (`view:pos_sales`), tool title, tool list for
  staff and kiosk.
- pgTAP: `get_item_sales` — filter by substring, case, escaped `%`; voided
  check out; fee item out; $0 modifier in with parent name; modifiers off;
  employee split and NULL; week bucket on Monday; other-POS rows from
  `unified_sales`; split parent not counted twice; RLS for a non-member;
  `22023` for a bad `group_by`.
- pgTAP: the backfill reset sets `initial_sync_done = false` only on active
  connections with an `api_key`.
- E2E: the tool has no web UI. The E2E gate exception is in §7.

## 7. E2E exception

This change adds a connector tool and no page, dialog, or route. The seam is
the edge function `ai-execute-tool`, which Playwright does not drive in this
repo. The unit tests call the handler with a fake client, and pgTAP tests the
SQL function under RLS.
