# Net sales: subtract discounts

Date: 2027-01-01
Branch: `fix/net-sales-discounts`

## 1. Problem

Three places show sales before discounts. One place on the same screen shows sales after discounts.

| Place | Source | Discounts |
|---|---|---|
| Dashboard, break-even headline | `get_daily_sales_totals` | not subtracted |
| Dashboard, "Month to date" | `get_daily_sales_totals` | not subtracted |
| POS Sales, "Net sales" | `get_sales_trends` | not subtracted |
| Dashboard, "Sales today" | `useRevenueBreakdown` | subtracted |

Production example, 2027-01-01: sales before discounts are $2,670.86. Discounts are $123.37. Net sales are
$2,547.49. The break-even target is $2,086. The headline shows "$585 above". The correct value is "$461 above".

## 2. Cause

Both SQL functions sum only the rows with `adjustment_type IS NULL AND item_type = 'sale'`:

- `supabase/migrations/20261231030000_daily_sales_order_count.sql:28` (sum) and `:39-41` (filters).
- `supabase/migrations/20260720010000_get_sales_trends.sql:87-88` (filters).

The POS syncs write a discount as a separate row with `adjustment_type = 'discount'`. These two
functions do not read that row. Other functions read it, for example
`supabase/migrations/20261226110200_sales_tax_report.sql:11-15` and
`supabase/migrations/20260714000000_fix_collected_at_pos_exclude_void.sql:46-47`.
`src/hooks/useRevenueBreakdown.tsx:108` subtracts the absolute value of that row. This is the reference behavior.

## 3. Decision

Change the two SQL functions in one new migration. Keep both signatures. Each caller then gets net sales.

The migration is `supabase/migrations/20270101110000_net_sales_discounts.sql`. It uses `CREATE OR REPLACE`, so the
grants stay.

### 3.1 Rule for the amount

- A sale row adds `COALESCE(total_price, 0)`.
- A discount row subtracts `ABS(COALESCE(total_price, 0))`. Production has 1 manual discount row with a positive
  sign. All other discount rows are negative. `ABS` handles both, as the dashboard does.
- The filter names the type: `adjustment_type = 'discount'`. Do not use `adjustment_type IS NOT NULL`. Void, tip,
  tax, fee and service charge rows stay excluded.
- A discount row does not need `item_type = 'sale'`. Production discount rows have `item_type = 'discount'`.
- Rows with `adjustment_type IS NULL AND item_type = 'discount'` stay excluded. Production has 15 of these rows: 13
  Toast rows of +$5.00, 1 Revel refund of -$14.06 and 1 manual row of 0. They are sold items or a refund with an
  incorrect `item_type`. A subtraction of these rows would be incorrect.
- Square sale rows use `gross_sales_money`, with `total_money` as the fallback. `total_money` is after discounts, so
  the fallback could cause a double subtraction. Production has 243 Square line items. All have `gross_sales_money`.

### 3.2 `get_daily_sales_totals`

- `total_revenue` becomes net of discounts.
- `transaction_count`, `order_count` and `line_item_count` count sale rows only. Use `FILTER`.
- The leaf filter (`NOT EXISTS` child) stays, for sale rows and for discount rows.
- The function stays `LANGUAGE sql STABLE SECURITY INVOKER`, with full table names and no `SET search_path`.
- A day with discounts only returns a row with negative revenue and zero counts. The month total is then correct.
- Update the `COMMENT`.

### 3.3 `get_sales_trends`

- `revenue_rows` holds sale rows and discount rows. Each row has `is_sale` and a signed `net_amount`.
- `pos_systems`, `by_day`, `by_hour` and `by_weekday` sum `net_amount`.
- `by_day` and `by_hour` also return `discounts`, a positive amount. Section 3.4 gives the reason.
- `orders` and `day_count` count sale rows only.
- `by_product` uses sale rows only. A discount row does not name the product that it applies to.
- The top-level keys do not change.
- **Access check.** `supabase/migrations/20261226110500_tax_preparer_limits.sql:130-180` adds
  `PERFORM public.refuse_tax_preparer(p_restaurant_id);` to the live function. The new definition must keep this line
  as the first statement after `BEGIN`. A copy of the 2026-07-20 file deletes this check.
- The function stays `SECURITY DEFINER` with `SET search_path = public`. The `user_restaurants` check stays.

### 3.4 `src/lib/salesTrends.ts`

`buildTopProducts` (lines 412-456) divides product revenue by the sum of `by_day.revenue`. Product revenue stays before
discounts. If the base is net, a share is too large and can go above 100%.

- `SalesTrendsDayRow` (line 26) and the hour row type get `discounts: number`.
- `parseDayRow` (line 97) and the hour row parser read `discounts`. If the key is absent, the value is 0. The UI then works before and after
  the migration.
- `buildTopProducts` uses `revenue + discounts` for each day as the base. The share and the sparkline stay before
  discounts, as the product revenue does.
- `hourCoverage` (line 639) uses `revenue + discounts` for the hour total and for the day total. It measures the part
  of the sales that has a usable hour. With net values, a discount without a time decreases only the day total. The
  cap at 1 (line 645) can then hide sales that have no hour.
- `buildHourlySeries` needs no change. It reads net values from `by_hour`.
- `computeKpis` reads net values. It selects the busiest day only from dates with `orders > 0`. It selects the peak
  hour only from hours with `day_count > 0`. `deriveInsights` counts only sales dates in the daily average. The PR
  review added this rule.

No component changes. The label "Net sales" (`src/components/pos-sales/SalesTrendsPanel.tsx`, `TrendKpiRow.tsx:29`)
becomes correct.

### 3.5 Other callers

These callers also get net sales. This agrees with the dashboard:

- `src/hooks/useBreakEvenAnalysis.tsx:10-58`, which already calls the value `netRevenue`.
- `supabase/functions/_shared/dailySales.ts`, `supabase/functions/ai-execute-tool/index.ts:2733-2768` and
  `supabase/functions/_shared/schedulingContextLabor.ts:205-214`.
- The tool description in `supabase/functions/_shared/tools-registry.ts` (near line 396) gets one sentence: the
  revenue is after discounts.

A day with discounts only is now a row with zero counts. `executeGetDailySalesTotals`
(`supabase/functions/ai-execute-tool/index.ts:2733-2775`) must not count it as a sales day:

- `days_count`, `average_daily_revenue`, `best_day`, `worst_day` and the evidence text use only the days with
  `line_items > 0`.
- `total_revenue` and `daily_totals` use all rows.
- The calculation goes into a pure function in `supabase/functions/_shared/dailySales.ts`, so a unit test can reach it.
- The break-even tool uses the same function for its average daily sales. The PR review added this rule.

## 4. Effects

- Past totals decrease on each day that has discounts. Some days change from above to below break-even.
- A discount with no time is in `by_day` and not in `by_hour`. The hourly chart total can
  then be higher than the daily total by that discount.

## 5. Not in this change

- Discounts and refunds that come from a sale category. `useRevenueBreakdown` reads them; the SQL functions do not.
- The 15 old rows with an incorrect `item_type` (section 3.1).
- The grants on `get_sales_trends`.
- New indexes. `idx_unified_sales_restaurant_keyset` and `idx_unified_sales_adjustment_type` serve both queries.

## 6. Tests

pgTAP:

- `supabase/tests/get_sales_trends.sql`: test 2 changes 43.00 to 41.00, test 3 changes 35.00 to 33.00, test 16
  changes 35.00 to 33.00. Add: a discount with a time decreases `by_hour`; `by_product` has no discount item;
  `orders` ignores discounts; `by_day.discounts` and `by_hour.discounts` are positive; a positive discount row also subtracts; a void stays
  excluded; a tax preparer is refused.
- `supabase/tests/get_daily_sales_totals_order_count.sql`: add the net total, the unchanged counts, a positive discount
  row, a void and a tip that stay excluded, and a day with discounts only.

Vitest:

- `tests/unit/salesTrends.test.ts`: the parser default for `discounts`, and a product share of 100% or less when a day
  has discounts. `hourCoverage` stays below 1 when sales have no hour and a discount has no time.
- `tests/unit/dailySales.test.ts`: a day with discounts only changes the total, and does not change the day count, the
  best day or the worst day. The average is the total divided by the number of sales days. No sales days gives 0.

The shared local database is older than this branch. Do not reset it. Run the functions and the tests in a temporary
database or in a transaction that rolls back. CI runs the full pgTAP set.
