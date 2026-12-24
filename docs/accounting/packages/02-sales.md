# Package 2: sales, tax, tips and gift cards in the ledger

Contracts: [../CONTRACTS.md](../CONTRACTS.md). Rules: [../LEDGER_RULES.md](../LEDGER_RULES.md).
Model: `specs/tla/ledger-sales-day/`.

## 1. Success criteria

| # | Criterion | Test |
|---|---|---|
| C1 | One day with tax, tips, a discount, a refund, a gift card sold and a gift card redeemed gives one balanced entry with the correct accounts. | `82_sales_day_posting` |
| C2 | The same day posted two times gives one active entry. | `82_sales_day_posting` |
| C3 | Tips, tax and gift cards sold are not in a revenue account. | `82_sales_day_posting` |
| C4 | A late change reverses the entry and posts a new one. No change does nothing. | `82_sales_day_posting` |
| C5 | A skip never loses a late change. Each change of a sale, a payment or a refund makes the day due. A sync that writes the same values does not. | `82_sales_day_changes`, TLC `NoLostChange` |
| C6 | No day before the start date changes. | `82_sales_day_changes` |
| C7 | A difference goes to `cash_over_short`, never to revenue. Above the limit, the day waits for a person. An approval is for one exact difference. | `82_sales_day_posting` |
| C8 | A late change in a closed month does not post. The day goes on the owner list. It posts after the month opens again. | `82_sales_day_changes`, TLC `NoCommitAfterClose` |
| C9 | Each account comes from the map. A missing account stops the day and names the role. No code reads an `account_code`. | `82_sales_day_posting`, `useRevenueBreakdown` unit test |
| C10 | A split sale counts one time. A void does not reduce sales two times. | `82_sales_day_posting` |
| C11 | A card deposit less its fee clears the card receivable to zero. | `82_card_deposits` |
| C12 | The owner sees each deposit after the start date that is still in a sales account. | `82_card_deposits` |
| C13 | The account "Gift Card Redemptions" gets no new revenue. New charts do not have it. | `82_sales_day_posting`, `chartOfAccountsUtils` unit test |
| C15 | The payment data of Focus, Square, Revel, Shift4 and Toast balances with the sales. | `82_sales_registers` |
| C14 | A user of a different restaurant, a staff member and an anonymous caller cannot post, approve or read the queue. | `82_sales_access` |

C11 needs `post_bank_transaction_entry` of package 1.

## 2. Existing behavior

- `unified_sales` holds one row for each sale, tax, tip, discount, fee and refund. The
  type is in `item_type` and `adjustment_type`
  (`supabase/migrations/20260529130000_unified_sales_sold_at.sql:393`).
- The Toast rollup writes each row again when one Toast row changes, with a new `synced_at`
  (`supabase/migrations/20260815090400_toast_rollup_watermark_skip.sql:59`). A trigger on
  each write would make each day due. The trigger must compare values.
- The Toast watermark compares `max(synced_at)`. It can skip only because one writer owns
  the marker (`specs/tla/toast-rollup-watermark/ToastRollupWatermark.tla:12`). `unified_sales`
  has many writers, and the Square and Clover functions do not write `synced_at` on an update
  (`supabase/migrations/20251109230200_update_square_sync_for_adjustments.sql:25`). A
  watermark is not safe here.
- `refresh_deposit_matches` makes `deposit_match_links` with `state = 'confirmed'` and sets
  `deposit_match_items.fee_amount`
  (`supabase/migrations/20260901160000_deposit_match_refresh_engine.sql`). It needs a signed-in
  user with `view:banking` and `view:pos_sales`. A cron job cannot call it.

## 3. Design

### Tables

| Table | Content |
|---|---|
| `sales_posting_settings` | One row for each restaurant: `start_date`, `difference_limit`, `setup_version`. No row means that the feature is off. |
| `pos_tender_kinds` | The kind of each register payment name: `card`, `cash`, `delivery`, `gift_card` or `discount`. An empty name is the kind for a register that sends no payments. |
| `pos_sales_day_changes` | The queue. One row for each change of a day. Append only. |
| `pos_sales_days` | The state of each day and register: status, difference, totals, entry. |
| `card_deposit_postings` | The lines of each deposit that this package posted, or the last error. |

### Change detection

1. A statement trigger on `unified_sales` and on each payment table compares the old and new
   values. It adds a queue row in the same transaction as the change.
2. The queue is append only, so a register sync never waits for the ledger.
3. `_post_pos_sales_day` locks the day row, deletes the queue rows, and **then** reads the sales.
   A change that commits later leaves its queue row.
4. A new start date marks the days that have sales. It takes an exclusive lock that each
   register sync shares, so no sync is between the two.
5. A day that waits for an account stores the `setup_version` that it read first. A later
   account change gives a new version, and the day is due again.
6. A day that waits for a closed month is due again when the month is open.

### The entry

`reference_type` is `pos_sales_day`. `reference_key` is `YYYY-MM-DD:source`.

| Side | Line | Account role | Qualifier |
|---|---|---|---|
| Debit | Card, cash and delivery payments, with tips, less refunds | `card_receivable`, `cash_receivable`, `delivery_receivable` | source, source, payment name |
| Debit | Gift cards redeemed | `gift_card_liability` | |
| Debit | Discounts | `discounts` | |
| Debit | Refunds | `refunds` | |
| Credit | Sales | the category of the row, or `sales` | register category |
| Credit | Service charge | `sales` | `service_charge` |
| Credit | Delivery fee that the register adds | `sales` | `fee` (no default, the owner must choose) |
| Credit | Sales tax | `sales_tax_payable` | |
| Credit | Tips | `tips_payable` | |
| Credit | Gift cards sold | `gift_card_liability` | |
| Either | Difference | `cash_over_short` | source |

- A category on a sale row is used only when its account is revenue or liability.
- A gift card item is a liability, also when a rule put it in a revenue account.
- The split children replace the parent only when `is_split` is true and they add up to the parent.
- A child takes the type of its parent, because `split_pos_sale` does not copy the type
  (`supabase/migrations/20251122170000_fix_split_pos_sale_cleanup.sql:89`).
- A discount and a refund always reduce sales. The manual sale form writes a positive discount
  (`src/hooks/useUnifiedSales.tsx:587`).
- Void rows are information. The sale row of a void is already gone, so the void row does not count.
- Revel refund rows are information. The Revel subtotal already excludes them
  (`supabase/migrations/20260804090400_pos_sync_failure_visibility.sql:475`).
- `pos_sales_day_facts` calls `resolve_segment` one time for each item. The base returns NULL.
  The line builder also accepts one `p_segment_id` as a default. A new brand map does not make
  a posted day due. The user action "Post now" applies it.

### Day status

`posted`, `empty`, `waiting_setup`, `waiting_difference`, `waiting_closed_month`, `error`.
A waiting day keeps its old entry. The screen shows both.

### The cron job

- `post_due_pos_sales_days` runs every 10 minutes. It stops after 200 days or 5 seconds.
- It locks all day rows first, as the batch rule in the contracts says.
- The restaurants take turns, and the newest day goes first.
- It ignores a day until 6 hours after local midnight. The current day would give a reversal
  every 10 minutes.
- It waits until the source is quiet for 10 minutes, with a maximum of 2 hours.
- It skips a day that a different session locks. An error in one day does not stop the other days.

### Card deposits

- A deposit posts when its confirmed match links add up to the full deposit, and each matched
  sales day is on or after the start date.
- Lines: credit `card_receivable` for the deposit plus the fee, debit `card_fees` for the fee.
  `post_bank_transaction_entry` adds the bank line.
- The cron job posts only a deposit with no category. It does not change the choice of a person.
- When the match of a posted deposit goes away, the cron job reverses the entry. It does not do
  this for a bank that is not connected, because the match refresh deletes those links.
- A fee above the maximum of the rule waits for a person.
- The match refresh needs a signed-in user. So a new deposit posts after a person opens Deposit Match.
- This package changes three match adapters, so the expected deposit and the daily entry use the
  same payments. Toast subtracts refunds. Revel leaves out declined payments. Focus leaves out void checks.
- The screen lists each deposit that is still in a sales account. The user posts it from there.

### Gift Card Redemptions

A redemption is a payment, not a sale. New charts do not get the account. For a chart that has
it, `retire_gift_card_redemption_account` shows a preview. It changes the account to inactive
only with `p_confirm => true`.

## 4. TLA+ check

Command: `.claude/skills/run-tla/tlc.sh all specs/tla/ledger-sales-day`

```text
OK    SalesDayPosting: pass (expected pass; 1449 distinct states found)
OK    SalesDayPosting_NoDayLock: violation (expected violation; 4512 distinct states found)
OK    SalesDayPosting_NoPeriodLock: violation (expected violation; 710 distinct states found)
OK    SalesDayPosting_NoReopenRetry: violation (expected violation; 1056 distinct states found)
OK    SalesDayPosting_NoSetupLock: violation (expected violation; 268 distinct states found)
OK    SalesDayPosting_ReadFirst: violation (expected violation; 678 distinct states found)
---- 6/6 configs matched their EXPECT
```

## 5. Causes of a sales difference in the code

All paths are under `supabase/`. "High" and "low" say which way the reported sales move.

| # | Cause | Place | Effect |
|---|---|---|---|
| 1 | A Toast void deletes the sale row and also adds a negative void row. A total that adds all rows subtracts the void two times. | `migrations/20260529130000_unified_sales_sold_at.sql:425`, `:561` | Low, only in totals that do not exclude `void` |
| 2 | A Toast order that is void or deleted, with items that are not marked void, still counts. The rollup reads only `is_voided` of the item. | `migrations/20260529130000_unified_sales_sold_at.sql:497` | High |
| 3 | A Toast refund is divided by 100. `CLAUDE.md` says that Toast sends dollars. The pgTAP tests use cents. | `migrations/20260529130000_unified_sales_sold_at.sql:703` | High. The refund is 100 times too small |
| 4 | A Toast service charge never reaches `unified_sales`. | `functions/_shared/toastOrderProcessor.ts:131` stores it, the rollup does not read it | Low |
| 5 | A Toast tip on a payment with a NULL status is lost, because `NULL NOT IN (...)` is not true. | `migrations/20260529130000_unified_sales_sold_at.sql:678` | Tips low |
| 6 | The Toast rollup reads orders by `order_date` in a 25 hour window. A late change of an older order does not arrive. | `migrations/20260815090400_toast_rollup_watermark_skip.sql:59` | Either |
| 7 | A Toast order with no `businessDate` uses the UTC date. An evening sale moves to the next day. | `functions/_shared/toastOrderProcessor.ts:48` | Moves between days and months |
| 8 | Revel rows never change after the first write. The conflict clause updates only `sold_at`. | `migrations/20260804090400_pos_sync_failure_visibility.sql:381`, `:406`, `:422` | Either |
| 9 | Clover item rows never change after the first write. The edge function writes the tax and the service charge, but no payment rows. | `migrations/20251031005001_0b5d8830-49d6-4630-9d79-433f354340ab.sql:67`, `functions/clover-sync-data/index.ts:575` | Either |
| 10 | Square refunds never reach `unified_sales`. | `migrations/20251109230200_update_square_sync_for_adjustments.sql:25` (no refund step) | High |
| 11 | A Shift4 charge with a full refund before its first sync gives a refund row and no sale row. | `migrations/20251117143000_shift4_extract_product_info.sql:35`, `:175` | Low |
| 12 | A Shift4 sale includes the sales tax, and a Shift4 refund has the type `sale`. | `migrations/20251117143000_shift4_extract_product_info.sql:104`, `:201` | High by the tax |
| 13 | A gift card sold is a normal `sale` row in each register. No code separates it. | `migrations/20260529130000_unified_sales_sold_at.sql:478`, `migrations/20260719154500_focus_fee_classification.sql:297` | High |
| 14 | The delivery markup and the driver tip of Focus are sales, unless the name matches two patterns. | `migrations/20260719154500_focus_fee_classification.sql:22` | High |
| 15 | An item that Focus deletes from a check stays, because the sync only adds and updates. | `functions/_shared/focusTransactionSyncHandler.ts:236` | High |
| 16 | `daily_sales` adds split parents and their children. It also adds rows with no `adjustment_type`, such as refunds. | `migrations/20251109151058_60662d3d-422f-439e-b321-5d8ab299960b.sql:20` | High with a split |
| 17 | A split of a tip, tax or discount row makes children of type `sale`. | `migrations/20251122170000_fix_split_pos_sale_cleanup.sql:89` | High |
| 18 | A split keeps its old children when the sync changes the parent amount. | `migrations/20251122170000_fix_split_pos_sale_cleanup.sql:73` checks only at the split | Either |
| 19 | A sale that a rule puts in a liability account leaves the sales total. | `migrations/20260814140000_monthly_sales_metrics_refunds.sql` | Low |
| 21 | A manual discount is positive in `unified_sales`. A total of all rows adds it. | `src/hooks/useUnifiedSales.tsx:587` | High |
| 20 | An item of the other brand has no mark. Each row has only the register source. | `unified_sales` has no brand column | Moves between brands |

The daily entry does not depend on causes 1, 10, 13, 16, 17, 18 and 21. For cause 14, it moves
driver tips out of sales, but not each delivery markup. The other causes need a fix in the sync.
The difference line shows causes 2, 4, 5, 6, 8, 11 and 15 for a register that sends payments.

## 6. Test output

### Red

`dev-tools/accounting-db.sh test '82_*'`:

```text
FAIL 82_card_deposits.test.sql
ERROR:  function post_pos_sales_days(unknown, date, date) does not exist
FAIL 82_sales_access.test.sql
 not ok 1 - a user of a different restaurant cannot call save_sales_posting_settings
 (the other tests fail in the same way: the functions and tables do not exist)
FAIL 82_sales_day_changes.test.sql
ERROR:  function post_pos_sales_days(unknown, date, date) does not exist
FAIL 82_sales_day_posting.test.sql
ERROR:  function post_pos_sales_days(unknown, date, date) does not exist
0 of 4 files pass
```

`npx vitest run` on the three unit files:

```text
 Test Files  3 failed (3)
      Tests  4 failed | 14 passed (18)
```

### Green

| Command | Result |
|---|---|
| `dev-tools/accounting-db.sh test '8*'` | `9 of 9 files pass` |
| `dev-tools/accounting-db.sh test` | `280 of 280 files pass` |
| `tlc.sh all specs/tla/ledger-sales-day` | `6/6 configs matched their EXPECT` |
| `npm run typecheck` and `npx tsc -p tsconfig.app.json --noEmit` | 0 errors |
| `npm run lint` | `140 problems (0 errors, 140 warnings)` |
| `npx vitest run` | `1149 passed, 1 skipped (1150)` files, `15037 passed, 2 skipped (15039)` tests |

Other checks:

- **Concurrency:** 40 writes, 2 user loops and 1 cron loop ran at the same time on one day.
  The result was one active entry, equal to the source, with no deadlock.
- **Trigger cost:** 0.06 ms for each single-row update (3,000 updates: 535 ms with the trigger, 354 ms without).
- **Browser:** setup, suggested accounts, post, accept a difference, choose a payment kind, use a
  deposit as a card payout, and the page at 390 pixels.

### Changes to tests after the red commit

- The red tests have the same expected values. New tests cover the review findings and each register.
- `salesPostingUi.test.ts` no longer has the field `totals`, because no screen reads it.

## 7. Open points

1. **Toast refund unit (cause 3).** One real refund row answers it.
2. **Who can add a sale.** The insert policy of `unified_sales` permits staff and chef
   (`supabase/migrations/20251031010736_41ce38d5-19a1-4945-8e83-c886ebc471f3.sql:26`).
   From the start date, the cron job posts such a sale. The owner must decide if staff keep this right.
3. **Square deposit match.** The adapter leaves out tips and uses the UTC date. Its tests fix the UTC
   date, and the rule is off by default. Do not turn it on before a fix.
4. **Package 9:** a new brand map does not post old days again. "Post now" does.
5. **`retire_gift_card_redemption_account`** has no screen. The integration owner runs the preview.

## 8. Import errors (second part)

### Success criteria

| # | Criterion | Test |
|---|---|---|
| D1 | An open Focus check is not a sale. The same open check in three daily files gives no sale, tax, tip, discount or payment. | `82_focus_check_days`, `focusRepeatedChecks` |
| D2 | A closed check counts one time, on its business day, also after an import of an old day again. | `82_focus_check_days`, TLC `AtMostOnce`, `NotLost` |
| D3 | A line or a check that left the file of a day does not count. | `82_focus_check_days` |
| D4 | A Toast refund is in dollars. A tip refund reduces the tips, not the sales. | `82_toast_refunds` |
| D5 | A Toast service charge arrives. A void order does not count. A tip with no payment status counts. | `82_toast_refunds` |
| D6 | A driver tip is never revenue. The delivery markup has one sale type for each source. | `82_sales_types` |
| D7 | The day shows the total of the register beside our total. | `82_sales_types` |
| D8 | The owner sees a read-only report. A repair has a preview and needs a confirm. | `82_focus_check_days`, `82_toast_refunds` |

### The rule for a Focus check

1. A check with no `TimeClosed` is open. It is not a sale.
2. A check counts in the file of day D when it closes on D, or before noon on D+1.
3. A check in a different file does not count. It belongs to the file of the day that it closes.
4. A check that closes before noon can be in two files. Then one file counts. A close before 06:00
   counts in the earlier file. A later close counts in the file of its own date.

Rule 4 covers a check that crosses midnight, for each type of store. A store whose day ends after
midnight has the check in the earlier file only. A store whose day ends at midnight has it in the later file only.

**Identity.** The identity is the check ID plus `TimeOpened` to the second. A file does not repeat an ID,
so the station adds nothing inside a file. Old rows have no station. For a new row, two different
stations are two checks. Rule 3 does not use the identity, so it also works when Focus gives an old
check a new ID.

**Old days.** `focus_connections.check_rule_from` is the first day of the rule. The migration sets it to the
current date for each existing connection. Only `repair_pos_import(..., true)` moves it back.

### The other registers

- **Toast:** one order has one GUID and one row (`toast_orders_restaurant_id_toast_order_guid_key`). It cannot repeat.
- **Square, Clover, Revel, Shift4:** the key is the restaurant and the ID of the register. They cannot repeat.
- **Focus daily report** (the older import): it reads totals of the register, not checks.

### Model

`specs/tla/focus-check-days`, command `tlc.sh all specs/tla/focus-check-days`:

```text
OK    FocusCheckDays: pass (expected pass; 11398 distinct states found)
OK    FocusCheckDays_NoCloseRule: violation (expected violation; 118 distinct states found)
OK    FocusCheckDays_NoNeighbors: violation (expected violation; 2907 distinct states found)
OK    FocusCheckDays_NoOneFileRule: violation (expected violation; 3514 distinct states found)
---- 4/4 configs matched their EXPECT
```

### Red

The current code with one open check of 20.00 in three files: 3 sale rows, 60.00 in total.

```text
FAIL 82_focus_check_days.test.sql
ERROR:  column "station_opened_id" of relation "focus_orders" does not exist
FAIL 82_sales_types.test.sql
 not ok 1 - the Focus import takes the driver tip out of the sales
FAIL 82_toast_refunds.test.sql
 not ok 1 - a payment of 50.00 with a FULL refund of 50.00 gives a refund row of -50.00   (have: -0.50, want: -50.00)
5 of 8 files pass
focusRepeatedChecks.test.ts: Tests  2 failed (2)
```
