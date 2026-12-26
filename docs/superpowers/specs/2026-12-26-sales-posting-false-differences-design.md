# Two false differences in Sales Posting

Date: 2026-12-26. Rule and criteria: `docs/accounting/packages/02-sales.md`, section 9.
All amounts are invented.

## Problem

1. A Focus check of 6.50 with a 10.00 bill shows 3.50 more payments than sales.
2. A customer can pay a Toast order days before its order day. The payment day then shows a positive difference.
   The order day shows an equal negative difference.
3. Some Toast days have payments that are lower than the sales.

## What the code does now

- The Focus part of `pos_sales_day_tenders` adds `focus_payments.amount` with no other rule
  (`supabase/migrations/20261226020300_sales_day_posting.sql:216`).
- The Focus parser reads the key, the name, the amount, the tip and the card digits of a payment. It reads no change
  (`supabase/functions/_shared/focusDatafeedParser.ts:149`). The sample file has no such tag
  (`tests/fixtures/focus-datafeed-sample.xml`).
- `Next $1` and `Tender Even` have no default kind (`supabase/migrations/20261226020300_sales_day_posting.sql:9`).
- From `check_rule_from`, one line makes the sales of a Focus check equal to `total - tax_amount`
  (`supabase/migrations/20261227010000_focus_late_checks.sql:129`).
- The Toast part reads `payment_date` (`supabase/migrations/20261226020300_sales_day_posting.sql:204`). The sales use
  `order_date`. The parser uses `paidBusinessDate` for the payment (`supabase/functions/_shared/toastOrderProcessor.ts:188`).
- `mark_changed_pos_payments` marks only the day of the payment
  (`supabase/migrations/20261226020200_sales_posting_schema.sql:228`). `toast_orders` has no trigger of this package.
- `toast_payment_is_settled` is false for `AUTHORIZED` (`supabase/migrations/20261226020100_toast_import_fixes.sql:14`).

## Decisions

| # | Decision | Why | Not chosen |
|---|---|---|---|
| 1 | Calculate the change for each check in `pos_sales_day_tenders`. | The entry, the totals and the list of names read one function. | A change row in the import: old days need a new import. |
| 2 | Limit the change to the cash of the check. | An over-payment on a card stays visible. | The day as a unit: it hides a shortage of a different check. |
| 3 | A new liability role `customer_deposits`. | The store has the money and owes the order. The bank deposit stays on the payment day. | Move the payment to the order day: the deposit match then does not agree. |
| 4 | A new asset role `customer_receivable` for an order that is paid later. | It is the same fault in the other direction. A debit balance in a liability is not correct at the end of a month. | One account for both. |
| 5 | Both days read `toast_two_day_payments`. | One rule gives equal amounts. | Two rules. |
| 6 | An order with no payment stays a difference. | The money is not there. | A receivable for each open check: it hides a real loss. |
| 7 | A gift card payment counts with the status `AUTHORIZED`. | Closed checks are equal to their total only with it. No bank pays a gift card, so Toast does not capture it. | |

## State and TLA+

A payment and an order are different transactions, and one change now touches two entries. The trigger list of `run-tla`
matches. Model: `specs/tla/ledger-sales-day/TwoDayPayment.tla`.

```text
OK    TwoDayPayment: pass (expected pass; 233 distinct states found)
OK    TwoDayPayment_NoLock: violation (expected violation; 334 distinct states found)
OK    TwoDayPayment_NoOrderTrigger: violation (expected violation; 237 distinct states found)
OK    TwoDayPayment_PaymentDayOnly: violation (expected violation; 230 distinct states found)
```

The planned design passes. Without the lock on the order row, the model finds a payment day with an old entry.

## Rights and data

- The new functions are for the service role and the owner of the database. `toast_payment_is_settled` has the rights of its first form.
- The migration deletes no column, table or row.
- Each Focus and Toast day of an open month is due again. A Toast day of a closed month is due when it
  has a two-day payment, or a payment and no state row.

## Limits

- A void order that is prepaid shows its money as a difference on the payment day. A refund does not clear it.
- An order with one day before the start date leaves its amount in the account. It belongs in the opening balance.
- The migration also queues a two-day payment with both days in one closed month. These days wait until the month opens.
- A gift card tip of an older day needs a new Toast sync of that day.
