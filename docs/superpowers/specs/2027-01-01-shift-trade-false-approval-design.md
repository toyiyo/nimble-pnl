# Shift trades: nobody can write a false approval

Date: 2027-01-01. Status: approved by the owner.

## Problem

The self-service INSERT policy checks only the employee and the restaurant
(`supabase/migrations/20260105000000_fix_shift_trades_rls.sql:8-24`). The insert
trigger checks the shift holder and the trade deadline
(`supabase/migrations/20261220120200_shift_trade_holder_checks.sql:494-553`).
Neither checks the status. An employee can write a trade with status `approved`,
any accepter, and a manager note. The trade notifier then sends a false approval.

No employee UPDATE policy exists
(`supabase/migrations/20261220120200_shift_trade_holder_checks.sql:561`), so the
INSERT is the only direct path for an employee.

A second path exists for the owner of any other restaurant. The manager UPDATE
policy has `WITH CHECK (true)`
(`supabase/migrations/20260821120000_trade_approval_area_grant.sql:280-286`). The
owner can post a trade in their own restaurant and change its `restaurant_id` to
another restaurant, with status `approved`.

## Fix

UPDATE policy: the new row must also be in a restaurant where the user has
`edit:scheduling`.

INSERT policy: `status = 'open'`, and no accepter, reviewer, review time,
manager note, or cancel reason.

- The app sends none of these columns (`src/hooks/useShiftTrades.ts:365-368`).
- The manager path and the accept, approve, reject, and cancel paths use
  `SECURITY DEFINER` functions, so the policy does not limit them.
- `ALTER POLICY` changes the rule in one step. There is no moment without a
  policy.
- The change does not touch the rows that exist.

One E2E test wrote a `pending_approval` trade directly. It now posts an open
trade and then sets the accepter as a manager.

## Not in this change

`send-shift-trade-notification` does not check the status for `approved`, so a
caller can send a false notice for a pending trade. Pull request 962 fixes it
with a 409 answer.

## Tests

- pgTAP: an open trade passes. A trade with another status, an accepter, or a
  review field is refused. The manager RPC still works.
  A manager cannot move a trade to another restaurant.
- Playwright: the trade specs.
