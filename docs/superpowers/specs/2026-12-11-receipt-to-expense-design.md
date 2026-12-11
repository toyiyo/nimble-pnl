# Receipt import: also add as expense — design

Date: 2026-12-11
Status: draft for approval
Text style: STE-aligned (docs/STE100_STYLE.md)

## Problem

A user scans a vendor invoice (for example Sysco or Restaurant Depot) on the
receipt import screen. The items go to inventory. The same invoice is also a
bill, but it does not go to the financials. The user must then add it again on
the Expenses page. This is double work, and the user can forget it.

## Goal (v1)

On the receipt review screen, let the user also create one expense from the
receipt, with one click. The expense uses the data that OCR already read.
The Expenses page and the add-expense flow do not change.

Out of scope:

- A split of one receipt into many categories (one category per receipt).
- The reverse flow (expense invoice → inventory).
- A bulk backfill for old receipts. (One receipt at a time is possible, see
  "Recovery path".)
- OCR of an invoice number on the receipt path.

## Facts about the current code

- An expense is one row in `pending_outflows`: `vendor_name` (NOT NULL),
  `category_id`, `payment_method` in `('check','ach','other')`, `amount`
  (NOT NULL), `issue_date` (NOT NULL), `reference_number`, `status`
  (`supabase/migrations/20251107141500_pending_outflows.sql:2-20`).
- The add-expense sheet creates an expense with one plain insert into
  `pending_outflows` (`src/hooks/usePendingOutflows.tsx:79-93`). No other
  table changes.
- The add-expense sheet uses `payment_method = 'other'` as the default
  (`src/components/pending-outflows/AddExpenseSheet.tsx:34`).
- The add-expense sheet picks a category with `SearchableAccountSelector`,
  filtered to `['expense', 'asset', 'cogs']`
  (`src/components/pending-outflows/AddExpenseSheet.tsx:499-504`).
- The insert RLS policy on `pending_outflows` is
  `user_has_capability(restaurant_id, 'edit:pending_outflows')`
  (`supabase/migrations/20260120100100_update_rls_for_collaborators.sql:201-202`).
- A trigger rejects a `category_id` from another restaurant
  (`supabase/migrations/20260522120000_pending_outflows_category_same_restaurant.sql:35-39`).
- Unmatched open expenses go into the expense totals
  (`src/lib/expenseDataFetcher.ts:136-149`: status in pending/stale, and
  `linked_bank_transaction_id IS NULL`). After a bank match, the bank
  transaction carries the amount, so the money counts one time.
- COGS uses one method only: `inventory` or `financials`
  (`src/hooks/useUnifiedCOGS.tsx:47-67`). The `financials` method reads
  bank transactions, splits, and pending outflows
  (`src/hooks/useCOGSFromFinancials.tsx:23`). The `inventory` method reads
  inventory usage. A legacy `'combined'` value is normalized away
  (`src/hooks/useFinancialSettings.tsx:8`, `:152`).
- `receipt_imports` has `vendor_name`, `total_amount`, `purchase_date`,
  `status` (`src/hooks/useReceiptImport.tsx:31-49`). It has no invoice
  number column. The receipt OCR prompt does not ask for an invoice number
  (`supabase/functions/process-receipt/index.ts:276-278`).
- The import button is in `ReceiptStatusBar`
  (`src/components/ReceiptMappingReview.tsx:611-624`). It calls
  `handleBulkImport` (`src/components/ReceiptMappingReview.tsx:516-543`),
  which calls `bulkImportLineItems` and then `onImportComplete()`.
- `bulkImportLineItems` sets `status: 'imported'` on the receipt
  (`src/hooks/useReceiptImport.tsx:877`).
- `onImportComplete` on the receipt page closes the review and reloads the
  list (`src/pages/ReceiptImport.tsx:42-45`).
- The review keeps the receipt in local state, not in React Query
  (`src/components/ReceiptMappingReview.tsx:136`, `:209`).
- Roles that can import receipts but cannot edit expenses:
  `operations_manager`, `chef`, `collaborator_inventory`,
  `collaborator_operations_manager`. Roles with both: `owner`, `manager`
  (`src/lib/permissions/definitions.ts`, `ROLE_CAPABILITIES`, line 23 on).
- The UI checks capabilities with `usePermissions().hasCapability(...)`
  (`src/pages/Expenses.tsx:14`, `:97`).
- The default chart of accounts has `5100 Food Cost`, type `cogs`, subtype
  `food_cost` (`src/lib/chartOfAccountsUtils.ts:94`).

## Decisions

1. **COGS double count.** There is no double count. COGS uses one method at a
   time (`src/hooks/useUnifiedCOGS.tsx:47-67`). With `inventory`, the
   expense does not go into COGS. With `financials`, the expense is the
   purchase cost, and inventory usage does not go into COGS. The expense
   page total includes the expense. This is correct: it is money that the
   restaurant spends.
2. **Card payments.** The payment method picker shows `Check`, `ACH`, `Other`
   (same as the add-expense sheet). Default is `Other`. A card purchase uses
   `Other`. The card transaction arrives from the bank feed later. The
   existing match flow links the two. Then only the bank transaction counts.
3. **Checkbox default.** Off. The user turns it on for each receipt.
4. **Invoice number.** Optional text field, empty at the start. OCR does not
   read it on this path (v2 item).
5. **Who sees the option.** Only a user with `edit:pending_outflows`. Other
   roles see no change.

## Design

### Database

One migration:

1. Add `receipt_imports.pending_outflow_id UUID NULL REFERENCES
   pending_outflows(id) ON DELETE SET NULL`. Add a partial unique index on
   `pending_outflow_id WHERE pending_outflow_id IS NOT NULL`, so one expense
   links to one receipt only.
2. Add RPC `create_expense_from_receipt(p_receipt_id uuid, p_vendor_name
   text, p_amount numeric, p_issue_date date, p_category_id uuid,
   p_payment_method text, p_reference_number text) RETURNS uuid`.
   - `SECURITY INVOKER`. RLS of both tables applies, so the RPC needs no
     own role check. `SET search_path = public`.
   - Read `restaurant_id` of the receipt. If no row is visible, raise
     `receipt not found`.
   - Check the input: vendor not blank, amount > 0, date not null.
   - Insert one `pending_outflows` row with the receipt `restaurant_id`.
   - Run `UPDATE receipt_imports SET pending_outflow_id = <new id> WHERE
     id = p_receipt_id AND pending_outflow_id IS NULL`.
   - If the update changes 0 rows, raise `receipt already has an expense`.
     The raise rolls back the insert. So a double click or a second tab
     cannot make two expenses.
   - Return the new expense id.
   - `REVOKE ... FROM PUBLIC, anon; GRANT EXECUTE ... TO authenticated`.

If the user deletes the expense, `ON DELETE SET NULL` clears the link. The
receipt then shows the option again.

TLA+: not applicable. The link is one conditional `UPDATE ... WHERE
pending_outflow_id IS NULL` inside the same transaction as the insert. There
is no read-then-write across statements on the guarded column, no retry
loop, and no cron writer.

### Client

1. `ReceiptImport` type and `RECEIPT_IMPORT_COLUMNS` select string get
   `pending_outflow_id` (`src/hooks/useReceiptImport.tsx:31-49`, `:117-118`).
2. New pure helper `src/lib/receiptExpense.ts`:
   - `pickDefaultExpenseCategoryId(accounts)`: the active `cogs` account
     with code `5100`; else the first active `cogs` account with subtype
     `food_cost`; else `null`.
   - `buildReceiptExpenseDraft(receipt, defaultCategoryId)`: vendor,
     amount (`total_amount`), date (`purchase_date`), category, payment
     method `other`, reference empty.
   - `validateReceiptExpenseDraft(draft)`: returns field errors (vendor
     blank, amount ≤ 0 or empty, date empty).
3. New hook `src/hooks/useCreateExpenseFromReceipt.ts`: a React Query
   mutation that calls the RPC. On success, it invalidates
   `['pending-outflows']` and shows a toast. The caller puts the returned id
   into the local `receiptDetails` state.
4. New component `src/components/receipt/ReceiptExpenseSection.tsx`.
   It shows under the vendor and date section of the review card.
   - Hidden when `hasCapability('edit:pending_outflows')` is false.
   - **Linked state** (`pending_outflow_id` is set): one line, "Added to
     expenses", with a link to `/expenses`.
   - **Before import**: a `Checkbox` "Also add as expense" (default off).
     When on, the fields show: amount, category
     (`SearchableAccountSelector`, same filter as the add-expense sheet),
     payment method (`Select`), invoice # (`Input`). Vendor and date come
     from the existing fields above. They are not repeated.
   - **After import, no expense** (recovery path): a button "Add as
     expense". It opens the same fields and a "Save expense" button.
   - Labels use `<Label htmlFor>`. Errors show under each field.
5. `ReceiptMappingReview.handleBulkImport`: when the checkbox is on, check
   the draft first. If it is not valid, show the errors and do not import.
   After `bulkImportLineItems` succeeds, await the mutation, then call
   `onImportComplete()`. If the mutation fails, show an error toast, reload
   `receiptDetails`, and do not call `onImportComplete()`. The review stays
   open in the "after import" state, so the user sees the recovery path.
   The import stays done.

### Recovery path

The import and the expense are two requests. The import can succeed and the
expense can fail. The receipt then has no `pending_outflow_id`, and the
section shows "Add as expense". This also lets a user add an expense for an
old receipt, one receipt at a time.

## Tests

- Unit (`tests/unit/receiptExpense.test.ts`): default category choice,
  draft from receipt (null total, null date), validation.
- Unit (`tests/unit/useCreateExpenseFromReceipt.test.ts`): RPC call
  arguments and cache invalidation.
- pgTAP (`supabase/tests/create_expense_from_receipt.test.sql`): creates
  one expense and links it; second call raises and leaves one expense;
  a user without `edit:pending_outflows` (chef) gets an RLS error; a
  receipt of another restaurant raises `receipt not found`; bad amount
  raises; expense delete clears the link.
- E2E (`tests/e2e/receipt-to-expense.spec.ts`): owner opens a seeded
  receipt, turns on the checkbox, imports, and sees "Added to expenses".
  The expense shows on the Expenses page with the receipt total.

## Risks

- OCR total can be wrong. The amount field is editable before save.
- A user can still add the same invoice by hand on the Expenses page. v1
  does not detect this.
