-- The sales tax worksheet. Criteria 11 to 13 of docs/accounting/packages/11-tax-package.md.
BEGIN;
SELECT plan(47);
SET LOCAL role TO postgres;
INSERT INTO auth.users (id, email) VALUES
  ('91300000-0000-0000-0000-000000000001', 'salestax-owner@example.com'),
  ('91300000-0000-0000-0000-000000000002', 'salestax-outsider@example.com'),
  ('91300000-0000-0000-0000-000000000003', 'salestax-staff@example.com');
INSERT INTO restaurants (id, name) VALUES
  ('91300000-0000-0000-0000-0000000000a1', 'Sales Tax A'), ('91300000-0000-0000-0000-0000000000b1', 'Sales Tax B');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ('91300000-0000-0000-0000-000000000001', '91300000-0000-0000-0000-0000000000a1', 'owner'),
  ('91300000-0000-0000-0000-000000000002', '91300000-0000-0000-0000-0000000000b1', 'owner'),
  ('91300000-0000-0000-0000-000000000003', '91300000-0000-0000-0000-0000000000a1', 'staff')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('91300000-0000-0000-0000-00000000ac01', '91300000-0000-0000-0000-0000000000a1', '1000', 'Cash', 'asset', 'cash', 'debit'),
  ('91300000-0000-0000-0000-00000000ac02', '91300000-0000-0000-0000-0000000000a1', '2290', 'State Levy', 'liability', 'other_current_liabilities', 'credit'),
  ('91300000-0000-0000-0000-00000000ac03', '91300000-0000-0000-0000-0000000000a1', '4000', 'Sales', 'revenue', 'food_sales', 'credit')
ON CONFLICT (restaurant_id, account_code) DO NOTHING;

-- One amount of the worksheet. 'n/a' is the state "not available".
CREATE FUNCTION pg_temp.line(k text, s text DEFAULT 'register', p text DEFAULT '', d1 date DEFAULT '2025-03-01', d2 date DEFAULT '2025-03-31')
RETURNS text LANGUAGE sql AS $$
  SELECT CASE WHEN is_available THEN round(amount, 2)::text ELSE 'n/a' END
  FROM get_sales_tax_report('91300000-0000-0000-0000-0000000000a1', d1, d2)
  WHERE line_key = k AND side = s AND pos_system = p $$;
CREATE FUNCTION pg_temp.post(d date, a uuid, dr numeric, cr numeric, key text) RETURNS uuid LANGUAGE sql AS $$
  SELECT post_journal_entry('91300000-0000-0000-0000-0000000000a1', d, key,
    jsonb_build_array(jsonb_build_object('account_id', a, 'debit', dr, 'credit', cr),
                      jsonb_build_object('account_id', '91300000-0000-0000-0000-00000000ac01', 'debit', cr, 'credit', dr)), CASE WHEN cr > 0 THEN 'pos_sales_day' ELSE 'bank_transaction' END, NULL, key) $$;

SELECT set_config('request.jwt.claims', '{"sub":"91300000-0000-0000-0000-000000000001","role":"authenticated"}', true);
SELECT is(pg_temp.line('tax_collected', 'ledger'), 'n/a', 'with no sales tax account the ledger side is not available');
SELECT matches((SELECT note FROM get_sales_tax_report('91300000-0000-0000-0000-0000000000a1','2025-03-01','2025-03-31') WHERE side = 'ledger' AND line_key = 'tax_collected'),
  'sales_tax_payable', 'the note names the role that has no account');
INSERT INTO ledger_account_roles (restaurant_id, role, account_id) VALUES
  ('91300000-0000-0000-0000-0000000000a1', 'sales_tax_payable', '91300000-0000-0000-0000-00000000ac02');
SELECT is(pg_temp.line('gross_sales'), '0.00', 'a period with no sales has zero gross sales');

INSERT INTO unified_sales (restaurant_id, pos_system, external_order_id, external_item_id, item_name, quantity, total_price, sale_date, item_type, adjustment_type) VALUES
  ('91300000-0000-0000-0000-0000000000a1', 'toast', 'o1', 'i1', 'Test Taco',     1, 100.00, '2025-03-05', 'sale', NULL),
  ('91300000-0000-0000-0000-0000000000a1', 'toast', 'o1', 'i2', 'Tax',           1,   8.25, '2025-03-05', 'tax', 'tax'),
  ('91300000-0000-0000-0000-0000000000a1', 'toast', 'o1', 'i3', 'Discount',      1, -10.00, '2025-03-05', 'discount', 'discount'),
  ('91300000-0000-0000-0000-0000000000a1', 'toast', 'o1', 'i4', 'Tip',           1,  15.00, '2025-03-05', 'tip', 'tip'),
  ('91300000-0000-0000-0000-0000000000a1', 'toast', 'o2', 'i1', 'Test Refund',   1,  -5.00, '2025-03-06', 'refund', NULL),
  ('91300000-0000-0000-0000-0000000000a1', 'toast', 'o3', 'i1', 'April Taco',    1,  70.00, '2025-04-01', 'sale', NULL);
SELECT is(pg_temp.line('gross_sales'), '100.00', 'gross sales leave out tax, tips and other months');
SELECT is(pg_temp.line('discounts'), '10.00', 'discounts');
SELECT is(pg_temp.line('refunds'), '5.00', 'refunds');
SELECT is(pg_temp.line('net_sales'), '85.00', 'net sales are gross sales less discounts and refunds');
SELECT is(pg_temp.line('tax_collected'), '8.25', 'the register tax');
SELECT is(pg_temp.line('taxable_sales'), 'n/a', 'Toast gives no taxable sales: not available, not zero');
SELECT is(pg_temp.line('sales_with_no_tax'), 'n/a', 'Toast gives no sales with no tax: not available, not zero');
SELECT is((SELECT count(*) FROM get_sales_tax_report('91300000-0000-0000-0000-0000000000a1','2025-03-01','2025-03-31') WHERE NOT is_available AND amount IS NOT NULL)::int, 0, 'a line that is not available has no amount');

-- Focus gives the taxable sales of each check
INSERT INTO unified_sales (restaurant_id, pos_system, external_order_id, external_item_id, item_name, quantity, total_price, sale_date, item_type) VALUES
  ('91300000-0000-0000-0000-0000000000a1', 'focus', 'f1', 'i1', 'Test Bowl', 1, 50.00, '2025-03-07', 'sale');
SELECT is(pg_temp.line('taxable_sales', 'register', 'focus'), 'n/a', 'a Focus day with no check feed is not available');
INSERT INTO focus_orders (restaurant_id, business_date, focus_check_id, total, taxable_sales) VALUES
  ('91300000-0000-0000-0000-0000000000a1', '2025-03-07', 'f1', 53.30, 40.00);
INSERT INTO focus_orders (restaurant_id, business_date, focus_check_id, total, taxable_sales, is_voided) VALUES
  ('91300000-0000-0000-0000-0000000000a1', '2025-03-07', 'f2', 99.00, 99.00, true);
SELECT is(pg_temp.line('taxable_sales', 'register', 'focus'), '40.00', 'the Focus taxable sales leave out a voided check');
SELECT is(pg_temp.line('sales_with_no_tax', 'register', 'focus'), '10.00', 'the Focus sales with no tax are net sales less taxable sales');
SELECT is(pg_temp.line('taxable_sales'), 'n/a', 'the total is not available when one POS has no data');
SELECT is(pg_temp.line('gross_sales'), '150.00', 'the total has all POS systems');

-- The ledger side
SELECT pg_temp.post('2025-02-10', '91300000-0000-0000-0000-00000000ac02', 0, 20.00, 'feb');
SELECT pg_temp.post('2025-03-05', '91300000-0000-0000-0000-00000000ac02', 0, 7.00, 'd5');
SELECT pg_temp.post('2025-03-06', '91300000-0000-0000-0000-00000000ac02', 0, 3.00, 'wrong');
SELECT reverse_journal_entry((SELECT id FROM journal_entries WHERE reference_key = 'wrong' AND restaurant_id = '91300000-0000-0000-0000-0000000000a1' AND reverses_entry_id IS NULL), 'test');
SELECT is(pg_temp.line('tax_collected', 'ledger'), '7.00', 'the ledger tax is the credits, net of a reversed entry');
SELECT is(pg_temp.line('tax_paid', 'ledger'), '0.00', 'a reversal is not a tax payment');
SELECT pg_temp.post('2025-03-20', '91300000-0000-0000-0000-00000000ac02', 20.00, 0, 'pay');
SELECT pg_temp.post('2025-03-21', '91300000-0000-0000-0000-00000000ac02', 4.00, 0, 'paywrong');
SELECT reverse_journal_entry((SELECT id FROM journal_entries WHERE reference_key = 'paywrong' AND restaurant_id = '91300000-0000-0000-0000-0000000000a1' AND reverses_entry_id IS NULL), 'test');
SELECT is(pg_temp.line('tax_paid', 'ledger'), '20.00', 'the tax paid is the debits, net of a reversed payment');
SELECT is(pg_temp.line('tax_collected', 'ledger'), '7.00', 'the reversal of a payment is not tax collected');
SELECT is(pg_temp.line('opening_tax_owed', 'ledger'), '20.00', 'the tax owed at the start');
SELECT is(pg_temp.line('closing_tax_owed', 'ledger'), '7.00', 'the tax owed at the end');

-- A refund from the state is not tax from customers
SELECT post_journal_entry('91300000-0000-0000-0000-0000000000a1', '2025-09-02', 'state refund', '[{"account_id":"91300000-0000-0000-0000-00000000ac01","debit":3},{"account_id":"91300000-0000-0000-0000-00000000ac02","credit":3}]', 'bank_transaction', NULL, 'state refund');
SELECT is(pg_temp.line('tax_collected', 'ledger', '', '2025-09-01', '2025-09-30'), '0.00', 'a credit that is not a register day is not tax collected');
SELECT is(pg_temp.line('other_changes', 'ledger', '', '2025-09-01', '2025-09-30'), '3.00', 'it has its own line');
SELECT is(pg_temp.line('tax_paid', 'ledger', '', '2025-09-01', '2025-09-30'), '0.00', 'and it is not a payment');
SELECT is((SELECT count(*) FROM get_sales_tax_differences('91300000-0000-0000-0000-0000000000a1','2025-09-01','2025-09-30'))::int, 0, 'the day list compares only the register days');
SELECT is((SELECT sum(CASE line_key WHEN 'opening_tax_owed' THEN amount WHEN 'tax_collected' THEN amount WHEN 'other_changes' THEN amount WHEN 'tax_paid' THEN -amount WHEN 'closing_tax_owed' THEN -amount ELSE 0 END)
  FROM get_sales_tax_report('91300000-0000-0000-0000-0000000000a1','2025-01-01','2025-12-31') WHERE side = 'ledger'), 0.00, 'start plus collected plus other changes less paid is the end');

-- Differences
SELECT is(pg_temp.line('tax_register_less_ledger', 'difference'), '1.25', 'the register tax less the ledger tax');
SELECT is(pg_temp.line('tax_collected_less_paid', 'difference'), '-13.00', 'the tax collected less the tax paid');
SELECT results_eq($$SELECT day, register_tax, ledger_tax, difference FROM get_sales_tax_differences('91300000-0000-0000-0000-0000000000a1','2025-03-01','2025-03-31')$$,
  $$VALUES ('2025-03-05'::date, 8.25::numeric, 7.00::numeric, 1.25::numeric)$$, 'the list shows only the days with a difference');
SELECT pg_temp.post('2025-03-05', '91300000-0000-0000-0000-00000000ac02', 0, 1.25, 'fix');
SELECT is(pg_temp.line('tax_register_less_ledger', 'difference'), '0.00', 'the register tax equals the credits after the correction');

-- A sale line with a sales tax category is tax, not a sale
INSERT INTO unified_sales (restaurant_id, pos_system, external_order_id, external_item_id, item_name, quantity, total_price, sale_date, item_type, category_id, is_categorized) VALUES
  ('91300000-0000-0000-0000-0000000000a1', 'toast', 'o9', 'i1', 'Levy line', 1, 2.00, '2025-05-05', 'sale', '91300000-0000-0000-0000-00000000ac02', true);
SELECT is(pg_temp.line('tax_collected', 'register', '', '2025-05-01', '2025-05-31'), '2.00', 'a line with the sales tax category is register tax');
SELECT is(pg_temp.line('gross_sales', 'register', '', '2025-05-01', '2025-05-31'), '0.00', 'and it is not a sale');
-- The Focus column is 0 when the feed has no value
INSERT INTO unified_sales (restaurant_id, pos_system, external_order_id, external_item_id, item_name, quantity, total_price, sale_date, item_type, adjustment_type) VALUES
  ('91300000-0000-0000-0000-0000000000a1', 'focus', 'f7', 'i1', 'Test Bowl', 1, 30.00, '2025-07-01', 'sale', NULL),
  ('91300000-0000-0000-0000-0000000000a1', 'focus', 'f7', 'i2', 'Tax', 1, 2.50, '2025-07-01', 'tax', 'tax');
INSERT INTO focus_orders (restaurant_id, business_date, focus_check_id, total, taxable_sales) VALUES
  ('91300000-0000-0000-0000-0000000000a1', '2025-07-01', 'f7', 32.50, 0);
SELECT is(pg_temp.line('taxable_sales', 'register', 'focus', '2025-07-01', '2025-07-31'), 'n/a', 'zero taxable sales with tax collected is not available');
-- A debit of a register day is tax that went back to customers, not a tax payment
SELECT post_journal_entry('91300000-0000-0000-0000-0000000000a1', '2025-06-02', 'day', '[{"account_id":"91300000-0000-0000-0000-00000000ac01","debit":6},{"account_id":"91300000-0000-0000-0000-00000000ac02","credit":6}]', 'pos_sales_day', NULL, '2025-06-02:toast');
SELECT post_journal_entry('91300000-0000-0000-0000-0000000000a1', '2025-06-03', 'refund day', '[{"account_id":"91300000-0000-0000-0000-00000000ac02","debit":2},{"account_id":"91300000-0000-0000-0000-00000000ac01","credit":2}]', 'pos_sales_day', NULL, '2025-06-03:toast');
SELECT post_journal_entry('91300000-0000-0000-0000-0000000000a1', '2025-06-04', 'wrong day', '[{"account_id":"91300000-0000-0000-0000-00000000ac02","debit":3},{"account_id":"91300000-0000-0000-0000-00000000ac01","credit":3}]', 'pos_sales_day', NULL, '2025-06-04:toast');
SELECT reverse_journal_entry((SELECT id FROM journal_entries WHERE reference_key = '2025-06-04:toast' AND reverses_entry_id IS NULL AND restaurant_id = '91300000-0000-0000-0000-0000000000a1'), 'test');
SELECT is(pg_temp.line('tax_on_sales', 'ledger', '', '2025-06-01', '2025-06-30'), '6.00', 'the tax on sales is the credits');
SELECT is(pg_temp.line('tax_returned', 'ledger', '', '2025-06-01', '2025-06-30'), '2.00', 'the tax returned is the debits of the register days, net of a reversed day');
SELECT is(pg_temp.line('tax_collected', 'ledger', '', '2025-06-01', '2025-06-30'), '4.00', 'the net tax collected is the tax on sales less the tax returned');
SELECT is(pg_temp.line('tax_paid', 'ledger', '', '2025-06-01', '2025-06-30'), '0.00', 'the tax returned is not a tax payment');
SELECT is((SELECT ledger_tax FROM get_sales_tax_differences('91300000-0000-0000-0000-0000000000a1','2025-06-03','2025-06-03')), -2.00, 'the day list has the tax returned as a negative amount');
SELECT is(pg_temp.line('closing_tax_owed', 'ledger', '', '2025-06-01', '2025-06-30'), '12.25', 'the tax returned reduces the tax owed');
-- An opening balance is tax owed at the start
SELECT post_journal_entry('91300000-0000-0000-0000-0000000000a1', '2025-08-01', 'opening', '[{"account_id":"91300000-0000-0000-0000-00000000ac01","debit":9},{"account_id":"91300000-0000-0000-0000-00000000ac02","credit":9}]', 'opening_balance', NULL, 'opening', 'user', 'opening');
SELECT is(pg_temp.line('tax_collected', 'ledger', '', '2025-08-01', '2025-08-31'), '0.00', 'an opening entry is not tax collected');
SELECT is(pg_temp.line('opening_tax_owed', 'ledger', '', '2025-08-01', '2025-08-31'), '21.25', 'an opening entry is tax owed at the start');
SELECT is(pg_temp.line('closing_tax_owed', 'ledger', '', '2025-08-01', '2025-08-31'), '21.25', 'start plus collected less paid is the end');

-- Access
SELECT set_config('request.jwt.claims', '{"sub":"91300000-0000-0000-0000-000000000002","role":"authenticated"}', true);
SELECT throws_ok($$SELECT * FROM get_sales_tax_report('91300000-0000-0000-0000-0000000000a1','2025-03-01','2025-03-31')$$, '42501', NULL, 'a user of a different restaurant is refused');
SELECT set_config('request.jwt.claims', '{"sub":"91300000-0000-0000-0000-000000000003","role":"authenticated"}', true);
SELECT throws_ok($$SELECT * FROM get_sales_tax_report('91300000-0000-0000-0000-0000000000a1','2025-03-01','2025-03-31')$$, '42501', NULL, 'a staff member is refused');
SELECT throws_ok($$SELECT * FROM get_sales_tax_differences('91300000-0000-0000-0000-0000000000a1','2025-03-01','2025-03-31')$$, '42501', NULL, 'a staff member is refused in the day list');
SELECT ok(NOT has_function_privilege('anon', 'get_sales_tax_report(uuid,date,date)', 'EXECUTE')
      AND NOT has_function_privilege('anon', 'get_sales_tax_differences(uuid,date,date)', 'EXECUTE'), 'an anonymous caller is refused');
SELECT * FROM finish();
ROLLBACK;
