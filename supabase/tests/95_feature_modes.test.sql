-- The release modes of one install: trial restaurants, gates, log and grants. Invented data only.
BEGIN;
SELECT plan(119);
SET LOCAL role TO postgres;
CREATE FUNCTION pg_temp.id(p text) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
  SELECT ('95000000-0000-0000-0000-' || lpad(p, 12, '0'))::uuid $$;
INSERT INTO auth.users (id, email) VALUES (pg_temp.id('1'), '9500-owner@example.com');
INSERT INTO restaurants (id, name) SELECT pg_temp.id(x), 'Modes Test ' || x FROM unnest(ARRAY['d1', 'f1', 'c1', 'e1']) x;
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES (pg_temp.id('1'), pg_temp.id('f1'), 'owner')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;

-- A feature of the test. Its report counts the rows of this table.
CREATE TABLE public.t95_rows (restaurant_id uuid, mode text, at timestamptz, wrong boolean DEFAULT false, sent boolean DEFAULT true, run int DEFAULT 1);
CREATE FUNCTION public.t95_gate_report(p_from timestamptz, p_to timestamptz, p_restaurant_id uuid, p_mode text) RETURNS jsonb LANGUAGE sql STABLE AS $$
  SELECT jsonb_build_object('mode', p_mode, 'restaurant_id', p_restaurant_id, 'window_start', p_from, 'records', count(*), 'wrong', count(*) FILTER (WHERE wrong),
    'not_known', 0, 'no_channel', count(*) FILTER (WHERE NOT sent), 'sent', count(*) FILTER (WHERE sent),
    'max_rows_in_run', COALESCE((SELECT max(n) FROM (SELECT count(*) n FROM t95_rows WHERE at >= p_from AND at < p_to AND mode = p_mode
      AND (p_restaurant_id IS NULL OR restaurant_id = p_restaurant_id) GROUP BY run) x), 0))
  FROM t95_rows WHERE at >= p_from AND at < p_to AND mode = p_mode AND (p_restaurant_id IS NULL OR restaurant_id = p_restaurant_id) $$;
CREATE FUNCTION pg_temp.rows(p text, m text, n int, age interval DEFAULT '1 hour', w boolean DEFAULT false, s boolean DEFAULT true) RETURNS void LANGUAGE sql AS $$
  INSERT INTO t95_rows (restaurant_id, mode, at, wrong, sent) SELECT pg_temp.id(p), m, now() - age, w, s FROM generate_series(1, n) $$;
-- A mode that started some time ago. A test cannot wait for 24 hours.
CREATE FUNCTION pg_temp.old_mode(p text, m text, age interval) RETURNS void LANGUAGE sql AS $$
  DELETE FROM feature_releases WHERE feature_key = 't95' AND restaurant_id IS NOT DISTINCT FROM pg_temp.id(p);
  INSERT INTO feature_releases (feature_key, restaurant_id, mode, updated_at) SELECT 't95', pg_temp.id(p), m, now() - age WHERE m IS NOT NULL;
  -- The log must show only the changes of the test itself.
  DELETE FROM feature_mode_log WHERE feature_key = 't95' AND reason = 'Direct write' $$;
CREATE FUNCTION pg_temp.good() RETURNS jsonb LANGUAGE sql AS $$ SELECT '{"health_percent": 100, "secrets_ok": true}'::jsonb $$;
CREATE FUNCTION pg_temp.set_mode(p text, m text, e jsonb DEFAULT pg_temp.good()) RETURNS text LANGUAGE sql AS $$
  SELECT set_feature_mode('t95', pg_temp.id(p), m, 'test', e)->>'action' $$;
CREATE FUNCTION pg_temp.mode(p text, k text DEFAULT 't95') RETURNS text LANGUAGE sql AS $$
  SELECT mode FROM feature_releases WHERE feature_key = k AND restaurant_id IS NOT DISTINCT FROM pg_temp.id(p) $$;
CREATE FUNCTION pg_temp.problems(s text, e jsonb DEFAULT pg_temp.good()) RETURNS text LANGUAGE sql AS $$
  SELECT (SELECT string_agg(x, '; ') FROM jsonb_array_elements_text(feature_gate('t95', s, e)->'problems') x) $$;
-- All conditions for the mode on in the first restaurant.
CREATE FUNCTION pg_temp.ready() RETURNS void LANGUAGE sql AS $$
  DELETE FROM t95_rows;
  SELECT pg_temp.old_mode(NULL, NULL, '0'); SELECT pg_temp.old_mode('c1', NULL, '0');
  SELECT pg_temp.old_mode('f1', 'record', '25 hours'); SELECT pg_temp.old_mode('d1', 'on', '24 hours');
  SELECT pg_temp.rows('f1', 'record', 5); SELECT pg_temp.rows('d1', 'on', 3) $$;

-- access
SELECT ok(NOT has_function_privilege(r, f, 'EXECUTE'), r || ' cannot run ' || f)
FROM unnest(ARRAY['anon', 'authenticated']) r, unnest(ARRAY['public.set_feature_mode(text,uuid,text,text,jsonb)', 'public.set_feature_trial(text,text,uuid)',
  'public.feature_gate(text,text,jsonb)', 'public.release_feature_to_all(text)', 'public.stop_feature_for_all(text)', 'public.lock_feature_modes(text)', 'public.follow_feature_for_all(text)']) f;
SELECT ok(has_function_privilege('service_role', f, 'EXECUTE'), 'the operator can run ' || f)
FROM unnest(ARRAY['public.set_feature_mode(text,uuid,text,text,jsonb)', 'public.set_feature_trial(text,text,uuid)', 'public.feature_gate(text,text,jsonb)']) f;
SELECT ok(NOT has_function_privilege('service_role', f, 'EXECUTE'), 'only a migration can run ' || f) FROM unnest(ARRAY['public.release_feature_to_all(text)', 'public.stop_feature_for_all(text)']) f;
SELECT is((SELECT count(*)::int FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proconfig IS NULL
  AND proname IN ('set_feature_mode', 'set_feature_trial', 'feature_gate', 'release_feature_to_all', 'stop_feature_for_all', 'follow_feature_for_all', 'lock_feature_modes', 'log_feature_mode', 'feature_releases_keep_start')), 0, 'each function has a fixed search_path');
SELECT ok(NOT has_table_privilege(r, t, 'SELECT, INSERT, UPDATE, DELETE'), r || ' has no access to ' || t)
FROM unnest(ARRAY['anon', 'authenticated']) r, unnest(ARRAY['public.feature_trials', 'public.feature_status', 'public.feature_mode_log']) t;
SELECT ok(NOT has_table_privilege('service_role', 'public.feature_mode_log', 'INSERT, UPDATE, DELETE, TRUNCATE'), 'the operator cannot change the log');
SELECT ok(NOT has_table_privilege('service_role', t, 'INSERT, UPDATE, DELETE'), 'the operator cannot write directly to ' || t) FROM unnest(ARRAY['public.feature_trials', 'public.feature_status']) t;
SELECT ok(NOT has_table_privilege('service_role', 'public.feature_releases', 'TRUNCATE'), 'the operator cannot delete all modes with no log row');

-- the trial restaurants
SELECT throws_ok($$SELECT set_feature_trial('t95x', 'demo', pg_temp.id('d1'))$$, '22023', NULL, 'a feature with no report is refused');
SELECT throws_ok($$SELECT set_feature_trial('t95', 'other', pg_temp.id('d1'))$$, '23514', NULL, 'a role that is not known is refused');
SELECT set_feature_trial('t95', 'demo', pg_temp.id('d1')); SELECT set_feature_trial('t95', 'first', pg_temp.id('f1'));
SELECT throws_ok($$SELECT set_feature_trial('t95', 'first', pg_temp.id('d1'))$$, '23505', NULL, 'one restaurant cannot have the two roles');
SELECT is(pg_temp.set_mode('d1', 'on'), 'changed', 'the demo gets on with no gate');
SELECT throws_ok($$SELECT set_feature_trial('t95', 'demo', pg_temp.id('c1'))$$, '55000', NULL, 'the demo cannot change while its mode is on');
SELECT lives_ok($$SELECT set_feature_trial('t95', 'demo', pg_temp.id('d1'))$$, 'the same demo again is not an error');
SELECT pg_temp.set_mode('d1', 'off');
SELECT set_feature_trial('t95', 'demo', pg_temp.id('c1'));
SELECT is((SELECT restaurant_id FROM feature_trials WHERE feature_key = 't95' AND role = 'demo'), pg_temp.id('c1'), 'after off, the demo can change');
SELECT set_feature_trial('t95', 'demo', pg_temp.id('d1'));

-- refused changes
SELECT throws_ok($$SELECT pg_temp.set_mode('c1', 'on')$$, '55000', 'This restaurant is not a trial restaurant of the feature', 'on is refused for a different restaurant');
SELECT throws_ok($$SELECT pg_temp.set_mode('c1', 'record')$$, '55000', NULL, 'record is refused for a different restaurant');
SELECT throws_ok($$SELECT pg_temp.set_mode('d1', 'record')$$, '55000', NULL, 'record is refused for the demo');
SELECT throws_ok($$SELECT pg_temp.set_mode('f1', 'maybe')$$, '22023', NULL, 'a mode that is not known is refused');
SELECT throws_ok($$SELECT set_feature_mode('t95x', NULL, 'off', 'test')$$, '22023', NULL, 'a wrong feature key is refused');
SELECT throws_ok($$SELECT set_feature_mode('t95', NULL, 'record', ' ')$$, '22023', NULL, 'a change needs a reason');
SELECT throws_ok($$SELECT set_feature_mode('t95', NULL, NULL, 'test')$$, '22023', NULL, 'an empty mode is refused');

-- the gate of the first restaurant
SELECT pg_temp.ready();
SELECT is(pg_temp.problems('record'), NULL, 'a good record has no problem');
SELECT is(pg_temp.problems('demo', '{"secrets_ok": true}'), NULL, 'a good demo has no problem, and needs no health value');
SELECT is(pg_temp.problems('record', '{}'), 'health_percent is missing or less than 99; secrets_ok is not true', 'the operator must give the evidence');
SELECT is(pg_temp.problems('record', e), 'health_percent is missing or less than 99', 'a bad health value: ' || e::text)
FROM unnest(ARRAY['{"health_percent": 98.9, "secrets_ok": true}', '{"health_percent": "100", "secrets_ok": true}', '{"health_percent": 101, "secrets_ok": true}']::jsonb[]) e;
SELECT ok(NOT feature_gate('t95', 'record', pg_temp.good())::text LIKE '%95000000-%', 'the gate gives no restaurant id');
SELECT pg_temp.old_mode('f1', 'record', '23 hours 59 minutes');
SELECT matches(pg_temp.problems('record'), 'less than 24 hours', 'a short record does not pass');
SELECT throws_like($$SELECT pg_temp.set_mode('f1', 'on')$$, '%record: the step has less than 24 hours%', 'the change gives the problem');
SELECT is(pg_temp.mode('f1'), 'record', 'a refused change writes nothing');
SELECT pg_temp.ready(); DELETE FROM t95_rows WHERE ctid IN (SELECT ctid FROM t95_rows WHERE mode = 'record' LIMIT 1);
SELECT throws_like($$SELECT pg_temp.set_mode('f1', 'on')$$, '%records is less than 5%', '4 records are too few');
SELECT pg_temp.ready(); SELECT pg_temp.rows('f1', 'record', 1, w => true);
SELECT throws_like($$SELECT pg_temp.set_mode('f1', 'on')$$, '%wrong is not 0%', 'one wrong record stops the change');
SELECT pg_temp.ready(); SELECT pg_temp.rows('f1', 'record', 16);
SELECT throws_like($$SELECT pg_temp.set_mode('f1', 'on')$$, '%max_rows_in_run is more than 20%', '21 records in one run stop the change');
SELECT pg_temp.ready(); SELECT pg_temp.rows('d1', 'on', 1);
SELECT throws_like($$SELECT pg_temp.set_mode('f1', 'on')$$, '%demo: records is not 3%', 'a demo with 4 records does not pass');
SELECT pg_temp.ready(); UPDATE t95_rows SET sent = false WHERE ctid IN (SELECT ctid FROM t95_rows WHERE mode = 'on' LIMIT 1);
SELECT throws_like($$SELECT pg_temp.set_mode('f1', 'on')$$, '%sent is not 3; %no_channel is not 0%', 'each demo record must go out');
SELECT pg_temp.ready(); SELECT pg_temp.old_mode('d1', 'on', '26 hours');
SELECT throws_like($$SELECT pg_temp.set_mode('f1', 'on')$$, '%the demo started before the record%', 'a record that starts again makes the demo old');
-- the two starts are in the same second, so mode_since is equal
SELECT pg_temp.ready(); SELECT pg_temp.old_mode('f1', 'record', now() - date_trunc('second', now()) + interval '24:59:59.8');
SELECT pg_temp.old_mode('d1', 'on', now() - date_trunc('second', now()) + interval '24:59:59.9');
SELECT is(feature_gate('t95', 'demo')->>'mode_since', feature_gate('t95', 'record')->>'mode_since', 'the two steps have the same mode_since');
SELECT throws_like($$SELECT pg_temp.set_mode('f1', 'on')$$, '%the demo started before the record%', 'a demo that is older by a part of a second is old');
SELECT pg_temp.old_mode('d1', 'on', now() - date_trunc('second', now()) + interval '24:59:59.7');
SELECT is(pg_temp.set_mode('f1', 'on'), 'changed', 'a demo that is newer by a part of a second is good');
DELETE FROM feature_mode_log WHERE feature_key = 't95';
SELECT pg_temp.ready(); SELECT pg_temp.old_mode('f1', NULL, '0');
SELECT throws_like($$SELECT pg_temp.set_mode('f1', 'on')$$, '%the mode is not record%', 'the first restaurant needs a record');
SELECT pg_temp.old_mode(NULL, 'on', '25 hours');
SELECT is(pg_temp.problems('first'), 'the mode is not on', 'the row for all is not the step first');
SELECT pg_temp.old_mode(NULL, 'record', '25 hours'); SELECT pg_temp.rows('f1', 'record', 5); SELECT pg_temp.rows('c1', 'record', 1, w => true);
SELECT throws_like($$SELECT pg_temp.set_mode('f1', 'on')$$, '%wrong is not 0%', 'a record for all counts each restaurant');

-- a new first restaurant cannot use the proof from before a stop
SELECT pg_temp.ready(); SELECT pg_temp.old_mode('f1', NULL, '0');
SELECT pg_temp.old_mode(NULL, 'record', '72 hours'); SELECT pg_temp.old_mode('d1', 'on', '70 hours'); SELECT pg_temp.rows('f1', 'record', 5);
SELECT is(pg_temp.set_mode('f1', 'on'), 'changed', 'a good record for all is a proof');
SELECT pg_temp.set_mode('f1', 'off'); SELECT set_feature_trial('t95', 'first', pg_temp.id('c1'));
SELECT throws_like($$SELECT pg_temp.set_mode('c1', 'on')$$, '%record: the step started before the last stop%', 'a new first restaurant needs a new record');
SELECT set_feature_trial('t95', 'first', pg_temp.id('f1'));
-- The time of a change comes after the lock. The transaction of this test started before each change.
DELETE FROM feature_mode_log WHERE feature_key = 't95'; SELECT pg_temp.ready(); SELECT pg_temp.old_mode('f1', 'on', '25 hours');
SELECT pg_temp.set_mode(NULL, 'record'); SELECT pg_temp.set_mode('f1', 'off');
SELECT is((SELECT changed_at FROM feature_mode_log WHERE feature_key = 't95' AND new_mode = 'off'),
  (SELECT updated_at FROM feature_releases WHERE feature_key = 't95' AND restaurant_id = pg_temp.id('f1')), 'the log and the row have the same time');
SELECT set_feature_trial('t95', 'first', pg_temp.id('c1'));
SELECT matches(pg_temp.problems('record'), 'the step started before the last stop', 'a stop in an old transaction is later than the record');
SELECT set_feature_trial('t95', 'first', pg_temp.id('f1'));
-- a stop of the demo does not make the record old
DELETE FROM feature_mode_log WHERE feature_key = 't95'; SELECT pg_temp.ready();
SELECT pg_temp.set_mode('d1', 'off');
SELECT is(pg_temp.problems('record'), NULL, 'a stop of the demo does not count for the record');
SELECT pg_temp.old_mode('c1', 'on', '1 hour'); SELECT pg_temp.set_mode('c1', 'off');
SELECT is(pg_temp.problems('record'), 'the step started before the last stop', 'a stop of a real restaurant counts');
DELETE FROM feature_mode_log WHERE feature_key = 't95';
INSERT INTO feature_mode_log (feature_key, restaurant_id, role, old_mode, new_mode, reason, changed_at)
VALUES ('t95', pg_temp.id('f1'), 'first', 'on', 'record', 'test', now() - interval '25 hours');
SELECT is(pg_temp.problems('record'), NULL, 'a record that starts at the time of the stop is a new proof');
DELETE FROM feature_mode_log WHERE feature_key = 't95';

-- a report with an error
CREATE FUNCTION pg_temp.report(p_result text) RETURNS void LANGUAGE plpgsql AS $$ BEGIN
  EXECUTE format('CREATE OR REPLACE FUNCTION public.t95b_gate_report(timestamptz, timestamptz, uuid, text) RETURNS jsonb LANGUAGE sql STABLE AS %L', 'SELECT ' || p_result); END $$;
SELECT pg_temp.report('NULL::jsonb');
SELECT set_feature_trial('t95b', 'first', pg_temp.id('f1'));
INSERT INTO feature_releases (feature_key, restaurant_id, mode, updated_at) VALUES ('t95b', pg_temp.id('f1'), 'on', now() - interval '30 hours');
CREATE FUNCTION pg_temp.report_problems() RETURNS text LANGUAGE sql AS $$ SELECT feature_gate('t95b', 'first', pg_temp.good())->>'problems' $$;
SELECT matches(pg_temp.report_problems(), 'different mode or restaurant.*records is not a count', 'an empty report does not pass');
SELECT pg_temp.report('''[{"wrong": 0}]''::jsonb');
SELECT throws_like($$SELECT set_feature_mode('t95b', NULL, 'on', 'test', pg_temp.good())$$, '%The gate does not pass%', 'a report with a list does not pass');
SELECT pg_temp.report('jsonb_build_object(''mode'', $4, ''restaurant_id'', $3, ''records'', 9, ''wrong'', null, ''not_known'', 0, ''no_channel'', 0, ''sent'', 0.4, ''max_rows_in_run'', -1)');
SELECT is(pg_temp.report_problems(), '["wrong is not a count", "sent is not a count", "max_rows_in_run is not a count"]', 'each bad count is a problem');
SELECT pg_temp.report('jsonb_build_object(''mode'', $4, ''restaurant_id'', null, ''records'', 9, ''wrong'', 0, ''not_known'', 0, ''no_channel'', 0, ''sent'', 0, ''max_rows_in_run'', 1)');
SELECT is(pg_temp.report_problems(), '["the report is of a different mode or restaurant"]', 'a report of all restaurants is not the result of one');

-- the same mode again, and a direct write
SELECT pg_temp.ready();
SELECT is(pg_temp.set_mode('f1', 'record'), 'unchanged', 'the same mode again changes nothing');
UPDATE feature_releases SET mode = 'record', updated_at = now() WHERE feature_key = 't95' AND restaurant_id = pg_temp.id('f1');
SELECT is((SELECT updated_at FROM feature_releases WHERE feature_key = 't95' AND restaurant_id = pg_temp.id('f1')), now() - interval '25 hours', 'the 24 hours do not start again');
SELECT is((SELECT count(*)::int FROM feature_mode_log WHERE feature_key = 't95'), 0, 'the same mode has no log row');
SET LOCAL role TO service_role;
SELECT set_config('app.feature_mode_reason', 'Gate passed', true);
UPDATE feature_releases SET mode = 'off' WHERE feature_key = 't95' AND restaurant_id = pg_temp.id('d1');
SET LOCAL role TO postgres; SELECT set_config('app.feature_mode_reason', '', true);
SELECT is((SELECT ARRAY[role, old_mode, new_mode, reason] FROM feature_mode_log WHERE feature_key = 't95' ORDER BY id DESC LIMIT 1), ARRAY['demo', 'on', 'off', 'Direct write'], 'a direct write has a log row, and cannot give its own reason');
SELECT throws_ok($$UPDATE feature_releases SET restaurant_id = pg_temp.id('c1') WHERE feature_key = 't95' AND restaurant_id = pg_temp.id('f1')$$, '55000', NULL, 'a row cannot move to a different restaurant');
DELETE FROM feature_mode_log WHERE feature_key = 't95'; SELECT pg_temp.ready();

-- on for the first restaurant, then for all
SELECT is(pg_temp.set_mode('f1', 'on'), 'changed', 'a good record and a good demo turn the feature on');
SELECT is((SELECT array[old_mode, new_mode, reason, gate#>>'{record,records}', gate#>>'{demo,records}'] FROM feature_mode_log WHERE feature_key = 't95' ORDER BY id DESC LIMIT 1),
  ARRAY['record', 'on', 'test', '5', '3'], 'the log keeps the two results');
SELECT throws_like($$SELECT pg_temp.set_mode(NULL, 'on')$$, '%first: the step has less than 24 hours%', 'on for all needs the gate of the first restaurant');
SELECT pg_temp.old_mode('f1', 'on', '25 hours'); SELECT pg_temp.rows('f1', 'on', 5); DELETE FROM t95_rows WHERE restaurant_id = pg_temp.id('d1');
SELECT pg_temp.old_mode(NULL, 'record', '24 hours');
SELECT throws_like($$SELECT pg_temp.set_mode(NULL, 'on')$$, '%a new record or a new demo started after the step%', 'a record that starts again makes the first result old');
INSERT INTO feature_mode_log (feature_key, role, old_mode, new_mode, reason, changed_at) VALUES ('t95', NULL, 'off', 'record', 'test', now() - interval '24 hours');
SELECT pg_temp.set_mode(NULL, 'off');
SELECT throws_like($$SELECT pg_temp.set_mode(NULL, 'on')$$, '%a new record or a new demo started after the step%', 'an off does not hide the new record');
DELETE FROM feature_mode_log WHERE feature_key = 't95';
INSERT INTO feature_mode_log (feature_key, restaurant_id, role, old_mode, new_mode, reason, changed_at) VALUES ('t95', pg_temp.id('d1'), 'demo', 'off', 'on', 'test', now() - interval '2 hours');
SELECT pg_temp.set_mode('d1', 'off');
SELECT throws_like($$SELECT pg_temp.set_mode(NULL, 'on')$$, '%a new record or a new demo started after the step%', 'an off does not hide the new demo');
DELETE FROM feature_mode_log WHERE feature_key = 't95';
SELECT pg_temp.old_mode(NULL, NULL, '0'); SELECT pg_temp.old_mode('d1', 'on', '2 hours');
SELECT throws_like($$SELECT pg_temp.set_mode(NULL, 'on')$$, '%a new record or a new demo started after the step%', 'a demo that starts again makes the first result old');
SELECT pg_temp.old_mode('d1', 'on', '26 hours');
SELECT pg_temp.old_mode('c1', 'record', '25 hours'); SELECT pg_temp.old_mode('e1', 'off', '25 hours');
SELECT is(pg_temp.set_mode(NULL, 'on'), 'changed', 'on for all does not read the demo again');
SELECT is(ARRAY[feature_release_mode('t95', pg_temp.id('c1')), pg_temp.mode('c1'), pg_temp.mode('e1'), pg_temp.mode('f1')], ARRAY['on', NULL, 'off', 'on'], 'a restaurant with record follows the row for all, and off stays');
SELECT is(pg_temp.set_mode('e1', 'on'), 'changed', 'a restaurant can end its own stop when the feature is on for all');
SELECT is(pg_temp.mode('e1'), NULL, 'it then follows the row for all');
SELECT is(pg_temp.set_mode('e1', 'on'), 'unchanged', 'on for a restaurant that follows changes nothing');
SELECT pg_temp.set_mode('e1', 'off');
SELECT is(pg_temp.problems('all'), 'the step has less than 24 hours', 'the daily check waits for one day');

-- rollback
SELECT is((set_feature_mode('t95', NULL, 'off', 'test')->>'rows_not_off')::int, 2, 'off for all needs no gate, and gives the number of the other rows');
SELECT throws_like($$SELECT pg_temp.set_mode(NULL, 'on')$$, '%before the last stop%', 'the old result cannot turn the feature on again');
SELECT is(pg_temp.set_mode('c1', 'off'), 'changed', 'off is possible for each restaurant');
SELECT is(feature_release_mode('t95', pg_temp.id('e1')), 'off', 'off for all stops a restaurant that ended its own stop');

-- the migrations of the product, on an install with no trial
CREATE FUNCTION public.t95c_gate_report(timestamptz, timestamptz, uuid, text) RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT '{}'::jsonb $$;
CREATE FUNCTION pg_temp.c_modes() RETURNS text LANGUAGE sql AS $$
  SELECT concat_ws('/', COALESCE(pg_temp.mode(NULL, 't95c'), '-'), COALESCE(pg_temp.mode('c1', 't95c'), '-'), COALESCE(pg_temp.mode('e1', 't95c'), '-')) $$;
CREATE FUNCTION pg_temp.c_set(p text, m text) RETURNS text LANGUAGE sql AS $$ SELECT set_feature_mode('t95c', pg_temp.id(p), m, 'test')->>'action' $$;
CREATE FUNCTION pg_temp.c_rows(m text, r text, o text) RETURNS void LANGUAGE sql AS $$
  DELETE FROM feature_releases WHERE feature_key = 't95c';
  INSERT INTO feature_releases (feature_key, restaurant_id, mode, updated_at) SELECT 't95c', pg_temp.id(p), x, now() - interval '9 days' FROM (VALUES (NULL, m), ('c1', r), ('e1', o)) v(p, x) WHERE x IS NOT NULL $$;
SELECT throws_like($$SELECT pg_temp.c_set(NULL, 'on')$$, '%no trial restaurant%', 'an install cannot turn on a feature with no release and no trial');
SELECT pg_temp.c_rows(NULL, 'record', 'off'); SELECT release_feature_to_all('t95c');
SELECT is(pg_temp.c_modes(), 'on/-/off', 'a new install gets on, and a restaurant with off keeps it');
SELECT is(pg_temp.c_set(NULL, 'off') || pg_temp.c_set(NULL, 'on'), 'changedchanged', 'an operator can stop a released feature and start it again');
SELECT pg_temp.c_rows('on', NULL, NULL); SELECT release_feature_to_all('t95c');
SELECT is((SELECT updated_at FROM feature_releases WHERE feature_key = 't95c'), now() - interval '9 days', 'an install that has on keeps its start time');
SELECT pg_temp.c_rows('off', 'record', NULL); SELECT release_feature_to_all('t95c');
SELECT is(pg_temp.c_modes(), 'off/record/-', 'an install with off for all keeps each mode');
SELECT pg_temp.c_rows('on', 'on', 'off'); SELECT stop_feature_for_all('t95c');
SELECT is(pg_temp.c_modes(), 'off/off/off', 'a stop migration stops each restaurant');
SELECT is((SELECT count(*)::int FROM feature_mode_log WHERE feature_key = 't95c' AND reason = 'Stop in all installs' AND changed_at > now()), 2, 'the time of a stop migration comes after the lock');
SELECT throws_like($$SELECT pg_temp.c_set(NULL, 'on')$$, '%no trial restaurant%', 'the operator cannot go over a stop of the product');
SELECT release_feature_to_all('t95c');
SELECT is(pg_temp.c_modes(), 'on/-/off', 'the next release ends the stop, and not the off of the operator');
SELECT ok((SELECT updated_at > now() FROM feature_releases WHERE feature_key = 't95c' AND restaurant_id IS NULL), 'the time of a release comes after the lock');
SELECT pg_temp.c_rows('off', NULL, NULL); SELECT stop_feature_for_all('t95c'); SELECT release_feature_to_all('t95c');
SELECT is(pg_temp.c_modes(), 'off/-/-', 'an off from before the stop stays');
SELECT pg_temp.c_rows('on', NULL, NULL); SELECT stop_feature_for_all('t95c');
SELECT is(pg_temp.c_set(NULL, 'off'), 'unchanged', 'the operator chooses the stop too');
SELECT release_feature_to_all('t95c');
SELECT is(pg_temp.c_modes(), 'off/-/-', 'then the next release does not end it');
SELECT pg_temp.c_rows('on', NULL, NULL); SELECT stop_feature_for_all('t95c'); SELECT pg_temp.c_rows('on', NULL, NULL);
SELECT stop_feature_for_all('t95c'); SELECT release_feature_to_all('t95c');
SELECT is(pg_temp.c_modes(), 'on/-/-', 'the next release also ends a second stop');
INSERT INTO feature_releases VALUES ('t95x', NULL, 'on');
SELECT is(set_feature_mode('t95x', NULL, 'off', '')->>'action', 'changed', 'a feature with no report and no reason can stop');
SELECT is(feature_release_mode('punch_reminders', pg_temp.id('c1')), 'on', 'punch_reminders is on in a new install');
SELECT is((SELECT count(*)::int FROM feature_releases WHERE feature_key = 'auto_bank_transfers' AND restaurant_id IS NULL), 0, 'auto_bank_transfers has no mode for all yet');

SELECT pg_temp.c_rows('on', NULL, NULL); SELECT stop_feature_for_all('t95c');
UPDATE feature_releases SET mode = 'on' WHERE feature_key = 't95c';
SELECT is((SELECT stopped_by_product FROM feature_releases WHERE feature_key = 't95c'), false, 'a direct write of a different mode ends the stop of the product');

-- a deleted restaurant
SELECT set_config('app.feature_mode_reason', 'Forged', true);
DELETE FROM restaurants WHERE id = pg_temp.id('c1');
SELECT is((SELECT ARRAY[new_mode, reason] FROM feature_mode_log WHERE feature_key = 't95' AND restaurant_id = pg_temp.id('c1') ORDER BY id DESC LIMIT 1), ARRAY[NULL, 'The restaurant was deleted'], 'the log stays after the delete of a restaurant');
SELECT is((SELECT count(*)::int FROM feature_releases WHERE restaurant_id = pg_temp.id('c1')), 0, 'the mode of a deleted restaurant goes away');
SELECT * FROM finish();
ROLLBACK;
