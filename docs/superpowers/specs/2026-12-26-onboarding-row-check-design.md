# Design: check for one row instead of an exact count

## Problem

The dashboard sends this request:
`GET /rest/v1/inventory_transactions?select=id&restaurant_id=eq.<id>&limit=1`.
It takes 7.9 to 8.8 seconds in production for a restaurant with about 78,000
rows. The statement limit is 8 seconds, so the request fails at times with
SQLSTATE 57014.

## Cause

- `checkTableCount` asks for `count: 'exact'` (`src/hooks/useOnboardingStatus.ts:60`).
  PostgREST then counts each row that the user can see. `limit(1)` does not
  limit the count.
- The SELECT policy calls `user_has_capability(restaurant_id, 'view:inventory')`
  for each row
  (`supabase/migrations/20260121000001_cleanup_duplicate_rls_policies.sql:44`).
- The hook sends the same request for 14 tables
  (`src/hooks/useOnboardingStatus.ts:32`). `bank_transactions` is the second
  large table.
- With a filter, the function sends two requests and uses only the second
  (`src/hooks/useOnboardingStatus.ts:62`).

## What the screen does with the count

The onboarding drawer reads the steps and the number of completed steps
(`src/components/dashboard/OnboardingDrawer.tsx:46`). It does not show a count
of rows. Each check is `count > 0`. One check is
different: the collaborators step needs more than one row in
`user_restaurants` (`src/hooks/useOnboardingStatus.ts:221`).

## Change

1. Ask for rows with no count. Use `limit(1)`, and use `limit(2)` for
   `user_restaurants`. The number of rows in the response is the result.
2. Send one request for `invitations`, with the `status` filter.
3. Do not send the request for `inventory_transactions`, `products` or
   `bank_transactions` when the role cannot read the table.
4. Use the SQL function `count_bank_transactions_for_review` for the number of
   bank transactions in review on the dashboard.

Item 3 is necessary. A role without the right gets no row, so `LIMIT 1` never
stops and the database calls the policy for each row. The Chef role opens the
dashboard but does not have `view:transactions`
(`src/lib/permissions/definitions.ts:211`). The result does not change, because
the policy hides each row from this role. The hook then reads `false`, as before.

`membershipCapabilities` gives the right to the hook through `usePermissions`
(`src/lib/permissions/membershipCapabilities.ts:55`). It reads the role areas of
the membership. Without a `role_id`, it reads the legacy role table. The SQL
function has the same two paths
(`supabase/migrations/20260806140000_legacy_role_sensitive_flags.sql`). The query
key includes the two rights, so a role change starts a new check.

Item 4 is a second exact count on the same screen. At commit `7cad852`, the page
loaded 100 rows with five joins and an exact count, and used only the number
(`src/pages/Index.tsx:91` and `:1333`). The screen shows this number, so a count
is necessary. The function checks `view:transactions` one time and then counts.
A role without the right sends no request and sees 0, as before.

The Tax Preparer role can call the function. This role already reads
`bank_transactions` through the table policy
(`supabase/migrations/20261226110500_tax_preparer_limits.sql:26`). So
`supabase/tests/91_tax_preparer_tables.test.sql` lists the function with the books.

Apply the migration before the client. Without the function, the dashboard shows
an error message and the number 0.

No access rule changes.

## Local measurement (80,000 inventory rows, 20,000 bank rows, through PostgREST)

| Request | Role | Before | After |
|---|---|---|---|
| `inventory_transactions` | owner | 1,315 to 1,393 ms | 4 to 6 ms |
| `inventory_transactions` | chef | 1,471 to 1,713 ms | 4 ms |
| `bank_transactions` | owner | 533 to 546 ms | 3 to 5 ms |
| `bank_transactions` | chef | 1,157 to 1,248 ms | no request (621 to 650 ms with `limit(1)` only) |
| Bank transactions in review, 20,000 rows | owner | 512 to 532 ms | 7 to 10 ms |
| Bank transactions in review, 20,000 rows | chef | 1,289 to 1,799 ms | no request |

## Decided trade-offs

- **The `total_cost, transaction_date, created_at` request does not change**
  (`src/hooks/useInventoryPurchases.tsx:35`). It asks for no count. It uses the
  index on `(restaurant_id, transaction_type)`, and the database applies the date
  filter before the policy. It takes 15 ms on the local data. No small change
  makes it faster.
- **Other exact counts do not change.** The Banking and Transactions pages show
  the rows and the count of `useBankTransactions`
  (`src/hooks/useBankTransactions.tsx:166`). The others read a small
  table or a small part of `shifts`: `src/hooks/useApproverCount.ts:10`,
  `src/hooks/useCloverIntegration.tsx:32`, `src/hooks/useOperatingCosts.tsx:161`,
  `src/hooks/usePublishedShiftGuard.tsx:146`,
  `src/hooks/useSchedulePublish.tsx:697`,
  `src/hooks/useTemplateLinkedShifts.ts:74`,
  `src/hooks/useTemplateDeletionImpact.ts:44`,
  `src/hooks/useBulkShiftActions.ts:50` and
  `src/components/scheduling/ShiftPlanner/CopyWeekDialog.tsx:129`.
- **A timeout gives 0 today** (`src/hooks/useOnboardingStatus.ts:197`). A step
  with data can then show as incomplete. The fast request corrects this.
- **A membership with a `role_id` and a NULL `role` has no right in the hook**
  (`src/hooks/usePermissions.ts:106`). A search found no code
  that writes this row.
- **A new right starts to apply after the membership list loads again.**

## Tests

- Unit: no request asks for a count, the limits are correct, `invitations` gets
  one request, and a role without the right sends no request.
- pgTAP: the new function counts the same rows as the policy, and refuses a chef,
  another restaurant and `anon`.
- E2E: the drawer shows the same steps for real data, and no onboarding request
  asks for a count.
