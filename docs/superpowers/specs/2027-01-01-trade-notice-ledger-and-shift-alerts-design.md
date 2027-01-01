# Trade notice ledger and shift alerts

Date: 2027-01-01. Status: approved by the owner (fixes 1 and 2).

## Problem

1. Most of a crew gets shift notices by email only. The app asks for phone
   notices on two pages that staff do not open first. The iPhone text does not
   say that the Home Screen shortcut turns on the alerts.
2. The trade notifier sends the approval notice and does not write the
   notification ledger. The pending list then shows both employees as not told,
   and the next publish tells them again.

## Scope

- Phones use the **Home Screen shortcut** (the installed web app).
- Out of scope: the native mobile app, FCM, and APNs.

## Current behavior

- The request for phone notices shows only on the Clock page
  (`src/pages/EmployeeClock.tsx:385`) and the Requests page
  (`src/pages/EmployeePortal.tsx:408`).
- `shouldShowBanner` already asks again after 30 days
  (`src/hooks/useWebPushSubscription.ts:30-33`).
- `dismiss` writes localStorage and sets no state
  (`src/hooks/useWebPushSubscription.ts:152-154`), so the banner stays until
  another render.
- `isSubscribed` starts as `false` and reads only the browser subscription
  (`src/hooks/useWebPushSubscription.ts:57-71`). The sender filters by user and
  restaurant (`supabase/functions/_shared/webPushHelper.ts:137-138`), so the
  browser state can be wrong for a shared phone.
- A failed subscribe writes only to the console
  (`src/hooks/useWebPushSubscription.ts:123-124`).
- The install banner says "for quick access" on iPhone
  (`src/components/InstallBanner.tsx:101`), and a dismissal hides it for good
  (`src/components/InstallBanner.tsx:32-35`, `src/components/InstallBanner.tsx:77`).
  It shows on every page (`src/App.tsx:393`).
- The trade notifier sends one email per participant and one web push per
  participant (`supabase/functions/send-shift-trade-notification/index.ts:582`,
  `:703`). It has no ledger call.
- `approve_shift_trade` sets `reviewed_at = NOW()` and changes the shift holder
  in one transaction
  (`supabase/migrations/20261220120200_shift_trade_holder_checks.sql:370-383`).
  `schedule_change_logs.changed_at` defaults to `NOW()`
  (`supabase/migrations/20251123000000_schedule_publishing.sql:30`). `NOW()` is
  the transaction time, so the two values are equal for one approval.
- The ledger has a claim function and a mark function, for `service_role` only
  (`supabase/migrations/20261128120400_schedule_notification_claim.sql:219`,
  `:265`). The claim accepts the sources `publish` and `shift_change`
  (`:51`). With a change id, it claims only that change (`:70-82`).
- `deliverClaimed` sends each claimed row and marks it after the provider
  answers (`supabase/functions/_shared/scheduleNotificationDelivery.ts`).

## Fix 1: ask better

### One prompt per phone state

| State | What the user sees |
|---|---|
| iPhone browser tab | The install banner with the steps for alerts |
| Push supported, off | The "Get instant shift updates" banner |
| Push on for another restaurant | No banner. The More page offers a switch to this restaurant |
| Push blocked | No banner. The More page tells how to allow it |
| Push on | No banner. The More page shows the switch on |

An iPhone browser tab has no `PushManager`, so the two banners cannot show at
the same time there.

### Changes

- `src/lib/installState.ts` (new): `isIosDevice()`, `isStandalone()`, and
  `needsIosInstall()`. An iPad that reports "Macintosh" with touch points counts
  as iOS. `needsIosInstall()` is false in the native app.
- `src/lib/promptDismissal.ts` (new): one 30-day rule for both banners. The old
  value `'true'` of the install banner is not a date, so the app asks those
  users again. This is intended.
- `src/components/IosInstallSteps.tsx` (new): the 3 steps, used by the install
  banner and the More page.
  1. Tap Share.
  2. Tap "Add to Home Screen".
  3. Open EasyShiftHQ from the Home Screen, sign in, and turn on shift alerts.
- `InstallBanner`: on iOS **and on `/employee` pages only**, the title is "Turn on shift alerts" and the body is
  `IosInstallSteps`. Other pages keep the current text. The close button gets an `aria-label`.
- `EnableNotificationsBanner` also shows on `EmployeeSchedule` and
  `AvailableShiftsPage`, below the page header.
- `ShiftAlertsSetting` (new), on the More page: a switch, with a state for each
  row of the table, a skeleton during the check, and "not supported".
- `useWebPushSubscription`:
  - `isChecking` is true until the first check ends. The banner waits for it.
  - `isSubscribed` is true only when the browser has a subscription **and** the
    database has the row for this user, endpoint, and restaurant. RLS lets a
    user read their own rows
    (`supabase/migrations/20260412220000_create_web_push_subscriptions.sql:20-23`).
    If the read fails, the hook keeps the last state, or uses the browser state
    when it has no last state.
  - One browser endpoint has one row per user, so a phone gets alerts for one
    restaurant at a time
    (`supabase/migrations/20260412220000_create_web_push_subscriptions.sql:10`).
    `otherRestaurant` is true when the row is for another restaurant.
  - React Query holds the check (`staleTime` 30 seconds), so a page change does
    not read the row again. The check runs again when the page becomes visible.
  - After 5 seconds without an answer, the state counts as off. A late answer
    replaces it.
  - A failed save keeps a subscription that existed before, because it can carry
    the alerts of another restaurant.
  - `dismiss` sets state.
  - `error` holds a message for a failed subscribe or unsubscribe. The banner
    and the switch show it with `role="alert"`.

The dismissal stays in localStorage. It is a UI choice for one device and not
cached data, so the "No Manual Caching" rule does not apply.

### Decided trade-offs

- An Android tab can show the install banner and the alerts banner together. The
  two actions are different, and both help.
- Sign-out does not delete the subscription row. This is the current behavior.
  A new user of the phone sees "off". Until that user turns on alerts, the phone
  still shows the alerts of the previous user. When the new user turns on
  alerts, the hook ends the old subscription first.

## Fix 2: record trade notices

For `approved` only. The other actions do not change a shift, so they have no
change row.

1. Keep all current gates: the trade read under RLS, then the membership check.
2. Find the change row: same restaurant, `shift_id = offered_shift_id`,
   `changed_at = reviewed_at`, `change_type = 'updated'`, `tracked`.
   The change must also move the shift from the offerer to the accepter. The
   INSERT policy lets an employee write a trade row with any status
   (`supabase/migrations/20260105000000_fix_shift_trades_rls.sql:8-24`), so a
   forged row must not claim the notice of another employee. One case stays:
   the offerer forges a trade for a real move between the same two employees.
   A stricter INSERT policy stops it, and also stops a false approval email
   on the direct path. That is a separate migration.
   Use the `reviewed_at` string as the API returns it: a JavaScript `Date` drops
   the microseconds. First, answer 409 when the trade is not approved.
3. No row (the shift is a draft): use the current send path. A draft has no ledger row, and the next publish tells the accepter.
4. Row found: claim it with source `shift_change` and the change id. Then call
   `deliverClaimed` with the **trade** email and push text, and the row id as
   the Idempotency-Key and the push tag.
   A row that a publish claimed first can hold more changes than this trade.
   For that row, send the schedule text, so that no change is lost.
5. The claim is empty: another run has the change or finished it. Send nothing.
6. A send that fails leaves the row `failed`. The pending list shows it, and the
   next publish of that week sends it. The limits of the claim stay: 5 attempts
   for a rejected send, and 60 minutes for a send with no answer. After that, the
   list shows `gave_up` or `in_doubt`, and a manager must tell the employee.
7. After a send, stamp `notified_at`, as `notify-shift-changed` does.

### Decisions

- **No migration.** `shift_change` is true for a trade: the shift changed. A new
  source value needs a CHECK change and a new claim function for no gain.
- **Channel settings.** The trade notice has its own email and push settings. If
  both are off, do not claim: the publish notice still tells the employees. If
  one is off and the other cannot reach an employee, mark the row `deferred`
  and not `skipped`, so the next publish can reach that employee.
- **Lookup or claim error.** Log it and use the current send path. A second
  notice at the next publish is better than no notice now. If the claim
  committed and its answer was lost, the row stays `claimed`, then `in_doubt`.
- **Load error after the claim.** `deliverClaimed` gives the rows back and
  throws. The function answers 500, and the rows stay on the pending list.
- **Retry with another text.** The next publish sends the schedule text with the
  same key. If the first email did not arrive, the new text goes out. If it
  arrived, Resend answers 409, which maps to `uncertain`, and no second email
  goes out.
- **FCM.** The ledger path does not call FCM. The other ledger notifiers do not
  call it either (`supabase/functions/_shared/scheduleNotificationSenders.ts`).
- **Response.** The shape stays `{success, email_sent, email_failed}`. The MCP
  tools read it (`supabase/functions/_shared/mcpTradeNotices.ts:58-64`).

### Files

- `supabase/functions/_shared/tradeApprovalNotice.ts` (new): the lookup, the
  claim, and the delivery, with injected senders. Vitest covers it.
- `send-shift-trade-notification/index.ts`: call it for `approved`.
  It starts from `makeDeliverDeps` and replaces the two senders and the mark.

## TLA+

The trade notifier is one more `Worker` of
`specs/tla/publish-notifications/PublishNotifications.tla`. It uses the same
claim and mark functions, so the model does not change. TLC result on
2027-01-01: `10/10 configs matched their EXPECT` (main config: pass, 68225
distinct states). The model covers the claim and the mark. It does not cover the
direct send after a lookup error, `deferred` for one disabled channel, or two
texts for one key.

## Tests

- Vitest: both libs, the hook, both banners, the setting, both pages, and
  `tradeApprovalNotice`.
- pgTAP: `approve_shift_trade` gives `changed_at = reviewed_at`. A claim with the
  change id gives two rows. A later publish claims only the `failed` row.
- Playwright: Schedule, Marketplace, and More show the request; an iPhone user
  agent shows the steps; "Not now" hides the banner.
