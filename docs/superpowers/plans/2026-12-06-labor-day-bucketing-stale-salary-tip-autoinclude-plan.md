# Plan: stale salary, local-day labor, tip auto-include (PR 1)

Design: `docs/superpowers/specs/2026-12-06-labor-day-bucketing-stale-salary-tip-autoinclude-design.md`.
Each task: write the failing test, write the code, run the test, commit.

## Bug 1

1. `resolveCompensationForDate` (`_shared/labor/compensationCalculations.ts`):
   when no history row has the current type, the current record governs.
   Test in `tests/unit/compensation-edge-cases.test.ts`.
2. `calculateActualLaborCost` (`_shared/labor/laborCalculations.ts`): per-day
   salary and contractor cost from the day snapshot for all employees. Bucket
   `employees` = employees with cost > 0 in that bucket. Tests: mid-period
   salary to hourly; stale salary employee gives 0 salary and 0 count.
3. Migration `20261207000000_clear_stale_comp_fields.sql`: BEFORE UPDATE
   trigger on `employees`. pgTAP `supabase/tests/clear_stale_comp_fields.sql`.
   `EmployeeDialog.tsx`: send `null` for the amounts of the types that are
   not selected.

## Bug 2

4. Move `get_labor_costs`, `get_payroll_summary`, `get_kpis` labor,
   `get_schedule_overview` projection, and `timePunchShifts.ts` to the
   `_shared/labor/` engine with restaurant tz and restaurant day bounds.
   Delete `_shared/laborCalculations.ts`, `laborServerNow`,
   `laborWindowMismatchReason`. Move their tests.
5. Tests `tests/unit/laborBusinessDay.test.ts`: 17:59 / 18:01 CST, a close
   past midnight, DST days, the hourly-worker fixture (12-02 = 9.65 h, 12-03 =
   11.62 h), and a 20:10-23:10 CST punch on 11-25.

## Tip auto-include

6. `_shared/labor/tipParticipants.ts` + `src/utils/tipParticipants.ts` shim:
   `resolveTipParticipants`, `missingTipParticipants`. Unit tests.
7. Migration `20261207000100_tip_split_exclusions.sql`: `tip_splits.exclusions
   jsonb not null default '[]'` with an array check. pgTAP test.
   `useTipSplits.saveTipSplit` writes `exclusions`.
8. `useLastTipSplitParticipants` hook (previous split before the day). Unit
   test.
9. Tips page: participant checkbox per hours row, badge, banner, reason
   dialog, blocking AlertDialog on save, resume fills hours for missing
   eligible employees.
10. `EmployeeDialog.tsx`: "Shares in tips" switch with position default.
11. `get_tip_summary`: `eligible_with_hours_not_in_pool`. Unit test with a
    fake client.
12. E2E `tests/e2e/tip-auto-include.spec.ts`: badge and banner for a new
    employee with punches; uncheck needs a reason; approve with a missing
    employee blocks.

## Verify

13. `npm run test`, `npm run typecheck`, `npm run lint`, `npm run build`,
    `npm run test:db`, the new E2E spec. Then the review phases, QA, PR, CI.
