# Restaurant hour exceptions: design

Date: 2026-11-28. Branch: `claude/keen-volta-hr9xwo`. Status: waiting for
approval. Text is STE-aligned.

## Problem

A restaurant sometimes closes early, opens late, or closes for the full day.
The database has no place to record these days. The schedule grid does not
show them. The week-template dry run (design on branch
`claude/zen-ramanujan-yv5jhi`) returns `holiday_hours: "not_tracked"`.

## Current behavior (cited)

- No table holds holidays, closures, or opening hours. A search of
  `supabase/migrations` and `src` for `opening_hours`, `open_time`,
  `business_hours`, `operating_hours`, `hours_of_operation` finds no match.
  The week-template design says the same
  (`docs/superpowers/specs/2026-11-28-mcp-week-template-tools-design.md`
  on branch `claude/zen-ramanujan-yv5jhi`, section "Current behavior").
- The week-template preview function `preview_week_template_apply` exists
  only in that design doc. The branch has no migration yet
  (`git diff --stat origin/main...origin/claude/zen-ramanujan-yv5jhi` shows
  only the doc and TLA+ files).
- `user_has_capability(p_restaurant_id, p_capability)` is the capability check
  (`supabase/migrations/20260730140000_user_has_capability_from_areas.sql:54`).
  `view:scheduling` maps to area `scheduling` level `view`, and
  `edit:scheduling` maps to level `manage` (same file, `:225` and `:226`).
- RLS policies on `shift_trades` use
  `user_has_capability(shift_trades.restaurant_id, 'edit:scheduling')`
  (`supabase/migrations/20260821120000_trade_approval_area_grant.sql:278`).
- `restaurants.timezone` is nullable. The client maps null, empty, and
  invalid zones to `America/Chicago` with `safeTz`
  (`supabase/functions/_shared/labor/restaurantClock.ts:93`, comment at
  `src/pages/Scheduling.tsx:261`).
- The grid puts a shift on the restaurant-local day of its start instant:
  `toBusinessDay(shift.start_time, restaurantTimezone) === dayKey`
  (`src/pages/Scheduling.tsx:943`, helper at
  `supabase/functions/_shared/labor/restaurantClock.ts:165`).
- The desktop grid header renders `ScheduleDayHeaderContent` per day, with an
  optional `footer` slot (`src/pages/Scheduling.tsx:1415` and `:1418`,
  component at `src/pages/SchedulingDayHeaderContent.tsx:31`).
- The mobile view has a day picker strip, `DayPickerStrip`
  (`src/components/scheduling/WeekScheduleMobile.tsx:43`).
- The page tabs come from `SCHEDULING_TABS`
  (`src/lib/schedulingUrlParams.ts:4`). The page reads
  `hasCapability('edit:scheduling')` into `canManageSchedule`
  (`src/pages/Scheduling.tsx:252`).
- `update_updated_at_column()` is the shared `updated_at` trigger function
  (`supabase/migrations/20260306000000_create_staffing_settings.sql:49`).
- Hooks use React Query with a short `staleTime` (`src/hooks/useShifts.tsx:72`
  and the rule in `CLAUDE.md`).

## Decisions from the user (2026-11-28)

1. Dry-run flags: this PR adds a SQL helper with pgTAP tests. The
   week-template PR (or a small follow-up) calls the helper and replaces
   `not_tracked`.
2. Read access: `view:scheduling`. Write access: `edit:scheduling`.
3. Row shape: one exception per restaurant per date. Strict kinds:
   `closed` has no times, `early_close` has `close_time` only, `late_open`
   has `open_time` only.

## Approach

### SQL (one migration, `20261128130000_restaurant_hour_exceptions.sql`)

1. Table `restaurant_hour_exceptions`:
   - `id uuid PK default gen_random_uuid()`
   - `restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE`
   - `exception_date date NOT NULL` (restaurant-local calendar day)
   - `kind text NOT NULL CHECK (kind IN ('closed','early_close','late_open'))`
   - `open_time time NULL`, `close_time time NULL` (restaurant-local wall clock
     on `exception_date`)
   - `label text NULL CHECK (char_length(label) <= 80)`
   - `created_by uuid NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON
     DELETE SET NULL`
   - `created_at`, `updated_at timestamptz NOT NULL DEFAULT now()`
   - `UNIQUE (restaurant_id, exception_date)`. This unique index also serves
     the range query (restaurant, date between).
   - Shape CHECK:
     `(kind = 'closed' AND open_time IS NULL AND close_time IS NULL) OR
      (kind = 'early_close' AND open_time IS NULL AND close_time IS NOT NULL) OR
      (kind = 'late_open' AND open_time IS NOT NULL AND close_time IS NULL)`.
   - Trigger `update_updated_at_column()` BEFORE UPDATE.
2. RLS on. Four policies:
   - SELECT: `user_has_capability(restaurant_id, 'view:scheduling')`.
   - INSERT (WITH CHECK), UPDATE (USING and WITH CHECK), DELETE (USING):
     `user_has_capability(restaurant_id, 'edit:scheduling')`. The UPDATE
     WITH CHECK stops a move of a row to a different restaurant.
   - GRANT SELECT, INSERT, UPDATE, DELETE to `authenticated`.
3. Helper `hour_exception_shift_flag(p_restaurant_id uuid, p_start
   timestamptz, p_end timestamptz) RETURNS text`. `STABLE`,
   `SECURITY INVOKER`, `SET search_path = public`.
   - Timezone: `COALESCE(NULLIF(r.timezone, ''), 'America/Chicago')`, the
     same default as `safeTz`. An invalid zone is caught with
     `EXCEPTION WHEN invalid_parameter_value` and the function uses `UTC`,
     the same fallback as `check_availability_conflict`
     (`supabase/migrations/20260724120000_availability_conflict_tz_exception_fallback.sql:91`).
   - Day: `(p_start AT TIME ZONE tz)::date`, the same rule as the grid
     (`toBusinessDay` on the start instant).
   - Result:
     - `'closed'` when the day has a `closed` row.
     - `'after_early_close'` when the row is `early_close` and
       `p_end > (exception_date + close_time) AT TIME ZONE tz`.
     - `'before_late_open'` when the row is `late_open` and
       `p_start < (exception_date + open_time) AT TIME ZONE tz`.
     - `NULL` in all other cases (no row, or the shift fits the hours).
   - A caller with no `view:scheduling` sees no rows through RLS, so the
     result is `NULL`. A SECURITY DEFINER caller, such as the future preview
     function, reads the table as owner.
   - GRANT EXECUTE to `authenticated`.
4. Follow-up note on the week-template branch: the preview adds
   `hour_exception_shift_flag(...)` for each `add` and each `change` row, puts
   non-null values in `flags[]`, and changes `holiday_hours` to `"tracked"`.
   This PR does not change that branch.

### Hooks and utils

- `src/lib/hourExceptions.ts` (pure):
  - Type `HourException` and `HourExceptionKind`.
  - `formatWallClock('15:00:00') -> '3:00 PM'`. No timezone math: the value
    is already restaurant-local.
  - `describeHourException(ex) -> 'Closed' | 'Closes 3:00 PM' |
    'Opens 2:00 PM'`.
  - `toHourExceptionPayload(form)`: sets the unused time field to `null` per
    kind, trims the label, and maps an empty label to `null`.
  - `hourExceptionErrorMessage(error)`: Postgres `23505` gives "This date
    already has an exception. Edit that exception instead." Other errors give
    a generic message (no raw error text, `memory/lessons.md` 2026-04-22).
- `src/hooks/useHourExceptions.ts`:
  - `useHourExceptions(restaurantId, fromDate?, toDate?)`. Dates are
    `YYYY-MM-DD` restaurant-local strings. Query key
    `['hour-exceptions', restaurantId, fromDate ?? 'all', toDate ?? 'all']`,
    `enabled: !!restaurantId`, `staleTime: 30000`,
    `refetchOnWindowFocus: true`. Explicit column list.
  - `useHourExceptionMutations(restaurantId)`: `create`, `update`, `remove`.
    Each one invalidates `['hour-exceptions', restaurantId]` and shows a
    toast.

### UI

- New tab `hours` in `SCHEDULING_TABS`, label "Hours", icon `Clock`. All
  users who see the Scheduling page see the tab. Add, edit, and delete
  controls show only when `canManageSchedule` is true. The RLS stays the
  real gate.
- `src/components/scheduling/HourExceptions/HourExceptionsTab.tsx`:
  - Section header "Hour exceptions", subtitle "Days that the restaurant
    closes, opens late, or closes early."
  - Loading: skeleton rows. Error: message with a Retry button. Empty: text
    and the Add button (for managers).
  - List of cards (`rounded-xl border border-border/40`). Each card shows
    the date (`EEE, MMM d, yyyy`), a kind badge, the hours text, and the
    label. Edit and Delete icon buttons with `aria-label`, shown on hover
    and on keyboard focus.
  - "Upcoming" shows dates on or after the restaurant today
    (`toBusinessDay(new Date(), tz)`). A "Show past" switch also shows the
    past rows.
- `HourExceptionDialog.tsx`: one dialog at list level (single dialog
  pattern). Fields: Date (`<Input type="date">`), Kind (`Select`: Closed all
  day, Closes early, Opens late), Close time or Open time (the existing
  `TimeInput`, shown per kind), Label (optional, max 80). Submit is disabled
  while the mutation runs. Apple/Notion dialog structure from `CLAUDE.md`.
- `DeleteHourExceptionDialog.tsx`: `AlertDialog` that names the date.
- Grid (desktop): `Scheduling.tsx` calls `useHourExceptions` for the week
  dates and builds a `Map<dayKey, HourException>`. The header passes a new
  `exception` prop to `ScheduleDayHeaderContent`, which shows a small pill
  under the date: `Closed`, `Closes 3:00 PM`, or `Opens 2:00 PM`, with the
  label in a `title` and in an `sr-only` text. Colors: closed uses
  `bg-destructive/10 text-destructive`; the two other kinds use
  `bg-warning/10 text-warning`. The day cells of a closed day get a
  `bg-muted/40` tint.
- Grid (mobile): `DayPickerStrip` shows a small dot for a day with an
  exception, and its `aria-label` adds the text (for example "Thu 25,
  Closed"). The selected day shows the same pill above the employee cards.

## TLA+ check

No `run-tla` trigger matches. The table has one row per day, no cursor, no
cron, no retry, and no multi-step state. The unique index stops two rows for
one day.

## Tests

- pgTAP `supabase/tests/restaurant_hour_exceptions.test.sql`:
  table and CHECK constraints (closed with a time fails, early_close without
  `close_time` fails, unique date fails); RLS for owner (all), manager (all),
  chef (read, no write), staff (no read), user of a different restaurant (no
  read, no write); UPDATE that moves a row to a different restaurant fails;
  helper results for closed, early close (end after and end at close time),
  late open (start before and at open time), no row, a non-UTC zone
  (`America/Los_Angeles`, evening shift whose UTC start is the next UTC day),
  a null timezone, and a different restaurant row (no leak). Dates are
  relative to `current_date` (lesson 2026-04-21 on fixed dates).
- Unit `tests/unit/hourExceptions.test.ts`: `formatWallClock`,
  `describeHourException`, `toHourExceptionPayload`,
  `hourExceptionErrorMessage`.
- Unit `tests/unit/useHourExceptions.test.ts`: query filters and key, no
  fetch without a restaurant, mutations call the right table methods and
  invalidate the key, error toast text.
- E2E `tests/e2e/hour-exceptions.spec.ts`: an owner adds a "Closed" exception
  for a day in the current week, sees the pill in the grid header, edits it
  to "Closes early", deletes it, and the pill goes away.

## Decided trade-offs

- An early close or late open time is a wall clock on `exception_date` only.
  A close time after midnight (for example 01:00 on the next day) is not
  supported. The UI shows times from 00:00 to 23:59.
- A shift belongs to the local day of its start. An overnight shift that
  starts the day before a closed day is not flagged. This matches the grid
  (`src/pages/Scheduling.tsx:943`).
- The app has no normal weekly opening hours. An exception records a change,
  not the full hours. A `late_open` row does not know the normal close time.
- The helper is one indexed lookup per shift. A week preview has tens of
  shifts, so a batch function is not necessary now.

## Out of scope

- Normal weekly opening hours.
- The change to `preview_week_template_apply` (it does not exist yet).
- Exceptions in the employee portal and in the AI scheduler.
