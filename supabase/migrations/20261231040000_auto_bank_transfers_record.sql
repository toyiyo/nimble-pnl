-- Factory release, step `record`: the first restaurant writes its records of clear
-- bank transfers, and makes no transfer. No other restaurant changes.
-- Rollback: a new migration with the same statement and the mode 'off'.
INSERT INTO public.feature_releases (feature_key, restaurant_id, mode)
SELECT 'auto_bank_transfers', id, 'record' FROM public.restaurants WHERE id = '7c0c76e3-e770-401b-a2a9-c1edd407efed'
ON CONFLICT (feature_key, restaurant_id)
DO UPDATE SET mode = EXCLUDED.mode, updated_at = now();
