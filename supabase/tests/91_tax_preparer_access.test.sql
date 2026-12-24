-- The tax preparer role: read the books, change only the tax lines, never post.
-- Criteria 14 to 16 of docs/accounting/packages/11-tax-package.md. Invented data only.
BEGIN;
SELECT plan(38);
SET LOCAL role TO postgres;

INSERT INTO auth.users (id, email) VALUES
  ('91100000-0000-0000-0000-000000000001', 'tax-owner@example.com'),
  ('91100000-0000-0000-0000-000000000002', 'tax-preparer@example.com'),
  ('91100000-0000-0000-0000-000000000003', 'tax-bookkeeper@example.com'),
  ('91100000-0000-0000-0000-000000000004', 'tax-outsider@example.com'),
  ('91100000-0000-0000-0000-000000000005', 'tax-staff@example.com');
INSERT INTO restaurants (id, name) VALUES
  ('91100000-0000-0000-0000-0000000000a1', 'Tax Access A'),
  ('91100000-0000-0000-0000-0000000000b1', 'Tax Access B');

SELECT lives_ok($$INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ('91100000-0000-0000-0000-000000000001', '91100000-0000-0000-0000-0000000000a1', 'owner'),
  ('91100000-0000-0000-0000-000000000002', '91100000-0000-0000-0000-0000000000a1', 'collaborator_tax_preparer'),
  ('91100000-0000-0000-0000-000000000003', '91100000-0000-0000-0000-0000000000a1', 'collaborator_accountant'),
  ('91100000-0000-0000-0000-000000000004', '91100000-0000-0000-0000-0000000000b1', 'collaborator_tax_preparer'),
  ('91100000-0000-0000-0000-000000000005', '91100000-0000-0000-0000-0000000000a1', 'staff')
  ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role$$,
  'a membership can have the role collaborator_tax_preparer');

INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('91100000-0000-0000-0000-00000000ac01', '91100000-0000-0000-0000-0000000000a1', '1000', 'Cash', 'asset', 'cash', 'debit'),
  ('91100000-0000-0000-0000-00000000ac02', '91100000-0000-0000-0000-0000000000a1', '6000', 'Supplies', 'expense', 'operating_expenses', 'debit'),
  ('91100000-0000-0000-0000-00000000ac03', '91100000-0000-0000-0000-0000000000a1', '1500', 'Test Equipment', 'asset', 'fixed_assets', 'debit'),
  ('91100000-0000-0000-0000-00000000ac05', '91100000-0000-0000-0000-0000000000a1', '1590', 'Test Accumulated Depreciation', 'asset', 'accumulated_depreciation', 'credit'),
  ('91100000-0000-0000-0000-00000000ac06', '91100000-0000-0000-0000-0000000000a1', '6700', 'Test Depreciation', 'expense', 'depreciation', 'debit'),
  ('91100000-0000-0000-0000-00000000ac07', '91100000-0000-0000-0000-0000000000a1', '2700', 'Test Loan', 'liability', 'loan', 'credit'),
  ('91100000-0000-0000-0000-00000000ac04', '91100000-0000-0000-0000-0000000000a1', '3000', 'Test Equity', 'equity', 'owners_equity', 'credit')
ON CONFLICT (restaurant_id, account_code) DO NOTHING;
INSERT INTO connected_banks (id, restaurant_id, stripe_financial_account_id, institution_name) VALUES
  ('91100000-0000-0000-0000-0000000000c1', '91100000-0000-0000-0000-0000000000a1', 'fa_tax_access_1', 'Test Bank');
INSERT INTO bank_transactions (id, restaurant_id, connected_bank_id, stripe_transaction_id, transaction_date, description, amount, status) VALUES
  ('91100000-0000-0000-0000-0000000000d1', '91100000-0000-0000-0000-0000000000a1', '91100000-0000-0000-0000-0000000000c1', 'txn_tax_access_1', '2025-03-05 18:00+00', 'Test purchase', -40, 'posted'),
  ('91100000-0000-0000-0000-0000000000d2', '91100000-0000-0000-0000-0000000000a1', '91100000-0000-0000-0000-0000000000c1', 'txn_tax_access_2', '2025-03-05 18:00+00', 'Test deposit', 40, 'posted');
INSERT INTO pending_outflows (id, restaurant_id, vendor_name, payment_method, amount, issue_date, status, linked_bank_transaction_id) VALUES
  ('91100000-0000-0000-0000-0000000000e1', '91100000-0000-0000-0000-0000000000a1', 'Test Vendor', 'check', 40, '2025-03-01', 'cleared', '91100000-0000-0000-0000-0000000000d1');
INSERT INTO assets (id, restaurant_id, name, category, purchase_date, purchase_cost, unit_cost, quantity, salvage_value, useful_life_months,
                    asset_account_id, accumulated_depreciation_account_id, depreciation_expense_account_id) VALUES
  ('91100000-0000-0000-0000-0000000000f1', '91100000-0000-0000-0000-0000000000a1', 'Test Oven', 'Kitchen Equipment', '2025-01-01', 1200, 600, 2, 0, 12,
   '91100000-0000-0000-0000-00000000ac03', '91100000-0000-0000-0000-00000000ac05', '91100000-0000-0000-0000-00000000ac06');

-- The tables of package 8. This block does nothing before they exist.
DO $$ BEGIN
  IF to_regclass('public.loans') IS NOT NULL THEN
    INSERT INTO loans (id, restaurant_id, lender, liability_account_id, interest_account_id, start_date, annual_rate_pct) VALUES
      ('91100000-0000-0000-0000-0000000000b1', '91100000-0000-0000-0000-0000000000a1', 'Test Lender', '91100000-0000-0000-0000-00000000ac07', '91100000-0000-0000-0000-00000000ac02', '2025-01-01', 6);
    INSERT INTO loan_disbursements (id, loan_id, restaurant_id, disbursement_date, principal_amount, lines) VALUES
      ('91100000-0000-0000-0000-0000000000b2', '91100000-0000-0000-0000-0000000000b1', '91100000-0000-0000-0000-0000000000a1', '2025-01-01', 100, '[]');
    INSERT INTO loan_payments (id, loan_id, restaurant_id, payment_date, amount, interest, principal, split_source) VALUES
      ('91100000-0000-0000-0000-0000000000b3', '91100000-0000-0000-0000-0000000000b1', '91100000-0000-0000-0000-0000000000a1', '2025-02-01', 10, 1, 9, 'statement');
  END IF;
END $$;
INSERT INTO bank_statement_uploads (id, restaurant_id) VALUES ('91100000-0000-0000-0000-0000000000b8', '91100000-0000-0000-0000-0000000000a1');
INSERT INTO ledger_occurrences (id, restaurant_id, reference_type, reference_id, reference_key, entry_date, description, lines) VALUES
  ('91100000-0000-0000-0000-0000000000b7', '91100000-0000-0000-0000-0000000000a1', 'recurring_entry', gen_random_uuid(), '2025-03-01', '2025-03-01', 'Test month',
   '[{"account_id":"91100000-0000-0000-0000-00000000ac02","debit":5},{"account_id":"91100000-0000-0000-0000-00000000ac01","credit":5}]');
INSERT INTO bank_transaction_proposals (id, restaurant_id, transaction_id, source, action, confidence, fingerprint, direction) VALUES
  ('91100000-0000-0000-0000-0000000000b6', '91100000-0000-0000-0000-0000000000a1', '91100000-0000-0000-0000-0000000000d1', 'ai', 'ask', 'low', 'x', 'debit');
INSERT INTO receipt_imports (id, restaurant_id) VALUES ('91100000-0000-0000-0000-0000000000b9', '91100000-0000-0000-0000-0000000000a1');

CREATE FUNCTION pg_temp.act_as(n int) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims',
    json_build_object('sub', '91100000-0000-0000-0000-00000000000' || n, 'role', 'authenticated')::text, true) $$;
-- Run one statement as a signed-in user. Give the error, or 'ok'.
CREATE FUNCTION pg_temp.try(n int, q text) RETURNS text LANGUAGE plpgsql AS $$
DECLARE v text := 'ok'; r bigint;
BEGIN
  PERFORM pg_temp.act_as(n);
  EXECUTE 'SET LOCAL ROLE authenticated';
  BEGIN
    EXECUTE q; GET DIAGNOSTICS r = ROW_COUNT;
    v := 'ok ' || r;
  EXCEPTION WHEN OTHERS THEN v := SQLSTATE || ' ' || SQLERRM;
  END;
  EXECUTE 'SET LOCAL ROLE postgres';
  RETURN v;
END $$;
CREATE FUNCTION pg_temp.ledger_size() RETURNS bigint LANGUAGE sql AS $$
  SELECT (SELECT count(*) FROM journal_entries) + (SELECT count(*) FROM journal_entry_lines) $$;

-- What the role is
SELECT is((SELECT string_agg(ra.area_key || ':' || ra.level, ' ' ORDER BY ra.area_key)
           FROM roles r JOIN role_areas ra ON ra.role_id = r.id WHERE r.legacy_role = 'collaborator_tax_preparer'),
  'assets:view chart_of_accounts:view financial_statements:view settings:view tax_package:manage transactions:view',
  'the role has these areas and no more');
SELECT is(builtin_role_id_for('collaborator_tax_preparer'),
  (SELECT id FROM roles WHERE legacy_role = 'collaborator_tax_preparer'), 'the role string gives the role row');
SELECT ok('collaborator_tax_preparer' = ANY (invitable_roles('owner')) AND 'collaborator_tax_preparer' = ANY (invitable_roles('manager')),
  'an owner and a manager can invite a tax preparer');

-- Capabilities, with role_id NULL (the direct insert above) and with role_id
SELECT pg_temp.act_as(2);
CREATE FUNCTION pg_temp.caps() RETURNS text LANGUAGE sql AS $$
  SELECT string_agg(c, ' ' ORDER BY c) FROM unnest(ARRAY[
    'view:transactions','edit:transactions','view:financial_statements','view:chart_of_accounts','edit:chart_of_accounts',
    'view:banking','edit:banking','view:assets','edit:assets','edit:expenses','edit:invoices','edit:pending_outflows',
    'view:tax_package','edit:tax_line_map','manage:collaborators','manage:team','edit:settings','view:employees','view:payroll']) c
  WHERE user_has_capability('91100000-0000-0000-0000-0000000000a1', c) $$;
SELECT is(pg_temp.caps(), 'edit:tax_line_map view:assets view:chart_of_accounts view:financial_statements view:tax_package view:transactions',
  'a tax preparer with no role_id has only these capabilities');
UPDATE user_restaurants SET role_id = builtin_role_id_for(role) WHERE user_id = '91100000-0000-0000-0000-000000000002';
SELECT is(pg_temp.caps(), 'edit:tax_line_map view:assets view:chart_of_accounts view:financial_statements view:tax_package view:transactions',
  'a tax preparer with a role_id has the same capabilities');
SELECT pg_temp.act_as(3);
SELECT ok(user_has_capability('91100000-0000-0000-0000-0000000000a1', 'edit:transactions'), 'the accountant keeps edit:transactions');
SELECT ok(user_has_capability('91100000-0000-0000-0000-0000000000a1', 'view:tax_package')
      AND user_has_capability('91100000-0000-0000-0000-0000000000a1', 'edit:tax_line_map'), 'the accountant has the tax package');
SELECT pg_temp.act_as(5);
SELECT ok(NOT user_has_capability('91100000-0000-0000-0000-0000000000a1', 'view:tax_package'), 'a staff member has no tax package');
SELECT pg_temp.act_as(4);
SELECT is(pg_temp.caps(), NULL, 'a tax preparer of a different restaurant has nothing here');

-- Each function that a signed-in user can call and that writes the books: the
-- ledger, the bank lines, the accounts, the assets or the periods.
-- "Writes" is direct SQL on these tables, or a call of such a function.
CREATE TEMP TABLE ledger_writers AS
WITH RECURSIVE f AS (
  SELECT p.oid, p.proname, p.prosrc FROM pg_proc p
  WHERE p.pronamespace = 'public'::regnamespace AND p.prokind = 'f' AND p.prorettype <> 'trigger'::regtype
), w AS (
  SELECT oid, proname FROM f
  WHERE prosrc ~* '(insert\s+into|update|delete\s+from)\s+(public\.)?(journal_entries|journal_entry_lines|bank_transactions|bank_transaction_splits|deleted_bank_transactions|chart_of_accounts|assets|asset_depreciation_schedule|pending_outflows|fiscal_periods|connected_banks|ledger_account_roles|ledger_segments)\M'
  UNION
  SELECT f.oid, f.proname FROM f JOIN w ON f.prosrc ~ ('\m' || w.proname || '\s*\(')
)
SELECT DISTINCT oid FROM w WHERE has_function_privilege('authenticated', oid, 'EXECUTE');

-- Build one call with real ids. A new argument name gets a value by its type.
CREATE FUNCTION pg_temp.call_sql(p_oid oid) RETURNS text LANGUAGE sql AS $$
  SELECT format('SELECT %s(%s)', p.oid::regproc, string_agg(format('%I => %s', a.name, CASE
      WHEN a.typ = 'uuid[]'::regtype THEN '''{91100000-0000-0000-0000-0000000000d1}''::uuid[]'
      WHEN a.typ = 'uuid'::regtype THEN quote_literal(CASE
        WHEN a.name ~ 'restaurant' THEN '91100000-0000-0000-0000-0000000000a1'
        WHEN a.name ~ '(categor|account)' THEN '91100000-0000-0000-0000-00000000ac02'
        WHEN a.name ~ 'id_2' THEN '91100000-0000-0000-0000-0000000000d2'
        WHEN a.name ~ 'bank_id' THEN '91100000-0000-0000-0000-0000000000c1'
        WHEN a.name ~ 'outflow' THEN '91100000-0000-0000-0000-0000000000e1'
        WHEN a.name ~ 'loan' THEN '91100000-0000-0000-0000-0000000000b1'
        WHEN a.name ~ 'disbursement' THEN '91100000-0000-0000-0000-0000000000b2'
        WHEN a.name ~ 'payment' THEN '91100000-0000-0000-0000-0000000000b3'
        WHEN a.name ~ 'upload' THEN '91100000-0000-0000-0000-0000000000b8'
        WHEN a.name ~ 'occurrence' THEN '91100000-0000-0000-0000-0000000000b7'
        WHEN a.name ~ 'proposal' THEN '91100000-0000-0000-0000-0000000000b6'
        WHEN a.name ~ 'receipt' THEN '91100000-0000-0000-0000-0000000000b9'
        WHEN a.name ~ '(asset|item)' THEN '91100000-0000-0000-0000-0000000000f1'
        WHEN a.name ~ 'entry' THEN '91100000-0000-0000-0000-00000000ee01'
        ELSE '91100000-0000-0000-0000-0000000000d1' END) || '::uuid'
      WHEN a.typ = 'date'::regtype THEN CASE WHEN a.name ~ 'end' THEN '''2025-03-31''::date' ELSE '''2025-03-01''::date' END
      WHEN a.typ = 'jsonb'::regtype THEN '''[{"category_id":"91100000-0000-0000-0000-00000000ac02","account_id":"91100000-0000-0000-0000-00000000ac02","amount":20,"debit":40},{"category_id":"91100000-0000-0000-0000-00000000ac04","account_id":"91100000-0000-0000-0000-00000000ac01","amount":20,"credit":40}]''::jsonb'
      WHEN a.typ = 'boolean'::regtype THEN 'true'
      WHEN a.name = 'p_item_type' THEN '''asset'''
      WHEN a.typ = 'text'::regtype THEN '''test'''
      WHEN a.typ = 'numeric'::regtype THEN '40'
      WHEN a.typ = 'integer'::regtype THEN '1'
      ELSE 'NULL::' || format_type(a.typ, NULL) END), ', ' ORDER BY a.i))
  FROM pg_proc p
  CROSS JOIN LATERAL unnest(p.proargnames[1:p.pronargs], p.proargtypes::oid[]) WITH ORDINALITY a(name, typ, i)
  WHERE p.oid = p_oid AND a.i <= p.pronargs - p.pronargdefaults
  GROUP BY p.oid $$;

INSERT INTO journal_entries (id, restaurant_id, entry_number, entry_date, description, reference_type, total_debit, total_credit) VALUES
  ('91100000-0000-0000-0000-00000000ee01', '91100000-0000-0000-0000-0000000000a1', 'JE-TAX-ACCESS-1', '2025-03-05', 'Test entry', 'test', 5, 5);
INSERT INTO journal_entry_lines (journal_entry_id, account_id, debit_amount, credit_amount) VALUES
  ('91100000-0000-0000-0000-00000000ee01', '91100000-0000-0000-0000-00000000ac02', 5, 0),
  ('91100000-0000-0000-0000-00000000ee01', '91100000-0000-0000-0000-00000000ac01', 0, 5);

SELECT cmp_ok((SELECT count(*) FROM ledger_writers)::int, '>=', 5, 'the search finds the functions that write the books');
-- One call, then a rollback, so that a call cannot change the data of the next one.
CREATE FUNCTION pg_temp.probe(p_oid oid, OUT result text, OUT added bigint) LANGUAGE plpgsql AS $$
DECLARE v_before bigint := pg_temp.ledger_size();
BEGIN
  BEGIN
    result := pg_temp.try(2, pg_temp.call_sql(p_oid));
    added := pg_temp.ledger_size() - v_before;
    RAISE EXCEPTION USING ERRCODE = 'PT999';
  EXCEPTION WHEN SQLSTATE 'PT999' THEN NULL;
  END;
END $$;
CREATE TEMP TABLE calls AS
  SELECT w.oid::regprocedure::text AS f, p.prosecdef, c.result, c.added
  FROM ledger_writers w JOIN pg_proc p ON p.oid = w.oid CROSS JOIN LATERAL pg_temp.probe(w.oid) c;
-- With the rights of the caller, row level security hides the row. Then any error is a refusal.
SELECT is((SELECT string_agg(f || ' -> ' || result, E'\n' ORDER BY f) FROM calls
           WHERE result !~* '^42501|unauthorized|access denied|permission|not allowed' AND (prosecdef OR result ~ '^ok')),
  NULL, 'each function that writes the books refuses the tax preparer');
CREATE TEMP TABLE size AS SELECT pg_temp.ledger_size() AS n;
SELECT is((SELECT sum(abs(added)) FROM calls)::int, 0, 'the calls of the tax preparer add no ledger row');
SELECT matches(pg_temp.try(3, $$SELECT categorize_bank_transaction(p_transaction_id => '91100000-0000-0000-0000-0000000000d1',
    p_category_id => '91100000-0000-0000-0000-00000000ac02')$$), '^ok', 'the same call works for the accountant');
SELECT cmp_ok(pg_temp.ledger_size(), '>', (SELECT n FROM size), 'and it adds ledger rows');

-- The kernel itself, and direct SQL
SELECT matches(pg_temp.try(2, $$SELECT post_journal_entry('91100000-0000-0000-0000-0000000000a1','2025-03-05','x','[]','test')$$), '^42501', 'the tax preparer cannot call the kernel');
SELECT pg_temp.act_as(2);
SELECT throws_ok($$SELECT ledger_assert_access('91100000-0000-0000-0000-0000000000a1')$$, '42501', NULL, 'the kernel check refuses the tax preparer in a wrapper');
SELECT matches(pg_temp.try(2, $$INSERT INTO journal_entries (restaurant_id, entry_number, entry_date, description, reference_type, total_debit, total_credit)
  VALUES ('91100000-0000-0000-0000-0000000000a1','X','2025-03-05','x','test',1,1)$$), '^42501', 'the tax preparer cannot insert an entry');
SELECT matches(pg_temp.try(2, $$INSERT INTO journal_entry_lines (journal_entry_id, account_id, debit_amount, credit_amount)
  VALUES ('91100000-0000-0000-0000-00000000ee01','91100000-0000-0000-0000-00000000ac02',1,0)$$), '^42501', 'the tax preparer cannot insert a line');
-- A table can refuse with an error or with no row.
SELECT matches(pg_temp.try(2, format('UPDATE %I SET %I = %I WHERE restaurant_id = ''91100000-0000-0000-0000-0000000000a1''', t, 'restaurant_id', 'restaurant_id')),
  '^(ok 0|42501)', 'the tax preparer cannot change ' || t)
FROM unnest(ARRAY['journal_entries','chart_of_accounts','bank_transactions','connected_banks','pending_outflows','assets','tax_line_map']) t;
SELECT matches(pg_temp.try(2, $$DELETE FROM journal_entries WHERE restaurant_id = '91100000-0000-0000-0000-0000000000a1'$$), '^(ok 0|42501)', 'the tax preparer cannot delete an entry');

-- The functions that write the sales: the transactions right or the POS Sales page, not the statements alone.
INSERT INTO auth.users (id, email) VALUES ('91100000-0000-0000-0000-000000000006', 'tax-chef@example.com');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES ('91100000-0000-0000-0000-000000000006', '91100000-0000-0000-0000-0000000000a1', 'chef')
  ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;
CREATE TEMP TABLE writer_list AS
SELECT p.oid FROM pg_proc p
WHERE p.pronamespace = 'public'::regnamespace AND has_function_privilege('authenticated', p.oid, 'EXECUTE') AND p.prorettype <> 'trigger'::regtype
  AND (p.proname ~ '^sync_.*_to_unified_sales$' OR p.proname IN ('aggregate_unified_sales_to_daily', 'revel_sync_financial_breakdown'));
CREATE TEMP TABLE sales_writers AS
SELECT p.oid::regprocedure::text AS f, u.n, pg_temp.try(u.n, pg_temp.call_sql(p.oid)) AS result
FROM writer_list p CROSS JOIN unnest(ARRAY[2, 3, 5, 6]) u(n);
SELECT cmp_ok((SELECT count(DISTINCT f) FROM sales_writers)::int, '>=', 12, 'the search finds the functions that write the sales');
SELECT is((SELECT string_agg(f || ' ' || result, ', ') FROM sales_writers WHERE n IN (2, 5) AND result !~ '^42501'), NULL, 'they refuse the tax preparer and the staff');
SELECT is((SELECT string_agg(f || ' ' || result, ', ') FROM sales_writers WHERE n IN (3, 6) AND result !~ '^(ok|P0001 .*no active focus_connections row)'), NULL, 'they work for the accountant and the chef');

-- What the tax preparer reads and changes
SELECT matches(pg_temp.try(2, $$SELECT id FROM journal_entries WHERE id = '91100000-0000-0000-0000-00000000ee01'$$), '^ok 1', 'the tax preparer reads the ledger');
SELECT log_ledger_event('91100000-0000-0000-0000-0000000000a1', 'test', 'test', NULL);
SELECT matches(pg_temp.try(2, $$SELECT id FROM ledger_history WHERE event_type = 'test' AND restaurant_id = '91100000-0000-0000-0000-0000000000a1'$$), '^ok 1', 'the tax preparer reads the history');
SELECT matches(pg_temp.try(4, $$SELECT id FROM ledger_history WHERE restaurant_id = '91100000-0000-0000-0000-0000000000a1'$$), '^ok 0', 'a tax preparer of a different restaurant reads no history');
SELECT matches(pg_temp.try(2, $$SELECT set_tax_line('91100000-0000-0000-0000-0000000000a1','91100000-0000-0000-0000-00000000ac02','Line 26')$$), '^ok 1', 'the tax preparer sets a tax line');
SELECT matches(pg_temp.try(2, $$SELECT * FROM tax_line_map$$), '^ok 1', 'the tax preparer reads the tax lines');
SELECT matches(pg_temp.try(5, $$SELECT set_tax_line('91100000-0000-0000-0000-0000000000a1','91100000-0000-0000-0000-00000000ac02','Line 1')$$), '^42501', 'a staff member cannot set a tax line');
SELECT matches(pg_temp.try(4, $$SELECT set_tax_line('91100000-0000-0000-0000-0000000000a1','91100000-0000-0000-0000-00000000ac02','Line 1')$$), '^42501', 'a tax preparer of a different restaurant cannot set a tax line');
SELECT matches(pg_temp.try(2, $$INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES ('91100000-0000-0000-0000-000000000002','91100000-0000-0000-0000-0000000000b1','owner')$$), '^42501', 'the tax preparer cannot give access');

SELECT * FROM finish();
ROLLBACK;
