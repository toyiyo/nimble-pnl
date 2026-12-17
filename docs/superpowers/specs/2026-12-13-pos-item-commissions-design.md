# POS item commissions: design

Date: 2026-12-13. Branch: `claude/keen-dijkstra-1vt1kw`. STE-aligned.
Revision 2: the Phase 2.5 review findings and the user answers U8, U9 are in
this text (§8 lists the changes).

## 1. Goal

A manager sets a commission on a menu item. The commission is a flat amount
for each item sold, or a percent of the sale. The app finds who sold each
item from the POS, matches that POS name to an employee, and adds the
commission to payroll.

Example: a small cake pays $3 for each cake sold. A large cake pays $4.

Terms:
- **Commission**: pay for an item that a person sells. This design.
- **Bonus**: pay for a goal. A separate design (the goals work). This design
  gives payroll one input for extra pay, so the bonus work can add its own
  amounts in the same way (D7).

The words "clear, simple, to the point, easy" are the UI rule for this
feature.

## 2. Decisions from the user

| # | Question | Answer |
|---|----------|--------|
| U1 | Approach | Rules are calculated live from POS item lines. Commission is its own payroll column. |
| U2 | Base for a percent rule | The net line price: the line price less the line discount. |
| U3 | Flat rule and discounts | A flat rule pays the same amount for each item. A discount does not change it. |
| U4 | A new POS name | The app suggests an employee. A manager confirms with one click. |
| U5 | A void after the period is paid | No clawback. The calculation is live, so a void before payroll removes the commission. |
| U6 | Overtime | Commission goes into the overtime regular rate (FLSA, 29 CFR 778.117). |
| U7 | Employee view | Not in v1. Only payroll viewers see commission detail. |
| U8 | Staff Pay page | Leave commission out of the staff gross. Show a note when commissions are on. |
| U9 | A re-match or a switch change | The change starts on a date. The first match covers all past sales. Past periods keep the old owner. |

## 3. Facts about the existing code

### POS data

| # | Fact | Source |
|---|------|--------|
| F1 | Each Focus item line stores the POS login that rang it: `pos_employee_id`, `pos_employee_name`. | `supabase/migrations/20261210120000_focus_item_pos_employee.sql:10-12` |
| F2 | The parser fills the two login columns from `OwnerID` and `OwnerName`. | `supabase/functions/_shared/focusDatafeedParser.ts:141-142` |
| F3 | `focus_order_items` has one row per line. It has `name`, `price`, `parent_key`, `is_modifier`, `discount_amount`. It has no quantity column. | `supabase/migrations/20260701120000_focus_transactions.sql:46-69` |
| F4 | Focus sends `DiscountAmount` as a negative number. The parser keeps the sign. The `unified_sales` sync does not trust the sign: "-ABS() normalises to negative regardless of stored sign". | `supabase/functions/_shared/focusDatafeedParser.ts:140`, `supabase/migrations/20260719154500_focus_fee_classification.sql:396-398` |
| F5 | `get_item_sales` selects a sold Focus item line with: `NOT fo.is_voided`, `NOT _focus_is_fee_item(foi.name)`, name not `end of item`, and for an item line `price IS NOT NULL AND price <> 0`. A line is a modifier when `parent_key IS NOT NULL OR is_modifier`. | `supabase/migrations/20261210120100_get_item_sales.sql:111-116` |
| F6 | `get_item_sales` is SECURITY INVOKER. It checks a capability and raises `42501`. It rejects `p_end_date - p_start_date + 1 > 93`. | `supabase/migrations/20261210120100_get_item_sales.sql:37`, `:46-49`, `:61` |
| F7 | Every member of a restaurant can SELECT `focus_order_items`. | `supabase/migrations/20260701120000_focus_transactions.sql:153-161` |
| F8 | No other POS table stores a seller on the item line: `unified_sales`, `toast_order_items`, `square_order_line_items`, `clover_order_line_items`. `clover_orders.employee_id` is on the order only. | `supabase/migrations/20250925125415_2d2eb8de-f634-4fac-b444-1683592a7b2a.sql:11-27`, `supabase/migrations/20251116100100_toast_integration.sql:51-67`, `supabase/migrations/20250916004552_ed290845-930a-4427-b8e0-e6e0cc3161ca.sql:76-91`, `supabase/migrations/20251013125911_9529aa63-2216-4fe7-85a7-a2b6e58d6d08.sql:46`, `:66` |
| F9 | A Focus connection on the daily-report path (`api_key IS NULL`) has no item lines. `get_item_sales` reports it as `daily_report_focus`. Members can read `focus_connections`. | `supabase/migrations/20261210120100_get_item_sales.sql:179-186`, `supabase/migrations/20260627120000_focus_integration.sql:122-130` |

### Permissions and routes

| # | Fact | Source |
|---|------|--------|
| F10 | `view:payroll` is held by Owner, Manager, Ops Manager, Accountant and Ops Manager (Collaborator). `edit:payroll` is held by Owner, Manager, Ops Manager. A `manage` grant also satisfies `view`. | `supabase/migrations/20260806140000_legacy_role_sensitive_flags.sql:138-139`, `:263-264`, `:285-296`; `supabase/migrations/20260730110000_seed_builtin_roles.sql:93-94`, `:110-111`, `:125-126`, `:147-148`, `:170-171` |
| F11 | RLS pattern for a restaurant table: SELECT with the view capability, INSERT with the edit capability plus a same-restaurant check, a stamp trigger for the author. The pattern has no UPDATE policy. | `supabase/migrations/20261207000000_labor_tip_fixes.sql:73-135`, `:150-151` |
| F12 | A top-level sidebar item needs a `PAGE_AREAS` entry, or `tests/unit/areas.test.ts` fails. A new area also needs an `area_catalog` row and role seeds. | `src/components/AppSidebar.nav.data.ts:11-12`, `supabase/migrations/20260805120000_page_areas.sql:43`, `supabase/migrations/20261112180100_returning_guests_area.sql:10-12` |
| F13 | The collaborator allow lists match by path prefix, so `/payroll` also covers `/payroll/commissions`. `StaffRoleChecker` gates only kiosk, staff and collaborator roles. | `src/App.tsx:184-185`, `:302-340` |
| F14 | `/payroll` uses `ProtectedRoute` with no props. The page is in `FeatureGate featureKey="payroll"`. The page has no capability check of its own. | `src/App.tsx:407`, `src/pages/Payroll.tsx:691` |
| F15 | `usePermissions()` gives `hasCapability` and `isResolved`. | `src/hooks/usePermissions.ts:19-22`, `:51` |
| F16 | The sidebar marks Payroll as active on a nested route. | `src/components/AppSidebar.tsx:108-110` |
| F17 | `useFocusConnection(restaurantId)` reads the Focus connection. | `src/hooks/useFocusConnection.tsx:76` |

### Payroll

| # | Fact | Source |
|---|------|--------|
| F18 | `usePayroll` (admin) and `useMyPayroll` (staff) share one implementation that calls `loadPayrollPeriod`. Employees are read with `status: 'all'`. The query key is `['payroll', restaurantId, start, end, timezone, queryKeyEmployeeId]`, with `staleTime: 30000` and `refetchOnWindowFocus: true`. | `src/hooks/usePayroll.tsx:74-75`, `:95`, `:112-115`, `:124`, `:149-150`, `:318` |
| F19 | `EmployeePay` (staff portal) uses `useMyPayroll` and shows `grossPay` and `totalPay`. | `src/pages/EmployeePay.tsx:58`, `:203`, `:241`, `:368` |
| F20 | `loadPayrollPeriod` reads punches, tips, payouts, manual payments and OT data. It filters employees with `shouldIncludeEmployeeInPayroll`, then calls `calculatePayrollPeriod`. | `supabase/functions/_shared/labor/payrollPeriod.ts:126-130`, `:311-328` |
| F21 | `shouldIncludeEmployeeInPayroll` keeps an inactive employee only through the week of the deactivation. | `supabase/functions/_shared/labor/payrollCalculations.ts:716-741` |
| F22 | `calculateEmployeePay` takes positional trailing arguments. It groups hourly hours by the restaurant week, and for each week calls `calculateEmployeeOvertime` with the prorated tips. | `supabase/functions/_shared/labor/payrollCalculations.ts:486-508`, `:556-608` |
| F23 | `calculateOvertimePay` adds `tips / hours` to the OT base rate only when `!rules.excludeTipsFromOtRate && totalHours > 0 && totalTipsCents > 0`. `doubleTimePay` is a separate field. | `supabase/functions/_shared/labor/overtimeCalculations.ts:131-158` |
| F24 | An exempt employee gets no OT hours. | `supabase/functions/_shared/labor/overtimeCalculations.ts:178-189` |
| F25 | `grossPay` is regular + OT + double time + salary + contractor + daily rate + manual payments. `totalPay = grossPay + tipsOwed`. | `supabase/functions/_shared/labor/payrollCalculations.ts:655-657` |
| F26 | `EmployeePayroll` and `PayrollPeriod` have no commission field. | `supabase/functions/_shared/labor/payrollCalculations.ts:63-103` |
| F27 | `calculateActualLaborCostForRange` calls `calculateEmployeePay`. `get_payroll_summary` (MCP) calls `calculateActualLaborCost`, not `calculatePayrollPeriod`. | `supabase/functions/_shared/labor/laborCalculations.ts:925-986`, `supabase/functions/ai-execute-tool/index.ts:2487` |
| F28 | The Payroll custom range has no maximum length. `assertDayRange` checks only the order of the days. | `src/utils/payrollCustomRange.ts:33`, `supabase/functions/_shared/labor/dateOnly.ts:24-34` |

### Payroll UI and export

| # | Fact | Source |
|---|------|--------|
| F29 | The Gusto export has a `commission` column, always blank today. `buildGustoCSV` takes only the period. | `src/utils/payrollGustoExport.ts:19`, `:69`, `:83` |
| F30 | Lesson: in the Gusto export, write an explicit `0.00` only for a column that we own. A blank cell leaves the Gusto value as it is. | `memory/lessons.md:1086-1089` |
| F31 | The Payroll table has one sortable column for each amount (`SORT_LABELS`). `PAYROLL_COLUMN_COUNT = 13` sets the colSpan of group rows. Sort keys, accessors and totals are in `payrollTableView.ts`. | `src/pages/Payroll.tsx:75-81`, `:928-940`, `src/utils/payrollTableView.ts:3`, `:34` |
| F32 | The Payroll period is local state with `current_week`, `last_week`, `last_2_weeks`, `custom`. The date inputs have no label. | `src/pages/Payroll.tsx:72`, `:175-200`, `:725-760` |
| F33 | Radix `Tabs` with an underline style is in use. | `src/pages/POSSales.tsx:1118-1120` |
| F34 | PostgREST returns at most 1,000 rows for one request. | `supabase/config.toml:9` |

## 4. Design

### D1. Table `commission_rules`: one row for each rate version

| Column | Type | Rule |
|--------|------|------|
| `id` | uuid PK | |
| `restaurant_id` | uuid NOT NULL FK `restaurants` ON DELETE CASCADE | |
| `item_name` | text NOT NULL, CHECK `length(btrim(item_name)) BETWEEN 1 AND 200` | The name as the POS sends it. |
| `item_key` | text GENERATED ALWAYS AS (`public.commission_item_key(item_name)`) STORED | Match key. |
| `rate_type` | text NOT NULL | `flat`, `percent`, or `off`. |
| `rate` | numeric(10,3) NOT NULL DEFAULT 0 | See the CHECK. |
| `effective_from` | date NOT NULL | A restaurant business date. |
| `created_by`, `updated_by` | uuid REFERENCES `auth.users(id)` ON DELETE SET NULL | A trigger sets `auth.uid()`. |
| `created_at`, `updated_at` | timestamptz | A trigger sets `now()`. |

- `public.commission_item_key(text)`: IMMUTABLE SQL,
  `regexp_replace(lower(btrim($1)), '\s+', ' ', 'g')`. D3 uses the same
  function for the line name.
- CHECK: `(rate_type = 'flat' AND rate > 0 AND rate <= 1000) OR
  (rate_type = 'percent' AND rate > 0 AND rate <= 100) OR
  (rate_type = 'off' AND rate = 0)`.
- UNIQUE `(restaurant_id, item_key, effective_from)`. Its btree serves the
  "latest on or before" lookup. No extra index.
- The rate for a sale is the row with the latest `effective_from` on or before
  the sale `business_date`. Rows never overlap, so the model needs no range
  constraint and no `btree_gist`.
- A rate change adds a row. A change on the same date replaces that row with
  `INSERT ... ON CONFLICT (restaurant_id, item_key, effective_from) DO UPDATE`.
  The client never sends `item_key`. PostgREST:
  `onConflict: 'restaurant_id,item_key,effective_from'`.
- A BEFORE UPDATE trigger rejects a change to `restaurant_id`, `item_name`
  or `effective_from`. So an UPDATE can change only the rate of one version.
- RLS: SELECT `view:payroll`. INSERT `edit:payroll`. UPDATE `USING` and
  `WITH CHECK` `edit:payroll`. The UPDATE policy is new, because the F11
  pattern has none. No DELETE policy: the history stays. `off` ends a rule.
- Grants: REVOKE ALL FROM `anon`, `PUBLIC`. GRANT SELECT, INSERT, UPDATE TO
  `authenticated`.

### D2. Table `pos_employee_links`: POS name to employee, with versions (U9)

| Column | Type | Rule |
|--------|------|------|
| `id` | uuid PK | |
| `restaurant_id` | uuid NOT NULL FK `restaurants` ON DELETE CASCADE | |
| `pos_system` | text NOT NULL CHECK in (`focus`) | Extend the CHECK for a new POS. |
| `pos_employee_id` | text NOT NULL | The POS login id (F1). |
| `pos_employee_name` | text | The name the POS sent at save time. |
| `employee_id` | uuid NULL FK `employees` ON DELETE SET NULL | NULL = no match. |
| `earns_commission` | boolean NOT NULL DEFAULT true | The include or exclude switch. |
| `effective_from` | date NOT NULL | `-infinity` for the first version. |
| `created_by`, `updated_by` | uuid REFERENCES `auth.users(id)` ON DELETE SET NULL | Trigger. |
| `created_at`, `updated_at` | timestamptz | Trigger. |

- UNIQUE `(restaurant_id, pos_system, pos_employee_id, effective_from)`.
- Index `(employee_id)` for the `ON DELETE SET NULL` from `employees`.
- The version for a sale is the row with the latest `effective_from` on or
  before the sale `business_date`. Same model as D1.
- The first save of a login writes `effective_from = '-infinity'`, so the
  match covers all past sales (U9).
- A later change (other employee, unmatch, switch) writes a new version with
  the date the manager picks. The default is the restaurant business date of
  today. Past periods keep the old version.
- A change on the same date replaces that version (ON CONFLICT DO UPDATE).
- The same BEFORE UPDATE trigger rule as D1, for `restaurant_id`,
  `pos_system`, `pos_employee_id`, `effective_from`.
- RLS: SELECT `view:payroll`. INSERT and UPDATE (`USING` and `WITH CHECK`)
  `edit:payroll`, and `employee_id IS NULL` or the employee belongs to the
  same restaurant. No DELETE policy. Grants as D1.
- The Focus sync does not write this table. So the sync CPU does not change.
- One employee can have more than one login. Each login has its own rows.

### D3. RPC `get_commission_lines`: the one calculation

`public.get_commission_lines(p_restaurant_id uuid, p_start date, p_end date,
p_preview_rules jsonb DEFAULT NULL) RETURNS jsonb`

- `LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = public`.
- Checks, in this order:
  - `user_has_capability(p_restaurant_id, 'view:payroll')` is false: raise
    `42501`.
  - `p_end < p_start`, or `p_end - p_start + 1 > 93` (the F6 rule): raise
    `22023`.
  - `p_preview_rules` is not NULL and is not an array of 1–500 entries with a
    valid `item_name` and the D1 rate rule: raise `22023`.
- EXECUTE for `authenticated` only. REVOKE from `PUBLIC` and `anon`.
- It returns one `jsonb` value, so the 1,000-row cap (F34) does not apply.
- SECURITY INVOKER is safe. Any member can read `focus_order_items` (F7), but
  the amounts need `commission_rules` and `pos_employee_links`, and RLS gates
  both on `view:payroll`.

**Early exit.** When `p_preview_rules` is NULL and the restaurant has no
`commission_rules` row, return the empty result at once. A restaurant without
commissions pays one index probe on each payroll load.

**Rules.** With `p_preview_rules`, the function does not read
`commission_rules`. It uses the given rules with no date limit. The shape is
`[{ "item_name": text, "rate_type": "flat"|"percent", "rate": number }]`.

**Query plan (for cost).**
1. `rules`: the rule versions with a range:
   `effective_to = lead(effective_from) OVER (PARTITION BY item_key ORDER BY effective_from)`.
2. `links`: the link versions with a range, the same way.
3. `lines`: Focus item lines in `[p_start, p_end]`, with a hash semi-join on
   `commission_item_key(foi.name) IN (SELECT item_key FROM rules)`. Filter:
   `NOT fo.is_voided`, `NOT _focus_is_fee_item(foi.name)`, name not
   `end of item`, `foi.parent_key IS NULL AND NOT foi.is_modifier`,
   `foi.price IS NOT NULL AND foi.price > 0` (F5). A negative price (a
   return) is not a sale and pays nothing.
4. Group the lines by `(business_date, pos_employee_id, item_key)` first:
   line count, net sum, and count of lines with `net > 0`.
5. Join each group to the rule range and the link range on `business_date`.

The plan in Phase 3 gets `EXPLAIN (ANALYZE, BUFFERS)` output for the largest
Focus restaurant, for 14 days and 93 days.

**Local measurement (revision 3, 2026-12-15).** The production MCP was not
available, so a synthetic restaurant was seeded in the local database (rolled
back after): 600 checks a day, 5 item lines a check, 93 days, 279,000 lines,
200 item names, 20 logins. The call used 25 preview rules, so no early exit.
Times are warm, as the `authenticated` role (statement timeout 8 s):

| Range | Time | Lines out |
|---|---|---|
| 14 days | 0.25 s | 3,657 |
| 93 days | 1.6 s | 24,160 |

`commission_item_key` is not inlined (it has `SET search_path`). Over the 93
days it costs 262 ms, against 120 ms for the same expression inline. The gain
is at most about 10-15 %, so the function stays. Run
`docs/superpowers/plans/2026-12-13-pos-item-commissions-query-cost.sql` on
production before a large restaurant turns commissions on.

**Amount.**
- `net = GREATEST(foi.price - abs(foi.discount_amount), 0)` (U2, F4).
- `flat`: `rate` times the count of lines with `net > 0`. A full comp is not a
  sale, so it pays 0 (U3).
- `percent`: `net_sum * rate / 100`.
- The group amount is rounded to cents: `round(amount * 100)::int`.
- `quantity` counts the lines with `net > 0`.

**Seller.** The link version for `(restaurant_id, 'focus',
foi.pos_employee_id)` on `business_date`.

**Result.**

```json
{
  "enabled": true,
  "focus_connected": true,
  "focus_item_feed": true,
  "lines": [
    { "business_date": "2026-12-01", "pos_employee_id": "17",
      "pos_employee_name": "ANA", "employee_id": "uuid-or-null",
      "status": "paid", "item_name": "Sm Rnd Custom",
      "quantity": 4, "net_sales": 151.96, "commission_cents": 1200 }
  ],
  "totals": { "paid_cents": 0, "unmatched_cents": 0, "excluded_cents": 0,
              "unknown_login_cents": 0 }
}
```

- One line for each `(business_date, pos_employee_id, item_key)`.
- `status`:
  - `paid`: a version with an employee and `earns_commission`.
  - `unmatched`: no version, or a version with `employee_id` NULL.
  - `excluded`: `earns_commission` is false.
  - `unknown_login`: `foi.pos_employee_id` is NULL.
- Payroll pays only `paid` lines. The UI shows the other totals, so no money
  is lost without a trace.
- `enabled`: the restaurant has at least one `commission_rules` row. With
  `p_preview_rules`, it is the same table check.
- `focus_connected`: an active `focus_connections` row exists (F9).
- `focus_item_feed`: an active row with `api_key IS NOT NULL` exists (F9).

### D4. RPC `list_pos_logins`

`public.list_pos_logins(p_restaurant_id uuid, p_since date, p_item_names text[] DEFAULT NULL, p_today date DEFAULT NULL) RETURNS jsonb`

- Same security as D3, with `view:payroll`.
- One entry for each distinct `pos_employee_id` on Focus item lines since
  `p_since`, plus each login with a link version. With `p_item_names`, only
  logins that sold one of those items.
- Each entry: `pos_employee_id`, the latest `pos_employee_name`,
  `line_count`, `last_sale_date`, the link version in effect on `p_today`
  (`employee_id`, `earns_commission`, `effective_from`), and `next_change`:
  the first version after `p_today`, or null.
- `p_today` is the restaurant business date. With no `p_today`, the function
  uses `now()` in the restaurant time zone.
- A scheduled version does not replace the active one on the People tab.
  Payroll uses the version of each sale date, so the tab shows the same
  match as Payroll. The save guard (TLA+ section) knows both versions.

### D5. RPC `list_commission_item_candidates`

`public.list_commission_item_candidates(p_restaurant_id uuid, p_since date, p_search text DEFAULT NULL) RETURNS jsonb`

- Same security as D3, with `edit:payroll`.
- Distinct Focus item-line names since `p_since` (filter of D3), with
  `quantity` and `net_sales`. Highest quantity first. At most 50 names.
- Only names that a rule can use: 1 to 200 characters after trim. A line with
  no name is not a candidate.
- `p_search` is a plain substring. The function escapes `\`, `%`, `_`.

### D6. Name suggestion (client, pure function)

`suggestEmployeeForLogin(posName, employees)` in
`src/lib/commissions/suggestEmployee.ts`:
- Normalize: lower case, trim, collapse spaces.
- An active employee matches when the POS name equals the full name, equals
  the first word of the name, or is a prefix of the name with 3 or more
  characters.
- Return the employee only when exactly one employee matches. Else NULL.
- The UI shows the suggestion. Nothing saves until the manager confirms.

### D7. Payroll: one input for extra pay

New type `CommissionDay = { date: 'YYYY-MM-DD'; cents: number; itemName: string; quantity: number }`.

- `calculatePayrollPeriod` gets a last optional argument
  `commissionsPerEmployee: Map<string, CommissionDay[]> = new Map()`.
- `calculateEmployeePay` gets a last optional positional argument
  `commissionDays: CommissionDay[] = []` (F22).
- The other callers (F27) pass nothing, so they do not change.

In `calculateEmployeePay`:
- `commissionPay` = the sum of `cents`.
- `commissionItems` = the days grouped by `itemName`: `{ itemName, quantity, cents }[]`.
  The Payroll popover uses it (D8).
- Hourly, not exempt: group the commission by the same week key as the hours
  (F22). Each week passes `commissionCents` to `calculateEmployeeOvertime`.
- `calculateOvertimePay` computes the commission premium (U6):
  - `commissionRate = commissionCents / totalHours` (0 when no hours).
  - Weekly and daily OT part: `round(commissionRate * (weeklyOtHours * (weeklyMult - 1) + dailyOtHours * (dailyMult - 1)))`. It adds to `overtimePay`.
  - Double-time part: `round(commissionRate * doubleHours * (doubleMult - 1))`. It adds to `doubleTimePay`.
  - The premium ignores `excludeTipsFromOtRate`. That flag is for tips only
    (F23). A commission is always in the regular rate.
  - The commission itself is paid in full as `commissionPay`. So the OT hours
    get only the extra part of the multiplier. This is the FLSA method for a
    commission on top of hourly pay.
- `commissionOtPremium` keeps the sum of the two parts for the breakdown.
- Exempt, salary, contractor, daily rate: no premium (F24).
- `grossPay` adds `commissionPay` (F25).
- `EmployeePayroll` adds `commissionPay`, `commissionOtPremium`,
  `commissionItems`. `PayrollPeriod` adds `totalCommission` and
  `commissionsEnabled` (F26).

The goals work can pass bonus amounts as a second map with the same shape.
This design adds only the commission map.

**Week edge.** Focus `business_date` is the POS business day. A sale after
midnight can count in the previous OT week, while a punch keeps its clock-in
day. This is accepted (§7).

In `loadPayrollPeriod` (F20):
- **Self-scoped load.** When the load is self-scoped (`useMyPayroll`, F18),
  skip the RPC and pass an empty map. `EmployeePay` gets its note flag from
  `restaurant_has_commissions` (staff path below).
- **Admin path.** Call `get_commission_lines` with the other reads.
  - Split the range into windows of 93 days or less, and merge the results.
    So a long custom range (F28) works.
  - Keep only `paid` lines. Group them by `employee_id`.
- **Errors.** `42501` and `PGRST202` give an empty map with `enabled: false`.
  `PGRST202` means the function is not deployed yet, so no rule can exist
  (revision 3: this keeps Payroll up if the frontend deploys first). Any other
  error (timeout, `22023`, network) throws, and the Payroll error state shows.
  A failed read never writes `0.00` to Gusto.
- An employee with `commissionPay > 0` is in payroll even when
  `shouldIncludeEmployeeInPayroll` is false (F21). This works because the
  employee list is read with `status: 'all'` (F18).

**Staff path (U8).** `useMyPayroll` gets no commission. `EmployeePay` shows a
line under the gross when the restaurant has commissions on: "Commission is
not included here. Your manager sees it in payroll." The check is a SELECT of
one row of `commission_rules`, which staff cannot read under RLS. So a staff
check uses a new STABLE SECURITY DEFINER function
`public.restaurant_has_commissions(p_restaurant_id uuid) RETURNS boolean`. It
requires membership of the restaurant and returns only the boolean.
`SET search_path = public`. EXECUTE for `authenticated` only.

**Deploy order.** The migration deploys before the frontend. Else the RPC is
missing (`PGRST202`) and the admin payroll load throws.

### D8. Payroll output

- Payroll table: a sortable `Commission` column after `OT Pay` (F31). The
  column shows when `commissionsEnabled` is true or a value is not 0.
  - `SORT_LABELS`, `PayrollSortKey`, the number accessors and
    `computePayrollTotals` in `payrollTableView.ts` get `commissionPay`.
  - The column count for `colSpan` comes from the visible columns, not from
    the constant 13.
- The value is a `PopoverTrigger` `<button>` with
  `aria-label="Commission details for {name}"`. The popover shows
  `commissionItems` (item, count, amount), the OT premium, and a link to
  `/payroll/commissions` with the same period in the URL.
- `exportPayrollToCSV` gets a `Commission` column.
- Gusto export: `commission` = `commissionPay` as `0.00` when
  `commissionsEnabled` is true. Blank when false (F29, F30).
- The export sends hours and the commission, not our OT dollars. So Gusto does
  its own OT math and nothing is paid two times.
  - Evidence (revision 3): Gusto's help article "Regular Rate of Pay (RRP)"
    (https://support.gusto.com/article/241120125852903/Regular-Rate-of-Pay-RRP)
    lists commissions among the earnings that count toward the overtime
    regular rate. It also says that Gusto recalculates the regular rate of an
    earlier workweek when such an earning is added after that payroll ran.
    Source: a web search on 2026-12-15. This session could not load the page
    itself (the host is not on the network allowlist).
  - Check before launch: run one Gusto payroll with an hourly employee who
    has overtime and a `commission` amount. Confirm that the paystub shows a
    higher overtime rate. Then compare with the app's `commissionOtPremium`.

### D9. UI

**Place.** The page `/payroll/commissions`, inside the payroll area.
- The Payroll header gets a "Commissions" button. The header actions get
  `flex-wrap gap-2` for 390px.
- No new sidebar item and no new page area (F12). The sidebar keeps Payroll
  active on the nested route (F16).
- The collaborator lists need no change (F13).
- The page checks rights itself, because `ProtectedRoute` and
  `StaffRoleChecker` do not stop a Chef or a custom role (F13, F14). It waits
  for `usePermissions().isResolved` (F15).
- The page is in `FeatureGate featureKey="payroll"` (F14).
- A "Payroll" back link is at the top.

**Rights and states, in order.**

| Condition | What shows |
|-----------|------------|
| Permissions not resolved, or data loading | Skeleton for each section. |
| No `view:payroll` | "You do not have access to commissions." |
| Read error | The error text and a "Try again" button. |
| `focus_connected` false | "Commissions need a POS that tells us who sold each item. Focus does this today. More POS systems come later." |
| `focus_item_feed` false | "Your Focus connection sends daily totals only. Commissions need item sales. Contact support to turn on the item feed." |
| No rules, no `edit:payroll` | "Commissions are not set up. Ask an owner or manager to set them up." |
| No rules, `edit:payroll` | The 3-step setup. |
| Rules exist | The three tabs. Without `edit:payroll`, the controls do not show, and a line says "Ask an owner or manager to change commissions." |

**Header.** The CLAUDE.md icon-box header, not the gradient Payroll header.
Title "Commissions". Description "Pay your team for the items they sell."

**First visit: a 3-step setup.** The steps have numbers because the order
matters. The steps open one at a time. A finished step folds to one summary
line that the user can open again. Each step is a `<form>`, so Enter submits
that step only. On Next, focus moves to the next step heading.

```
┌─────────────────────────────────────────────────────────────┐
│ ← Payroll                                                   │
│ [icon]  Commissions                                         │
│         Pay your team for the items they sell.              │
├─────────────────────────────────────────────────────────────┤
│ 1  Pick the items                                           │
│    [ Add an item…                      ▾]  ← combobox       │
│                                                             │
│    Sm Rnd Custom · 41 sold in 30 days                       │
│    [$ per item ▾]  $[  3.00 ]                         [✕]   │
│    Lg Rnd Custom · 28 sold in 30 days                       │
│    [$ per item ▾]  $[  4.00 ]                         [✕]   │
│                                                [Next]       │
├─────────────────────────────────────────────────────────────┤
│ 2  Match POS names to employees                             │
│    These POS names sold your items in the last 30 days.     │
│    [Confirm all suggestions]                                │
│                                                             │
│    ANA · Focus #17                                          │
│    [Ana Ruiz        ▾]  Suggested          [Confirm]        │
│    Pays commission for ANA  [●]                             │
│    MIKE · Focus #4                                          │
│    [Pick employee   ▾]                     [Confirm]        │
│    Pays commission for MIKE [●]                             │
│                                                [Next]       │
├─────────────────────────────────────────────────────────────┤
│ 3  Check the payout                                         │
│    Example: with these rates, Nov 30 – Dec 6 comes to       │
│    $235.00 for 3 people.                                    │
│    Ana Ruiz      12 items   $41.00                          │
│    …                                                        │
│    2 POS names have $32.00 in commission and no match.      │
│    Match them later on the People tab.                      │
│                                                             │
│    Commissions start Mon, Dec 7. Sales this week count.     │
│                                   [Turn on commissions]     │
└─────────────────────────────────────────────────────────────┘
```

Step 1:
- One "Add an item" combobox (shadcn `Command` in a `Popover`). It searches
  D5 with 30 days and shows at most 50 names with the sold count.
- Only the picked items show as rows. The type select has two options:
  "$ per item" and "% of sale". The rate input has `inputMode="decimal"` and
  a visible `$` or `%` affix.
- Next is disabled until each row has a valid rate. The error text shows under
  the field.

Step 2:
- The list comes from D4 with `p_item_names` = the picked items, 30 days.
- Each row has its own switch, with the label "Pays commission for {name}".
- "Confirm" saves the row at once (D2, first version). "Confirm all
  suggestions" confirms each row with a suggestion. A saved match stays saved
  if the user leaves before "Turn on".
- The employee field is a searchable combobox. A linked inactive employee
  shows "(inactive)".
- Next is always enabled. A POS name with no match is not an error.

Step 3:
- It calls D3 with `p_preview_rules` for the last full week, in the
  restaurant time zone with `WEEK_STARTS_ON`. The dates show in the text.
- The total uses `text-[28px] font-semibold tabular-nums text-foreground`,
  with `aria-live="polite"`. This total is the one strong element on the page.
- The start line shows the first day of the current week in the restaurant
  time zone.
- "Turn on commissions" saves all rules in one `upsert([...])` call, with
  that start date. Then the page shows the tabs.

**After setup: three tabs.** Radix `Tabs` with the underline style (F33). The
tab is in the URL: `?tab=payouts|items|people`.

1. **Payouts** (default)
   - `PayPeriodPicker` (moved out of Payroll, F32). The period is in the URL:
     `?period=...&start=YYYY-MM-DD&end=YYYY-MM-DD`. Payroll and Commissions
     read the same state. The date inputs get labels ("Start date", "End
     date"). The preset type is `PayrollRangePreset` (the name
     `PayPeriodType` exists in `src/types/scheduling.ts`).
   - A banner when `unmatched_cents > 0`, with the amber panel style and an
     icon: "2 POS names have no match. $32.00 is not paid." Button: "Match
     names" (opens the People tab).
   - One row for each paid employee: items sold, net sales, commission. A row
     expands to show each item (`aria-expanded`, `aria-controls`).
   - Folded groups at the end: "Not paid: turned off for this person", "No
     match", "Seller not known" ("Your POS sent no seller for these sales.").
   - Totals row.
2. **Items**
   - One row for each item with a current rule: name, rate, start date, and
     "{n} sold this period" (the page period).
   - "Add item" opens the single rule dialog with the step 1 combobox.
   - "Change rate" opens the same dialog: type, amount, "Starts on".
   - "Stop paying" opens the same dialog with the type "off" and "Stops on".
   - The date default is the restaurant business date of today. A date before
     today shows: "This changes commission for sales already made."
   - A rule with no sales in 30 days shows: "No sales in 30 days. Check the
     item name in your POS."
3. **People**
   - One row for each POS name (D4): name and id, the employee
     combobox, the suggestion, and the switch. The window is 30 days, or the
     page pay period when it starts earlier. Then the "Match POS names" link
     from Payroll shows each name with an unpaid line of that period.
   - A row with a scheduled change shows it: "Changes to Bea Lopez on
     Dec 20, 2026."
   - POS names with no match are at the top.
   - The first save of a name saves at once. A later change opens a small
     dialog: "Starts on" (default today). Text: "Sales before this date keep
     the old setting."
   - The control is disabled while a save runs. A toast confirms: "Match
     saved".

**Mobile (390px).** Each row uses two lines on a small screen: name and
count on line 1, controls on line 2 (`flex-col sm:flex-row`). "Turn on
commissions" stays visible in a sticky footer. Check at 375×667.

**Style.** The CLAUDE.md Apple/Notion rules: the type scale,
`border-border/40`, `bg-muted/30`, `rounded-xl` cards, semantic tokens only.
Money uses `tabular-nums`, right aligned. "Suggested" uses the CLAUDE.md
badge class.

**Access.** Each select and input has a label. Icon buttons have an
`aria-label`: "Remove Sm Rnd Custom", "Confirm match for ANA". The rate input
has "Rate for Sm Rnd Custom". The steps are a list with `aria-current="step"`
on the open step. Folded steps and groups have `aria-expanded` and
`aria-controls`.

**Data.** React Query, `staleTime: 30000`, `refetchOnWindowFocus: true`. One
root key: `['commissions', restaurantId, part, ...]`, with `part` in
`rules`, `logins`, `lines`, `candidates`, `preview`.
- `useCommissionItemCandidates`: `enabled` only with `edit:payroll`.
- The preview key: `['commissions', restaurantId, 'preview', start, end, stableJson(rules)]`.
  It runs only when step 3 is open.
- A save invalidates `['commissions', restaurantId]` and
  `['payroll', restaurantId]`. The second prefix also covers the staff key
  (F18).

### D10. Not in scope

- Toast, Square, Clover, Shift4: no seller on the item line (F8). D1 and D2
  have `pos_system` and item names, so a later POS adds its seller column and
  a branch in D3.
- Modifier rules, for example a "Large" modifier. v1 matches item lines only.
- Commission in P&L labor cost and in `get_payroll_summary` (F27). Follow-up
  task.
- Clawback of voids after payment (U5).
- Commission detail for staff (U7, U8).
- Check-level discounts: the net line price uses the line discount only.
- An audit table for rule edits. The versions are the history, and
  `updated_by` records the last editor of a version (§7).

## 5. TLA+

Revision 3 (2026-12-15). The first text said "not applicable (no concurrent
writers)". That was wrong. A save is a read-then-write across two requests: the
page reads the versions, and the manager saves later. Two managers are two
writers (`.claude/skills/run-tla/SKILL.md`, trigger "A read-then-write across
two statements or two requests").

**Spec:** `specs/tla/commission-version-writes/CommissionVersionWrites.tla`.
One model covers both `commission_rules` and `pos_employee_links`, because both
keep one row for each (key, `effective_from`).

**Invariant `NoBlindOverwrite`:** a save never replaces a version that its
writer did not see.

**Result of the first save (one upsert with `ON CONFLICT DO UPDATE`):**
violation (`CommissionVersionWrites_BlindUpsert.cfg`). Trace:

1. Managers A and B open the page. Neither sees a version on the date.
2. A saves "x".
3. B saves "y" on the same date. The upsert replaces A's version. B never saw
   it, and no message shows.

**Fix (compare-and-swap, `src/lib/commissions/versionGuard.ts`):**

- No version seen on the date: `INSERT ... ON CONFLICT DO NOTHING`. No row
  back means another manager saved first.
- A version seen on the date: `UPDATE ... WHERE` the row still has the seen
  values (rule: `id`, `rate_type`, `rate`; link: `employee_id`,
  `earns_commission`). No row back means a conflict.
- A conflict throws `CommissionSaveConflictError`. The reads refresh, and the
  toast says "Another manager changed ... Check them and save again."

Each guarded write is one statement. Postgres re-checks the `WHERE` on the
newest row version after a row-lock wait, so each save is one atomic step.

**The seen versions are the versions at the start of the edit.** In the model,
the writer picks the value after its last read. The UI must keep that
property. A background refetch during an edit changes the page data, but the
draft keeps the old value. So the guard does not use the live page data:

- `RuleDialog` keeps the rule versions from the time the dialog opens.
- The People "Starts on" dialog keeps the login as the row showed it.
- A setup draft keeps the login from its first change (`LoginDraft.seen`).
- After a conflict, the dialog closes or the draft goes away. The row shows
  the latest values, and the manager checks them before a new edit.

A link has two shown versions: the one in effect today and the scheduled one
(`next_change`, D4). A save on the date of either one is a guarded update.

**TLC (tla2tools 1.7.4), `tlc.sh all specs/tla`:**

```text
OK    CommissionVersionWrites: pass (expected pass; 2536 distinct states found)
OK    CommissionVersionWrites_BlindUpsert: violation (expected violation; 40-70 distinct states, TLC stops at the first error)
```

**Not modelled:** the export of a pay period. No payroll table has a closed
period or an export record, so a later sync, void, back-dated rule or new match
changes a period that was exported. That is true for hours too. It is a
follow-up (well-architected review R1), not a race in this design.

## 6. Tests

- pgTAP `supabase/tests/commissions.sql`:
  - RLS: a member without `view:payroll` reads no rule or link rows. A viewer
    without `edit:payroll` cannot insert or update. No role can delete.
  - The update trigger rejects a change to a key column.
  - A link to an employee of another restaurant fails.
  - `commission_item_key` collapses inner spaces.
  - D3: flat and percent amounts, negative and positive discount, full comp,
    negative price, voided check, fee item, modifier line skipped, rate
    version by date, `off` version, link version by date (U9), each status,
    `p_preview_rules` and its limits, the span rule, `42501`, the early exit,
    `focus_connected` and `focus_item_feed`.
  - D4 with and without `p_item_names`. D5 with search and its escapes.
  - `restaurant_has_commissions`: member true or false, non-member false.
- Unit (Vitest):
  - `suggestEmployeeForLogin`: exact, first name, prefix, tie, inactive.
  - `calculateOvertimePay` commission premium: weekly OT, daily OT, double
    time, exempt, zero hours, `excludeTipsFromOtRate = true`.
  - `calculateEmployeePay` with commission days across two weeks, and
    `commissionItems`.
  - `loadPayrollPeriod`: groups paid lines, splits a 120-day range, keeps an
    inactive employee with commission, empty map on `42501`, throws on other
    errors, skips the RPC when self-scoped.
  - `payrollTableView`: sort and totals with `commissionPay`.
  - Gusto export: blank when not enabled, `0.00` when enabled. CSV column.
  - Route access: a payroll-view role (Accountant) can open
    `/payroll/commissions`. A Chef sees the no-access state.
- E2E `tests/e2e/commissions.spec.ts`: seed a Focus connection and item lines
  with logins. Run the 3-step setup. Check the preview. Turn it on. Check the
  Commission column and popover on Payroll. Check the People re-match with a
  "Starts on" date.

## 7. Decided trade-offs

- Rules match on the item name, not a POS item id. Names are the same across
  POS systems and easy to read. Risk: a rename in the POS stops the rule. The
  Items tab warns on a rule with no sales in 30 days.
- The page lives inside payroll, with no new page area. An owner cannot grant
  commissions apart from payroll. This keeps the role model as it is.
- No audit table for edits. A rate change is a new version, and the update
  trigger stops a change of key columns. A same-date overwrite replaces the
  rate of that one version, and `updated_by` records who did it. A backdated
  date shows a warning first.
- The Focus business day sets the OT week of a commission (D7, week edge).
- Staff see no commission in v1 (U8). The note tells them why the gross is
  lower than the paycheck.

## 8. Review changes (revision 2)

| Finding | Change |
|---------|--------|
| Uncited Toast and Square claim (critical) | F8 cites both tables. |
| `/receipt-import` row and collaborator lists do nothing; Chef can open the URL (critical) | D9: no `AREA_ROUTES` row, no list change, page checks `view:payroll` itself. F12, F13 corrected. |
| Uncited "new area needs seeds" (critical) | F12 cites the area migrations. |
| Staff page drift (critical) | U8, D7 staff path, `restaurant_has_commissions`. |
| Link changes rewrite the past | U9, D2 versions. |
| Discount sign | D3 uses `abs()`. |
| `sources` meaning | D3 returns `focus_connected`, `focus_item_feed`. |
| 93-day span vs long custom range | D7 splits the range. |
| Error handling | D7: only `42501` and `PGRST202` give an empty map. |
| Premium vs `excludeTipsFromOtRate` | D7 states the premium ignores it. |
| RPC cost | D3 early exit and query plan. |
| Key column edits | D1, D2 update trigger. |
| Setup flow clarity, step 2 API, preview dates, mobile, tabs, URL state, popover data, `commissionsEnabled`, column count, query keys, view-only states | D4 `p_item_names`, D7, D8, D9 rewritten. |
| Minor: CHECKs, `item_key`, grants, stamps, indexes, signature, double time, copy, aria | D1–D9. |
