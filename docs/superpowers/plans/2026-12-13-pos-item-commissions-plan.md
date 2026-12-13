# Plan: POS item commissions

Design: `docs/superpowers/specs/2026-12-13-pos-item-commissions-design.md` (revision 2).
TLA+: not applicable (design §5).
Branch: `claude/keen-dijkstra-1vt1kw`. STE-aligned.

Each task is TDD: write the failing test, make it pass, commit with explicit
paths. Run the tasks in this order.

## Task 1. Migration 1: tables (D1, D2)

- File: `supabase/migrations/20261213120000_commissions_tables.sql`.
- `public.commission_item_key(text)`: IMMUTABLE SQL, `regexp_replace(lower(btrim($1)), '\s+', ' ', 'g')`.
- `commission_rules`: columns, CHECKs, generated `item_key`, UNIQUE
  `(restaurant_id, item_key, effective_from)`.
- `pos_employee_links`: columns, CHECK `pos_system IN ('focus')`, UNIQUE
  `(restaurant_id, pos_system, pos_employee_id, effective_from)`, index on
  `employee_id`.
- Triggers on both tables: stamp `created_by`, `updated_by`, `updated_at`;
  BEFORE UPDATE rejects a change to a key column.
- RLS: SELECT `view:payroll`; INSERT and UPDATE (`USING`, `WITH CHECK`)
  `edit:payroll`; links also check the employee restaurant. No DELETE policy.
- Grants: REVOKE ALL FROM `anon`, `PUBLIC`; GRANT SELECT, INSERT, UPDATE TO
  `authenticated`.
- pgTAP: `supabase/tests/commissions_tables.test.sql` — columns and CHECKs,
  `item_key` collapses spaces, RLS for owner, accountant (view), chef (none),
  other restaurant, the key-column trigger, the cross-restaurant employee
  link fails, no DELETE, upsert on conflict works for a manager.

## Task 2. Migration 2: `get_commission_lines` (D3)

- File: `supabase/migrations/20261213120100_get_commission_lines.sql`.
- The checks, the early exit, the query plan of D3 (rule and link ranges with
  `lead()`, semi-join, group before join), the amount rules, the four
  statuses, `focus_connected`, `focus_item_feed`, the totals.
- GRANT `_focus_is_fee_item(text)` is already done for `authenticated` by
  `20261210120100_get_item_sales.sql`. Check it, do not repeat it.
- pgTAP: `supabase/tests/get_commission_lines.test.sql` — every D3 case in
  design §6.

## Task 3. Migration 3: helper RPCs (D4, D5, D7 staff path)

- File: `supabase/migrations/20261213120200_commission_helper_rpcs.sql`.
- `list_pos_logins(p_restaurant_id, p_since, p_item_names)`.
- `list_commission_item_candidates(p_restaurant_id, p_since, p_search)` with
  escapes, at most 50 names.
- `restaurant_has_commissions(p_restaurant_id)`: SECURITY DEFINER, membership
  check, returns a boolean.
- pgTAP: `supabase/tests/commission_helper_rpcs.test.sql`.

## Task 4. Types

- Run `/sync-types` against local Supabase. Commit
  `src/integrations/supabase/types.ts` with the two tables and four RPCs.

## Task 5. Commission OT premium (D7)

- Code: `supabase/functions/_shared/labor/overtimeCalculations.ts` —
  `CalculateEmployeeOvertimeInput.commissionCents` (default 0);
  `calculateOvertimePay` adds the premium to `overtimePay` and
  `doubleTimePay`, and returns `commissionOtPremium`.
- Test: `tests/unit/overtimeCalculations.test.ts` — weekly OT, daily OT,
  double time, exempt, zero hours, `excludeTipsFromOtRate = true`, and no
  change when `commissionCents` is 0.

## Task 6. Commission in employee pay (D7)

- Code: `supabase/functions/_shared/labor/payrollCalculations.ts` —
  `CommissionDay`; last positional argument of `calculateEmployeePay`; last
  argument of `calculatePayrollPeriod`; per-week `commissionCents`;
  `commissionPay`, `commissionOtPremium`, `commissionItems` on
  `EmployeePayroll`; `totalCommission`, `commissionsEnabled` on
  `PayrollPeriod`; `grossPay` adds `commissionPay`.
- Test: `tests/unit/payrollCalculations.test.ts` — two weeks of commission,
  items grouped, gross and total pay, salary gets no premium, old callers
  give the same result as before.

## Task 7. Payroll loader (D7)

- Code: `supabase/functions/_shared/labor/payrollPeriod.ts` — admin path
  calls `get_commission_lines` in windows of 93 days or less and merges;
  keeps `paid` lines; groups by employee; keeps an employee with commission
  when `shouldIncludeEmployeeInPayroll` is false; only `42501` gives an empty
  map; any other error throws; self-scoped load skips the RPC.
- Test: `tests/unit/payrollPeriod.test.ts` (extend the existing file if it
  exists) — each rule above, with a mocked client.

## Task 8. Payroll table view and exports (D8)

- Code: `src/utils/payrollTableView.ts` (`commissionPay` sort key, accessor,
  totals), `exportPayrollToCSV` Commission column, `src/utils/payrollGustoExport.ts`
  commission rule.
- Test: `tests/unit/payrollTableView.test.ts`, `tests/unit/payrollGustoExport.test.ts`,
  and the CSV test — blank when not enabled, `0.00` when enabled.

## Task 9. Name suggestion (D6)

- Code: `src/lib/commissions/suggestEmployee.ts`.
- Test: `tests/unit/suggestEmployee.test.ts` — exact, first word, prefix of 3
  or more, a tie gives NULL, inactive employees skipped, spaces and case.

## Task 10. Commission hooks (D9 Data)

- Code: `src/hooks/useCommissions.ts` — `useCommissionRules`,
  `usePosLogins`, `useCommissionLines`, `useCommissionPreview`,
  `useCommissionItemCandidates`, `useSaveCommissionRules` (one bulk upsert),
  `useSavePosLink`, `useRestaurantHasCommissions`. Keys under
  `['commissions', restaurantId, part]`. Saves invalidate
  `['commissions', restaurantId]` and `['payroll', restaurantId]`.
- Test: `tests/unit/useCommissions.test.ts` — keys, `enabled` rules (edit
  only for candidates, preview only when open), RPC arguments, invalidation.

## Task 11. Shared period picker (D9 Payouts, F32)

- Code: `src/components/payroll/PayPeriodPicker.tsx` and
  `src/utils/payrollPeriodParams.ts` (URL params to range and back, preset
  type `PayrollRangePreset`). `src/pages/Payroll.tsx` uses both. Labels on
  the date inputs.
- Test: `tests/unit/payrollPeriodParams.test.ts` — each preset, custom
  range, bad params fall back to `current_week`.

## Task 12. Payroll page: column, popover, header button (D8, D9 Place)

- Code: `src/pages/Payroll.tsx` — Commission column after OT Pay when
  enabled; computed column count; `CommissionPopover` component in
  `src/components/payroll/`; "Commissions" button; header `flex-wrap gap-2`.

## Task 13. Commissions page shell (D9 Place, Rights and states)

- Code: `src/pages/Commissions.tsx`, route `/payroll/commissions` in
  `src/App.tsx` (`ProtectedRoute`, `FeatureGate featureKey="payroll"`).
  Permission and state table of D9. Icon-box header and back link. Radix tabs
  with `?tab=`.
- Test: `tests/unit/commissionsPageState.test.ts` — a pure
  `resolveCommissionsView()` gives the right state for each row of the D9
  table.

## Task 14. Setup step 1 (D9)

- Code: `src/components/commissions/CommissionSetup.tsx`,
  `ItemCombobox.tsx`, `RuleRow.tsx`. Validation in
  `src/lib/commissions/ruleValidation.ts`.
- Test: `tests/unit/ruleValidation.test.ts` — flat and percent limits, empty,
  decimals.

## Task 15. Setup step 2 (D9)

- Code: `LoginMatchRow.tsx`, "Confirm all suggestions", per-row switch,
  employee combobox, save on confirm.

## Task 16. Setup step 3 and "Turn on" (D9)

- Code: preview with dates in the restaurant time zone, the start line,
  sticky footer on mobile, one bulk upsert.
- Test: `tests/unit/commissionDates.test.ts` — last full week and current
  week start in the restaurant time zone near midnight.

## Task 17. Payouts tab (D9)

- Code: `src/components/commissions/PayoutsTab.tsx` — picker, banner, rows
  with expand, folded groups, totals.
- Test: `tests/unit/commissionPayouts.test.ts` — a pure grouping function
  from D3 lines to rows and groups.

## Task 18. Items tab and rule dialog (D9)

- Code: `ItemsTab.tsx`, `RuleDialog.tsx` (single dialog: add, change rate,
  stop paying, "Starts on" with the backdate warning).

## Task 19. People tab and re-match dialog (D9, U9)

- Code: `PeopleTab.tsx`, `LinkChangeDialog.tsx` — first save at once, later
  change asks "Starts on", toast "Match saved".

## Task 20. Staff note (U8)

- Code: `src/pages/EmployeePay.tsx` — the note under the gross when
  `useRestaurantHasCommissions` is true.

## Task 21. E2E

- File: `tests/e2e/commissions.spec.ts` — seed a Focus connection, item
  lines and logins with the service-role helper in the Node process. Run the
  setup, check the preview, turn it on, check the Payroll column and popover,
  re-match a name with a "Starts on" date, check an Accountant sees the page
  read-only.

## Task 22. Query cost check (D3)

- Run `EXPLAIN (ANALYZE, BUFFERS)` of `get_commission_lines` for the largest
  production Focus restaurant, 14 and 93 days, with the read-only
  `supabase-prod` MCP. If that server is not available in the session, put
  the SQL in the PR body and ask the user to run it.

## Deploy note for the PR body

- The migrations deploy before the frontend (D7 deploy order).
