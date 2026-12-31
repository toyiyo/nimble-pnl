#!/usr/bin/env bash
# Two sessions race on one bank line that changes at Stripe.
# Model: specs/tla/ledger-bank-feed. Local database only. All data is invented.
# Run `dev-tools/accounting-db.sh start` first. The script leaves its rows, so run
# `dev-tools/accounting-db.sh reset` after it.
set -euo pipefail
export PGPASSWORD=postgres PGOPTIONS='-c statement_timeout=15s -c lock_timeout=10s'
trap 'kill $(jobs -p) 2>/dev/null || true' EXIT
q() { psql -h 127.0.0.1 -p 54322 -U postgres -d postgres -v ON_ERROR_STOP=1 -qtA "$@"; }
uuid() { q -c "SELECT gen_random_uuid()"; }
fail=0
check() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: have '$2', want '$3'"; fail=1; fi; }
R=$(uuid); B=$(uuid); CA=$(uuid); C1=$(uuid); C2=$(uuid)
q <<SQL
INSERT INTO restaurants (id, name) VALUES ('$R', 'Race Test');
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('$CA', '$R', '1021', 'Race Checking', 'asset', 'bank', 'debit'),
  ('$C1', '$R', '6000', 'Race Supplies', 'expense', 'operating_expenses', 'debit'),
  ('$C2', '$R', '6100', 'Race Repairs', 'expense', 'operating_expenses', 'debit');
INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name, account_mask, ledger_account_id)
VALUES ('$B', '$R', 'race_$B', 'Race Bank', '1', '$CA');
SQL
NOW=$(date +%s) # one time for all copies, so that equal copies stay equal
stripe() { # id status cents
  echo "jsonb_build_object('id', 'race_$1', 'status', '$2', 'amount', $3, 'description', 'Race line', 'transacted_at', 1772700000, 'updated', 2,
    'status_transitions', jsonb_build_object('posted_at', $NOW, 'void_at', $NOW))"; }
sync() { echo "SELECT apply_bank_feed_updates('$R', '$B', jsonb_build_array($1))"; }
line() { # id: one pending line of 50 dollars with a category
  q -c "INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount, status, raw_data)
        VALUES ('$1', '$R', '$B', 'race_$1', '2026-03-05 12:00+00', 'Race line', -50, 'pending', '{}')" \
    -c "SELECT categorize_bank_transaction('$1', '$C1')" >/dev/null; }
entries() { q -c "SELECT count(*) FROM journal_entries WHERE reference_id = '$1' AND reversed_by_entry_id IS NULL AND reverses_entry_id IS NULL"; }
all_entries() { q -c "SELECT count(*) FROM journal_entries WHERE reference_id = '$1'"; }
amount() { q -c "SELECT amount FROM bank_transactions WHERE id = '$1'"; }
reason() { q -c "SELECT COALESCE((SELECT reason FROM bank_feed_changes WHERE bank_transaction_id = '$1'), 'none')"; }
hold() { q -c "BEGIN" -c "$1" -c "SELECT pg_sleep(1.5)" -c "COMMIT" >/dev/null; }

# 1. Two syncs send the same batch. The lines have a different order.
L=$(uuid); M=$(uuid); line "$L"; line "$M"
hold "$(sync "$(stripe "$L" posted -6000), $(stripe "$M" void -5000)")" & p=$!
sleep 0.5; out=$(q -c "$(sync "$(stripe "$M" void -5000), $(stripe "$L" posted -6000)")->>'unchanged'"); wait $p
check "the second sync finds the changed line equal" "$out" 1
check "the changed line has one entry" "$(entries "$L")" 1
check "it was posted again one time" "$(all_entries "$L")" 3
check "the canceled line stays and waits" "$(entries "$M") $(reason "$M")" "1 no_copy"

# 2. A user splits the line while the sync waits.
L=$(uuid); line "$L"
hold "SELECT split_bank_transaction('$L', '[{\"category_id\":\"$C1\",\"amount\":30},{\"category_id\":\"$C2\",\"amount\":20}]')" & p=$!
sleep 0.5; q -c "$(sync "$(stripe "$L" posted -6000)")" >/dev/null; wait $p
check "the sync sees the split" "$(reason "$L")" split
check "the line keeps its amount" "$(amount "$L")" -50.00

# 3. A user excludes the line while the sync waits.
L=$(uuid); line "$L"
hold "SELECT exclude_bank_transaction('$L', 'race')" & p=$!
sleep 0.5; q -c "$(sync "$(stripe "$L" posted -6000)")" >/dev/null; wait $p
check "the exclude stays and there is no entry" "$(q -c "SELECT excluded_reason FROM bank_transactions WHERE id = '$L'") $(entries "$L")" "race 0"

# 4. A user clears the line in a reconciliation while the sync waits, and the opposite.
mark() { echo "SELECT set_reconciliation_lines_cleared('$REC', ARRAY(SELECT l.id FROM journal_entry_lines l JOIN journal_entries e ON e.id = l.journal_entry_id
  WHERE e.reference_id = '$1' AND l.account_id = '$CA' AND e.reversed_by_entry_id IS NULL AND e.reverses_entry_id IS NULL), true)"; }
REC=$(q -c "SELECT start_bank_reconciliation('$B', '2026-03-31', 0, 0, 0)")
L=$(uuid); line "$L"
hold "$(mark "$L")" & p=$!
sleep 0.5; q -c "$(sync "$(stripe "$L" posted -6000)")" >/dev/null; wait $p
check "the sync sees the mark" "$(reason "$L")" reconciled
L=$(uuid); line "$L"
hold "$(sync "$(stripe "$L" posted -6000)")" & p=$!
sleep 0.5; out=$(q -c "$(mark "$L")" 2>&1 || true); wait $p
case "$out" in *"Load the list again"*) out=refused ;; esac
check "the mark waits, and then it is refused" "$out" refused
check "no mark stays on an entry that is reversed" "$(q -c "SELECT count(*) FROM bank_reconciliation_lines m JOIN journal_entries e ON e.id = m.journal_entry_id
  WHERE m.bank_transaction_id = '$L' AND m.state = 'cleared' AND (e.reversed_by_entry_id IS NOT NULL OR e.reverses_entry_id IS NOT NULL)")" 0
# 5. The bank changes the line again while a person accepts the first change.
L=$(uuid); line "$L"
q -c "SELECT split_bank_transaction('$L', '[{\"category_id\":\"$C1\",\"amount\":30},{\"category_id\":\"$C2\",\"amount\":20}]')" >/dev/null
q -c "$(sync "$(stripe "$L" posted -6000)")" >/dev/null
hold "$(sync "$(stripe "$L" posted -7000)")" & p=$!
sleep 0.5; out=$(q -c "SELECT accept_bank_feed_change('$L', 'posted', -60, bank_feed_split_key('$L'))" 2>&1 || true); wait $p
case "$out" in *"changed this transaction again"*) out=refused ;; esac
check "the accept waits, and then it is refused" "$out" refused
check "the split line keeps its amount" "$(amount "$L")" -50.00

# 6. The bank cancels the copy in the books. One line in the books and its excluded copy.
bank() { q -c "SELECT concat_ws(' ', stripe_transaction_id, status, COALESCE(excluded_reason, 'in')) FROM bank_transactions WHERE id = '$1'"; }
pair() { # line copy cents: both posted, each pair has its own amount
  q -c "INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount, status, raw_data)
        SELECT x::uuid, '$R', '$B', 'race_' || x, '2026-03-05 12:00+00', 'Race line', $3 / 100.0, 'posted',
          jsonb_build_object('id', 'race_' || x, 'status', 'posted', 'amount', $3) FROM unnest(ARRAY['$1', '$2']) x" \
    -c "SELECT categorize_bank_transaction('$1', '$C1')" -c "SELECT exclude_bank_transaction('$2', 'Duplicate')" >/dev/null; }
L=$(uuid); M=$(uuid); pair "$L" "$M" -7100
hold "$(sync "$(stripe "$L" void -7100)")" & p=$!
sleep 0.5; q -c "$(sync "$(stripe "$M" posted -7100)")" >/dev/null; wait $p
check "two syncs: the good copy is in the books" "$(bank "$L")" "race_$M posted in"
check "two syncs: the canceled copy is out" "$(bank "$M")" "race_$L void Duplicate"
check "two syncs: the first entry stays" "$(all_entries "$L")" 1

# 7. A person puts the copy back while the sync waits. Then no copy is free.
L=$(uuid); M=$(uuid); pair "$L" "$M" -7200
hold "SELECT undo_exclude_bank_transaction('$M')" & p=$!
sleep 0.5; q -c "$(sync "$(stripe "$L" void -7200)")" >/dev/null; wait $p
check "the sync sees that the copy is in the books" "$(bank "$L") $(reason "$L")" "race_$L posted in other_line"

# 8. The owner repair and the sync work on the same pair.
U=$(uuid)
q -c "INSERT INTO auth.users (id, email) VALUES ('$U', 'race-$U@example.com')" -c "INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES ('$U', '$R', 'owner')" >/dev/null
L=$(uuid); M=$(uuid); pair "$L" "$M" -7300
q -c "INSERT INTO bank_feed_changes (bank_transaction_id, restaurant_id, reason, stripe_data, new_status, new_amount)
      SELECT '$L', '$R', 'older_line', $(stripe "$L" void -7300), 'void', -73" >/dev/null
OWNER="SET LOCAL request.jwt.claims = '{\"sub\":\"$U\",\"role\":\"authenticated\"}'"
q -c "BEGIN" -c "$OWNER" -c "SELECT apply_bank_feed_repair('$R', preview_bank_feed_repair('$R')->>'token', true)" -c "SELECT pg_sleep(1.5)" -c "COMMIT" >/dev/null & p=$!
sleep 0.5; q -c "$(sync "$(stripe "$M" posted -7300), $(stripe "$L" void -7300)")" >/dev/null; wait $p
check "repair and sync: the good copy is in the books" "$(bank "$L")" "race_$M posted in"
check "repair and sync: the canceled copy is out" "$(bank "$M")" "race_$L void Duplicate"
check "repair and sync: the first entry stays, and nothing waits" "$(all_entries "$L") $(reason "$L")" "1 none"
exit $fail
