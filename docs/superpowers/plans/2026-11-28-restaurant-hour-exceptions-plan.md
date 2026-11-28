# Restaurant hour exceptions: plan

Design: `docs/superpowers/specs/2026-11-28-restaurant-hour-exceptions-design.md`.
Branch: `claude/keen-volta-hr9xwo`. Text is STE-aligned.

Each task is TDD: write the failing test, write the code, run the test,
commit with explicit paths. Tasks run in order.

## Task 1: pgTAP test for the table, the constraints, and RLS (RED)

- File: `supabase/tests/restaurant_hour_exceptions.test.sql`.
- Fixture namespace `7e000000-...`. Two restaurants (R1, R2).
- Users: owner of R1 and R2, manager, `collaborator_operations_manager`,
  chef, staff, kiosk (legacy `role` path), a custom role at scheduling
  `manage`, a custom role at scheduling `view` (`role_id` path, the pattern
  in `supabase/tests/65_trade_approval_area_grant.test.sql:68`), and a user
  with no membership.
- Assertions: every constraint case and every RLS case in the design
  "Tests" list. Use `SET LOCAL role = 'authenticated'` and
  `set_config('request.jwt.claims', ...)` for RLS. Use `anon` for the anon
  case.
- Run `supabase test db` and see it fail (table does not exist).

## Task 2: migration for the table, the grants, and RLS (GREEN)

- File: `supabase/migrations/20261128130000_restaurant_hour_exceptions.sql`.
- Table, CHECKs, unique index, `updated_at` trigger, REVOKE from `PUBLIC,
  anon`, table and column grants, four policies `TO authenticated`.
- Comments on the table and the columns (restaurant-local wall clock).
- Run the Task 1 test and see it pass. Commit Tasks 1 and 2.

## Task 3: pgTAP for `hour_exception_shift_flag` (RED), then the function (GREEN)

- Add the helper cases from the design to the same test file.
- Add the function to the same migration. The `COMMENT` states the rule for
  SECURITY DEFINER callers.
- Run and commit.

## Task 4: Supabase types

- Run `supabase gen types typescript --local` into
  `src/integrations/supabase/types.ts`. If the output has unrelated drift,
  keep only the new table and the new function entries.
- Run `npm run typecheck`. Commit.

## Task 5: pure utils (RED, GREEN)

- Test `tests/unit/hourExceptions.test.ts`, code `src/lib/hourExceptions.ts`:
  `formatWallClock`, `toTimeInputValue`, `describeHourException`,
  `validateHourExceptionForm`, `toHourExceptionPayload`,
  `hourExceptionErrorMessage`.
- No nested ternaries. Props and inputs `Readonly<>`.
- Commit.

## Task 6: hooks (RED, GREEN)

- Test `tests/unit/useHourExceptions.test.ts`, code
  `src/hooks/useHourExceptions.ts`: `useHourExceptions` and
  `useHourExceptionMutations`. Mock `@/integrations/supabase/client` and
  `useToast`.
- Commit.

## Task 7: tab list and dialogs

- `src/lib/schedulingUrlParams.ts`: append `'hours'`; "seven tabs" comment.
- `tests/unit/schedulingUrlParams.test.ts`: 7 tabs.
- `src/components/scheduling/HourExceptions/HourExceptionsTab.tsx`,
  `HourExceptionDialog.tsx`, `DeleteHourExceptionDialog.tsx`, `index.ts`.
- `src/pages/Scheduling.tsx`: the `hours` trigger with `aria-label="Hours"`
  and the `Store` icon, `TabsContent`, `TabsList` `max-w-full
  overflow-x-auto`.
- `tests/unit/scheduling-trades-gate.test.tsx`: mock the new hook and the
  new tab component.
- Component test `tests/unit/HourExceptionsTab.test.tsx`: loading, error,
  empty, list, manager vs read-only controls, form errors.
- Commit.

## Task 8: grid header pill (desktop)

- `src/pages/SchedulingDayHeaderContent.tsx`: `exception` prop and pill with
  `Tooltip`; focusable only outside selection mode.
- `src/pages/Scheduling.tsx`: `useHourExceptions` for the week, the
  `Map<dayKey, HourException>`, the selection-mode `aria-label` text, the
  closed-day cell tint (not on today), and the inline error notice.
- Extend `tests/unit/scheduleDayHeaderContent.test.tsx`.
- Commit.

## Task 9: mobile day strip

- `src/components/scheduling/WeekScheduleMobile.tsx`: `exceptionsByDay` and
  `restaurantToday` props, the bar mark, the `aria-label` text, the pill
  above the selected day cards. Today dot from `restaurantToday`.
- Pass the props from `Scheduling.tsx`.
- Extend `tests/unit/WeekScheduleMobile.test.tsx`.
- Commit.

## Task 10: E2E

- `tests/e2e/hour-exceptions.spec.ts`: owner flow from the design, plus the
  390px check. Use `generateTestUser()` and the helpers in
  `tests/helpers/e2e-supabase`.
- Commit.

## Task 11: follow-up note for the week-template branch

- No change on that branch. Put the call contract in the PR body:
  `hour_exception_shift_flag(restaurant_id, start_at, end_at)`, the three
  result values, and the rule that the definer caller checks the capability
  first.
