-- The job for clear bank transfers: modes, batches, undo and one entry for each pair. Invented data only.
BEGIN;
SELECT plan(52);
SET LOCAL role TO postgres;
-- Rows of a different test can stay in a local database.
DELETE FROM feature_releases WHERE feature_key = 'auto_bank_transfers';
DELETE FROM auto_bank_transfers;
DELETE FROM auto_bank_transfer_runs;
CREATE FUNCTION pg_temp.id(p text) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('94100000-0000-0000-0000-' || lpad(p, 12, '0'))::uuid $$;
INSERT INTO auth.users (id, email) SELECT pg_temp.id(u), '9410-user-' || u || '@example.com' FROM unnest(ARRAY['1','2','3','4','5','6']) u;
INSERT INTO restaurants (id, name, timezone) VALUES
  (pg_temp.id('a1'), 'Auto Test A', 'America/Chicago'), (pg_temp.id('b1'), 'Auto Test B', 'America/Chicago');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  (pg_temp.id('1'), pg_temp.id('a1'), 'owner'), (pg_temp.id('2'), pg_temp.id('a1'), 'manager'),
  (pg_temp.id('3'), pg_temp.id('a1'), 'collaborator_accountant'), (pg_temp.id('4'), pg_temp.id('a1'), 'staff'),
  (pg_temp.id('5'), pg_temp.id('b1'), 'owner'), (pg_temp.id('6'), pg_temp.id('a1'), 'collaborator_tax_preparer')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance)
SELECT pg_temp.id(r || code), pg_temp.id(r), code, 'Test ' || code, t::account_type_enum, s::account_subtype_enum, n
FROM (VALUES ('a1'), ('b1')) x(r) CROSS JOIN (VALUES ('1000', 'asset', 'cash', 'debit'), ('1021', 'asset', 'cash', 'debit'),
  ('1022', 'asset', 'cash', 'debit'), ('6000', 'expense', 'operating_expenses', 'debit')) y(code, t, s, n)
ON CONFLICT (restaurant_id, account_code) DO NOTHING;
INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name, account_mask, ledger_account_id, status, transactions_synced_at, transactions_stored_at)
SELECT pg_temp.id(r || 'c' || n), pg_temp.id(r), 'fa_9410_' || r || n, 'Test Bank', '000' || n,
       (SELECT id FROM chart_of_accounts WHERE restaurant_id = pg_temp.id(r) AND account_code = '102' || n), 'connected', now(), now()
FROM (VALUES ('a1'), ('b1')) x(r) CROSS JOIN (VALUES (1), (2)) y(n);
CREATE FUNCTION pg_temp.line(p_id text, p_bank int, p_amount numeric, p_text text DEFAULT 'Online transfer 01', p_day date DEFAULT '2026-03-05', r text DEFAULT 'a1')
RETURNS void LANGUAGE sql AS $$
  INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount, created_at)
  VALUES (pg_temp.id(p_id), pg_temp.id(r), pg_temp.id(r || 'c' || p_bank), 'txn_9410_' || p_id, (p_day || ' 12:00+00')::timestamptz, p_text, p_amount, now() - interval '1 day') $$;
-- Pair n: the lines <n>1 and <n>2, with the amount n.
CREATE FUNCTION pg_temp.pair(n int, r text DEFAULT 'a1') RETURNS void LANGUAGE sql AS $$
  SELECT pg_temp.line(n || '1', 1, -n, r => r); SELECT pg_temp.line(n || '2', 2, n, r => r); $$;
CREATE FUNCTION pg_temp.is_pair(n int) RETURNS boolean LANGUAGE sql AS $$
  SELECT o.is_transfer AND i.is_transfer AND o.transfer_pair_id = i.id AND i.transfer_pair_id = o.id
  FROM bank_transactions o, bank_transactions i WHERE o.id = pg_temp.id(n || '1') AND i.id = pg_temp.id(n || '2') $$;
CREATE FUNCTION pg_temp.entries(r text DEFAULT 'a1') RETURNS int LANGUAGE sql AS $$
  SELECT count(*)::int FROM journal_entries WHERE restaurant_id = pg_temp.id(r) AND reversed_by_entry_id IS NULL AND reverses_entry_id IS NULL $$;
CREATE FUNCTION pg_temp.mode(m text, r text DEFAULT NULL) RETURNS void LANGUAGE sql AS $$
  DELETE FROM feature_releases WHERE feature_key = 'auto_bank_transfers' AND restaurant_id IS NOT DISTINCT FROM pg_temp.id(r);
  INSERT INTO feature_releases (feature_key, restaurant_id, mode) VALUES ('auto_bank_transfers', pg_temp.id(r), m) $$;
CREATE FUNCTION pg_temp.run(p_limit int DEFAULT 20, r text DEFAULT 'a1') RETURNS text LANGUAGE sql AS $$
  SELECT concat_ws('/', x->>'action', x->>'recorded', x->>'failed', x->>'waiting') FROM record_clear_bank_transfers(pg_temp.id(r), p_limit) x $$;
CREATE FUNCTION pg_temp.act_as(u text) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims', CASE WHEN u IS NULL THEN '' ELSE json_build_object('sub', pg_temp.id(u), 'role', 'authenticated')::text END, true) $$;
CREATE FUNCTION pg_temp.profit() RETURNS numeric LANGUAGE sql AS $$
  SELECT COALESCE(sum(l.credit_amount - l.debit_amount), 0) FROM journal_entry_lines l JOIN chart_of_accounts a ON a.id = l.account_id
  WHERE a.restaurant_id = pg_temp.id('a1') AND a.account_type IN ('revenue', 'expense', 'cogs') $$;
CREATE FUNCTION pg_temp.balance(code text) RETURNS numeric LANGUAGE sql AS $$
  SELECT current_balance FROM chart_of_accounts WHERE restaurant_id = pg_temp.id('a1') AND account_code = code $$;

-- 60 clear pairs, 5 for each day, and a set of unclear lines
SELECT pg_temp.line(n || '1', 1, -n, 'Online transfer to 0002', '2026-03-01'::date + n % 12),
       pg_temp.line(n || '2', 2, n, 'Online transfer from 0001', '2026-03-01'::date + n % 12) FROM generate_series(101, 160) n;
SELECT pg_temp.pair(200); SELECT pg_temp.line('2003', 2, 200);                              -- two matches
SELECT pg_temp.line('2011', 1, -201, 'Test Produce Co'); SELECT pg_temp.line('2012', 2, 201);  -- no transfer text
SELECT pg_temp.line('2021', 1, -202); SELECT pg_temp.line('2022', 2, 202, p_day => '2026-03-07'); -- two days
SELECT pg_temp.pair(203); UPDATE bank_transactions SET status = 'pending' WHERE id = pg_temp.id('2031');
SELECT pg_temp.pair(204); SELECT categorize_bank_transaction(pg_temp.id('2041'), (SELECT id FROM chart_of_accounts WHERE restaurant_id = pg_temp.id('a1') AND account_code = '6000'));
SELECT pg_temp.pair(300, 'b1');
CREATE TEMP TABLE before AS SELECT id, to_jsonb(t) AS line FROM bank_transactions t WHERE restaurant_id IN (pg_temp.id('a1'), pg_temp.id('b1')) AND abs(amount) >= 200;
CREATE TEMP TABLE start_value AS SELECT pg_temp.entries() AS entries, pg_temp.profit() AS profit;

-- off, by no row
SELECT is(pg_temp.run(), 'off/0/0/0', 'no row in feature_releases means off');
SELECT is((SELECT count(*)::int FROM auto_bank_transfer_restaurants()), 0, 'with the mode off the job reads no restaurant');

-- record
SELECT pg_temp.mode('record');
SELECT is(pg_temp.run(200), 'record/60/0/0', 'the mode record writes one row for each clear pair');
SELECT is((SELECT count(*)::int FROM auto_bank_transfers WHERE restaurant_id = pg_temp.id('a1') AND mode = 'record' AND journal_entry_id IS NULL), 60, 'the rows have no entry');
SELECT is(pg_temp.entries(), (SELECT entries FROM start_value), 'the mode record posts nothing');
SELECT is((SELECT count(*)::int FROM bank_transactions WHERE restaurant_id = pg_temp.id('a1') AND is_transfer), 0, 'the mode record changes no line');
SELECT is((SELECT count(*)::int FROM bank_transaction_proposals WHERE restaurant_id = pg_temp.id('a1')), 0, 'the mode record adds no proposal');
SELECT is(pg_temp.run(200), 'record/0/0/0', 'a second run writes nothing');

-- on, in batches of 20
SELECT pg_temp.mode('on');
SELECT is(pg_temp.run(), 'on/20/0/40', 'one run records 20 pairs at most');
SELECT is((SELECT max(entry_day) FROM auto_bank_transfers WHERE mode = 'on' AND restaurant_id = pg_temp.id('a1')), '2026-03-04'::date, 'the oldest pairs are first');
SELECT is(pg_temp.run(), 'on/20/0/20', 'the second batch');
SELECT is(pg_temp.run(), 'on/20/0/0', 'the third batch');
SELECT is(pg_temp.run(), 'on/0/0/0', 'the next run writes nothing');
SELECT is((SELECT count(*)::int FROM generate_series(101, 160) n WHERE pg_temp.is_pair(n)), 60, 'the 60 clear pairs are transfers');
SELECT is((SELECT count(*)::int FROM bank_transactions WHERE restaurant_id = pg_temp.id('a1') AND is_transfer), 120, 'no other line is a transfer');
SELECT is(pg_temp.entries(), (SELECT entries + 60 FROM start_value), 'each pair has one entry');
SELECT is((SELECT count(*)::int FROM bank_transactions t CROSS JOIN LATERAL ledger_bank_line_entries(t.restaurant_id, t.id, t.transfer_pair_id) e
           WHERE t.restaurant_id = pg_temp.id('a1') AND t.is_transfer), 120, 'each line has one entry');
SELECT is((SELECT count(*)::int FROM before b JOIN bank_transactions t ON t.id = b.id WHERE to_jsonb(t) IS DISTINCT FROM b.line), 0, 'the unclear lines did not change');
SELECT is(pg_temp.profit(), (SELECT profit FROM start_value), 'the profit does not change');
SELECT is(pg_temp.balance('1021'), -(SELECT sum(n) FROM generate_series(101, 160) n) - 204::numeric, 'the first account has the balance of its lines');
SELECT is(pg_temp.balance('1022'), (SELECT sum(n) FROM generate_series(101, 160) n)::numeric, 'the second account has the balance of its lines');
SELECT is((SELECT string_agg(DISTINCT entry_source || '/' || COALESCE(created_by::text, 'no user'), ',') FROM journal_entries
           WHERE restaurant_id = pg_temp.id('a1') AND reference_type = 'bank_transfer'), 'rule/no user', 'the entry shows that no person accepted it');
SELECT is((SELECT count(*)::int FROM bank_transaction_proposals p JOIN auto_bank_transfers a ON a.journal_entry_id = p.journal_entry_id
           WHERE p.restaurant_id = pg_temp.id('a1') AND p.status = 'posted' AND p.candidate_kind = 'auto_transfer' AND p.decided_by IS NULL), 120, 'each line has the label');
SELECT is((SELECT count(*)::int FROM bank_transactions WHERE restaurant_id = pg_temp.id('b1') AND is_transfer), 0, 'a run changes one restaurant only');

-- undo from each button
SELECT pg_temp.act_as('1');
SELECT undo_bank_transfer(pg_temp.id('1011'), 'Undo by the user');
SELECT undo_bank_automation((SELECT id FROM bank_transaction_proposals WHERE transaction_id = pg_temp.id('1022') AND status = 'posted'));
SELECT pg_temp.act_as(NULL);
SELECT is((SELECT count(*)::int FROM bank_transactions WHERE id IN (pg_temp.id('1011'), pg_temp.id('1012'), pg_temp.id('1021'), pg_temp.id('1022'))
             AND NOT is_transfer AND NOT is_categorized AND category_id IS NULL AND automation_hold), 4, 'an undo opens both lines and holds them');
SELECT is((SELECT count(*)::int FROM bank_transaction_proposals WHERE status = 'undone'
             AND transaction_id IN (pg_temp.id('1011'), pg_temp.id('1012'), pg_temp.id('1021'), pg_temp.id('1022'))), 4, 'an undo removes the label from both lines');
SELECT is(pg_temp.entries(), (SELECT entries + 58 FROM start_value), 'the two entries are reversed');
SELECT is(pg_temp.run(), 'on/0/0/0', 'the job does not record the pairs again');
SELECT undo_bank_transfer(pg_temp.id('1031'), 'no user');
SELECT is(pg_temp.run(), 'on/0/0/0', 'also after an undo by a caller with no user');
SELECT pg_temp.act_as('1');
SELECT is(accept_bank_transfer(pg_temp.id('1011'), pg_temp.id('1012'))->>'action', 'posted', 'a person can still record the pair by hand');
SELECT pg_temp.act_as(NULL);

-- a proposal of the AI on the same lines
SELECT pg_temp.pair(170);
SELECT is(save_bank_proposals(pg_temp.id('a1'), jsonb_build_array(jsonb_build_object('transaction_id', pg_temp.id('1701'), 'source', 'transfer',
  'action', 'transfer', 'candidate_id', pg_temp.id('1702'), 'confidence', 'high', 'reason', 't',
  'fingerprint', (SELECT bank_txn_fingerprint(b) FROM bank_transactions b WHERE id = pg_temp.id('1701'))))), 1, 'the AI has a proposal for the pair');
SELECT is(pg_temp.run(), 'on/1/0/0', 'a waiting proposal does not stop the job');
SELECT is((SELECT array_agg(status ORDER BY status) FROM bank_transaction_proposals WHERE transaction_id = pg_temp.id('1701')), ARRAY['posted', 'superseded'], 'the old proposal is closed');

-- a pair that cannot post stops only itself
SELECT pg_temp.pair(180); SELECT pg_temp.pair(181);
CREATE FUNCTION pg_temp.refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  IF NEW.total_debit = 180 THEN RAISE EXCEPTION 'test'; END IF; RETURN NEW; END $$;
CREATE TRIGGER refuse_180 BEFORE INSERT ON journal_entries FOR EACH ROW EXECUTE FUNCTION pg_temp.refuse();
SELECT is(pg_temp.run(), 'on/1/1/1', 'one pair fails and the other one is recorded');
SELECT is((SELECT count(*)::int FROM auto_bank_transfers WHERE outflow_id = pg_temp.id('1801')), 0, 'the pair that failed has no row');
SELECT is((SELECT count(*)::int FROM bank_transaction_proposals WHERE transaction_id = pg_temp.id('1801')), 0, 'the pair that failed has no label');
SELECT is((SELECT waiting_since FROM auto_bank_transfer_runs WHERE restaurant_id = pg_temp.id('a1')), NULL, 'a run that makes progress is healthy');
SELECT is(pg_temp.run(), 'on/0/1/1', 'the next run tries it again');
SELECT isnt((SELECT waiting_since FROM auto_bank_transfer_runs WHERE restaurant_id = pg_temp.id('a1')), NULL, 'a run with no progress starts the timer');
DROP TRIGGER refuse_180 ON journal_entries;

-- the setting
SELECT set_auto_transfer_setting(pg_temp.id('a1'), false);
SELECT is(pg_temp.run(), 'on/0/0/0', 'the setting stops the job');
SELECT is(pg_temp.is_pair(180), false, 'the pair stays in the list');
SELECT is((SELECT waiting_since FROM auto_bank_transfer_runs WHERE restaurant_id = pg_temp.id('a1')), NULL, 'a stopped job is healthy');
SELECT set_auto_transfer_setting(pg_temp.id('a1'), true);
SELECT is(pg_temp.run(), 'on/1/0/0', 'the setting starts the job again');

-- the bank cancels a recorded line: a person decides, and the entry stays
UPDATE bank_transactions SET raw_data = jsonb_build_object('id', stripe_transaction_id, 'status', 'posted', 'amount', amount * 100, 'updated', 1),
  created_at = now() + interval '1 second' WHERE id = pg_temp.id('1812');
SELECT is(apply_bank_feed_updates(pg_temp.id('a1'), pg_temp.id('a1c2'), jsonb_build_array(jsonb_build_object('id', 'txn_9410_1812', 'status', 'void',
  'amount', 18100, 'updated', 2, 'status_transitions', jsonb_build_object('void_at', extract(epoch FROM now())::bigint + 5))))->>'review', '1', 'a cancel of the bank goes to a person');
SELECT is(pg_temp.is_pair(181), true, 'the transfer stays until the person decides');

-- a mode for one restaurant
SELECT pg_temp.mode('off'); SELECT pg_temp.mode('on', 'b1');
SELECT is(pg_temp.run(), 'off/0/0/0', 'the first restaurant is off');
SELECT is(pg_temp.run(r => 'b1'), 'on/1/0/0', 'the second restaurant is on');
SELECT is((SELECT array_agg(restaurant_id) FROM auto_bank_transfer_restaurants()), ARRAY[pg_temp.id('b1')], 'the job reads only the restaurant that is on');
UPDATE connected_banks SET ledger_account_id = NULL WHERE id = pg_temp.id('b1c2');
SELECT is((SELECT count(*)::int FROM auto_bank_transfer_restaurants()), 0, 'a restaurant with one linked account is not in the job');
SELECT throws_ok($$SELECT record_clear_bank_transfers(pg_temp.id('a1'), 0)$$, '22023', NULL, 'the batch has a lower limit');
SELECT throws_ok($$SELECT record_clear_bank_transfers(pg_temp.id('a1'), 201)$$, '22023', NULL, 'the batch has an upper limit');
SELECT is((SELECT schedule || ' ' || command FROM cron.job WHERE jobname = 'auto-bank-transfers'), '4-59/5 * * * * CALL public.run_auto_bank_transfers()', 'the cron job runs each 5 minutes');
SELECT * FROM finish();
ROLLBACK;
