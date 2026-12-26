# Plan: two false differences in Sales Posting

Design: `docs/superpowers/specs/2026-12-26-sales-posting-false-differences-design.md`.

1. [x] Write the model `TwoDayPayment` with three counterfactuals. Run TLC.
2. [x] Write `82_sales_change_and_deposits.test.sql`. See it fail.
3. [x] Write the migration `20261227020000_sales_day_change_and_deposits.sql`. See the test pass.
4. [x] Give the Focus checks of `82_sales_registers` a total.
5. [x] Add the functions to the two files of database types.
6. [x] Change `02-sales.md`, `CONTRACTS.md` and `STATUS.md`.
7. [x] Run the reviewers, all suites and the browser check.
