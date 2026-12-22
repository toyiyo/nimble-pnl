# MCP Recipe, Inventory and Prep Tools Implementation Plan

> **For agentic workers:** Steps use checkbox (`- [ ]`) syntax. In this repository, Phases 4–9 run through the Workflow tool with `scriptPath` `<repo-root>/.claude/workflows/dev-build-and-ship.js`.

**Goal:** Add 11 MCP tools (recipes, inventory, prep runs, unmapped POS items, count variance). Fix 3 bugs: a silent Create Recipe failure, 0 sales in recipe analytics, and the dip cost drift.

**Architecture:** Read tools and write tools are "web tools" in three new Deno modules (`recipe`, `inventory`, `production` groups). Writes use `runWriteFlow` (preview token, then confirm) and one SQL RPC each, in one transaction. Sales move to one SQL function that sums by recipe and day. The app cost engine gets the SQL direct-match step.

**Tech Stack:** PostgreSQL (Supabase migrations, pgTAP), Deno edge functions, React 18 + TypeScript, React Query, Vitest, Playwright.

**Spec:** `docs/superpowers/specs/2026-12-22-mcp-recipe-inventory-prep-design.md` (revision 2). Item numbers (D1–D8, T1–T11) refer to it. TLA+: `specs/tla/recipe-update/`.

## Global Constraints

- All text (comments, commit messages, UI copy, tool descriptions) is STE-aligned English.
- Migrations in task order: `20261222120000` … `20261222120500`. Each file has its own version. Before the push, compare the prefixes with `origin/main` (lesson 2026-12-18).
- New SQL functions: `SET search_path = ''`, schema-qualified names, `REVOKE ALL … FROM PUBLIC, anon`, then `GRANT EXECUTE … TO authenticated` (and `service_role` for the read functions). Read functions are `STABLE SECURITY DEFINER`, owner `postgres`. Write RPCs are `SECURITY INVOKER`.
- Write RPCs raise: `PT409` (stale stamp), `P0002` (no row, or a row of another restaurant), `22023` (bad state or args), `P0001` with a message prefix (`POS_ITEM_ALREADY_MAPPED:`, `PREP_RECIPE_LINKED:`, `NO_OUTPUT_PRODUCT:`). The tools map codes and prefixes, never free text.
- Lock order in `mcp_save_recipe`: the `recipe_ingredients` rows, then the `recipes` row (TLA+ `RecipeUpdate_RecipeFirst.cfg` shows the deadlock of the other order).
- Tool results stay under `MAX_TOOL_TEXT_CHARS` (`mcpHandler.ts:40`). Lists cut the page at a character budget and return `next_cursor` (copy `mcpItemSalesTool.ts:31`).
- UI: semantic tokens only. Apple/Notion typography of CLAUDE.md. Every alert has `role="alert"`. React Query: `staleTime: 30000`, `refetchOnWindowFocus: true`.
- Do not put production names (restaurants, products, people) into code, tests or docs. The design doc quotes the evidence; tests use made-up names.
- Stage files by explicit path. Never `git add -A`. Never commit `.env.local`, `progress.md` or the local `supabase/config.toml` change (realtime off, skip-worktree).
- Regenerate types after the SQL tasks (`/sync-types`): `src/integrations/supabase/types.ts`, `src/types/supabase.ts`.
- Local limits: the edge runtime and realtime are off in the local stack. E2E specs that call `/functions/v1/*` fail locally; CI runs them. The CodeRabbit CLI host is blocked; use the GitHub bot review in Phase 9.

## Review Focus

1. **Tenant isolation in the write RPCs.** A product or prep recipe of another restaurant gives `P0002`, also with a forged token. Pinned in Tasks 5 and 6.
2. **No lost update between the app ingredient replace and `update_recipe`.** The touch trigger bumps `recipes.updated_at`; the RPC locks ingredients, then the recipe. Pinned in Tasks 3 and 5, and the TLA+ model.
3. **The sales totals are not capped.** 1,200 sale rows sum right in SQL and through the paged callers. Pinned in Tasks 1, 11 and 12.
4. **The app and SQL agree on the direct match,** and only on a non-empty raw `uom_purchase`. Pinned in Task 8.
5. **No silent Create Recipe failure.** Product blank → focus and alert; a failed save keeps the dialog open; no duplicate recipe on a retry. Pinned in Tasks 9 and 10.
6. **T6 does not fail on busy products** (column guard, not `updated_at`). Pinned in Task 15.
7. **The production policies accept every `edit:batches` role.** Pinned in Task 4.

---

### Task 1: Sales by recipe and day (D2, SQL)

**Files:**
- Create: `supabase/migrations/20261222120000_get_recipe_sales_daily.sql`
- Test: `supabase/tests/79_get_recipe_sales_daily.test.sql`

**Produces:** `public.get_recipe_sales_daily(uuid, date, date) → TABLE(recipe_id uuid, sale_date date, quantity_sold numeric, total_sales numeric)`, ordered `sale_date, recipe_id`.

- [ ] **Step 1:** Write failing pgTAP: 1,200 sale rows for one recipe sum right; two days give two rows; the key uses `name` when `pos_item_name` is `''` or NULL; both window ends are inclusive; an inactive recipe has rows; a user with no `view:recipes` gets 0 rows; `anon` cannot execute; a span over 366 days gives `22023`.
- [ ] **Step 2:** Run `npm run test:db`. Expected: FAIL.
- [ ] **Step 3:** Write the migration. Copy the shape of `20261006130000_get_recipe_sales_stats_definer.sql` (owner, constant-argument `user_has_capability` filter, grants).
- [ ] **Step 4:** Run `npm run db:reset && npm run test:db`. Expected: PASS.
- [ ] **Step 5:** Seed 100,000 sale rows in a scratch session and record `EXPLAIN (ANALYZE, BUFFERS)` for a 93-day window in `progress.md` (for the PR body). Do not commit the seed.
- [ ] **Step 6:** Commit.

### Task 2: Unmapped POS items (T7, SQL)

**Files:**
- Create: `supabase/migrations/20261222120100_get_unmapped_pos_items.sql`
- Test: `supabase/tests/80_mcp_recipe_inventory_prep.test.sql` (T7 part)

**Produces:** `public.get_unmapped_pos_items(uuid, date, date, integer) → TABLE(item_name text, pos_systems text[], quantity_sold numeric, total_sales numeric, last_sold date, near_match_recipe text)`.

- [ ] **Step 1:** Write failing pgTAP: an item that an active recipe maps by `pos_item_name` or by `name` is absent; an item with a case-only match is present with `near_match_recipe`; an inactive exact match is present with `near_match_recipe`; adjustment, non-sale and child rows are not counted; order by `total_sales DESC, item_name`; `p_limit` 500 returns at most 200; span 94 days gives `22023`; a user with `view:recipes` and no `view:pos_sales` gets `42501`.
- [ ] **Step 2:** Run `npm run test:db`. Expected: FAIL.
- [ ] **Step 3:** Write the migration. Sale-line filters from `20261219120200_get_item_sales_toast_server.sql:136-139`. Match rule from `20260930120200_recipe_yield_deduction.sql:121-127`.
- [ ] **Step 4:** Run `npm run db:reset && npm run test:db`. Expected: PASS.
- [ ] **Step 5:** Commit.

### Task 3: Touch trigger on recipe ingredients (D6)

**Files:**
- Create: `supabase/migrations/20261222120200_recipe_ingredients_touch_recipe.sql`
- Test: `supabase/tests/80_mcp_recipe_inventory_prep.test.sql` (trigger part)

**Produces:** function `public.recipe_ingredients_touch_recipe()` (`SECURITY DEFINER`, owner `postgres`) and three statement triggers (`AFTER INSERT`, `AFTER UPDATE`, `AFTER DELETE`) with transition tables.

- [ ] **Step 1:** Write failing pgTAP: an INSERT, an UPDATE (also a move to another recipe: both recipes change) and a DELETE of lines each change `recipes.updated_at`; a recipe with no changed lines keeps its stamp; the `useRecipes` and `usePrepRecipes` pattern (DELETE then INSERT in two statements) changes the stamp; a DELETE of a recipe with lines lives; a DELETE of a product used in a recipe, as a `collaborator_inventory` user, changes the stamp of the recipe.
- [ ] **Step 2:** Run `npm run test:db`. Expected: FAIL.
- [ ] **Step 3:** Write the migration. Lock the target recipes with `SELECT … ORDER BY id FOR UPDATE`, then update them. Skip ids that no longer exist.
- [ ] **Step 4:** Run `npm run db:reset && npm run test:db` and the full pgTAP suite (other tests pin `recipes.updated_at`). Expected: PASS.
- [ ] **Step 5:** Commit.

### Task 4: Production run ingredient policies (D8)

**Files:**
- Create: `supabase/migrations/20261222120300_production_run_ingredients_capability_policies.sql`
- Test: `supabase/tests/80_mcp_recipe_inventory_prep.test.sql` (policy part)

**Produces:** SELECT, INSERT and UPDATE policies on `production_run_ingredients` through the parent run with `view:batches` / `edit:batches`. The old role-list policies are dropped.

- [ ] **Step 1:** Write failing pgTAP: `operations_manager`, `collaborator_chef` and `collaborator_operations_manager` can insert a line for a run of their restaurant; `staff` with no `edit:batches` cannot; a user of restaurant A cannot insert a line for a run of restaurant B. List the current policies with `pg_policies` first and drop each by name.
- [ ] **Step 2:** Run `npm run test:db`. Expected: FAIL.
- [ ] **Step 3:** Write the migration. Copy `20260120100100_update_rls_for_collaborators.sql:403-416`.
- [ ] **Step 4:** Run `npm run db:reset && npm run test:db`. Expected: PASS. Run `tests/unit/prepProductionHooks.test.tsx` too.
- [ ] **Step 5:** Commit.

### Task 5: Recipe save RPC (D6, SQL)

**Files:**
- Create: `supabase/migrations/20261222120400_mcp_save_recipe.sql`
- Test: `supabase/tests/80_mcp_recipe_inventory_prep.test.sql` (save part)

**Produces:** `public.mcp_save_recipe(uuid, uuid, timestamptz, jsonb, jsonb, numeric) → jsonb` (`{ recipe_id, updated_at, already_created }`).

- [ ] **Step 1:** Write failing pgTAP:
  - create writes the recipe and the lines in one call; `estimated_cost` is written;
  - a second create with the same id and the same user returns `already_created: true`; a same id from another user or restaurant raises `23505` (tool maps to `CONFLICT`);
  - update with a stale stamp raises `PT409`; a missing recipe raises `P0002`;
  - a product of another restaurant raises `P0002` (create and update);
  - `p_fields` with `restaurant_id`, `is_active` or `created_by` keys changes none of them;
  - a POS name that another active recipe holds raises `P0001` with `POS_ITEM_ALREADY_MAPPED:`;
  - update of a recipe that a `prep_recipes` row links raises `P0001` with `PREP_RECIPE_LINKED:`;
  - a user with no `edit:recipes` gets `42501` (RLS);
  - `p_ingredients` null keeps the lines.
- [ ] **Step 2:** Run `npm run test:db`. Expected: FAIL.
- [ ] **Step 3:** Write the migration (`SECURITY INVOKER`). Order: field whitelist; product restaurant check; advisory lock on the POS name; then create or (lock lines, lock recipe, stamp, prep link) update. `GET STACKED DIAGNOSTICS … CONSTRAINT_NAME` in the `unique_violation` handler.
- [ ] **Step 4:** Run `npm run db:reset && npm run test:db`. Expected: PASS.
- [ ] **Step 5:** Commit.

### Task 6: Production run RPCs (D8, SQL)

**Files:**
- Create: `supabase/migrations/20261222120500_mcp_production_runs.sql`
- Test: `supabase/tests/80_mcp_recipe_inventory_prep.test.sql` (production part)

**Produces:** `public.mcp_create_production_run(uuid, uuid, uuid, numeric, text, date, text, text, numeric) → jsonb` and `public.mcp_complete_production_run(uuid, timestamptz, numeric, text, jsonb) → jsonb`.

- [ ] **Step 1:** Write failing pgTAP:
  - create inserts the run (`created_by = auth.uid()`) and the scaled lines from `prep_recipe_ingredients`; a replay returns `already_created: true`;
  - a prep recipe of another restaurant raises `P0002`;
  - complete with a stale stamp raises `PT409`; a `cancelled` or `completed` run raises `22023`; no output product raises `P0001` with `NO_OUTPUT_PRODUCT:`;
  - complete adds output stock and deducts inputs (as `complete_production_run`);
  - an `operations_manager` can create and complete.
- [ ] **Step 2:** Run `npm run test:db`. Expected: FAIL.
- [ ] **Step 3:** Write the migration. The complete wrapper calls `public.complete_production_run` with the arguments of `src/hooks/useProductionRuns.tsx` `persistCompletedRun`.
- [ ] **Step 4:** Run `npm run db:reset && npm run test:db`. Expected: PASS.
- [ ] **Step 5:** Run `/sync-types`. Commit the migration, the test and the two type files.

### Task 7: TLA+ check

- [ ] **Step 1:** Run `.claude/skills/run-tla/tlc.sh check` for the three `specs/tla/recipe-update/*.cfg`. Expected: pass, violation, violation (as the design table). No commit if no change.

### Task 8: One cost rule in the app (D3)

**Files:**
- Modify: `src/lib/enhancedUnitConversion.ts` (step 0 in `calculateInventoryImpact`; the raw `uom_purchase` reaches it)
- Modify: `src/lib/recipeYield.ts`, `src/hooks/useRecipes.tsx`, `src/lib/prepCostCalculation.ts` (pass the raw `uom_purchase` where they call the engine)
- Modify: `src/components/RecipeConversionInfo.tsx`, `src/components/RecipeIngredientItem.tsx` (direct-match note with "Edit product")
- Test: `tests/unit/crossValidation.test.ts` (extend), `tests/unit/RecipeConversionInfo.test.tsx` (new)

- [ ] **Step 1:** Write failing tests: `computeLineCost` for 1 `cup` of a product with `uom_purchase = 'cup'`, `size_value = 1.5`, `cost_per_unit = 0.4438` gives 0.4438; `uom_purchase = null`, `size_unit = 'cup'` keeps today's cost; `uom_purchase = 'lb'`, `size_value = 50` with 1 `lb` gives `cost_per_unit`; `'Cup'` against `'cup'` matches; `' cup'` does not (SQL has no trim). The note shows for `size_value` 1.5 and not for 1.
- [ ] **Step 2:** Run `npx vitest run tests/unit/crossValidation.test.ts tests/unit/RecipeConversionInfo.test.tsx`. Expected: FAIL.
- [ ] **Step 3:** Implement step 0. Add the note (`bg-muted/30 border-border/40`, `text-[13px]`).
- [ ] **Step 4:** Run the D3 test row of the design (`prepCostCalculation`, `batchCostCalculation`, `useRecipesFetchPerformance`, `recipeYield`, `RecipeDialogCostSummary`, `useRecipesCostHeal`, `inventorySimulation`, `countToContainerConversion`, `unitConversion`). Change a case only where it asserts the old divided cost of a direct match; say each change in the commit body.
- [ ] **Step 5:** Commit.

### Task 9: Menu recipe dialog errors (D1 items 1–6)

**Files:**
- Modify: `src/components/SearchableProductSelector.tsx` (`forwardRef`, forward `aria-invalid`, `aria-describedby`)
- Modify: `src/components/RecipeIngredientItem.tsx` (pass `field.ref`)
- Modify: `src/components/RecipeDialog.tsx` (`onInvalid`, root alert, inline save error, close on success, create-from-base alert)
- Create: `src/components/recipeFormErrors.ts` (`firstRecipeFormError`)
- Modify: `src/hooks/useRecipes.tsx` (`!user` toast; delete the recipe row when the ingredient insert fails)
- Test: `tests/unit/RecipeDialogInvalidSubmit.test.tsx` (new), `tests/unit/RecipeDialogCreateFromBase.test.tsx` (change `:87`), `tests/unit/useRecipesCreateCleanup.test.ts` (new)

- [ ] **Step 1:** Write the failing tests. First red test: name filled, product blank, submit → the Product combobox has focus and `aria-invalid="true"`, and a toast "Recipe not saved" shows. More: zero ingredients → `getByRole('alert')` with the root message; `createRecipe` returns `null` → dialog stays open with the inline alert; `updateRecipe` returns `false` → dialog stays open; create-from-base with the base name → button enabled, alert, focus on the name; ingredient insert error → the hook deletes the new recipe row.
- [ ] **Step 2:** Run the three files with `npx vitest run`. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run all `tests/unit/RecipeDialog*.test.tsx`, `RecipeIngredientItemYield.test.tsx`, `RecipesCreateFromBase.test.tsx` and the selector tests. Expected: PASS.
- [ ] **Step 5:** Commit.

### Task 10: Prep recipe dialog errors (D1 items 7–9)

**Files:**
- Modify: `src/components/prep/EnhancedPrepRecipeDialog.tsx` (enabled button, tab switch, inline name error and focus, `onSubmit: Promise<boolean>`, inline save error)
- Modify: `src/pages/PrepRecipesEnhanced.tsx` (return a boolean; close on success only)
- Test: `tests/unit/EnhancedPrepRecipeDialog.test.tsx` (extend), `tests/unit/PrepRecipesEnhancedSave.test.tsx` (new)

- [ ] **Step 1:** Write failing tests: on the Ingredients tab, a click on "Create Recipe" with a blank or spaces-only name shows the Details tab, an alert, and focus on the name input with `aria-describedby`; a name change clears the alert; `onSubmit` returns `false` → the dialog stays open with the inline alert and no second toast; the page handler returns `false` when the hook returns `null`.
- [ ] **Step 2:** Run them. Expected: FAIL.
- [ ] **Step 3:** Implement. Change every caller of the dialog `onSubmit` (grep `EnhancedPrepRecipeDialog`).
- [ ] **Step 4:** Run `tests/unit/EnhancedPrepRecipeDialog.test.tsx`, `PrepRecipeDialog.test.tsx`, `prepProductionHooks.test.tsx`. Expected: PASS.
- [ ] **Step 5:** Commit.

### Task 11: Recipe Intelligence on the SQL sales (D2, app)

**Files:**
- Modify: `src/hooks/useRecipeIntelligence.tsx` (React Query; `get_recipe_sales_daily` paged with `.range()`; current window `[dateFrom, dateTo]`; previous window ends the day before `dateFrom`; return `error`)
- Modify: `src/components/RecipeIntelligenceReport.tsx` (error state with a retry button)
- Test: `tests/unit/useRecipeIntelligence.test.tsx` (new)

- [ ] **Step 1:** Write failing tests with a mocked RPC: 1,200 days-rows over two pages sum right; the RPC gets `dateTo` as the end; the previous window ends at `dateFrom - 1`; `cost_trends` has one row for each recipe and day; an RPC error gives `error` and the report shows the error state and a retry button.
- [ ] **Step 2:** Run it. Expected: FAIL.
- [ ] **Step 3:** Implement. Keep the output shape of the hook. Use `fetchAllPages` or a local page loop with a fixed page size of 1000.
- [ ] **Step 4:** Run the test and the report tests (grep `RecipeIntelligence`). Expected: PASS.
- [ ] **Step 5:** Commit.

### Task 12: MCP analytics on the SQL sales and one cost (D2, D3, Deno)

**Files:**
- Modify: `supabase/functions/_shared/recipeAnalytics.ts` (RPC paged; restaurant-day dates with `ctx.tz`; one cost with the app fallback rule)
- Modify: `supabase/functions/ai-execute-tool/index.ts` (`executeGetRecipeAnalytics`: costs for all returned recipes; raw `uom_purchase`, empty when NULL)
- Test: `tests/unit/recipeAnalyticsShared.test.ts` (new)

- [ ] **Step 1:** Write failing tests: two RPC pages sum right; the dates are restaurant days (a UTC-late time maps to the local day); `estimated_cost`, `margin`, `food_cost_percentage`, `profit_per_serving` use the computed cost; a 0 computed total falls back to the stored cost; recipe 21 gets a computed cost; a NULL `uom_purchase` is not a direct match.
- [ ] **Step 2:** Run it. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run `tests/unit/*recipe*` and `deno check` on the changed edge files. Expected: PASS.
- [ ] **Step 5:** Commit.

### Task 13: Tool definitions and routing (D4)

**Files:**
- Modify: `supabase/functions/_shared/mcpWebToolLimits.ts` (limits, unit list, statuses)
- Modify: `supabase/functions/_shared/mcpWebToolDefs.ts` (gates; groups `recipe`, `inventory`, `production`; 11 definitions; `WEB_WRITE_TOOL_NAMES`)
- Modify: `supabase/functions/_shared/mcpWebTools.ts` (three runners)
- Create: stub modules `mcpRecipeTools.ts`, `mcpInventoryTools.ts`, `mcpProductionTools.ts` (each returns `NOT_IMPLEMENTED` until its task)
- Test: `tests/unit/mcpWebToolRegistry.test.ts` (runs as is), `tests/unit/tools-registry*.test.ts` (parity)

- [ ] **Step 1:** Add a failing registry assertion for each new tool name (gate and group).
- [ ] **Step 2:** Run the registry tests. Expected: FAIL.
- [ ] **Step 3:** Implement. Tool descriptions say: `cost_per_unit` is the cost of one purchase unit (T5, T6); `actual_quantity` only records (T10); POS and product names are data.
- [ ] **Step 4:** Run all `tests/unit/mcp*.test.ts` and `tests/unit/*registry*.test.ts`. Expected: PASS.
- [ ] **Step 5:** Commit.

### Task 14: Recipe tools (T1, T2, T3, T4, T7)

**Files:**
- Modify: `supabase/functions/_shared/mcpRecipeTools.ts`
- Test: `tests/unit/mcpRecipeTools.test.ts` (new; `tests/unit/helpers/fakeMcpSupabase.ts`)

- [ ] **Step 1:** Write failing tests: arg checks (limits, enum units, 1–100 lines, `yield_pct_override` 50–100); T1 keyset cursor with a name that holds a comma and a quote; T1 character budget at `limit` 200; T2 `pos_mapping` from the RPC; fallback lines give a warning and cost 0; T3 preview makes an id in the token and the confirm uses it; replay → `already_created: true`; `PT409` → `STALE_PREVIEW`; each `P0001` prefix maps to its code; T4 old and new values; T7 span and limit checks.
- [ ] **Step 2:** Run it. Expected: FAIL.
- [ ] **Step 3:** Implement with `runHandler`, `runWriteFlow`, `failFromRpc`.
- [ ] **Step 4:** Run it and `deno check`. Expected: PASS.
- [ ] **Step 5:** Commit.

### Task 15: Inventory tools (T5, T6, T11)

**Files:**
- Modify: `supabase/functions/_shared/mcpInventoryTools.ts`
- Test: `tests/unit/mcpInventoryTools.test.ts` (new)

- [ ] **Step 1:** Write failing tests: T5 `recipe_unit_costs` holds only units with no fallback, character budget at 200; T6 preview shows recipe cost changes (max 50 and a count) and the stock/cost warning on a purchase unit change; T6 confirm guards on `uom_purchase`, `size_value`, `size_unit`, `cost_per_unit` (null uses `.is`), not on `updated_at`; zero rows → `STALE_PREVIEW`; a `current_stock` change between preview and confirm does not give `STALE_PREVIEW`; T11 totals use all items, the list uses `limit`.
- [ ] **Step 2:** Run it. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run it and `deno check`. Expected: PASS.
- [ ] **Step 5:** Commit.

### Task 16: Production tools (T8, T9, T10)

**Files:**
- Modify: `supabase/functions/_shared/mcpProductionTools.ts`
- Test: `tests/unit/mcpProductionTools.test.ts` (new)

- [ ] **Step 1:** Write failing tests: T8 two-branch date filter and keyset on `created_at, id`; T9 scaled lines, stock warning, non-whole-multiple warning, id in the token, replay; T10 non-whole multiple → `INVALID_ARGUMENTS`; `completed`/`cancelled` → `INVALID_STATE`; no output product → `NO_OUTPUT_PRODUCT`; `PT409` → `STALE_PREVIEW`; `40P01` → `CONFLICT_RETRY`.
- [ ] **Step 2:** Run it. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run it and `deno check`. Expected: PASS.
- [ ] **Step 5:** Commit.

### Task 17: E2E

**Files:**
- Create: `tests/e2e/recipe-create-errors.spec.ts`
- Create: `tests/e2e/mcp-recipe-tools.spec.ts` (pattern of `tests/e2e/mcp-web-tools.spec.ts`)

- [ ] **Step 1:** Write the recipe spec: menu dialog, no product → focus on the Product combobox and an alert; prep dialog, blank name from the Ingredients tab → Details tab, alert, focus; a valid recipe saves; one test at 375 × 667. Use `getByRole('alert')`, `toBeFocused()`.
- [ ] **Step 2:** Write the MCP spec: `list_recipes`, `get_recipe`, `create_recipe` preview and confirm, `get_unmapped_pos_items`, `set_product_unit_conversion` preview, `create_production_run` preview, with a seeded owner.
- [ ] **Step 3:** Run the recipe spec locally (`--trace off`). Expected: PASS. The MCP spec needs the edge runtime; CI runs it.
- [ ] **Step 4:** Commit.

### Task 18: Docs

**Files:**
- Modify: `docs/CLAUDE_INTEGRATION.md` (the 11 tools, gates, write flow, errors)
- Modify: `docs/UNIT_CONVERSIONS.md` (the direct-match rule in the app engine)

- [ ] **Step 1:** Write the sections, STE-aligned.
- [ ] **Step 2:** Commit.

## PR body notes

- The read-only SQL query that counts the affected direct-match lines, grouped by `uom_purchase` (design D3 "Effect"), for the user to run on production before the merge.
- The local `EXPLAIN` of Task 1.
- The local limits (no edge runtime, no CodeRabbit CLI).
