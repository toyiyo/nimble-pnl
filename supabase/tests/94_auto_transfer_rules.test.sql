-- The rules of a clear bank transfer, one line pair for each rule. Invented data only.
-- Design: docs/superpowers/specs/2026-12-31-auto-bank-transfers-design.md, sections 2 and 3.
BEGIN;
SELECT plan(80);
SET LOCAL role TO postgres;
INSERT INTO auth.users (id, email) VALUES ('94000000-0000-0000-0000-000000000001', 'auto-owner@example.com');
INSERT INTO restaurants (id, name, timezone) VALUES
  ('94000000-0000-0000-0000-0000000000a1', 'Auto Test A', 'America/Chicago'),
  ('94000000-0000-0000-0000-0000000000b1', 'Auto Test B', 'America/Chicago');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ('94000000-0000-0000-0000-000000000001', '94000000-0000-0000-0000-0000000000a1', 'owner')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;
CREATE FUNCTION pg_temp.id(p text) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('94000000-0000-0000-0000-' || lpad(p, 12, '0'))::uuid $$;
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  (pg_temp.id('ac00'), pg_temp.id('a1'), '1000', 'Cash', 'asset', 'cash', 'debit'),
  (pg_temp.id('ac01'), pg_temp.id('a1'), '1021', 'Checking', 'asset', 'cash', 'debit'),
  (pg_temp.id('ac02'), pg_temp.id('a1'), '1022', 'Savings', 'asset', 'cash', 'debit'),
  (pg_temp.id('ac03'), pg_temp.id('a1'), '1023', 'Reserve', 'asset', 'cash', 'debit'),
  (pg_temp.id('ac06'), pg_temp.id('a1'), '6000', 'Supplies', 'expense', 'operating_expenses', 'debit'),
  (pg_temp.id('ac07'), pg_temp.id('a1'), '6100', 'Repairs', 'expense', 'operating_expenses', 'debit'),
  (pg_temp.id('bc01'), pg_temp.id('b1'), '1021', 'Other Checking', 'asset', 'cash', 'debit')
ON CONFLICT (restaurant_id, account_code) DO NOTHING;
INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name, account_mask, ledger_account_id, status, transactions_synced_at, transactions_stored_at) VALUES
  (pg_temp.id('c1'), pg_temp.id('a1'), 'fa_94_1', 'Test Bank', '0001', pg_temp.id('ac01'), 'connected', now(), now()),
  (pg_temp.id('c2'), pg_temp.id('a1'), 'fa_94_2', 'Test Bank', '0002', pg_temp.id('ac02'), 'connected', now(), now()),
  (pg_temp.id('c3'), pg_temp.id('a1'), 'fa_94_3', 'Test Bank', '0003', pg_temp.id('ac03'), 'connected', now(), now()),
  (pg_temp.id('c4'), pg_temp.id('a1'), 'fa_94_4', 'Test Bank', '0004', NULL, 'connected', now(), now()),
  (pg_temp.id('c9'), pg_temp.id('b1'), 'fa_94_9', 'Test Bank', '0009', pg_temp.id('bc01'), 'connected', now(), now());
INSERT INTO fiscal_periods (restaurant_id, period_start, period_end, is_closed, closed_at) VALUES
  (pg_temp.id('a1'), '2026-01-01', '2026-01-31', true, now());

CREATE FUNCTION pg_temp.line(p_id text, p_bank text, p_amount numeric, p_text text DEFAULT 'Online transfer 01',
  p_day date DEFAULT '2026-03-05', p_status text DEFAULT 'posted', p_restaurant text DEFAULT 'a1', p_currency text DEFAULT 'usd')
RETURNS uuid LANGUAGE sql AS $$
  INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount, status, currency, created_at)
  VALUES (pg_temp.id(p_id), pg_temp.id(p_restaurant), pg_temp.id(p_bank), 'txn_94_' || p_id, (p_day || ' 12:00+00')::timestamptz,
          p_text, p_amount, p_status::transaction_status_enum, p_currency, now() - interval '1 day') RETURNING id $$;
-- Pair n: the lines <n>1 and <n>2, with the amount n.
CREATE FUNCTION pg_temp.pair(n int) RETURNS void LANGUAGE sql AS $$
  SELECT pg_temp.line(n || '1', 'c1', -n); SELECT pg_temp.line(n || '2', 'c2', n); $$;
CREATE FUNCTION pg_temp.clear(n int) RETURNS boolean LANGUAGE sql AS $$
  SELECT EXISTS (SELECT 1 FROM clear_bank_transfers(pg_temp.id('a1'), 'on') WHERE amount = n) $$;

-- The text rule. tests/unit/bankTransferText.test.ts reads this list too.
SELECT is(bank_text_names_transfer(t.sample), t.names, 'text: ' || COALESCE(t.sample, 'NULL')) FROM (VALUES
  ('Online Transfer to CHK 0001', true),
  ('TRANSFER FROM SAVINGS', true),
  ('XFER 0002', true),
  ('Internal Trnsfr', true),
  ('ACH TFR 77', true),
  ('Transfers between accounts', true),
  ('Mobile-transfer/0003', true),
  ('Transferred goods store', false),
  ('Check 1001', false),
  ('Test Produce Co', false),
  ('Wire transfer fee', false),
  ('Transfer reversal', false),
  ('Returned transfer', false),
  ('STRIPE TRANSFER', false),
  ('Square Inc transfer', false),
  ('PayPal transfer', false),
  ('Zelle transfer to a person', false),
  ('CASH APP TRANSFER', false),
  ('', false),
  (NULL, false)
) AS t(sample, names);

-- One clear pair, then one difference for each rule. Each rule has its own amount.
SELECT pg_temp.pair(100);
SELECT ok(pg_temp.clear(100), 'a clear pair is clear');
SELECT is((SELECT (outflow_id, inflow_id, entry_day, amount)::text FROM clear_bank_transfers(pg_temp.id('a1'), 'on') WHERE amount = 100),
  (pg_temp.id('1001'), pg_temp.id('1002'), '2026-03-05'::date, 100.00)::text, 'the pair has its two lines, its day and its amount');

SELECT pg_temp.line('1011', 'c1', -101); SELECT pg_temp.line('1012', 'c2', 101.01);
SELECT ok(NOT pg_temp.clear(101), 'a different amount is not a transfer');
SELECT pg_temp.line('1021', 'c1', -102); SELECT pg_temp.line('1022', 'c2', 102, p_day => '2026-03-06');
SELECT ok(NOT pg_temp.clear(102), 'a different day waits for a person');
SELECT pg_temp.line('1031', 'c1', -103); SELECT pg_temp.line('1032', 'c2', 103, p_currency => 'cad');
SELECT ok(NOT pg_temp.clear(103), 'a different currency is not a transfer');
SELECT pg_temp.line('1041', 'c1', -104); SELECT pg_temp.line('1042', 'c1', 104);
SELECT ok(NOT pg_temp.clear(104), 'two lines of one account are not a transfer');
SELECT pg_temp.line('1051', 'c1', -105); SELECT pg_temp.line('1052', 'c4', 105);
SELECT ok(NOT pg_temp.clear(105), 'an inflow account with no link waits for a person');
SELECT pg_temp.line('1071', 'c4', -107); SELECT pg_temp.line('1072', 'c2', 107);
SELECT ok(NOT pg_temp.clear(107), 'an outflow account with no link waits for a person');
SELECT pg_temp.pair(108); UPDATE chart_of_accounts SET is_active = false WHERE id = pg_temp.id('ac02');
SELECT ok(NOT pg_temp.clear(108), 'an inflow account that is not active waits for a person');
UPDATE chart_of_accounts SET is_active = (id <> pg_temp.id('ac01')) WHERE id IN (pg_temp.id('ac01'), pg_temp.id('ac02'));
SELECT ok(NOT pg_temp.clear(108), 'an outflow account that is not active waits for a person');
UPDATE chart_of_accounts SET is_active = true WHERE id = pg_temp.id('ac01');
SELECT ok(pg_temp.clear(108), 'with two active accounts the pair is clear');
SELECT pg_temp.line('1061', 'c1', -106); SELECT pg_temp.line('1062', 'c9', 106, p_restaurant => 'b1');
SELECT ok(NOT pg_temp.clear(106), 'a line of a different restaurant is not the other side');
SELECT is((SELECT count(*)::int FROM clear_bank_transfers(pg_temp.id('b1'), 'on')), 0, 'the other restaurant has no pair');

-- more than one possible match, on each side
SELECT pg_temp.pair(110); SELECT pg_temp.line('1103', 'c3', 110);
SELECT ok(NOT pg_temp.clear(110), 'two inflows fit the outflow');
SELECT pg_temp.pair(111); SELECT pg_temp.line('1113', 'c3', -111);
SELECT ok(NOT pg_temp.clear(111), 'two outflows fit the inflow');
SELECT pg_temp.pair(112); SELECT pg_temp.line('1123', 'c3', 112, 'Test deposit', '2026-03-09');
SELECT ok(NOT pg_temp.clear(112), 'an open line within 5 days also fits, with any text');
SELECT pg_temp.pair(113); SELECT pg_temp.line('1133', 'c3', 113, p_day => '2026-03-11');
SELECT ok(pg_temp.clear(113), 'a line 6 days away does not fit');
SELECT pg_temp.pair(114); SELECT pg_temp.line('1143', 'c3', 114);
UPDATE bank_transactions SET is_categorized = true, category_id = pg_temp.id('ac06') WHERE id = pg_temp.id('1143');
SELECT ok(NOT pg_temp.clear(114), 'a line with a category that names a transfer also fits');
SELECT pg_temp.pair(115); SELECT pg_temp.line('1153', 'c3', 115, 'Test deposit');
UPDATE bank_transactions SET is_categorized = true, category_id = pg_temp.id('ac06') WHERE id = pg_temp.id('1153');
SELECT ok(pg_temp.clear(115), 'a line with a category and no transfer text does not fit');
SELECT pg_temp.pair(116); SELECT pg_temp.line('1163', 'c3', 116);
UPDATE bank_transactions SET excluded_reason = 'Duplicate' WHERE id = pg_temp.id('1163');
SELECT ok(pg_temp.clear(116), 'an excluded line does not fit');

-- the bank text of each side
SELECT pg_temp.line('1201', 'c1', -120, 'Test Produce Co'); SELECT pg_temp.line('1202', 'c2', 120);
SELECT ok(NOT pg_temp.clear(120), 'the outflow text must name a transfer');
SELECT pg_temp.line('1211', 'c1', -121); SELECT pg_temp.line('1212', 'c2', 121, 'Test deposit');
SELECT ok(NOT pg_temp.clear(121), 'the inflow text must name a transfer');

-- the state at the bank
SELECT pg_temp.line('1301', 'c1', -130, p_status => 'pending'); SELECT pg_temp.line('1302', 'c2', 130);
SELECT ok(NOT pg_temp.clear(130), 'a pending outflow waits');
SELECT pg_temp.line('1311', 'c1', -131); SELECT pg_temp.line('1312', 'c2', 131, p_status => 'void');
SELECT ok(NOT pg_temp.clear(131), 'a canceled inflow is not recorded');
SELECT pg_temp.pair(132); UPDATE bank_transactions SET raw_data = '{"status":"void"}' WHERE id = pg_temp.id('1321');
SELECT ok(NOT pg_temp.clear(132), 'a cancel in the Stripe copy counts');
SELECT pg_temp.pair(133);
INSERT INTO bank_feed_changes (bank_transaction_id, restaurant_id, reason, stripe_data, new_status, new_amount)
VALUES (pg_temp.id('1332'), pg_temp.id('a1'), 'older_line', '{}', 'void', 133);
SELECT ok(NOT pg_temp.clear(133), 'a bank change that waits for a person stops the pair');

-- the work of a person
SELECT pg_temp.pair(140); UPDATE bank_transactions SET category_id = pg_temp.id('ac06') WHERE id = pg_temp.id('1401');
SELECT ok(NOT pg_temp.clear(140), 'a line with a category stays');
SELECT pg_temp.pair(141); SELECT categorize_bank_transaction(pg_temp.id('1411'), pg_temp.id('ac06'));
SELECT ok(NOT pg_temp.clear(141), 'a line in the books stays');
SELECT pg_temp.pair(142);
SELECT split_bank_transaction(pg_temp.id('1421'), jsonb_build_array(
  jsonb_build_object('category_id', pg_temp.id('ac06'), 'amount', 100), jsonb_build_object('category_id', pg_temp.id('ac07'), 'amount', 42)));
SELECT ok(NOT pg_temp.clear(142), 'a split line stays');
SELECT pg_temp.pair(143); UPDATE bank_transactions SET excluded_reason = 'Personal' WHERE id = pg_temp.id('1432');
SELECT ok(NOT pg_temp.clear(143), 'an excluded line stays');
SELECT pg_temp.pair(144); UPDATE bank_transactions SET automation_hold = true WHERE id = pg_temp.id('1441');
SELECT ok(NOT pg_temp.clear(144), 'a line that a person cleared stays');
SELECT pg_temp.pair(145);
INSERT INTO pending_outflows (restaurant_id, vendor_name, category_id, payment_method, amount, issue_date, linked_bank_transaction_id, status)
VALUES (pg_temp.id('a1'), 'Test Vendor', pg_temp.id('ac06'), 'check', 145, '2026-03-04', pg_temp.id('1451'), 'cleared');
SELECT ok(NOT pg_temp.clear(145), 'a line with a matched expense stays');
SELECT pg_temp.pair(146);
INSERT INTO pending_outflows (restaurant_id, vendor_name, category_id, payment_method, amount, issue_date)
VALUES (pg_temp.id('a1'), 'Test Vendor', pg_temp.id('ac06'), 'check', 146, '2026-03-04');
SELECT ok(NOT pg_temp.clear(146), 'an open expense that fits exactly is a second match');
SELECT pg_temp.pair(147);
SET LOCAL session_replication_role = replica;
UPDATE bank_transactions SET is_reconciled = true WHERE id = pg_temp.id('1471');
SET LOCAL session_replication_role = origin;
SELECT ok(NOT pg_temp.clear(147), 'a reconciled line stays');
SELECT pg_temp.pair(148);
UPDATE bank_transactions SET is_transfer = true, transfer_check_pending = true WHERE id = pg_temp.id('1482');
SELECT ok(NOT pg_temp.clear(148), 'a line that waits for its transfer check stays');

-- a transfer that waits for this line, with a text that does not name a transfer
SELECT pg_temp.line('1493', 'c3', -149, 'ACH debit', '2026-02-20');
SELECT create_one_sided_transfer(pg_temp.id('1493'), pg_temp.id('c2'));
SELECT pg_temp.pair(149);
SELECT is((SELECT transfer_pair_id FROM bank_transactions WHERE id = pg_temp.id('1492')), pg_temp.id('1493'), 'the waiting transfer takes its line');
SELECT ok(NOT pg_temp.clear(149), 'the other outflow stays for a person');
SELECT pg_temp.pair(150);
SELECT pg_temp.line('1503', 'c3', -150, 'ACH debit', '2026-02-20');
SELECT create_one_sided_transfer(pg_temp.id('1503'), pg_temp.id('c2'), true);
SELECT ok(NOT pg_temp.clear(150), 'a transfer that still waits for the inflow comes first');

-- copies of one payment
SELECT pg_temp.pair(155); SELECT accept_bank_transfer(pg_temp.id('1551'), pg_temp.id('1552'));
SELECT pg_temp.line('1553', 'c1', -155); SELECT pg_temp.line('1554', 'c2', 155);
SELECT ok(NOT pg_temp.clear(155), 'a second pair with the same accounts, amount and day can be a copy');

-- the closed month
SELECT pg_temp.line('1601', 'c1', -160, p_day => '2026-01-15'); SELECT pg_temp.line('1602', 'c2', 160, p_day => '2026-01-15');
SELECT ok(NOT pg_temp.clear(160), 'a closed month does not change');
UPDATE fiscal_periods SET is_closed = false WHERE restaurant_id = pg_temp.id('a1');
SELECT ok(pg_temp.clear(160), 'an open month permits the pair');

-- an undo by a person, and an undo by a caller with no user
SELECT pg_temp.pair(170); SELECT accept_bank_transfer(pg_temp.id('1701'), pg_temp.id('1702'));
SELECT undo_bank_transfer(pg_temp.id('1701'), 'test');
SELECT is((SELECT bool_or(automation_hold) FROM bank_transactions WHERE id IN (pg_temp.id('1701'), pg_temp.id('1702'))), false, 'an undo with no user sets no hold');
SELECT ok(NOT pg_temp.clear(170), 'an undone transfer stays, also with no hold');
SELECT pg_temp.pair(172); SELECT accept_bank_transfer(pg_temp.id('1721'), pg_temp.id('1722'));
SELECT undo_bank_transfer(pg_temp.id('1721'), 'test');
UPDATE bank_transactions SET transfer_undone = false WHERE id IN (pg_temp.id('1721'), pg_temp.id('1722'));
SELECT ok(NOT pg_temp.clear(172), 'a transfer that was undone before this release stays, with no mark');
-- one line of the undone transfer gets a new partner
SELECT is((SELECT count(*)::int FROM bank_transactions WHERE transfer_undone AND id IN (pg_temp.id('1701'), pg_temp.id('1702'))), 2, 'an undo marks both lines');
SELECT is((SELECT count(*)::int FROM bank_transactions WHERE transfer_undone AND amount IN (100, -100, 155, -155)), 0, 'no other line has the mark');
UPDATE bank_transactions SET excluded_reason = 'duplicate' WHERE id = pg_temp.id('1701');
SELECT pg_temp.line('1703', 'c1', -170);
SELECT ok(NOT pg_temp.clear(170), 'the inflow of an undone transfer stays, also with a new outflow');
SELECT pg_temp.pair(171);
SELECT set_config('request.jwt.claims', '{"sub":"94000000-0000-0000-0000-000000000001","role":"authenticated"}', true);
SELECT accept_bank_transfer(pg_temp.id('1711'), pg_temp.id('1712'));
SELECT undo_bank_transfer(pg_temp.id('1712'), 'test');
SELECT set_config('request.jwt.claims', '', true);
SELECT ok(NOT pg_temp.clear(171), 'a pair that a person undid stays');

-- the other banks sync first
SELECT pg_temp.pair(180);
UPDATE bank_transactions SET created_at = now() - interval '1 hour' WHERE id = pg_temp.id('1802');
SELECT ok(pg_temp.clear(180), 'each bank had a sync after the line');
UPDATE connected_banks SET transactions_synced_at = now() - interval '2 hours' WHERE id IN (pg_temp.id('c1'), pg_temp.id('c2'));
SELECT ok(pg_temp.clear(180), 'the refresh of the two banks of the pair ends before their lines come');
UPDATE connected_banks SET transactions_stored_at = now() - interval '2 hours' WHERE id = pg_temp.id('c1');
SELECT ok(pg_temp.clear(180), 'a bank of the pair needs a full sync after its own line only');
UPDATE connected_banks SET transactions_stored_at = now() - interval '2 hours' WHERE id = pg_temp.id('c2');
SELECT ok(NOT pg_temp.clear(180), 'the pair waits while the sync still stores lines of the bank of the inflow');
UPDATE connected_banks SET transactions_stored_at = now() - interval '61 minutes', last_sync_at = now() WHERE id = pg_temp.id('c2');
SELECT ok(NOT pg_temp.clear(180), 'an older sync that ends after the line came is no proof');
UPDATE connected_banks SET transactions_stored_at = now() WHERE id = pg_temp.id('c2');
UPDATE connected_banks SET transactions_stored_at = NULL WHERE id = pg_temp.id('c1');
SELECT ok(NOT pg_temp.clear(180), 'the pair waits for a full sync of the bank of the outflow');
UPDATE connected_banks SET transactions_stored_at = now() WHERE id = pg_temp.id('c1');
UPDATE connected_banks SET transactions_synced_at = now() - interval '2 hours' WHERE id = pg_temp.id('c3');
SELECT ok(NOT pg_temp.clear(180), 'the pair waits for a bank that did not sync yet');
UPDATE connected_banks SET last_sync_at = now() WHERE id = pg_temp.id('c3');
SELECT ok(NOT pg_temp.clear(180), 'a refresh of the balance is not a sync of the transactions');
UPDATE connected_banks SET status = 'requires_reauth' WHERE id = pg_temp.id('c3');
SELECT ok(NOT pg_temp.clear(180), 'the pair also waits for a bank that needs a new sign-in');
UPDATE bank_transactions SET created_at = now() - interval '13 hours' WHERE id = pg_temp.id('1802');
SELECT ok(pg_temp.clear(180), 'after 12 hours the pair does not wait more');
UPDATE bank_transactions SET created_at = now() - interval '1 hour' WHERE id = pg_temp.id('1802');
UPDATE connected_banks SET status = 'disconnected' WHERE id = pg_temp.id('c3');
SELECT ok(pg_temp.clear(180), 'a disconnected bank does not stop the pair');

SELECT ok(pg_temp.clear(100), 'the first pair is still clear');
SELECT * FROM finish();
ROLLBACK;
