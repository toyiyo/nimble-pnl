# Design: `get_monthly_sales_metrics` timeout (RLS per-row cost)

Date: 2026-12-24
Text style: STE-aligned (ASD-STE100)

## 1. Problem

The AI chat tool `get_operating_costs` fails with a "tool execution error". The
real error is in the tool response:

```
TOOL_EXECUTION_ERROR: get_monthly_sales_metrics failed: canceling statement due to statement timeout
```

The tool always reads net sales (`supabase/functions/ai-execute-tool/index.ts:2763`)
through `fetchNetSales` (`supabase/functions/_shared/financialAggregates.ts:25`).

Production calls for one large tenant on 2026-12-24:

| Period | Result |
|---|---|
| `month` (2026-12-01 to 2026-12-31), 2 calls | timeout |
| `last_month`, `quarter`, `year`, 2 days in December | success |

## 2. Cause

The function is `SECURITY INVOKER`
(`supabase/migrations/20260814140000_monthly_sales_metrics_refunds.sql:24`).
Thus the `unified_sales` SELECT policy applies in each of its 4 scans. The policy
is an `EXISTS` on `user_restaurants`
(`supabase/migrations/20251031010736_41ce38d5-19a1-4945-8e83-c886ebc471f3.sql:13`).

The planner has two forms for this policy: a hashed subplan (one run) or a
correlated subplan (one run per row). For dates after the last `ANALYZE`, the
planner estimates 1 row. It then selects the correlated form. PR #844 fixed the
same fault in `get_recipe_sales_stats`.

Local proof (all migrations, 88,000 tenant rows, 9,821 rows in December,
statistics from November). The plan shows `EXISTS(SubPlan 1)` with
`loops=7866`.

| December call | Before | After |
|---|---|---|
| Time | 362 ms | 68 ms |
| Shared buffers | 138,199 | 67,304 |

Limit of the evidence: the local database shows the bad plan, but it does not
reach the 8 s limit. This session had no access to the production plan.

## 3. Change

Migration `20261224120000_monthly_sales_metrics_definer.sql`:

1. `SECURITY DEFINER`, owner `postgres` (`rolbypassrls`). The RLS subplans go away.
2. The member check at the top of the body stays. It is the same condition as the
   `unified_sales` SELECT policy, so the access set does not change.
3. `SET search_path = ''`, and each table name has the `public.` schema.
4. Each `chart_of_accounts` join filters `restaurant_id`. RLS did this before.

One result changes, for a member without `view:chart_of_accounts` (`staff`, for
example). RLS hid the account type, so liability sales went into `gross_revenue`
and not into `sales_tax`, `tips` or `other_liabilities`. That member now gets the
same monthly totals as the owner. `get_kpis` and `get_sales_summary` show these
totals. The function returns no account row. This member can already read each
`unified_sales` row, so the design accepts the change.

## 4. Tests

`supabase/tests/37_monthly_sales_metrics_tenancy.sql` has 11 tests. Without the
member check, test 4 fails. Without the account filter, tests 2 and 3 fail.

E2E exception: no UI, signature or edge function changes. A small E2E database
cannot show the timeout.

## 5. Out of scope

The `unified_sales` policy itself. A policy rewrite helps every reader, but it
has a larger risk. Use a separate task.
