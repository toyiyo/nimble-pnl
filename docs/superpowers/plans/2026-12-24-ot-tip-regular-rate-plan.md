# Plan: tip part of the overtime rate (FLSA regular-rate method)

Design: `docs/superpowers/specs/2026-12-24-ot-tip-regular-rate-design.md`
Branch: `claude/youthful-galileo-9a5140`

## Task 1: Failing tests (RED)

- In `tests/unit/overtimeCalculations.test.ts`, add a describe block
  "tip part of the OT rate (FLSA regular-rate method)":
  - 45 h, 1000 c/h, 45000 c tips, 1.5x weekly: `overtimePay = 10000`,
    `regularPay = 40000`, `totalGrossPay = 50000`.
  - Daily OT plus double time with tips: tip part at `(mult - 1)`.
  - Tips plus commission: the premiums add. `commissionOtPremium` is the
    commission part only.
  - Setting ON: the result equals the result with 0 tips.
- Change the expected values of the two current tests at
  `overtimeCalculations.test.ts:282` and `:503`.
- Delete the scratch file `tests/unit/overtimeTipRegularRate.test.ts`. Its
  case moves into the block above.
- In `tests/unit/payrollCalculations.test.ts`, add one `calculateEmployeePay`
  case: 45 h in one week, 1000 c/h, 45000 c tips, setting OFF. Check
  `overtimePay = 10000`, `tipsOwed = 45000`, `grossPay = 50000`.
- Run the two files. The new cases must fail.

## Task 2: Change the formula (GREEN)

- In `supabase/functions/_shared/labor/overtimeCalculations.ts`:
  - Add a private helper that returns the OT premium and the double-time
    premium for one rate per hour.
  - Use the full multiplier on `hourlyRateCents` only.
  - Call the helper for the tip rate and for the commission rate.
  - Update the comments.
- Run the two test files. All cases must pass.

## Task 3: Docs

- In `docs/plans/2026-02-21-overtime-management-design.md`, change the OT pay
  lines to state the `(multiplier - 1)` tip premium.

## Task 4: Verify

- `npm run test`, `npm run typecheck`, `npm run lint`, `npm run build`.
