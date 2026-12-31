# Automatic bank transfers: plan

Design: [2026-12-31-auto-bank-transfers-design.md](../specs/2026-12-31-auto-bank-transfers-design.md)

Each task starts with a failing test.

- [x] Task 1: the TLA+ model, with one counterexample for each guard.
- [x] Task 2: the migration `20261231020000_auto_bank_transfers.sql`, with `supabase/tests/94_auto_transfer_*.test.sql`.
- [x] Task 3: `dev-tools/auto-transfer-race.sh`, with two real sessions.
- [x] Task 4: the health endpoint, the `feature` parameter of the report endpoint, and the Grafana files.
- [x] Task 5: the label with Undo, and the switch in Banks, Rules.
- [x] Task 6: the E2E spec, the documents and the generated types.
- [ ] Task 7: the reviews, the full checks, QA with screenshots, and the pull request.
