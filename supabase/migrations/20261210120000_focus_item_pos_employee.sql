-- D1: store the POS login (Focus OwnerID / OwnerName) on each Focus line item.
-- D2: track a one-time owner backfill per Focus connection.
--
-- The two login columns are nullable with no default, so Postgres adds them
-- without a table rewrite. The lock_timeout stops the ALTER from a long wait
-- behind the sync writers.

SET lock_timeout = '5s';

ALTER TABLE public.focus_order_items
  ADD COLUMN IF NOT EXISTS pos_employee_id text,
  ADD COLUMN IF NOT EXISTS pos_employee_name text;

ALTER TABLE public.focus_connections
  ADD COLUMN IF NOT EXISTS owner_backfill_cursor int NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS owner_backfill_done boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.focus_order_items.pos_employee_id IS
  'Focus OwnerID: the POS login that rang the line. NULL when the datafeed has no OwnerID.';
COMMENT ON COLUMN public.focus_order_items.pos_employee_name IS
  'Focus OwnerName: the name of the POS login that rang the line.';
COMMENT ON COLUMN public.focus_connections.owner_backfill_cursor IS
  'Day offset of the owner backfill. Only the owner backfill writes it.';
COMMENT ON COLUMN public.focus_connections.owner_backfill_done IS
  'True when the owner backfill filled the POS login on all past lines.';
