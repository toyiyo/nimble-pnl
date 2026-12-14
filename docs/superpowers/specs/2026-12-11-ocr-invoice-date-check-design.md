# OCR invoice date check — design

Date: 2026-12-11
Status: approved scope (A + B + C), design for review
Branch: `claude/admiring-fermi-7esnt4`

## Problem

Users upload a vendor invoice in **Add expense**. The OCR model reads the
invoice date. Some uploads get a date from 2005 or 2007, but the invoice is
from this year. The wrong date goes into the form with no warning. The user
saves it, and the expense lands in the wrong period of the P&L.

## Current behavior (cited)

1. The prompt does not give the model a reference date. It asks only for
   `invoiceDate (date on invoice, bill date, order date)`
   (`supabase/functions/process-expense-invoice/index.ts:37`,
   `supabase/functions/process-expense-invoice/index.ts:48`).
2. The prompt does not ask for the date text as printed. The response has
   only the model's interpretation
   (`supabase/functions/process-expense-invoice/index.ts:37`).
3. The model chain is Gemini 2.5 Flash, then Llama 4 Maverick, then Gemma 3
   27B (`supabase/functions/process-expense-invoice/index.ts:80`).
4. `normalizeDate` rejects only invalid dates, future dates, and dates before
   `2000-01-01` (`supabase/functions/_shared/expenseInvoiceUtils.ts:9`).
   A 2005 date passes.
5. The server uses the file name date only when the model date is null
   (`supabase/functions/process-expense-invoice/index.ts:504`,
   `supabase/functions/process-expense-invoice/index.ts:508`).
6. The confidence for `invoiceDate` is the model's own number, clamped
   (`supabase/functions/process-expense-invoice/index.ts:524`).
7. The form shows a dotted underline and a tooltip only when the confidence
   is below `CONFIDENCE_THRESHOLD = 0.7`
   (`src/components/pending-outflows/AddExpenseSheet.tsx:35`,
   `src/components/pending-outflows/AddExpenseSheet.tsx:149`,
   `src/components/pending-outflows/AddExpenseSheet.tsx:434`).
8. The form copies the OCR date into `issue_date` with no check
   (`src/components/pending-outflows/AddExpenseSheet.tsx:185`).
9. The default `issue_date` is today in **UTC**, not in the restaurant
   time zone (`src/components/pending-outflows/AddExpenseSheet.tsx:61`,
   `src/components/pending-outflows/AddExpenseSheet.tsx:82`). In a US
   evening, this is tomorrow.
10. `handleSave` in Add expense checks only vendor and amount
    (`src/components/pending-outflows/AddExpenseSheet.tsx:211`).
11. **Edit expense** has a plain date input with no check
    (`src/components/pending-outflows/EditExpenseSheet.tsx:278`). Its
    `handleSave` checks only vendor and amount
    (`src/components/pending-outflows/EditExpenseSheet.tsx:150`).
12. `toBusinessDay(value, tz)` gives the calendar day of an instant in a
    time zone (`supabase/functions/_shared/labor/restaurantClock.ts:165`,
    re-exported by `src/lib/restaurantClock.ts`). `safeTz` maps an empty or
    invalid zone to the default zone
    (`supabase/functions/_shared/labor/restaurantClock.ts:93`). Other
    components get the restaurant zone with
    `safeTz(selectedRestaurant?.restaurant?.timezone)`
    (`src/components/EmployeeDialog.tsx:113`).
13. `src/lib/dateOnly.ts` re-exports a module from
    `supabase/functions/_shared/labor/` so that the client and the edge
    functions share one copy (`src/lib/dateOnly.ts:1`).
14. The server stores the whole parsed model response in `raw_ocr_data`
    (`supabase/functions/process-expense-invoice/index.ts:537`).
15. `processInvoice` returns the untyped `data` of `supabase.functions.invoke`
    (`src/hooks/useExpenseInvoiceUpload.tsx:173`), and `AddExpenseSheet`
    reads `result.*` with no type (`src/components/pending-outflows/AddExpenseSheet.tsx:180`).
16. Vitest already runs tests that import `supabase/functions/_shared/**`
    (`vitest.config.ts:21`), and `tsconfig.app.json:3` sets
    `allowImportingTsExtensions`.

## Likely root causes

- With no reference date, the model guesses the century or decade of a
  2-digit or faded year.
- Many invoices print other years: "Est. 2005", "Customer since 2007", a
  copyright footer. The prompt does not tell the model to ignore them.
- No code checks the result, so the model's error goes to the user.

## Decisions (from the user)

| Question | Decision |
|---|---|
| Code reads `12/03/25` as 2025, model says 2005 | Auto-fix the year. Show a note. The user can change the date. |
| "Too old" for the save confirm dialog | Older than 1 year before today. |
| Forms with the check | Add expense and Edit expense. |

## Design

### A. Prompt change

File: `supabase/functions/process-expense-invoice/index.ts`.

Change the constant `INVOICE_ANALYSIS_PROMPT` to a function
`buildInvoiceAnalysisPrompt(todayIso: string)`. Add these rules:

- "REFERENCE DATE: Today is {todayIso}. The user uploads this invoice
  today. Most invoices are dated in the last 90 days."
- "Report the date as printed. Do not change a printed year to match
  today."
- "invoiceDateRaw: the invoice date text exactly as printed, for example
  `12/03/25` or `Dec 3, 2025`."
- "A 2-digit year `YY` means `20YY`."
- "For a numeric date, use month/day order (US) unless the first number is
  greater than 12."
- "Use the invoice date or bill date. Do not use a ship date, a print date,
  a 'customer since' date, an 'established' year, or a copyright year."

`todayIso` is today in UTC. A one-day offset has no effect on these rules.

The model list does not change in this work. A model test is a separate
task (option D).

### B. Server-side date check

New pure module: `supabase/functions/_shared/invoiceDateCheck.ts`.
The module has no imports, and it uses no `Deno` or DOM globals. The edge
function imports `../_shared/invoiceDateCheck.ts` (relative, with `.ts`).
New client re-export: `src/lib/invoiceDateCheck.ts` (same pattern as
`src/lib/dateOnly.ts:1`). One copy of the rules serves the server and the
client.

Functions:

1. `parsePrintedDate(raw: string | null): ParsedDate | null`
   - Accepts `YYYY-MM-DD`, `M/D/YY`, `M/D/YYYY`, `M-D-YY`, `M.D.YYYY`,
     and month-name forms (`Dec 3, 2025`, `3 Dec 2025`, `December 03 25`).
   - Numeric order is month/day. If the first number is greater than 12
     and the second is 12 or less, the order is day/month.
   - A 2-digit year becomes `20YY`.
   - Returns `{ year, month, day, yearDigits: 2 | 4 }`, or null when the
     text has no valid calendar date.
   - Uses integer parts only. It does not use `new Date(string)`, so the
     host time zone has no effect.

2. `resolveInvoiceDate({ modelDate, raw, today }): ResolvedInvoiceDate`
   - Input guard: `modelDate` must be a string in strict `YYYY-MM-DD` form
     with a valid calendar day (integer parse). Any other value counts as
     null. `raw` counts as null when it is not a string.
   - If `parsePrintedDate(raw)` gives a date, and its month and day match
     `modelDate`, and its year is different: use the parsed year. Set
     `correction = { from: modelDate, to: fixed, raw }`.
   - If `modelDate` is null and `raw` parses: use the parsed date.
     No correction note.
   - If the month or day does not match: keep `modelDate`. Code does not
     guess between two different days.
   - Otherwise keep `modelDate`.

3. `checkExpenseDate(date: string, today: string): ExpenseDateCheck`
   - `ageDays` = whole days from `date` to `today` (date-only math with
     `Date.UTC`).
   - `level`:
     - `confirm` when `date` is before the same calendar day one year
       before `today` (Feb 29 maps to Feb 28), or after the same calendar
       day one year after `today`. Calendar math, not 365 days, so a leap
       year does not move the limit.
     - `note` when `ageDays > 90` or `ageDays < 0`.
     - `ok` in all other cases.
   - `kind`: `old` or `future` (null for `ok`).
   - `suggestedDate`: for `kind = old` with `level = confirm`, the same
     month and day in the most recent year that is not after `today`.
     Feb 29 becomes Feb 28 in a non-leap year. Null in all other cases.

Changes in `process-expense-invoice/index.ts`:

- Pass `invoiceDateRaw` from the model into `resolveInvoiceDate` before the
  `normalizeDate` call (`:504`). Then run `normalizeDate` on the resolved
  date. Keep `dateCorrection` only when the normalized result equals
  `correction.to`. Example: today 2026-12-11, raw `12/15/26`, model
  2006-12-15. The fix 2026-12-15 is in the future, so `normalizeDate`
  gives null. The server then drops `dateCorrection`, and no false note
  shows.
- Run `checkExpenseDate` on the result. When `level = confirm`, set the
  `invoiceDate` confidence to `min(model confidence, 0.5)`. The existing
  low-confidence style then shows in the form.
- When a year correction occurs, set the confidence to
  `min(model confidence, 0.69)` so that the user looks at the field.
- Add to the JSON response: `invoiceDateRaw`, `dateCorrection`
  (`{ from, to, raw } | null`), `suggestedInvoiceDate` (`string | null`).
- Store the same three values in `raw_ocr_data` as
  `{ ...parsedData, dateCheck }`. The server value comes last, so a
  `dateCheck` key from the model cannot replace it. No schema change, no
  migration.
- Export a `ProcessExpenseInvoiceResponse` interface from the shared module.
  The edge function builds its response with it. `processInvoice` in
  `src/hooks/useExpenseInvoiceUpload.tsx` returns
  `Promise<ProcessExpenseInvoiceResponse | null>`.

`normalizeDate` keeps its current rules.

### C. UI warning

New shared pieces in `src/components/pending-outflows/`:

1. `InvoiceDateNote.tsx` — shows as a full-width row (`col-span-full`)
   directly under the date grid. The date cell is one column of a 3-column
   grid (`src/components/pending-outflows/EditExpenseSheet.tsx:275`), which is
   too narrow for a note with a button at 375 px.
   - Year correction (Add expense only):
     muted text, `text-[13px] text-muted-foreground`:
     "Year read as 2025 from “12/03/25”."
   - `level = note`, `kind = old`: amber note,
     "This invoice is 5 months old. Check the date."
   - `level = note`, `kind = future`: amber note,
     "This date is in the future. Check the date."
   - `level = confirm`: amber note, "This invoice is dated Dec 3, 2005,
     21 years ago. Check the year." plus a button
     "Use Dec 3, 2026" when `suggestedDate` exists (today 2026-12-11).
   - A wrapper with `role="status"` stays mounted all the time. Only its
     content changes, so a screen reader announces the change. The note
     text changes only when the `level` or `kind` changes, not on each key
     press.
   - The date input has `aria-describedby` that points to the note. The
     Edit date input gets an `id`, and its `<Label>` gets `htmlFor`
     (`src/components/pending-outflows/EditExpenseSheet.tsx:277`).
   - Amber style follows CLAUDE.md:
     `bg-amber-500/10 border border-amber-500/20 rounded-lg p-2.5`, text
     `text-[13px] text-foreground`, an amber `AlertTriangle` icon with
     `aria-hidden`. The "Use …" button has `type="button"`.

2. `ExpenseDateConfirmDialog.tsx` — a shadcn `AlertDialog`.
   - Title: "Check the invoice date".
   - Text: "This invoice is dated Dec 3, 2005. That is more than 1 year
     ago. Is this date correct?"
   - Buttons: "Use Dec 3, 2026" (when a suggestion exists), "Keep
     Dec 3, 2005", "Cancel". "Cancel" closes the dialog and keeps the
     sheet open.
   - "Use …" saves with the suggested date and also changes `issue_date`
     in the form. "Keep …" saves with the current date.
   - The buttons call `e.preventDefault()`, because `AlertDialogAction`
     closes the dialog at once (`src/components/ui/alert-dialog.tsx:79`).
     The dialog closes after the save succeeds. All three buttons are
     disabled while the save runs.
   - Radix keeps the first focus on Cancel, so Enter cannot save the old
     date by accident.
   - Style: `AlertDialogTitle` `text-[17px] font-semibold`,
     `AlertDialogDescription` `text-[13px] text-muted-foreground`. "Use …"
     is the primary button, "Keep …" is the outline button.
   - One dialog instance per sheet (single dialog pattern). The Edit sheet
     already puts an AlertDialog inside the Sheet
     (`src/components/pending-outflows/EditExpenseSheet.tsx:204`).

3. `useExpenseDateCheck(issueDate)` hook in `src/hooks/`.
   - Reads the restaurant time zone with
     `safeTz(selectedRestaurant?.restaurant?.timezone)` and today with
     `toBusinessDay(new Date(), tz)`. One module owns the zone rule.
   - Returns the `checkExpenseDate` result. Returns `ok` for an empty date.

Changes in `AddExpenseSheet.tsx`:

- Show `InvoiceDateNote` under the date input.
- Keep `dateCorrection` from the OCR result in state. Clear it when the
  user changes the date or resets the sheet.
- Change `handleSave` to `handleSave({ skipDateCheck, issueDateOverride })`.
  It builds `payload = { ...formData, issue_date: issueDateOverride ??
  formData.issue_date }` and sends `payload` to `createPendingOutflow` and
  `updateInvoiceUpload`. This prevents a stale `formData` in the closure
  from saving the old date
  (`src/components/pending-outflows/AddExpenseSheet.tsx:222`,
  `src/components/pending-outflows/AddExpenseSheet.tsx:228`).
- After the vendor and amount check: if `level = confirm` and not
  `skipDateCheck`, open the dialog and stop.
- Change the default `issue_date` to today in the restaurant time zone.
  Set it when the sheet opens (an effect on `open`) and in `resetState`,
  not only in `useState` at mount. At mount the restaurant can be not
  loaded yet. Without this change, a new manual entry in a US evening
  gets a false "future" note.

Changes in `EditExpenseSheet.tsx`:

- Show `InvoiceDateNote` and open the confirm dialog only when
  `issue_date` is different from the saved value (`expense.issue_date`).
  A user who opens an old expense, or edits its amount, sees no note and
  no dialog.
- Use the same `handleSave({ skipDateCheck, issueDateOverride })` shape as
  Add expense.

The user can always save. No date blocks a save.

## Tests

Unit (`tests/unit/`):

- `invoiceDateCheck.test.ts`: `parsePrintedDate` (all formats, 2-digit
  year, day/month swap, invalid text, Feb 29), `resolveInvoiceDate`
  (year fix, null model date, month mismatch keeps the model date),
  `checkExpenseDate` (boundaries 90/91 days, the one-year calendar limit,
  future, suggestion, leap day). `resolveInvoiceDate` also covers a bad
  `modelDate` (`12/03/2005`, a number) and the future-fix case above. Fixtures are date-only strings, so the process time zone has
  no effect.
- `processExpenseInvoicePrompt.test.ts`: the prompt has the reference
  date, `invoiceDateRaw`, and the 2-digit year rule.
- `AddExpenseSheet.test.tsx` (extend): OCR returns 2005 with suggestion →
  note and button show; save opens the dialog; "Use" saves the suggested
  date; "Keep" saves 2005; a recent date saves with no dialog; correction
  note shows. The tests check the mutation payload, not only the input
  value.
- `EditExpenseSheet` test: an unchanged old date saves with no dialog; a
  changed old date opens the dialog.
- `useExpenseDateCheck` test: uses the restaurant time zone.

E2E (`tests/e2e/expense-date-check.spec.ts`): open Add expense, enter
manual data with a date 3 years ago, save, see the dialog, select
"Keep", and check the expense in the list. A second case selects "Use"
and checks the new date. OCR is not called, so the test needs no AI key.

## Model test (2026-12-11)

Input: one real vendor invoice (a scanned PDF, 1 page). Printed date
`8/05/26`, invoice 5545141, total $1,056.77. The test sends each model the
old and the new prompt, 2 runs each, in 3 input modes:
`pdf-mistral-ocr` (what production sends for a PDF now), `pdf-native` (the
PDF with no parser plugin), and `image` (the page as a PNG). Total cost: $0.11.

Correct results out of 2 runs (new prompt):

| Model | Mode | Date | Total | Invoice # | Cost / call | Time |
|---|---|---|---|---|---|---|
| `google/gemini-2.5-flash` | all | HTTP 404 "no longer available" | | | | |
| `meta-llama/llama-4-maverick` | pdf-mistral-ocr | 2/2 | 0/2 | 2/2 | $0.0030 | 5.6 s |
| `meta-llama/llama-4-maverick` | image | 2/2 | 2/2 | 2/2 | $0.0009 | 3.8 s |
| `google/gemma-3-27b-it` | image | 2/2 | 0/2 | 0/2 | $0.0001 | 6.7 s |
| `anthropic/claude-haiku-5.5` | pdf-native | 2/2 | 2/2 | 2/2 | $0.0008 | 4.0 s |
| `anthropic/claude-haiku-5.5` | image | 2/2 | 2/2 | 2/2 | $0.0007 | 4.9 s |
| `openai/gpt-6-luna` | pdf-native | 2/2 | 2/2 | 2/2 | $0.0005 | 4.1 s |
| `openai/gpt-6-luna` | image | 2/2 | 2/2 | 2/2 | $0.0004 | 4.4 s |
| `google/gemini-3.1-flash-lite` | pdf-native | 2/2 | 2/2 | 2/2 | $0.0006 | 1.4 s |
| `google/gemini-3.1-flash-lite` | image | 2/2 | 2/2 | 2/2 | $0.0007 | 6.3 s |
| `google/gemini-3.5-flash-lite` | pdf-native | 2/2 | 2/2 | 2/2 | $0.0008 | 1.6 s |

Findings:

1. OpenRouter returns HTTP 404 for `google/gemini-2.5-flash`. So every
   production call now falls to `meta-llama/llama-4-maverick`.
2. The `mistral-ocr` parser loses the total. In that mode, every model
   got the total wrong in most runs ($1,021.37, $1,028.67, $1,000.95 or
   null). It also costs about 4 times more and is slower. With the native
   PDF, all four new models got every field right.
3. Date: `google/gemma-3-27b-it` read the image as `2023-08-05` with the
   old prompt in 2 of 2 runs. With the new prompt it read `2026-08-05`
   in 2 of 2 runs. All models returned `invoiceDateRaw` = `8/05/26` with
   the new prompt, so the code-side year check gets its input.
4. One invoice does not show the 2005 error. A larger sample is still
   necessary to measure that error rate.

### Second sample: a phone photo of a paper receipt

Input: a phone photo, rotated 90 degrees, with a laptop and an email in
the frame. Printed date `06-28-26 14:03`, total $329.73. The receipt also
prints "Shellfish Lic# TX 2029" and a card line "06-13-29". Image mode,
3 runs for each prompt.

| Model | Prompt | Date (2026-06-28) | Total ($329.73) |
|---|---|---|---|
| `meta-llama/llama-4-maverick` (production now) | old | 0/3, all `2023-06-28` | 0/3, `829.1` |
| `meta-llama/llama-4-maverick` | new | 3/3 | 0/3 |
| `google/gemma-3-27b-it` | old | 0/3, all `2023-08-29` | 0/3 |
| `google/gemma-3-27b-it` | new | 0/3 (`2026-01-08`, `2026-01-26`) | 0/3 |
| `google/gemini-3.1-flash-lite` | old / new | 3/3 / 3/3 | 3/3 / 3/3 |
| `google/gemini-3.5-flash-lite` | old / new | 1/3 / 3/3 | 3/3 / 3/3 |
| `anthropic/claude-haiku-5.5` | old / new | 3/3 / 3/3 | 3/3 / 2/3 (one null) |
| `openai/gpt-6-luna` | old / new | 3/3 / 3/3 | 0/3 / 0/3 |

Findings:

5. This sample shows the reported error. The production model read the
   year as 2023 in 3 of 3 runs with the old prompt. The new prompt read
   2026 in 3 of 3 runs.
6. `google/gemini-3.1-flash-lite` was correct on every field in every run
   on both samples.
7. `openai/gpt-6-luna` read the photo total wrong in 6 of 6 runs, so it
   is not in the fallback list.

## Out of scope

- A change of the OCR model (option D). It needs a test set of real
  invoices first.
- `AddPendingOutflowDialog.tsx` and the inventory receipt OCR
  (`process-receipt`).
- A backfill of old records with wrong dates.

## Decided trade-offs

- The server uses the UTC date as "today". The client uses the restaurant
  time zone. A one-day difference does not change a 90-day or 1-year rule.
- Code fixes only the year. If the printed month or day and the model
  month or day are different, code keeps the model date and does not guess.
- No database change. The check data goes in the existing `raw_ocr_data`
  JSONB column.

## TLA+ check

No `run-tla` trigger matches. The change has no concurrent writers, no
cron job, no retry state, and no cursor.
