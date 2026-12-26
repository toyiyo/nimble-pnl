-- ============================================================================
-- create_expense_from_receipt.test.sql
--
-- pgTAP coverage for the receipt-to-expense link. See
-- docs/superpowers/specs/2026-12-11-receipt-to-expense-design.md.
--
-- The tests check:
-- - the column receipt_imports.pending_outflow_id and its FK (ON DELETE SET NULL),
-- - the same-restaurant trigger on that column,
-- - the trigger that stops a move of a linked outflow to another restaurant,
-- - the RPC public.create_expense_from_receipt and its grants.
--
-- The RPC is SECURITY INVOKER. Run it as the real `authenticated` role with
-- JWT claims so that RLS applies. The `postgres` role bypasses RLS.
--
-- All fixture data is fictional and exists only in this transaction.
-- ============================================================================
BEGIN;

SELECT plan(35);

-- ----------------------------------------------------------------------------
-- Fixtures. The ids use the prefix `f5100000-` so that they do not collide
-- with ids in other test files.
--
--   restaurant A (...a1), restaurant B (...b1)
--   OWNER_A (...01): owner of restaurant A
--   OWNER_B (...02): owner of restaurant B
--   OPS_A   (...03): operations_manager of restaurant A
--   CHEF_A  (...04): chef of restaurant A
--   CAT_A   (...c1): chart of accounts row of restaurant A
--   CAT_B   (...c2): chart of accounts row of restaurant B
--   R1..R6  (...d1..d6): receipts of restaurant A
--   RB      (...e1): receipt of restaurant B
--   OUT_B   (...f1): pending outflow of restaurant B
-- ----------------------------------------------------------------------------
INSERT INTO auth.users (id, email) VALUES
  ('f5100000-0000-0000-0000-000000000001', 'rcpt-exp-owner-a@example.test'),
  ('f5100000-0000-0000-0000-000000000002', 'rcpt-exp-owner-b@example.test'),
  ('f5100000-0000-0000-0000-000000000003', 'rcpt-exp-ops-a@example.test'),
  ('f5100000-0000-0000-0000-000000000004', 'rcpt-exp-chef-a@example.test')
ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email;

INSERT INTO public.restaurants (id, name) VALUES
  ('f5100000-0000-0000-0000-0000000000a1', 'Receipt Expense Test Restaurant A'),
  ('f5100000-0000-0000-0000-0000000000b1', 'Receipt Expense Test Restaurant B')
ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name;

INSERT INTO public.user_restaurants (user_id, restaurant_id, role) VALUES
  ('f5100000-0000-0000-0000-000000000001', 'f5100000-0000-0000-0000-0000000000a1', 'owner'),
  ('f5100000-0000-0000-0000-000000000002', 'f5100000-0000-0000-0000-0000000000b1', 'owner'),
  ('f5100000-0000-0000-0000-000000000003', 'f5100000-0000-0000-0000-0000000000a1', 'operations_manager'),
  ('f5100000-0000-0000-0000-000000000004', 'f5100000-0000-0000-0000-0000000000a1', 'chef')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;

INSERT INTO public.chart_of_accounts
  (id, restaurant_id, account_code, account_name, account_type, normal_balance)
VALUES
  ('f5100000-0000-0000-0000-0000000000c1', 'f5100000-0000-0000-0000-0000000000a1',
   '5100', 'Receipt Expense Food Cost A', 'cogs', 'debit'),
  ('f5100000-0000-0000-0000-0000000000c2', 'f5100000-0000-0000-0000-0000000000b1',
   '5100', 'Receipt Expense Food Cost B', 'cogs', 'debit')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.receipt_imports (id, restaurant_id, status, vendor_name, total_amount) VALUES
  ('f5100000-0000-0000-0000-0000000000d1', 'f5100000-0000-0000-0000-0000000000a1', 'imported', 'Sysco', 123.46),
  ('f5100000-0000-0000-0000-0000000000d2', 'f5100000-0000-0000-0000-0000000000a1', 'imported', 'Sysco', 10.00),
  ('f5100000-0000-0000-0000-0000000000d3', 'f5100000-0000-0000-0000-0000000000a1', 'imported', 'Sysco', 10.00),
  ('f5100000-0000-0000-0000-0000000000d4', 'f5100000-0000-0000-0000-0000000000a1', 'imported', 'Sysco', 10.00),
  ('f5100000-0000-0000-0000-0000000000d5', 'f5100000-0000-0000-0000-0000000000a1', 'imported', 'Sysco', 10.00),
  ('f5100000-0000-0000-0000-0000000000e1', 'f5100000-0000-0000-0000-0000000000b1', 'imported', 'Sysco', 10.00);

INSERT INTO public.pending_outflows
  (id, restaurant_id, vendor_name, payment_method, amount, issue_date)
VALUES
  ('f5100000-0000-0000-0000-0000000000f1', 'f5100000-0000-0000-0000-0000000000b1',
   'Vendor B', 'other', 50.00, DATE '2026-12-01');

-- ============================================================================
-- 1-4. Schema and grants.
-- ============================================================================
SELECT has_column('public', 'receipt_imports', 'pending_outflow_id',
  'receipt_imports.pending_outflow_id exists');

SELECT has_function('public', 'create_expense_from_receipt',
  ARRAY['uuid', 'text', 'numeric', 'date', 'uuid', 'text', 'text'],
  'create_expense_from_receipt exists');

SELECT ok(
  NOT has_function_privilege('anon',
    'public.create_expense_from_receipt(uuid, text, numeric, date, uuid, text, text)',
    'execute'),
  'anon cannot execute create_expense_from_receipt'
);

SELECT ok(
  has_function_privilege('authenticated',
    'public.create_expense_from_receipt(uuid, text, numeric, date, uuid, text, text)',
    'execute'),
  'authenticated can execute create_expense_from_receipt'
);

-- ============================================================================
-- 5-10. Owner creates one expense. The RPC trims the vendor, rounds the
-- amount, stores NULL for a blank reference, and links the receipt.
-- ============================================================================
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claims = '{"sub":"f5100000-0000-0000-0000-000000000001","role":"authenticated"}';

SELECT isnt(
  public.create_expense_from_receipt(
    'f5100000-0000-0000-0000-0000000000d1', '  Sysco  ', 123.456,
    DATE '2026-12-10', 'f5100000-0000-0000-0000-0000000000c1', 'other', '   '),
  NULL,
  'owner creates an expense from a receipt'
);

SELECT is(
  (SELECT count(*)::int FROM public.pending_outflows
    WHERE restaurant_id = 'f5100000-0000-0000-0000-0000000000a1'),
  1,
  'one expense exists for restaurant A'
);

SELECT is(
  (SELECT vendor_name FROM public.pending_outflows
    WHERE restaurant_id = 'f5100000-0000-0000-0000-0000000000a1'),
  'Sysco',
  'the vendor name is trimmed'
);

SELECT is(
  (SELECT amount FROM public.pending_outflows
    WHERE restaurant_id = 'f5100000-0000-0000-0000-0000000000a1'),
  123.46::numeric,
  'the amount is rounded to 2 decimals'
);

SELECT ok(
  (SELECT reference_number IS NULL FROM public.pending_outflows
    WHERE restaurant_id = 'f5100000-0000-0000-0000-0000000000a1'),
  'a blank reference number is stored as NULL'
);

SELECT is(
  (SELECT pending_outflow_id FROM public.receipt_imports
    WHERE id = 'f5100000-0000-0000-0000-0000000000d1'),
  (SELECT id FROM public.pending_outflows
    WHERE restaurant_id = 'f5100000-0000-0000-0000-0000000000a1'),
  'the receipt links to the new expense'
);

-- ============================================================================
-- 11-12. A second call raises 23505 and adds no expense.
-- ============================================================================
SELECT throws_ok(
  $$ SELECT public.create_expense_from_receipt(
       'f5100000-0000-0000-0000-0000000000d1', 'Sysco', 10,
       DATE '2026-12-10', NULL, 'other', NULL) $$,
  '23505',
  'receipt already has an expense',
  'a second expense for the same receipt raises 23505'
);

SELECT is(
  (SELECT count(*)::int FROM public.pending_outflows
    WHERE restaurant_id = 'f5100000-0000-0000-0000-0000000000a1'),
  1,
  'still one expense after the second call'
);

-- ============================================================================
-- 13-15. After a void, a new expense for the same receipt works.
-- ============================================================================
UPDATE public.pending_outflows SET status = 'voided'
 WHERE restaurant_id = 'f5100000-0000-0000-0000-0000000000a1';

SELECT lives_ok(
  $$ SELECT public.create_expense_from_receipt(
       'f5100000-0000-0000-0000-0000000000d1', 'Sysco', 20,
       DATE '2026-12-10', NULL, 'check', 'INV-1') $$,
  'a new expense after a void works'
);

SELECT is(
  (SELECT po.status FROM public.receipt_imports ri
     JOIN public.pending_outflows po ON po.id = ri.pending_outflow_id
    WHERE ri.id = 'f5100000-0000-0000-0000-0000000000d1'),
  'pending',
  'the receipt links to the new open expense'
);

SELECT is(
  (SELECT po.reference_number FROM public.receipt_imports ri
     JOIN public.pending_outflows po ON po.id = ri.pending_outflow_id
    WHERE ri.id = 'f5100000-0000-0000-0000-0000000000d1'),
  'INV-1',
  'the reference number is stored'
);

-- ============================================================================
-- 16. A delete of the expense sets the link to NULL.
-- ============================================================================
DELETE FROM public.pending_outflows
 WHERE id = (SELECT pending_outflow_id FROM public.receipt_imports
              WHERE id = 'f5100000-0000-0000-0000-0000000000d1');

SELECT ok(
  (SELECT pending_outflow_id IS NULL FROM public.receipt_imports
    WHERE id = 'f5100000-0000-0000-0000-0000000000d1'),
  'a delete of the expense sets the link to NULL'
);

-- ============================================================================
-- 17-20. Owner: other restaurant, other category, bad payment method.
-- ============================================================================
SELECT throws_ok(
  $$ SELECT public.create_expense_from_receipt(
       'f5100000-0000-0000-0000-0000000000e1', 'Sysco', 10,
       DATE '2026-12-10', NULL, 'other', NULL) $$,
  'P0002',
  'receipt not found',
  'a receipt of another restaurant raises P0002'
);

SELECT throws_ok(
  $$ SELECT public.create_expense_from_receipt(
       'f5100000-0000-0000-0000-0000000000d3', 'Sysco', 10,
       DATE '2026-12-10', 'f5100000-0000-0000-0000-0000000000c2', 'other', NULL) $$,
  '23503',
  NULL,
  'a category of another restaurant raises 23503'
);

SELECT ok(
  (SELECT pending_outflow_id IS NULL FROM public.receipt_imports
    WHERE id = 'f5100000-0000-0000-0000-0000000000d3'),
  'no link after the category error'
);

SELECT throws_ok(
  $$ SELECT public.create_expense_from_receipt(
       'f5100000-0000-0000-0000-0000000000d4', 'Sysco', 10,
       DATE '2026-12-10', NULL, 'card', NULL) $$,
  '23514',
  NULL,
  'an invalid payment method raises 23514'
);

-- ============================================================================
-- 21-25. Input checks raise 22023.
-- ============================================================================
SELECT throws_ok(
  $$ SELECT public.create_expense_from_receipt(
       'f5100000-0000-0000-0000-0000000000d5', '   ', 10,
       DATE '2026-12-10', NULL, 'other', NULL) $$,
  '22023',
  NULL,
  'a blank vendor raises 22023'
);

SELECT throws_ok(
  $$ SELECT public.create_expense_from_receipt(
       'f5100000-0000-0000-0000-0000000000d5', NULL, 10,
       DATE '2026-12-10', NULL, 'other', NULL) $$,
  '22023',
  NULL,
  'a NULL vendor raises 22023'
);

SELECT throws_ok(
  $$ SELECT public.create_expense_from_receipt(
       'f5100000-0000-0000-0000-0000000000d5', 'Sysco', 10,
       NULL, NULL, 'other', NULL) $$,
  '22023',
  NULL,
  'a NULL date raises 22023'
);

SELECT throws_ok(
  $$ SELECT public.create_expense_from_receipt(
       'f5100000-0000-0000-0000-0000000000d5', 'Sysco', 0,
       DATE '2026-12-10', NULL, 'other', NULL) $$,
  '22023',
  NULL,
  'an amount of 0 raises 22023'
);

SELECT throws_ok(
  $$ SELECT public.create_expense_from_receipt(
       'f5100000-0000-0000-0000-0000000000d5', 'Sysco', 0.001,
       DATE '2026-12-10', NULL, 'other', NULL) $$,
  '22023',
  NULL,
  'an amount of 0.001 raises 22023'
);

SELECT throws_ok(
  $$ SELECT public.create_expense_from_receipt(
       'f5100000-0000-0000-0000-0000000000d5', 'Sysco', 'NaN'::numeric,
       DATE '2026-12-10', NULL, 'other', NULL) $$,
  '22023',
  NULL,
  'an amount of NaN raises 22023'
);

SELECT throws_ok(
  $$ SELECT public.create_expense_from_receipt(
       'f5100000-0000-0000-0000-0000000000d5', 'Sysco', 'Infinity'::numeric,
       DATE '2026-12-10', NULL, 'other', NULL) $$,
  '22023',
  NULL,
  'an amount of Infinity raises 22023'
);

-- ============================================================================
-- 26. A direct UPDATE of the link to an outflow of another restaurant
-- raises 23503.
-- ============================================================================
SELECT throws_ok(
  $$ UPDATE public.receipt_imports
        SET pending_outflow_id = 'f5100000-0000-0000-0000-0000000000f1'
      WHERE id = 'f5100000-0000-0000-0000-0000000000d5' $$,
  '23503',
  NULL,
  'a link to an outflow of another restaurant raises 23503'
);

-- ============================================================================
-- 27-28. operations_manager: the INSERT on pending_outflows raises 42501.
-- ============================================================================
SET LOCAL request.jwt.claims = '{"sub":"f5100000-0000-0000-0000-000000000003","role":"authenticated"}';

SELECT throws_ok(
  $$ SELECT public.create_expense_from_receipt(
       'f5100000-0000-0000-0000-0000000000d2', 'Sysco', 10,
       DATE '2026-12-10', NULL, 'other', NULL) $$,
  '42501',
  NULL,
  'operations_manager raises 42501 on the expense insert'
);

SELECT ok(
  (SELECT pending_outflow_id IS NULL FROM public.receipt_imports
    WHERE id = 'f5100000-0000-0000-0000-0000000000d2'),
  'the link stays NULL after the operations_manager error'
);

-- ============================================================================
-- 29. Chef: no access to receipts, so the receipt is not found.
-- ============================================================================
SET LOCAL request.jwt.claims = '{"sub":"f5100000-0000-0000-0000-000000000004","role":"authenticated"}';

SELECT throws_ok(
  $$ SELECT public.create_expense_from_receipt(
       'f5100000-0000-0000-0000-0000000000d2', 'Sysco', 10,
       DATE '2026-12-10', NULL, 'other', NULL) $$,
  'P0002',
  'receipt not found',
  'chef raises P0002 receipt not found'
);

RESET ROLE;

-- ============================================================================
-- 30-31. The partial unique index and the FK delete rule.
-- ============================================================================
SELECT ok(
  EXISTS (
    SELECT 1 FROM pg_index i
      JOIN pg_class c ON c.oid = i.indexrelid
     WHERE i.indrelid = 'public.receipt_imports'::regclass
       AND i.indisunique
       AND i.indpred IS NOT NULL
       AND pg_get_indexdef(i.indexrelid) LIKE '%(pending_outflow_id)%'
  ),
  'a partial unique index exists on receipt_imports(pending_outflow_id)'
);

SELECT is(
  (SELECT confdeltype::text FROM pg_constraint
    WHERE conrelid = 'public.receipt_imports'::regclass
      AND contype = 'f'
      AND confrelid = 'public.pending_outflows'::regclass),
  'n',
  'the FK to pending_outflows is ON DELETE SET NULL'
);

-- ============================================================================
-- A move of a linked outflow to another restaurant raises 23503. Run as
-- postgres: RLS would stop the move before the trigger runs.
-- ============================================================================
INSERT INTO public.pending_outflows
  (id, restaurant_id, vendor_name, payment_method, amount, issue_date)
VALUES
  ('f5100000-0000-0000-0000-0000000000f2', 'f5100000-0000-0000-0000-0000000000a1',
   'Vendor A', 'other', 30.00, DATE '2026-12-01');

UPDATE public.receipt_imports
   SET pending_outflow_id = 'f5100000-0000-0000-0000-0000000000f2'
 WHERE id = 'f5100000-0000-0000-0000-0000000000d5';

SELECT throws_ok(
  $$ UPDATE public.pending_outflows
        SET restaurant_id = 'f5100000-0000-0000-0000-0000000000b1'
      WHERE id = 'f5100000-0000-0000-0000-0000000000f2' $$,
  '23503',
  NULL,
  'a move of a linked outflow to another restaurant raises 23503'
);

SELECT lives_ok(
  $$ UPDATE public.pending_outflows
        SET restaurant_id = 'f5100000-0000-0000-0000-0000000000a1'
      WHERE id = 'f5100000-0000-0000-0000-0000000000f1' $$,
  'a move of an outflow that no receipt links works'
);

SELECT * FROM finish();
ROLLBACK;
