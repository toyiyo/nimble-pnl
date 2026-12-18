# Receipt import: also add as expense — design

Date: 2026-12-11
Status: draft for approval (revision 2, after Phase 2.5 design review)
Text style: STE-aligned (docs/STE100_STYLE.md)

## Problem

A user scans a vendor invoice (for example Sysco or Restaurant Depot) on the
receipt import screen. The items go to inventory. The same invoice is also a
bill, but it does not go to the financials. The user must then add it again on
the Expenses page. This is double work, and the user can forget it.

## Goal (v1)

On the receipt review screen, let the user also create one expense from the
receipt. The expense uses the data that OCR already read. The Expenses page
and the add-expense flow do not change.

Out of scope:

- A split of one receipt into many categories (one category per receipt).
- The reverse flow (expense invoice → inventory).
- A bulk backfill for old receipts. (One receipt at a time is possible, see
  "Recovery path".)
- OCR of an invoice number on the receipt path.
- Detection of the same invoice added by hand on the Expenses page.

## Facts about the current code

Expenses:

- An expense is one row in `pending_outflows`: `vendor_name` (NOT NULL),
  `category_id`, `payment_method` in `('check','ach','other')`, `amount`
  `NUMERIC(15,2)` (NOT NULL), `issue_date` (NOT NULL), `reference_number`,
  `status` (`supabase/migrations/20251107141500_pending_outflows.sql:2-20`).
- The add-expense sheet inserts one `pending_outflows` row
  (`src/hooks/usePendingOutflows.tsx:79-93`). Then it links the OCR upload
  to the expense: `expense_invoice_uploads.pending_outflow_id`
  (`src/components/pending-outflows/AddExpenseSheet.tsx:222-233`). That FK is
  `ON DELETE SET NULL`
  (`supabase/migrations/20260115000000_add_expense_invoice_uploads.sql:5`).
  The new receipt link copies this precedent.
- The add-expense sheet uses `payment_method = 'other'` as the default
  (`src/components/pending-outflows/AddExpenseSheet.tsx:34`). It picks a
  category with `SearchableAccountSelector`, filter
  `['expense', 'asset', 'cogs']` (`AddExpenseSheet.tsx:499-504`).
- A user voids an expense with `status: 'voided'`. The row stays
  (`src/hooks/usePendingOutflows.tsx:126-133`).
- `pending_outflows` RLS: INSERT needs
  `user_has_capability(restaurant_id, 'edit:pending_outflows')`
  (`supabase/migrations/20260120100100_update_rls_for_collaborators.sql:201-202`).
- A trigger rejects a `category_id` of another restaurant with
  `foreign_key_violation`
  (`supabase/migrations/20260522120000_pending_outflows_category_same_restaurant.sql:24-28`,
  trigger at `:35-39`).

Totals and COGS:

- Expense totals count open, unmatched expenses only: status in
  pending/stale and `linked_bank_transaction_id IS NULL`
  (`src/lib/expenseDataFetcher.ts:136-149`).
- COGS uses one method only: `inventory` or `financials`
  (`src/hooks/useUnifiedCOGS.tsx:47-67`). A legacy `'combined'` value is
  normalized away (`src/hooks/useFinancialSettings.tsx:8`, `:152`).
- The `financials` COGS reader uses the same open, unmatched filter on
  `pending_outflows` (`src/services/cogsFetch.ts:90-94`).
- The auto-link and match suggestion logic selects open outflows by status
  and `linked_bank_transaction_id IS NULL`. It has no `payment_method`
  filter (`supabase/migrations/20260830130000_auto_link_categorized_eligibility.sql:110-114`,
  `supabase/migrations/20260830100400_suggest_matches_per_transaction_rank.sql:52-98`).
- A match suggestion needs a user confirm. The confirm and unlink mutations
  invalidate six query keys through `invalidatePendingOutflowMatchQueries`
  (`src/hooks/usePendingOutflows.tsx:64-74`).

Receipts:

- `receipt_imports` has `vendor_name`, `total_amount`, `imported_total`,
  `purchase_date`, `status` (`src/hooks/useReceiptImport.tsx:31-49`). The
  select list is `RECEIPT_IMPORT_COLUMNS` (`useReceiptImport.tsx:117-118`).
- `receipt_imports` has no invoice number column. The receipt OCR prompt
  does not ask for one (`supabase/functions/process-receipt/index.ts:276-278`).
- `receipt_imports` RLS uses role literals, not capabilities:
  `owner`, `manager`, `operations_manager`,
  `collaborator_operations_manager`
  (`supabase/migrations/20260723120000_add_collaborator_operations_manager_role.sql:707-745`).
  A chef has no database access to receipts on purpose
  (`supabase/migrations/20260730150000_rewrite_collaborator_policies.sql:49-63`).
- The UI capabilities come from areas
  (`src/lib/permissions/areas.ts:297-305`: `expenses` grants
  `edit:pending_outflows`). `ROLE_CAPABILITIES` is a legacy fallback
  (`src/lib/permissions/definitions.ts:1-15`). So `operations_manager` can
  open receipts but has no `edit:pending_outflows` by default.
- The UI checks a capability with `usePermissions().hasCapability(...)` and
  waits for `isResolved` (`src/pages/Expenses.tsx:14`, `:97`).

Review screen:

- The Import button is in the sticky `ReceiptStatusBar`
  (`src/components/receipt/ReceiptStatusBar.tsx:98-109`), used at
  `src/components/ReceiptMappingReview.tsx:611-624`.
- `handleBulkImport` calls `bulkImportLineItems`, then `onImportComplete()`
  (`ReceiptMappingReview.tsx:516-543`). `bulkImportLineItems` sets
  `status: 'imported'` (`useReceiptImport.tsx:877`).
- `onImportComplete` on the receipt page closes the review
  (`src/pages/ReceiptImport.tsx:42-45`).
- The review keeps the receipt in local state (`ReceiptMappingReview.tsx:136`,
  set at `:212`). `loadData()` sets `loading`, revokes the file URL and
  shows a skeleton (`ReceiptMappingReview.tsx:200-213`, `:571`).
- The vendor and date fields are in the card at
  `ReceiptMappingReview.tsx:628-677`. A supplier change updates
  `receiptDetails` (`ReceiptMappingReview.tsx:462`).
- `SearchableAccountSelector` binds a label through `triggerId`
  (`src/components/banking/SearchableAccountSelector.tsx:30`, `:115`).
- The default chart of accounts has `5100 Food Cost`, type `cogs`, subtype
  `food_cost` (`src/lib/chartOfAccountsUtils.ts:94`).

## Decisions

1. **COGS double count: none.** COGS uses one method at a time
   (`useUnifiedCOGS.tsx:47-67`). With `inventory`, the expense does not go
   into COGS. With `financials`, the expense is the purchase cost, and
   inventory usage does not go into COGS.
2. **Card payments.** The picker shows `Check`, `ACH`, `Other`, the same as
   the add-expense sheet. Default is `Other`. A card purchase uses `Other`.
   The card charge comes from the bank feed later. Until the user confirms
   the match, both the charge and the open expense count in the totals
   (`expenseDataFetcher.ts:136-149`). After the confirm, only the bank
   charge counts. This is the same as for every expense today. A helper
   line under the picker says: "Card purchase? Match it when the bank
   charge arrives."
3. **Checkbox default.** Off.
4. **Invoice number.** Optional, empty at the start.
5. **Amount source.** `total_amount` is the bill total that OCR read,
   with tax. `imported_total` is the sum of imported lines only. The bill
   total is what the restaurant pays, so the expense uses it. The amount is
   editable.
6. **Who sees the option.** A user with `edit:pending_outflows`, after
   `isResolved`. RLS is the real check. By default this is owner and
   manager.
7. **Void.** A voided linked expense does not block a new one. The RPC
   allows a relink when the linked expense is `voided`. The UI treats a
   voided link as "no expense".

## Design

### Database

Migration A (`<ts>_receipt_imports_pending_outflow_link.sql`):

1. `ALTER TABLE public.receipt_imports ADD COLUMN pending_outflow_id uuid
   NULL REFERENCES public.pending_outflows(id) ON DELETE SET NULL`.
2. Trigger `receipt_imports_pending_outflow_same_restaurant`,
   `BEFORE INSERT OR UPDATE OF pending_outflow_id, restaurant_id`. It
   raises `foreign_key_violation` when the outflow belongs to another
   restaurant. Copy the pattern of
   `20260522120000_pending_outflows_category_same_restaurant.sql:9-39`
   (`SECURITY DEFINER`, `SET search_path = public, pg_temp`).
3. RPC `public.create_expense_from_receipt(p_receipt_id uuid,
   p_vendor_name text, p_amount numeric, p_issue_date date,
   p_category_id uuid, p_payment_method text, p_reference_number text)
   RETURNS uuid`, `LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET
   search_path = public, pg_temp`. Steps:
   1. Check input. Raise `22023` (`invalid_parameter_value`) for a blank
      vendor, a NULL date, or `round(p_amount, 2) <= 0`.
   2. `SELECT restaurant_id, pending_outflow_id FROM public.receipt_imports
      WHERE id = p_receipt_id FOR UPDATE`. `FOR UPDATE` applies the UPDATE
      policy. No row: raise `P0002` `receipt not found`.
   3. If `pending_outflow_id` is set and that outflow is not `voided`,
      raise `23505` `receipt already has an expense`.
   4. Insert one `pending_outflows` row: `restaurant_id` of the receipt,
      `btrim(p_vendor_name)`, `round(p_amount, 2)`, `p_issue_date`,
      `p_category_id`, `p_payment_method`,
      `NULLIF(btrim(p_reference_number), '')`. `RETURNING id` needs the
      SELECT policy (`view:pending_outflows`); owner and manager have it.
   5. `UPDATE public.receipt_imports SET pending_outflow_id = v_id WHERE id
      = p_receipt_id`. The row lock from step 2 makes this safe.
   6. Return `v_id`.
   - `REVOKE ALL ... FROM PUBLIC, anon; GRANT EXECUTE ... TO authenticated`.

Migration B (`<ts+1>_receipt_imports_pending_outflow_index.sql`,
`-- supabase: no-transaction`): `CREATE UNIQUE INDEX CONCURRENTLY IF NOT
EXISTS` on `receipt_imports(pending_outflow_id) WHERE pending_outflow_id IS
NOT NULL`. Copy the pattern of
`supabase/migrations/20260524120100_add_file_hash_indexes.sql:1-18`. It
also serves the FK lookup for `ON DELETE SET NULL`.

Delete of the expense clears the link (`ON DELETE SET NULL`). Void keeps
the link but allows a new expense (step 3).

TLA+: not applicable. The RPC locks the receipt row (`FOR UPDATE`) before
it reads the link and holds the lock to the end of the transaction. A second
call waits, then sees the link and raises. There is no cron writer and no
retry loop.

### Client

1. Regenerate `src/integrations/supabase/types.ts` (`/sync-types`).
2. `ReceiptImport` type and `RECEIPT_IMPORT_COLUMNS` get
   `pending_outflow_id` and an embed
   `pending_outflow:pending_outflows!pending_outflow_id(id, amount, status)`.
3. New pure helper `src/lib/receiptExpense.ts`:
   - `pickDefaultExpenseCategoryId(accounts)`: the active `cogs` account
     with code `5100`; else the first active `cogs` account with subtype
     `food_cost`; else `null`.
   - `initialReceiptExpenseDraft(receipt, defaultCategoryId)`: amount
     (from `total_amount`, as a string), category, `paymentMethod: 'other'`,
     `referenceNumber: ''`. Vendor and date are not in the draft.
   - `validateReceiptExpense(draft, vendorName, purchaseDate)`: returns
     field errors for `vendor`, `date`, `amount`.
   - `hasActiveExpense(receipt)`: true when the embed exists and its status
     is not `voided`.
   - `expenseErrorMessage(error)`: maps `23505` → "This receipt already has
     an expense.", `42501` → "You do not have permission to add expenses.",
     else a generic text.
4. Export `invalidatePendingOutflowMatchQueries` from
   `usePendingOutflows.tsx` and reuse it.
5. New hook `src/hooks/useCreateExpenseFromReceipt.ts`: a React Query
   mutation that calls the RPC. On success it calls
   `invalidatePendingOutflowMatchQueries`. It shows no toast. The caller
   shows one toast with `useToast`, the library of the review screen.
6. `ReceiptMappingReview` owns the draft state (`addExpense` flag and the
   draft). It resets them when `receiptId` changes. It sets the default
   category one time, when the accounts arrive, and only if the user did
   not pick one.
7. New presentational component
   `src/components/receipt/ReceiptExpenseSection.tsx`, under the vendor
   and date grid. It gets the draft, errors, `mode`, and callbacks as
   props. Modes:
   - `hidden`: no `edit:pending_outflows`, or `isResolved` is false.
   - `linked`: `hasActiveExpense`. One line: "Added to expenses · $412.80",
     and a `<Link to="/expenses">View in Expenses</Link>`.
   - `before-import`: `Checkbox id="receipt-add-expense"` with
     `<Label htmlFor>` "Also add as expense". When on, show the fields.
   - `after-import` (recovery path): a button "Add as expense". It opens
     the same fields and a "Save expense" button.
   Fields:
   - Read-only line: "Vendor: Sysco · Date: Dec 9, 2026 (change above)".
     Vendor and date errors show here with `role="alert"`.
   - Amount: `Input type="text" inputMode="decimal"`.
   - Category: `SearchableAccountSelector` with
     `triggerId="receipt-expense-category"`, same filter as the sheet. If
     there is no `cogs` account, a hint: "No food cost account. Pick a
     category or leave blank." Category can stay empty.
   - Payment method: `Select` with `SelectTrigger id`, and the card helper
     line.
   - Invoice #: `Input`.
   - Each field with an error has `aria-invalid` and `aria-describedby` to
     its error `<p id>`.
   - A form-level error (`role="alert"`) shows above "Save expense".
   - "Add as expense" and "Save expense" are disabled with a spinner and
     text while the mutation runs.
   Style (CLAUDE.md): container `rounded-xl border border-border/40
   bg-muted/30`; header `text-[13px] font-semibold`; labels `text-[12px]
   font-medium text-muted-foreground uppercase tracking-wider`; inputs
   `h-10 text-[14px] bg-muted/30 border-border/40 rounded-lg`; fields
   `grid grid-cols-1 sm:grid-cols-2 gap-4`; semantic tokens only.
8. `ReceiptStatusBar` gets an optional `importLabel`. When the checkbox is
   on, the label is "Import + add expense".
9. `handleBulkImport`, when the checkbox is on:
   1. Validate first. On errors: show them, scroll the section into view
      (`block: 'center'`), focus the first field with an error, show a
      destructive toast "Fix the expense fields before import.", and stop.
   2. Run `bulkImportLineItems`. If it fails, stop (no change).
   3. Await the mutation with the current `receiptDetails` vendor and date.
   4. Success: one toast "Imported and added $X to expenses", then
      `onImportComplete()`.
   5. Failure: call `getReceiptDetails(receiptId)` and
      `setReceiptDetails(...)` only. Do not call `loadData()`. Keep the
      draft. Set the form-level error from `expenseErrorMessage`. Do not
      call `onImportComplete()`. The section is now in `after-import` mode
      with the old values. On `23505`, the refetch shows `linked` mode.
10. "Save expense" in `after-import` mode runs the mutation, then refetches
    the details the same way (no `loadData()`), and shows a toast.

### Recovery path

The import and the expense are two requests. The import can succeed and the
expense can fail. Then the receipt has no active expense, and the section
shows "Add as expense". The same path lets a user add an expense for an old
receipt, one receipt at a time.

## Tests

- Unit `tests/unit/receiptExpense.test.ts`: default category (5100, other
  `food_cost`, none, inactive); draft with null total; validation (blank
  vendor, null date, `0`, `0.001`, text); `hasActiveExpense` (none, open,
  voided); error mapping.
- Unit `tests/unit/useCreateExpenseFromReceipt.test.ts`: RPC name and
  arguments; invalidation on success; error passes through.
- pgTAP `supabase/tests/create_expense_from_receipt.test.sql`, with
  `throws_ok(sql, errcode, msg)`:
  - Owner: creates one expense with trimmed vendor, rounded amount, NULL
    reference for blank; links it.
  - Second call raises `23505`; still one expense.
  - Relink after void works.
  - Delete of the expense sets the link to NULL.
  - `operations_manager`: raises `42501` on the INSERT; link stays NULL.
  - Chef: raises `P0002` `receipt not found`.
  - Receipt of another restaurant: raises `P0002`.
  - Category of another restaurant: raises `23503`; no link.
  - Invalid `payment_method`: raises `23514`.
  - Blank vendor, NULL date, `amount = 0`, `amount = 0.001`: raise `22023`.
  - Direct UPDATE of `pending_outflow_id` to an outflow of another
    restaurant: raises `23503`.
  - `has_function_privilege('anon', ..., 'execute')` is false.
- E2E `tests/e2e/receipt-to-expense.spec.ts`: owner opens a seeded
  receipt, turns on the checkbox, imports, sees the toast. The owner opens
  the receipt again from the history and sees "Added to expenses". The
  Expenses page shows the vendor and the receipt total.

## Risks

- OCR total can be wrong. The amount is editable.
- A user can still add the same invoice by hand on the Expenses page.
- `useChartOfAccounts` uses a 5-minute `staleTime`
  (`src/hooks/useChartOfAccounts.tsx:71`). This is over the 60-second rule,
  but it is existing behaviour, and the selector already uses it.
