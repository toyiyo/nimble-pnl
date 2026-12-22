# MCP recipe, inventory and prep tools, and three recipe bug fixes

Date: 2026-12-22
Branch: `claude/busy-wright-9u0ipt` (one PR, decision of the user)
Status: revision 2, after the Supabase and frontend design reviews

This text is STE-aligned (ASD-STE100 rules in `docs/STE100_STYLE.md`).

## 1. Goal

Add 11 tools to the EasyShiftHQ MCP connector, and fix 3 bugs:

| # | Tool | Kind | Gate |
|---|---|---|---|
| T1 | `list_recipes` | read | `view:recipes` |
| T2 | `get_recipe` | read | `view:recipes` |
| T3 | `create_recipe` | write, preview + confirm | `edit:recipes` |
| T4 | `update_recipe` | write, preview + confirm | `edit:recipes` |
| T5 | `list_inventory_products` | read | `view:inventory` |
| T6 | `set_product_unit_conversion` | write, preview + confirm | `edit:inventory` |
| T7 | `get_unmapped_pos_items` | read | `view:recipes` (the SQL also checks `view:pos_sales`) |
| T8 | `list_production_runs` | read | `view:batches` |
| T9 | `create_production_run` | write, preview + confirm | `edit:batches` |
| T10 | `complete_production_run` | write, preview + confirm | `edit:batches` |
| T11 | `get_reconciliation_variance` | read | `view:inventory_audit` |

| # | Bug | Root cause (section) |
|---|---|---|
| B1 | A blank Create Recipe form fails with no error | 3.1 |
| B2 | Recipe analytics shows 0 sales for "Original Pretzel" and "Bitz" | 3.2 |
| B3 | Dip recipes cost $0.30 in the app and $0.44 in the MCP | 3.3 |

## 2. Decisions of the user (2026-12-22)

1. **B3:** $0.44 is the correct cost of 1 cup of "SAUCE CHEDDAR CHEESE CUP".
   The app must use the SQL rule.
2. **B2 match rule:** keep the match on `pos_item_name` only. For a second
   POS name (Focus "Bitz" against Toast "Wetzel's Bitz with Butter and Salt"),
   the user makes a second recipe that maps to the other POS name. This
   design fixes only the row cap.
3. **Prep runs:** list, create and complete.
4. **Delivery:** one PR.

## 3. Root causes (live evidence and code)

Evidence: two read-only connector calls on 2026-12-20, restaurant
"Wetzel's - Cold Stone - Alamo Ranch" (`7c0c76e3-...`):
`get_recipe_analytics` (include_zero_sales) and `get_item_sales`
(2026-11-20 to 2026-12-19).

### 3.1 B1: blank Create Recipe form

There are two dialogs with the label "Create Recipe".

**Menu-item recipe** (`src/components/RecipeDialog.tsx`):

- The schema needs a name and at least one ingredient with a product
  (`src/components/RecipeDialog.tsx:42-59`). The default form has one
  ingredient row with `product_id: ''` (`src/components/RecipeDialog.tsx:117`).
- **Main silent path:** a blank name gets focus, because React Hook Form
  `shouldFocusError` is on and the name `Input` gets `field.ref`
  (`src/components/RecipeDialog.tsx:435-439`). A blank product does not.
  `SearchableProductSelector` takes no `ref` and drops the `aria-invalid` and
  `aria-describedby` props of `FormControl`
  (`src/components/SearchableProductSelector.tsx:22-49`, `:96-104`).
  `RecipeIngredientItem` does not pass `field.ref`
  (`src/components/RecipeIngredientItem.tsx:148-155`). So a form with a name
  and no product shows small inline text, maybe out of view in the scroll
  area, and nothing gets focus.
- `form.handleSubmit(onSubmit)` gets no `onInvalid` callback
  (`src/components/RecipeDialog.tsx:420`). No toast shows.
- No element shows the root error of `ingredients` (the array `min(1)`).
  With zero rows the card shows only "No ingredients added yet"
  (`src/components/RecipeDialog.tsx:606-614`).
- `createRecipe` returns `null` with no toast when `user` is null
  (`src/hooks/useRecipes.tsx:703`). `onSubmit` closes the dialog with no
  condition (`src/components/RecipeDialog.tsx:334`), also when
  `updateRecipe` returns `false` (`src/components/RecipeDialog.tsx:293`).
  The catch logs only to the console (`src/components/RecipeDialog.tsx:337`).
- `createRecipe` inserts the recipe row first. When the ingredient insert
  fails, it returns `null` and the recipe row stays
  (`src/hooks/useRecipes.tsx:713-751`, `:765-772`).
- "Create from base" disables the button with no text when the name is blank
  or equal to the base name (`src/components/RecipeDialog.tsx:221`, `:641`).

**Prep recipe** (`src/components/prep/EnhancedPrepRecipeDialog.tsx`):

- The save button is disabled while the name is blank
  (`src/components/prep/EnhancedPrepRecipeDialog.tsx:1127`). No text tells
  why. A click on it does nothing. The check has no trim, so a name of only
  spaces passes.
- The name input is in the Details tab, which renders only when that tab is
  active (`src/components/prep/EnhancedPrepRecipeDialog.tsx:448`, `:465`).
- The parent handler returns with no message when no restaurant is selected
  (`src/pages/PrepRecipesEnhanced.tsx:125`).
- `createPrepRecipe` and `updatePrepRecipe` catch their own errors, show a
  toast, and return `null` or `false` (`src/hooks/usePrepRecipes.tsx:601-608`,
  `:739-745`; `:489` returns `null` when `user` is null). The parent ignores
  the return value and closes the dialog
  (`src/pages/PrepRecipesEnhanced.tsx:160-171`). Its catch logs only to the
  console (`src/pages/PrepRecipesEnhanced.tsx:174`).

### 3.2 B2: zero sales

- The MCP reads every matching sale row in one PostgREST request with no
  paging (`supabase/functions/_shared/recipeAnalytics.ts:253-260`).
  PostgREST stops at `max_rows = 1000` with no error
  (`supabase/config.toml:9`). The row order is not stable, so the items in
  the rows past 1000 show 0 sales.
- Live data: Toast sold "Original Pretzel with Butter & Salt" 184 times and
  "Wetzel's Bitz with Butter and Salt" 192 times in 30 days. The recipe
  `pos_item_name` values are equal to these names. The MCP gives
  `total_quantity_sold: 0` for both. "Pizza Bitz" shows 3 (one Focus week
  only). The two POS sources give more than 1000 sale rows in 30 days.
- The app "Recipe Intelligence" report has the same cap. It reads every
  sale row of the period with no item filter and no paging
  (`src/hooks/useRecipeIntelligence.tsx:131-136`, `:140-145`), then skips a
  recipe with no rows (`src/hooks/useRecipeIntelligence.tsx:177`).
- The current-period read has no upper date bound (`.gte` only,
  `src/hooks/useRecipeIntelligence.tsx:131-136`), so it ignores `dateTo`.
- The hook also groups the rows by `sale_date` for the "Cost & Margin
  Trends" chart (`src/hooks/useRecipeIntelligence.tsx:224-243`,
  `src/components/RecipeIntelligenceReport.tsx:575`).
- The Recipes page does not have this bug. Its RPC `get_recipe_sales_stats`
  sums in SQL (`supabase/migrations/20261006130000_get_recipe_sales_stats_definer.sql:37-54`).

### 3.3 B3: dip cost

Live data, each line is 1 `cup` of a cup product:

| Recipe | Stored `estimated_cost` (app) | MCP `portion_cost` | Ratio |
|---|---|---|---|
| Cheddar Cheese Dip | 0.29587 | 0.4438 | 1.5 |
| Ranch Dip | 0.19647 | 0.2947 | 1.5 |
| Pizza Sauce | 0.27367 | 0.4105 | 1.5 |

- SQL inventory deduction, the authoritative rule (CLAUDE.md "Unit
  Conversion System"): when the recipe unit equals `uom_purchase`
  (`lower()` on both sides, no trim), cost is `cost_per_unit` for each unit
  and the deduction is the recipe quantity
  (`supabase/migrations/20260930120200_recipe_yield_deduction.sql:159-166`).
  A NULL `uom_purchase` never matches (`COALESCE(uom_purchase, '')`).
- The Deno engine of the MCP has the same rule, with a trim
  (`supabase/functions/_shared/inventoryConversion.ts:206-216`).
- The app engine has no such step. `cup` is not in `COUNT_UNITS`
  (`src/lib/enhancedUnitConversion.ts:7`), so `getProductUnitInfo` sets
  `quantityPerPurchaseUnit = sizeValue` (`src/lib/enhancedUnitConversion.ts:55`).
  `calculateInventoryImpact` then divides by it
  (`src/lib/enhancedUnitConversion.ts:558`). With `size_value = 1.5` the app
  cost is 1/1.5 of the SQL cost.
- The cross-check test does not catch this: it always passes
  `purchaseQuantity = 1` (`tests/unit/crossValidation.test.ts:50-59`), but
  the app passes `quantityPerPurchaseUnit` (`src/lib/recipeYield.ts:89-98`).
- The other SQL branches (count to container, volume, weight, density)
  divide by the package size too
  (`supabase/migrations/20260930120200_recipe_yield_deduction.sql:168-260`).
  So the drift is only in the direct match.
- The MCP output has two costs in one recipe. `estimated_cost`, `margin` and
  `food_cost_percentage` come from the stored `recipes.estimated_cost`
  (`supabase/functions/_shared/recipeAnalytics.ts:294`). `portion_cost` and
  `loaded_cost` come from the Deno engine, for the first 20 recipes only
  (`supabase/functions/ai-execute-tool/index.ts:511`, `:577-585`).
- The MCP sets `purchase_unit` to the recipe unit when `uom_purchase` is
  NULL (`supabase/functions/ai-execute-tool/index.ts:565`). That forces a
  direct match that SQL never makes.
- The app writes the stored cost ("heal") for active recipes from every page
  that mounts `useRecipes` (`src/hooks/useRecipes.tsx:301`, `:625`), when the
  user has `edit:recipes`. Inactive recipes keep a stale stored cost.

## 4. Fixes of the bugs

### D1 (B1) Create Recipe errors

Menu-item recipe:

1. `SearchableProductSelector`: wrap the trigger `Button` in `forwardRef`,
   and forward `aria-invalid` and `aria-describedby` to it.
   `RecipeIngredientItem` passes `field.ref` of the product field. Then
   `shouldFocusError` focuses the Product combobox.
2. `RecipeDialog`: pass `onInvalid` to `form.handleSubmit`. It shows a
   destructive toast with the title "Recipe not saved" and the first error
   as the description. A small helper `firstRecipeFormError(errors)` takes
   the first error in DOM order: name, serving size, then
   `ingredients[i].<field>`, then the ingredients root error.
3. `RecipeDialog`: show `errors.ingredients?.root?.message` (or
   `.message`) directly under the "Add Ingredient" header, with
   `role="alert"` and `text-[13px] text-destructive`.
4. `useRecipes.createRecipe`: when `user` is null, show a destructive toast
   "Sign in again" and return `null`. When the ingredient insert fails,
   delete the new recipe row before it returns `null`. A retry then makes no
   duplicate recipe.
5. `RecipeDialog.onSubmit`: close the dialog only when every save step
   succeeds, for create and for update. On a failure, keep the dialog open
   and show an inline error block next to the submit button
   (`role="alert"`, `text-[13px] text-destructive`) with the message. The
   toast is a second channel. A change of any field clears the block.
6. "Create from base": keep the button enabled. A click with a blank name or
   the base name shows an inline `role="alert"` error ("Use a name
   different from {base}") and focuses the name.

Prep recipe:

7. `EnhancedPrepRecipeDialog`: keep the save button enabled. A click with a
   blank `formValues.name.trim()` calls `setActiveTab('details')`, sets an
   inline error under "Recipe Name" (`role="alert"`, with an `id`), sets
   `aria-invalid` and `aria-describedby` on the input, and focuses the input
   after the render (an effect on the error state). It saves nothing. A
   change of the name clears the error.
8. The `onSubmit` contract of `EnhancedPrepRecipeDialog` becomes
   `Promise<boolean>`. The dialog closes only on `true`. On `false` it shows
   the inline error block of item 5 and no second toast, because the hook
   already showed one.
9. `PrepRecipesEnhanced.handleSaveRecipe` returns `false` when no
   restaurant is selected (with a toast "Select a restaurant"), when
   `createPrepRecipe` returns `null`, or when `updatePrepRecipe` returns
   `false`. It closes the dialog only on success. Its catch shows a toast and
   returns `false`.

### D2 (B2) Sales in SQL

New SQL function `public.get_recipe_sales_daily(p_restaurant_id uuid,
p_start_date date, p_end_date date)` returns `(recipe_id uuid, sale_date
date, quantity_sold numeric, total_sales numeric)`, ordered by
`sale_date, recipe_id`. Both dates are inclusive.

- One row for each recipe and day with a match. The trend chart needs the
  day (section 3.2). Totals are the sum of the days, in TS.
- Callers read the rows in pages with `.range()` of 1000 rows. The order is
  stable, so the pages do not skip or repeat rows. 200 recipes for 93 days
  give at most 18,600 rows, 19 pages.
- Match key: `COALESCE(NULLIF(r.pos_item_name, ''), r.name) = us.item_name`.
  This is the key of both TS paths today
  (`supabase/functions/_shared/recipeAnalytics.ts:253`,
  `src/hooks/useRecipeIntelligence.tsx:172`). JS `''` is falsy, so
  `NULLIF` keeps the same behavior.
- Sums: `SUM(COALESCE(us.quantity, 0))` and
  `SUM(COALESCE(us.total_price, 0))`. These are the TS sums today
  (`supabase/functions/_shared/recipeAnalytics.ts:283-284`,
  `src/hooks/useRecipeIntelligence.tsx:179-180`). No sale-line filter is
  added. This keeps the numbers of the Recipes page RPC
  `get_recipe_sales_stats`, which has no such filter either.
- Recipes active and inactive. The caller filters on `is_active` as today.
- `STABLE`, `SECURITY DEFINER`, owner `postgres`, `SET search_path = ''`,
  with the explicit check
  `public.user_has_capability(p_restaurant_id, 'view:recipes')` in the
  WHERE. This copies `get_recipe_sales_stats` and its reason (lesson
  2026-10-06 in `memory/lessons.md`: a correlated RLS subplan ran once for
  each sale row). A caller with no capability gets zero rows. The SQL
  clamps the span to 366 days.
- `REVOKE ALL ... FROM PUBLIC, anon; GRANT EXECUTE ... TO authenticated, service_role`.
- Index: `idx_unified_sales_restaurant_keyset` on `(restaurant_id,
  sale_date, created_at, id)`
  (`supabase/migrations/20260720120001_bulk_deduction_keyset_batching.sql:159-160`).
  The old `idx_unified_sales_restaurant_date` is dropped there (`:158`).
  The window scan uses the index and fetches `item_name`, `quantity` and
  `total_price` from the heap. The build records `EXPLAIN (ANALYZE,
  BUFFERS)` on local data with 100,000 sale rows in the PR. This container
  has no production SQL access, so a production plan is not part of the PR.
- Callers:
  - `calculateRecipeProfitability` (Deno) reads the window once. It
    computes the start and end dates as restaurant days with `ctx.tz`.
    Today it uses a UTC date (`supabase/functions/_shared/recipeAnalytics.ts:247-249`).
  - `useRecipeIntelligence` reads the current window `[dateFrom, dateTo]`
    and the previous window `[dateFrom - period, dateFrom - 1 day]`. The
    current window now respects `dateTo`. This is an intended change: the
    old read ignored `dateTo` (section 3.2).
- `useRecipeIntelligence` moves to React Query (CLAUDE.md "No Manual
  Caching"): `queryKey: ['recipe-intelligence', restaurantId, fromISO,
  toISO]`, `staleTime: 30000`, `refetchOnWindowFocus: true`. It returns
  `error`. `RecipeIntelligenceReport` shows an error state with a retry
  button. Today an error shows the false empty text "No recipe data
  available" (`src/components/RecipeIntelligenceReport.tsx:108-121`).
- The `inventory_transactions` read in the same hook keeps its cap. That
  read feeds only the ingredient cost trend, not sales. It is a deferred
  item (section 9).

### D3 (B3) One cost rule

1. `calculateInventoryImpact` gets a new step 0. It runs only when the raw
   `uom_purchase` of the product is not empty and
   `recipeUnit.toLowerCase() === uom_purchase.toLowerCase()`. It returns
   `inventoryDeduction = recipeQuantity`,
   `costImpact = recipeQuantity * costPerPackage`, and
   `percentageOfPackage = recipeQuantity * 100`. This copies the SQL direct
   match: `lower()` on both sides, no trim, never on a NULL `uom_purchase`.
   The derived purchase unit of `getProductUnitInfo`
   (`uom_purchase || sizeUnit || 'unit'`, `src/lib/enhancedUnitConversion.ts:31`,
   `:50-52`) is not used for this step.
2. The MCP passes the raw `uom_purchase` (empty string when NULL) to the
   Deno engine, not the recipe unit (`supabase/functions/ai-execute-tool/index.ts:565`).
   The Deno trim stays. Recipe units come from the `measurement_unit` enum,
   so only a `uom_purchase` with spaces can differ (section 8).
3. A new cross-check test calls `computeLineCost` (the real app path, with
   `quantityPerPurchaseUnit = size_value`) for a direct match with
   `size_value = 1.5` and asserts the SQL cost. More cases: a NULL
   `uom_purchase` with `size_unit = 'cup'`, a measurement purchase unit
   (`uom_purchase = 'lb'`, `size_value = 50`), and a case difference.
4. MCP `get_recipe_analytics` uses one cost. The Deno engine computes the
   cost of every returned recipe (not only the first 20). Then
   `estimated_cost`, `margin`, `food_cost_percentage` and
   `profit_per_serving` use `loaded_cost`. The fallback is the app rule:
   when the computed total is 0, use the stored `estimated_cost`
   (`totalCost || recipe.estimated_cost || 0`, `src/hooks/useRecipes.tsx:196`).
   The sort and the averages use the new values.
5. When an MCP tool writes `estimated_cost` (D6), a line that the Deno
   engine converts only with its 1:1 fallback counts as 0. The app gives 0
   for the same line (`src/hooks/useRecipes.tsx:137-141`). So the app heal
   does not write a different value later.
6. In-app signal: when the recipe unit equals the raw `uom_purchase` and
   `size_value` is not 1, `RecipeConversionInfo` and the
   `RecipeIngredientItem` row show a note: "Unit matches the purchase unit.
   Cost is `cost_per_unit` for each {unit}. Size {size} is not used." The
   note has an "Edit product" action through the existing `onEditProduct`,
   and uses `bg-muted/30 border-border/40`.
7. No data migration.

Effect:

- The cost changes for every line where the recipe unit equals a non-empty
  `uom_purchase` and `size_value` is not 1 (and not empty). This includes
  measurement purchase units: for `uom_purchase = 'lb'`, `size_value = 50`,
  1 `lb` now costs `cost_per_unit`, the same as the SQL deduction. SQL does
  not agree with itself for that product: 16 `oz` costs
  `cost_per_unit / 50` (weight branch,
  `supabase/migrations/20260930120200_recipe_yield_deduction.sql:218-250`).
  This design copies SQL and does not change it (section 8).
- Values that the app writes:
  - `recipes.estimated_cost` of active recipes, through the heal, with no
    preview.
  - Prep costs: `prepCostCalculation.calculateIngredientsCost` calls
    `calculateInventoryImpact` (`src/lib/prepCostCalculation.ts:115-127`).
    Its result goes to the output product `cost_per_unit` and to the prep
    `estimated_cost` on the next prep save
    (`src/hooks/usePrepRecipes.tsx:356`, `:503`), and to the expected cost
    of the next production run (`src/hooks/useProductionRuns.tsx:332`).
    Saved prep values stay as they are until the next save.
- The PR body gives a read-only SQL query that counts the affected lines,
  grouped by `uom_purchase`, with the old and new cost. This container has
  no production SQL access, so the user or a session with `supabase-prod`
  runs it before the merge.

## 5. The new tools

### D4 Architecture

All 11 tools are "web tools": a module in `supabase/functions/_shared/`, a
definition in `mcpWebToolDefs.ts`, and a group runner in `mcpWebTools.ts`.

- Definitions go in `supabase/functions/_shared/mcpWebToolDefs.ts` with the
  others (`:561-601`). Limits go in `mcpWebToolLimits.ts`, because the defs
  file must not import a tool module (`mcpWebToolDefs.ts:5-8`).
- `WebToolGate` gets the capabilities `view:recipes`, `edit:recipes`,
  `view:inventory`, `edit:inventory`, `view:batches`, `edit:batches`,
  `view:inventory_audit` (today `mcpWebToolDefs.ts:30-32`). These exist in
  `user_has_capability`
  (`supabase/migrations/20260806140000_legacy_role_sensitive_flags.sql:109-126`).
- New groups: `recipe` (T1-T4, T7), `inventory` (T5, T6, T11), `production`
  (T8-T10). New modules: `mcpRecipeTools.ts`, `mcpInventoryTools.ts`,
  `mcpProductionTools.ts`. Each has a `run<Group>Tool(name, args, ctx)`
  entry, as `runItemSalesTool` does.
- The dispatcher needs no new `case` (`supabase/functions/ai-execute-tool/index.ts:3937`, `:3985-3994`).
  The catalog, the role filter and the write annotations come from
  `WEB_TOOLS` and `WEB_WRITE_TOOL_NAMES`.
- Write tools use `runWriteFlow` (`supabase/functions/_shared/mcpWriteFlow.ts:186-219`):
  `preview: true` returns a `preview_token`; `confirmed: true` with the same
  args and the token writes.
- Costs in the tools use the Deno engine (`calculateDeduction` in
  `inventoryConversion.ts`, through `buildRecipeDeductions` in
  `recipeAnalytics.ts`). After D3 the app engine and the Deno engine agree on
  the direct match.
- Every result stays under the 40,000-character cap of the handler
  (`MAX_TOOL_TEXT_CHARS`, `supabase/functions/_shared/mcpHandler.ts:40`).
  Lists have a `limit` (default 50, max 200) and a keyset `cursor`. Each
  list also cuts the page at a character budget and returns `next_cursor`
  for the rest. This copies `supabase/functions/_shared/mcpItemSalesTool.ts:31`.
  A unit test fills a page at `limit` 200 with long rows.
- Cursors are opaque base64url JSON of the last sort key. Keyset filters on
  a text key use the PostgREST `or()` form with double-quoted values, with
  `"` and `\` escaped, so names with commas, quotes or parentheses work.

### D5 Read tools

**T1 `list_recipes`**. Args: `search` (name or POS name contains, max 100
characters), `include_inactive` (default false), `unmapped_only` (no
`pos_item_name`), `limit`, `cursor`. Each row: `id`, `name`,
`pos_item_name`, `pos_item_id`, `serving_size`, `cost` (Deno loaded cost),
`ingredient_count`, `is_active`, `is_prep_recipe` (a `prep_recipes` row
links it), `updated_at`. Order: `name`, `id` (keyset on both).

**T2 `get_recipe`**. Args: `recipe_id`, `days_back` (default 30, max 93).
Result: the recipe fields, `pos_mapping` (`pos_item_name`, `pos_item_id`,
`quantity_sold`, `total_sales`, `avg_price` from D2 in the window), the
ingredients (product id and name, quantity, unit, purchase unit, size,
`cost_per_unit`, yield, line cost, `conversion_method`, and a `warning` when
the engine used its 1:1 fallback), the total cost, and `is_prep_recipe`.

**T5 `list_inventory_products`**. Args: `search`, `category`, `limit`,
`cursor`. Each row: `id`, `name`, `category`, `current_stock`,
`purchase_unit` (`uom_purchase`), `size_value`, `size_unit`,
`cost_per_unit`, `recipe_unit_costs` and `updated_at`.
`recipe_unit_costs` is the cost of 1 recipe unit for each unit that the Deno
engine converts with no fallback. It comes from `calculateDeduction` with
quantity 1, so it is the cost that a recipe line gets. Units tried: the
purchase unit, `each`, the weight units (`oz`, `lb`, `g`, `kg`) and the
volume units (`fl oz`, `cup`, `tbsp`, `tsp`, `ml`, `L`, `gal`, `qt`). The
character budget of D4 limits the page.

**T7 `get_unmapped_pos_items`**. New SQL function
`public.get_unmapped_pos_items(p_restaurant_id uuid, p_start_date date,
p_end_date date, p_limit integer)`. It returns `(item_name, pos_systems
text[], quantity_sold, total_sales, last_sold date, near_match_recipe
text)`, ordered by `total_sales DESC, item_name`.

- Sale rows: `adjustment_type IS NULL`,
  `lower(COALESCE(item_type, 'sale')) = 'sale'`, `parent_sale_id IS NULL`.
  These are the sale-line filters of `get_item_sales`
  (`supabase/migrations/20261219120200_get_item_sales_toast_server.sql:136-139`).
  T7 lists POS items, so it counts the same rows as the item sales tool.
  A mapped item is not in T7, so T7 and the D2 totals never show two numbers
  for one item.
- Match rule: an item is unmapped when no active recipe of the restaurant
  has `pos_item_name = item_name` or `name = item_name` (exact). This is the
  rule of the SQL inventory deduction
  (`supabase/migrations/20260930120200_recipe_yield_deduction.sql:121-127`).
  So T7 lists exactly the items that deduct no stock.
- `near_match_recipe` is the name of a recipe that matches with `lower()`
  only, or an inactive recipe that matches exactly. It tells the user why
  the item deducts no stock.
- An existing function, `get_unmapped_sale_item_names`
  (`supabase/migrations/20260728120000_get_unmapped_sale_item_names.sql:28-53`),
  feeds the `/recipes` banner. It matches with `lower()`, counts inactive
  recipes as mapped, and has no sale-line filter. T7 does not reuse it,
  because the banner rule hides items that the deduction skips. A change of
  the banner is out of scope (section 9).
- `STABLE`, `SECURITY DEFINER`, owner `postgres`, `SET search_path = ''`,
  with two checks: `view:recipes` and `view:pos_sales` (else `42501`). The
  SQL clamps `p_limit` to 1-200 and raises `22023` for a span over 93 days,
  because PostgREST can call it directly. The tool checks the same limits.
- `REVOKE ALL ... FROM PUBLIC, anon; GRANT EXECUTE ... TO authenticated, service_role`.

**T8 `list_production_runs`**. Args: `status` (list of
`planned|in_progress|completed|cancelled|draft`), `start_date`, `end_date`
(restaurant days), `limit`, `cursor`. The date filter is a two-branch
PostgREST `or()`: `scheduled_for` in the window, or `scheduled_for` is null
and `created_at` in the window. Each row: `id`, `prep_recipe_id`, prep
recipe name, `status`, target and actual yield and unit,
`expected_total_cost`, `actual_total_cost`, `cost_per_unit`,
`variance_percent`, `scheduled_for`, `completed_at`, `updated_at`. Order:
`created_at DESC, id DESC` (keyset on both).

**T11 `get_reconciliation_variance`**. Args: `reconciliation_id`
(optional), or `start_date` / `end_date` (default: the latest submitted
count), `limit` (items, default 50, max 200). Result: each submitted count
in scope (`date`, `items_counted`, `items_with_variance`,
`shrinkage_value`), and the items ordered by `abs(variance_value)` desc:
product, category, unit, `expected_quantity`, `actual_quantity`, `variance`,
`unit_cost`, `variance_value`. Totals: shrinkage (sum of negative values),
overage (sum of positive values), net. The totals use all items; the list
uses `limit` and the character budget. The source is the same as
`useReconciliationVariance` (`src/hooks/useReconciliationVariance.tsx:80-105`),
with `readAllRows` for the items.

### D6 Recipe writes (T3, T4)

Args of `create_recipe`: `name` (1-200 characters), `description`,
`pos_item_name`, `pos_item_id`, `serving_size` (> 0, default 1),
`ingredients` (1-100 rows: `product_id`, `quantity` > 0, `unit` from the
`measurement_unit` enum, `notes`, `yield_pct_override` 50-100 or null).
Args of `update_recipe`: `recipe_id` plus any of the fields above. A sent
`ingredients` list replaces all lines.

Preview checks and data:

- Each product is a product of the restaurant (`NOT_FOUND` with the ids).
- A unit that the Deno engine converts only with its 1:1 fallback gives a
  `warnings[]` entry (not an error). The line counts as 0 in the cost (D3
  item 5). The app shows the same case as a conversion error with cost 0.
- `pos_item_name` that another active recipe holds gives the error
  `POS_ITEM_ALREADY_MAPPED` with that recipe. The SQL deduction takes the
  first match only (`LIMIT 1`,
  `supabase/migrations/20260930120200_recipe_yield_deduction.sql:121-127`), so
  two recipes on one POS name give an unclear deduction.
- `update_recipe` on a recipe that a `prep_recipes` row links gives
  `PREP_RECIPE_LINKED`. The app copies the prep ingredients into that recipe
  from the browser, with a DELETE and an INSERT on `recipe_ingredients`
  (`src/hooks/usePrepRecipes.tsx:676-699`). A direct edit is lost on the next
  prep save.
- The preview shows the lines with their cost, the total cost, and for
  `update_recipe` the old and the new values of each changed field and the
  old and the new cost.

Confirm: one RPC `public.mcp_save_recipe(p_restaurant_id uuid,
p_recipe_id uuid, p_expected_updated_at timestamptz, p_fields jsonb,
p_ingredients jsonb, p_estimated_cost numeric)`. `SECURITY INVOKER`, so the
RLS of `recipes` and `recipe_ingredients` (`edit:recipes`) guards it.
`SET search_path = ''`. `REVOKE ALL ... FROM PUBLIC, anon; GRANT EXECUTE ...
TO authenticated`. One transaction:

1. Checks in SQL for both paths:
   - Only these `p_fields` keys are read: `name`, `description`,
     `pos_item_name`, `pos_item_id`, `serving_size`. The RPC never sets
     `restaurant_id`, `is_active` or `created_by` from the jsonb.
   - Every `product_id` of `p_ingredients` must be a product with
     `restaurant_id = p_restaurant_id`, else `P0002`. Reason: the
     `recipe_ingredients` INSERT policy checks only the restaurant of the
     recipe (`supabase/migrations/20260120100100_update_rls_for_collaborators.sql:117-125`),
     and the deduction joins `products` on `id` only
     (`supabase/migrations/20260930120200_recipe_yield_deduction.sql:146-150`).
     A user of two restaurants could link a product of restaurant B to a
     recipe of restaurant A. The token is not signed, so the preview check
     alone is not sufficient.
   - When `pos_item_name` is set, take
     `pg_advisory_xact_lock(hashtextextended(p_restaurant_id::text || '|' || pos_item_name, 0))`,
     then check again that no other active recipe holds it. A conflict
     raises `P0001` with the message prefix `POS_ITEM_ALREADY_MAPPED:`.
2. Create (`p_expected_updated_at` null): insert the recipe with the id
   `p_recipe_id`, then the lines. On `23505`, the RPC reads the constraint
   name with `GET STACKED DIAGNOSTICS`. Only for `recipes_pkey`, and only
   when the existing row has `restaurant_id = p_restaurant_id` and
   `created_by = auth.uid()`, does the tool return the recipe with
   `already_created: true` (idempotent). Else it returns `CONFLICT`.
3. Update: `SELECT 1 FROM recipe_ingredients WHERE recipe_id = p FOR UPDATE`,
   then `SELECT ... FROM recipes WHERE id = p AND restaurant_id = r FOR UPDATE`.
   No row raises `P0002`. A different `updated_at` raises `PT409`
   (`STALE_PREVIEW`). A linked `prep_recipes` row raises `P0001` with the
   prefix `PREP_RECIPE_LINKED:`. Then update the fields, and when
   `p_ingredients` is not null, delete and insert the lines.
4. Write `estimated_cost` (the preview cost, D3 item 5).

The tool maps the `P0001` message prefixes to the error codes of the
preview. `failFromRpc` already maps `P0002`, `PT409`, `42501`, `40P01` and
`55P03`.

The id of a new recipe: the preview makes a random UUID and puts it in the
token rows (`rows: [{ id, updated_at: '' }]`, `tokenIds: null`). The confirm
takes the id from the token, so a new preview gives a new id (lesson
2026-11-29 in `memory/lessons.md`: hash a per-attempt value, not only the
args). The token is not signed. A forged id is only a UUID, and the SQL
checks of step 1 and RLS still limit the restaurant.

**New trigger** `recipe_ingredients_touch_recipe`: an `AFTER INSERT`, an
`AFTER UPDATE` and an `AFTER DELETE` trigger `FOR EACH STATEMENT` with
transition tables. Postgres refuses transition tables on a trigger with more
than one event, so there are three. Each sets `recipes.updated_at = now()`
for the recipe ids of the changed rows (for UPDATE, the union of the old and
the new `recipe_id`).

- Reason: two app paths replace ingredients with a DELETE and an INSERT and
  do not change the `recipes` row: `useRecipes`
  (`src/hooks/useRecipes.tsx:834-850`) and `usePrepRecipes`
  (`src/hooks/usePrepRecipes.tsx:676-699`). Without the trigger, the stamp of
  the token does not see an ingredient edit.
- The function is `SECURITY DEFINER`, owner `postgres`,
  `SET search_path = ''`. It touches only the ids in the transition tables.
  Reason: a cascade from a product DELETE by a role with no `edit:recipes`
  (for example `collaborator_inventory`) runs the trigger as that user.
  Under RLS the touch would change no row and give no error.
- It locks the target recipes in `id` order
  (`SELECT ... ORDER BY id FOR UPDATE`) before the UPDATE. Two statements
  that touch many recipes (two product deletes) then cannot deadlock.

**TLA+** (`specs/tla/recipe-update/`): the model has the MCP confirm (lock,
lock, check and write) and the two app requests (DELETE, INSERT), with the
row locks.

| Config | Result | Meaning |
|---|---|---|
| `RecipeUpdate.cfg` (planned) | pass, 44 distinct states | No lost update, no deadlock |
| `RecipeUpdate_NoTouch.cfg` | `Invariant NoLostUpdate is violated.` | The trigger is necessary |
| `RecipeUpdate_RecipeFirst.cfg` | `Deadlock reached.` | The RPC must lock the ingredient rows before the recipe row |

A DELETE locks its target rows before its triggers run. So the app takes the
ingredient locks, then the recipe lock (in the trigger). The RPC takes them
in the same order. The app INSERT also takes a `FOR KEY SHARE` lock on the
recipe row (the FK check), which waits for the RPC `FOR UPDATE`. The model
does not cover the "both sets" result of section 8 (app DELETE before the
preview, app INSERT after the MCP commit). That result is an accepted risk.

### D7 Product unit conversion (T6)

Args: `product_id`, and one or more of `purchase_unit` (`uom_purchase`),
`size_value` (> 0 or null), `size_unit`, `cost_per_unit` (>= 0, optional).
Units must be in the `measurement_unit` enum list. The preview shows:

- the old and the new values;
- the old and the new `recipe_unit_costs`;
- each recipe that uses the product with its old and new cost (max 50
  recipes, with a count);
- a warning when `purchase_unit` changes and `current_stock` is not 0 or
  `cost_per_unit` is more than 0. The warning states the old and the new
  meaning, for example "3 case at $40.00 for each case now reads as 3 lb at
  $40.00 for each lb". It tells the user to send a new `cost_per_unit` and
  to count the stock again.

Confirm: `.update(...).eq('id', id).eq('restaurant_id', r)`, plus a guard
on each column that T6 can change: `uom_purchase`, `size_value`,
`size_unit` and `cost_per_unit` must equal the preview values (`.is(col,
null)` for a null value). `.select('id')`. Zero rows give `STALE_PREVIEW`.
The guard does not use `updated_at`. Reason: the trigger
`update_products_updated_at` changes `updated_at` on every UPDATE
(`supabase/migrations/20250920123920_6293feda-82b3-4972-839c-63ef0c3903c7.sql:79-82`),
and each POS deduction changes `current_stock`. A busy product would always
give `STALE_PREVIEW`. The token rows hold the old values. `current_stock`
does not change. The tool text says that `cost_per_unit` is the cost of one
purchase unit.

### D8 Production runs (T9, T10)

**Policy fix.** The INSERT policy of `production_run_ingredients` still uses
the legacy role list `('owner','manager','chef','staff')`
(`supabase/migrations/20251229120000_create_prep_production_tables.sql:264-274`).
`operations_manager`, `collaborator_chef` and
`collaborator_operations_manager` pass the `edit:batches` gate
(`supabase/migrations/20260806140000_legacy_role_sensitive_flags.sql:124`),
so a confirm from them fails with `42501`. A new migration changes the
SELECT, INSERT and UPDATE policies of `production_run_ingredients` to
`user_has_capability(pr.restaurant_id, 'view:batches' | 'edit:batches')`
through the parent run. This copies the `production_runs` policies
(`supabase/migrations/20260120100100_update_rls_for_collaborators.sql:403-416`).

**T9 `create_production_run`**. Args: `prep_recipe_id`, `target_yield`
(> 0, default the prep recipe `default_yield`), `target_yield_unit` (default
`default_yield_unit`), `scheduled_for` (date), `notes`, `status` (`planned`
or `in_progress`, default `planned`). The preview shows the scaled lines
(`quantity * target_yield / default_yield`, as
`src/hooks/useProductionRuns.tsx:180-212`), their expected cost, and a
`warnings[]` entry for each line where `current_stock` is less than the
deduction. A target that is not a whole multiple of `default_yield` gives a
warning: the complete step needs a whole multiple
(`supabase/migrations/20260705000000_fix_prep_shadow_recipe_costing.sql:459-461`).

Confirm: RPC `public.mcp_create_production_run(p_restaurant_id, p_run_id,
p_prep_recipe_id, p_target_yield, p_target_yield_unit, p_scheduled_for,
p_status, p_notes, p_expected_total_cost)`. `SECURITY INVOKER` (RLS of
`production_runs`), `SET search_path = ''`, `REVOKE ... FROM PUBLIC, anon`,
`GRANT ... TO authenticated`. One transaction:

1. The prep recipe must have `restaurant_id = p_restaurant_id`, else
   `P0002`.
2. Insert the run with `created_by = auth.uid()`, then insert the lines from
   `prep_recipe_ingredients` in SQL.
3. The id comes from the token, as in D6. On `23505` the same constraint,
   restaurant and `created_by` check as D6 applies
   (`production_runs_pkey`); the tool returns the run with
   `already_created: true`.

**T10 `complete_production_run`**. Args: `run_id`, `actual_yield` (> 0),
`actual_yield_unit` (default the run unit), `ingredients` (optional:
`product_id`, `actual_quantity`). The preview shows the deduction lines
(scaled by `actual_yield / default_yield`), the cost, the output product and
the stock that it gets. The tool text says that `actual_quantity` only
records the actual use. The stock deduction is the prep recipe times the
batch multiplier
(`supabase/migrations/20260705000000_fix_prep_shadow_recipe_costing.sql:470-481`,
`:495-512`).

- `actual_yield` that is not a whole multiple of `default_yield` gives
  `INVALID_ARGUMENTS` in the preview.
- A run with status `completed` or `cancelled` gives `INVALID_STATE`.
- A prep recipe with no `output_product_id` gives `NO_OUTPUT_PRODUCT`. The
  app makes that product in the browser before it calls the SQL
  (`src/hooks/useProductionRuns.tsx:460-498`). The SQL function adds the
  output stock and its transaction
  (`supabase/migrations/20260705000000_fix_prep_shadow_recipe_costing.sql:534-577`),
  but skips that step with no error when `output_product_id` is NULL
  (`:536`). The MCP tool does not copy the browser step. The error tells the
  user to set the output product in the app.

Confirm: RPC `public.mcp_complete_production_run(p_run_id,
p_expected_updated_at, p_actual_yield, p_actual_yield_unit, p_ingredients)`.
`SECURITY INVOKER`, `SET search_path = ''`, same grants. One transaction:

1. `SELECT ... FROM production_runs WHERE id = p FOR UPDATE`. No row raises
   `P0002`. A different `updated_at` raises `PT409`. A status not in
   (`planned`, `in_progress`, `draft`) raises `22023`.
2. A prep recipe with no `output_product_id` raises `P0001` with the prefix
   `NO_OUTPUT_PRODUCT:` (the preview check, again under the lock).
3. Call `public.complete_production_run(...)`.

Reason: `complete_production_run` completes a cancelled run, and checks only
membership
(`supabase/migrations/20260705000000_fix_prep_shadow_recipe_costing.sql:434-444`).
The wrapper adds the lock, the stamp and the status check. The dispatcher
gate (`edit:batches`) is the capability check.

Lock order: the wrapper locks the run first, then the products (in the
deduction). The app calls `complete_production_run` directly, which locks
the products first and updates the run last
(`supabase/migrations/20260705000000_fix_prep_shadow_recipe_costing.sql:470-481`,
`:578+`). Two completions of the same run at the same time can raise
`40P01`. Postgres then aborts one transaction with no partial write.
`failFromRpc` maps `40P01` to `CONFLICT_RETRY`, and a retry sees the status
`completed`. This risk is accepted; no TLA+ model is added for it. D7 is one
guarded statement, which the existing model `specs/tla/mcp-shift-writes`
covers (token and stamp flow).

## 6. Security

- Gates in section 1. `staff` and `kiosk` never see these tools
  (`mcpWebToolDefs.ts:660-670`, `connectorRoles.ts:8-12`).
- New `SECURITY DEFINER` functions (D2, T7, the touch trigger) are owned by
  `postgres`, use `search_path = ''` and schema-qualified names. D2 and T7
  check `user_has_capability` with the given restaurant id, and give zero
  rows (D2) or `42501` (T7) on a failed check.
- Write RPCs are `SECURITY INVOKER`, so RLS applies. Each takes
  `p_restaurant_id`, filters on it, and checks in SQL that each linked row
  (product, prep recipe) belongs to that restaurant.
- Grants: `REVOKE ALL ... FROM PUBLIC, anon` on every new function.
- Tool results hold names from third parties (POS item names, product
  names). The connector text marks them as data
  (`supabase/functions/_shared/mcpHandler.ts:99`).

## 7. Tests

| Area | File | What |
|---|---|---|
| D1 | `tests/unit/RecipeDialogInvalidSubmit.test.tsx` (new) | First red test: name filled, product blank → the Product combobox has focus and `aria-invalid="true"`, toast "Recipe not saved"; zero ingredients shows the root alert; a failed create or update keeps the dialog open with the inline alert |
| D1 | `tests/unit/RecipeDialogCreateFromBase.test.tsx` (change `:87`) | The button stays enabled; a base-name click shows the alert and focuses the name |
| D1 | `tests/unit/useRecipesCreateCleanup.test.ts` (new) | A failed ingredient insert deletes the new recipe row |
| D1 | `tests/unit/EnhancedPrepRecipeDialog.test.tsx` (extend) | Blank name clicked from the Ingredients tab shows the Details tab, the alert and the focus; `onSubmit` `false` keeps the dialog open |
| D1 | `tests/unit/PrepRecipesEnhancedSave.test.tsx` (new) | The hook returns `null` → the handler returns `false` and the dialog stays open |
| D2 | `supabase/tests/<n>_get_recipe_sales_daily.sql` | 1,200 rows sum right; days; key with empty `pos_item_name`; inclusive window; no capability gives 0 rows |
| D2 | `tests/unit/recipeAnalyticsShared.test.ts` (new) | The Deno module pages the RPC and sums the days; restaurant-day dates |
| D2 | `tests/unit/useRecipeIntelligence.test.tsx` (new) | Current window respects `dateTo`; previous window ends the day before; trend rows by day; error state |
| D3 | `tests/unit/crossValidation.test.ts` (extend) | Direct match through `computeLineCost` with `size_value = 1.5`; NULL `uom_purchase`; `lb`/50; case |
| D3 | `tests/unit/recipeAnalyticsShared.test.ts` | `estimated_cost` and margin use the computed cost; 0 total falls back to stored |
| D3 | `prepCostCalculation.test.ts`, `batchCostCalculation.test.ts`, `useRecipesFetchPerformance.test.ts`, `recipeYield.test.ts`, `RecipeDialogCostSummary.test.tsx`, `useRecipesCostHeal.test.ts`, `inventorySimulation.test.ts` | Run all; change a direct-match case with `size_value` not 1 only where it asserts the old divided cost |
| D3 | `tests/unit/RecipeConversionInfo.test.tsx` (new) | The direct-match note shows when `size_value` is not 1 |
| D4 | `tests/unit/mcpWebToolRegistry.test.ts` | Iterates `WEB_TOOL_GATES` (`:16-18`), so it checks every new tool (gates, flow fields, titles) |
| D5-D8 | `tests/unit/mcpRecipeTools.test.ts`, `mcpInventoryTools.test.ts`, `mcpProductionTools.test.ts` | Arg checks, preview data, confirm paths, `STALE_PREVIEW`, idempotent create, the `P0001` prefix map, the character budget at `limit` 200, cursor quoting |
| D2, D6-D8, T7 | `supabase/tests/<n>_mcp_recipe_inventory_prep.sql` | RPC semantics; `PT409`; `P0002` for a product or prep recipe of another restaurant; field whitelist; `23505` checks; the touch trigger (recipe DELETE, product DELETE as `collaborator_inventory`, the `usePrepRecipes` pattern); the status check; the production policies for `operations_manager`, `collaborator_chef`, `collaborator_operations_manager`; T7 match rule and limits; grants |
| E2E | `tests/e2e/recipe-create-errors.spec.ts` | Menu dialog: no product → focus on the Product combobox and an alert; prep dialog: blank name from the Ingredients tab → Details tab, alert, focus; a valid recipe saves; one project at 375 × 667; `getByRole('alert')`, `toBeFocused()` |

E2E for the MCP tools: the tools run in an edge function. The cloud
container cannot start the edge runtime (lesson 2026-12-14 in
`memory/lessons.md`), so CI runs the spec. The spec calls the `mcp` function
with a test user (pattern of `tests/e2e/mcp-web-tools.spec.ts`).

## 8. Decided trade-offs

- **App ingredient replace is not atomic.** Two app paths delete, then
  insert, in two requests (`src/hooks/useRecipes.tsx:834-850`,
  `src/hooks/usePrepRecipes.tsx:676-699`). If an MCP confirm runs between
  them, the result can hold both sets. The MCP cannot see the INSERT before
  it commits. This risk exists today between two app users. Fix it in a
  later PR with one RPC for the app replace.
- **Two cost engines stay.** D3 fixes the direct-match drift only. The app
  gives cost 0 for a failed conversion, and the Deno engine uses 1:1
  (`supabase/functions/_shared/inventoryConversion.ts:304-310`). The MCP
  tools show that case as a warning and count it as 0 in a written cost.
- **Trim.** The Deno engine trims units and SQL does not. The app copies
  SQL. Only a `uom_purchase` with spaces can give a different MCP cost.
- **SQL direct match versus the weight and volume branches.** For a
  measurement purchase unit with a package size (`lb`, 50), 1 `lb` costs
  `cost_per_unit` and 16 `oz` costs `cost_per_unit / 50`. The decision of the
  user makes SQL the rule, so this design copies it and does not change it.
  T5 shows such products.
- **Lock order in D8** (section 5, D8): a rare `40P01` gives a retry.
- **No alias table** (decision 2 of the user).

## 9. Deferred

- `useRecipeIntelligence` reads `inventory_transactions` with no paging
  (`src/hooks/useRecipeIntelligence.tsx:149-160`).
- The MCP cannot make a missing output product for a prep recipe (D8).
- The `/recipes` banner function `get_unmapped_sale_item_names` uses a
  different match rule from the deduction (T7).
- `RecipeConversionPreview` has no importer and uses direct colors. It is
  not in the D3 impact list. Delete it in a later cleanup.

TLA+: model in `specs/tla/recipe-update/` (D6). D7 and D8 use the reasons in
the D8 note.
