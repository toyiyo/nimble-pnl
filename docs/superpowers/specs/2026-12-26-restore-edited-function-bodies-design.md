# Design: write two edited function bodies again

Migration: `supabase/migrations/20261226183700_restore_edited_function_bodies.sql`.
Tests: `supabase/tests/tip_keyword_matching.sql` and
`supabase/tests/link_invited_employee.test.sql`.

## Problem

Two migration files changed after production applied them. Supabase records a
version one time and does not read the file again. Production thus has the text
of the first commit, and a new database has the text of `main`.

| Function | File | First commit | Commit that added the missing part |
|---|---|---|---|
| `get_pos_tips_by_date(uuid, date, date)` | `supabase/migrations/20260302120001_fix_pos_tips_keyword_matching.sql:42` and `:65` | `68f6b4c93` (#407) | `09b2cc418` (#411) |
| `link_invited_employee(uuid, uuid, uuid, text)` | `supabase/migrations/20260723170000_link_invited_employee.sql:87-108` | `244e2865a` (#648) | `04992f12b` (#660) |

The proof: the text of the first commit gives the same
`md5(pg_get_functiondef(oid))` as production, for each function.

## Intended text

The text of `main` is the intended text. Each missing part came from a review.

- `09b2cc418` says: "Add account_type='liability' guard to get_pos_tips_by_date
  (prevents non-liability accounts from being matched as tips)".
- `04992f12b` says: "link_invited_employee ambiguous-email fail-closed".

## Change

One migration has `CREATE OR REPLACE FUNCTION` for each function. Each body is
an exact copy of the text on `main`.

- `CREATE OR REPLACE` keeps the owner, the grants and the comment. The
  migration has no `GRANT`, no `REVOKE` and no `COMMENT`.
- The signatures stay the same, so the generated types stay the same.
- A new database gets the same function text as before this change.

## Effect

- **Tips.** Read-only counts on production show that no tip total changes for a
  restaurant. No sales split points to an account that the tip rule matches.
  In the future, a split in a tip-named account that is not a liability does
  not count as a categorized tip. A POS tip in such an account still counts,
  from the sale row.
- **Invitations.** When two active employees share the invited email and the
  invitation has no employee id, the function returns `no_match`. An invitation
  with an employee id links as before.

## `is_current_user_employee(uuid)`

Twelve policies on `main` use this function
(`supabase/migrations/20251123100100_add_employee_self_service_rls.sql:20-123`):
four on each of `time_off_requests`, `employee_availability` and
`availability_exceptions`. Production has the same twelve policy names, with
`employee_id IN (SELECT employees.id FROM employees WHERE user_id = auth.uid())`
in place of the function.

The two forms give the same result. The function is `SECURITY DEFINER` and the
subquery obeys the row rules of `employees`. Production has a `SELECT` policy on
`employees` with `user_id = auth.uid()`, so a user can always read their own
row. No access is missing, and this change does not touch the policies.

## Decided trade-offs

- **No `SET search_path` on `get_pos_tips_by_date`.** The function is
  `SECURITY INVOKER`. A new setting changes the text on `main` too, and that is
  a different task.
- **No new right.** The task is to keep the rights that the functions have.

TLA+: not applicable. The change adds no writer and no new order of steps.
