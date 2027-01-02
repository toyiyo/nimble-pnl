# Net sales after discounts: plan

Design: [2027-01-01-net-sales-discounts-design.md](../specs/2027-01-01-net-sales-discounts-design.md)

Do the tasks in order. Each task starts with a failing test. Each task ends with one commit of explicit paths.

**Database limit for all tasks.** Other worktrees share the local container `supabase_db_ncdujvdgqtaunuyigflp`. It is
older than this branch. Do not reset it, and do not leave a changed function in it. Use one transaction that rolls
back, or a temporary database that you delete. CI runs the full pgTAP set.

- [ ] Task 1: `get_daily_sales_totals` returns net sales.
  - Test: add the cases of design section 6 to `supabase/tests/get_daily_sales_totals_order_count.sql`. Update `plan(N)`.
  - Code: create `supabase/migrations/20270101110000_net_sales_discounts.sql` with the function from design section 3.2.
  - Done: the new cases fail on the old function and pass on the new function. `27_get_daily_sales_totals.sql` passes.
- [ ] Task 2: `get_sales_trends` returns net sales.
  - Test: change tests 2, 3 and 16 and the header comment in `supabase/tests/get_sales_trends.sql`. Add the cases of
    design section 6. Update `plan(N)`.
  - Code: add the function from design section 3.3 to the same migration. Keep
    `PERFORM public.refuse_tax_preparer(p_restaurant_id);` as the first statement after `BEGIN`.
  - Done: all tests in the file pass, and the test for the tax preparer passes.
- [ ] Task 3: the product share and `hourCoverage` use sales before discounts.
  - Test: add the cases of design section 6 to `tests/unit/salesTrends.test.ts`.
  - Code: change the day and hour row types, their parsers, `buildTopProducts` and `hourCoverage` in
    `src/lib/salesTrends.ts`, as design section 3.4 says. Add `discounts` to typed fixtures where necessary. Change the comment about "true net sales".
  - Done: `npx vitest run tests/unit/salesTrends.test.ts tests/unit/useSalesTrends.test.ts tests/unit/SalesTrendsPanel.test.tsx` and `npm run typecheck` pass.
- [ ] Task 4: the AI tool handles net sales.
  - Test: add the cases of design section 6 to `tests/unit/dailySales.test.ts`.
  - Code: add the pure summary function to `supabase/functions/_shared/dailySales.ts`. Use it in
    `executeGetDailySalesTotals`, as design section 3.5 says. Keep the response keys.
  - Code: one sentence in `supabase/functions/_shared/tools-registry.ts` for `get_daily_sales_totals`.
  - Done: `tests/unit/dailySales.test.ts` and the unit tests that read the tool registry pass.
