-- Package 6: no posting function adds an entry to a closed month, and each one
-- works after a reopen. Criteria P1 and P2. Invented data only.
--
-- The test finds the posting functions in pg_proc. If you add a posting
-- function, add one row to pg_temp.cases with a call that posts in March 2025.
-- A case for a function that does not exist is ignored.
BEGIN;
SELECT plan(21);
SET LOCAL role TO postgres;

INSERT INTO auth.users (id, email) VALUES
  ('86c00000-0000-0000-0000-000000000001', 'posting-owner@example.com');
INSERT INTO restaurants (id, name, timezone) VALUES
  ('86c00000-0000-0000-0000-0000000000a1', 'Posting Test', 'America/Chicago');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ('86c00000-0000-0000-0000-000000000001', '86c00000-0000-0000-0000-0000000000a1', 'owner')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('86c00000-0000-0000-0000-00000000ac01', '86c00000-0000-0000-0000-0000000000a1', '1000', 'Cash', 'asset', 'cash', 'debit'),
  ('86c00000-0000-0000-0000-00000000ac02', '86c00000-0000-0000-0000-0000000000a1', '1021', 'Test Savings', 'asset', 'cash', 'debit'),
  ('86c00000-0000-0000-0000-00000000ac03', '86c00000-0000-0000-0000-0000000000a1', '1022', 'Test Reserve', 'asset', 'cash', 'debit'),
  ('86c00000-0000-0000-0000-00000000ac04', '86c00000-0000-0000-0000-0000000000a1', '3000', 'Owner Equity', 'equity', 'owners_equity', 'credit'),
  ('86c00000-0000-0000-0000-00000000ac05', '86c00000-0000-0000-0000-0000000000a1', '6000', 'Supplies', 'expense', 'operating_expenses', 'debit'),
  ('86c00000-0000-0000-0000-00000000ac06', '86c00000-0000-0000-0000-0000000000a1', '7000', 'Test Interest', 'revenue', 'other_income', 'credit'),
  ('86c00000-0000-0000-0000-00000000ac07', '86c00000-0000-0000-0000-0000000000a1', '1590', 'Accumulated Depreciation', 'asset', 'accumulated_depreciation', 'credit'),
  ('86c00000-0000-0000-0000-00000000ac08', '86c00000-0000-0000-0000-0000000000a1', '1023', 'Test Checking', 'asset', 'cash', 'debit'),
  ('86c00000-0000-0000-0000-00000000ac09', '86c00000-0000-0000-0000-0000000000a1', '1024', 'Test Payroll Account', 'asset', 'cash', 'debit')
ON CONFLICT (restaurant_id, account_code) DO NOTHING;
INSERT INTO ledger_account_roles (restaurant_id, role, account_id) VALUES
  ('86c00000-0000-0000-0000-0000000000a1', 'bank_interest_income', '86c00000-0000-0000-0000-00000000ac06')
ON CONFLICT (restaurant_id, role, qualifier) DO UPDATE SET account_id = EXCLUDED.account_id;
INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name, account_mask, ledger_account_id) VALUES
  ('86c00000-0000-0000-0000-0000000000c1', '86c00000-0000-0000-0000-0000000000a1', 'fa_86c_1', 'Test Bank', '0001', '86c00000-0000-0000-0000-00000000ac08'),
  ('86c00000-0000-0000-0000-0000000000c4', '86c00000-0000-0000-0000-0000000000a1', 'fa_86c_4', 'Test Bank', '0004', '86c00000-0000-0000-0000-00000000ac09'),
  ('86c00000-0000-0000-0000-0000000000c2', '86c00000-0000-0000-0000-0000000000a1', 'fa_86c_2', 'Test Bank', '0002', '86c00000-0000-0000-0000-00000000ac02'),
  ('86c00000-0000-0000-0000-0000000000c3', '86c00000-0000-0000-0000-0000000000a1', 'fa_86c_3', 'Test Bank', '0003', '86c00000-0000-0000-0000-00000000ac03');

SELECT set_config('request.jwt.claims', '{"sub":"86c00000-0000-0000-0000-000000000001","role":"authenticated"}', true);

-- One bank line for each function that uses one. 91 and 92 are a transfer.
INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount, is_categorized, category_id)
SELECT ('86c00000-0000-0000-0000-0000000001' || n)::uuid, '86c00000-0000-0000-0000-0000000000a1',
       CASE n WHEN '92' THEN '86c00000-0000-0000-0000-0000000000c4' ELSE '86c00000-0000-0000-0000-0000000000c1' END::uuid, 'tx_86c_' || n, '2025-03-10 12:00+00', d, amt, cat,
       CASE WHEN cat THEN '86c00000-0000-0000-0000-00000000ac05'::uuid END
FROM (VALUES
  ('10', 'plain purchase', -10.00, false), ('20', 'marker rulepurchase', -20.00, false),
  ('30', 'old categorized purchase', -30.00, true), ('40', 'Invented Vendor payment', -40.00, false),
  ('60', 'payroll one', -800.00, false), ('61', 'payroll two', -800.00, false),
  ('70', 'one-sided transfer', -70.00, false), ('80', 'excluded purchase', -80.00, false),
  ('81', 'uploaded purchase', -81.00, false),
  ('91', 'to payroll account', -91.00, false), ('92', 'from checking', 91.00, false)) v(n, d, amt, cat);
INSERT INTO categorization_rules (restaurant_id, rule_name, applies_to, description_pattern, description_match_type, category_id, priority, is_active, auto_apply)
VALUES ('86c00000-0000-0000-0000-0000000000a1', 'Marker rule', 'bank_transactions', 'rulepurchase', 'contains', '86c00000-0000-0000-0000-00000000ac05', 9, true, true);
INSERT INTO pending_outflows (restaurant_id, vendor_name, category_id, payment_method, amount, issue_date)
VALUES ('86c00000-0000-0000-0000-0000000000a1', 'Invented Vendor', '86c00000-0000-0000-0000-00000000ac05', 'ach', 40.00, '2025-03-08');
INSERT INTO assets (id, restaurant_id, name, category, purchase_date, purchase_cost, unit_cost, salvage_value, useful_life_months, depreciation_expense_account_id, accumulated_depreciation_account_id)
VALUES ('86c00000-0000-0000-0000-0000000000f1', '86c00000-0000-0000-0000-0000000000a1', 'Test Oven', 'Kitchen Equipment', '2025-03-01', 1200, 1200, 0, 12,
        '86c00000-0000-0000-0000-00000000ac05', '86c00000-0000-0000-0000-00000000ac07');
INSERT INTO reconciliation_boundaries (restaurant_id, balance_start_date, opening_balance)
VALUES ('86c00000-0000-0000-0000-0000000000a1', '2025-03-20', 100);

CREATE FUNCTION pg_temp.l(d text, c text, amt numeric) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_array(
    jsonb_build_object('account_id', '86c00000-0000-0000-0000-00000000' || d, 'debit', amt),
    jsonb_build_object('account_id', '86c00000-0000-0000-0000-00000000' || c, 'credit', amt)) $$;

-- Entries from before the close: one to reverse, one on a bank line, and the
-- books of the two reconciled accounts.
SELECT post_journal_entry('86c00000-0000-0000-0000-0000000000a1', '2025-03-05', 'to reverse', pg_temp.l('ac05','ac04',5), 'test', '86c00000-0000-0000-0000-0000000000e1');
SELECT post_journal_entry('86c00000-0000-0000-0000-0000000000a1', '2025-03-05', 'savings', pg_temp.l('ac02','ac04',100), 'test', '86c00000-0000-0000-0000-0000000000e2');
SELECT post_journal_entry('86c00000-0000-0000-0000-0000000000a1', '2025-03-05', 'reserve', pg_temp.l('ac03','ac04',200), 'test', '86c00000-0000-0000-0000-0000000000e3');
INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount, is_categorized, category_id)
VALUES ('86c00000-0000-0000-0000-000000000150', '86c00000-0000-0000-0000-0000000000a1', '86c00000-0000-0000-0000-0000000000c1', 'tx_86c_50', '2025-03-10 12:00+00', 'posted purchase', -50, true, '86c00000-0000-0000-0000-00000000ac05');
SELECT post_journal_entry('86c00000-0000-0000-0000-0000000000a1', '2025-03-10', 'posted purchase', pg_temp.l('ac05','ac01',50), 'bank_transaction', '86c00000-0000-0000-0000-000000000150');

-- One earlier action for each function that undoes, moves, or repairs an entry.
CREATE FUNCTION pg_temp.payroll(p_from date, p_to date, p_check date) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('provider','gusto','run_type','regular','period_start',p_from,'period_end',p_to,'check_date',p_check,
    'totals', '{"wages":{"regular":1000},"employer_taxes":100,"employee_taxes":200,"net_pay":800}'::jsonb) $$;
CREATE FUNCTION pg_temp.import_of(p_check date) RETURNS uuid LANGUAGE sql AS $$
  SELECT id FROM payroll_imports WHERE restaurant_id = '86c00000-0000-0000-0000-0000000000a1' AND check_date = p_check $$;
SELECT lives_ok($$
  SELECT setup_payroll_accounts('86c00000-0000-0000-0000-0000000000a1');
  SELECT import_payroll('86c00000-0000-0000-0000-0000000000a1', pg_temp.payroll('2025-02-24','2025-03-02','2025-03-07'));
  SELECT import_payroll('86c00000-0000-0000-0000-0000000000a1', pg_temp.payroll('2025-03-03','2025-03-09','2025-03-14'));
  SELECT match_payroll_bank_transaction('86c00000-0000-0000-0000-000000000160', jsonb_build_array(jsonb_build_object(
    'payroll_import_id', pg_temp.import_of('2025-03-07'), 'kind', 'net_pay', 'amount', 800)));
  SELECT post_payroll_accrual('86c00000-0000-0000-0000-0000000000a1', '2025-03-10', '[{"department":"Other departments","wages":100}]') $$, 'the payroll fixture posts');
SELECT lives_ok($$
  SELECT create_one_sided_transfer('86c00000-0000-0000-0000-000000000170', '86c00000-0000-0000-0000-0000000000c4');
  SELECT categorize_bank_transaction('86c00000-0000-0000-0000-000000000180', '86c00000-0000-0000-0000-00000000ac05');
  SELECT exclude_bank_transaction('86c00000-0000-0000-0000-000000000180', 'x');
  SELECT categorize_bank_transaction('86c00000-0000-0000-0000-000000000181', '86c00000-0000-0000-0000-00000000ac05');
  INSERT INTO bank_statement_uploads (id, restaurant_id, file_name) VALUES ('86c00000-0000-0000-0000-0000000000d5', '86c00000-0000-0000-0000-0000000000a1', 'test.pdf');
  UPDATE bank_transactions SET statement_upload_id = '86c00000-0000-0000-0000-0000000000d5' WHERE id = '86c00000-0000-0000-0000-000000000181';
  SELECT create_manual_journal_entry('86c00000-0000-0000-0000-0000000000a1', '86c00000-0000-0000-0000-0000000000e8', '2025-03-06', 'manual', pg_temp.l('ac05','ac04',8));
  INSERT INTO ledger_occurrences (id, restaurant_id, reference_type, reference_id, reference_key, entry_date, description, lines) VALUES
    ('86c00000-0000-0000-0000-0000000000d6', '86c00000-0000-0000-0000-0000000000a1', 'recurring_entry', '86c00000-0000-0000-0000-0000000000d7', '2025-03', '2025-03-12', 'x', pg_temp.l('ac05','ac04',12));
  -- The account gets a brand after its entries post, so the entries need a change.
  INSERT INTO ledger_segments (id, restaurant_id, name) VALUES ('86c00000-0000-0000-0000-0000000000d8', '86c00000-0000-0000-0000-0000000000a1', 'Brand One');
  UPDATE chart_of_accounts SET default_segment_id = '86c00000-0000-0000-0000-0000000000d8' WHERE id = '86c00000-0000-0000-0000-00000000ac05' $$, 'the bank and manual fixture posts');
-- Package 8: a loan with one draw and one payment, one posted schedule month,
-- and one bank line for each call that needs one.
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('86c00000-0000-0000-0000-00000000ac18', '86c00000-0000-0000-0000-0000000000a1', '1539', 'Test Equipment', 'asset', 'fixed_assets', 'debit'),
  ('86c00000-0000-0000-0000-00000000ac19', '86c00000-0000-0000-0000-0000000000a1', '2509', 'Test Loan', 'liability', 'loan', 'credit');
UPDATE assets SET asset_account_id = '86c00000-0000-0000-0000-00000000ac18' WHERE id = '86c00000-0000-0000-0000-0000000000f1';
INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount)
SELECT ('86c00000-0000-0000-0000-0000000002' || n)::uuid, '86c00000-0000-0000-0000-0000000000a1', '86c00000-0000-0000-0000-0000000000c1', 'tx_86c_p8_' || n, '2025-03-12 12:00+00', 'package 8 line', amt
FROM (VALUES ('61', -61.00), ('62', -62.00), ('63', -1200.00)) v(n, amt);
SELECT save_loan('86c00000-0000-0000-0000-0000000000a1', '{"id":"86c00000-0000-0000-0000-0000000008d1","lender":"Test Lender","liability_account_id":"86c00000-0000-0000-0000-00000000ac19","interest_account_id":"86c00000-0000-0000-0000-00000000ac05","start_date":"2025-03-01","annual_rate_pct":6}');
SELECT record_loan_disbursement('86c00000-0000-0000-0000-0000000008d1', '86c00000-0000-0000-0000-0000000008d2', '2025-03-02', '[{"account_id":"86c00000-0000-0000-0000-00000000ac18","amount":500}]');
SELECT record_loan_payment('86c00000-0000-0000-0000-0000000008d1', '86c00000-0000-0000-0000-000000000261', 1, 60);
SELECT save_amortization_schedule('86c00000-0000-0000-0000-0000000000a1', '{"id":"86c00000-0000-0000-0000-0000000008d3","kind":"other","name":"Test costs","total_amount":24,"months":2,"start_month":"2025-03-01","debit_account_id":"86c00000-0000-0000-0000-00000000ac05","credit_account_id":"86c00000-0000-0000-0000-00000000ac07"}');
SELECT * FROM run_monthly_entries('86c00000-0000-0000-0000-0000000000a1', '2025-03-01', ARRAY['86c00000-0000-0000-0000-0000000008d3']::uuid[]);

SELECT lives_ok($$
  CREATE TEMP TABLE rec AS
  SELECT start_bank_reconciliation('86c00000-0000-0000-0000-0000000000c2', '2025-03-31', 101, 1, 0) AS to_finish,
         start_bank_reconciliation('86c00000-0000-0000-0000-0000000000c3', '2025-03-31', 202, 2, 0) AS to_undo $$,
  'two reconciliations start');
SELECT lives_ok($$
  SELECT set_reconciliation_lines_cleared(r, ARRAY(SELECT l.id FROM journal_entry_lines l WHERE l.account_id = a), true)
  FROM (SELECT to_finish r, '86c00000-0000-0000-0000-00000000ac02'::uuid a FROM rec
        UNION ALL SELECT to_undo, '86c00000-0000-0000-0000-00000000ac03' FROM rec) x $$, 'the lines clear');
SELECT lives_ok($$SELECT finish_bank_reconciliation(to_undo) FROM rec$$, 'one reconciliation completes before the close');

-- Package 10: a rule posted the category of the posted purchase.
INSERT INTO bank_transaction_proposals (id, restaurant_id, transaction_id, source, action, account_id, confidence, fingerprint, direction, status, journal_entry_id, prior) VALUES
  ('86c00000-0000-0000-0000-0000000010d1', '86c00000-0000-0000-0000-0000000000a1', '86c00000-0000-0000-0000-000000000150', 'rule', 'categorize', '86c00000-0000-0000-0000-00000000ac05', 'high', 'x', 'debit', 'posted',
   (SELECT id FROM journal_entries WHERE reference_id = '86c00000-0000-0000-0000-000000000150'),
   '{"category_id":null,"is_categorized":false,"is_split":false}');

-- Package 2: a sales day with a sale, and a card deposit with its match.
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('86c00000-0000-0000-0000-00000000ac28', '86c00000-0000-0000-0000-0000000000a1', '1290', 'Test Card Receivable', 'asset', 'accounts_receivable', 'debit');
INSERT INTO ledger_account_roles (restaurant_id, role, account_id) VALUES
  ('86c00000-0000-0000-0000-0000000000a1', 'sales', '86c00000-0000-0000-0000-00000000ac06'),
  ('86c00000-0000-0000-0000-0000000000a1', 'card_receivable', '86c00000-0000-0000-0000-00000000ac28'),
  ('86c00000-0000-0000-0000-0000000000a1', 'card_fees', '86c00000-0000-0000-0000-00000000ac05');
INSERT INTO pos_tender_kinds (restaurant_id, pos_source, tender_name, kind) VALUES ('86c00000-0000-0000-0000-0000000000a1', 'manual', '', 'card');
SELECT save_sales_posting_settings('86c00000-0000-0000-0000-0000000000a1', '2025-03-01', 0);
INSERT INTO unified_sales (restaurant_id, pos_system, external_order_id, external_item_id, item_name, total_price, sale_date)
VALUES ('86c00000-0000-0000-0000-0000000000a1', 'manual', 'o86c', 'i86c', 'Test Pretzel', 100, '2025-03-10');
INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount)
VALUES ('86c00000-0000-0000-0000-000000000260', '86c00000-0000-0000-0000-0000000000a1', '86c00000-0000-0000-0000-0000000000c1', 'tx_86c_p2_60', '2025-03-11 12:00+00', 'card deposit', 97);
INSERT INTO deposit_match_rules (id, restaurant_id, pos_source, rail, connected_bank_id, settlement, lag_days_min, lag_days_max, fee_pct_min, fee_pct_max, source_config) VALUES
  ('86c00000-0000-0000-0000-0000000000d1', '86c00000-0000-0000-0000-0000000000a1', 'toast', 'card', '86c00000-0000-0000-0000-0000000000c1', 'net', 1, 3, 1, 4, '{"card_payment_type":"CREDIT"}');
INSERT INTO deposit_match_items (id, restaurant_id, rule_id, business_date, expected_amount, received_amount, fee_amount, status) VALUES
  ('86c00000-0000-0000-0000-0000000000d2', '86c00000-0000-0000-0000-0000000000a1', '86c00000-0000-0000-0000-0000000000d1', '2025-03-10', 100, 97, 3, 'matched_net');
INSERT INTO deposit_match_links (item_id, bank_transaction_id, restaurant_id, allocated_amount, state, method) VALUES
  ('86c00000-0000-0000-0000-0000000000d2', '86c00000-0000-0000-0000-000000000260', '86c00000-0000-0000-0000-0000000000a1', 97, 'confirmed', 'auto');

-- ---------------------------------------------------------------------------
-- One call for each posting function
-- ---------------------------------------------------------------------------
CREATE FUNCTION pg_temp.check_rows() RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_agg(to_jsonb(c)) FROM get_ledger_check('86c00000-0000-0000-0000-0000000000a1') c $$;
CREATE TEMP TABLE cases (fn text PRIMARY KEY, call text NOT NULL);
INSERT INTO cases VALUES
  ('_post_pos_sales_day(uuid,date,text,text)',
   $$SELECT _post_pos_sales_day('86c00000-0000-0000-0000-0000000000a1','2025-03-10','manual','user')$$),
  ('_post_card_deposit(uuid,text)',
   $$SELECT _post_card_deposit('86c00000-0000-0000-0000-000000000260','user')$$),
  ('post_journal_entry(uuid,date,text,jsonb,text,uuid,text,text,text,boolean)',
   $$SELECT post_journal_entry('86c00000-0000-0000-0000-0000000000a1','2025-03-15','x',pg_temp.l('ac05','ac01',7),'test')$$),
  ('replace_journal_entry(uuid,date,text,jsonb,text,uuid,text,text,text,text,boolean)',
   $$SELECT replace_journal_entry('86c00000-0000-0000-0000-0000000000a1','2025-03-05','x',pg_temp.l('ac05','ac04',6),'test','86c00000-0000-0000-0000-0000000000e1')$$),
  ('reverse_journal_entry(uuid,text,date,text,boolean)',
   $$SELECT reverse_journal_entry((SELECT id FROM journal_entries WHERE description = 'to reverse'),'x')$$),
  ('post_bank_transaction_entry(uuid,jsonb,text,text,boolean)',
   $$SELECT post_bank_transaction_entry('86c00000-0000-0000-0000-000000000110','[{"account_id":"86c00000-0000-0000-0000-00000000ac05","debit":10}]')$$),
  ('reverse_bank_transaction_entries(uuid,text,text)',
   $$SELECT reverse_bank_transaction_entries('86c00000-0000-0000-0000-000000000150','x')$$),
  ('ledger_reverse_bank_entry(uuid,text,text,boolean,boolean)',
   $$SELECT ledger_reverse_bank_entry((SELECT id FROM journal_entries WHERE description = 'posted purchase'),'x','user',false)$$),
  ('ledger_reverse_legacy_entry(uuid,text,text,boolean)',
   $$SELECT ledger_reverse_legacy_entry((SELECT id FROM journal_entries WHERE description = 'posted purchase'),'x')$$),
  ('categorize_bank_transaction(uuid,uuid,text,text,uuid)',
   $$SELECT categorize_bank_transaction('86c00000-0000-0000-0000-000000000110','86c00000-0000-0000-0000-00000000ac05','x'::text,NULL::text,NULL::uuid)$$),
  ('categorize_bank_transaction(uuid,uuid,uuid)',
   $$SELECT categorize_bank_transaction('86c00000-0000-0000-0000-000000000110','86c00000-0000-0000-0000-00000000ac05','86c00000-0000-0000-0000-0000000000a1'::uuid)$$),
  ('categorize_bank_transaction_split(uuid,jsonb,uuid)',
   $$SELECT categorize_bank_transaction_split('86c00000-0000-0000-0000-000000000110','[{"account_id":"86c00000-0000-0000-0000-00000000ac05","category_id":"86c00000-0000-0000-0000-00000000ac05","amount":10}]','86c00000-0000-0000-0000-0000000000a1')$$),
  ('split_bank_transaction(uuid,jsonb)',
   $$SELECT split_bank_transaction('86c00000-0000-0000-0000-000000000110','[{"category_id":"86c00000-0000-0000-0000-00000000ac05","amount":10}]')$$),
  ('bulk_categorize_bank_transactions(uuid[],uuid,uuid,boolean)',
   $$SELECT bulk_categorize_bank_transactions(ARRAY['86c00000-0000-0000-0000-000000000110']::uuid[],'86c00000-0000-0000-0000-00000000ac05','86c00000-0000-0000-0000-0000000000a1')$$),
  ('mark_as_transfer(uuid,uuid)',
   $$SELECT mark_as_transfer('86c00000-0000-0000-0000-000000000191','86c00000-0000-0000-0000-000000000192')$$),
  ('apply_rules_to_bank_transactions_internal(uuid,integer,boolean)',
   $$SELECT * FROM apply_rules_to_bank_transactions_internal('86c00000-0000-0000-0000-0000000000a1')$$),
  ('auto_link_pending_outflows_internal(uuid,integer,boolean)',
   $$SELECT * FROM auto_link_pending_outflows_internal('86c00000-0000-0000-0000-0000000000a1')$$),
  ('backfill_bank_transaction_journal_entries()',
   $$SELECT backfill_bank_transaction_journal_entries()$$),
  ('record_loan_disbursement(uuid,uuid,date,jsonb,text,uuid)',
   $$SELECT record_loan_disbursement('86c00000-0000-0000-0000-0000000008d1','86c00000-0000-0000-0000-0000000008d9','2025-03-15','[{"account_id":"86c00000-0000-0000-0000-00000000ac18","amount":10}]')$$),
  ('void_loan_disbursement(uuid,text,date)',
   $$SELECT void_loan_disbursement('86c00000-0000-0000-0000-0000000008d2','x')$$),
  ('record_loan_payment(uuid,uuid,numeric,numeric,numeric,numeric,numeric)',
   $$SELECT record_loan_payment('86c00000-0000-0000-0000-0000000008d1','86c00000-0000-0000-0000-000000000262',2,60)$$),
  ('void_loan_payment(uuid,text)',
   $$SELECT void_loan_payment((SELECT id FROM loan_payments WHERE bank_transaction_id = '86c00000-0000-0000-0000-000000000261'),'x')$$),
  ('record_asset_purchase(uuid,jsonb)',
   $$SELECT record_asset_purchase('86c00000-0000-0000-0000-000000000263','[{"asset_id":"86c00000-0000-0000-0000-0000000000f1","amount":1200}]')$$),
  ('ledger_post_month(uuid,date,uuid[],date)',
   $$SELECT * FROM ledger_post_month('86c00000-0000-0000-0000-0000000000a1','2025-03-01')$$),
  ('undo_monthly_entry(text,uuid,date,text,date)',
   $$SELECT undo_monthly_entry('schedule','86c00000-0000-0000-0000-0000000008d3','2025-03-01','x')$$),
  ('finish_bank_reconciliation(uuid)', $$SELECT finish_bank_reconciliation((SELECT to_finish FROM rec))$$),
  ('undo_bank_reconciliation(uuid,text)', $$SELECT undo_bank_reconciliation((SELECT to_undo FROM rec),'x')$$),
  ('apply_bank_ledger_repair(uuid,text,boolean,integer)',
   $$SELECT apply_bank_ledger_repair('86c00000-0000-0000-0000-0000000000a1', preview_bank_ledger_repair('86c00000-0000-0000-0000-0000000000a1')->>'token', true)$$),
  ('clear_bank_line_for_transfer(uuid,text)',
   $$SELECT clear_bank_line_for_transfer('86c00000-0000-0000-0000-000000000150')$$),
  ('confirm_pending_outflow_match(uuid,uuid,boolean,text)',
   $$SELECT confirm_pending_outflow_match((SELECT id FROM pending_outflows WHERE vendor_name = 'Invented Vendor'),'86c00000-0000-0000-0000-000000000140')$$),
  ('create_manual_journal_entry(uuid,uuid,date,text,jsonb,boolean,text,boolean,text)',
   $$SELECT create_manual_journal_entry('86c00000-0000-0000-0000-0000000000a1','86c00000-0000-0000-0000-0000000000e9','2025-03-15','x',pg_temp.l('ac05','ac04',7))$$),
  ('create_one_sided_transfer(uuid,uuid,boolean)',
   $$SELECT create_one_sided_transfer('86c00000-0000-0000-0000-000000000110','86c00000-0000-0000-0000-0000000000c4')$$),
  ('import_payroll(uuid,jsonb,integer,boolean,uuid)',
   $$SELECT import_payroll('86c00000-0000-0000-0000-0000000000a1', pg_temp.payroll('2025-03-10','2025-03-16','2025-03-21'))$$),
  ('ledger_post_occurrence_row(uuid,boolean)',
   $$SELECT ledger_post_occurrence_row('86c00000-0000-0000-0000-0000000000d6', false)$$),
  ('ledger_repost_segments(uuid,text)',
   $$SELECT ledger_repost_segments('86c00000-0000-0000-0000-000000000181','x')$$),
  ('ledger_set_bank_category(uuid,uuid,text,text,boolean,uuid)',
   $$SELECT ledger_set_bank_category('86c00000-0000-0000-0000-000000000110','86c00000-0000-0000-0000-00000000ac05','x','user',false)$$),
  ('ledger_set_bank_split(uuid,jsonb,text,boolean,uuid)',
   $$SELECT ledger_set_bank_split('86c00000-0000-0000-0000-000000000110','[{"category_id":"86c00000-0000-0000-0000-00000000ac05","amount":10}]','user',false)$$),
  ('match_payroll_bank_transaction(uuid,jsonb)',
   $$SELECT match_payroll_bank_transaction('86c00000-0000-0000-0000-000000000161', jsonb_build_array(jsonb_build_object('payroll_import_id', pg_temp.import_of('2025-03-14'), 'kind', 'net_pay', 'amount', 800)))$$),
  ('move_statement_upload(uuid,uuid,boolean,text)',
   $$SELECT move_statement_upload('86c00000-0000-0000-0000-0000000000d5','86c00000-0000-0000-0000-0000000000c4',true, move_statement_upload('86c00000-0000-0000-0000-0000000000d5','86c00000-0000-0000-0000-0000000000c4')->>'token')$$),
  ('post_asset_depreciation(uuid,date,date,date,text,boolean)',
   $$SELECT post_asset_depreciation('86c00000-0000-0000-0000-0000000000f1','2025-03-01','2025-03-31')$$),
  ('post_opening_balances(uuid,date,jsonb,text,text)',
   $$SELECT post_opening_balances('86c00000-0000-0000-0000-0000000000a1','2025-03-01',pg_temp.l('ac08','ac04',50),get_opening_balance_overlap('86c00000-0000-0000-0000-0000000000a1','2025-03-01')->>'fingerprint')$$),
  ('post_payroll_accrual(uuid,date,jsonb,jsonb)',
   $$SELECT post_payroll_accrual('86c00000-0000-0000-0000-0000000000a1','2025-03-10','[{"department":"Other departments","wages":120}]')$$),
  ('repair_ledger(uuid,jsonb,boolean,text)',
   $$SELECT * FROM repair_ledger('86c00000-0000-0000-0000-0000000000a1', pg_temp.check_rows(), true, (SELECT max(preview_token) FROM repair_ledger('86c00000-0000-0000-0000-0000000000a1', pg_temp.check_rows())))$$),
  ('payroll_undo_accrual(uuid,text,text)',
   $$SELECT payroll_undo_accrual('86c00000-0000-0000-0000-0000000000a1','2025-03','x')$$),
  ('reverse_payroll_accrual(uuid,date,text)',
   $$SELECT reverse_payroll_accrual('86c00000-0000-0000-0000-0000000000a1','2025-03-10','x')$$),
  ('reverse_payroll_import(uuid,text,date)',
   $$SELECT reverse_payroll_import(pg_temp.import_of('2025-03-14'),'x')$$),
  ('reverse_user_journal_entry(uuid,text,date,text)',
   $$SELECT reverse_user_journal_entry((SELECT id FROM journal_entries WHERE description = 'manual'),'x')$$),
  ('undo_bank_automation(uuid)',
   $$SELECT undo_bank_automation('86c00000-0000-0000-0000-0000000010d1')$$),
  ('undo_bank_transfer(uuid,text,date)',
   $$SELECT undo_bank_transfer('86c00000-0000-0000-0000-000000000170','x')$$),
  ('undo_exclude_bank_transaction(uuid)',
   $$SELECT undo_exclude_bank_transaction('86c00000-0000-0000-0000-000000000180')$$),
  ('unmatch_payroll_bank_transaction(uuid,text)',
   $$SELECT unmatch_payroll_bank_transaction('86c00000-0000-0000-0000-000000000160','x')$$),
  ('post_transfer_entry(uuid,date,text,numeric,uuid,uuid,uuid,text)',
   $$SELECT post_transfer_entry('86c00000-0000-0000-0000-0000000000a1','2025-03-15','x',7,'86c00000-0000-0000-0000-00000000ac08','86c00000-0000-0000-0000-00000000ac09','86c00000-0000-0000-0000-0000000010d2')$$),
  ('bank_feed_apply_line(uuid,jsonb,text,uuid)',
   $$SELECT bank_feed_apply_line('86c00000-0000-0000-0000-000000000150','{"id":"x","status":"posted","amount":-6000}','repair')$$),
  ('ledger_dry_run_entry(uuid,date,jsonb)',
   $$SELECT ledger_dry_run_entry('86c00000-0000-0000-0000-0000000000a1','2025-03-15',pg_temp.l('ac05','ac04',7))$$);

-- A posting function calls the kernel or the shared bank functions, or it
-- inserts an entry. The comments of the body do not count.
CREATE TEMP VIEW posters AS
SELECT p.oid, p.oid::regprocedure::text AS fn
FROM pg_proc p
WHERE p.pronamespace = 'public'::regnamespace
  AND regexp_replace(regexp_replace(p.prosrc, '--[^\n]*', '', 'g'), '/\*.*?\*/', '', 'g')
      ~* '(\m(post_journal_entry|reverse_journal_entry|replace_journal_entry|post_bank_transaction_entry|reverse_bank_transaction_entries)\s*\(|insert\s+into\s+(public\.)?journal_entries\M)';

SELECT is(
  (SELECT string_agg(p.fn, ', ' ORDER BY p.fn) FROM posters p
   WHERE NOT EXISTS (SELECT 1 FROM cases c WHERE to_regprocedure(c.fn) = p.oid)),
  NULL, 'each posting function has a closed month case in this file');

-- Run one call, count the new March entries, and discard all its writes.
CREATE FUNCTION pg_temp.added(p_call text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE v_before int; v_after int;
BEGIN
  SELECT count(*) INTO v_before FROM journal_entries
  WHERE restaurant_id = '86c00000-0000-0000-0000-0000000000a1' AND entry_date BETWEEN '2025-03-01' AND '2025-03-31';
  EXECUTE p_call;
  SELECT count(*) INTO v_after FROM journal_entries
  WHERE restaurant_id = '86c00000-0000-0000-0000-0000000000a1' AND entry_date BETWEEN '2025-03-01' AND '2025-03-31';
  RAISE EXCEPTION 'added %', v_after - v_before;
EXCEPTION WHEN OTHERS THEN RETURN SQLERRM;
END $$;

CREATE FUNCTION pg_temp.april_reversal() RETURNS text LANGUAGE sql AS $$
  SELECT pg_temp.added($q$SELECT reverse_journal_entry((SELECT id FROM journal_entries WHERE description = 'to reverse'),'x','2025-04-06')$q$) $$;
INSERT INTO fiscal_periods (restaurant_id, period_start, period_end, is_closed, closed_at)
VALUES ('86c00000-0000-0000-0000-0000000000a1', '2025-03-01', '2025-03-31', true, now());
SELECT is(
  (SELECT string_agg(c.fn, ', ' ORDER BY c.fn) FROM cases c
   WHERE to_regprocedure(c.fn) IS NOT NULL AND pg_temp.added(c.call) ~ '^added [1-9]'),
  NULL, 'no posting function adds an entry to the closed month');

SELECT ok(pg_temp.added((SELECT call FROM cases WHERE fn LIKE 'ledger_dry_run_entry%')) ~ 'closed', 'the entry check refuses a closed month');

-- P2: a write that does not use the kernel. The lock triggers of package 5
-- refuse a change of a posted entry with LG006 before these triggers run. They
-- are off here, so that the closed month triggers have their own proof.
SELECT post_journal_entry('86c00000-0000-0000-0000-0000000000a1', '2025-04-05', 'april', pg_temp.l('ac05','ac04',9), 'test', '86c00000-0000-0000-0000-0000000000e4');
SET CONSTRAINTS ALL IMMEDIATE;
ALTER TABLE journal_entries DISABLE TRIGGER journal_entries_no_change;
ALTER TABLE journal_entry_lines DISABLE TRIGGER journal_entry_lines_no_change;
SELECT throws_ok($$INSERT INTO journal_entries (restaurant_id, entry_number, entry_date, description) VALUES ('86c00000-0000-0000-0000-0000000000a1','DIRECT-1','2025-03-09','x')$$,
  'LG002', NULL, 'a direct insert in the closed month is refused');
SELECT throws_ok($$DELETE FROM journal_entries WHERE description = 'savings'$$,
  'LG002', NULL, 'a direct delete in the closed month is refused');

SELECT throws_ok($$UPDATE journal_entries SET entry_date = '2025-04-02' WHERE description = 'savings'$$,
  'LG002', NULL, 'an entry cannot move out of the closed month');
SELECT throws_ok($$UPDATE journal_entries SET entry_date = '2025-03-02' WHERE description = 'april'$$,
  'LG002', NULL, 'an entry cannot move into the closed month');
SELECT throws_ok($$UPDATE journal_entry_lines SET debit_amount = 101 WHERE account_id = '86c00000-0000-0000-0000-00000000ac02' AND debit_amount = 100$$,
  'LG002', NULL, 'an amount in the closed month cannot change');
SELECT throws_ok($$UPDATE journal_entry_lines SET account_id = '86c00000-0000-0000-0000-00000000ac01' WHERE account_id = '86c00000-0000-0000-0000-00000000ac02' AND debit_amount = 100$$,
  'LG002', NULL, 'an account in the closed month cannot change');
SELECT throws_ok($$DELETE FROM journal_entry_lines WHERE account_id = '86c00000-0000-0000-0000-00000000ac02'$$,
  'LG002', NULL, 'a line in the closed month cannot be deleted');
ALTER TABLE journal_entries ENABLE TRIGGER journal_entries_no_change;
ALTER TABLE journal_entry_lines ENABLE TRIGGER journal_entry_lines_no_change;
SET CONSTRAINTS ALL DEFERRED;
SELECT is(pg_temp.april_reversal(), 'added 0', 'a reversal with a date in an open month links the closed entry');

SELECT lives_ok($$SELECT reopen_fiscal_month('86c00000-0000-0000-0000-0000000000a1','2025-03-01','Test reopen')$$, 'the owner reopens the month');
SELECT is(
  (SELECT string_agg(c.fn || ': ' || r.result, E'\n' ORDER BY c.fn)
   FROM cases c CROSS JOIN LATERAL (SELECT pg_temp.added(c.call) AS result) r
   WHERE to_regprocedure(c.fn) IS NOT NULL AND r.result !~ '^added [1-9]'
     -- This function discards its own entry. create_manual_journal_entry and
     -- post_opening_balances call it. The next step has its own proof.
     AND c.fn <> 'ledger_dry_run_entry(uuid,date,jsonb)'),
  NULL, 'each posting function posts after the reopen');
SELECT is(pg_temp.added((SELECT call FROM cases WHERE fn LIKE 'ledger_dry_run_entry%')), 'added 0', 'the entry check passes after the reopen and adds nothing');

-- The closed month triggers and the reconciliation tables do not block the
-- cascade from restaurants. The entry has lines.
INSERT INTO restaurants (id, name) VALUES ('86c00000-0000-0000-0000-0000000000b1', 'Delete Test');
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, normal_balance) VALUES
  ('86c00000-0000-0000-0000-00000000bc01', '86c00000-0000-0000-0000-0000000000b1', '1021', 'Test Checking', 'asset', 'debit'),
  ('86c00000-0000-0000-0000-00000000bc02', '86c00000-0000-0000-0000-0000000000b1', '3000', 'Owner Equity', 'equity', 'credit');
INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name, ledger_account_id) VALUES
  ('86c00000-0000-0000-0000-0000000000d1', '86c00000-0000-0000-0000-0000000000b1', 'fa_86c_9', 'Test Bank', '86c00000-0000-0000-0000-00000000bc01');
SELECT set_config('request.jwt.claims', '{"role":"service_role"}', true);
SELECT post_journal_entry('86c00000-0000-0000-0000-0000000000b1', '2025-03-05', 'x', pg_temp.l('bc01','bc02',5), 'test');
SELECT finish_bank_reconciliation(start_bank_reconciliation('86c00000-0000-0000-0000-0000000000d1', '2025-03-31', 0));
INSERT INTO fiscal_periods (restaurant_id, period_start, period_end, is_closed) VALUES ('86c00000-0000-0000-0000-0000000000b1', '2025-03-01', '2025-03-31', true);
SELECT lives_ok($$DELETE FROM restaurants WHERE id = '86c00000-0000-0000-0000-0000000000b1'$$, 'a restaurant with a closed month can be deleted');
SELECT is((SELECT count(*)::int FROM journal_entries WHERE restaurant_id = '86c00000-0000-0000-0000-0000000000b1'), 0, 'its entries are deleted');

SELECT * FROM finish();
ROLLBACK;
