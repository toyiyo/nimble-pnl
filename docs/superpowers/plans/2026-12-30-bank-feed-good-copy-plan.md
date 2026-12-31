# Keep the good copy: plan

Design: `docs/superpowers/specs/2026-12-30-bank-feed-good-copy-design.md`.

1. Models: `LedgerBankFeedCopies.tla` and its variants. Change the void rule in `LedgerBankFeed.tla`.
2. pgTAP, red: `supabase/tests/84_bank_feed_copies.test.sql`. Cases:
   - One copy for a category, a brand, a split, a transfer, an expense match, a loan payment and a reconciled line.
   - A closed month.
   - Two copies, and one copy for two lines.
   - A different reason, a copy with a match, a file import and no copy.
   - A new cancel in the sync, and both IDs in one batch.
   - Three parts of the repair, a second run, and the rights.
3. Migration `20261231010000_bank_feed_good_copy.sql`. Change the two older test files for the new void rule.
4. Race cases in `dev-tools/bank-feed-race.sh`.
5. Edge function: count `swapped`. Unit test first.
6. Types, hook, texts, list and report. Unit tests first.
7. E2E: a swap in the owner report, "Keep it" and "Take it out".
8. Docs: help page, `CONTRACTS.md`, `INTEGRATIONS.md`, package 4.
9. Review, verify, QA, pull request.
