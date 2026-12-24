-- Tests the tenancy guard on get_monthly_sales_metrics.
-- Migration 20261224120000 runs the function as SECURITY DEFINER, because the
-- unified_sales RLS subplan ran one time per sales row and hit the statement
-- timeout. RLS does not apply in the body, so the explicit guard and the
-- explicit restaurant_id filters give the tenant isolation. These tests confirm:
--   1. A member can call the function.
--   2. The totals hold no row from another restaurant.
--   3. An account of another restaurant does not classify a sale.
--   4. A non-member gets an access-denied error (SQLSTATE P0001).
--   5. The function runs as SECURITY DEFINER (prosecdef = true).
--   6. The anon role cannot EXECUTE the function.
--   7. The function owner bypasses RLS. If not, the timeout comes back.
--   8. The search_path is empty.
--   9. PUBLIC has no EXECUTE.
--  10. authenticated has EXECUTE.
--  11. A staff member gets the same totals as the owner.
--
-- Tests 1 to 4 run as the real caller role, authenticated, with RLS on.
-- The local postgres role has BYPASSRLS, so the fixtures below insert while
-- RLS stays enabled.

BEGIN;
SELECT plan(11);

-- Fixtures insert as the session role (postgres, BYPASSRLS). RLS stays on.
-- A member and a non-member.
INSERT INTO auth.users (id, email) VALUES
  ('00000000-0000-0000-0000-000000000230'::uuid, 'metrics-member@example.com'),
  ('00000000-0000-0000-0000-000000000231'::uuid, 'metrics-nonmember@example.com')
ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email;

INSERT INTO restaurants (id, name) VALUES
  ('00000000-0000-0000-0000-000000000232'::uuid, 'Tenancy Guard Test')
ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name;

-- Only user ...230 belongs to restaurant ...232.
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ('00000000-0000-0000-0000-000000000230'::uuid,
   '00000000-0000-0000-0000-000000000232'::uuid, 'owner')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;

-- Restaurant ...233 is a different tenant. Its $999 sale must stay out of the
-- totals of ...232. Its liability account must not classify the $40 sale of
-- ...232, which points at it by mistake.
INSERT INTO restaurants (id, name) VALUES
  ('00000000-0000-0000-0000-000000000233'::uuid, 'Tenancy Guard Other')
ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name;

INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('00000000-0000-0000-0000-000000000611', '00000000-0000-0000-0000-000000000233',
   '2200', 'Sales Tax Payable', 'liability', 'other_current_liabilities', 'credit');

INSERT INTO unified_sales (
  restaurant_id, pos_system, external_order_id, external_item_id, item_name,
  quantity, unit_price, total_price, sale_date, item_type, is_categorized, category_id
) VALUES
  ('00000000-0000-0000-0000-000000000232', 'test', 'ord-t-1', 'item-t-1', 'Burger',
   1, 60, 60, '2026-04-15', 'sale', false, NULL),
  ('00000000-0000-0000-0000-000000000232', 'test', 'ord-t-2', 'item-t-2', 'Fries',
   1, 40, 40, '2026-04-15', 'sale', true, '00000000-0000-0000-0000-000000000611'),
  ('00000000-0000-0000-0000-000000000233', 'test', 'ord-t-3', 'item-t-3', 'Other Burger',
   1, 999, 999, '2026-04-15', 'sale', false, NULL);

-- Test 1: the member can call the function. Run as authenticated with RLS on.
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims = '{"sub":"00000000-0000-0000-0000-000000000230","role":"authenticated"}';
SELECT lives_ok(
  $$ SELECT * FROM get_monthly_sales_metrics(
       '00000000-0000-0000-0000-000000000232'::uuid,
       '2026-04-01'::date, '2026-04-30'::date) $$,
  'A member can call get_monthly_sales_metrics'
);

-- Test 2: only the rows of the restaurant count.
SELECT is(
  (SELECT gross_revenue::numeric(10,2) FROM get_monthly_sales_metrics(
     '00000000-0000-0000-0000-000000000232'::uuid,
     '2026-04-01'::date, '2026-04-30'::date)),
  100.00::numeric,
  'gross_revenue holds only the sales of the restaurant'
);

-- Test 3: the account of another restaurant does not classify the sale.
SELECT is(
  (SELECT sales_tax::numeric(10,2) FROM get_monthly_sales_metrics(
     '00000000-0000-0000-0000-000000000232'::uuid,
     '2026-04-01'::date, '2026-04-30'::date)),
  0.00::numeric,
  'an account of another restaurant does not turn a sale into sales tax'
);

-- Test 4: the non-member gets an access-denied error.
SET LOCAL request.jwt.claims = '{"sub":"00000000-0000-0000-0000-000000000231","role":"authenticated"}';
SELECT throws_ok(
  $$ SELECT * FROM get_monthly_sales_metrics(
       '00000000-0000-0000-0000-000000000232'::uuid,
       '2026-04-01'::date, '2026-04-30'::date) $$,
  'P0001',
  NULL,
  'A non-member cannot call get_monthly_sales_metrics'
);

-- Back to the session role for the catalog checks.
RESET ROLE;
RESET request.jwt.claims;

-- Test 5: the function runs as SECURITY DEFINER, so no RLS subplan runs per row.
SELECT is(
  (SELECT prosecdef FROM pg_proc
   WHERE proname = 'get_monthly_sales_metrics' AND pronargs = 3),
  true,
  'get_monthly_sales_metrics runs as SECURITY DEFINER'
);

-- Test 6: the anon role cannot EXECUTE the function.
SELECT is(
  has_function_privilege(
    'anon',
    'public.get_monthly_sales_metrics(uuid,date,date)',
    'EXECUTE'),
  false,
  'anon cannot EXECUTE get_monthly_sales_metrics'
);

-- Test 7: the owner bypasses RLS.
SELECT ok(
  (SELECT r.rolbypassrls OR r.rolsuper
   FROM pg_proc p JOIN pg_roles r ON r.oid = p.proowner
   WHERE p.oid = 'public.get_monthly_sales_metrics(uuid,date,date)'::regprocedure),
  'the owner of get_monthly_sales_metrics bypasses RLS'
);

-- Test 8: the search_path is empty.
SELECT ok(
  (SELECT 'search_path=""' = ANY (proconfig) FROM pg_proc
   WHERE oid = 'public.get_monthly_sales_metrics(uuid,date,date)'::regprocedure),
  'get_monthly_sales_metrics has an empty search_path'
);

-- Test 9: PUBLIC (grantee 0) has no EXECUTE.
SELECT is(
  (SELECT count(*)::int FROM pg_proc p, aclexplode(p.proacl) a
   WHERE p.oid = 'public.get_monthly_sales_metrics(uuid,date,date)'::regprocedure
     AND a.grantee = 0),
  0,
  'PUBLIC cannot EXECUTE get_monthly_sales_metrics'
);

-- Test 10: authenticated has EXECUTE.
SELECT ok(
  has_function_privilege(
    'authenticated',
    'public.get_monthly_sales_metrics(uuid,date,date)',
    'EXECUTE'),
  'authenticated can EXECUTE get_monthly_sales_metrics'
);

-- Test 11: staff has no view:chart_of_accounts. A $5 liability sale in May must
-- go into sales_tax, not into gross_revenue, for that member also.
INSERT INTO auth.users (id, email) VALUES
  ('00000000-0000-0000-0000-000000000234'::uuid, 'metrics-staff@example.com')
ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email;
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ('00000000-0000-0000-0000-000000000234'::uuid,
   '00000000-0000-0000-0000-000000000232'::uuid, 'staff')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('00000000-0000-0000-0000-000000000612', '00000000-0000-0000-0000-000000000232',
   '2299', 'Sales Tax Payable', 'liability', 'other_current_liabilities', 'credit');
INSERT INTO unified_sales (
  restaurant_id, pos_system, external_order_id, external_item_id, item_name,
  quantity, unit_price, total_price, sale_date, item_type, is_categorized, category_id
) VALUES
  ('00000000-0000-0000-0000-000000000232', 'test', 'ord-t-4', 'item-t-4', 'Burger',
   1, 70, 70, '2026-05-15', 'sale', false, NULL),
  ('00000000-0000-0000-0000-000000000232', 'test', 'ord-t-5', 'item-t-5', 'Tax',
   1, 5, 5, '2026-05-15', 'sale', true, '00000000-0000-0000-0000-000000000612');

SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims = '{"sub":"00000000-0000-0000-0000-000000000234","role":"authenticated"}';
SELECT results_eq(
  $$ SELECT gross_revenue::numeric(10,2), sales_tax::numeric(10,2)
     FROM get_monthly_sales_metrics(
       '00000000-0000-0000-0000-000000000232'::uuid,
       '2026-05-01'::date, '2026-05-31'::date) $$,
  $$ VALUES (70.00::numeric(10,2), 5.00::numeric(10,2)) $$,
  'a staff member gets the liability sale in sales_tax, not in gross_revenue'
);
RESET ROLE;
RESET request.jwt.claims;

SELECT * FROM finish();
ROLLBACK;
