# Design: add the access checks to older functions

Migration: `supabase/migrations/20261224230000_function_access_checks.sql`.
Tests: `supabase/tests/function_access_checks.test.sql` and
`tests/e2e/function-access-checks.spec.ts`.

## Goal

Older `SECURITY DEFINER` functions get the same access check as the newer
functions of the schema.

## Changes that a user can see

None. Each role keeps the actions that its screens show today.

## Criteria

1. A signed-in user needs a capability that opens the screen of the action, or
   the capability of the related RLS policy.
2. Each id in the input must belong to the restaurant of the call.
3. A call from the server (`service_role`, pg_cron, a migration) has no
   `auth.uid()`. `is_server_call()` identifies it.
4. `anon` cannot execute these functions.
5. The kiosk and the employee screens continue to work.

## Rights for each function

| Function | Right |
|---|---|
| `copy_week_shifts`, `delete_shift_series` | `can_run_schedule_actions()` or the server |
| `publish_schedule`, `unpublish_schedule` | `can_run_schedule_actions()` |
| `upsert_product_supplier` | `edit:inventory`, `edit:receipt_import`, `edit:recipes` or the server |
| `bulk_set_employee_availability` | No change: owner or manager |
| `bulk_process_historical_sales` | `edit:inventory`, `view:recipes` or the server |
| `process_unified_inventory_deduction` | `edit:inventory`, `view:recipes`, `view:prep_recipes`, `view:pos_sales`, a trigger or the server |
| `generate_po_number` | `edit:purchase_orders` or the server |
| `search_products_by_name`, `fulltext_product_search`, `advanced_product_search`, `get_product_cost_per_recipe_unit` | `view:inventory` or the server |
| `check_sale_already_processed` | `view:inventory`, `view:pos_sales`, `view:recipes` or the server |
| `suggest_supplier_for_payee` | Membership or the server |
| `get_shift_series_info` | `view:scheduling` or the server |

`can_run_schedule_actions()` holds the rule of the Scheduling page in one place.
The page shows these actions to each role with `view:scheduling`, for example
`chef` (`src/pages/Scheduling.tsx:1202` and `:1236`). One line changes the rule.

The Recipes page shows the bulk deduction to each role that opens the page
(`src/pages/Recipes.tsx:253`), so the function accepts `view:recipes`.

A trigger on `unified_sales` deducts the stock of a new sale. The rules of that
table check the sale, so the function accepts a call from a trigger.

`suggest_supplier_for_payee` accepts each member because the SELECT policy of
`public.suppliers` does the same.

## Financial functions

Each function that a signed-in user can call checks the restaurant. The right is
the capability of the page that starts it, or of the related RLS policy. A
function that gets the id of a row reads the restaurant of the row first. An id
that does not exist gives the same error. `can_use_books()` holds the right for
the rebuild and the read of the account balances.

## Execute grants

The older functions need a signed-in user. The last section of the migration
changes only the grants of these functions, and no body. A trigger function that
runs with the rights of the user calls one of them, so `authenticated` keeps
its grant. A function that no
signed-in caller uses is for the server only. The kiosk uses a signed-in service account
(`src/App.tsx:425`), and it reads `employee_pins`
(`src/hooks/useKioskPins.tsx`).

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

## TLA+

TLA+: not applicable (no concurrent writers). Each check runs inside one
statement or one function call.
