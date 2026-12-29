# Plan: a setup guide for the report by brand

Design: `docs/superpowers/specs/2026-12-28-brand-setup-guide-design.md`.

1. [x] Write `89_segment_sources.test.sql`. See it fail. Write the migration `20261229010000`. See it pass.
2. [x] Write the model `SalesDayRetag` with two counterfactuals. Run TLC.
3. [x] Add the tables and functions to the two files of database types.
4. [x] Step logic and words: `src/lib/accounting/segmentSetup.ts`, with a unit test first.
5. [x] Hooks: `src/hooks/useSegmentSetup.ts`, with a unit test first.
6. [x] The first screen, the line below the income statement and the tab name.
7. [x] The lists: registers, bank accounts, suppliers, past entries. Use them in the guide and in the settings.
8. [x] The guide: steps, progress, focus, stop and continue.
9. [x] Plain words in the settings, the report and the transaction field.
10. [x] The help article, `09-brand.md` and `CONTRACTS.md`.
11. [x] `tests/e2e/brand-setup.spec.ts`.
12. [x] Reviews, the full verify, QA with screenshots.
