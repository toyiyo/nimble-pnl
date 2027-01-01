-- Nobody can write a false approval of a shift trade (RLS).
-- Design: docs/superpowers/specs/2027-01-01-shift-trade-false-approval-design.md
BEGIN;
SELECT plan(16);
SET LOCAL role TO postgres;

INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, created_at, updated_at, confirmation_token, recovery_token, email_change_token_new, email_change)
SELECT ('7b000000-0000-0000-0000-00000000000' || n)::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       'tio-' || n || '@example.com', crypt('pw', gen_salt('bf')), now(), now(), now(), '', '', '', ''
FROM generate_series(1, 2) n;
INSERT INTO restaurants (id, name) VALUES ('7b100000-0000-0000-0000-000000000001', 'TIO');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ('7b000000-0000-0000-0000-000000000001', '7b100000-0000-0000-0000-000000000001', 'owner'),
  ('7b000000-0000-0000-0000-000000000002', '7b100000-0000-0000-0000-000000000001', 'staff')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;
INSERT INTO employees (id, restaurant_id, user_id, name, position, status, is_active) VALUES
  ('7b200000-0000-0000-0000-00000000000a', '7b100000-0000-0000-0000-000000000001', '7b000000-0000-0000-0000-000000000002', 'Ana', 'Server', 'active', true),
  ('7b200000-0000-0000-0000-00000000000b', '7b100000-0000-0000-0000-000000000001', NULL, 'Ben', 'Server', 'active', true);
INSERT INTO shifts (id, restaurant_id, employee_id, start_time, end_time, position)
SELECT ('7b300000-0000-0000-0000-00000000000' || n)::uuid, '7b100000-0000-0000-0000-000000000001', '7b200000-0000-0000-0000-00000000000a',
       now() + n * interval '2 days', now() + n * interval '2 days' + interval '6 hours', 'Server'
FROM generate_series(1, 3) n;

-- Post a trade of Ana's second shift with extra columns.
CREATE FUNCTION pg_temp.post(p_columns text, p_values text) RETURNS text LANGUAGE sql AS $f$
  SELECT format(
    'INSERT INTO shift_trades (restaurant_id, offered_shift_id, offered_by_employee_id, %s) VALUES (%L, %L, %L, %s)',
    p_columns, '7b100000-0000-0000-0000-000000000001', '7b300000-0000-0000-0000-000000000002',
    '7b200000-0000-0000-0000-00000000000a', p_values)
$f$;
GRANT EXECUTE ON FUNCTION pg_temp.post(text, text) TO authenticated;

SELECT ok((SELECT relrowsecurity FROM pg_class WHERE oid = 'public.shift_trades'::regclass), 'RLS is on for shift_trades');

SELECT set_config('request.jwt.claims', '{"sub":"7b000000-0000-0000-0000-000000000002","role":"authenticated"}', true);
SET LOCAL role TO authenticated;

SELECT lives_ok($$
  INSERT INTO shift_trades (id, restaurant_id, offered_shift_id, offered_by_employee_id, target_employee_id, reason)
  VALUES ('7b400000-0000-0000-0000-000000000001', '7b100000-0000-0000-0000-000000000001', '7b300000-0000-0000-0000-000000000001',
          '7b200000-0000-0000-0000-00000000000a', '7b200000-0000-0000-0000-00000000000b', 'Family event')
$$, 'an employee can post an open trade for their own shift');

SELECT throws_ok(pg_temp.post('status', $$'approved'$$), '42501', NULL, 'status approved is refused');
SELECT throws_ok(pg_temp.post('status', $$'pending_approval'$$), '42501', NULL, 'status pending_approval is refused');
SELECT throws_ok(pg_temp.post('status', $$'rejected'$$), '42501', NULL, 'status rejected is refused');
SELECT throws_ok(pg_temp.post('status', $$'cancelled'$$), '42501', NULL, 'status cancelled is refused');
SELECT throws_ok(pg_temp.post('accepted_by_employee_id', $$'7b200000-0000-0000-0000-00000000000b'$$), '42501', NULL, 'an accepter is refused');
SELECT throws_ok(pg_temp.post('reviewed_by', $$'7b000000-0000-0000-0000-000000000001'$$), '42501', NULL, 'a reviewer is refused');
SELECT throws_ok(pg_temp.post('reviewed_at', 'now()'), '42501', NULL, 'a review time is refused');
SELECT throws_ok(pg_temp.post('manager_note', $$'ok'$$), '42501', NULL, 'a manager note is refused');

UPDATE shift_trades SET status = 'approved' WHERE id = '7b400000-0000-0000-0000-000000000001';
SELECT is((SELECT status FROM shift_trades WHERE id = '7b400000-0000-0000-0000-000000000001'), 'open',
  'the employee cannot change the trade to approved after the post');

-- The manager path still works for an employee that is not the manager.
SELECT set_config('request.jwt.claims', '{"sub":"7b000000-0000-0000-0000-000000000001","role":"authenticated"}', true);
SELECT throws_ok(pg_temp.post('status', $$'open'$$), '42501', NULL, 'a user cannot post a trade for another employee directly');
SELECT lives_ok($$
  SELECT create_shift_trade_for_employee(
    p_restaurant_id => '7b100000-0000-0000-0000-000000000001', p_offered_shift_id => '7b300000-0000-0000-0000-000000000003',
    p_offered_by_employee_id => '7b200000-0000-0000-0000-00000000000a', p_target_employee_id => NULL, p_reason => NULL)
$$, 'a manager can still post a trade for an employee with the RPC');

-- The owner of another restaurant cannot move a trade into this restaurant.
SET LOCAL role TO postgres;
INSERT INTO restaurants (id, name) VALUES ('7b100000-0000-0000-0000-000000000002', 'TIO other');
INSERT INTO user_restaurants (user_id, restaurant_id, role)
VALUES ('7b000000-0000-0000-0000-000000000002', '7b100000-0000-0000-0000-000000000002', 'owner')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;
INSERT INTO employees (id, restaurant_id, user_id, name, position, status, is_active)
VALUES ('7b200000-0000-0000-0000-00000000000c', '7b100000-0000-0000-0000-000000000002', '7b000000-0000-0000-0000-000000000002', 'Ana', 'Server', 'active', true);
INSERT INTO shifts (id, restaurant_id, employee_id, start_time, end_time, position)
VALUES ('7b300000-0000-0000-0000-000000000004', '7b100000-0000-0000-0000-000000000002', '7b200000-0000-0000-0000-00000000000c',
        now() + interval '9 days', now() + interval '9 days 6 hours', 'Server');
INSERT INTO shift_trades (id, restaurant_id, offered_shift_id, offered_by_employee_id)
VALUES ('7b400000-0000-0000-0000-000000000004', '7b100000-0000-0000-0000-000000000002', '7b300000-0000-0000-0000-000000000004', '7b200000-0000-0000-0000-00000000000c');
SELECT set_config('request.jwt.claims', '{"sub":"7b000000-0000-0000-0000-000000000002","role":"authenticated"}', true);
SET LOCAL role TO authenticated;
SELECT lives_ok($$
  UPDATE shift_trades SET manager_note = 'ok' WHERE id = '7b400000-0000-0000-0000-000000000004'
$$, 'an owner can change a trade in their own restaurant');
SELECT is((SELECT manager_note FROM shift_trades WHERE id = '7b400000-0000-0000-0000-000000000004'), 'ok', 'the change is saved');
SELECT throws_ok($$
  UPDATE shift_trades SET restaurant_id = '7b100000-0000-0000-0000-000000000001', status = 'approved'
  WHERE id = '7b400000-0000-0000-0000-000000000004'
$$, '42501', NULL, 'an owner cannot move a trade into a restaurant where they are staff');

SELECT * FROM finish();
ROLLBACK;
