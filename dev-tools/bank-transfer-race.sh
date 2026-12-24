#!/usr/bin/env bash
# Two sessions race on one transfer and on one expense match.
# Model: specs/tla/ledger-bank-transfers. Local database only. All data is invented.
# Run `dev-tools/accounting-db.sh start` first. The script leaves its rows, so run
# `dev-tools/accounting-db.sh reset` after it.
set -euo pipefail
export PGPASSWORD=postgres PGOPTIONS='-c statement_timeout=15s -c lock_timeout=10s'
trap 'kill $(jobs -p) 2>/dev/null || true' EXIT
q() { psql -h 127.0.0.1 -p 54322 -U postgres -d postgres -v ON_ERROR_STOP=1 -qtA "$@"; }
R=$(q -c "SELECT gen_random_uuid()")
fail=0
check() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: have '$2', want '$3'"; fail=1; fi; }
line() { # id bank amount
  echo "INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount)
        VALUES ('$1', '$R', '$2', 'race_$1', '2026-03-05 12:00+00', 'Race line', $3);"; }
uuid() { q -c "SELECT gen_random_uuid()"; }
A=$(uuid); B=$(uuid); CA=$(uuid); CB=$(uuid); CE=$(uuid)
q <<SQL
INSERT INTO restaurants (id, name) VALUES ('$R', 'Race Test');
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('$CA', '$R', '1021', 'Race Checking', 'asset', 'bank', 'debit'), ('$CB', '$R', '1031', 'Race Savings', 'asset', 'bank', 'debit'),
  ('$CE', '$R', '6000', 'Race Supplies', 'expense', 'operating_expenses', 'debit');
INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name, account_mask, ledger_account_id) VALUES
  ('$A', '$R', 'race_$A', 'Race Bank', '1', '$CA'), ('$B', '$R', 'race_$B', 'Race Bank', '2', '$CB');
SQL
entries() { q -c "SELECT count(*) FROM journal_entries WHERE restaurant_id = '$R' AND reversed_by_entry_id IS NULL AND reverses_entry_id IS NULL"; }

# 1. The other line arrives while a user posts the one-sided transfer.
T=$(uuid); U=$(uuid); q -c "$(line "$T" "$A" -50)"
q -c "BEGIN" -c "SELECT create_one_sided_transfer('$T', '$B')" -c "SELECT pg_sleep(1.5)" -c "COMMIT" >/dev/null & p=$!
sleep 0.5; PGOPTIONS="-c statement_timeout=1s" q -c "$(line "$U" "$B" 50)"; wait $p
# The insert does not wait for the user, so the line waits for a person.
check "the import does not wait, and a rule cannot take the line" "$(q -c "SELECT is_transfer AND NOT is_categorized FROM bank_transactions WHERE id = '$U'")" t
check "the screen offers the line" "$(q -c "SELECT other_side_id FROM get_open_bank_transfers('$R')")" "$U"
check "the person joins the line" "$(q -c "SELECT accept_bank_transfer('$T', '$U')->>'action'")" joined
check "one entry is active" "$(entries)" 1

# 2. A user posts while the insert of the other line is not committed.
T=$(uuid); U=$(uuid); q -c "$(line "$T" "$A" -60)"
q -c "BEGIN" -c "$(line "$U" "$B" 60)" -c "SELECT pg_sleep(1.5)" -c "COMMIT" >/dev/null & p=$!
sleep 0.5; out=$(q -c "SELECT create_one_sided_transfer('$T', '$B')->>'action'"); wait $p
check "the user sees the line that arrived" "$out" other_side_exists
check "no second entry" "$(entries)" 1

# 3. Two users accept and undo at the same time.
q -c "SELECT accept_bank_transfer('$T', '$U')" >/dev/null & p1=$!
q -c "SELECT accept_bank_transfer('$U', '$T')" >/dev/null & p2=$!
wait $p1; wait $p2
check "two accepts give one entry" "$(entries)" 2
q -c "SELECT undo_bank_transfer('$T', 'race')" >/dev/null & p1=$!
q -c "SELECT undo_bank_transfer('$U', 'race')" >/dev/null & p2=$!
wait $p1; wait $p2
check "two undos leave no entry" "$(entries)" 1

# 4. Two users match one expense to two lines.
E=$(uuid); L1=$(uuid); L2=$(uuid)
q -c "$(line "$L1" "$A" -70)" -c "$(line "$L2" "$A" -70)" -c "INSERT INTO pending_outflows (id, restaurant_id, vendor_name, category_id, payment_method, amount, issue_date)
  VALUES ('$E', '$R', 'Race Vendor', '$CE', 'check', 70, '2026-03-04')"
q -c "BEGIN" -c "SELECT confirm_pending_outflow_match('$E', '$L1')" -c "SELECT pg_sleep(1.5)" -c "COMMIT" >/dev/null & p=$!
sleep 0.5; out=$(q -c "SELECT confirm_pending_outflow_match('$E', '$L2')" 2>&1 || true); wait $p
case "$out" in *"already matched"*) out=refused ;; esac
check "the second match is refused" "$out" refused
check "the expense counts once" "$(q -c "SELECT sum(debit_amount - credit_amount) FROM journal_entry_lines WHERE account_id = '$CE'")" 70.00
exit $fail
