-- Who can change the statement section of an account. Invented data only.
BEGIN;
SELECT plan(9);
SET LOCAL role TO postgres;
INSERT INTO auth.users (id, email) SELECT ('89300000-0000-0000-0000-00000000000' || n)::uuid, 'section-' || n || '@example.com' FROM generate_series(1, 5) n;
INSERT INTO restaurants (id, name) VALUES ('89300000-0000-0000-0000-0000000000a1', 'Section Test A'), ('89300000-0000-0000-0000-0000000000b1', 'Section Test B');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ('89300000-0000-0000-0000-000000000001', '89300000-0000-0000-0000-0000000000a1', 'owner'),
  ('89300000-0000-0000-0000-000000000002', '89300000-0000-0000-0000-0000000000a1', 'collaborator_accountant'),
  ('89300000-0000-0000-0000-000000000003', '89300000-0000-0000-0000-0000000000a1', 'manager'),
  ('89300000-0000-0000-0000-000000000004', '89300000-0000-0000-0000-0000000000a1', 'staff'),
  ('89300000-0000-0000-0000-000000000005', '89300000-0000-0000-0000-0000000000b1', 'owner')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('89300000-0000-0000-0000-00000000ac01', '89300000-0000-0000-0000-0000000000a1', '6901', 'Test Rent', 'expense', 'rent', 'debit');

-- Each update runs as a signed-in client, so row level security applies.
CREATE FUNCTION pg_temp.try(n int, section text) RETURNS int LANGUAGE plpgsql AS $$
DECLARE v int;
BEGIN
  PERFORM set_config('request.jwt.claims', json_build_object('sub', '89300000-0000-0000-0000-00000000000' || n, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;
  UPDATE chart_of_accounts SET report_section = section WHERE id = '89300000-0000-0000-0000-00000000ac01';
  GET DIAGNOSTICS v = ROW_COUNT;
  RESET ROLE;
  RETURN v;
END $$;
CREATE FUNCTION pg_temp.section() RETURNS text LANGUAGE sql AS $$
  SELECT section FROM get_income_statement_accounts('89300000-0000-0000-0000-0000000000a1') WHERE account_id = '89300000-0000-0000-0000-00000000ac01' $$;

SELECT is(pg_temp.section(), 'non_controllable', 'with no choice, the account type decides');
SELECT is(pg_temp.try(1, 'controllable'), 1, 'an owner changes the section');
SELECT is(pg_temp.section(), 'controllable', 'the income statement uses the choice');
SELECT is(pg_temp.try(2, NULL), 1, 'an accountant changes it back to automatic');
SELECT is(pg_temp.section(), 'non_controllable', 'automatic uses the account type again');
SELECT is(pg_temp.try(3, 'other'), 0, 'a manager has no edit:chart_of_accounts, so nothing changes');
SELECT is(pg_temp.try(4, 'other'), 0, 'a staff member changes nothing');
SELECT is(pg_temp.try(5, 'other'), 0, 'a user of a different restaurant changes nothing');
SELECT throws_ok($$UPDATE chart_of_accounts SET report_section = 'assets' WHERE id = '89300000-0000-0000-0000-00000000ac01'$$, '23514', NULL, 'an unknown section is refused');
SELECT * FROM finish();
ROLLBACK;
