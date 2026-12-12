# OCR invoice date check — plan

Design: `docs/superpowers/specs/2026-12-11-ocr-invoice-date-check-design.md`
Branch: `claude/admiring-fermi-7esnt4`

Each task is TDD: write the failing test, make it pass, commit with
explicit paths. Run the tasks in order.

## Task 1 — Shared module: `parsePrintedDate`

- Test: `tests/unit/invoiceDateCheck.test.ts` (new).
  Cases: `2025-12-03`, `12/3/25`, `12/03/2025`, `12-3-25`, `12.3.2025`,
  `Dec 3, 2025`, `3 Dec 2025`, `December 03 25`, `25/12/2025` (day/month
  swap), `13/13/2025` (null), `02/29/2025` (null), `02/29/24` (2024-02-29),
  empty, non-date text.
- Code: `supabase/functions/_shared/invoiceDateCheck.ts` (new, no imports).
- Re-export: `src/lib/invoiceDateCheck.ts`.

## Task 2 — `resolveInvoiceDate`

- Tests: year fix (`12/03/25` + model `2005-12-03` → `2025-12-03` with
  correction), null model + raw → raw date, no correction note; month
  mismatch → keep model; model `12/03/2005` or a number → treated as null;
  raw not a string → ignored; no raw → model date.

## Task 3 — `checkExpenseDate`

- Tests: 90 days → `ok`; 91 days → `note/old`; one calendar year minus one
  day → `note`; one calendar year plus one day → `confirm` with
  `suggestedDate`; Feb 29 in a leap year → Feb 28 suggestion; tomorrow →
  `note/future`; more than 1 year ahead → `confirm/future`, no suggestion;
  empty date → `ok`.

## Task 4 — Shared response type

- Add `ProcessExpenseInvoiceResponse` to the shared module.
- Type `processInvoice` in `src/hooks/useExpenseInvoiceUpload.tsx` to return
  `Promise<ProcessExpenseInvoiceResponse | null>`.
- Test: extend `tests/unit/useExpenseInvoiceUpload.test.tsx` to check that
  the new fields pass through.

## Task 5 — Prompt builder

- Change `INVOICE_ANALYSIS_PROMPT` to an exported
  `buildInvoiceAnalysisPrompt(todayIso)` in the shared module (so Vitest
  can import it without Deno URLs).
- Test: `tests/unit/invoiceDateCheck.test.ts` checks the reference date,
  `invoiceDateRaw`, the 2-digit year rule, the month/day rule, and the
  "established/copyright year" rule.

## Task 6 — Edge function wiring

- `supabase/functions/process-expense-invoice/index.ts`: use the prompt
  builder; call `resolveInvoiceDate`, then `normalizeDate`, then drop a
  correction that `normalizeDate` rejected; run `checkExpenseDate`; lower
  the confidence (0.5 for `confirm`, 0.69 for a correction); write
  `raw_ocr_data: { ...parsedData, dateCheck }`; return the typed response.
- Extract the post-processing into one pure function
  `postProcessInvoiceDate(...)` in the shared module, and test it with
  the future-fix case (`12/15/26`, model `2006-12-15`, today `2026-12-11`).
- Run `deno check` on the function if Deno is available.

## Task 7 — `useExpenseDateCheck` hook

- `src/hooks/useExpenseDateCheck.ts`: zone from
  `safeTz(selectedRestaurant?.restaurant?.timezone)`, today from
  `toBusinessDay(new Date(), tz)`, result from `checkExpenseDate`.
- Test: `tests/unit/useExpenseDateCheck.test.tsx` with a fake clock and a
  restaurant zone where the UTC day and the local day differ.

## Task 8 — `InvoiceDateNote` component

- `src/components/pending-outflows/InvoiceDateNote.tsx`: mounted
  `role="status"` wrapper, correction text, note text, confirm text with a
  "Use …" button, amber style, `aria-hidden` icon, an `id` for
  `aria-describedby`.
- Test: `tests/unit/InvoiceDateNote.test.tsx`.

## Task 9 — `ExpenseDateConfirmDialog` component

- `src/components/pending-outflows/ExpenseDateConfirmDialog.tsx`: AlertDialog
  with "Use …" (when a suggestion exists), "Keep …", "Cancel";
  `preventDefault` on the action buttons; buttons disabled while pending.
- Test: `tests/unit/ExpenseDateConfirmDialog.test.tsx`.

## Task 10 — Add expense wiring

- `src/components/pending-outflows/AddExpenseSheet.tsx`:
  `handleSave({ skipDateCheck, issueDateOverride })` with a built
  `payload`; the note row under the date grid; `dateCorrection` state
  (cleared on date change and reset); the dialog; the default date in the
  restaurant zone, set on open and in `resetState`.
- Tests: extend `tests/unit/AddExpenseSheet.test.tsx` (OCR 2005 → note and
  button; save → dialog; "Use" → payload has the suggested date; "Keep" →
  payload has 2005; recent date → no dialog; correction note; default date
  uses the restaurant zone).

## Task 11 — Edit expense wiring

- `src/components/pending-outflows/EditExpenseSheet.tsx`: label `htmlFor` and
  input `id`; note and dialog only when `issue_date !== expense.issue_date`;
  the same `handleSave` shape.
- Test: `tests/unit/EditExpenseSheet.dateCheck.test.tsx` (unchanged old
  date → no note, no dialog; changed to an old date → dialog; "Keep" →
  payload).

## Task 12 — E2E

- `tests/e2e/expense-date-check.spec.ts`: open Add expense, enter manual
  data with a date about 3 years ago, save, see the dialog, select "Keep",
  check the row in the list. Second case: select "Use", check the new date.
  No OCR call, so no AI key.

## Optional Task 13 — OCR model list (only if the user approves)

Based on the model test in the design doc:
- Replace the three models with an OpenRouter `models` array:
  `["google/gemini-3.1-flash-lite", "anthropic/claude-haiku-5.5", "google/gemini-3.5-flash-lite"]`.
  `openai/gpt-6-luna` is not in the list: it read the photo total wrong in 6 of 6 runs.
- Send a PDF as a native `file` part. Delete the `mistral-ocr`
  `file-parser` plugin.
- Keep the existing per-request timeout and error path.
- Test: unit test on `buildRequestBody` for the `models` array and for no
  `plugins` key.

## Verify

`npm run test`, `npm run typecheck`, `npm run lint`, `npm run build`,
`npm run test:e2e` (needs local Supabase).
