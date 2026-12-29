-- Tests for a full register, a bank account and a payee as the source of a brand, and for past register days.
-- Design: docs/superpowers/specs/2026-12-28-brand-setup-guide-design.md. Invented data only.
BEGIN;
SELECT plan(85);
SET LOCAL role TO postgres;

SELECT has_table('public', 'ledger_segment_bank_sources', 'the table for bank accounts and payees exists');
SELECT has_table('public', 'ledger_segment_setup', 'the table for the setup step exists');
SELECT has_function('public', 'retag_sales_days', 'retag_sales_days exists');
SELECT has_function('public', 'preview_ledger_segments', 'preview_ledger_segments exists');

INSERT INTO auth.users (id, email) VALUES
  ('89500000-0000-0000-0000-000000000001', 'source-owner@example.com'),
  ('89500000-0000-0000-0000-000000000002', 'source-outsider@example.com'),
  ('89500000-0000-0000-0000-000000000003', 'source-staff@example.com');
INSERT INTO restaurants (id, name, timezone) VALUES
  ('89500000-0000-0000-0000-0000000000a1', 'Source Test A', 'America/Chicago'),
  ('89500000-0000-0000-0000-0000000000b1', 'Source Test B', 'America/Chicago');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ('89500000-0000-0000-0000-000000000001', '89500000-0000-0000-0000-0000000000a1', 'owner'),
  ('89500000-0000-0000-0000-000000000002', '89500000-0000-0000-0000-0000000000b1', 'owner'),
  ('89500000-0000-0000-0000-000000000003', '89500000-0000-0000-0000-0000000000a1', 'staff')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;

CREATE FUNCTION pg_temp.rest() RETURNS uuid LANGUAGE sql AS $$ SELECT '89500000-0000-0000-0000-0000000000a1'::uuid $$;
CREATE FUNCTION pg_temp.a(n text) RETURNS uuid LANGUAGE sql AS $$ SELECT ('89500000-0000-0000-0000-00000000ac' || n)::uuid $$;
CREATE FUNCTION pg_temp.s(n text) RETURNS uuid LANGUAGE sql AS $$ SELECT ('89500000-0000-0000-0000-0000000005e' || n)::uuid $$;
CREATE FUNCTION pg_temp.t(n text) RETURNS uuid LANGUAGE sql AS $$ SELECT ('89500000-0000-0000-0000-00000000010' || n)::uuid $$;
CREATE FUNCTION pg_temp.b(n text) RETURNS uuid LANGUAGE sql AS $$ SELECT ('89500000-0000-0000-0000-0000000000c' || n)::uuid $$;

DELETE FROM chart_of_accounts WHERE restaurant_id = pg_temp.rest();
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  (pg_temp.a('01'), pg_temp.rest(), '1000', 'Cash', 'asset', 'cash', 'debit'),
  (pg_temp.a('12'), pg_temp.rest(), 'A12', 'Undeposited Funds', 'asset', 'cash', 'debit'),
  (pg_temp.a('21'), pg_temp.rest(), 'L21', 'Sales Tax Payable', 'liability', 'other_liabilities', 'credit'),
  (pg_temp.a('22'), pg_temp.rest(), 'L22', 'Tips Payable', 'liability', 'payroll_liabilities', 'credit'),
  (pg_temp.a('40'), pg_temp.rest(), 'R40', 'Food Sales', 'revenue', 'food_sales', 'credit'),
  (pg_temp.a('42'), pg_temp.rest(), 'R42', 'Discounts Given', 'revenue', 'other_income', 'debit'),
  (pg_temp.a('43'), pg_temp.rest(), 'R43', 'Refunds & Returns', 'revenue', 'other_income', 'debit'),
  (pg_temp.a('44'), pg_temp.rest(), 'R44', 'Cash Over/Short', 'expense', 'operating_expenses', 'debit'),
  (pg_temp.a('60'), pg_temp.rest(), 'E60', 'Test Supplies', 'expense', 'operating_expenses', 'debit');
INSERT INTO ledger_segments (id, restaurant_id, name, sort_order) VALUES
  (pg_temp.s('1'), pg_temp.rest(), 'Noodle Example', 1),
  (pg_temp.s('2'), pg_temp.rest(), 'Pretzel Example', 2),
  ('89500000-0000-0000-0000-0000000005f1', '89500000-0000-0000-0000-0000000000b1', 'Other Example', 1);
INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name, account_mask) VALUES
  (pg_temp.b('1'), pg_temp.rest(), 'fa_source_1', 'Test Bank', '0001'),
  (pg_temp.b('2'), pg_temp.rest(), 'fa_source_2', 'Test Bank', '0002'),
  (pg_temp.b('9'), '89500000-0000-0000-0000-0000000000b1', 'fa_source_9', 'Other Bank', '0009');
INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount, status, category_id, is_categorized)
SELECT pg_temp.t(n), pg_temp.rest(), pg_temp.b(bank), 'source_tx_' || n, current_date - 10, descr, amt, 'posted', pg_temp.a('60'), true
FROM (VALUES ('1', '1', 'MEAL COURIER 4411', 90), ('2', '2', 'MEAL COURIER 9922', 40), ('3', '1', 'LANDLORD', -70),
             ('4', '2', 'NOODLE EXAMPLE ROYALTY 12', -20), ('5', '1', 'PAPER SHOP', -10)) v(n, bank, descr, amt);

SELECT set_config('request.jwt.claims', '{"sub":"89500000-0000-0000-0000-000000000001","role":"authenticated"}', true);

-- ---- a full register ------------------------------------------------------
CREATE FUNCTION pg_temp.sold(pos text, item text, cat text DEFAULT NULL) RETURNS uuid LANGUAGE sql AS $$
  SELECT resolve_segment(pg_temp.rest(), pg_temp.a('40'), p_pos_system => pos, p_item_name => item, p_pos_category => cat) $$;
UPDATE chart_of_accounts SET default_segment_id = pg_temp.s('2') WHERE id = pg_temp.a('40');
SELECT is(pg_temp.sold('toast', 'Ramen'), pg_temp.s('2'), 'register: with no answer, the setting of the account counts');
INSERT INTO ledger_segment_items (restaurant_id, match_type, match_value, pos_system, segment_id) VALUES
  (pg_temp.rest(), 'register', '*', 'toast', pg_temp.s('1')), (pg_temp.rest(), 'register', '*', 'square', NULL);
SELECT is(pg_temp.sold('toast', 'Ramen'), pg_temp.s('1'), 'register: the full register wins over the setting of the account');
SELECT is(pg_temp.sold('square', 'Ramen'), pg_temp.s('2'), 'register: "It sells more than one" gives no brand, so the setting of the account counts');
SELECT is(pg_temp.sold('clover', 'Ramen'), pg_temp.s('2'), 'register: a different register does not change');
SELECT is(resolve_segment(pg_temp.rest(), pg_temp.a('43'), p_pos_system => 'toast'), pg_temp.s('1'), 'register: a line with no item gets the brand of the register');
SELECT is(resolve_segment(pg_temp.rest(), pg_temp.a('21'), p_pos_system => 'toast'), NULL, 'register: a balance sheet account is always Shared');
INSERT INTO ledger_segment_items (restaurant_id, match_type, match_value, pos_system, segment_id) VALUES
  (pg_temp.rest(), 'category', 'snacks', 'toast', pg_temp.s('2')), (pg_temp.rest(), 'category', 'drinks', '', NULL);
SELECT is(pg_temp.sold('toast', 'Bites', 'Snacks'), pg_temp.s('2'), 'register: a category wins over the full register');
SELECT is(pg_temp.sold('toast', 'Cola', 'Drinks'), NULL, 'register: an old choice for all registers also wins over the full register');
INSERT INTO ledger_segment_items (restaurant_id, match_type, match_value, pos_system, segment_id) VALUES
  (pg_temp.rest(), 'item', 'bites', 'toast', pg_temp.s('1'));
SELECT is(pg_temp.sold('toast', 'Bites', 'Snacks'), pg_temp.s('1'), 'register: an item wins over its category');
INSERT INTO categorization_rules (id, restaurant_id, rule_name, applies_to, item_name_pattern, item_name_match_type, category_id, segment_id, priority) VALUES
  ('89500000-0000-0000-0000-0000000000d1', pg_temp.rest(), 'Ramen rule', 'pos_sales', 'ramen', 'contains', pg_temp.a('40'), pg_temp.s('2'), 5);
SELECT is(pg_temp.sold('toast', 'Ramen'), pg_temp.s('2'), 'register: a rule wins over the full register');
DELETE FROM categorization_rules WHERE restaurant_id = pg_temp.rest();
SELECT throws_ok($$INSERT INTO ledger_segment_items (restaurant_id, match_type, match_value, pos_system) VALUES (pg_temp.rest(), 'register', '*', '')$$, '23514', NULL, 'register: the row must name a register');
SELECT throws_ok($$INSERT INTO ledger_segment_items (restaurant_id, match_type, match_value, pos_system) VALUES (pg_temp.rest(), 'register', 'toast', 'toast')$$, '23514', NULL, 'register: one value only, so a register has one row');
UPDATE chart_of_accounts SET default_segment_id = NULL WHERE id = pg_temp.a('40');

-- ---- a bank account and a payee -------------------------------------------
CREATE FUNCTION pg_temp.bank(n text) RETURNS uuid LANGUAGE sql AS $$ SELECT resolve_segment(pg_temp.rest(), pg_temp.a('60'), pg_temp.t(n)) $$;
SELECT is(pg_temp.bank('1'), NULL, 'bank: nothing is set, so the line is Shared');
INSERT INTO ledger_segment_bank_sources (restaurant_id, connected_bank_id, segment_id) VALUES
  (pg_temp.rest(), pg_temp.b('1'), pg_temp.s('1')), (pg_temp.rest(), pg_temp.b('2'), pg_temp.s('2'));
SELECT is(ARRAY[pg_temp.bank('1'), pg_temp.bank('2')], ARRAY[pg_temp.s('1'), pg_temp.s('2')], 'bank: one seller name in two bank accounts gives two brands');
SELECT is(pg_temp.bank('3'), pg_temp.s('1'), 'bank: a cost from the account has the brand of the account');
UPDATE ledger_segment_bank_sources SET money_in_only = true WHERE connected_bank_id = pg_temp.b('1');
SELECT is(pg_temp.bank('3'), NULL, 'bank: with "money in only", a cost from the account stays Shared');
SELECT is(pg_temp.bank('1'), pg_temp.s('1'), 'bank: with "money in only", a deposit has the brand of the account');
UPDATE ledger_segment_bank_sources SET money_in_only = false WHERE connected_bank_id = pg_temp.b('1');
INSERT INTO ledger_segment_bank_sources (restaurant_id, payee, segment_id) VALUES
  (pg_temp.rest(), 'landlord', NULL), (pg_temp.rest(), 'noodle example royalty', pg_temp.s('1'));
SELECT is(pg_temp.bank('3'), NULL, 'payee: a payee can be Shared, and this wins over the bank account');
SELECT is(pg_temp.bank('4'), pg_temp.s('1'), 'payee: the payee wins over the bank account');
INSERT INTO categorization_rules (id, restaurant_id, rule_name, applies_to, description_pattern, description_match_type, category_id, segment_id, priority) VALUES
  ('89500000-0000-0000-0000-0000000000d2', pg_temp.rest(), 'Pretzel Example royalty rule', 'bank_transactions', 'royalty', 'contains', pg_temp.a('60'), pg_temp.s('2'), 5);
SELECT is(pg_temp.bank('4'), pg_temp.s('2'), 'payee: a rule wins over the payee');
INSERT INTO ledger_segment_choices (restaurant_id, transaction_id, segment_id) VALUES (pg_temp.rest(), pg_temp.t('4'), NULL);
SELECT is(pg_temp.bank('4'), NULL, 'payee: the choice of the user wins over all');
DELETE FROM ledger_segment_choices WHERE restaurant_id = pg_temp.rest();
DELETE FROM categorization_rules WHERE restaurant_id = pg_temp.rest();
UPDATE chart_of_accounts SET default_segment_id = pg_temp.s('2') WHERE id = pg_temp.a('60');
SELECT is(pg_temp.bank('5'), pg_temp.s('1'), 'bank: the account wins over the setting of the ledger account');
UPDATE chart_of_accounts SET default_segment_id = NULL WHERE id = pg_temp.a('60');
SELECT is(resolve_segment(pg_temp.rest(), pg_temp.a('01'), pg_temp.t('1')), NULL, 'bank: a balance sheet account is always Shared');
SELECT throws_ok($$INSERT INTO ledger_segment_bank_sources (restaurant_id, segment_id) VALUES (pg_temp.rest(), pg_temp.s('1'))$$, '23514', NULL, 'bank: a row names an account or a payee');
SELECT throws_ok($$INSERT INTO ledger_segment_bank_sources (restaurant_id, connected_bank_id, payee) VALUES (pg_temp.rest(), pg_temp.b('1'), 'x')$$, '23514', NULL, 'bank: a row does not name both');
SELECT throws_ok($$INSERT INTO ledger_segment_bank_sources (restaurant_id, connected_bank_id) VALUES (pg_temp.rest(), pg_temp.b('1'))$$, '23505', NULL, 'bank: one row for each account');
SELECT throws_ok($$INSERT INTO ledger_segment_bank_sources (restaurant_id, payee) VALUES (pg_temp.rest(), 'landlord')$$, '23505', NULL, 'bank: one row for each payee');
SELECT throws_ok($$INSERT INTO ledger_segment_bank_sources (restaurant_id, connected_bank_id) VALUES (pg_temp.rest(), pg_temp.b('9'))$$, '23503', NULL, 'bank: an account of a different restaurant is refused');
SELECT throws_ok($$INSERT INTO ledger_segment_bank_sources (restaurant_id, payee, segment_id) VALUES (pg_temp.rest(), 'y', '89500000-0000-0000-0000-0000000005f1')$$, '23503', NULL, 'bank: a brand of a different restaurant is refused');

-- ---- the lists of the guide -------------------------------------------------
INSERT INTO unified_sales (restaurant_id, pos_system, external_order_id, item_name, total_price, sale_date, pos_category)
SELECT pg_temp.rest(), pos, 'list-' || n, item, 5, current_date - 2, cat
FROM (VALUES (1, 'toast', 'Ramen', '{"guid":"00000000-0000-4000-8000-000000000001"}'), (2, 'toast', 'Ramen', '{"guid":"00000000-0000-4000-8000-000000000001"}'),
             (3, 'toast', 'Gyoza', '{"guid":"00000000-0000-4000-8000-000000000001"}'), (4, 'toast', 'Cola', 'Drinks'),
             (5, 'square', 'Soft Pretzel', 'Bakery')) v(n, pos, item, cat);
SELECT results_eq($$SELECT pos_system, sale_count, exception_count, is_set, segment_id, is_in_books FROM get_segment_registers(pg_temp.rest())$$,
  $$VALUES ('toast'::text, 4::bigint, 2::bigint, true, pg_temp.s('1'), false), ('square', 1, 0, true, NULL, false)$$, 'lists: each register with its answer and its exceptions');
SELECT is((SELECT array_agg(example_items ORDER BY sale_count DESC) FROM get_segment_register_items(pg_temp.rest(), 'toast') WHERE match_type = 'category' AND label LIKE '{%'),
  ARRAY[ARRAY['Ramen', 'Gyoza']], 'lists: a category with no name has example items, the best seller first');
SELECT results_eq($$SELECT is_set, segment_id, applies_to FROM get_segment_register_items(pg_temp.rest(), 'toast', 'drinks')$$,
  $$VALUES (true, NULL::uuid, 'all'::text)$$, 'lists: a choice for all registers says so');
INSERT INTO ledger_segment_items (restaurant_id, match_type, match_value, pos_system, segment_id) VALUES (pg_temp.rest(), 'category', 'drinks', 'toast', pg_temp.s('2'));
SELECT results_eq($$SELECT segment_id, applies_to, has_all_choice FROM get_segment_register_items(pg_temp.rest(), 'toast', 'drinks')$$,
  $$VALUES (pg_temp.s('2'), 'register'::text, true)$$, 'lists: a row for one register also says that a row for all registers exists');
DELETE FROM ledger_segment_items WHERE match_value = 'drinks' AND pos_system = 'toast';
SELECT is((SELECT count(*)::int FROM get_segment_register_items(pg_temp.rest(), 'square')), 2, 'lists: a register shows only its own items');
SELECT is((SELECT count(*)::int FROM get_segment_register_items(pg_temp.rest(), 'toast', 'gyoza') WHERE match_type = 'category'), 1, 'lists: the search finds a category by its items');
SELECT results_eq($$SELECT label, line_count, is_set, segment_id, money_in_only FROM get_segment_bank_accounts(pg_temp.rest())$$,
  $$VALUES ('Test Bank ••0001'::text, 3::bigint, true, pg_temp.s('1'), false), ('Test Bank ••0002', 2, true, pg_temp.s('2'), false)$$, 'lists: each bank account with its brand');
DELETE FROM ledger_segment_bank_sources WHERE payee = 'noodle example royalty';
SELECT results_eq($$SELECT source, source_key, label, money_out, suggested_segment_id FROM get_segment_cost_candidates(pg_temp.rest()) WHERE suggested_segment_id IS NOT NULL$$,
  $$VALUES ('payee'::text, 'noodle example royalty'::text, 'Noodle Example Royalty'::text, 20.00, pg_temp.s('1'))$$, 'lists: a payee with the name of one brand has a suggestion');
INSERT INTO categorization_rules (id, restaurant_id, rule_name, applies_to, description_pattern, description_match_type, category_id) VALUES
  ('89500000-0000-0000-0000-0000000000d3', pg_temp.rest(), 'Pretzel Example flour', 'bank_transactions', 'flour', 'contains', pg_temp.a('60')),
  ('89500000-0000-0000-0000-0000000000d4', pg_temp.rest(), 'Pretzel Example and Noodle Example ads', 'bank_transactions', 'ads', 'contains', pg_temp.a('60'));
SELECT results_eq($$SELECT source_key, suggested_segment_id FROM get_segment_cost_candidates(pg_temp.rest()) WHERE source = 'rule'$$,
  $$VALUES ('89500000-0000-0000-0000-0000000000d3'::text, pg_temp.s('2'))$$, 'lists: a rule with one brand name has a suggestion, a rule with two has none');
SELECT is((SELECT count(*)::int FROM get_segment_cost_candidates(pg_temp.rest(), 'paper')), 1, 'lists: the search finds a payee');
DELETE FROM categorization_rules WHERE restaurant_id = pg_temp.rest();

-- ---- the register days ------------------------------------------------------
DELETE FROM ledger_segment_items WHERE restaurant_id = pg_temp.rest();
DELETE FROM unified_sales WHERE restaurant_id = pg_temp.rest();
INSERT INTO ledger_account_roles (restaurant_id, role, account_id)
SELECT pg_temp.rest(), r, pg_temp.a(n)
FROM (VALUES ('sales', '40'), ('discounts', '42'), ('refunds', '43'), ('sales_tax_payable', '21'), ('tips_payable', '22'),
             ('cash_receivable', '12'), ('cash_over_short', '44')) v(r, n);
INSERT INTO pos_tender_kinds (restaurant_id, pos_source, tender_name, kind) VALUES
  (pg_temp.rest(), 'toast', '', 'cash'), (pg_temp.rest(), 'square', '', 'cash');
INSERT INTO unified_sales (restaurant_id, pos_system, external_order_id, external_item_id, item_name, total_price, sale_date, item_type)
SELECT pg_temp.rest(), pos, 'day-' || d, 'i' || n, item, amt, d::date, 'sale'
FROM (VALUES (1, 'toast', 'Ramen', 100, '2026-03-02'), (2, 'toast', 'Pretzel Bites', 30, '2026-03-02'), (3, 'square', 'Soft Pretzel', 60, '2026-03-02'),
             (4, 'toast', 'Ramen', 80, '2026-03-03'), (5, 'toast', 'Ramen', 50, '2026-02-10')) v(n, pos, item, amt, d);
SELECT save_sales_posting_settings(pg_temp.rest(), '2026-02-01', 0);
UPDATE sales_posting_settings SET sources = '{"toast": true, "square": true}' WHERE restaurant_id = pg_temp.rest();
SELECT count(*) FROM post_pos_sales_days(pg_temp.rest(), '2026-03-02', '2026-03-03');
SELECT count(*) FROM post_pos_sales_days(pg_temp.rest(), '2026-02-10', '2026-02-10');
SELECT is((SELECT count(*)::int FROM pos_sales_days WHERE restaurant_id = pg_temp.rest() AND status = 'posted'), 4, 'days: four register days are in the books');
INSERT INTO fiscal_periods (restaurant_id, period_start, period_end, is_closed) VALUES (pg_temp.rest(), '2026-02-01', '2026-02-28', true);
SELECT is(retag_sales_days(pg_temp.rest(), '2026-03-01', '2026-03-31')->>'to_change', '0', 'days: with no answer nothing changes');

INSERT INTO ledger_segment_items (restaurant_id, match_type, match_value, pos_system, segment_id) VALUES
  (pg_temp.rest(), 'register', '*', 'toast', pg_temp.s('1')), (pg_temp.rest(), 'register', '*', 'square', pg_temp.s('2')),
  (pg_temp.rest(), 'item', 'pretzel bites', 'toast', pg_temp.s('2'));
CREATE FUNCTION pg_temp.net(brand uuid, acct text DEFAULT '40') RETURNS numeric LANGUAGE sql AS $$
  SELECT COALESCE(sum(l.credit_amount - l.debit_amount), 0) FROM journal_entries e JOIN journal_entry_lines l ON l.journal_entry_id = e.id
  WHERE e.restaurant_id = pg_temp.rest() AND e.entry_date BETWEEN '2026-03-01' AND '2026-03-31' AND l.account_id = pg_temp.a(acct)
    AND l.segment_id IS NOT DISTINCT FROM brand $$;
CREATE TEMP TABLE entries_before AS SELECT count(*)::int AS n FROM journal_entries;
SELECT is(retag_sales_days(pg_temp.rest(), '2026-02-10', '2026-03-10'),
  '{"confirm": false, "to_change": 3, "changed": 0, "remaining": 3, "closed": 1, "blocked": 0}'::jsonb, 'days: the preview counts the open and the closed days');
SELECT throws_ok($$SELECT retag_sales_days(pg_temp.rest(), '2026-02-01', '2026-03-31')$$, '22023', NULL, 'days: the maximum is 32 days, because the API stops after 8 seconds');
CREATE TEMP TABLE preview AS SELECT preview_ledger_segments(pg_temp.rest(), '2026-03-01', '2026-03-31') AS p;
SELECT is((SELECT p->'sales' FROM preview), '{"to_change": 3, "closed": 0, "blocked": 0}'::jsonb, 'preview: the count of the register days');
SELECT is((SELECT string_agg(concat_ws(' ', c->>'name', c->>'sales_now', c->>'sales_after'), ', ' ORDER BY n) FROM preview, jsonb_array_elements(p->'columns') WITH ORDINALITY x(c, n)),
  'Noodle Example 0 180.00, Pretzel Example 0 90.00, Shared 270.00 0, Total 270.00 270.00', 'preview: the sales of each brand, now and after');
SELECT is((SELECT count(*)::int FROM journal_entries), (SELECT n FROM entries_before), 'preview: it writes nothing');
SELECT is(pg_temp.net(NULL), 270.00, 'days: before the confirm, the past days do not change');

SELECT is(retag_sales_days(pg_temp.rest(), '2026-02-10', '2026-03-10', true, 1) - 'confirm',
  '{"to_change": 3, "changed": 1, "remaining": 2, "closed": 1, "blocked": 0}'::jsonb, 'days: a batch limit leaves the rest for the next call');
SELECT is(retag_sales_days(pg_temp.rest(), '2026-02-10', '2026-03-10', true)->>'changed', '2', 'days: the next call does the rest');
SELECT is(ARRAY[pg_temp.net(pg_temp.s('1')), pg_temp.net(pg_temp.s('2')), pg_temp.net(NULL)], ARRAY[180.00, 90.00, 0.00], 'days: each sale has its brand, and the total stays 270');
SELECT is((SELECT string_agg(DISTINCT status, ',') FROM pos_sales_days WHERE restaurant_id = pg_temp.rest()), 'posted', 'days: no day waits after the change, also not the day in the closed month');
SELECT is(retag_sales_days(pg_temp.rest(), '2026-02-10', '2026-03-10', true)->>'changed', '0', 'days: a second run changes nothing');

-- A day with a different open change is for the cron job, not for this function.
UPDATE unified_sales SET total_price = 85 WHERE restaurant_id = pg_temp.rest() AND sale_date = '2026-03-03';
UPDATE ledger_segment_items SET segment_id = pg_temp.s('2') WHERE restaurant_id = pg_temp.rest() AND match_type = 'register' AND pos_system = 'toast';
SELECT is(retag_sales_days(pg_temp.rest(), '2026-03-03', '2026-03-03', true) - 'confirm',
  '{"to_change": 0, "changed": 0, "remaining": 0, "closed": 0, "blocked": 1}'::jsonb, 'days: a day with new sales is not changed here');
-- A day of a second register that waits for a choice of the owner
UPDATE unified_sales SET total_price = 80 WHERE restaurant_id = pg_temp.rest() AND sale_date = '2026-03-03';
UPDATE sales_posting_settings SET sources = '{}' WHERE restaurant_id = pg_temp.rest();
INSERT INTO unified_sales (restaurant_id, pos_system, external_order_id, item_name, total_price, sale_date) VALUES (pg_temp.rest(), 'clover', 'late', 'Cola', 3, '2026-03-03');
SELECT is(retag_sales_days(pg_temp.rest(), '2026-03-03', '2026-03-03', true)->>'blocked', '1', 'days: a day with a second register and no choice is not changed');
DELETE FROM unified_sales WHERE restaurant_id = pg_temp.rest() AND pos_system = 'clover';
UPDATE sales_posting_settings SET sources = '{"toast": true, "square": true}' WHERE restaurant_id = pg_temp.rest();
SELECT is((SELECT status || ' ' || pg_temp.net(pg_temp.s('1')) FROM pos_sales_days WHERE restaurant_id = pg_temp.rest() AND sale_date = '2026-03-03'), 'posted 180.00', 'days: such a day keeps its status and its entry');

-- The month closes after the list: the stub gives the day of the closed month as open.
SAVEPOINT late_close;
CREATE OR REPLACE FUNCTION sales_day_segment_changes(p_restaurant_id uuid, p_start date, p_end date)
RETURNS TABLE (sale_date date, pos_source text, entry_id uuid, state text, new_lines jsonb) LANGUAGE sql STABLE AS $$
  SELECT '2026-02-10'::date, 'toast'::text, NULL::uuid, 'open'::text, NULL::jsonb $$;
SELECT is((SELECT concat_ws(' ', r->>'changed', r->>'blocked', r->>'remaining', (SELECT status FROM pos_sales_days WHERE restaurant_id = pg_temp.rest() AND sale_date = '2026-02-10'))
           FROM (SELECT retag_sales_days(pg_temp.rest(), '2026-02-10', '2026-02-10', true) AS r) q),
  '0 1 0 posted', 'days: a day that cannot post keeps its status');
ROLLBACK TO late_close;

-- A register sync adds a sale after the list: the stub gives the day as open.
SAVEPOINT late_sale;
CREATE OR REPLACE FUNCTION sales_day_segment_changes(p_restaurant_id uuid, p_start date, p_end date)
RETURNS TABLE (sale_date date, pos_source text, entry_id uuid, state text, new_lines jsonb) LANGUAGE sql STABLE AS $$
  SELECT '2026-03-03'::date, 'toast'::text, NULL::uuid, 'open'::text, NULL::jsonb $$;
UPDATE unified_sales SET total_price = 85 WHERE restaurant_id = pg_temp.rest() AND sale_date = '2026-03-03';
SELECT is((SELECT concat_ws(' ', r->>'changed', r->>'blocked', r->>'remaining', pg_temp.net(pg_temp.s('1')), pg_temp.net(pg_temp.s('2')))
           FROM (SELECT retag_sales_days(pg_temp.rest(), '2026-03-03', '2026-03-03', true) AS r) q),
  '0 1 0 180.00 90.00', 'days: a sale that arrives after the list does not post with the brand');
SELECT ok(EXISTS (SELECT 1 FROM pos_sales_day_changes WHERE restaurant_id = pg_temp.rest() AND sale_date = '2026-03-03' AND pos_source = 'toast'),
  'days: that sale stays in the queue of Sales Posting');
UPDATE unified_sales SET total_price = 80 WHERE restaurant_id = pg_temp.rest() AND sale_date = '2026-03-03';
SELECT is(retag_sales_days(pg_temp.rest(), '2026-03-03', '2026-03-03', true)->>'changed', '1', 'days: with the same sales, the same day gets its brand');
ROLLBACK TO late_sale;

-- A posted day keeps its card account only while that account is active.
SAVEPOINT card_account;
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  (pg_temp.a('13'), pg_temp.rest(), 'A13', 'Card Sales Old', 'asset', 'cash', 'debit'), (pg_temp.a('14'), pg_temp.rest(), 'A14', 'Card Sales New', 'asset', 'cash', 'debit');
INSERT INTO ledger_account_roles (restaurant_id, role, account_id) VALUES (pg_temp.rest(), 'card_receivable', pg_temp.a('13'));
UPDATE pos_tender_kinds SET kind = 'card' WHERE restaurant_id = pg_temp.rest() AND pos_source = 'toast';
SELECT count(*) FROM post_pos_sales_days(pg_temp.rest(), '2026-03-03', '2026-03-03');
SELECT is(pg_temp.net(NULL, '13') + pg_temp.net(pg_temp.s('2'), '13'), -80.00, 'days: the card money is in the old card account');
UPDATE ledger_account_roles SET account_id = pg_temp.a('14') WHERE restaurant_id = pg_temp.rest() AND role = 'card_receivable';
UPDATE ledger_segment_items SET segment_id = pg_temp.s('1') WHERE restaurant_id = pg_temp.rest() AND match_type = 'register' AND pos_system = 'toast';
SELECT is(retag_sales_days(pg_temp.rest(), '2026-03-03', '2026-03-03') - 'confirm',
  '{"to_change": 1, "changed": 0, "remaining": 1, "closed": 0, "blocked": 0}'::jsonb, 'days: a new card account does not stop the change of the brand');
UPDATE chart_of_accounts SET is_active = false WHERE id = pg_temp.a('13');
SELECT is(retag_sales_days(pg_temp.rest(), '2026-03-03', '2026-03-03', true) - 'confirm',
  '{"to_change": 0, "changed": 0, "remaining": 0, "closed": 0, "blocked": 1}'::jsonb, 'days: a day that must leave an old card account is for Sales Posting');
ROLLBACK TO card_account;

-- A refund of Square has no item, and the difference has no item.
INSERT INTO square_refunds (restaurant_id, refund_id, payment_id, amount_money, status, created_at)
VALUES (pg_temp.rest(), 'source-refund', 'source-payment', 10, 'COMPLETED', '2026-03-02 18:00+00');
SELECT is((SELECT segment_id FROM pos_sales_day_facts(pg_temp.rest(), '2026-03-02', 'square') WHERE kind = 'refund'), pg_temp.s('2'), 'days: a Square refund gets the brand of its register');

-- ---- the preview of bank entries --------------------------------------------
SELECT post_journal_entry(pg_temp.rest(), '2026-03-12', 'Paper', jsonb_build_array(
  jsonb_build_object('account_id', pg_temp.a('60'), 'debit', 10), jsonb_build_object('account_id', pg_temp.a('01'), 'credit', 10)), 'bank_transaction', pg_temp.t('5'));
SELECT is((SELECT (p->'bank') || jsonb_build_object('costs', (SELECT jsonb_agg(c->'costs_after' ORDER BY n) FROM jsonb_array_elements(p->'columns') WITH ORDINALITY x(c, n)))
           FROM (SELECT preview_ledger_segments(pg_temp.rest(), '2026-03-12', '2026-03-12') AS p) q),
  '{"to_change": 1, "closed": 0, "blocked": 0, "costs": [10.00, 0, 0.00, 10.00]}'::jsonb, 'preview: a bank cost moves to the brand of its bank account');
SELECT is((SELECT p->'bank'->'to_change' FROM (SELECT preview_ledger_segments(pg_temp.rest(), '2026-03-12', '2026-03-12') AS p) q),
  retag_ledger_segments(pg_temp.rest(), '2026-03-12', '2026-03-12')->'to_change', 'preview: it counts the same bank entries as the change');
SELECT throws_ok($$SELECT preview_ledger_segments(pg_temp.rest(), '2026-01-01', '2026-03-31')$$, '22023', NULL, 'preview: the maximum is one month');

-- ---- access -----------------------------------------------------------------
SET LOCAL ROLE authenticated;
SELECT lives_ok($$INSERT INTO ledger_segment_setup (restaurant_id, step) VALUES ('89500000-0000-0000-0000-0000000000a1', 'registers')$$, 'access: the owner can save the step');
RESET ROLE;
SELECT set_config('request.jwt.claims', '{"sub":"89500000-0000-0000-0000-000000000003","role":"authenticated"}', true);
SET LOCAL ROLE authenticated;
SELECT is((SELECT count(*)::int FROM ledger_segment_bank_sources) + (SELECT count(*)::int FROM ledger_segment_setup), 0, 'access: a staff member sees no row');
SELECT throws_ok($$INSERT INTO ledger_segment_bank_sources (restaurant_id, payee) VALUES ('89500000-0000-0000-0000-0000000000a1', 'z')$$, '42501', NULL, 'access: a staff member cannot add a row');
RESET ROLE;
SELECT throws_ok($$SELECT retag_sales_days(pg_temp.rest(), '2026-03-01', '2026-03-31')$$, '42501', NULL, 'access: a staff member cannot change the past days');
SELECT set_config('request.jwt.claims', '{"sub":"89500000-0000-0000-0000-000000000002","role":"authenticated"}', true);
SELECT throws_ok($$SELECT preview_ledger_segments(pg_temp.rest(), '2026-03-01', '2026-03-31')$$, '42501', NULL, 'access: a user of a different restaurant gets no preview');
SELECT throws_ok(format('SELECT * FROM %s', f), '42501', NULL, 'access: a user of a different restaurant gets no list: ' || f)
FROM unnest(ARRAY['get_segment_registers(pg_temp.rest())', 'get_segment_register_items(pg_temp.rest())', 'get_segment_bank_accounts(pg_temp.rest())', 'get_segment_cost_candidates(pg_temp.rest())']) f;
SELECT is((SELECT string_agg(p.proname, ',') FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
           AND p.proname IN ('retag_sales_days', 'preview_ledger_segments', 'get_segment_registers', 'get_segment_register_items', 'get_segment_bank_accounts',
                             'get_segment_cost_candidates', 'ledger_segment_changes', 'sales_day_segment_changes', 'segment_in_text')
           AND (has_function_privilege('anon', p.oid, 'execute')
             OR (p.proname IN ('ledger_segment_changes', 'sales_day_segment_changes', 'segment_in_text') AND has_function_privilege('authenticated', p.oid, 'execute')))),
  NULL, 'access: anonymous callers have no function, and clients cannot call the private functions');
SELECT ok(NOT has_table_privilege('anon', 'ledger_segment_bank_sources', 'select') AND NOT has_table_privilege('anon', 'ledger_segment_setup', 'select')
  AND NOT has_table_privilege('authenticated', 'ledger_segment_bank_sources', 'truncate') AND NOT has_table_privilege('authenticated', 'ledger_segment_setup', 'truncate'), 'access: the tables give no extra right');

-- A custom role that edits the accounts but does not see the transactions
INSERT INTO roles (id, restaurant_id, name, description, flavor, builtin) VALUES
  ('89500000-0000-0000-0000-0000000000e1', pg_temp.rest(), 'Accounts only', 'Test role', 'platform', false);
INSERT INTO role_areas (role_id, area_key, level) VALUES ('89500000-0000-0000-0000-0000000000e1', 'chart_of_accounts', 'manage');
UPDATE user_restaurants SET role = 'collaborator_custom', role_id = '89500000-0000-0000-0000-0000000000e1' WHERE user_id = '89500000-0000-0000-0000-000000000003';
SELECT set_config('request.jwt.claims', '{"sub":"89500000-0000-0000-0000-000000000003","role":"authenticated"}', true);
SET LOCAL ROLE authenticated;
SELECT ok(user_has_capability('89500000-0000-0000-0000-0000000000a1', 'edit:chart_of_accounts')
  AND NOT user_has_capability('89500000-0000-0000-0000-0000000000a1', 'view:transactions'), 'access: the custom role has only the accounts');
SELECT is((SELECT count(*)::int FROM ledger_segment_bank_sources), 0, 'access: this role sees no payee');
SELECT throws_ok($$INSERT INTO ledger_segment_bank_sources (restaurant_id, payee) VALUES ('89500000-0000-0000-0000-0000000000a1', 'z')$$, '42501', NULL, 'access: this role adds no payee');
SELECT is((SELECT count(*)::int FROM ledger_segment_setup), 1, 'access: this role sees the step of the setup');
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
