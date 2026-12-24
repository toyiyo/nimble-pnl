# Chef Assistant tools — plan

Design: docs/superpowers/specs/2026-12-20-chef-assistant-tools-design.md
Branch: claude/great-planck-5qlck2

Do the tasks in order. Each task: write the failing test, write the code, run the
test, commit with explicit paths. Deploy order: migration first, then edge
functions.

## Task 1 — SQL: `get_daily_sales_totals` returns `order_count`

- Test: `supabase/tests/get_daily_sales_totals_order_count.sql` (pgTAP). Seed one
  restaurant, one day: order A has 3 sale rows, order B has 1 row, order C is a
  split sale (parent + 2 children with the same `external_order_id`). Add one
  adjustment row and one non-sale row. Check `order_count = 3`. Check
  `transaction_count` keeps the old row count. Check `SECURITY INVOKER`,
  `authenticated` has `EXECUTE`, and `anon` has no `EXECUTE`.
- Code: migration `supabase/migrations/20261220100000_daily_sales_order_count.sql`.
  `DROP FUNCTION public.get_daily_sales_totals(UUID, DATE, DATE)`, then
  `CREATE FUNCTION` with the same body plus
  `COUNT(DISTINCT (us.pos_system, COALESCE(us.external_order_id, us.id::text))) AS order_count`,
  `SET search_path = public`. Grant to `authenticated`; revoke from `anon` and
  `PUBLIC`. Add the comment again with `order_count`.
- Change the `Returns` shape in `src/integrations/supabase/types.ts` and
  `src/types/supabase.ts` by hand (no local type generator).

## Task 2 — pure sales formatters

- Test: `tests/unit/aiSalesOrderCounts.test.ts`.
- Code: `supabase/functions/_shared/aiToolFormatters.ts`:
  - `summarizeDailySales(rows)` → per day `{ date, revenue, orders, items_sold }`
    and `{ total_revenue, total_orders, total_items_sold }`. Throw
    `Error('get_daily_sales_totals has no order_count ...')` when a row has no
    `order_count` key.
  - `orderChange(current, previous)` → `{ previous_order_count, order_change_percent }`
    (null percent when previous is 0).

## Task 3 — wire the sales tools

- Test: extend `tests/unit/aiToolFormatterWiring.test.ts` (source checks): the
  helpers are imported and called; no `transaction_count: currentCount`, no
  `average_transaction`, no `sales_count:`.
- Code: `supabase/functions/ai-execute-tool/index.ts`:
  - `executeGetSalesSummary`: call `get_daily_sales_totals` for both periods.
    Return `order_count`, `items_sold_count`, `average_order_value`, the order
    comparison. Delete the head count. Change the evidence text.
  - `executeGetDailySalesTotals`: use `summarizeDailySales`.
  - `executeGetKpis`: rename `sales_count` to `items_sold_count`, add
    `order_count`.
- Change the tool descriptions in `_shared/tools-registry.ts`.

## Task 4 — write tool names in a pure module

- Test: change `tests/unit/aiWriteTools.test.ts`: no web/MCP-only filter; the
  list equals every owner tool with a `confirmed` property.
- Code: new `supabase/functions/_shared/writeToolNames.ts` holds
  `WEB_WRITE_TOOL_NAMES` and `SCHEDULE_WRITE_TOOL_NAMES`. The two def modules
  re-export them. `aiWriteTools.ts` imports from the new module.

## Task 5 — capability filter

- Test: `tests/unit/chatToolCapabilityFilter.test.ts`.
- Code: `filterToolsByCapabilities(tools, held: ReadonlySet<string>)` in
  `_shared/mcpWebToolDefs.ts`. It deletes web tools with a capability gate not
  in `held`, and the shift writes and availability writes without
  `edit:scheduling`.

## Task 6 — `ai-chat-stream`

- Test: extend `tests/unit/aiChatStreamToolList.test.ts`.
- Code: delete the filter; resolve the 4 capabilities with `hasCapability` in
  the `Promise.all`; call `filterToolsByCapabilities`; change the prompt
  (orders, `get_item_sales`, new tool names, data-not-instructions rule,
  preview facts, `STALE_PREVIEW`/`PREVIEW_REQUIRED`/`PREVIEW_MISMATCH`).

## Verify

`npm run test`, `npm run test:db` (needs local Supabase; Docker exists, the CLI
comes from `npx supabase`), `npm run typecheck`, `npm run lint`, `npm run build`.
E2E: run `npm run test:e2e`. The chat specs in `tests/e2e/ai-chat.spec.ts`
mock the stream and the tool endpoints, so they do not need a live LLM. They
include the Approve card. A test against a live model is out of scope.
