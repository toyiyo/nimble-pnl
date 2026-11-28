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
  `business_hours`, `operating_hours`, `hours_of_operation` finds no table.
  The week-template design says the same
  (`docs/superpowers/specs/2026-11-28-mcp-week-template-tools-design.md`
  on branch `claude/zen-ramanujan-yv5jhi`, section "Current behavior").
- The week-template preview function `preview_week_template_apply` exists
  only in that design doc. The branch has no migration yet
  (`git diff --stat origin/main...origin/claude/zen-ramanujan-yv5jhi` shows
  only the doc and TLA+ files). That design gates the preview on
  `edit:scheduling` (same doc, section "SQL", item 3).
- `user_has_capability(p_restaurant_id, p_capability)` is the capability check.
  The latest version is
  `supabase/migrations/20260806140000_legacy_role_sensitive_flags.sql:27`.
  `view:scheduling` maps to area `scheduling` level `view`, and
  `edit:scheduling` maps to level `manage` (same file, `:239` and `:240`).
  The legacy CASE for a membership with no `role_id` is at `:129` and `:130`.
- RLS policies on `shift_trades` use
  `user_has_capability(shift_trades.restaurant_id, 'edit:scheduling')`
  (`supabase/migrations/20260821120000_trade_approval_area_grant.sql:278`).
- No table uses `FORCE ROW LEVEL SECURITY`
  (`supabase/migrations/20260908230000_invitee_pending_invitations.sql:29`).
  A SECURITY DEFINER function that runs as the table owner skips RLS.
- `restaurants.timezone` is nullable. The client maps null, empty, and
  invalid zones to `America/Chicago` with `safeTz`
  (`supabase/functions/_shared/labor/restaurantClock.ts:30`, `:93`; comment at
  `src/pages/Scheduling.tsx:260`).
- SQL `timestamp AT TIME ZONE tz` and the shared `parseWallClock` resolve a
  DST gap and a DST repeat the same way
  (`supabase/functions/_shared/labor/restaurantClock.ts:380`).
- The grid puts a shift on the restaurant-local day of its start instant:
  `toBusinessDay(shift.start_time, restaurantTimezone) === dayKey`
  (`src/pages/Scheduling.tsx:943`, helper at
  `supabase/functions/_shared/labor/restaurantClock.ts:165`).
- The page reads the restaurant today from `useRestaurantClock()`
  (`src/pages/Scheduling.tsx:274`, hook at `src/hooks/useRestaurantClock.ts:35`).
- The desktop grid header renders `ScheduleDayHeaderContent` per day, with an
  optional `footer` slot (`src/pages/Scheduling.tsx:1415` and `:1418`,
  prop at `src/pages/SchedulingDayHeaderContent.tsx:20`, component at `:31`).
  In selection mode, the header is a `<button>` with an explicit
  `aria-label` (`src/pages/Scheduling.tsx:1413`).
- The mobile view has a day picker strip, `DayPickerStrip`
  (`src/components/scheduling/WeekScheduleMobile.tsx:43`). It shows a small
  `bg-primary` dot for today (`:65`). It uses the browser `isDateToday`
  (`:48`).
- The page tabs come from `SCHEDULING_TABS`
  (`src/lib/schedulingUrlParams.ts:4`). The page reads
  `hasCapability('edit:scheduling')` into `canManageSchedule`
  (`src/pages/Scheduling.tsx:252`). The `TabsList` has no wrap and no
  scroll (`src/components/ui/tabs.tsx:15`, `src/pages/Scheduling.tsx:986`).
  Below `sm`, each trigger shows only its icon (`src/pages/Scheduling.tsx:992`).
- `tests/unit/schedulingUrlParams.test.ts:24` asserts the 6 tabs.
  `tests/unit/scheduling-trades-gate.test.tsx` mocks each hook that
  `Scheduling.tsx` calls.
- `update_updated_at_column()` is defined at
  `supabase/migrations/20251115165031_3275bc7c-bc33-4b20-b42c-fd1a9c022d07.sql:348`.
- Hooks use React Query with a short `staleTime`
  (`src/hooks/useShifts.tsx:106`).
- `TimeInput` is a native `<Input type="time">` with a plain label
  (`src/components/scheduling/TimeInput.tsx:13`).
- `parseDateOnly` and `formatDateOnly` read a `YYYY-MM-DD` value as a local
  calendar day (`supabase/functions/_shared/labor/dateOnly.ts:44`, `:100`,
  re-exported by `src/lib/dateOnly.ts:3`).
- Only `--warning-strong` and `--destructive-strong` pass WCAG AA as text
  (`src/index.css:38` to `:44`).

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
     on `exception_date`). CHECK both `< '24:00'`.
   - `label text NULL`. CHECK `label IS NULL OR (btrim(label) <> '' AND
     char_length(label) <= 80)`.
   - `created_by uuid NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON
     DELETE SET NULL`
   - `created_at`, `updated_at timestamptz NOT NULL DEFAULT now()`
   - `UNIQUE (restaurant_id, exception_date)`. This unique index also serves
     the range query and the FK cascade.
   - Shape CHECK:
     `(kind = 'closed' AND open_time IS NULL AND close_time IS NULL) OR
      (kind = 'early_close' AND open_time IS NULL AND close_time IS NOT NULL) OR
      (kind = 'late_open' AND open_time IS NOT NULL AND close_time IS NULL)`.
   - Trigger `update_updated_at_column()` BEFORE UPDATE.
2. Grants and RLS:
   - `REVOKE ALL ON restaurant_hour_exceptions FROM PUBLIC, anon`.
   - `GRANT SELECT, INSERT, DELETE` to `authenticated`.
     `GRANT UPDATE (exception_date, kind, open_time, close_time, label)` to
     `authenticated`. A client cannot change `restaurant_id`, `created_by`,
     `id`, or the timestamps, so a row cannot move to a different restaurant.
   - RLS on. Four policies, each `TO authenticated`:
     - SELECT: `user_has_capability(restaurant_id, 'view:scheduling')`.
     - INSERT WITH CHECK: `user_has_capability(restaurant_id,
       'edit:scheduling') AND created_by IS NOT DISTINCT FROM auth.uid()`.
     - UPDATE USING and WITH CHECK, DELETE USING:
       `user_has_capability(restaurant_id, 'edit:scheduling')`.
3. Helper `hour_exception_shift_flag(p_restaurant_id uuid, p_start
   timestamptz, p_end timestamptz) RETURNS text`. `STABLE`,
   `SECURITY INVOKER`, `SET search_path = public`.
   - Input: `NULL` input or `p_end <= p_start` returns `NULL`.
   - Timezone: `COALESCE(NULLIF(r.timezone, ''), 'America/Chicago')`. An
     invalid zone is caught with `EXCEPTION WHEN invalid_parameter_value`.
     The handler sets the zone to `America/Chicago` and casts again. This
     matches `safeTz`, so the helper and the grid put a shift on the same day.
   - Day: `(p_start AT TIME ZONE tz)::date`, the same rule as the grid
     (`toBusinessDay` on the start instant).
   - Result:
     - `'closed'` when the day has a `closed` row.
     - `'after_early_close'` when the row is `early_close` and
       `p_end > (exception_date + close_time) AT TIME ZONE tz`. A shift that
       starts after the close time also gets this flag.
     - `'before_late_open'` when the row is `late_open` and
       `p_start < (exception_date + open_time) AT TIME ZONE tz`.
     - `NULL` in all other cases (no row, or the shift fits the hours).
   - DST: a wall clock in a DST gap or repeat resolves with `AT TIME ZONE`,
     the same as `parseWallClock` (`restaurantClock.ts:380`). A pgTAP case
     pins one transition date.
   - Authorization: an `authenticated` caller with no `view:scheduling` sees
     no rows through RLS, so the result is `NULL`. **A SECURITY DEFINER caller
     skips RLS** (no `FORCE ROW LEVEL SECURITY`). Such a caller must check
     `user_has_capability(p_restaurant_id, ...)` before it calls the helper.
     The future week-template preview checks `edit:scheduling` first, so it
     is safe. The migration puts this rule in the function `COMMENT`.
   - `REVOKE ALL ... FROM PUBLIC, anon`. `GRANT EXECUTE` to `authenticated`.
4. Follow-up note for the week-template branch: the preview adds
   `hour_exception_shift_flag(...)` for each `add` and each `change` row,
   puts non-null values in `flags[]`, and changes `holiday_hours` to
   `"tracked"`. This PR does not change that branch.
5. After the migration, regenerate `src/integrations/supabase/types.ts`
   (`/sync-types`), or add the table type by hand if the local generator
   cannot run.

### Hooks and utils

- `src/lib/hourExceptions.ts` (pure):
  - Type `HourException` and `HourExceptionKind`.
  - `formatWallClock('15:00:00') -> '3:00 PM'`. No timezone math: the value
    is already restaurant-local.
  - `toTimeInputValue('15:00:00') -> '15:00'` for the native time input.
  - `describeHourException(ex) -> 'Closed' | 'Closes 3:00 PM' |
    'Opens 2:00 PM'`.
  - `validateHourExceptionForm(form) -> { date?, time?, label? }` errors:
    date required; time required for `early_close` and `late_open`; label
    max 80.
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
    `refetchOnWindowFocus: true`. Explicit column list. Order by
    `exception_date`.
  - `useHourExceptionMutations(restaurantId)`: `create`, `update`, `remove`.
    Each one invalidates `['hour-exceptions', restaurantId]` and shows a
    toast. The create sends no `created_by` (the default sets it).

### UI

One name everywhere: **"Hours"**. Icon: `Store` (Availability uses
`CalendarClock`, Time-Off uses `CalendarX`).

- New tab `hours`, appended after `templates` in `SCHEDULING_TABS`. Change
  the comment "The six tabs" to "The seven tabs". The trigger has
  `aria-label="Hours"`, because below `sm` it shows only the icon. The tab is
  not in `gatedTab`: all users who see the Scheduling page see it. Add, edit,
  and delete controls show only when `canManageSchedule` is true. The RLS
  stays the real gate.
- `TabsList` gets `max-w-full overflow-x-auto`, so 7 icon triggers do not
  overflow at 375px.
- `src/components/scheduling/HourExceptions/HourExceptionsTab.tsx`:
  - Header: title "Hours" (`text-[17px] font-semibold text-foreground`),
    subtitle "Days that the restaurant closes, opens late, or closes early."
    (`text-[13px] text-muted-foreground`). Add button (primary style) for
    managers.
  - Loading: skeleton rows. Error: message with a Retry button. Empty: text
    and the Add button (for managers).
  - List of cards (`group rounded-xl border border-border/40 bg-background
    hover:border-border transition-colors p-4`). Each card shows the date
    with `formatDateOnly(exception_date, 'EEE, MMM d, yyyy')`, a kind badge
    (`text-[11px] px-1.5 py-0.5 rounded-md`), the hours text, and the label.
  - Edit and Delete icon buttons with `aria-label` ("Edit Thu, Dec 25"). They
    show always below `sm`. Above `sm` they use `sm:opacity-0
    sm:group-hover:opacity-100 focus-within:opacity-100`.
  - "Upcoming" shows dates on or after `useRestaurantClock().today`. A
    "Show past" `Switch` (with `<Label htmlFor>`,
    `data-[state=checked]:bg-foreground`) also shows the past rows.
- `HourExceptionDialog.tsx`: one dialog at list level (single dialog
  pattern). Apple/Notion dialog structure from `CLAUDE.md`.
  - Fields: Date (`<Input type="date">`, default = restaurant today), Kind
    (`Select`: Closed all day, Closes early, Opens late), Close time or Open
    time (native `<Input type="time">` with the CLAUDE.md label and input
    classes, value from `toTimeInputValue`), Label (optional, max 80).
  - `validateHourExceptionForm` errors show under each field
    (`aria-describedby`, `aria-invalid`). Submit is disabled while the form
    is not valid and while the mutation runs. The dialog closes only on
    success.
- `DeleteHourExceptionDialog.tsx`: `AlertDialog` that names the date. The
  confirm button is disabled while the delete runs. The dialog closes only on
  success. After the delete, focus moves to the Add button (or the tab
  heading for a user with no edit access).
- Grid (desktop): `Scheduling.tsx` calls `useHourExceptions` for the week
  dates and builds a `Map<dayKey, HourException>`.
  - `ScheduleDayHeaderContent` gets a new `exception` prop. It shows a pill
    under the date: `Closed`, `Closes 3:00 PM`, or `Opens 2:00 PM`. Colors:
    closed uses `bg-destructive/10 text-destructive-strong`; the two other
    kinds use `bg-warning/10 text-warning-strong`.
  - The label shows in a `Tooltip` on the pill. The pill is focusable
    (`tabIndex=0`) only when the header is not a button. In selection mode,
    the exception text and label go into the button `aria-label` (for
    example "Select all shifts for Thursday, December 25. Closed,
    Christmas.").
  - The day cells of a closed day that is not today get a `bg-muted/40`
    tint. The today tint wins on the today column.
  - The exceptions query shows nothing while it loads. On error, a small
    muted inline notice above the grid says "Hours did not load."
- Grid (mobile): `WeekScheduleMobile` gets two new props:
  `exceptionsByDay` and `restaurantToday`. The today dot uses
  `restaurantToday`, not `isDateToday`. A day with an exception shows a short
  bar under the date (`h-0.5 w-3 rounded-full`, destructive-strong or
  warning-strong), so it differs from the round today dot by shape. The
  `aria-label` adds the text (for example "Thu 25, Closed"). The selected day
  shows the same pill and label above the employee cards.

## TLA+ check

No `run-tla` trigger matches. The table has one row per day, no cursor, no
cron, no retry, and no multi-step state. The unique index stops two rows for
one day.

## Tests

- pgTAP `supabase/tests/restaurant_hour_exceptions.test.sql`. Dates are
  relative to `current_date` (lesson 2026-04-21).
  - Constraints: closed with a time fails; early_close without
    `close_time` fails; early_close with `open_time` fails; late_open without
    `open_time` fails; `24:00` fails; a blank label fails; an 81-character
    label fails; a second row for the same date fails.
  - RLS, legacy role path: owner (all), manager (all),
    `collaborator_operations_manager` (write), chef (read, no write), staff
    (no read), kiosk (no read), anon (no read), user of a different
    restaurant (no read, no write).
  - RLS, `role_id` path: a custom role with scheduling `manage` writes; a
    custom role with scheduling `view` reads but does not write.
  - An UPDATE of `restaurant_id` fails for an owner of both restaurants
    (column grant). An INSERT with a different `created_by` fails.
  - Helper: closed; early close with end after, end at, and start after the
    close time; late open with start before and at the open time; no row;
    `p_end <= p_start`; `America/Los_Angeles` evening shift whose UTC start
    is the next UTC day; a null zone; an invalid zone (`Not/AZone`, falls
    back to `America/Chicago`); a DST transition date; a row of a different
    restaurant (no leak); a staff caller (`NULL`).
- Unit `tests/unit/hourExceptions.test.ts`: `formatWallClock`,
  `toTimeInputValue`, `describeHourException`, `validateHourExceptionForm`,
  `toHourExceptionPayload`, `hourExceptionErrorMessage`.
- Unit `tests/unit/useHourExceptions.test.ts`: query filters and key, no
  fetch without a restaurant, mutations call the right table methods and
  invalidate the key, error toast text.
- Existing tests to change:
  - `tests/unit/schedulingUrlParams.test.ts:24`: 7 tabs.
  - `tests/unit/scheduling-trades-gate.test.tsx`: add
    `vi.mock('@/hooks/useHourExceptions')` and a mock for the tab component.
  - Tests for `ScheduleDayHeaderContent` and `WeekScheduleMobile`, if they
    exist: cover the new props.
- E2E `tests/e2e/hour-exceptions.spec.ts`: an owner opens `?tab=hours`, adds
  a "Closed" exception for a day in the current week, sees the pill in the
  grid header, edits it to "Closes early", deletes it, and the pill goes
  away. One check at 390px width for the tab bar and the mobile bar.

## Decided trade-offs

- An early close or late open time is a wall clock on `exception_date` only.
  A close time after midnight (for example 01:00 on the next day) is not
  supported. The CHECK limits times to below `24:00`.
- A shift belongs to the local day of its start. An overnight shift that
  starts the day before a closed day is not flagged. This matches the grid
  (`src/pages/Scheduling.tsx:943`).
- The app has no normal weekly opening hours. An exception records a change,
  not the full hours. A `late_open` row does not know the normal close time.
- The helper is one indexed lookup per shift. A week preview has tens of
  shifts, so a batch function is not necessary now.
- The tab, not the toolbar, holds the list. The tab bar scrolls on a narrow
  screen.

## Out of scope

- Normal weekly opening hours.
- The change to `preview_week_template_apply` (it does not exist yet).
- Exceptions in the employee portal and in the AI scheduler.
