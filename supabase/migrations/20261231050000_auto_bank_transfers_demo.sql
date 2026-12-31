-- Factory release, step `demo`: the demo restaurant records its clear bank transfers.
-- The first restaurant keeps the mode record. No other restaurant changes.
-- Rollback: a new migration with the same statement and the mode 'off'.
INSERT INTO public.feature_releases (feature_key, restaurant_id, mode)
SELECT 'auto_bank_transfers', id, 'on' FROM public.restaurants WHERE id = '0a1812a5-33f8-4861-a9d1-801048712875'
ON CONFLICT (feature_key, restaurant_id)
DO UPDATE SET mode = EXCLUDED.mode, updated_at = now();
