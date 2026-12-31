-- Each install keeps its own trial restaurants and release modes. An operator changes a
-- mode with set_feature_mode, which checks the release gates and writes a log.
-- Guide: docs/FEATURE_RELEASES.md. Model: specs/tla/feature-modes/FeatureModes.tla.
--
-- This migration keeps each row of feature_releases and its updated_at, with one
-- exception at the end: an install with punch_reminders in the mode record gets on.

-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------

CREATE TABLE public.feature_trials (
  feature_key   text NOT NULL,
  role          text NOT NULL CHECK (role IN ('demo', 'first')),
  restaurant_id uuid NOT NULL REFERENCES public.restaurants(id) ON DELETE CASCADE,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (feature_key, role),
  UNIQUE (feature_key, restaurant_id)
);
COMMENT ON TABLE public.feature_trials IS
  'The two restaurants of this install that try a feature before the others.';
CREATE INDEX idx_feature_trials_restaurant ON public.feature_trials (restaurant_id);

CREATE TABLE public.feature_status (
  feature_key text PRIMARY KEY,
  status      text NOT NULL CHECK (status IN ('released', 'stopped')),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.feature_status IS
  'What the migrations of the product say: released to all installs, or stopped in all of them.';

ALTER TABLE public.feature_releases ADD COLUMN stopped_by_product boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.feature_releases.stopped_by_product IS
  'True for an off of stop_feature_for_all. The next release ends it. An off of the operator stays.';

CREATE TABLE public.feature_mode_log (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  feature_key   text NOT NULL,
  -- No foreign key: the log stays when a restaurant is deleted.
  restaurant_id uuid,
  role          text,
  old_mode      text,
  new_mode      text,
  changed_at    timestamptz NOT NULL DEFAULT now(),
  reason        text NOT NULL,
  gate          jsonb
);
COMMENT ON TABLE public.feature_mode_log IS
  'One row for each change of a release mode. A null restaurant_id is all restaurants. A null mode is no row. The role is the trial role at that time. The gate holds counts only.';
CREATE INDEX idx_feature_mode_log_feature ON public.feature_mode_log (feature_key, changed_at);

ALTER TABLE public.feature_trials ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.feature_status ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.feature_mode_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.feature_trials, public.feature_status, public.feature_mode_log FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.feature_trials, public.feature_status, public.feature_mode_log TO service_role;
-- A TRUNCATE has no log row.
REVOKE TRUNCATE ON public.feature_releases FROM service_role;

-- ---------------------------------------------------------------------------
-- 2. Each write of a mode
-- ---------------------------------------------------------------------------

-- The gates count from updated_at. The same mode again must not start the count again.
CREATE FUNCTION public.feature_releases_keep_start()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  IF (NEW.feature_key, NEW.restaurant_id) IS DISTINCT FROM (OLD.feature_key, OLD.restaurant_id) THEN
    RAISE EXCEPTION 'A release row cannot move to a different feature or restaurant' USING ERRCODE = '55000';
  END IF;
  IF NEW.mode = OLD.mode THEN
    NEW.updated_at := OLD.updated_at;
  ELSIF NEW.updated_at = OLD.updated_at THEN
    NEW.updated_at := now();
  END IF;
  -- Also for a direct write: the stop of the product ends with a different mode.
  NEW.stopped_by_product := NEW.stopped_by_product AND NEW.mode = 'off';
  RETURN NEW;
END $$;
CREATE TRIGGER feature_releases_keep_start
  BEFORE UPDATE ON public.feature_releases
  FOR EACH ROW EXECUTE FUNCTION public.feature_releases_keep_start();

-- A trigger, so that a direct write also gets a row. A client of the API can set the
-- two settings, so the log does not read them for a direct write of the service role.
-- The functions take the time after the lock. now() is the start of the transaction, so a
-- late stop could look older than a new record. The log has the same time as the row.
CREATE FUNCTION public.log_feature_mode()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_row feature_releases := CASE TG_OP WHEN 'DELETE' THEN OLD ELSE NEW END;
  v_old text := CASE WHEN TG_OP <> 'INSERT' THEN OLD.mode END;
  v_new text := CASE WHEN TG_OP <> 'DELETE' THEN NEW.mode END;
  v_is_function boolean := TG_ARGV[0] = 'function';
  v_reason text := 'Direct write';
BEGIN
  -- The delete of a restaurant runs as the owner of the table, with the settings of the client.
  IF v_row.restaurant_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM restaurants WHERE id = v_row.restaurant_id) THEN
    v_is_function := false;
    v_reason := 'The restaurant was deleted';
  END IF;
  IF v_old IS DISTINCT FROM v_new THEN
    INSERT INTO feature_mode_log (feature_key, restaurant_id, role, old_mode, new_mode, changed_at, reason, gate)
    VALUES (v_row.feature_key, v_row.restaurant_id,
            (SELECT role FROM feature_trials WHERE feature_key = v_row.feature_key AND restaurant_id = v_row.restaurant_id),
            v_old, v_new,
            CASE WHEN TG_OP = 'DELETE' THEN clock_timestamp() WHEN v_is_function THEN greatest(now(), NEW.updated_at) ELSE now() END,
            CASE WHEN v_is_function THEN COALESCE(NULLIF(current_setting('app.feature_mode_reason', true), ''), v_reason) ELSE v_reason END,
            CASE WHEN v_is_function THEN NULLIF(current_setting('app.feature_mode_gate', true), '')::jsonb END);
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER log_feature_mode
  AFTER INSERT OR UPDATE OR DELETE ON public.feature_releases
  FOR EACH ROW WHEN (current_user <> 'service_role') EXECUTE FUNCTION public.log_feature_mode('function');
CREATE TRIGGER log_feature_mode_direct
  AFTER INSERT OR UPDATE OR DELETE ON public.feature_releases
  FOR EACH ROW WHEN (current_user = 'service_role') EXECUTE FUNCTION public.log_feature_mode('direct');

-- ---------------------------------------------------------------------------
-- 3. The gate
-- ---------------------------------------------------------------------------

-- The counts of one step and the reasons why the gate does not pass. It reads the
-- function <feature>_gate_report. The caller gives the two values that the database
-- cannot read: health_percent from the monitor, and secrets_ok from the report endpoint.
-- The result has no restaurant id and no name.
CREATE FUNCTION public.feature_gate(p_key text, p_step text, p_evidence jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_report   regprocedure := to_regprocedure(format('public.%I(timestamptz, timestamptz, uuid, text)', p_key || '_gate_report'));
  v_mode     text := CASE p_step WHEN 'record' THEN 'record' ELSE 'on' END;
  v_trial    uuid;
  v_scope    uuid;
  v_row      feature_releases%ROWTYPE;
  v_since    timestamptz;
  v_start    timestamptz;
  v_end      timestamptz;
  v_counts   jsonb := '{}';
  v_health   numeric := CASE WHEN jsonb_typeof(p_evidence->'health_percent') = 'number' THEN (p_evidence->>'health_percent')::numeric END;
  v_problems text[] := '{}';
  v_field    text;
BEGIN
  IF v_report IS NULL THEN
    RAISE EXCEPTION 'The feature % has no gate report', p_key USING ERRCODE = '22023';
  END IF;
  IF p_step IS NULL OR p_step NOT IN ('record', 'demo', 'first', 'all') THEN
    RAISE EXCEPTION 'p_step must be record, demo, first or all' USING ERRCODE = '22023';
  END IF;

  IF p_step <> 'all' THEN
    SELECT restaurant_id INTO v_trial FROM feature_trials
    WHERE feature_key = p_key AND role = CASE p_step WHEN 'demo' THEN 'demo' ELSE 'first' END;
    IF v_trial IS NULL THEN
      v_problems := v_problems || 'this install has no trial restaurant for the step'::text;
    END IF;
  END IF;
  -- The row of the restaurant has priority over the row for all. A demo and the first
  -- restaurant need a row of their own.
  SELECT * INTO v_row FROM feature_releases
  WHERE feature_key = p_key AND (restaurant_id = v_trial OR (restaurant_id IS NULL AND p_step IN ('record', 'all')))
  ORDER BY restaurant_id NULLS LAST LIMIT 1;
  -- A record for all restaurants must be correct in all of them.
  v_scope := CASE WHEN p_step = 'record' THEN v_row.restaurant_id ELSE v_trial END;

  IF v_row.mode IS NOT DISTINCT FROM v_mode AND (p_step = 'all' OR v_trial IS NOT NULL) THEN
    -- The counts have whole seconds. Thus the start goes up to a whole second.
    v_since := date_trunc('second', v_row.updated_at)
      + CASE WHEN v_row.updated_at > date_trunc('second', v_row.updated_at) THEN interval '1 second' ELSE interval '0' END;
    -- The daily check of a feature that is on for all reads the last two days.
    v_start := greatest(v_since, now() - CASE p_step WHEN 'all' THEN interval '48 hours' ELSE interval '31 days' END);
    -- The time after the lock, so that a case from the wait counts too.
    v_end := greatest(clock_timestamp(), v_start);
    EXECUTE format('SELECT %s($1, $2, $3, $4)', v_report::regproc) INTO v_counts USING v_start, v_end, v_scope, v_mode;
    IF jsonb_typeof(v_counts) IS DISTINCT FROM 'object' THEN
      v_counts := '{}';
    END IF;
    IF v_counts->>'mode' IS DISTINCT FROM v_mode OR v_counts->>'restaurant_id' IS DISTINCT FROM v_scope::text THEN
      v_problems := v_problems || 'the report is of a different mode or restaurant'::text;
    END IF;
    v_counts := v_counts - 'mode' - 'restaurant_id';
    FOREACH v_field IN ARRAY ARRAY['records', 'wrong', 'not_known', 'no_channel', 'sent', 'max_rows_in_run'] LOOP
      IF COALESCE(v_counts->>v_field, '') !~ '^[0-9]{1,9}$' THEN
        v_problems := v_problems || format('%s is not a count', v_field);
        v_counts := v_counts - v_field;
      END IF;
    END LOOP;

    v_problems := v_problems || array_remove(ARRAY[
      CASE WHEN p_step <> 'demo' AND now() - v_since < interval '24 hours' THEN 'the step has less than 24 hours' END,
      CASE WHEN (v_counts->>'wrong')::int <> 0 THEN 'wrong is not 0' END,
      CASE WHEN (v_counts->>'max_rows_in_run')::int > 20 THEN 'max_rows_in_run is more than 20' END,
      CASE WHEN p_step IN ('record', 'first') AND (v_counts->>'records')::int < 5 THEN 'records is less than 5' END,
      CASE WHEN p_step = 'demo' AND (v_counts->>'records')::int <> 3 THEN 'records is not 3' END,
      CASE WHEN p_step = 'demo' AND (v_counts->>'sent')::int <> 3 THEN 'sent is not 3' END,
      CASE WHEN p_step = 'demo' AND (v_counts->>'no_channel')::int <> 0 THEN 'no_channel is not 0' END], NULL);
    -- After a stop, the old result does not count, also for a new first restaurant. A stop
    -- of the demo does not make the record old.
    IF p_step IN ('record', 'first') AND EXISTS (
      SELECT 1 FROM feature_mode_log WHERE feature_key = p_key AND role IS DISTINCT FROM 'demo'
        AND old_mode = 'on' AND new_mode IS DISTINCT FROM 'on' AND changed_at > v_row.updated_at) THEN
      v_problems := v_problems || 'the step started before the last stop'::text;
    END IF;
    -- An earlier step that starts again makes the result of the first restaurant old, also
    -- when it is off now. The rows are for a start from before the log.
    IF p_step = 'first' AND (EXISTS (
      SELECT 1 FROM feature_mode_log WHERE feature_key = p_key AND changed_at > v_row.updated_at
        AND (restaurant_id IS NULL AND new_mode = 'record' OR role = 'demo' AND new_mode = 'on')) OR EXISTS (
      SELECT 1 FROM feature_releases f LEFT JOIN feature_trials t USING (feature_key, restaurant_id)
      WHERE f.feature_key = p_key AND f.updated_at > v_row.updated_at
        AND (f.restaurant_id IS NULL AND f.mode = 'record' OR t.role = 'demo' AND f.mode = 'on'))) THEN
      v_problems := v_problems || 'a new record or a new demo started after the step'::text;
    END IF;
  ELSE
    v_problems := v_problems || format('the mode is not %s', v_mode);
  END IF;

  IF p_step <> 'demo' AND (v_health IS NULL OR v_health NOT BETWEEN 99 AND 100) THEN
    v_problems := v_problems || 'health_percent is missing or less than 99'::text;
  END IF;
  IF p_evidence->'secrets_ok' IS DISTINCT FROM 'true'::jsonb THEN
    v_problems := v_problems || 'secrets_ok is not true'::text;
  END IF;
  RETURN v_counts || jsonb_build_object(
    'step', p_step, 'mode_since', v_since, 'health_percent', v_health,
    'secrets_ok', p_evidence->'secrets_ok' IS NOT DISTINCT FROM 'true'::jsonb,
    'ok', cardinality(v_problems) = 0, 'problems', to_jsonb(v_problems));
END $$;

-- ---------------------------------------------------------------------------
-- 4. The operator
-- ---------------------------------------------------------------------------

CREATE FUNCTION public.lock_feature_modes(p_key text)
RETURNS void LANGUAGE sql VOLATILE SET search_path TO 'public', 'pg_temp' AS $$
  SELECT pg_advisory_xact_lock(hashtextextended('feature_mode:' || p_key, 0));
$$;

-- Choose a trial restaurant. A demo gets the mode on with no earlier proof, so it
-- must not be a real restaurant. The old one must be off before a change.
CREATE FUNCTION public.set_feature_trial(p_key text, p_role text, p_restaurant_id uuid)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  IF to_regprocedure(format('public.%I(timestamptz, timestamptz, uuid, text)', p_key || '_gate_report')) IS NULL THEN
    RAISE EXCEPTION 'The feature % has no gate report', p_key USING ERRCODE = '22023';
  END IF;
  PERFORM lock_feature_modes(p_key);
  IF EXISTS (SELECT 1 FROM feature_trials t JOIN feature_releases f USING (feature_key, restaurant_id)
             WHERE t.feature_key = p_key AND t.role = p_role AND t.restaurant_id <> p_restaurant_id AND f.mode <> 'off') THEN
    RAISE EXCEPTION 'Set the mode of the present % restaurant to off first', p_role USING ERRCODE = '55000';
  END IF;
  INSERT INTO feature_trials (feature_key, role, restaurant_id) VALUES (p_key, p_role, p_restaurant_id)
  ON CONFLICT (feature_key, role) DO UPDATE SET restaurant_id = EXCLUDED.restaurant_id, updated_at = now()
  WHERE feature_trials.restaurant_id <> EXCLUDED.restaurant_id;
END $$;

-- The restaurant rows after an on for all. A row with record, or with a stop of the
-- product, would win over the row for all. A trial restaurant keeps its row, because the
-- gates read it. Each other restaurant follows the row for all, also when it stops.
CREATE FUNCTION public.follow_feature_for_all(p_key text)
RETURNS void LANGUAGE sql VOLATILE SET search_path TO 'public', 'pg_temp' AS $$
  UPDATE feature_releases f SET mode = 'on', updated_at = clock_timestamp(), stopped_by_product = false
  WHERE f.feature_key = p_key AND (f.mode = 'record' OR f.stopped_by_product)
    AND EXISTS (SELECT 1 FROM feature_trials t WHERE t.feature_key = p_key AND t.restaurant_id = f.restaurant_id);
  DELETE FROM feature_releases f
  WHERE f.feature_key = p_key AND f.restaurant_id IS NOT NULL AND (f.mode = 'record' OR f.stopped_by_product);
$$;

-- A release migration calls this function: the feature passed its trial. It has no
-- gate, so only the owner of the database can run it. An off of the operator stays.
CREATE FUNCTION public.release_feature_to_all(p_key text)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM lock_feature_modes(p_key);
  INSERT INTO feature_status (feature_key, status) VALUES (p_key, 'released')
  ON CONFLICT (feature_key) DO UPDATE SET status = 'released', updated_at = now() WHERE feature_status.status <> 'released';
  PERFORM set_config('app.feature_mode_reason', 'Release to all installs', true);
  INSERT INTO feature_releases (feature_key, restaurant_id, mode, updated_at) VALUES (p_key, NULL, 'on', clock_timestamp())
  ON CONFLICT (feature_key) WHERE restaurant_id IS NULL DO UPDATE SET mode = EXCLUDED.mode, updated_at = EXCLUDED.updated_at, stopped_by_product = false
  WHERE feature_releases.mode = 'record' OR feature_releases.stopped_by_product;
  -- An operator who chose off for all keeps each mode.
  IF EXISTS (SELECT 1 FROM feature_releases WHERE feature_key = p_key AND restaurant_id IS NULL AND mode = 'on') THEN
    PERFORM follow_feature_for_all(p_key);
  END IF;
  PERFORM set_config('app.feature_mode_reason', '', true);
END $$;

-- A migration calls this function after a severe error. It stops the feature in each
-- restaurant of each install, until a release or a new trial.
CREATE FUNCTION public.stop_feature_for_all(p_key text)
RETURNS void LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
BEGIN
  PERFORM lock_feature_modes(p_key);
  INSERT INTO feature_status (feature_key, status) VALUES (p_key, 'stopped')
  ON CONFLICT (feature_key) DO UPDATE SET status = 'stopped', updated_at = now() WHERE feature_status.status <> 'stopped';
  PERFORM set_config('app.feature_mode_reason', 'Stop in all installs', true);
  UPDATE feature_releases SET mode = 'off', updated_at = clock_timestamp(), stopped_by_product = true WHERE feature_key = p_key AND mode <> 'off';
  INSERT INTO feature_releases (feature_key, restaurant_id, mode, updated_at, stopped_by_product) VALUES (p_key, NULL, 'off', clock_timestamp(), true)
  ON CONFLICT (feature_key) WHERE restaurant_id IS NULL DO NOTHING;
  PERFORM set_config('app.feature_mode_reason', '', true);
END $$;

-- Change one mode. A null restaurant is all restaurants. The mode off is always possible.
CREATE FUNCTION public.set_feature_mode(p_key text, p_restaurant_id uuid, p_mode text, p_reason text, p_evidence jsonb DEFAULT '{}')
RETURNS jsonb LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $$
DECLARE
  v_role     text;
  v_old      text;
  v_all      text;
  v_released boolean;
  v_gate     jsonb;
  v_failed   text;
  v_changes  boolean;
  v_follows  boolean;  -- the restaurant gets the mode of the row for all
  v_reason   text := COALESCE(NULLIF(btrim(p_reason), ''), CASE p_mode WHEN 'off' THEN 'Stop' END);
BEGIN
  IF p_mode IS NULL OR p_mode NOT IN ('off', 'record', 'on') THEN
    RAISE EXCEPTION 'p_mode must be off, record or on' USING ERRCODE = '22023';
  END IF;
  -- A wrong key must give an error, also for off. A key with a row can always stop.
  IF to_regprocedure(format('public.%I(timestamptz, timestamptz, uuid, text)', p_key || '_gate_report')) IS NULL
    AND NOT (p_mode = 'off' AND EXISTS (SELECT 1 FROM feature_releases WHERE feature_key = p_key)) THEN
    RAISE EXCEPTION 'The feature % has no gate report', p_key USING ERRCODE = '22023';
  END IF;
  IF v_reason IS NULL OR length(v_reason) > 500 THEN
    RAISE EXCEPTION 'p_reason must have 1 to 500 characters' USING ERRCODE = '22023';
  END IF;
  -- Two changes at the same time could use the same proof.
  PERFORM lock_feature_modes(p_key);
  SELECT mode INTO v_old FROM feature_releases
  WHERE feature_key = p_key AND restaurant_id IS NOT DISTINCT FROM p_restaurant_id FOR UPDATE;
  SELECT mode INTO v_all FROM feature_releases WHERE feature_key = p_key AND restaurant_id IS NULL;
  SELECT role INTO v_role FROM feature_trials WHERE feature_key = p_key AND restaurant_id = p_restaurant_id;
  v_follows := p_mode = 'on' AND p_restaurant_id IS NOT NULL AND v_all = 'on' AND v_role IS NULL;
  -- The proof of a released feature is from the install that did the trial. An install
  -- with a trial of its own needs its own proof.
  v_released := EXISTS (SELECT 1 FROM feature_status WHERE feature_key = p_key AND status = 'released')
    AND NOT EXISTS (SELECT 1 FROM feature_trials WHERE feature_key = p_key)
    AND NOT EXISTS (SELECT 1 FROM feature_mode_log WHERE feature_key = p_key AND role IS NOT NULL);

  -- The operator chose this off, so the next release must not end it.
  UPDATE feature_releases SET stopped_by_product = false
  WHERE feature_key = p_key AND restaurant_id IS NOT DISTINCT FROM p_restaurant_id AND mode = p_mode AND stopped_by_product;

  v_changes := CASE WHEN v_follows THEN v_old IS NOT NULL ELSE v_old IS DISTINCT FROM p_mode END;
  IF v_changes THEN
    IF p_mode = 'on' AND p_restaurant_id IS NOT NULL AND v_all = 'on' THEN
      NULL;  -- The feature is on for all. The restaurant only ends its own stop.
    ELSIF p_mode = 'on' AND p_restaurant_id IS NULL AND v_released THEN
      NULL;
    ELSIF p_mode <> 'off' AND p_restaurant_id IS NOT NULL AND v_role IS NULL THEN
      RAISE EXCEPTION 'This restaurant is not a trial restaurant of the feature' USING ERRCODE = '55000';
    ELSIF p_mode = 'record' AND v_role = 'demo' THEN
      RAISE EXCEPTION 'The demo restaurant has no mode record' USING ERRCODE = '55000';
    ELSIF p_mode = 'on' AND p_restaurant_id IS NULL THEN
      v_gate := jsonb_build_object('first', feature_gate(p_key, 'first', p_evidence));
    ELSIF p_mode = 'on' AND v_role = 'first' THEN
      v_gate := jsonb_build_object('record', feature_gate(p_key, 'record', p_evidence), 'demo', feature_gate(p_key, 'demo', p_evidence));
      -- A record that starts again makes the old demo old too. mode_since has whole
      -- seconds, so this check reads the rows.
      IF (SELECT f.updated_at FROM feature_releases f JOIN feature_trials t USING (feature_key, restaurant_id)
          WHERE f.feature_key = p_key AND t.role = 'demo')
        < (SELECT updated_at FROM feature_releases WHERE feature_key = p_key AND (restaurant_id = p_restaurant_id OR restaurant_id IS NULL)
           ORDER BY restaurant_id NULLS LAST LIMIT 1) THEN
        v_gate := jsonb_set(v_gate, '{demo}', v_gate->'demo' || jsonb_build_object(
          'ok', false, 'problems', v_gate#>'{demo,problems}' || '["the demo started before the record"]'));
      END IF;
    END IF;
    SELECT string_agg(g.key || ': ' || x.problem, '; ' ORDER BY g.key DESC, x.place) INTO v_failed
    FROM jsonb_each(v_gate) g, jsonb_array_elements_text(g.value->'problems') WITH ORDINALITY x(problem, place);
    IF EXISTS (SELECT 1 FROM jsonb_each(v_gate) g WHERE g.value->'ok' IS DISTINCT FROM 'true'::jsonb) THEN
      RAISE EXCEPTION 'The gate does not pass. %', v_failed USING ERRCODE = '55000';
    END IF;

    PERFORM set_config('app.feature_mode_reason', v_reason, true);
    PERFORM set_config('app.feature_mode_gate', COALESCE(v_gate::text, ''), true);
    IF v_follows THEN
      DELETE FROM feature_releases WHERE feature_key = p_key AND restaurant_id = p_restaurant_id;
    ELSIF v_old IS NULL THEN
      INSERT INTO feature_releases (feature_key, restaurant_id, mode, updated_at) VALUES (p_key, p_restaurant_id, p_mode, clock_timestamp());
    ELSE
      UPDATE feature_releases SET mode = p_mode, updated_at = clock_timestamp(), stopped_by_product = false
      WHERE feature_key = p_key AND restaurant_id IS NOT DISTINCT FROM p_restaurant_id;
    END IF;
    IF p_mode = 'on' AND p_restaurant_id IS NULL THEN
      PERFORM follow_feature_for_all(p_key);
    END IF;
    PERFORM set_config('app.feature_mode_reason', '', true);
    PERFORM set_config('app.feature_mode_gate', '', true);
  END IF;
  RETURN jsonb_build_object(
    'action', CASE WHEN v_changes THEN 'changed' ELSE 'unchanged' END,
    'old_mode', v_old, 'mode', p_mode, 'gate', v_gate,
    'mode_since', (SELECT updated_at FROM feature_releases WHERE feature_key = p_key AND (restaurant_id = p_restaurant_id OR restaurant_id IS NULL)
                   ORDER BY restaurant_id NULLS LAST LIMIT 1),
    -- After off for all, a restaurant with its own row can still have the feature.
    'rows_not_off', (SELECT count(*) FROM feature_releases WHERE feature_key = p_key AND mode <> 'off'));
END $$;

REVOKE ALL ON FUNCTION public.feature_releases_keep_start(), public.log_feature_mode(), public.lock_feature_modes(text), public.follow_feature_for_all(text),
  public.release_feature_to_all(text), public.stop_feature_for_all(text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.feature_gate(text, text, jsonb), public.set_feature_trial(text, text, uuid),
  public.set_feature_mode(text, uuid, text, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.feature_gate(text, text, jsonb), public.set_feature_trial(text, text, uuid),
  public.set_feature_mode(text, uuid, text, text, jsonb) TO service_role;

-- ---------------------------------------------------------------------------
-- 5. punch_reminders is on for all
-- ---------------------------------------------------------------------------

-- The owner turned it on for all in the first install on 2026-12-31. That decision was
-- not for new installs, so this call needs the approval of the owner. The repository has
-- no gate file for it. An install that has on or off keeps its rows.
SELECT public.release_feature_to_all('punch_reminders');
