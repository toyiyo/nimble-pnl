BEGIN;
SELECT plan(11);

-- Test 1: Verify get_monthly_sales_metrics function exists
SELECT has_function(
  'public',
  'get_monthly_sales_metrics',
  ARRAY['uuid', 'date', 'date'],
  'get_monthly_sales_metrics function exists'
);

-- Test 2: Verify get_pos_tips_by_date function exists
SELECT has_function(
  'public',
  'get_pos_tips_by_date',
  ARRAY['uuid', 'date', 'date'],
  'get_pos_tips_by_date function exists'
);

-- Test 3: Verify regex matches "Tips Payable" (word boundary)
SELECT ok(
  'tips payable' ~ '(^|[^a-z])(tip|tips|gratuity)([^a-z]|$)',
  'Regex matches "tips payable"'
);

-- Test 4: Verify regex matches "Tip - CREDIT" (word boundary)
SELECT ok(
  'tip - credit' ~ '(^|[^a-z])(tip|tips|gratuity)([^a-z]|$)',
  'Regex matches "tip - credit"'
);

-- Test 5: Verify regex does NOT match "Stipend Liability" (false positive)
SELECT ok(
  NOT ('stipend liability' ~ '(^|[^a-z])(tip|tips|gratuity)([^a-z]|$)'),
  'Regex does NOT match "stipend liability"'
);

-- Test 6: Verify regex does NOT match "overtipped" (embedded "tip" in larger word)
SELECT ok(
  NOT ('overtipped' ~ '(^|[^a-z])(tip|tips|gratuity)([^a-z]|$)'),
  'Regex does NOT match "overtipped"'
);

-- Tests 7-11: get_pos_tips_by_date counts only liability accounts as tip
-- accounts. The account name and subtype alone are not sufficient.
INSERT INTO auth.users (id, email) VALUES
  ('b1000000-0000-0000-0000-000000000001', 'tip-liability-test@example.com');

INSERT INTO restaurants (id, name) VALUES
  ('b0000000-0000-0000-0000-000000000001', 'Tip Liability Test Restaurant');

INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ('b1000000-0000-0000-0000-000000000001', 'b0000000-0000-0000-0000-000000000001', 'owner')
ON CONFLICT (user_id, restaurant_id) DO NOTHING;

-- The expense account has a tip name and no subtype, so only account_type
-- keeps it out.
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('b2000000-0000-0000-0000-000000000001', 'b0000000-0000-0000-0000-000000000001', 'TLT-L', 'Tips Payable',  'liability', 'payroll_liabilities', 'credit'),
  ('b2000000-0000-0000-0000-000000000002', 'b0000000-0000-0000-0000-000000000001', 'TLT-E', 'Tips Expense',  'expense',   NULL,                  'debit');

INSERT INTO unified_sales (id, restaurant_id, pos_system, external_order_id, item_name, quantity, total_price, sale_date, item_type) VALUES
  -- Jan 15: a sale (not a tip) in the expense account
  ('b3000000-0000-0000-0000-000000000001', 'b0000000-0000-0000-0000-000000000001', 'toast', 'tlt-1', 'Sale in expense account', 1, 30.00, '2024-01-15', 'sale'),
  -- Jan 16: a POS tip of $45.00 with a $20.00 split in the expense account
  ('b3000000-0000-0000-0000-000000000002', 'b0000000-0000-0000-0000-000000000001', 'toast', 'tlt-2', 'Tip in expense account', 1, 45.00, '2024-01-16', 'tip'),
  -- Jan 17: a POS tip in the liability account
  ('b3000000-0000-0000-0000-000000000003', 'b0000000-0000-0000-0000-000000000001', 'toast', 'tlt-3', 'Tip in liability account', 1, 60.00, '2024-01-17', 'tip');

INSERT INTO unified_sales_splits (sale_id, category_id, amount) VALUES
  ('b3000000-0000-0000-0000-000000000001', 'b2000000-0000-0000-0000-000000000002', 30.00),
  ('b3000000-0000-0000-0000-000000000002', 'b2000000-0000-0000-0000-000000000002', 20.00),
  ('b3000000-0000-0000-0000-000000000003', 'b2000000-0000-0000-0000-000000000001', 60.00);

SET LOCAL "request.jwt.claims" TO '{"sub": "b1000000-0000-0000-0000-000000000001"}';

-- Test 7: categorized_tips ignores a tip-named account that is not a liability
SELECT is_empty(
  $$ SELECT * FROM get_pos_tips_by_date('b0000000-0000-0000-0000-000000000001', '2024-01-15', '2024-01-15') $$,
  'A split in a tip-named expense account is not a tip'
);

-- Test 8: uncategorized_tips keeps the POS tip. The amounts differ, so $45.00
-- proves that the sale row supplies the total and the $20.00 split does not.
SELECT results_eq(
  $$ SELECT total_amount_cents, transaction_count FROM get_pos_tips_by_date('b0000000-0000-0000-0000-000000000001', '2024-01-16', '2024-01-16') $$,
  $$ VALUES (4500, 1) $$,
  'A POS tip with a split in a tip-named expense account counts one time, from the sale row'
);

-- Test 9: a tip in the liability account counts one time
SELECT results_eq(
  $$ SELECT total_amount_cents, transaction_count FROM get_pos_tips_by_date('b0000000-0000-0000-0000-000000000001', '2024-01-17', '2024-01-17') $$,
  $$ VALUES (6000, 1) $$,
  'A POS tip in the tip liability account counts one time'
);

-- Tests 10-11: the function keeps its rights. PUBLIC also has EXECUTE, so
-- has_function_privilege() cannot show a lost grant. Read the grant itself.
SELECT ok(
  EXISTS (
    SELECT 1
    FROM pg_proc p, aclexplode(p.proacl) a
    WHERE p.oid = 'public.get_pos_tips_by_date(uuid,date,date)'::regprocedure
      AND a.grantee = 'authenticated'::regrole
      AND a.privilege_type = 'EXECUTE'
  ),
  'authenticated has its own EXECUTE grant on get_pos_tips_by_date'
);

SELECT ok(
  NOT (SELECT prosecdef FROM pg_proc WHERE oid = 'public.get_pos_tips_by_date(uuid,date,date)'::regprocedure),
  'get_pos_tips_by_date is SECURITY INVOKER'
);

SELECT * FROM finish();
ROLLBACK;
