# Claude integration (MCP connector)

EasyShiftHQ connects to Claude as a **custom connector**. The connector is a
remote MCP server. After a user connects it, Claude can answer questions with
live restaurant data: sales, P&L, labor, inventory, recipes, banking, and
schedules.

Design: `docs/superpowers/specs/2026-09-26-claude-mcp-connector-design.md`

## How it works

```text
Claude ──(1) POST /functions/v1/mcp, no token──────────▶ mcp edge function
       ◀─(2) 401 + WWW-Authenticate: resource_metadata ──
       ──(3) GET .../mcp/.well-known/oauth-protected-resource
       ──(4) OAuth 2.1 + dynamic client registration ──▶ Supabase Auth
                     Supabase Auth ──▶ app /oauth/consent (user signs in, allows)
       ◀─(5) access token (Supabase user JWT) ───────────
       ──(6) tools/call + Bearer token ─────────────────▶ mcp ──▶ ai-execute-tool
                                                          (RLS + role gates)
```

| Part | File |
|------|------|
| MCP protocol and tool catalog | `supabase/functions/_shared/mcpHandler.ts` |
| Edge function entry | `supabase/functions/mcp/index.ts` |
| Tool logic and permission gates (not changed) | `supabase/functions/ai-execute-tool/index.ts` |
| Consent page | `src/pages/OAuthConsent.tsx` |
| Setup page for the user | `src/pages/ConnectAi.tsx`, `src/lib/connectorGuide.ts` |
| Consent REST client | `src/lib/oauthConsentApi.ts` |
| Return path after sign-in | `src/lib/oauthReturnPath.ts` |
| Local OAuth server config | `supabase/config.toml` (`[auth.oauth_server]`) |

## Who can use it

- Owners, managers, chefs, and collaborators can connect.
- Staff and kiosk memberships are refused.
- `collaborator_tax_preparer` can connect, but `canUseTool` refuses each data
  tool. The page **Use Claude or ChatGPT** is not in the menu of this role.
- Each tool has a role or capability gate in `ai-execute-tool`. For example, bank transactions need a manager or owner role.

## Tools

| Tool | Access | Notes |
|------|--------|-------|
| `list_restaurants` | read | Call it first. It gives the `restaurant_id` values. |
| `get_kpis`, `get_sales_summary`, `get_daily_sales_totals` | read | Revenue, COGS, labor, prime cost. All three read the orders and the order lines from the SQL function `get_daily_sales_totals` (`_shared/dailySales.ts`). See "Order count" below. |
| `get_inventory_status`, `get_inventory_transactions` | read | |
| `get_recipe_analytics` | read | |
| `get_labor_costs`, `get_schedule_overview`, `get_hourly_sales` | read | Need `view:scheduling` or `view:payroll`. `get_hourly_sales` gives sales by time of day, with a staff count recommendation per hour. The `employee_breakdown` of `get_labor_costs` leaves out an inactive employee with 0 hours and 0 cost. Set `include_inactive: true` to keep all rows. |
| `get_availability` | read | Needs `view:scheduling` or `view:payroll`. Gives recurring availability and exceptions from today, in restaurant local time, with the time zone and the raw `stored` value. `display_mismatch: true` marks an exception that the app screen shows at a different time (see the follow-up issue in `docs/superpowers/plans/2026-11-28-mcp-availability-followup-issue.md`). |
| `update_availability`, `add_availability_exception` | **write** | Need `edit:scheduling`. Marked destructive. A call without `confirmed: true` is a preview: it shows the change, the stored value, and the shifts that conflict in the next 28 days. The confirm call must send the `preview_token` from the preview. A changed row since the preview gives `STALE_PREVIEW`. `add_availability_exception` refuses a window that does not read back on a time change day. |
| `get_financial_intelligence`, `get_bank_transactions`, `get_financial_statement`, `generate_report` | read | Manager or owner. |
| `get_payroll_summary`, `get_time_punches`, `get_tip_summary` | read | Manager or owner. |
| `get_pending_outflows`, `get_operating_costs`, `get_monthly_trends`, `get_expense_health`, `get_break_even_progress` | read | Manager or owner. |
| `list_categories` | read | Manager or owner. The chart of accounts: id, account code, name, and type. |
| `batch_categorize_transactions`, `batch_categorize_pos_sales`, `create_categorization_rule` | **write** | Manager or owner. Two steps: the confirm needs the `preview_token` of the preview. The server refuses a different set, a different category, or a row that changed (`STALE_PREVIEW`). Marked destructive, so Claude asks before it calls them. `category_id` takes the category id, the account code (such as `4000`), or the exact account name when only one active account has it. An inactive category is refused. |
| `get_week_change_log`, `get_pending_notifications` | read | Manager or owner, with `view:scheduling`. The change log lists at most 300 changes; a longer week adds `data_limits`, so check it before you treat the list as complete. Each change to a week, who made it (a user name, or "System" for an automatic change), when, and who got a notification. The log does not record if a change came from the app or from Claude. Times are restaurant-local, with a `tz` field. Pending lists the (change, employee) pairs with no sent notification: `pending`, `sending`, `retrying`, `failed`, `gave_up`, or `in_doubt`. It leaves out sent pairs and final `skipped` pairs, including an employee with no email address and no app device. So an empty list does not prove that everybody got a message: the publish result names the no-channel employees. |
| `publish_week` | **write** | Manager or owner. `preview: true` lists the notification candidates and the shifts for each. The preview does not check channels: the send skips an employee with no email address and no app device, and the result names them. `confirmed: true` calls `publish_schedule`. It calls `notify-schedule-published`, the same path as the UI, only when `notify` is true. With `notify: false`, no notifier runs and the changes stay pending. It notifies only employees with a change that has no notification yet. A second publish sends nothing when no eligible notification remains; it can send the changes that a quiet publish left pending, or retry a failed send. Design: `docs/superpowers/specs/2026-11-28-mcp-publish-notifications-design.md`. |
| `update_shift`, `delete_shift`, `create_shift` | **write** | Need `edit:scheduling` (else 403). Two steps: see "Shift write tools" below. `notify` is required. Only a published shift sends a notification. |
| `simulate_schedule_change` | read | Needs `edit:scheduling`. Applies up to 20 changes in memory and gives the conflicts and the labor change. Writes nothing and gives no `preview_token`. |
| `get_time_punches` | read | Manager or owner. `include_open: true` adds `open_shifts`: the employees who are clocked in now (a clock-in inside the period, at most 16 h old), with the hours so far. `include_punches: true` adds `punches`: each raw punch with its `punch_id`, also break punches and a double clock-in. Each row has a `tz` field. |
| `list_week_templates`, `get_week_template` | read | Need `view:scheduling`. See "Web-only tools" below. |
| `update_week_template`, `apply_week_template` | **write** | Need `edit:scheduling`. Two steps. |
| `list_employees` | read | Owner or manager. Pay fields need `view:pay_rates`; else they are hidden and `pay_hidden` is `true`. |
| `update_employee`, `set_employee_status` | **write** | Owner or manager. Two steps. A pay change needs `view:pay_rates`. |
| `create_time_punch`, `update_time_punch`, `delete_time_punch` | **write** | Owner or manager. Two steps. A `reason` is required. Each write adds a row to `time_punch_audit_log`. |
| `swap_shifts`, `batch_update_shifts` | **write** | Need `edit:scheduling`. Two steps. One atomic write. A batch holds at most 50 changes. A change of employee cancels the open trades of the shift. `batch_update_shifts` sends the `withdrawn` notices, at most 5 at the same time. |
| `list_shift_trades` | read | Needs `view:scheduling`. Each trade has `cancel_reason` and the newest 3 `pickup_refusals`. |
| `approve_shift_trade`, `decline_shift_trade` | **write** | Need `edit:scheduling`. Two steps. The employees get the same notification as in the app. |
| `cancel_shift_trade` | **write** | Needs `edit:scheduling`. Two steps. Only an open trade. The shift stays with the holder. The offerer gets a `withdrawn` notification. |
| `set_tip_pool_participants`, `allocate_tips`, `reopen_tip_split` | **write** | Need `edit:tips`. Two steps. See "Tip tools" below. |
| `list_journal_entries` | read | Needs `view:transactions`. Lists the entries with their lines, newest first. |
| `create_journal_entry` | **write** | Needs `edit:transactions`. Two steps. The preview runs the checks of the ledger and posts nothing. A repeated confirm with the same `preview_token` posts one entry. |
| `get_attendance_exceptions`, `get_coverage_gaps` | read | Owner or manager. See "Attendance reports" below. |

Every tool except `list_restaurants` requires `restaurant_id`. The schema lists
it in `required`. A call without it fails, also for a user with one restaurant.
No call falls back to a restaurant that the caller did not name.

### Sales access

A role gets sales from the connector only when it sees sales in the app: with
`view:pos_sales` (POS Sales) or `view:financial_statements` (Profit & Loss).
The check is `hasSalesViewCapability` in `tools-registry.ts`. It asks
`user_has_capability`, so a custom role follows its own areas.

- `get_sales_summary`, `get_daily_sales_totals`, and `get_hourly_sales` are refused (`SALES_ONLY_TOOLS`).
- `get_kpis` leaves out the revenue, the profit, and each percent. `get_recipe_analytics` leaves out the sales total and the quantity, and rounds the price to cents. `get_inventory_transactions` does not name the sale or the order in a stock use row. Each adds `sales_hidden` (`_shared/salesHidden.ts`).
- Add a new tool that gives only sales to `SALES_ONLY_TOOLS`.

### Order count

- `order_count` is the number of distinct (`pos_system`, `external_order_id`) pairs of each day. The Sales Trends panel uses the same rule.
- `line_item_count` is the number of lines on these orders. A sale that a user split into categories is one line. A line with a quantity of 3 is one line. `get_item_sales` gives quantities.
- `average_order_value` is net sales divided by `order_count`. Net sales leaves out the sales in a liability category, such as gift cards. `order_count` includes these orders.
- A typed sale, or a file with no order column, has a new order id for each line. Each of these lines counts as one order. A Focus daily report has one order id for each day, so it counts as one order.
- A Focus "Register correction" row is a sale row of its order. It adds one line and no order.

### Scheduling read fields

These fields are on the shift rows of `get_schedule_overview`
(`shifts_by_date`), `get_scheduling_context` (`conflicts`), and
`get_time_punches` (`shifts`). The UTC `start_time` and `end_time` stay.

- `start_time_local`, `end_time_local`: the wall clock in the restaurant zone,
  with the offset of that instant, for example `2026-12-05T17:00:00-06:00`.
- `tz`: the IANA zone, for example `America/Chicago`.
- `position_mismatch` (not on `get_time_punches`): `true` when the shift
  position and the employee position are both set and differ. Case and outer
  spaces do not count. On a mismatch the row also has `shift_position` and
  `employee_position`.

`get_scheduling_context` also gives these values:

- `coverage.open_spots[].assigned` counts distinct employees per template and
  local date. It uses the planner grid rule
  (`supabase/functions/_shared/templateShiftMatch.ts`). A shift with
  `shift_template_id` counts for that template. A shift without it (for
  example from "apply week template" or "copy week") counts for the active
  template with the same local start and end time, shift position, day of
  week, and a compatible area. `tests/unit/coverageParity.test.ts` keeps the
  MCP and the grid the same.
- `roster[].weekly_hours[]`: `week_start` (Monday, restaurant zone),
  `scheduled_hours`, `partial_week`, and `over_max_weekly_hours`. The last one
  is `null` on a partial week. When the result is too large, these lists go
  before `coverage`.

### Shift write tools (preview and confirm)

These four tools change shifts:

1. Call the tool with `preview: true`. The result shows the change, the
   conflicts, the labor change, and the people to notify. It gives a
   `preview_token` and writes nothing.
2. Show the preview to the user and get a clear yes.
3. Call the tool again with `confirmed: true`, the `preview_token`, and the
   same arguments. The tool writes the change.

The token binds the arguments and the shift as it was at the preview.

- A confirm with no token gives `PREVIEW_REQUIRED`.
- A confirm with different arguments gives `PREVIEW_MISMATCH`.
- A shift that changed after the preview gives `STALE_PREVIEW`. Nothing is
  written. Show a new preview to the user.
- Other errors: `INVALID_ARGUMENTS`, `SHIFT_NOT_FOUND`, `EMPLOYEE_NOT_FOUND`,
  `DUPLICATE_SHIFT`, and `SERIES_PARENT` (delete of a recurring series parent).

The server instructions in `mcpHandler.ts` tell Claude to send the
`preview_token` and to preview again on `STALE_PREVIEW`.

### Web-only tools

These tools do the work of web pages that the connector did not have. They
are in groups. Each group is a pure
module in `supabase/functions/_shared/`. The router is `mcpWebTools.ts`, and
the definitions and gates are in `mcpWebToolDefs.ts`. Design:
`docs/superpowers/specs/2026-12-06-mcp-web-only-tools-design.md`.

Each write tool uses the two steps of the shift write tools: `preview: true`
gives a `preview_token`, and `confirmed: true` with the same token and
arguments writes. A row that changed after the preview gives `STALE_PREVIEW`.
A token is valid for 15 minutes.

The gates:

- A scheduling write needs `edit:scheduling`, as the web page does.
- An employee tool, a time punch write, and an attendance report need the
  owner or manager role. This is the RLS of the employee history write and of
  the time punch UPDATE and DELETE. It is narrower than the web page: an
  `operations_manager` can open the Employees page but cannot use these
  connector tools.
- A pay field needs `view:pay_rates` to read and to change.
- A tip write needs `edit:tips`.

A write of more than one row is one transaction in a new SQL function:

| Function | Tool | Security |
|----------|------|----------|
| `mcp_update_employee` | `update_employee` | SECURITY INVOKER, role check |
| `mcp_create_time_punch`, `mcp_update_time_punch`, `mcp_delete_time_punch` | time punch tools | SECURITY DEFINER, restaurant and role check |
| `mcp_swap_shifts`, `mcp_batch_update_shifts` | `swap_shifts`, `batch_update_shifts` | SECURITY INVOKER, `edit:scheduling` check |
| `mcp_save_tip_split` | `allocate_tips` | SECURITY INVOKER, `edit:tips` check |

Each SQL function gives `PT409` on a stale row. The tool changes it to
`STALE_PREVIEW`.

### Week template tools

`apply_week_template` uses the shared week template planner. The app uses
the same planner. Design:
`docs/superpowers/specs/2026-11-28-mcp-week-template-tools-design.md`.

- Pure planner: `planWeek` in `supabase/functions/_shared/weekTemplatePlan.ts`.
- Loader: `loadWeekPlanInput` in the same file.
- Executor: the SQL function `apply_week_template_plan` (SECURITY INVOKER,
  `edit:scheduling` check). It writes one `schedule_template_applications`
  row for each apply.

The arguments of `apply_week_template`:

| Argument | Values | Default | Rule |
|----------|--------|---------|------|
| `mode` | `replace`, `fill_gaps`, `merge` | `replace` | `replace` makes the week match the template. `fill_gaps` adds a template shift only when no live shift of the employee overlaps it. A shift at another time on the same day does not block the insert. `merge` is an alias of `fill_gaps`. The preview shows `fill_gaps`. |
| `time_off` | `skip`, `trade` | `skip` | `skip` leaves out a day with approved time off. `trade` adds the shift and posts it for trade. |

The planner does not change a locked shift, a shift with a time punch, or a
shift in an open trade. It skips these entries:
`employee_inactive`, `locked`, `has_punch`, `in_trade`,
`overlaps_existing_shift`, `time_off`, `dst_no_length`.

The preview gives these fields: `tz`, `template_id`, `template_name`, `week`,
`mode`, `time_off`, `counts` (`add`, `change`, `delete`, `skip`), `add`,
`change`, `delete`, `skip`, `flags`, `notify`, `holiday_hours`, `last_apply`
and `note`.

- `flags.edited_after_apply`: a shift that a user made or changed after the
  last apply of the week. The flag compares the times, the break, the
  position and the notes. A publish or a lock change does not set it.
- `flags.time_off_cover`: a shift that the plan changes or deletes, on a day
  where a template employee has approved time off. An unchanged shift does
  not get this flag. Do not use this flag as a full list of time-off
  conflicts.
- `flags.deleted_day`: an insert into a slot that the last apply wrote and
  that is empty now.
- `notify`: the employees with a changed published shift. The tool does not
  send messages. `publish_week` sends them.
- `last_apply`: `{ applied_at }` of the last `schedule_template_applications`
  row of the week, or `null`.

The confirm plans the week again. A plan that is different from the preview
gives `STALE_PREVIEW`, and the tool does not call the SQL function. The SQL
function also checks the expected state. A change after the plan gives
`PT409`, and the tool changes it to `STALE_PREVIEW`. A plan with no change
does not call the SQL function, and the confirm gives `changed: false`.

`get_week_template` gives `by_employee` and `total_hours`. Each
`by_employee` item has the days of the employee, the local times, and the
hours (span minus break). It also keeps `entries` for `update_week_template`.

The old SQL functions `apply_schedule_plan_template` and
`mcp_apply_week_template` stay for one release. The tool and the app do not
call them.

### Tip tools

The participant rule is in `_shared/labor/tipParticipants.ts`. The web Tips
page uses the same rule.

- `set_tip_pool_participants` sets the saved tip team in
  `tip_pool_settings.enabled_employee_ids`. Only tip-eligible employees can
  be in it.
- `allocate_tips` splits the tips of one restaurant day by hours or by
  manual amounts. It saves a draft or an approved split.
- The split math is the math of the Tips page
  (`_shared/labor/tipSplitMath.ts`, with the shim `src/utils/tipPooling.ts`).
  The hours method applies the role percentage guarantees of
  `tip_pool_settings.role_percentages`. Hours have 1 decimal.
- Only a full pool is supported. A percentage contribution pool gives
  `TIP_POOL_UNSUPPORTED`, because that split also writes server earnings and
  pool allocations. The user must use the Tips page.
- When the call gives no `share_method`, the tool uses `hours` if the saved
  share method is `hours` or not set. A saved share method `role` or `manual`
  needs an explicit `share_method`. `amounts` needs `share_method: manual`.
- When the call gives no `tip_source`, the tool uses the saved value.
- On a draft split, the typed hours and the stored exclusion reasons of the
  draft stay, as on the Tips page. The preview lists them. `put_back` removes
  a stored exclusion. `recompute_hours: true` uses the punch hours.
- Each tip-eligible employee with hours on the day who gets no share needs an
  `exclude` entry with a reason. Else the tool gives `TIP_PARTICIPANT_MISSING`
  with the list. The reason goes into `tip_split_exclusions`.
- An approved split gives `TIP_SPLIT_APPROVED`. Reopen it first.
- An archived split gives `TIP_SPLIT_LOCKED`.
- `reopen_tip_split` changes an approved split back to draft. It never
  changes an archived split.

### Attendance reports

Both reports read the schedule and the time punches of at most 31 restaurant
days. Each shift and each punch is on the restaurant day of its start. Times
are restaurant local time, with a `tz` field.

`get_attendance_exceptions` gives these flags:

| Flag | Rule |
|------|------|
| `late_in` | The clock-in is more than 10 min after the scheduled start. |
| `early_in` | The clock-in is more than 10 min before the scheduled start. |
| `late_out` | The clock-out is more than 30 min after the scheduled end. |
| `early_out` | The clock-out is more than 10 min before the scheduled end. |
| `no_show` | No clock-in, and the start is more than 10 min in the past. |
| `unscheduled_punch` | A worked shift with no scheduled shift. |
| `long_day` | More than 10 h worked on one day. |
| `overtime_week` | More than 40 h worked in the Monday-to-Sunday week. |

`get_coverage_gaps` gives the time spans in which an area had fewer people
clocked in than on the schedule. The area is the employee `area`. The report
checks only the past. An employee who is clocked in counts as present until
now. A gap shorter than `min_minutes` (default 15) is left out.

The connector does not offer `navigate` (UI only) or `get_ai_insights` (it runs
a paid LLM loop with no time limit; Claude does the same analysis from the data
tools).

### Item sales

`get_item_sales` gives the sales of each menu item and modifier by restaurant
day or week. It can split each row by the POS login (the employee). Use it for
commission payouts and for item counts. It is read only. Design:
`docs/superpowers/specs/2026-12-10-mcp-get-item-sales-design.md`.

- Gate: `view:pos_sales`. Owner, manager, and chef see the tool. Staff and
  kiosk do not.
- Args: `start_date` and `end_date` (required, at most 93 days),
  `item_filter` (name texts), `group_by` (`day` or `week`, default `day`),
  `include_modifiers` (default true), `include_employee` (default true), and
  `cursor`.
- Code: the pure module `_shared/mcpItemSalesTool.ts` (group `item_sales`).
  It calls the SQL function `get_item_sales` (SECURITY INVOKER). The SQL
  function checks `view:pos_sales` first (`42501`) and then the args
  (`22023`). The tool changes both to a tool error.
- Pages: the result has compact `columns` and `rows`. `totals` covers all
  rows of all pages. When `page.next_cursor` is not null, send it as `cursor`
  with the same args. A cursor with other args gives `INVALID_ARGUMENTS`. The
  tool never drops a row.
- Focus: each item line and each modifier line has its own row. Sales are
  gross line prices. Discounts are separate and negative. The employee is the
  Focus POS login id and name (`pos_employee_id`, `pos_employee_name` on
  `focus_order_items`). The tool does not map the login to `employees`. A line
  with no login shows as an unknown employee, and
  `totals.unknown_employee_lines` counts these lines.
- Other POS: the tool reads items from `unified_sales` only. It gives no
  modifier rows and no employee split. A note in the result says this.
- Focus daily-report path: an active Focus connection with no `api_key` gives
  no item lines, so its Focus sales are not in the result. The SQL result has
  `daily_report_focus = true`, and a note in the result says this.

#### POS login backfill (one time, automatic)

The Focus sync writes the POS login on each new line. The old lines have no
login. The `focus-backfill-sync` cron fills the login on the last 90 days one
time for each Focus connection. You do not start it by hand.

- Columns on `focus_connections`: `owner_backfill_cursor` (default 0) and
  `owner_backfill_done` (default false).
- After its main loop, each tick runs a second loop
  (`_shared/focusOwnerBackfill.ts`). It reads at most 2 connections with
  `is_active`, an `api_key`, `initial_sync_done`, and
  `NOT owner_backfill_done`, oldest `last_sync_time` first.
- For each connection it re-reads one batch of days from
  `owner_backfill_cursor`. The upsert fills the login on the existing lines
  and changes no other value. It does not run the `unified_sales` rollup.
- When the cursor reaches 90, one more pass re-reads yesterday. This fills a
  line that an old edge worker wrote with no login during the deploy. Then
  the loop sets `owner_backfill_done`.
- The loop writes only `owner_backfill_cursor` and `owner_backfill_done`, with
  a compare-and-set on the read cursor. It does not change
  `initial_sync_done`, so the incremental sync does not stop. An error is
  logged, and the next tick tries the same days.
- A new connection also gets `owner_backfill_done = false`. After its first
  backfill ends, the loop re-reads its 90 days one time.

To see the progress, run this read-only query:

```sql
SELECT restaurant_id, owner_backfill_cursor, owner_backfill_done
FROM focus_connections
WHERE is_active
ORDER BY owner_backfill_done, owner_backfill_cursor;
```

Until a connection shows `owner_backfill_done = true`, its old days can show
an unknown employee in `get_item_sales`.

## Production setup (one time)

Do these steps in order.

1. **Enable the OAuth 2.1 server.** `supabase config push` does not push
   `[auth.oauth_server]` (supabase/cli#6367). In the Supabase dashboard, open
   **Authentication → OAuth Server**. Then set:
   - OAuth server: **enabled**.
   - Authorization path: `/oauth/consent`.
   - Dynamic client registration: **enabled**.
2. **Check the site URL.** In **Authentication → URL Configuration**, the site
   URL must be the app URL (`https://app.easyshifthq.com`). Supabase builds
   the consent URL from the site URL and the authorization path.
3. **Allow the return URL.** In **Authentication → URL Configuration →
   Redirect URLs**, add `https://app.easyshifthq.com/oauth/consent**`.
   Google, SSO, and email confirmation return to this URL.
4. **Deploy.** A merge to `main` deploys the `mcp` function
   (`.github/workflows/deploy-supabase.yml`) and the app (Vercel).
5. **Use the EasyShiftHQ domain.** Vercel proxies `https://app.easyshifthq.com/mcp`
   to the `mcp` function (`vercel.json`). After the app deploy, set the Supabase
   secret `MCP_PUBLIC_URL` to `https://app.easyshifthq.com/mcp`. Then remove
   and add every existing connector again with the new URL: the metadata
   `resource` changes, and clients refuse a resource that does not match the
   URL they connect to.
6. **Check the token path.** `ai-execute-tool` has `verify_jwt = true`. If the
   project uses asymmetric JWT signing keys, check that the gateway accepts
   an OAuth access token. Do the "Smoke test" below before you announce the
   connector.

The function needs no new secrets. It reads `SUPABASE_URL` and
`SUPABASE_ANON_KEY`, which Supabase sets. Optional overrides:

| Env | Use |
|-----|-----|
| `MCP_PUBLIC_SUPABASE_URL` | Public project URL, when `SUPABASE_URL` is internal. |
| `MCP_PUBLIC_URL` | Full public URL of the MCP endpoint. |
| `MCP_AUTH_ISSUER` | OAuth issuer. Default: `<public URL>/auth/v1`. |

## Connect Claude or ChatGPT

The connector URL is:

```text
https://app.easyshifthq.com/mcp
```

Before the `MCP_PUBLIC_URL` secret is set, use the function URL
`https://ncdujvdgqtaunuyigflp.supabase.co/functions/v1/mcp`.

The page **Use Claude or ChatGPT** (`/connect-ai`) gives the steps to a user.
The text is in `src/lib/connectorGuide.ts`. The steps come from these pages,
read on 2026-12-31. Read them again before you change a step.

| Product | Source |
|---------|--------|
| Claude | `support.claude.com` articles 11175166 and 11176164 |
| ChatGPT | `help.openai.com` articles 12584461 and 11487775, `developers.openai.com/api/docs/guides/developer-mode` |

- **claude.ai and Claude Desktop:** open `https://claude.ai/customize/connectors`.
  Select **Add**, **Custom**, **Web** (or **Add custom connector**). Enter the
  name `EasyShiftHQ` and the URL. For the sign-in, use OAuth with automatic
  registration. Sign in to EasyShiftHQ, and click **Allow**.
- **Claude Code:** run the command below, then run `/mcp` and select
  `easyshifthq` to sign in.

  ```bash
  claude mcp add --transport http easyshifthq https://app.easyshifthq.com/mcp
  ```
- **ChatGPT (web only):** open `https://chatgpt.com/plugins`. Select the plus
  button, then **Add custom MCP server**. Enter the name and the URL, and
  select OAuth. Accept the warning, then select **Create as a plugin** and
  install the plugin. Developer mode is no longer necessary. The help of OpenAI
  names the Business, Enterprise and Edu plans. It does not say if Free, Go,
  Plus and Pro have this function. The consent page allows the `chatgpt.com`
  callback.

Example questions:

- "What were my net sales and prime cost last week?"
- "Which recipes have the lowest margin this month?"
- "Which inventory items are low on stock?"
- "Compare labor cost this month to last month."

After a deploy that adds or changes a tool, disconnect and connect the
connector again in Claude. Claude saves the tool list when it connects, and it
does not load the list again by itself. In ChatGPT, open the connection on the
plugins page and select **Refresh**.

## Stop the access

1. In EasyShiftHQ, open **Use Claude or ChatGPT → How to disconnect**. The same
   list is in **Integrations → AI assistants and connected apps**.
2. Click **Revoke** next to the app. Supabase Auth deletes the grant, and the
   tokens of that app stop working.
3. In Claude or ChatGPT, delete the connector.

## Consent page protections

- The page shows the host of the redirect URL.
- A `claude.ai`, `claude.com`, or `chatgpt.com` host over HTTPS gets
  **Allow**. The list is `TRUSTED_REDIRECT_HOSTS` in
  `src/lib/oauthConsentApi.ts`. Add a host there to support another assistant.
- A loopback host (`localhost`, `127.0.0.1`) gets **Allow** and a note. Claude
  Code and Claude Desktop use it.
- Any other host gets **Deny** only. Dynamic registration is open, so any
  party can register a client named "Claude" or "ChatGPT". The host check stops a phishing
  client from getting a token.
- The page does not work inside a frame, and Vercel sends
  `frame-ancestors 'none'` for `/oauth/*`.
- Optional hardening: turn off dynamic registration, then register Claude's
  client by hand. Give users the client ID for the claude.ai **Advanced
  settings** or for `claude mcp add --client-id`.

## Smoke test

Run these requests after a deploy. Replace `$TOKEN` with a user access token.

```bash
URL=https://app.easyshifthq.com/mcp

# 1. No token: expect 401 and a WWW-Authenticate header.
curl -si -X POST "$URL" -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"ping"}' | grep -i -E '^HTTP|www-authenticate'

# 2. Metadata: expect JSON with authorization_servers.
curl -s "$URL/.well-known/oauth-protected-resource"

# 3. Authorization server metadata: expect registration_endpoint.
curl -s https://ncdujvdgqtaunuyigflp.supabase.co/.well-known/oauth-authorization-server/auth/v1

# 4. A tool call with a token.
curl -s -X POST "$URL" -H 'Content-Type: application/json' -H "Authorization: Bearer $TOKEN" \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"list_restaurants","arguments":{}}}'
```

## Local development

1. Run `npm run dev:full`. The local config enables the OAuth server.
2. The local `site_url` is `http://localhost:3000`, but Vite serves on port
   `8080`. For an OAuth test, set `site_url = "http://localhost:8080"` in
   `supabase/config.toml`, then run `supabase stop` and `supabase start`. Do
   not commit that change.
3. Use the MCP Inspector (`npx @modelcontextprotocol/inspector`) with the URL
   `http://127.0.0.1:54321/functions/v1/mcp`.

## List in the Claude Connectors Directory

Submit at [claude.ai/directory/manage](https://claude.ai/directory/manage) →
**Submit new** → **MCP connector**. Any paid Claude plan can submit.

| Requirement | Where it is |
|-------------|-------------|
| HTTPS server on the EasyShiftHQ domain | `https://app.easyshifthq.com/mcp` (setup step 5) |
| OAuth with dynamic client registration | Supabase OAuth server (setup step 1) |
| A `title` and `readOnlyHint` or `destructiveHint` on every tool | `MCP_TOOL_TITLES` and `MCP_WRITE_TOOLS` in `supabase/functions/_shared/mcpHandler.ts` |
| Tool descriptions describe the tool and do not tell Claude how to behave | `tools-registry.ts`, `payHidden.ts`. A unit test in `tests/unit/mcpHandler.test.ts` checks it. The preview-first rule for write tools is in the server instructions (`mcpHandler.ts`). |
| Public privacy policy URL | Owner: legal. Must cover collection, use, storage, sharing, retention, and a contact. |
| Public documentation with setup steps and at least 3 example prompts | The help article `use-claude-or-chatgpt`. The help center needs a sign-in, so the directory also needs a public copy. |
| Support contact, icon, company details | Portal fields |
| Reviewer test account with a fully populated restaurant | A demo login with sales, labor, inventory, and banking data |
| Every tool tested in Claude | Portal step **Test & launch** |

Escalations: `mcp-review@anthropic.com`.

## Troubleshooting

| Symptom | Cause and fix |
|---------|---------------|
| Claude says "Authorization with EasyShiftHQ failed" after **Allow**, and the Auth log shows `HS256 is not supported for ID token signing`. | Claude asked for `openid`. `mcp` must advertise `scope="email offline_access"` and never `openid`. Do not rotate to asymmetric keys to fix it: that can break the `verify_jwt = true` functions. |
| Claude says that it cannot find the OAuth server. | The OAuth server is off, or dynamic registration is off. Do setup step 1. |
| The consent page shows "This request expired". | The authorization is single use and expires. Start the connection again in Claude. |
| After Google sign-in, the user lands on the dashboard. | The redirect URL is not allowed. Do setup step 3. |
| `list_restaurants` is empty. | The user has only staff or kiosk memberships. |
| A tool returns "You don't have permission to use …". | The role or capability gate refused the call. This is correct behaviour. |
