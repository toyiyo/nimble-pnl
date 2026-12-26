# Design: the sync claim functions obey p_limit

Migration: `supabase/migrations/20261226130000_claim_sync_batch_limit.sql`.
Test: `supabase/tests/92_claim_sync_batch_limit.test.sql`.

## Goal

`claim_focus_sync_batch(p_limit)` and `claim_revel_sync_batch(p_limit)` never
claim more rows than `p_limit`.

## Cause

Both functions use `UPDATE ... WHERE id IN (SELECT ... LIMIT n FOR UPDATE SKIP
LOCKED)` (`supabase/migrations/20260704200320_focus_sync_frequency.sql:80-90`,
`supabase/migrations/20260706130000_revel_sync_scheduler.sql:69-79`).

Postgres can plan this as a nested loop semi join with no Materialize node.
Then the subquery runs again for each outer row:

1. The outer scan reads the oldest due row. The subquery returns it. The UPDATE
   changes it.
2. The outer scan reads the next row. The subquery runs again. It skips the row
   that this statement changed, so it returns the next due row.
3. That row matches too. The UPDATE changes it, and the claim continues.

With 5 due rows in oldest-first physical order, `p_limit = 1` claims 5 rows.
The result is the same with and without table statistics when the other join
methods are off.

An over-claim puts too much work in one worker. The claim sets
`last_sync_time`, so a row that the worker does not finish waits one interval.
A Revel row in backfill does not wait: its due rule ignores `last_sync_time`
(`supabase/migrations/20260706130000_revel_sync_scheduler.sql:41`).

## Change

Select the ids in `WITH picked AS MATERIALIZED (...)`, then update from it. A
materialized CTE runs one time, for each plan. The rule sweeps use this form
(`supabase/migrations/20261226100200_ai_rule_sweep.sql:33-54`).

The due rule, the order, the lock, the claim marker, `SECURITY DEFINER`, the
`search_path` and the rights stay the same. `CREATE OR REPLACE` keeps the
rights. The migration also sets them again, so the file is complete alone.

`RETURNING` names the table (`fc.*`). A bare `*` would also return `picked.id`.

## Other functions with SKIP LOCKED

The check used `pg_proc` after all migrations, so it reads the latest
definition of each function. It excludes the functions of the `pgmq` extension.

| Function | Form | Change |
|---|---|---|
| `claim_focus_sync_batch`, `claim_revel_sync_batch` | `IN (... LIMIT ... SKIP LOCKED)` | Fix |
| `free_lines_of_deposit_rule`, `_refresh_deposit_matches` | `IN (... SKIP LOCKED)`, no `LIMIT` | None |
| `run_pos_rules`, `run_bank_rules` | `MATERIALIZED` CTE | None |
| `resolve_pending_transfer_checks`, `run_recurring_journal_entries` | `FOR` loop over a `SELECT` | None |
| `auto_link_pending_outflows_internal`, `post_due_pos_sales_days`, `post_due_card_deposits` | Lock in a separate statement | None |

The two deposit functions
(`supabase/migrations/20261226020400_card_deposit_posting.sql:1055` and `:1249`)
change each matching row that no other session locks. They have no limit to
exceed, so a second run of the subquery gives the same final result. The bad plan
only adds cost there.

## TLA+

Not applicable. The lock, the marker and the due rule do not change. The bug is
in the plan of one statement, not in the order of two actors.

## Test

The test sets `enable_material`, `enable_hashjoin`, `enable_hashagg`,
`enable_mergejoin` and `enable_sort` to `off`. Without `enable_sort = off`,
Postgres can select a safe plan (`Unique` over `Sort`). The fixtures go in
oldest first, because the over-claim needs that physical order.

A control runs the old statement on the same rows and expects 2 rows, one more than its limit.
If a later Postgres version does not make the bad plan, the control fails. This
stops the test from a pass that proves nothing.

E2E: exception. The functions have no screen. Only the cron workers call them,
with the service role.
