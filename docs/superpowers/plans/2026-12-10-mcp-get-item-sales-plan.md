# Plan: MCP tool `get_item_sales`

Design: `docs/superpowers/specs/2026-12-10-mcp-get-item-sales-design.md`.
Branch: `claude/mcp-get-item-sales-tool-8qrex4`. STE-aligned.

Each task is TDD: write the failing test, make it pass, commit.

## Task 1. Parser reads the POS login (D1)

- Test: `tests/unit/focusDatafeedParser.test.ts` — the first item of the
  fixture has `ownerId` `16` and `ownerName` `MASKED`. A line with no
  `OwnerID` gives `null`.
- Code: `FocusItem` gets `ownerId: string | null`, `ownerName: string | null`.
  `parseItem` reads `cir.OwnerID` and `cir.OwnerName` with `str()`.

## Task 2. Migration: new columns and backfill reset (D1, D2)

- File: `supabase/migrations/20261210120000_focus_item_pos_employee.sql`.
- `ALTER TABLE focus_order_items ADD COLUMN pos_employee_id text,
  ADD COLUMN pos_employee_name text`.
- The `UPDATE focus_connections` of D2.
- pgTAP: `supabase/tests/focus_item_pos_employee.test.sql` — the columns
  exist; the reset logic (as a re-run of the same UPDATE on seeded rows)
  changes only active rows with an `api_key`.
- Change `src/integrations/supabase/types.ts` for the two columns.

## Task 3. Sync writes the POS login (D1)

- Test: `tests/unit/focusTransactionSyncHandler.test.ts` — the upserted
  `focus_order_items` rows have `pos_employee_id` and `pos_employee_name`.
- Code: `upsertItems` maps `item.ownerId` and `item.ownerName`.

## Task 4. SQL function `get_item_sales` (D3)

- File: `supabase/migrations/20261210120100_get_item_sales.sql`.
- pgTAP: `supabase/tests/get_item_sales.test.sql` with the cases of design §6.

## Task 5. Pure tool module: args, cursor, pages, output (D4, D5)

- File: `supabase/functions/_shared/mcpItemSalesTool.ts`.
- Exports: `parseItemSalesArgs`, `encodeCursor`, `decodeCursor`,
  `buildItemSalesPage`, `runItemSalesTool`.
- Test: `tests/unit/mcpItemSalesTool.test.ts` — the arg errors, the
  defaults, the filter checks, the cursor round trip and the hash check, the
  page split under 30,000 characters, all rows over all pages, totals,
  columns without employee, notes, the RPC error `22023` as
  `INVALID_ARGUMENTS`.

## Task 6. Registry, gate, title (D4)

- `mcpWebToolLimits.ts`: the limits of the tool.
- `mcpWebToolDefs.ts`: the definition, the gate `view:pos_sales`, group
  `item_sales`.
- `mcpWebTools.ts`: the runner of the group.
- `mcpHandler.ts`: the title `Get item sales`.
- Test: `tests/unit/mcpWebToolRegistry.test.ts` — owner, manager and chef see
  the tool; staff and kiosk do not; the gate denies without `view:pos_sales`.

## Task 7. Docs

- `docs/CLAUDE_INTEGRATION.md`: add the tool to the tool list.

## Task 8. Verify

- `npm run test`, `npm run test:db`, `npm run typecheck`, `npm run lint`,
  `npm run build`.
- Call the tool handler on local Supabase with seeded Focus rows.
