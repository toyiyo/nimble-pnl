# Plan: MCP tool `get_item_sales`

Design: `docs/superpowers/specs/2026-12-10-mcp-get-item-sales-design.md` (revision 2).
TLA+: `specs/tla/focus-owner-backfill/`.
Branch: `claude/mcp-get-item-sales-tool-8qrex4`. STE-aligned.

Each task is TDD: write the failing test, make it pass, commit with explicit
paths.

## Task 1. Parser reads the POS login (D1)

- Test: `tests/unit/focusDatafeedParser.test.ts` — `Lg Rnd Custom` has
  `ownerId` `16` and `ownerName` `MASKED`. A line with no `OwnerID` gives
  `null`.
- Code: `FocusItem` gets `ownerId` and `ownerName` (`string | null`).
  `parseItem` reads `cir.OwnerID` and `cir.OwnerName` with `str()`.

## Task 2. Sync writes the POS login (D1)

- Test: `tests/unit/focusTransactionSyncHandler.test.ts` — the upserted rows
  have `pos_employee_id` and `pos_employee_name`.
- Code: `upsertItems` maps `item.ownerId` and `item.ownerName`.

## Task 3. Migration 1: columns (D1, D2)

- File: `supabase/migrations/20261210120000_focus_item_pos_employee.sql`.
- `SET lock_timeout = '5s'`.
- `focus_order_items`: `pos_employee_id text`, `pos_employee_name text`.
- `focus_connections`: `owner_backfill_cursor int NOT NULL DEFAULT 0`,
  `owner_backfill_done boolean NOT NULL DEFAULT false`.
- pgTAP: `supabase/tests/focus_item_pos_employee.test.sql` — the columns, the
  types, the defaults.
- Change `src/integrations/supabase/types.ts` for the four columns.

## Task 4. Second backfill loop (D2)

- Code: `supabase/functions/_shared/focusOwnerBackfill.ts` (pure, with deps)
  and the call at the end of `focusBackfillSyncHandler.ts`.
- Test: `tests/unit/focusOwnerBackfill.test.ts` — the query filters; only the
  two owner columns are written, with a CAS on `owner_backfill_cursor`; the
  final pass re-reads cursor 0 before done; a lost CAS writes nothing; an
  error does not move the cursor and writes no `connection_status`; no run
  when no time is left; at most 2 connections.
- Test: `tests/unit/focusBackfillSyncHandler.test.ts` — the main loop does
  not change.

## Task 5. Migration 2: SQL function `get_item_sales` (D3)

- File: `supabase/migrations/20261210120100_get_item_sales.sql`.
- pgTAP: `supabase/tests/get_item_sales.test.sql` with the cases of design §6.

## Task 6. Pure tool module (D4, D5)

- File: `supabase/functions/_shared/mcpItemSalesTool.ts`.
- Exports: `parseItemSalesArgs`, `encodeCursor`, `decodeCursor`,
  `buildItemSalesPage`, `runItemSalesTool`.
- Test: `tests/unit/mcpItemSalesTool.test.ts` — arg errors and defaults,
  filter checks, cursor round trip and hash check, the page split under
  30,000 characters, all rows over all pages, totals, columns without
  employee, notes, `22023` → `INVALID_ARGUMENTS`, `42501` →
  `TOOL_PERMISSION_DENIED`.

## Task 7. Registry, gate, title (D4)

- `mcpWebToolLimits.ts`: the limits of the tool.
- `mcpWebToolDefs.ts`: the definition, the gate `view:pos_sales`, group
  `item_sales`.
- `mcpWebTools.ts`: the runner of the group.
- `mcpHandler.ts`: the title `Get item sales`.
- Test: `tests/unit/mcpWebToolRegistry.test.ts` — owner, manager, and chef
  see the tool; staff and kiosk do not; the gate denies without
  `view:pos_sales`.

## Task 8. Docs

- `docs/CLAUDE_INTEGRATION.md`: the tool, and the one-time POS-login backfill.

## Task 9. Verify

- `npm run test`, `npm run typecheck`, `npm run lint`, `npm run build`.
- `npm run test:db` runs in CI. Local Supabase cannot start here: the network
  policy blocks the image host `d2glxqk2uabbnd.cloudfront.net`.
- `.claude/skills/run-tla/tlc.sh check` on both TLA+ configs.

## Deploy order

1. The migrations deploy. The new columns are nullable or have defaults. The
   old edge code ignores them.
2. The edge functions deploy. The second backfill loop starts on the next
   `focus-backfill-sync` tick. No manual step.
