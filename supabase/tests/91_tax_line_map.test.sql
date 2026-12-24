-- The tax line map. Criteria 8 and 9 of docs/accounting/packages/11-tax-package.md.
BEGIN;
SELECT plan(15);
SET LOCAL role TO postgres;
INSERT INTO auth.users (id, email) VALUES
  ('91200000-0000-0000-0000-000000000001', 'map-preparer@example.com');
INSERT INTO restaurants (id, name) VALUES
  ('91200000-0000-0000-0000-0000000000a1', 'Tax Map A'), ('91200000-0000-0000-0000-0000000000b1', 'Tax Map B');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ('91200000-0000-0000-0000-000000000001', '91200000-0000-0000-0000-0000000000a1', 'collaborator_tax_preparer')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('91200000-0000-0000-0000-00000000ac01', '91200000-0000-0000-0000-0000000000a1', '6000', 'Supplies', 'expense', 'operating_expenses', 'debit'),
  ('91200000-0000-0000-0000-00000000bc01', '91200000-0000-0000-0000-0000000000b1', '6000', 'Supplies', 'expense', 'operating_expenses', 'debit')
ON CONFLICT (restaurant_id, account_code) DO NOTHING;
CREATE FUNCTION pg_temp.events() RETURNS bigint LANGUAGE sql AS $$
  SELECT count(*) FROM ledger_history WHERE restaurant_id = '91200000-0000-0000-0000-0000000000a1' AND event_type = 'tax_line_changed' $$;

SELECT is((SELECT count(*) FROM tax_line_map WHERE restaurant_id = '91200000-0000-0000-0000-0000000000a1')::int, 0, 'the app gives no line by itself');
SELECT set_config('request.jwt.claims', '{"sub":"91200000-0000-0000-0000-000000000001","role":"authenticated"}', true);
SELECT lives_ok($$SELECT set_tax_line('91200000-0000-0000-0000-0000000000a1','91200000-0000-0000-0000-00000000ac01','  Line 26 ', 'Form 1120-S', 'See statement 1')$$, 'set a line');
SELECT is((SELECT tax_line || '|' || tax_form || '|' || note FROM tax_line_map WHERE account_id = '91200000-0000-0000-0000-00000000ac01'), 'Line 26|Form 1120-S|See statement 1', 'the map has the text without the outer spaces');
SELECT is((SELECT updated_by FROM tax_line_map WHERE account_id = '91200000-0000-0000-0000-00000000ac01'), '91200000-0000-0000-0000-000000000001'::uuid, 'the map has the user');
SELECT is(pg_temp.events(), 1::bigint, 'the first value is in the history');
SELECT set_tax_line('91200000-0000-0000-0000-0000000000a1','91200000-0000-0000-0000-00000000ac01','Line 26', 'Form 1120-S', 'See statement 1');
SELECT is(pg_temp.events(), 1::bigint, 'the same value adds no history');
SELECT set_tax_line('91200000-0000-0000-0000-0000000000a1','91200000-0000-0000-0000-00000000ac01','Line 20', 'Form 1120-S');
SELECT is((SELECT (old_values->>'tax_line') || '>' || (new_values->>'tax_line') FROM ledger_history
  WHERE event_type = 'tax_line_changed' AND entity_id = '91200000-0000-0000-0000-00000000ac01' ORDER BY id DESC LIMIT 1), 'Line 26>Line 20', 'the history has the old and the new line');
SELECT set_tax_line('91200000-0000-0000-0000-0000000000a1','91200000-0000-0000-0000-00000000ac01', NULL, NULL, 'New note');
SELECT is((SELECT tax_line || '|' || tax_form || '|' || note FROM tax_line_map WHERE account_id = '91200000-0000-0000-0000-00000000ac01'), 'Line 20|Form 1120-S|New note', 'NULL keeps the value, so two users can change two fields');
SELECT set_tax_line('91200000-0000-0000-0000-0000000000a1','91200000-0000-0000-0000-00000000ac01','');
SELECT is((SELECT count(*) FROM tax_line_map WHERE account_id = '91200000-0000-0000-0000-00000000ac01')::int, 0, 'an empty line deletes the mapping');
SELECT is(pg_temp.events(), 4::bigint, 'the delete is in the history');
SELECT throws_ok($$SELECT set_tax_line('91200000-0000-0000-0000-0000000000a1','91200000-0000-0000-0000-00000000bc01','Line 1')$$, 'LG004', NULL, 'an account of a different restaurant is refused');
SELECT throws_ok($$SELECT set_tax_line('91200000-0000-0000-0000-0000000000b1','91200000-0000-0000-0000-00000000bc01','Line 1')$$, '42501', NULL, 'a different restaurant is refused');
SELECT throws_ok($$SELECT set_tax_line('91200000-0000-0000-0000-0000000000a1','91200000-0000-0000-0000-00000000ac01',repeat('x', 201))$$, '22001', NULL, 'a line of more than 200 characters is refused');
SELECT ok(NOT has_function_privilege('anon', 'set_tax_line(uuid,uuid,text,text,text)', 'EXECUTE'), 'an anonymous caller cannot call set_tax_line');
SELECT ok(NOT has_table_privilege('anon', 'tax_line_map', 'SELECT') AND NOT has_table_privilege('authenticated', 'tax_line_map', 'INSERT'), 'set_tax_line is the only write path');
SELECT * FROM finish();
ROLLBACK;
