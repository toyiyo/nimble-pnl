# Design: tip part of the overtime rate (FLSA regular-rate method)

Date: 2026-12-24
Status: approved by the product owner (2026-12-24)
Branch: `claude/youthful-galileo-9a5140`

## Problem

When a restaurant turns OFF "Exclude Tips from OT Rate", overtime pay is too
high.

Current code (all claims cite the current source):

| # | Fact | Source |
|---|------|--------|
| F1 | `calculateOvertimePay` sets `otBaseRate = hourlyRateCents + totalTipsCents / totalHours` when `!rules.excludeTipsFromOtRate && totalHours > 0 && totalTipsCents > 0`. | `supabase/functions/_shared/labor/overtimeCalculations.ts:143-147` |
| F2 | Weekly OT, daily OT, and double time each multiply `otBaseRate` by the full multiplier. | `supabase/functions/_shared/labor/overtimeCalculations.ts:150-152` |
| F3 | `calculateEmployeePay` passes the week share of tips as `totalTipsCents`. | `supabase/functions/_shared/labor/payrollCalculations.ts:627-636` |
| F4 | The tips are paid in full as `tipsOwed`, outside `grossPay`. | `supabase/functions/_shared/labor/payrollCalculations.ts:696-697` |
| F5 | The commission premium uses `commissionRate * hours * (multiplier - 1)`. | `supabase/functions/_shared/labor/overtimeCalculations.ts:157-165` |
| F6 | The setting is ON (tips excluded) by default, in code and in the DB. | `supabase/functions/_shared/labor/overtimeCalculations.ts:40`, `supabase/migrations/20260221200000_create_overtime_rules.sql:11` |
| F7 | The settings page blocks a multiplier below 1.0. The DB allows any value above 0. | `src/pages/RestaurantSettings.tsx:325-326`, `supabase/migrations/20260221200000_create_overtime_rules.sql:19-21` |
| F8 | All payroll and labor-cost callers go through `calculateEmployeePay` and `calculateEmployeeOvertime`. No SQL function computes OT pay. | `supabase/functions/_shared/labor/payrollCalculations.ts:631`, `supabase/functions/_shared/labor/payrollCalculations.ts:833`, `supabase/functions/_shared/labor/laborCalculations.ts:940`, `supabase/functions/_shared/labor/laborCalculations.ts:986` |

Because of F1, F2 and F4, each OT hour gets `multiplier * tipRate` on top of
tips that are already paid in full.

Legal basis: federal law (29 CFR 531.60) excludes tips from the regular rate.
That is the default ON behavior (F6). The OFF setting puts the tips into the
regular rate. Some pay is in the regular rate and is paid in full elsewhere.
For that pay, the regular-rate method (29 CFR 778.110 and 778.115) adds only
`(multiplier - 1) * tipRate` for each OT hour.

Example (confirmed by a unit test): 45 h, $10/h, $450 weekly tips, 1.5x weekly
OT, setting OFF. Tip rate = $10/h.

- Current OT pay: 5 h * ($10 + $10) * 1.5 = $150.
- FLSA OT pay: 5 h * ($10 * 1.5 + $10 * 0.5) = $100.
- Overpay: $50 each week = 1.0 * tip rate * OT hours.

## Decision

The product owner confirmed the intent (2026-12-24): use the FLSA method. No
state rule needs the full multiplier on tips.

## Design

Change only `calculateOvertimePay`.

1. The hourly part of every OT bucket keeps the full multiplier:
   `round(hours * hourlyRateCents * multiplier)`.
2. Add a tip premium with the same formula as the commission premium (F5):
   - `tipRate = totalTipsCents / totalHours` when the setting is OFF, there
     are hours, and there are tips. Else 0.
   - Weekly and daily OT part:
     `round(tipRate * (weeklyOtHours * (weeklyMult - 1) + dailyOtHours * (dailyMult - 1)))`.
     It adds to `overtimePay`.
   - Double-time part: `round(tipRate * doubleHours * (doubleMult - 1))`. It
     adds to `doubleTimePay`.
3. Put the premium formula in one private helper. The tip premium and the
   commission premium both call it. Thus the tip premium and the commission
   premium always use the same formula.
4. `commissionOtPremium` keeps the commission part only. Its value does not
   change.
5. The return shape of `OvertimePayResult` does not change.

No change to the DB, the RLS, the settings page, or the callers. The
callers in F8 get the fix through the shared function.

## Tests

- `tests/unit/overtimeCalculations.test.ts`:
  - The 45 h / $10 / $450 / 1.5x case gives `overtimePay = 10000`.
  - Daily OT and double time with tips: the tip part uses `(multiplier - 1)`.
  - Tips and commission together: the two premiums add, and
    `commissionOtPremium` keeps only the commission part.
  - Setting ON: tips do not change OT pay.
  - Change the two current tests that pin the old full-multiplier value
    (`overtimeCalculations.test.ts:282`, `overtimeCalculations.test.ts:503`).
- `tests/unit/payrollCalculations.test.ts`:
  - One `calculateEmployeePay` week: 45 h, $10/h, $450 tips, setting OFF.
    Check `overtimePay = 10000`, `tipsOwed = 45000`, and
    `grossPay = 50000`.

## Decided trade-offs

- **Multiplier below 1.0.** The DB allows it (F7), and then `(multiplier - 1)`
  is negative. The commission premium has the same behavior today. The
  settings page blocks the value. We keep one formula for tips and
  commission, and we do not clamp.
- **Rounding.** The hourly part rounds per bucket, as before. The tip premium
  rounds once per OT and once per double time, as the commission premium does.
  A difference of 1 cent against the old per-bucket rounding is possible.
- **Past payroll.** Past payroll runs are not recomputed. The fix applies to
  each new calculation.
- **Tips for each week.** `calculateEmployeePay` divides the period tips by
  the hours share of each week (`supabase/functions/_shared/labor/payrollCalculations.ts:627-629`).
  The law uses the actual tips of each workweek. This behavior exists today,
  and this change keeps it. A later change can use the tips of each week.
- **Multiplier CHECK in the DB.** Owners and managers can write
  `overtime_rules` through the API, so the page check is not the only path.
  A later change can add `CHECK (... >= 1)` to the three multipliers.
- **OT label on the employee page.** `src/pages/EmployeePay.tsx:319` shows
  `hourlyRate * 1.5` "(1.5×)". It ignores the rules and the tip premium. This
  behavior exists today and is out of scope.
- **Tip credit.** The code does not model a tip credit (for example $2.13/h).
  This is out of scope.

## TLA+ check

No trigger in `.claude/skills/run-tla/SKILL.md` matches. The change is a pure
function with no concurrency, cron, retry, cursor, or lock.

## E2E

Justified exception: the change is a pure money formula in shared code, with
no change to a page, route, dialog, RPC, or record flow. Unit tests at the
function and at `calculateEmployeePay` cover it.
