-- Factory release, step `record`: punch reminders write their records for all
-- restaurants, and send no message.
-- Rollback: a new migration with the same statement and the mode 'off'.
INSERT INTO public.feature_releases (feature_key, restaurant_id, mode)
VALUES ('punch_reminders', NULL, 'record')
ON CONFLICT (feature_key) WHERE restaurant_id IS NULL
DO UPDATE SET mode = EXCLUDED.mode, updated_at = now();
