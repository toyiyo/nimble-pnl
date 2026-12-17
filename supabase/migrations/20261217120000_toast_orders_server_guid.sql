-- Add generated columns to toast_orders for the server GUID and the void flag.
-- Own file: the ALTER rewrites the table under ACCESS EXCLUSIVE.
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE public.toast_orders
  ADD COLUMN IF NOT EXISTS server_guid text
    GENERATED ALWAYS AS (NULLIF(raw_json->'server'->>'guid', '')) STORED,
  ADD COLUMN IF NOT EXISTS order_voided boolean
    GENERATED ALWAYS AS (
      COALESCE((raw_json->>'voided')::boolean, false)
      OR COALESCE((raw_json->>'deleted')::boolean, false)) STORED;
COMMIT;
