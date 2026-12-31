#!/usr/bin/env bash
# Two real sessions race on the job for clear bank transfers.
# Model: specs/tla/ledger-auto-transfers. Local database only. All data is invented.
# Run `dev-tools/accounting-db.sh start` first. The script leaves its rows, so run
# `dev-tools/accounting-db.sh reset` after it.
set -euo pipefail
export PGPASSWORD=postgres PGOPTIONS='-c statement_timeout=15s -c lock_timeout=10s'
trap 'q -c "DELETE FROM feature_releases WHERE restaurant_id = '"'"'$R'"'"'" || true; kill $(jobs -p) 2>/dev/null || true' EXIT
q() { psql -h 127.0.0.1 -p 54322 -U postgres -d postgres -v ON_ERROR_STOP=1 -qtA "$@"; }
uuid() { q -c "SELECT gen_random_uuid()"; }
R=$(uuid); A=$(uuid); B=$(uuid); CA=$(uuid); CB=$(uuid); CE=$(uuid); U=$(uuid)
fail=0
check() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: have '$2', want '$3'"; fail=1; fi; }
q >/dev/null <<SQL
INSERT INTO restaurants (id, name) VALUES ('$R', 'Auto Race Test');
INSERT INTO auth.users (id, email) VALUES ('$U', 'race-$U@example.com');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES ('$U', '$R', 'owner');
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('$CA', '$R', '1021', 'Race Checking', 'asset', 'bank', 'debit'), ('$CB', '$R', '1031', 'Race Savings', 'asset', 'bank', 'debit'),
  ('$CE', '$R', '6000', 'Race Supplies', 'expense', 'operating_expenses', 'debit');
INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name, account_mask, ledger_account_id, transactions_synced_at, transactions_stored_at) VALUES
  ('$A', '$R', 'race_$A', 'Race Bank', '1', '$CA', now(), now()), ('$B', '$R', 'race_$B', 'Race Bank', '2', '$CB', now(), now());
INSERT INTO feature_releases (feature_key, restaurant_id, mode) VALUES ('auto_bank_transfers', '$R', 'on');
SQL
line() { # id bank amount
  echo "INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount, created_at, raw_data)
        VALUES ('$1', '$R', '$2', 'race_$1', '2026-03-05 12:00+00', 'Online transfer', $3, now() - interval '1 day', '{\"id\":\"race_$1\",\"status\":\"posted\"}');"; }
pair() { O=$(uuid); I=$(uuid); q -c "$(line "$O" "$A" "-$1")" -c "$(line "$I" "$B" "$1")"; }
as_user="SET LOCAL request.jwt.claims = '{\"sub\":\"$U\",\"role\":\"authenticated\"}'"
hold() { PGAPPNAME="race_$R" q -c "BEGIN" "${@/#/-c}" -c "SELECT pg_sleep(1.5)" -c "COMMIT" >/dev/null; }
job="SELECT x->>'action' || '/' || (x->>'recorded') || '/' || (x->>'failed') FROM record_clear_bank_transfers('$R') x"
# Waits 10 seconds at most until one other session matches the condition.
until_one() { local i; for i in $(seq 1 100); do
    [ "$(q -c "SELECT count(*) FROM pg_stat_activity WHERE pid <> pg_backend_pid() AND $1")" = 1 ] && return 0; sleep 0.1; done
  echo "FAIL no session with: $1"; exit 1; }
# The holder did its work and has its locks.
held() { until_one "application_name = 'race_$R' AND wait_event = 'PgSleep' AND query = 'SELECT pg_sleep(1.5)'"; }
active() { q -c "SELECT count(*) FROM bank_transactions t CROSS JOIN LATERAL ledger_bank_line_entries(t.restaurant_id, t.id, t.transfer_pair_id) e WHERE t.id = '$1'"; }

# 1. Two runs at the same time.
pair 101; hold "$job" & p=$!; held
check "a second run does not wait" "$(q -c "$job")" busy/0/0; wait $p
check "the pair has one entry" "$(active "$O")/$(active "$I")" 1/1
check "the next run writes nothing" "$(q -c "$job")" on/0/0

# 2. A person accepts the pair while the job runs, and the reverse.
pair 102; hold "$job" & p=$!; held
check "the person gets the transfer of the job" "$(q -c "SELECT accept_bank_transfer('$O', '$I')->>'action'")" unchanged; wait $p
check "the pair has one entry" "$(active "$O")/$(active "$I")" 1/1
pair 103; hold "SELECT accept_bank_transfer('$O', '$I')" & p=$!; held
check "the job does not wait for the person" "$(q -c "$job")" busy/0/0; wait $p
check "the job leaves the transfer of the person" "$(q -c "$job")/$(active "$O")" on/0/0/1

# 3. A person gives a line a category. This has no transfer lock.
pair 104; hold "SELECT categorize_bank_transaction('$O', '$CE')" & p=$!; held
check "the job skips a line that a person holds" "$(q -c "$job")" on/0/0; wait $p
check "the category stays" "$(q -c "$job")/$(q -c "SELECT category_id FROM bank_transactions WHERE id = '$O'")/$(active "$O")" "on/0/0/$CE/1"

# 4. A person undoes the transfer while the job runs.
pair 105; q -c "$job" >/dev/null; hold "$as_user" "SELECT undo_bank_transfer('$O', 'race')" & p=$!; held
check "the job waits for its next run" "$(q -c "$job")" busy/0/0; wait $p
check "the job does not record the pair again" "$(q -c "$job")/$(active "$O")" on/0/0/0

# 5. A person turns the setting off while the job runs. No pair follows.
pair 106; hold "$job" & p=$!; held; pair 107
q -c "BEGIN" -c "$as_user" -c "SELECT set_auto_transfer_setting('$R', false)" -c "COMMIT" >/dev/null
check "the setting waits for the run" "$(q -c "SELECT count(*) FROM auto_bank_transfers WHERE restaurant_id = '$R' AND amount = 106")" 1; wait $p
check "no run records a pair after it" "$(q -c "$job")/$(active "$O")" on/0/0/0
q -c "UPDATE bank_automation_settings SET record_clear_transfers = true WHERE restaurant_id = '$R'" -c "$job" >/dev/null

# 6. The month closes while the job runs, and before the job posts.
pair 108
hold "SELECT ledger_lock_periods('$R')" "INSERT INTO fiscal_periods (restaurant_id, period_start, period_end, is_closed, closed_at) VALUES ('$R', '2026-03-01', '2026-03-31', true, now())" & p=$!; held
check "the job waits for the close, and then posts nothing" "$(q -c "$job")/$(active "$O")" on/0/0/0; wait $p
q -c "DELETE FROM fiscal_periods WHERE restaurant_id = '$R'"
hold "$job" & p=$!; held
check "a close waits for the job" "$(q -c "BEGIN" -c "SELECT ledger_lock_periods('$R')" -c "SELECT count(*) FROM auto_bank_transfers WHERE restaurant_id = '$R' AND amount = 108" -c "COMMIT" | tail -1)" 1; wait $p

# 7. The bank cancels a line while the job runs, and before it.
cancel() { echo "SELECT apply_bank_feed_updates('$R', '$A', jsonb_build_array(jsonb_build_object('id', 'race_$O', 'status', 'void', 'amount', $1 * -100, 'updated', 2, 'status_transitions', jsonb_build_object('void_at', extract(epoch FROM now())::bigint + 5))))"; }
pair 109; q -c "UPDATE bank_transactions SET created_at = now() - interval '1 second' WHERE id = '$O'" -c "UPDATE connected_banks SET transactions_synced_at = now(), transactions_stored_at = now() WHERE restaurant_id = '$R'"
hold "$(cancel 109)" & p=$!; held
check "the job skips a line that the sync holds" "$(q -c "$job")" on/0/0; wait $p
check "a canceled line gets no transfer" "$(q -c "$job")/$(active "$O")" on/0/0/0
pair 110; hold "$job" & p=$!; held
check "the cancel of a recorded line goes to a person" "$(q -c "$(cancel 110)->>'review'")$(q -c "SELECT count(*) FROM bank_feed_changes WHERE bank_transaction_id = '$O'")" 11; wait $p
check "the transfer stays until the person decides" "$(active "$O")" 1

# 8. A post locks one account and then the other one, while the job has a batch.
pair 111; pair 112
hold "SELECT 1 FROM chart_of_accounts WHERE id = (SELECT max(id::text)::uuid FROM chart_of_accounts WHERE id IN ('$CA', '$CB')) FOR NO KEY UPDATE" & p=$!; held
q -c "$job" > "${TMPDIR:-/tmp}/auto_race_job" & j=$!
until_one "wait_event_type = 'Lock' AND query LIKE '%record_clear_bank_transfers(''$R'')%'"
probe=$(q -c "SELECT 1 FROM chart_of_accounts WHERE id = (SELECT min(id::text)::uuid FROM chart_of_accounts WHERE id IN ('$CA', '$CB')) FOR NO KEY UPDATE NOWAIT" 2>&1 || true)
check "the job has the first account while it waits for the second one" "$(grep -c 'could not obtain lock' <<<"$probe")" 1
wait $p; wait $j; check "the batch posts after the wait" "$(cat "${TMPDIR:-/tmp}/auto_race_job")" on/2/0

# 9. The cron procedure commits after each restaurant.
pair 113; q -c "CALL run_auto_bank_transfers()"
check "the cron job records the pair" "$(active "$O")/$(active "$I")" 1/1
q -c "CREATE FUNCTION public.race_refuse() RETURNS trigger LANGUAGE plpgsql AS \$\$ BEGIN IF NEW.restaurant_id = '$R' THEN RAISE EXCEPTION 'race'; END IF; RETURN NEW; END \$\$" \
  -c "CREATE TRIGGER race_refuse BEFORE INSERT OR UPDATE ON auto_bank_transfer_runs FOR EACH ROW WHEN (NEW.waiting_since IS NULL) EXECUTE FUNCTION public.race_refuse()"
pair 114; q -c "CALL run_auto_bank_transfers()" 2>/dev/null
check "a run that fails leaves no transfer, and the health check sees it" "$(active "$O")/$(q -c "SELECT waiting_since IS NOT NULL FROM auto_bank_transfer_runs WHERE restaurant_id = '$R'")" 0/t
q -c "DROP TRIGGER race_refuse ON auto_bank_transfer_runs" -c "DROP FUNCTION public.race_refuse()"
check "no line has two entries" "$(q -c "SELECT count(*) FROM bank_transactions t WHERE t.restaurant_id = '$R' AND (SELECT count(*) FROM ledger_bank_line_entries(t.restaurant_id, t.id, t.transfer_pair_id)) > 1")" 0
exit $fail
