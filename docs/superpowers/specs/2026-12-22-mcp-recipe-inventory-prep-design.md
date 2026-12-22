# MCP recipe, inventory and prep tools, and three recipe bug fixes

Date: 2026-12-22
Branch: `claude/busy-wright-9u0ipt` (one PR, decision of the user)
Status: draft for design review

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
- `form.handleSubmit(onSubmit)` gets no `onInvalid` callback
  (`src/components/RecipeDialog.tsx:420`). A failed check shows only small
  inline text. The dialog scrolls (`max-h`), so the ingredient error can be
  out of view. No toast shows.
- No element shows the root error of `ingredients` (the array `min(1)`).
  With zero rows the card shows only "No ingredients added yet"
  (`src/components/RecipeDialog.tsx:606-614`).
- `createRecipe` returns `null` with no toast when `user` is null
  (`src/hooks/useRecipes.tsx:703`). `onSubmit` then closes the dialog
  (`src/components/RecipeDialog.tsx:331-332`). The catch logs only to the
  console (`src/components/RecipeDialog.tsx:337`).

**Prep recipe** (`src/components/prep/EnhancedPrepRecipeDialog.tsx`):

- The save button is disabled while the name is blank
  (`src/components/prep/EnhancedPrepRecipeDialog.tsx:1127`). No text tells
  why. A click on it does nothing.
- The parent handler returns with no message when no restaurant is selected
  (`src/pages/PrepRecipesEnhanced.tsx:125`). It catches every save error and
  logs it only to the console (`src/pages/PrepRecipesEnhanced.tsx:174`). The
  promise resolves, so the dialog closes and its own error toast
  (`src/components/prep/EnhancedPrepRecipeDialog.tsx:300-309`) never shows.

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
  (`src/hooks/useRecipeIntelligence.tsx:131-135`, `:140-145`), then skips a
  recipe with no rows (`src/hooks/useRecipeIntelligence.tsx:177`).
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
  Conversion System"): when the recipe unit equals the purchase unit, cost is
  `cost_per_unit` for each unit and the deduction is the recipe quantity
  (`supabase/migrations/20260930120200_recipe_yield_deduction.sql:162-166`).
- The Deno engine of the MCP has the same rule
  (`supabase/functions/_shared/inventoryConversion.ts:210-216`).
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
- The app writes the stored cost ("heal") only when a user with
  `edit:recipes` opens `/recipes` (`src/hooks/useRecipes.tsx:301`).

## 4. Fixes of the bugs

### D1 (B1) Create Recipe errors

1. `RecipeDialog`: pass `onInvalid` to `form.handleSubmit`. It shows a
   destructive toast "Fix the recipe" with the first error message. It
   focuses the first field with an error (`form.setFocus`).
2. `RecipeDialog`: show `form.formState.errors.ingredients?.root?.message`
   (or `.message`) under the ingredients card, with `role="alert"`.
3. `useRecipes.createRecipe`: when `user` is null, show a destructive toast
   "Sign in again" and return `null`. `RecipeDialog.onSubmit` closes the
   dialog only when the save returns a recipe.
4. `RecipeDialog.onSubmit` catch: show a destructive toast with the error
   message.
5. `EnhancedPrepRecipeDialog`: keep the save button on while the name is
   blank. A click with a blank name sets an inline error under "Recipe Name"
   (`role="alert"`, `aria-invalid` on the input), focuses the input, and
   saves nothing.
6. `PrepRecipesEnhanced.handleSaveRecipe`: throw an `Error` when no
   restaurant is selected, and throw again after the log in the catch. The
   dialog toast then shows the message, and the dialog stays open.

### D2 (B2) Sales totals in SQL

New SQL function `public.get_recipe_sales_totals(p_restaurant_id uuid,
p_start_date date, p_end_date date)` returns `(recipe_id uuid,
quantity_sold numeric, total_sales numeric)`.

- Match key: `COALESCE(NULLIF(r.pos_item_name, ''), r.name) = us.item_name`.
  This is the key of both TS paths today
  (`supabase/functions/_shared/recipeAnalytics.ts:253`,
  `src/hooks/useRecipeIntelligence.tsx:172`). JS `''` is falsy, so
  `NULLIF` keeps the same behavior.
- Sums: `SUM(COALESCE(us.quantity, 0))` and
  `SUM(COALESCE(us.total_price, 0))`. These are the TS sums today
  (`supabase/functions/_shared/recipeAnalytics.ts:283-284`,
  `src/hooks/useRecipeIntelligence.tsx:179-180`). The rows are the same rows:
  restaurant, item name and date window. No other filter is added, so the
  numbers change only where the cap cut rows.
- One row for each recipe of the restaurant that has a match (active and
  inactive). The caller filters on `is_active` as today.
- `SECURITY DEFINER`, owner `postgres`, `SET search_path = ''`, with the
  explicit check `public.user_has_capability(p_restaurant_id, 'view:recipes')`
  in the WHERE. This copies `get_recipe_sales_stats` and its reason
  (lesson 2026-10-06: a correlated RLS subplan ran once for each sale row).
  A caller with no capability gets zero rows.
- `REVOKE ALL ... FROM PUBLIC, anon; GRANT EXECUTE ... TO authenticated, service_role`.
- Callers:
  - `calculateRecipeProfitability` (Deno) calls the RPC once for the window.
  - `useRecipeIntelligence` calls the RPC twice (current window, previous
    window). The `inventory_transactions` read in the same hook keeps its
    cap. That read feeds only the ingredient cost trend, not sales. It is a
    deferred item (section 9).
- Index: `idx_unified_sales_restaurant_date` on `(restaurant_id, sale_date)`
  (`supabase/migrations/20250925125415_2d2eb8de-f634-4fac-b444-1683592a7b2a.sql:53`)
  serves the window scan.

### D3 (B3) One cost rule

1. `calculateInventoryImpact` gets a new step 0. When
   `recipeUnit.trim().toLowerCase() === purchaseUnit.trim().toLowerCase()`,
   it returns `inventoryDeduction = recipeQuantity`,
   `costImpact = recipeQuantity * costPerPackage`, and
   `percentageOfPackage = recipeQuantity * 100`. This copies the SQL direct
   match (case-insensitive, `lower()` on both sides).
2. A new cross-check test calls `computeLineCost` (the real app path, with
   `quantityPerPurchaseUnit = size_value`) for a direct match with
   `size_value = 1.5`, and asserts the SQL cost.
3. MCP `get_recipe_analytics` uses one cost. The Deno engine computes the
   cost of every returned recipe (not only the first 20). Then
   `estimated_cost`, `margin`, `food_cost_percentage` and
   `profit_per_serving` use `loaded_cost`. The stored `estimated_cost` is the
   fallback only for a recipe with no ingredient rows. This is the same
   fallback as the app (`src/hooks/useRecipes.tsx:193-196`). The sort and the
   averages use the new values.
4. No data migration. The app heal writes the new cost when a user with
   `edit:recipes` opens `/recipes`. The MCP no longer reads the stored value
   when it can compute the cost.

Effect: the cost changes only for lines where the recipe unit equals the
purchase unit and `size_value` is not 1 (and not empty). The SQL deduction
already charges these lines at the new cost. T5 shows each product's
conversion, so the user can find and fix such products.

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
- Every result stays under the 40,000-character cap of the handler. Lists
  have a `limit` (default 50, max 200) and a keyset `cursor`.

### D5 Read tools

**T1 `list_recipes`**. Args: `search` (name or POS name contains, max 100
characters), `include_inactive` (default false), `unmapped_only` (no
`pos_item_name`), `limit`, `cursor`. Each row: `id`, `name`,
`pos_item_name`, `pos_item_id`, `serving_size`, `cost` (Deno loaded cost),
`ingredient_count`, `is_active`, `is_prep_recipe` (a `prep_recipes` row
links it), `updated_at`. Order: `name`, `id`.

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
volume units (`fl oz`, `cup`, `tbsp`, `tsp`, `ml`, `L`, `gal`, `qt`).

**T7 `get_unmapped_pos_items`**. New SQL function
`public.get_unmapped_pos_items(p_restaurant_id uuid, p_start_date date,
p_end_date date, p_limit integer)`. It returns `(item_name, pos_systems
text[], quantity_sold, total_sales, last_sold date,
recipe_name_match boolean)`, ordered by `total_sales DESC, item_name`.

- Sale rows: `adjustment_type IS NULL`,
  `lower(COALESCE(item_type, 'sale')) = 'sale'`, `parent_sale_id IS NULL`.
  These are the sale-line filters of `get_item_sales`
  (`supabase/migrations/20261219120200_get_item_sales_toast_server.sql:137-139`).
- An item is unmapped when no recipe of the restaurant has
  `pos_item_name = item_name` (exact). This is the analytics key.
- `recipe_name_match` is true when an active recipe has `name = item_name`.
  The SQL deduction matches on that too
  (`supabase/migrations/20260930120200_recipe_yield_deduction.sql:125`), so
  the tool tells the user that inventory deduction already runs for it.
- `SECURITY DEFINER` with two checks: `view:recipes` and `view:pos_sales`.
  The tool checks the span (max 93 days) and `limit` (max 200).

**T8 `list_production_runs`**. Args: `status` (list of
`planned|in_progress|completed|cancelled|draft`), `start_date`, `end_date`
(on `COALESCE(scheduled_for, created_at)` in the restaurant day), `limit`,
`cursor`. Each row: `id`, `prep_recipe_id`, prep recipe name, `status`,
target and actual yield and unit, `expected_total_cost`,
`actual_total_cost`, `cost_per_unit`, `variance_percent`, `scheduled_for`,
`completed_at`, `updated_at`. Order: newest first.

**T11 `get_reconciliation_variance`**. Args: `reconciliation_id`
(optional), or `start_date` / `end_date` (default: the latest submitted
count), `limit` (items, default 50, max 200). Result: each submitted count
in scope (`date`, `items_counted`, `items_with_variance`,
`shrinkage_value`), and the items ordered by `abs(variance_value)` desc:
product, category, unit, `expected_quantity`, `actual_quantity`, `variance`,
`unit_cost`, `variance_value`. Totals: shrinkage (sum of negative values),
overage (sum of positive values), net. The source is the same as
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
  `warnings[]` entry (not an error). The app shows the same case as a
  conversion error with cost 0 (`src/hooks/useRecipes.tsx:139-141`).
- `pos_item_name` that another active recipe holds gives the error
  `POS_ITEM_ALREADY_MAPPED` with that recipe. The SQL deduction takes the
  first match only (`LIMIT 1`,
  `supabase/migrations/20260930120200_recipe_yield_deduction.sql:121-127`), so
  two recipes on one POS name give an unclear deduction.
- `update_recipe` on a recipe that a `prep_recipes` row links gives
  `PREP_RECIPE_LINKED`. Prep recipe ingredients are synced into that recipe
  by `update_prep_recipe_ingredients`. A direct edit breaks the sync.
- The preview shows the lines with their cost, the total cost, and for
  `update_recipe` the old and the new values of each changed field and the
  old and the new cost.

Confirm: one RPC `public.mcp_save_recipe(p_restaurant_id uuid,
p_recipe_id uuid, p_expected_updated_at timestamptz, p_fields jsonb,
p_ingredients jsonb, p_estimated_cost numeric)`. `SECURITY INVOKER`, so the
RLS of `recipes` and `recipe_ingredients` (`edit:recipes`) guards it. One
transaction:

1. Create (`p_expected_updated_at` null): insert the recipe with the id
   `p_recipe_id`, then the lines. A second confirm of the same token gives
   `23505` on the primary key. The tool then reads the recipe and returns it
   with `already_created: true` (idempotent).
2. Update: `SELECT 1 FROM recipe_ingredients WHERE recipe_id = p FOR UPDATE`,
   then `SELECT ... FROM recipes WHERE id = p AND restaurant_id = r FOR UPDATE`.
   A different `updated_at` raises `PT409` (`STALE_PREVIEW`). Then update the
   fields, and when `p_ingredients` is not null, delete and insert the lines.
3. Write `estimated_cost` (the preview cost of the Deno engine).

The id of a new recipe: the preview makes a random UUID and puts it in the
token rows (`rows: [{ id, updated_at: '' }]`, `tokenIds: null`). The confirm
takes the id from the token, so a new preview gives a new id (lesson
2026-11-29: hash a per-attempt value, not only the args). The token is not
signed. A forged id is only a UUID, and RLS still limits the restaurant.

**New trigger** `recipe_ingredients_touch_recipe`: an `AFTER INSERT`, an
`AFTER UPDATE` and an `AFTER DELETE` trigger `FOR EACH STATEMENT` with
transition tables. Each sets `recipes.updated_at = now()` for the recipe ids
of the changed rows. Reason: the app replaces ingredients with a DELETE and
an INSERT and does not change the `recipes` row
(`src/hooks/useRecipes.tsx:834-850`). Without the trigger, the stamp of the
token does not see an ingredient edit.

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
in the same order.

### D7 Product unit conversion (T6)

Args: `product_id`, and one or more of `purchase_unit` (`uom_purchase`),
`size_value` (> 0 or null), `size_unit`. Units must be in the
`measurement_unit` enum list. The preview shows the old and the new values,
the old and the new `recipe_unit_costs`, and each recipe that uses the
product with its old and new cost (max 50 recipes, with a count). Confirm:
`.update(...).eq('id', id).eq('restaurant_id', r).eq('updated_at', stamp)
.select('id')`. Zero rows give `STALE_PREVIEW`. This copies
`reopen_tip_split` (`supabase/functions/_shared/mcpTipTools.ts:713-760`).
`cost_per_unit` and `current_stock` do not change. The tool text says that
`cost_per_unit` is the cost of one purchase unit.

### D8 Production runs (T9, T10)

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
`production_runs`). One transaction: insert the run with `created_by =
auth.uid()`, then insert the lines from `prep_recipe_ingredients` in SQL.
The id comes from the token, as in D6. A second confirm gives `23505`; the
tool returns the run with `already_created: true`.

**T10 `complete_production_run`**. Args: `run_id`, `actual_yield` (> 0),
`actual_yield_unit` (default the run unit), `ingredients` (optional:
`product_id`, `actual_quantity`). The preview shows the deduction lines
(scaled by `actual_yield / default_yield`), the cost, the output product and
the stock that it gets.

- `actual_yield` that is not a whole multiple of `default_yield` gives
  `INVALID_ARGUMENTS` in the preview.
- A run with status `completed` or `cancelled` gives `INVALID_STATE`.
- A prep recipe with no `output_product_id` gives `NO_OUTPUT_PRODUCT`. The
  app makes that product in the browser before it calls the SQL
  (`src/hooks/useProductionRuns.tsx:460-498`). The SQL function already adds
  the output stock and its transaction
  (`supabase/migrations/20260705000000_fix_prep_shadow_recipe_costing.sql:534-577`).
  The MCP tool does not copy the browser step. The error tells the user to
  set the output product in the app.

Confirm: RPC `public.mcp_complete_production_run(p_run_id,
p_expected_updated_at, p_actual_yield, p_actual_yield_unit, p_ingredients)`.
`SECURITY INVOKER`. One transaction: `SELECT ... FROM production_runs WHERE
id = p FOR UPDATE`; a different `updated_at` raises `PT409`; a status not in
(`planned`, `in_progress`, `draft`) raises `22023`; then it calls
`public.complete_production_run(...)`. Reason: `complete_production_run`
completes a cancelled run, and checks only membership
(`supabase/migrations/20260705000000_fix_prep_shadow_recipe_costing.sql:434-444`).
The wrapper adds the lock, the stamp and the status check. The dispatcher
gate (`edit:batches`) is the capability check.

TLA+ for D7 and D8: one row, one guarded statement or one locked
transaction. These are the patterns of `reopen_tip_split` and
`update_employee`; the model `specs/tla/mcp-shift-writes` covers the token
and stamp flow. No new model.

## 6. Security

- Gates in section 1. `staff` and `kiosk` never see these tools
  (`mcpWebToolDefs.ts:660-670`, `connectorRoles.ts:8-12`).
- New `SECURITY DEFINER` functions (D2, T7) check `user_has_capability`
  with the given restaurant id, and give zero rows (D2) or `42501` (T7) on
  a failed check. `search_path = ''` and schema-qualified names.
- Write RPCs are `SECURITY INVOKER`, so RLS applies. Each takes
  `p_restaurant_id` and filters on it.
- Tool results hold names from third parties (POS item names, product
  names). The connector text already marks them as data.

## 7. Tests

| Area | File | What |
|---|---|---|
| D1 | `tests/unit/RecipeDialogInvalidSubmit.test.tsx` | Blank submit shows a toast and focuses the name; zero ingredients shows the root error |
| D1 | `tests/unit/EnhancedPrepRecipeDialog.test.tsx` (extend) | Blank name click shows an inline error; a save error keeps the dialog open |
| D2 | `supabase/tests/<n>_get_recipe_sales_totals.sql` | 1,200 rows sum right; key with empty `pos_item_name`; window; no capability gives 0 rows |
| D2 | `tests/unit/recipeAnalyticsShared.test.ts` (new) | The Deno module uses the RPC totals |
| D3 | `tests/unit/crossValidation.test.ts` (extend) | Direct match through `computeLineCost` with `size_value = 1.5` gives the SQL cost |
| D3 | `tests/unit/recipeAnalyticsShared.test.ts` | `estimated_cost` and margin use the computed cost |
| D4 | `tests/unit/mcpWebToolRegistry.test.ts` | Already checks every new tool (gates, flow fields, titles) |
| D5-D8 | `tests/unit/mcpRecipeTools.test.ts`, `mcpInventoryTools.test.ts`, `mcpProductionTools.test.ts` | Arg checks, preview data, confirm paths, `STALE_PREVIEW`, idempotent create |
| D2, D6, D8, T7 | `supabase/tests/<n>_mcp_recipe_inventory_prep.sql` | RPC semantics, `PT409`, the touch trigger, the status check, the capability checks |
| E2E | `tests/e2e/recipe-create-errors.spec.ts` | Blank Create Recipe shows the error; a valid recipe saves |

E2E for the MCP tools: the tools run in an edge function. The cloud
container cannot start the edge runtime (lesson 2026-12-14), so CI runs the
spec. The spec calls the `mcp` function with a test user (pattern of
`tests/e2e/mcp-web-tools.spec.ts`).

## 8. Decided trade-offs

- **App ingredient replace is not atomic.** The app deletes, then inserts,
  in two requests (`src/hooks/useRecipes.tsx:834-850`). If an MCP confirm
  runs between them, the result can hold both sets. The MCP cannot see the
  INSERT before it commits. This risk exists today between two app users.
  Fix it in a later PR with one RPC for the app replace.
- **Two cost engines stay.** D3 fixes the direct-match drift only. The app
  gives cost 0 for a failed conversion, and the Deno engine uses 1:1
  (`supabase/functions/_shared/inventoryConversion.ts:304-310`). The MCP
  tools show that case as a warning.
- **No alias table** (decision 2 of the user).

## 9. Deferred

- `useRecipeIntelligence` reads `inventory_transactions` with no paging
  (`src/hooks/useRecipeIntelligence.tsx:149-160`).
- The MCP cannot make a missing output product for a prep recipe (D8).

TLA+: model in `specs/tla/recipe-update/` (D6). D7 and D8 reuse the
existing pattern (D8 note).
