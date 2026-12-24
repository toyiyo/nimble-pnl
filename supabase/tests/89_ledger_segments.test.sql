-- Tests for the brand of a ledger line: docs/accounting/packages/09-brand.md. Invented data only.
BEGIN;
SELECT plan(70);
SET LOCAL role TO postgres;

SELECT has_function('public', 'resolve_segment', 'resolve_segment exists');
SELECT has_function('public', 'set_transaction_segment', 'set_transaction_segment exists');
SELECT has_function('public', 'retag_ledger_segments', 'retag_ledger_segments exists');

INSERT INTO auth.users (id, email) VALUES
  ('89000000-0000-0000-0000-000000000001', 'brand-owner@example.com'),
  ('89000000-0000-0000-0000-000000000002', 'brand-outsider@example.com'),
  ('89000000-0000-0000-0000-000000000003', 'brand-staff@example.com');
INSERT INTO restaurants (id, name) VALUES
  ('89000000-0000-0000-0000-0000000000a1', 'Brand Test A'),
  ('89000000-0000-0000-0000-0000000000b1', 'Brand Test B');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ('89000000-0000-0000-0000-000000000001', '89000000-0000-0000-0000-0000000000a1', 'owner'),
  ('89000000-0000-0000-0000-000000000002', '89000000-0000-0000-0000-0000000000b1', 'owner'),
  ('89000000-0000-0000-0000-000000000003', '89000000-0000-0000-0000-0000000000a1', 'staff')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('89000000-0000-0000-0000-00000000ac01', '89000000-0000-0000-0000-0000000000a1', '1000', 'Cash', 'asset', 'cash', 'debit'),
  ('89000000-0000-0000-0000-00000000ac02', '89000000-0000-0000-0000-0000000000a1', '6901', 'Test Supplies', 'expense', 'operating_expenses', 'debit'),
  ('89000000-0000-0000-0000-00000000ac03', '89000000-0000-0000-0000-0000000000a1', '6902', 'Test Repairs', 'expense', 'repairs_maintenance', 'debit'),
  ('89000000-0000-0000-0000-00000000ac04', '89000000-0000-0000-0000-0000000000a1', '4901', 'Test Sales', 'revenue', 'sales', 'credit');
INSERT INTO ledger_segments (id, restaurant_id, name, sort_order) VALUES
  ('89000000-0000-0000-0000-0000000005e1', '89000000-0000-0000-0000-0000000000a1', 'Noodle Example', 1),
  ('89000000-0000-0000-0000-0000000005e2', '89000000-0000-0000-0000-0000000000a1', 'Taco Example', 2),
  ('89000000-0000-0000-0000-0000000005e3', '89000000-0000-0000-0000-0000000000a1', 'Salad Example', 3),
  ('89000000-0000-0000-0000-0000000005f1', '89000000-0000-0000-0000-0000000000b1', 'Other Example', 1);
INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name) VALUES
  ('89000000-0000-0000-0000-0000000000c1', '89000000-0000-0000-0000-0000000000a1', 'fa_brand_1', 'Test Bank');
INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount, status, category_id, is_categorized)
SELECT ('89000000-0000-0000-0000-0000000001' || lpad(n::text, 2, '0'))::uuid,
       '89000000-0000-0000-0000-0000000000a1', '89000000-0000-0000-0000-0000000000c1',
       'brand_tx_' || n, d, descr, amt, 'posted', '89000000-0000-0000-0000-00000000ac02', true
FROM (VALUES (1, '2026-03-05 12:00+00'::timestamptz, 'PAPER SHOP', -50), (2, '2026-03-06 12:00+00', 'PAPER SHOP', -30),
             (3, '2026-03-07 12:00+00', 'HARDWARE', -20), (4, '2020-01-10 12:00+00', 'PAPER SHOP', -10),
             (5, '2026-03-09 12:00+00', 'PAPER SHOP', -15)) v(n, d, descr, amt);
INSERT INTO fiscal_periods (restaurant_id, period_start, period_end, is_closed) VALUES
  ('89000000-0000-0000-0000-0000000000a1', '2020-01-01', '2020-01-31', false);

SELECT set_config('request.jwt.claims', '{"sub":"89000000-0000-0000-0000-000000000001","role":"authenticated"}', true);

CREATE FUNCTION pg_temp.a(n text) RETURNS uuid LANGUAGE sql AS $$ SELECT ('89000000-0000-0000-0000-00000000ac0' || n)::uuid $$;
CREATE FUNCTION pg_temp.s(n text) RETURNS uuid LANGUAGE sql AS $$ SELECT ('89000000-0000-0000-0000-0000000005e' || n)::uuid $$;
CREATE FUNCTION pg_temp.t(n text) RETURNS uuid LANGUAGE sql AS $$ SELECT ('89000000-0000-0000-0000-00000000010' || n)::uuid $$;
CREATE FUNCTION pg_temp.rest() RETURNS uuid LANGUAGE sql AS $$ SELECT '89000000-0000-0000-0000-0000000000a1'::uuid $$;
CREATE FUNCTION pg_temp.active(n text) RETURNS uuid LANGUAGE sql AS $$
  SELECT id FROM journal_entries WHERE reference_type = 'bank_transaction' AND reference_id = pg_temp.t(n)
    AND reversed_by_entry_id IS NULL AND reverses_entry_id IS NULL $$;
CREATE FUNCTION pg_temp.brand(n text, acct uuid) RETURNS uuid LANGUAGE sql AS $$
  SELECT segment_id FROM journal_entry_lines WHERE journal_entry_id = pg_temp.active(n) AND account_id = acct $$;
CREATE FUNCTION pg_temp.post(n text, d date, amt numeric) RETURNS uuid LANGUAGE sql AS $$
  SELECT post_journal_entry(pg_temp.rest(), d, 'Line ' || n, jsonb_build_array(
    jsonb_build_object('account_id', pg_temp.a('2'), 'debit', amt),
    jsonb_build_object('account_id', pg_temp.a('1'), 'credit', amt)), 'bank_transaction', pg_temp.t(n)) $$;

-- order of the levels
SELECT is(resolve_segment(pg_temp.rest(), pg_temp.a('4'), p_pos_system => 'square', p_item_name => 'Ramen'), NULL, 'order: nothing is set, so the line is Shared');
UPDATE chart_of_accounts SET default_segment_id = pg_temp.s('3') WHERE id IN (pg_temp.a('4'), pg_temp.a('2'));
SELECT is(resolve_segment(pg_temp.rest(), pg_temp.a('4'), p_pos_system => 'square', p_item_name => 'Ramen'), pg_temp.s('3'), 'order: the account default');
INSERT INTO ledger_segment_items (restaurant_id, match_type, match_value, segment_id) VALUES (pg_temp.rest(), 'category', 'bowls', pg_temp.s('2'));
SELECT is(resolve_segment(pg_temp.rest(), pg_temp.a('4'), p_pos_system => 'square', p_item_name => 'Ramen', p_pos_category => ' Bowls '), pg_temp.s('2'), 'order: a register category wins over the account default');
INSERT INTO ledger_segment_items (restaurant_id, match_type, match_value, segment_id) VALUES (pg_temp.rest(), 'item', 'ramen', pg_temp.s('1'));
SELECT is(resolve_segment(pg_temp.rest(), pg_temp.a('4'), p_pos_system => 'square', p_item_name => 'Ramen', p_pos_category => 'Bowls'), pg_temp.s('1'), 'order: an item wins over its category');
INSERT INTO ledger_segment_items (restaurant_id, match_type, match_value, pos_system, segment_id) VALUES (pg_temp.rest(), 'item', 'ramen', 'toast', pg_temp.s('2'));
SELECT is(resolve_segment(pg_temp.rest(), pg_temp.a('4'), p_pos_system => 'toast', p_item_name => 'RAMEN'), pg_temp.s('2'), 'order: a row for one register wins over a row for all registers');
INSERT INTO ledger_segment_items (restaurant_id, match_type, match_value, segment_id) VALUES (pg_temp.rest(), 'item', 'gift bag', NULL);
SELECT is(resolve_segment(pg_temp.rest(), pg_temp.a('4'), p_item_name => 'Gift Bag', p_pos_category => 'Bowls'), NULL, 'order: an item can be Shared, and this wins over its category');
INSERT INTO categorization_rules (id, restaurant_id, rule_name, applies_to, item_name_pattern, item_name_match_type, category_id, segment_id, priority) VALUES
  ('89000000-0000-0000-0000-0000000000d1', pg_temp.rest(), 'Ramen rule', 'pos_sales', 'ramen', 'contains', pg_temp.a('4'), pg_temp.s('3'), 5);
SELECT is(resolve_segment(pg_temp.rest(), pg_temp.a('4'), p_pos_system => 'square', p_item_name => 'Ramen'), pg_temp.s('3'), 'order: a rule wins over a register item');
INSERT INTO categorization_rules (id, restaurant_id, rule_name, applies_to, description_pattern, description_match_type, category_id, segment_id, priority) VALUES
  ('89000000-0000-0000-0000-0000000000d2', pg_temp.rest(), 'Paper rule', 'bank_transactions', 'paper', 'contains', pg_temp.a('2'), pg_temp.s('1'), 5);
SELECT is(resolve_segment(pg_temp.rest(), pg_temp.a('2'), pg_temp.t('1')), pg_temp.s('1'), 'order: the function finds the bank rule itself');
SELECT is(resolve_segment(pg_temp.rest(), pg_temp.a('3'), pg_temp.t('1')), NULL, 'a bank rule for a different category does not count');
SELECT is(resolve_segment(pg_temp.rest(), pg_temp.a('3'), pg_temp.t('1'), '89000000-0000-0000-0000-0000000000d2'), pg_temp.s('1'), 'a rule that the caller names counts');
INSERT INTO ledger_segment_choices (restaurant_id, transaction_id, account_id, segment_id) VALUES (pg_temp.rest(), pg_temp.t('1'), NULL, pg_temp.s('2'));
SELECT is(resolve_segment(pg_temp.rest(), pg_temp.a('2'), pg_temp.t('1')), pg_temp.s('2'), 'order: the user wins over the rule');
INSERT INTO ledger_segment_choices (restaurant_id, transaction_id, account_id, segment_id) VALUES (pg_temp.rest(), pg_temp.t('1'), pg_temp.a('2'), NULL);
SELECT is(resolve_segment(pg_temp.rest(), pg_temp.a('2'), pg_temp.t('1')), NULL, 'the user picks Shared for one account, and this wins');
SELECT is(resolve_segment(pg_temp.rest(), pg_temp.a('3'), pg_temp.t('1')), pg_temp.s('2'), 'the choice for the full transaction still counts for a different account');
SELECT is(resolve_segment(pg_temp.rest(), pg_temp.a('1'), pg_temp.t('1')), NULL, 'a balance sheet account is always Shared');
DELETE FROM ledger_segment_choices WHERE restaurant_id = pg_temp.rest();
UPDATE ledger_segments SET is_active = false WHERE id = pg_temp.s('1');
SELECT is(resolve_segment(pg_temp.rest(), pg_temp.a('2'), pg_temp.t('1')), pg_temp.s('1'), 'an inactive brand still counts, so its history stays');
UPDATE ledger_segments SET is_active = true WHERE id = pg_temp.s('1');

-- tenant links
SELECT throws_ok($$UPDATE chart_of_accounts SET default_segment_id = '89000000-0000-0000-0000-0000000005f1' WHERE id = pg_temp.a('4')$$, '23503', NULL, 'an account default cannot use a brand of a different restaurant');
SELECT throws_ok($$UPDATE categorization_rules SET segment_id = '89000000-0000-0000-0000-0000000005f1' WHERE id = '89000000-0000-0000-0000-0000000000d2'$$, '23503', NULL, 'a rule cannot use a brand of a different restaurant');
SELECT throws_ok($$INSERT INTO ledger_segment_choices (restaurant_id, transaction_id, segment_id) VALUES (pg_temp.rest(), pg_temp.t('2'), pg_temp.s('1')), (pg_temp.rest(), pg_temp.t('2'), pg_temp.s('2'))$$, '23505', NULL, 'a transaction has one choice for all accounts');
SELECT throws_ok($$INSERT INTO ledger_segment_items (restaurant_id, match_type, match_value) VALUES (pg_temp.rest(), 'item', 'Not Lower')$$, '23514', NULL, 'a register item uses lower case');

-- set the brand of a posted line
SELECT pg_temp.post('1', '2026-03-05', 50);
SELECT pg_temp.post('2', '2026-03-06', 30);
SELECT pg_temp.post('3', '2026-03-07', 20);
SELECT pg_temp.post('4', '2020-01-10', 10);
-- line 5 has an old reclassification entry
SELECT pg_temp.post('5', '2026-03-09', 15);
INSERT INTO transaction_reclassifications (restaurant_id, bank_transaction_id, original_category_id, new_category_id, reclass_journal_entry_id)
SELECT pg_temp.rest(), pg_temp.t('5'), pg_temp.a('2'), pg_temp.a('3'), post_journal_entry(pg_temp.rest(), '2026-03-09', 'Move', jsonb_build_array(
  jsonb_build_object('account_id', pg_temp.a('3'), 'debit', 15), jsonb_build_object('account_id', pg_temp.a('2'), 'credit', 15)), 'reclassification', gen_random_uuid());
UPDATE fiscal_periods SET is_closed = true WHERE restaurant_id = pg_temp.rest() AND period_start = '2020-01-01';
CREATE TEMP TABLE first_entry AS SELECT pg_temp.active('1') AS id;
SELECT is(set_transaction_segment(pg_temp.t('1'), NULL, pg_temp.s('2'))->>'action', 'replaced', 'set: the entry is reversed and posted again');
SELECT is(pg_temp.brand('1', pg_temp.a('2')), pg_temp.s('2'), 'set: the new entry has the brand');
SELECT is(pg_temp.brand('1', pg_temp.a('1')), NULL, 'set: the bank line stays Shared');
SELECT is((SELECT segment_id FROM journal_entry_lines WHERE journal_entry_id = (SELECT id FROM first_entry) AND account_id = pg_temp.a('2')), NULL, 'set: the old entry does not change');
SELECT is((SELECT sum(debit_amount - credit_amount) FROM journal_entry_lines l JOIN journal_entries e ON e.id = l.journal_entry_id WHERE e.reference_id = pg_temp.t('1') AND l.account_id = pg_temp.a('2')), 50.00, 'set: the account total does not change');
SELECT is((SELECT current_balance FROM chart_of_accounts WHERE id = pg_temp.a('2')), 110.00, 'set: the cached balance is still correct');
SELECT is((SELECT count(*)::int FROM journal_entries WHERE reference_id = pg_temp.t('1')), 3, 'set: the original, the reversal and the new entry exist');
SELECT is(set_transaction_segment(pg_temp.t('1'), NULL, pg_temp.s('2'))->>'action', 'unchanged', 'set: the same brand again changes nothing');
SELECT throws_ok($$SELECT set_transaction_segment(pg_temp.t('1'), NULL, '89000000-0000-0000-0000-0000000005f1')$$, 'LG004', NULL, 'set: a brand of a different restaurant is refused');
SELECT throws_ok($$SELECT set_transaction_segment(pg_temp.t('4'), NULL, pg_temp.s('2'))$$, 'LG002', NULL, 'closed month: the change is refused');
SELECT throws_ok($$SELECT set_transaction_segment(pg_temp.t('5'), NULL, pg_temp.s('2'))$$, 'LG006', NULL, 'set: a transaction with an old reclassification entry is refused');
SELECT is((SELECT count(*)::int FROM ledger_segment_choices WHERE transaction_id = pg_temp.t('4')), 0, 'closed month: the choice also rolls back');

-- retag
CREATE TEMP TABLE before_retag AS SELECT count(*)::int AS n FROM journal_entries;
SELECT is(retag_ledger_segments(pg_temp.rest(), '2020-01-01', '2026-03-31') - 'confirm',
  '{"to_change": 2, "changed": 0, "remaining": 2, "closed": 1, "blocked": 1}'::jsonb, 'retag: the preview counts the open and the closed entries');
SELECT is((SELECT count(*)::int FROM journal_entries), (SELECT n FROM before_retag), 'retag: the preview writes nothing');
SELECT is(retag_ledger_segments(pg_temp.rest(), '2020-01-01', '2026-03-31', true, 1)->>'remaining', '1', 'retag: a batch limit leaves the rest for the next call');
SELECT is(retag_ledger_segments(pg_temp.rest(), '2020-01-01', '2026-03-31', true)->>'changed', '1', 'retag: the next call does the rest');
SELECT is(pg_temp.brand('2', pg_temp.a('2')), pg_temp.s('1'), 'retag: a rule sets the brand');
SELECT is(pg_temp.brand('3', pg_temp.a('2')), pg_temp.s('3'), 'retag: the account default sets the brand');
SELECT is(pg_temp.brand('1', pg_temp.a('2')), pg_temp.s('2'), 'retag: the choice of the user stays');
SELECT is(retag_ledger_segments(pg_temp.rest(), '2020-01-01', '2026-03-31', true)->>'changed', '0', 'retag: a second run changes nothing');
SELECT is(set_transaction_segment(pg_temp.t('1'), p_clear => true)->>'action', 'replaced', 'set: a clear goes back to the rules');
SELECT is(pg_temp.brand('1', pg_temp.a('2')), pg_temp.s('1'), 'set: after the clear the rule gives the brand');

-- lists for the screens
SELECT set_transaction_segment(pg_temp.t('3'), pg_temp.a('2'), pg_temp.s('2'));
SELECT results_eq($$SELECT transaction_id, account_id, segment_name, amount, is_user_choice FROM get_transaction_segments(pg_temp.rest(), ARRAY[pg_temp.t('2'), pg_temp.t('3')]) ORDER BY transaction_id$$,
  $$VALUES (pg_temp.t('2'), pg_temp.a('2'), 'Noodle Example'::text, 30.00, false), (pg_temp.t('3'), pg_temp.a('2'), 'Taco Example', 20.00, true)$$, 'lists: the brand of each transaction, without the bank line');
INSERT INTO unified_sales (restaurant_id, pos_system, external_order_id, item_name, total_price, sale_date, pos_category) VALUES
  (pg_temp.rest(), 'square', 'brand-o1', 'Ramen', 12, current_date - 1, 'Bowls'), (pg_temp.rest(), 'square', 'brand-o2', ' ramen', 12, current_date - 1, 'Bowls');
SELECT results_eq($$SELECT match_type, match_value, sale_count, is_set, segment_id FROM get_segment_pos_candidates(pg_temp.rest())$$,
  $$VALUES ('category'::text, 'bowls'::text, 2::bigint, true, pg_temp.s('2')), ('item', 'ramen', 2, true, pg_temp.s('1'))$$, 'lists: each register category and item, with its brand');

-- one bill, two split lines, one account, two brands
INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount, status, is_split, is_categorized)
SELECT pg_temp.t(n::text), pg_temp.rest(), '89000000-0000-0000-0000-0000000000c1', 'brand_split_' || n, '2026-04-05 12:00+00', 'PAPER SHOP', -100, 'posted', true, true FROM generate_series(6, 7) n;
INSERT INTO bank_transaction_splits (transaction_id, category_id, amount, segment_id) VALUES
  (pg_temp.t('6'), pg_temp.a('2'), 50, pg_temp.s('2')), (pg_temp.t('6'), pg_temp.a('2'), 50, pg_temp.s('3')),
  (pg_temp.t('7'), pg_temp.a('2'), 70, pg_temp.s('2')), (pg_temp.t('7'), pg_temp.a('2'), 30, NULL);
SELECT post_bank_transaction_entry(pg_temp.t('6'), jsonb_build_array(
  jsonb_build_object('account_id', pg_temp.a('2'), 'debit', 50, 'segment_id', pg_temp.s('2')), jsonb_build_object('account_id', pg_temp.a('2'), 'debit', 50, 'segment_id', pg_temp.s('3'))));
SELECT post_bank_transaction_entry(pg_temp.t('7'), jsonb_build_array(
  jsonb_build_object('account_id', pg_temp.a('2'), 'debit', 70, 'segment_id', pg_temp.s('2')), jsonb_build_object('account_id', pg_temp.a('2'), 'debit', 30)));
CREATE FUNCTION pg_temp.brands(n text) RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(l.debit_amount::int || ' ' || COALESCE(s.name, 'Shared'), ', ' ORDER BY l.debit_amount DESC, s.name)
  FROM journal_entry_lines l LEFT JOIN ledger_segments s ON s.id = l.segment_id WHERE l.journal_entry_id = pg_temp.active(n) AND l.account_id = pg_temp.a('2') $$;
SELECT is(retag_ledger_segments(pg_temp.rest(), '2026-04-01', '2026-04-30', true)->>'changed', '1', 'split: the retag changes only the line with no brand of its own');
SELECT is(pg_temp.brands('6'), '50 Salad Example, 50 Taco Example', 'split: two lines on one account keep two brands');
SELECT is(pg_temp.brands('7'), '70 Taco Example, 30 Noodle Example', 'split: a rule sets only the line with no brand of its own');
UPDATE bank_transaction_splits SET amount = 60 WHERE transaction_id = pg_temp.t('6') AND segment_id = pg_temp.s('2');
SELECT is(retag_ledger_segments(pg_temp.rest(), '2026-04-01', '2026-04-30')->>'blocked', '1', 'split: an entry that does not agree with its split rows is not changed');
UPDATE bank_transaction_splits SET amount = 50 WHERE transaction_id = pg_temp.t('6');
SELECT set_transaction_segment(pg_temp.t('6'), pg_temp.a('2'), pg_temp.s('1'));
SELECT is(pg_temp.brands('6'), '50 Noodle Example, 50 Noodle Example', 'split: a choice for the account replaces the brands of its split lines');

UPDATE bank_transaction_splits SET segment_id = pg_temp.s('2') WHERE transaction_id = pg_temp.t('6');
SELECT set_transaction_segment(pg_temp.t('6'), p_clear => true);
SELECT is(pg_temp.brands('6'), '50 Taco Example, 50 Taco Example', 'split: a clear deletes the choice and keeps the brands of the split lines');
-- a loan payment: principal and supplies
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  (pg_temp.a('5'), pg_temp.rest(), '2901', 'Test Loan', 'liability', 'loan', 'credit');
INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount, status, is_split)
VALUES (pg_temp.t('9'), pg_temp.rest(), '89000000-0000-0000-0000-0000000000c1', 'brand_tx_9', '2026-04-07 12:00+00', 'PAPER SHOP', -30, 'posted', true);
INSERT INTO bank_transaction_splits (transaction_id, category_id, amount, segment_id) VALUES (pg_temp.t('9'), pg_temp.a('5'), 20, pg_temp.s('2')), (pg_temp.t('9'), pg_temp.a('2'), 10, pg_temp.s('2'));
SELECT post_bank_transaction_entry(pg_temp.t('9'), jsonb_build_array(
  jsonb_build_object('account_id', pg_temp.a('5'), 'debit', 20), jsonb_build_object('account_id', pg_temp.a('2'), 'debit', 10)));
SELECT retag_ledger_segments(pg_temp.rest(), '2026-04-07', '2026-04-07', true);
SELECT is(pg_temp.brand('9', pg_temp.a('5')), NULL, 'split: a balance sheet line stays Shared');
SELECT is(pg_temp.brand('9', pg_temp.a('2')), pg_temp.s('2'), 'split: the cost line gets its brand');

-- a brand change keeps the source, and no blocked account stops it
SAVEPOINT retag_source;
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  (pg_temp.a('6'), pg_temp.rest(), '2902', 'Test Deposits Held', 'liability', 'other_current_liabilities', 'credit');
INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount, status)
SELECT pg_temp.t(x), pg_temp.rest(), '89000000-0000-0000-0000-0000000000c1', 'brand_src_' || x, '2026-04-20 12:00+00', 'PAPER SHOP', -30, 'posted' FROM unnest(ARRAY['a', 'b', 'c']) x;
SELECT post_bank_transaction_entry(pg_temp.t(x), jsonb_build_array(
  jsonb_build_object('account_id', pg_temp.a(CASE x WHEN 'b' THEN '2' ELSE '6' END), 'debit', 20), jsonb_build_object('account_id', pg_temp.a('2'), 'debit', 10)), NULL, src)
FROM (VALUES ('a', 'user'), ('b', 'rule'), ('c', 'rule')) v(x, src);
-- The owner gives the account a role that needs a person. From now on, the guard
-- of package 10 refuses it for a rule and for the AI. This is a copy of that guard.
INSERT INTO ledger_account_roles (restaurant_id, role, account_id) VALUES (pg_temp.rest(), 'transfer_clearing', pg_temp.a('6'));
CREATE FUNCTION pg_temp.guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.journal_entries e WHERE e.id = NEW.journal_entry_id AND e.entry_source IN ('ai', 'rule') AND e.reverses_entry_id IS NULL)
     AND EXISTS (SELECT 1 FROM public.ledger_account_roles r WHERE r.account_id = NEW.account_id AND r.role = 'transfer_clearing') THEN
    RAISE EXCEPTION 'A person must pick this account' USING ERRCODE = 'LG008';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER test_guard BEFORE INSERT ON journal_entry_lines FOR EACH ROW EXECUTE FUNCTION pg_temp.guard();
CREATE FUNCTION pg_temp.src(n text) RETURNS text LANGUAGE sql AS $$ SELECT entry_source FROM journal_entries WHERE id = pg_temp.active(n) $$;
SELECT is(retag_ledger_segments(pg_temp.rest(), '2026-04-20', '2026-04-20') - 'confirm' - 'remaining' - 'changed', '{"to_change": 3, "closed": 0, "blocked": 0}'::jsonb, 'source: the preview counts all three entries');
SELECT lives_ok($$SELECT retag_ledger_segments(pg_temp.rest(), '2026-04-20', '2026-04-20', true)$$, 'source: a blocked account does not stop the retag');
SELECT is((SELECT count(*)::int FROM unnest(ARRAY['a', 'b', 'c']) x WHERE EXISTS (SELECT 1 FROM journal_entry_lines l WHERE l.journal_entry_id = pg_temp.active(x) AND l.account_id = pg_temp.a('2') AND l.segment_id = pg_temp.s('1'))), 3, 'source: the retag changes the number of entries that the preview gave');
SELECT is(ARRAY[pg_temp.src('a'), pg_temp.src('b')], ARRAY['user', 'rule'], 'source: each entry keeps the source that it had');
SELECT set_transaction_segment(pg_temp.t('b'), NULL, pg_temp.s('2'));
SELECT is(pg_temp.src('b'), 'rule', 'source: a brand that the user picks does not change who chose the account');
SELECT lives_ok($$SELECT set_transaction_segment(pg_temp.t('c'), NULL, pg_temp.s('2'))$$, 'source: the user can also set the brand of an entry with a blocked account');
ROLLBACK TO retag_source;

-- a clear for one account, when the choice is for the full transaction
INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount, status)
VALUES (pg_temp.t('8'), pg_temp.rest(), '89000000-0000-0000-0000-0000000000c1', 'brand_tx_8', '2026-04-06 12:00+00', 'PAPER SHOP', -10, 'posted');
SELECT post_journal_entry(pg_temp.rest(), '2026-04-06', 'Two accounts', jsonb_build_array(
  jsonb_build_object('account_id', pg_temp.a('2'), 'debit', 6), jsonb_build_object('account_id', pg_temp.a('3'), 'debit', 4),
  jsonb_build_object('account_id', pg_temp.a('1'), 'credit', 10)), 'bank_transaction', pg_temp.t('8'));
SELECT set_transaction_segment(pg_temp.t('8'), NULL, pg_temp.s('2'));
SELECT set_transaction_segment(pg_temp.t('8'), pg_temp.a('2'), p_clear => true);
SELECT is(pg_temp.brand('8', pg_temp.a('2')), pg_temp.s('1'), 'clear: the account goes back to its rule');
SELECT is(pg_temp.brand('8', pg_temp.a('3')), pg_temp.s('2'), 'clear: the other account keeps the choice');

-- the matcher gets the vendor and the bank account (package 10 uses them)
SAVEPOINT matcher;
DROP FUNCTION find_matching_rules_for_bank_transaction(uuid, jsonb);
CREATE FUNCTION find_matching_rules_for_bank_transaction(p_restaurant_id uuid, p_transaction jsonb)
RETURNS TABLE (rule_id uuid, rule_name text, category_id uuid, priority integer, is_split_rule boolean, split_categories jsonb, supplier_id uuid) LANGUAGE sql STABLE AS $$
  SELECT '89000000-0000-0000-0000-0000000000d2'::uuid, ''::text, pg_temp.a('2'), 1, false, NULL::jsonb, NULL::uuid
  WHERE p_transaction ->> 'merchant_name' = 'Paper Vendor' AND p_transaction ->> 'connected_bank_id' = '89000000-0000-0000-0000-0000000000c1' $$;
UPDATE bank_transactions SET merchant_name = 'Paper Vendor' WHERE id = pg_temp.t('2');
SELECT is(resolve_segment(pg_temp.rest(), pg_temp.a('2'), pg_temp.t('2')), pg_temp.s('1'), 'the matcher gets merchant_name and connected_bank_id');
ROLLBACK TO matcher;
SELECT throws_ok($$INSERT INTO ledger_segments (restaurant_id, name) VALUES (pg_temp.rest(), 'shared ')$$, '23514', NULL, 'a brand cannot have the name of a report column');

-- access
SELECT set_config('request.jwt.claims', '{"sub":"89000000-0000-0000-0000-000000000002","role":"authenticated"}', true);
SELECT throws_ok($$SELECT set_transaction_segment(pg_temp.t('1'), NULL, pg_temp.s('2'))$$, '42501', NULL, 'access: a user of a different restaurant cannot set a brand');
SELECT throws_ok($$SELECT retag_ledger_segments(pg_temp.rest(), '2026-01-01', '2026-03-31')$$, '42501', NULL, 'access: a user of a different restaurant cannot run the retag');
SELECT throws_ok($$SELECT * FROM get_transaction_segments(pg_temp.rest(), ARRAY[pg_temp.t('1')])$$, '42501', NULL, 'access: a user of a different restaurant cannot read the brands');
SELECT set_config('request.jwt.claims', '{"sub":"89000000-0000-0000-0000-000000000003","role":"authenticated"}', true);
SELECT throws_ok($$SELECT set_transaction_segment(pg_temp.t('1'), NULL, pg_temp.s('2'))$$, '42501', NULL, 'access: a staff member cannot set a brand');
SELECT ok(NOT has_function_privilege('anon', 'set_transaction_segment(uuid,uuid,uuid,boolean)', 'execute')
  AND NOT has_function_privilege('anon', 'retag_ledger_segments(uuid,date,date,boolean,integer)', 'execute')
  AND NOT has_function_privilege('anon', 'get_transaction_segments(uuid,uuid[])', 'execute')
  AND NOT has_function_privilege('anon', 'get_segment_pos_candidates(uuid,text,integer,integer)', 'execute')
  AND NOT has_function_privilege('authenticated', 'resolve_segment(uuid,uuid,uuid,uuid,text,text,text)', 'execute')
  AND NOT has_function_privilege('authenticated', 'ledger_repost_segments(uuid,text)', 'execute'),
  'access: anonymous callers have no function, and clients cannot call the private functions');
SET LOCAL ROLE authenticated;
SELECT is((SELECT count(*)::int FROM ledger_segment_items), 0, 'access: a staff member sees no register rows');
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
