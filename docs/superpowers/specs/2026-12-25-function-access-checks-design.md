# Design: add the access checks to older functions

Migration: `supabase/migrations/20261225100000_function_access_checks.sql`.
Tests: `supabase/tests/function_access_checks.test.sql` and
`supabase/tests/anon_execute_permitted_list.test.sql`.

## Goal

Older `SECURITY DEFINER` functions get the same access check as the newer
functions of the schema.

## Changes that a user can see

- The Scheduling page shows Publish, Unpublish and Copy Week only with
  `edit:scheduling` (`src/pages/Scheduling.tsx:252`). Example: `chef` has
  `view:scheduling` only. The delete of a shift series needs the same right as
  the delete of one shift.
- A supplier price change needs `edit:inventory` or `edit:receipt_import`.
- The bulk deduction on the Recipes page needs `edit:recipes` or
  `edit:inventory`. A custom role with only the view level gets an error.

## Criteria

1. A signed-in user needs the capability that the related RLS policy uses.
2. Each id in the input must belong to the restaurant of the call.
3. A call from the server (`service_role`, pg_cron, a migration) has no
   `auth.uid()`. `is_server_call()` identifies it.
4. `anon` cannot execute these functions.
5. The kiosk and the employee screens continue to work.

## Rights for each function

| Function | Right |
|---|---|
| `copy_week_shifts`, `delete_shift_series` | `edit:scheduling` or the server |
| `publish_schedule`, `unpublish_schedule` | `edit:scheduling` |
| `upsert_product_supplier` | `edit:inventory`, `edit:receipt_import` or the server |
| `bulk_set_employee_availability` | No change: owner or manager |
| `bulk_process_historical_sales` | `edit:inventory`, `edit:recipes` or the server |
| `generate_po_number` | `edit:purchase_orders` or the server |
| `search_products_by_name`, `fulltext_product_search`, `advanced_product_search`, `get_product_cost_per_recipe_unit` | `view:inventory` or the server |
| `check_sale_already_processed` | `view:inventory`, `view:pos_sales`, `view:recipes` or the server |
| `suggest_supplier_for_payee` | Membership or the server |
| `get_shift_series_info` | `view:scheduling` or the server |

`bulk_process_historical_sales` accepts `edit:recipes` because its control is
on the Recipes page (`src/pages/Recipes.tsx:253`). `collaborator_chef` uses that
page and does not have `edit:inventory`.

`suggest_supplier_for_payee` accepts each member because the SELECT policy of
`public.suppliers` does the same.

## user_restaurants

A `BEFORE UPDATE` trigger compares the old row with the new row.

- `user_id` and `restaurant_id` stay constant for each signed-in user.
- `role` and `role_id` change only through an owner of the restaurant or
  through `assign_membership_role()`.

These writers continue to work:

- `accept-invitation` inserts with the service role
  (`supabase/functions/accept-invitation/index.ts:150`).
- `create-kiosk-service-account` upserts with the service role
  (`supabase/functions/create-kiosk-service-account/index.ts:146`).
- `scim-v2` inserts with the service role
  (`supabase/functions/scim-v2/index.ts:504`).
- The Team page and the Collaborators page delete a row
  (`src/components/TeamMembers.tsx:95`, `src/hooks/useCollaborators.ts:256`).

## Guard for new functions

`anon_execute_permitted_list.test.sql` fails when `anon` can execute a
`SECURITY DEFINER` function that is not on the permitted list.

## TLA+

TLA+: not applicable (no concurrent writers). Each check runs inside one
statement or one function call.
