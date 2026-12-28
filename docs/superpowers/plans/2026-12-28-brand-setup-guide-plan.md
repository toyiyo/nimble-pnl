# Plan: a setup guide for the report by brand

Design: `docs/superpowers/specs/2026-12-28-brand-setup-guide-design.md`.

1. [ ] Write `89_segment_sources.test.sql`. See it fail. Write the migration `20261229010000`. See it pass.
2. [ ] Write the model `SalesDayRetag` with two counterfactuals. Run TLC.
3. [ ] Add the tables and functions to the two files of database types.
4. [ ] Step logic and words: `src/lib/accounting/segmentSetup.ts`, with a unit test first.
5. [ ] Hooks: `src/hooks/useSegmentSetup.ts`, with a unit test first.
6. [ ] The first screen, the line below the income statement and the tab name.
7. [ ] The lists: registers, bank accounts, suppliers, past entries. Use them in the guide and in the settings.
8. [ ] The guide: steps, progress, focus, stop and continue.
9. [ ] Plain words in the settings, the report and the transaction field.
10. [ ] The help article, `09-brand.md` and `CONTRACTS.md`.
11. [ ] `tests/e2e/brand-setup.spec.ts`.
12. [ ] Reviews, the full verify, QA with screenshots.
