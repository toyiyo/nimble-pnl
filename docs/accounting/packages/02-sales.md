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
| C16 | A chef can add a sale. The day waits until a person with `edit:transactions` accepts it. | `82_sales_access`, `82_sales_day_changes` |
| C17 | A deposit in a closed month is refused. Nothing changes. | `82_card_deposits` |
| C18 | A new match arrives and its deposit posts with no person. | `82_card_deposits` |
| C19 | With two brands, each sale, discount, refund, service charge and delivery markup has the brand of its item. | `82_sales_brands` |
| C20 | The start of sales posting sets the account for tips owed. Payroll reads the same role. | `82_sales_brands` |
| C21 | A posted deposit changes only when a sale, a refund, the fee or the bank line of the days that it paid changed, and never when it is reconciled. A new limit, a different range, a deleted rule, an absent link, an outage or a second similar day changes nothing. | `82_card_deposit_snapshot`, `82_card_deposit_random`, `82_card_deposit_life`, TLC `OwnChangeOnly`, `ReconciledStays` |
| C22 | A bank rule and the AI leave a line that can match a sales day. A choice of a person stays. | `82_card_deposit_life`, TLC `NoDoubleSales`, `PersonAndCloseStay` |
| C23 | A late refund makes the match due again. No balance stays with no message. | `82_sales_review`, TLC `NoSilentBalance` |
| C24 | Two registers with sales on one day wait until the owner selects. | `82_sales_review` |
| C25 | The owner sees each deposit that cannot post, with the reason and the amounts. | `82_card_deposit_life`, `82_sales_review` |
| C26 | A repair needs the owner and the token of its preview (`LG043`). | `82_sales_review` |
| C27 | A new card account applies to new days. A deposit clears the account that its sales day used. | `82_card_deposit_review`, TLC `SameAccount` |
| C28 | Each line that waits is on the list of the owner, with a reason and an action. When the wait ends, the rule sweep reads the line again. | `82_card_deposit_snapshot`, `82_card_deposit_random`, `82_card_deposit_review`, TLC `NoSilentWait`, `NoLostLine` |
| C29 | Cron does not post again after a person clears the category. | `82_card_deposit_review`, TLC `PersonAndCloseStay` |
| C30 | The books follow the register choice, also when the poster runs at the same time. | `82_card_deposit_review`, TLC `BooksFollowChoice` |
| C31 | A sales day with a reconciled line does not change. | `82_card_deposit_review` |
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
  user with `view:banking` and `view:pos_sales`. Before this package, a cron job cannot call it.

## 3. Design

### Tables

| Table | Content |
|---|---|
| `sales_posting_settings` | One row for each restaurant: `start_date`, `difference_limit`, `setup_version`. No row means that the feature is off. |
| `pos_tender_kinds` | The kind of each register payment name: `card`, `cash`, `delivery`, `gift_card` or `discount`. An empty name is the kind for a register that sends no payments. |
| `pos_sales_day_changes` | The queue. One row for each change of a day. Append only. |
| `pos_sales_days` | The state of each day and register: status, difference, totals, entry. |
| `card_deposit_postings` | The lines and the fees of each deposit that this package posted, or the reason why it did not. |
| `card_deposit_paid_days` | What each posted deposit paid: the sales day, the amount of each source day, the fee, the refunds of earlier days and the rule at the post. |
| `deposit_match_due` | The sales days that posted again. Their deposit match is due. Append only. |

### The account for tips owed

Payroll stops with `LG007` when `tips_payable` has no account. So the first start of sales posting sets
this role. It uses the account that the name suggests. A chart with no such account gets "Tips Payable". It does
not change an account that the owner chose. The owner can change the account on the "Accounts" tab.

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
7. A Toast payment also marks the day of its order. A Toast order that gets a new day, a void or a delete
   also marks the day of each payment. Section 9 gives the reason.

### The entry

`reference_type` is `pos_sales_day`. `reference_key` is `YYYY-MM-DD:source`.

| Side | Line | Account role | Qualifier |
|---|---|---|---|
| Debit | Card, cash and delivery payments, with tips, less refunds | `card_receivable`, `cash_receivable`, `delivery_receivable` | source, source, payment name |
| Debit | Gift cards redeemed | `gift_card_liability` | |
| Debit | Orders paid on an earlier day | `customer_deposits` | |
| Debit | Orders paid on a later day | `customer_receivable` | |
| Debit | Discounts | `discounts` | |
| Debit | Refunds | `refunds` | |
| Credit | Sales | the category of the row, or `sales` | register category |
| Credit | Service charge | `sales` | `service_charge` |
| Credit | Delivery fee that the register adds | `sales` | `fee` (no default, the owner must choose) |
| Credit | Sales tax | `sales_tax_payable` | |
| Credit | Tips | `tips_payable` | |
| Credit | Gift cards sold | `gift_card_liability` | |
| Credit | Payments for an order of a later day | `customer_deposits` | |
| Credit | Payments for an order of an earlier day | `customer_receivable` | |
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
- `pos_sales_day_facts` calls `resolve_segment` one time for each item. It gives the account of the line,
  because `resolve_segment` returns no brand without an account.
  The line builder also accepts one `p_segment_id` as a default. A new brand map does not make
  a posted day due. The user action "Post now" applies it.

### Day status

`posted`, `empty`, `not_selected`, `waiting_source`, `waiting_setup`, `waiting_acceptance`, `waiting_difference`, `waiting_reconciled`, `waiting_closed_month`, `error`.
A waiting day keeps its old entry. The screen shows both.

### Two registers on one day

A store can send the same sales from two sources, for example Toast and its card processor. When two sources
have sales on one day and the owner did not choose, the days wait (`waiting_source`). The "Settings" tab has one
switch for each register. A register that is off reverses its old entries. A new register also waits.

### Sales that a chef adds

- The insert policy of `unified_sales` permits owner, manager, staff and chef.
- The only client inserts are on the page `/pos-sales`: the manual sale
  (`src/hooks/useUnifiedSales.tsx:468`, `:620`) and the file import
  (`src/components/POSSalesImportReview.tsx:339`).
- A chef can open that page, and the page does not hide the two actions. A staff member cannot open it.
  So the chef uses the policy, and the policy stays.
- The trigger `set_unaccepted_sale` writes the user in `unaccepted_by`, when that user has no
  `edit:transactions`. The user cannot send a different value.
- The day then has the status `waiting_acceptance`. Neither the cron job nor "Post now" posts it.
- `accept_added_sales` needs `edit:transactions`. It writes each accepted row in the event log.
- A chef cannot change or delete a sale, so a chef cannot accept it.
- The rows from before this package have no mark. They count as accepted.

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
- **The rule for a posted deposit.** The post saves what the deposit paid in `card_deposit_paid_days`. After the post, only a
  change of these sales, refunds, the fee or the bank line changes the entry. It never changes when it is reconciled.
  The match engine finds the first match, and has no say after the post. `card_deposit_plan` makes this decision in one place.
- **The amounts of now.** `card_deposit_parts_now` reads the register rows with the saved rule. It never reads the match item,
  because the refresh skips a rule that is off, and then the item is old (`CardDepositLife_OldItem`).
- The match refresh keeps the links of a bank that is offline and the links of each posted deposit. It adds an absent link
  again, so that a paid day does not go to a second deposit.
- The refresh and the poster of one restaurant use one advisory lock. Without it, a refresh can delete a match
  between the read and the commit of the poster. TLC found this case (`CardDepositLife_NoMatchLock`).
- **The account.** A posted day keeps its card account while that account is active. The deposit uses the account of
  its day. The comparison reads the amounts and that account, not the fee account and not the brand.
- **A choice of a person.** When a person clears the category, or `automation_hold` is set, cron leaves the line. The list shows it with a button.
- **The register choice.** A deposit does not post when its register is off, or when its day waits for the choice. When the
  sales day reverses, the deposit reverses too.
- **An open category.** `Uncategorized Income` is no choice, the same as in package 10. A category that a person accepted from a
  proposal is the choice of that person. The list "These deposits are in a sales account" shows it.
- **The list of the owner.** Its lines come from `bank_line_waits_for_deposit` itself, so a line cannot wait with no message.
  Each row has a reason and one action: confirm the match, post, or choose a category on the Banks page.
- **A suggested match.** When more than one match is possible, the deposits wait. `confirm_card_deposit_match` also takes a deposit
  with no suggestion that fits an open day, 2 or 3 open days, or the unpaid rest of a day. The link becomes manual, and a later
  refresh keeps it. When two registers suggest one deposit, the list shows and confirms the register that fits best.
- **A deposit with no sales day.** A line that has the text of the deposit rule but fits no day stays on the list. A bank rule and
  the AI do not take it. A rule with no text cannot know a card deposit, so it does not hold such a line.
- **A rule that goes off.** The lines that waited for it go back to the bank rules.
- **An account that is not active.** The message names it. The open days of the account are due, and move to the new account.
- **What cron reads.** Triggers set `needs_check` when the match, the sales day or the bank line changes. Cron reads only these rows.
- A bank rule and the AI leave a line that fits an open sales day, or that no refresh read yet (1 day at most). They
  also leave a line whose entry reversed. A line for days before the start does not wait. When the wait ends, the refresh clears
  `rules_evaluated_at`, so that the rule sweep reads the line again.
  The cron job can replace a category that a rule or the AI set. This needs one new condition in two functions of package 1.
- Two deposits can pay one day. Each one takes its part of the fee and keeps it. When the sales change, a deposit that is reconciled or in a
  closed month keeps its fee, and the others take the rest.
- "Card deposits to check" on the "Deposits" tab shows each deposit that needs the owner.
- A fee above the maximum of the rule waits for a person.
- `refresh_deposit_matches` now also runs with no user. `ledger_assert_access` permits only the service
  role and a cron job. A signed-in user still needs `view:banking` and `view:pos_sales`.
- `refresh_due_deposit_matches` runs each hour at minute 27. It reads the last 14 days, each older day that
  posted again, and the days of an outage after the reconnect.
- A deposit in a closed month gives an error (`LG002`). The entry, the category and the match do not change.
- The screen lists each deposit that is still in a sales account. The user posts it from there.

### What changes in the Deposit Match amounts

The expected deposit of a sales day now uses the same payments as the daily entry. Without this
rule, a matched deposit cannot clear the card receivable. **Toast:** the expected amount is lower by each
card refund and each tip refund, on the business day of the refund, because Toast takes them from that deposit. **Focus:** the amount no
longer has the payments of a void check, an open check, or a check that belongs to a different
day, because no card money comes for them on that day. **Revel:** the amount no longer has a declined
payment, because the bank does not pay it. **Square, Shift4 and Clover:** no change. The change
applies when the match refresh runs for a day. Then a day with one of these payments shows a
lower expected amount, and a day without them stays the same. The hourly job refreshes the last
14 days of a restaurant that posts its sales. An older day changes when it posts again or when a person refreshes it.
A match that a person made stays, but its difference can change. The refresh makes the other
automatic matches again, but it keeps the match of a posted deposit. Two limits apply before the confirmed repair of old days: an old Toast refund is still 100
times too small, and an old Focus day still has its open checks. When no payment of a day stays,
the expected amount becomes 0.00.

**A refund on a day with no card sales.** Such a day has a negative amount, and the processor takes it from the next
deposit. So the next day with enough sales takes the refund, and the refund day shows 0.00. The result does not depend on the
range of the refresh. A refund waits 45 days at most. A day that a posted deposit paid does not take a later refund: the next
unpaid day takes it. The refund clears the card account of its own day. A deposit with a refund from before the start date
waits, and the list shows the amount.

### Gift Card Redemptions

A redemption is a payment, not a sale. New charts do not get the account. For a chart that has
it, the "Accounts" tab shows a panel to the owner only. The panel shows the count and the total of the ledger
lines, the sales and the bank lines that use the account. The owner then confirms in a dialog.
`retire_gift_card_redemption_account` changes the account to inactive only with `p_confirm => true` and the token of the preview.
The old entries do not change. Nobody ran it on real data.

## 4. TLA+ check

Command: `.claude/skills/run-tla/tlc.sh all specs/tla/ledger-sales-day`

```text
OK    RegisterChoice: pass (expected pass; 21 distinct states found)
OK    RegisterChoice_MarkRows: violation (expected violation; 16 distinct states found)
OK    RegisterChoice_ReadFirst: violation (expected violation; 20 distinct states found)
OK    SalesDayPosting: pass (expected pass; 1449 distinct states found)
OK    SalesDayPosting_NoDayLock: violation (expected violation; 4512 distinct states found)
OK    SalesDayPosting_NoPeriodLock: violation (expected violation; 710 distinct states found)
OK    SalesDayPosting_NoReopenRetry: violation (expected violation; 1056 distinct states found)
OK    SalesDayPosting_NoSetupLock: violation (expected violation; 268 distinct states found)
OK    SalesDayPosting_ReadFirst: violation (expected violation; 678 distinct states found)
OK    TwoDayPayment: pass (expected pass; 233 distinct states found)
OK    TwoDayPayment_NoLock: violation (expected violation; 334 distinct states found)
OK    TwoDayPayment_NoOrderTrigger: violation (expected violation; 237 distinct states found)
OK    TwoDayPayment_PaymentDayOnly: violation (expected violation; 230 distinct states found)
---- 13/13 configs matched their EXPECT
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

This package fixes causes 2, 3, 4, 5, 14 and 15 in the import. Section 8 gives the details. Cause 1 needs no
code change: each live total leaves out the rows with an `adjustment_type`. The other causes stay open.

The daily entry does not depend on causes 1, 10, 13, 16, 17, 18 and 21. The other causes need a fix in the sync.
The difference line shows causes 6, 8 and 11 for a register that sends payments.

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

1. **Delivery markup.** The default is the sales account. The owner confirmed on 2026-12-24 that it counts as sales.
2. **Square deposit match.** The adapter leaves out tips and uses the UTC date. Its tests fix the UTC
   date, and the rule is off by default. Do not turn it on before a fix.
3. **Package 9:** a new brand map does not post old days again. "Post now" does.
4. **Driver tips of old days.** A full Focus rollup of an old day also moves its driver tips out of sales.
   It does this without the confirmed repair.

## 8. Import errors (second part)

### Success criteria

| # | Criterion | Test |
|---|---|---|
| D1 | An open Focus check is not a sale. The same open check in three daily files gives no sale, tax, tip, discount or payment. | `82_focus_check_days`, `focusRepeatedChecks` |
| D2 | A closed check counts one time, on its business day, also after an import of an old day again. | `82_focus_check_days`, TLC `AtMostOnce`, `NotLost` |
| D9 | A closed check that only a later file has counts in the first such file. No closed check is lost. | `82_focus_check_days`, TLC `NotLost`, `RightDay` |
| D10 | The sales of a check are equal to the register: total less tax. One line named "Register correction" holds the difference. | `82_focus_check_days` |
| D3 | A line or a check that left the file of a day does not count. | `82_focus_check_days` |
| D4 | A Toast refund is in dollars. A tip refund reduces the tips, not the sales. | `82_toast_refunds` |
| D5 | A Toast service charge arrives. A void order does not count. A tip with no payment status counts. | `82_toast_refunds` |
| D6 | A driver tip is never revenue. The delivery markup has one sale type for each source. | `82_sales_types` |
| D7 | The day shows the total of the register beside our total. | `82_sales_types` |
| D8 | The owner sees a read-only report. A repair has a preview and needs a confirm. | `82_focus_check_days`, `82_toast_refunds` |

### The rule for a Focus check

1. A check with no `TimeClosed` is open. It is not a sale.
2. A closed check counts in one file, and only one. Rules 3 to 5 choose the file.
   Two files can write the same time in different formats. The rule compares the time, not the text.
3. The first choice is the file of the business day of the close. A close before 06:00 counts in the
   file of the day before, if that file has the check. A later close counts in the file of its own date.
   If only the file of the day before has it, that file counts.
4. If no file of rule 3 has the check, the first later file counts. Online orders can reach the file some
   days after the close. The register also counts such a check in the later file.
5. If only earlier files have the check, the last one counts. The check moves when a better file arrives.
6. A store with no `TimeClosed` in any file has no open checks. Then each check counts one time, in its
   last file. The identity is the check ID plus `TimeOpened`. The repair preview shows such a store in
   `focus_no_close_times`. After the first close time, rules 1 to 5 apply to the store.

Rule 3 covers a check that crosses midnight, for each type of store. A store whose day ends after
midnight has the check in the earlier file only. A store whose day ends at midnight has it in the later file only.

**A correction of the first version.** The first version left out a check that no file of its day has. It
expected this check in a different file and did not look for it. The report of the register showed the error.

**Identity.** Between two files, the identity is `TimeOpened` plus `TimeClosed`, to the second. It does not
use the check ID, because Focus can give an old check a new ID. Inside one file, two checks always
count as two. The station is stored only as information, because old rows do not have it.

**Register correction.** The file has no quantity for an item, and a refund line has the price of a sale.
So the lines can differ from the check. The rollup adds one sale line for the difference between the lines
and `total` less `tax_amount`. The line has the group of the largest item, so it gets the same sale type.
A check with a total of 0 and no payment gets no line. A day before `check_rule_from` gets no line.

**File order.** Each row keeps the time of its file in `feed_fetched_at`. An older file never writes over
a newer file, also when two imports run at the same time.

**Old days.** `focus_connections.check_rule_from` is the first day of the rule. The migration sets it to the
current date for each existing connection. Only `repair_pos_import(..., true)` moves it back.

**Preview of the repair.** The preview makes the change, reads the totals and rolls all of it back. So it
shows what the confirm does: the total before and after, for each sale type. It is slow for a
large restaurant. Give a late `p_from` first, and then go back in steps. Nobody ran it on real data.

**The day of a Toast refund.** Toast sends `refundBusinessDate`. The refund counts on that day, also for a payment of an
older month. Without a correct date it counts on the day of the payment. When the rollup reads an old
payment again, its refund moves from the day of the payment to the day of the refund.

**Toast payments.** A payment with the status DENIED, VOIDED, AUTHORIZED, CANCELLED, ERROR, OPEN or PROCESSING_VOID is not
money to collect, and its tip is not owed. A cash payment has no status and counts. A gift card payment
with the status AUTHORIZED also counts (section 9).

**Toast refunds.** `refundAmount` does not include the tip. `tipRefundAmount` reduces the tips owed, not the sales.
Three old pgTAP files gave the refund in cents. Only their input changed to dollars.
Two old Focus files got a close time in their input, because an open check is not a sale.
Their check totals now also agree with their own lines.

### The other registers

- **Toast:** one order has one GUID and one row (`toast_orders_restaurant_id_toast_order_guid_key`). It cannot repeat.
- **Square, Clover, Revel, Shift4:** the key is the restaurant and the ID of the register. They cannot repeat.
- **Focus daily report** (the older import): it reads totals of the register, not checks.

### Model

`specs/tla/focus-check-days`, command `tlc.sh all specs/tla/focus-check-days`:

```text
OK    FocusCheckDays: pass (expected pass; 2635948 distinct states found)
OK    FocusCheckDays_NoCloseRule: violation (expected violation; 188 distinct states found)
OK    FocusCheckDays_NoCopies: violation (expected violation; 6156 distinct states found)
OK    FocusCheckDays_NoLateFiles: violation (expected violation; 781 distinct states found)
OK    FocusCheckDays_NoOneFileRule: violation (expected violation; 6477 distinct states found)
---- 5/5 configs matched their EXPECT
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

### Green

| Command | Result |
|---|---|
| `dev-tools/accounting-db.sh test '82_*'` | `8 of 8 files pass` |
| `dev-tools/accounting-db.sh test '83_*'`, after a reset | `1 of 1 files pass` |
| `dev-tools/accounting-db.sh test` | `282 of 283 files pass`, see below |
| `tlc.sh all specs/tla/focus-check-days` | `4/4 configs matched their EXPECT` |
| `tlc.sh all specs/tla/ledger-sales-day` | `6/6 configs matched their EXPECT` |
| `npm run typecheck` and `npx tsc -p tsconfig.app.json --noEmit` | 0 errors |
| `npm run lint` | `140 problems (0 errors, 140 warnings)` |
| `npx vitest run` | `1150 passed, 1 skipped (1151)` files, `15040 passed, 2 skipped (15042)` tests |

**The one file that can fail.** `83_ledger_reports.test.sql` (package 3) can become very slow in a full run.
Autovacuum runs while the ledger tables are empty and records 0 rows. The test then adds 1,200 entries in one
transaction, and the planner uses a nested loop. The file passes in 2 seconds after a reset. One line after
the insert of line 179 fixes it: `ANALYZE journal_entries, journal_entry_lines, chart_of_accounts;`.
In the same bad state, the file fails without this line (2 of 2 runs) and passes with it in 0.8 seconds. Package 2 does not change the file.

**Browser.** A chef adds a sale, the day waits, and the owner accepts it. The day then posts. The owner turns off the old
gift card account after the dialog. A manager does not see that panel. The page fits 390 pixels.

### After the merge of packages 1, 3, 4, 5, 6, 7 and 9

Red, `82_sales_brands.test.sql` with the real `resolve_segment`: 10 of 14 tests failed. For example, the discount of
a brand item gave `have: 0`, `want: -10.00`. One of the 10 also had a wrong expected column (`amount`, not `direct_amount`).

| Command | Result |
|---|---|
| `dev-tools/accounting-db.sh test '82_*'` | `9 of 9 files pass` |
| `dev-tools/accounting-db.sh test` | `306 of 310 files pass`. The same 4 files fail on the integration branch without this package. |
| `npx vitest run` | `1179 passed, 1 skipped (1180)` files, `15314 passed, 2 skipped (15316)` tests |
| `tlc.sh all`, both models | `6/6` and `4/4 configs matched their EXPECT` |

**Edge runtime.** The real Focus sync code ran in the local edge runtime with an invented file. The same open check
in three files gave one sale at each step. After the close, it stayed one sale on the closing day.

### After the review of the life of a deposit

Model: `specs/tla/ledger-card-deposit`, 7 of 7 configs as expected.

Red: 18 of the first 23 tests of `82_card_deposit_life` failed on the old code. The old code also gave these results:
a balance of -1.00 after a late refund, `before_start` for a deposit that crosses the start date, and a fee of 3.50 in
place of 4.00 after a close.

Tests that changed, with the reason:

- `82_card_deposits`: four tests stated the old rule "a deposit with no match is reversed". That rule was the error.
- `82_sales_registers`: the owner now selects both registers before the post.
- `82_focus_check_days`, `82_toast_refunds`, `82_sales_day_posting`: the confirm now sends the token of a preview.

| Command | Result |
|---|---|
| `dev-tools/accounting-db.sh test '82_*'` | `11 of 11 files pass` |
| `dev-tools/accounting-db.sh test` | `308 of 312 files pass`. The 4 files are the same as before: `84_bank_account_links`, `86_closed_month_posting`, `86_reconcile`, `86_reconcile_changes`. |
| `npx vitest run` | `1179 passed, 1 skipped (1180)` files, `15316 passed, 2 skipped (15318)` tests |
| `tlc.sh all specs/tla/ledger-card-deposit` | `7/7 configs matched their EXPECT` |
| 6 rounds: the cron job and two users post 30 new days at the same time | 30 entries in each round, no deadlock |

### After the second review of the deposits

Models: `specs/tla/ledger-card-deposit` 13 of 13 and `specs/tla/ledger-sales-day` 9 of 9 configs as expected.

Red: 27 tests of `82_card_deposit_review` failed on the old code, and 2 stopped with an error. Green: 44 of 44.

| Check with real sessions | Old code | New code |
|---|---|---|
| Cron run with 7,300 posted deposits and no change | 14,194 ms | 7 ms |
| Cron run with 14 changed deposits | 15,209 ms | 88 ms |
| The owner turns a register off while the poster runs (2 cases) | the entry stays in 2 of 2 | the entry reverses in 2 of 2 |
| 25 match refreshes against 400 batches of bank line locks | 38 deadlocks | 0 |

Tests that changed: three assertions of `82_card_deposits` stated that cron posts again after a person clears the category.

### After the third review of the deposits

Three reviews found the same class of fault: a later refresh reversed a correct deposit. The cause was one design choice. The
plan compared a posted deposit with the match of now. The post now saves its own facts, and the plan compares with these.

Models: `specs/tla/ledger-card-deposit` 13 of 13 configs as expected. `CardDepositLife_EngineDecides` is the old design, and
TLC finds the fault in it (`OwnChangeOnly`).

Red: 29 of 35 tests of `82_card_deposit_snapshot` failed on the old code. Green: 35 of 35.

`82_card_deposit_random` runs 4 random series of 15 events on 28 sales days, and checks 4 rules after each event. 48 more series
passed. The random events found one more fault: a day whose register rows went away kept its old expected amount.

| Check | First version | Now |
|---|---|---|
| The list of the owner with 1,000 open lines | 67 s | 1.8 s |
| A refresh of 14 days, with 200 payments on each day | not measured | 39 ms |
| Refresh, two posters, the settings, the register choice and bank writes at the same time | not measured | 0 deadlocks |

Tests that changed:

- `82_card_deposit_review` counted only one of two deposits that wait. It now needs both on the list.
- `82_card_deposits` expected that a cleared line with no match leaves the list. The line still waits, so it stays.
- `82_card_deposits` gets card sales for one hand-made day, because a deposit reverses when its sales are gone.

### After the fourth review of the deposits

Models: `specs/tla/ledger-card-deposit` 14 of 14 configs as expected. The owner can now turn the rule off and on in the model.

Red: with the rule off, a refund of 50.00 left the old entry, and a refund of 10.00 left -10.00 with no message. The file
`82_card_deposit_rule_off` stopped after 7 failures. Green: 26 of 26.

The first run of a restaurant with 365 sales days, 150 payments on each day, and 365 deposits:

| Step | Time |
|---|---|
| Sales days: 2 runs of the job | 5.0 s |
| Match: 1 run of the job | 2.2 s (23.7 s before the days went in ranges) |
| Deposits: 4 runs of the job | 5.4 s |
| Each later run with no change | 0.13 s or less |

363 deposits posted. The list showed the other 2, because each one fits more than one day.

Tests that changed: `82_card_deposits` and `82_sales_review` make match items by hand. Their paid days now also have card payments,
because a posted deposit reads the register rows.

## 9. Cash change, and orders that are paid on a different day

Migration: `supabase/migrations/20261228010000_sales_day_change_and_deposits.sql`.
Design: [2026-12-26-sales-posting-false-differences-design.md](../../superpowers/specs/2026-12-26-sales-posting-false-differences-design.md).
All amounts in this section are invented.

### Success criteria

All pgTAP tests of this section are in `82_sales_change_and_deposits`.

| # | Criterion | Test |
|---|---|---|
| E1 | A Focus day with cash and change posts with a difference of zero. "Cash to deposit" has no change in it. | pgTAP |
| E2 | On a check with a gift card and cash, the change comes from the cash only. | pgTAP |
| E3 | An over-payment on a card and a cash shortage still show. The change of one check does not hide the shortage of a different check. | pgTAP |
| E4 | `Next $1` and `Tender Even` are cash with no choice of the owner. The choice of the owner still wins. | pgTAP |
| E5 | A prepaid Toast order gives no difference on the payment day and on the order day. The customer deposits go back to zero. | pgTAP |
| E6 | The card deposit match agrees with the card money of the payment day. | pgTAP |
| E7 | A Toast order that is paid after its day gives no difference on the two days. | pgTAP |
| E8 | A change of the payment or of the order makes both days due, also when the two changes run at the same time. | pgTAP, TLC `BothDaysAgree` |
| E9 | A Toast gift card payment counts, with its tip. A credit card with the status `AUTHORIZED` does not. | pgTAP |
| E10 | An order with no payment still shows as a difference. | pgTAP |
| E11 | The screen shows the two accounts. A day with cash change and a prepaid order post, and a cash shortage waits. | `sales-posting.spec.ts` |

### Focus: the cash change

The amount of a cash payment is the cash that the customer gave. The feed has no field and no row for the
cash change. So the entry calculates it for each check:

`cash change = the smaller of (the cash of the check) and (all payments - total - tips)`

The result is never less than zero. A refund check gives no cash change.

- Example: a check of 6.50 with a payment of 10.00 has a change of 3.50. The cash to deposit is 6.50.
- Only a payment with the kind `cash` gives change. A card and a gift card keep their amount.
- When the payments are lower than the total, there is no change. The shortage shows.
- A check with a total of 0.00 has two cases. From the day of `check_rule_from`, the sales are also 0.00 (section 8),
  so all the cash is change. Before that day, the lines of the check count as sales, so the cash is not change.
- `Next $1` is the button for the next full dollar. `Tender Even` is the button for the exact amount. Both are
  always cash in the data: they have no card number and no tip.
- Limit: a check cannot show that the cashier kept or gave too much change. The feed does not have the cash count.

### Toast: an order that is paid on a different day

The sale stays on the order day, because the store earns it on that day. The money stays on the payment day,
because the bank deposit is for that day. An account holds the amount between the two days.

| Case | Payment day | Order day |
|---|---|---|
| Paid before the order day | Debit card or cash, credit `customer_deposits` | Debit `customer_deposits`, credit sales and tax |
| Paid after the order day | Debit card or cash, credit `customer_receivable` | Debit `customer_receivable`, credit sales and tax |

- `customer_deposits` is a liability: the store owes the order. `customer_receivable` is an asset: the customer owes the money.
- The amount has no tip. The import writes the tip on the payment day, and `tips_payable` gets it there.
- `toast_two_day_payments` gives the rows of both days from one rule, so the two entries always have the same amount.
- `deposit_match_source_toast` and `deposit_match_source_focus` do not change. They already read the payment day and the full card amount.
- A restaurant needs the two accounts only when it has such an order. Until then no day waits. The "Accounts" tab suggests both.
- **Void order.** Its payment moves nothing. The payment day shows the money as a difference until a person decides. A
  refund does not clear it: the refund day posts on its own, with the refund in the account "Refunds". The two amounts
  then need one journal entry of a person.
- **A day with no sale.** A payment day can have a prepaid order and no sale. The start of sales posting makes it due too.
  The list of payment names also reads it.
- **Closed month.** When one of the two days is in a closed month, that day waits with `waiting_closed_month` and the other day posts.
- **Month end.** The checklist shows the balance of the two accounts with the other clearing accounts. An order of the next month is a normal balance.
- **Start date.** When one of the two days is before the start date, only the other day posts. Then the account keeps
  the amount. Put it in the opening balance.
- **The lock.** The trigger of a payment locks the row of its order until the commit. Without the lock, a void that
  runs at the same time does not see the payment, and the payment day keeps an old entry (`TwoDayPayment_NoLock`).

### Toast days with payments that are lower than the sales

There are three causes:

1. **A check that has no settled payment.** Toast sends it as open, with no payment or with a denied one. The sale is in the
   books and the money is not there. This is a real difference, so it stays. The owner closes the check in Toast or accepts the difference.
   When the customer pays later, the case "paid after the order day" clears it.
2. **A gift card payment.** Toast keeps the status `AUTHORIZED` for the type `GIFTCARD`. The entry read this status as "no money".
   `toast_payment_is_settled(status, type)` now counts it, in the entry and in the tip rows of the import.
3. **An order that is paid later.** See the table above.

The 25 hour window of the import does not write the gift card tip of an older day. That day then shows the tip as a difference,
until a Toast sync of that day runs again.

### Test output

| Command | Result |
|---|---|
| `82_sales_change_and_deposits`, before the migration | Fails from test 1 (for example: have `3.50`, want `0.00`) |
| `82_sales_change_and_deposits`, after the migration | 68 of 68 |
| All pgTAP files | 349 of 349 files pass |
| `tlc.sh all specs/tla/ledger-sales-day` | 13/13 configs matched their EXPECT |

With two sessions, a void waited for the commit of the payment, and then it marked the payment day.

`82_sales_registers` changed in one place: its Focus checks now have a total. A real check always has one.
