-- ============================================================================
-- Tests for the commission helper RPCs (design D4, D5, D7 staff path)
-- Migration: 20261215120200_commission_helper_rpcs.sql
--
-- - list_pos_logins (D4): view:payroll.
-- - list_commission_item_candidates (D5): edit:payroll.
-- - restaurant_has_commissions (D7 staff path): membership only.
--
-- The calls run as the `authenticated` role with JWT claims, so RLS and the
-- capability checks apply as in production.
--
-- Fixture namespace: UUIDs that start with e9000000-...
-- Restaurant R1 has rules, links, and Focus lines.
-- Restaurant R2 has no rule.
-- ============================================================================

BEGIN;
SELECT plan(54);

-- ---------------------------------------------------------------------------
-- Fixtures (inserted as superuser)
-- ---------------------------------------------------------------------------
INSERT INTO auth.users (id, email) VALUES
  ('e9000000-0000-0000-0000-0000000000a1', 'chr-owner@example.test'),
  ('e9000000-0000-0000-0000-0000000000a2', 'chr-accountant@example.test'),
  ('e9000000-0000-0000-0000-0000000000a3', 'chr-chef@example.test'),
  ('e9000000-0000-0000-0000-0000000000a4', 'chr-outsider@example.test')
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.restaurants (id, name) VALUES
  ('e9000000-0000-0000-0000-000000000001', 'Commission Helpers Restaurant'),
  ('e9000000-0000-0000-0000-000000000002', 'Commission Helpers No Rules')
ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name;

INSERT INTO public.user_restaurants (user_id, restaurant_id, role) VALUES
  ('e9000000-0000-0000-0000-0000000000a1', 'e9000000-0000-0000-0000-000000000001', 'owner'),
  ('e9000000-0000-0000-0000-0000000000a1', 'e9000000-0000-0000-0000-000000000002', 'owner'),
  ('e9000000-0000-0000-0000-0000000000a2', 'e9000000-0000-0000-0000-000000000001', 'collaborator_accountant'),
  ('e9000000-0000-0000-0000-0000000000a3', 'e9000000-0000-0000-0000-000000000001', 'chef'),
  ('e9000000-0000-0000-0000-0000000000a3', 'e9000000-0000-0000-0000-000000000002', 'chef')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;

INSERT INTO public.employees (id, restaurant_id, name, position, status, compensation_type, hourly_rate)
VALUES
  ('e9000000-0000-0000-0000-000000000010', 'e9000000-0000-0000-0000-000000000001',
   'Ana Seller', 'Server', 'active', 'hourly', 1000),
  ('e9000000-0000-0000-0000-000000000011', 'e9000000-0000-0000-0000-000000000001',
   'Bea Seller', 'Server', 'active', 'hourly', 1000);

INSERT INTO public.commission_rules (restaurant_id, item_name, rate_type, rate, effective_from) VALUES
  ('e9000000-0000-0000-0000-000000000001', 'Sm Rnd Custom', 'flat', 3, '2026-01-01');

-- Links for R1:
-- - E1: Ana, then Bea from 2026-12-04. The latest version is Bea.
-- - E3: no employee, earns_commission false.
-- - E5: a link with no sale.
INSERT INTO public.pos_employee_links
  (restaurant_id, pos_system, pos_employee_id, pos_employee_name, employee_id, earns_commission, effective_from)
VALUES
  ('e9000000-0000-0000-0000-000000000001', 'focus', 'E1', 'ANA', 'e9000000-0000-0000-0000-000000000010', true,  '-infinity'),
  ('e9000000-0000-0000-0000-000000000001', 'focus', 'E1', 'ANA', 'e9000000-0000-0000-0000-000000000011', true,  '2026-12-04'),
  ('e9000000-0000-0000-0000-000000000001', 'focus', 'E3', 'CAL', NULL,                                   false, '-infinity'),
  ('e9000000-0000-0000-0000-000000000001', 'focus', 'E5', 'EVE', NULL,                                   true,  '-infinity');

INSERT INTO public.focus_orders (restaurant_id, business_date, focus_check_id, is_voided) VALUES
  ('e9000000-0000-0000-0000-000000000001', '2026-11-01', 'C0', false),
  ('e9000000-0000-0000-0000-000000000001', '2026-12-01', 'C1', false),
  ('e9000000-0000-0000-0000-000000000001', '2026-12-02', 'C2', true),
  ('e9000000-0000-0000-0000-000000000001', '2026-12-04', 'C3', false),
  ('e9000000-0000-0000-0000-000000000002', '2026-12-01', 'D1', false);

INSERT INTO public.focus_order_items
  (restaurant_id, business_date, focus_check_id, item_key, name, price,
   parent_key, is_modifier, discount_amount, pos_employee_id, pos_employee_name)
VALUES
  -- Before p_since: out.
  ('e9000000-0000-0000-0000-000000000001', '2026-11-01', 'C0', 'i1', 'Sm Rnd Custom', 37.99, NULL, false, 0, 'E9', 'OLD'),
  -- 2026-12-01, E1 (ANA): Sm Rnd Custom x2 (one with a discount), Wings x1.
  ('e9000000-0000-0000-0000-000000000001', '2026-12-01', 'C1', 'i1', 'Sm Rnd Custom', 37.99, NULL, false, -5, 'E1', 'ANA'),
  ('e9000000-0000-0000-0000-000000000001', '2026-12-01', 'C1', 'i2', '  sm   RND custom ', 37.99, NULL, false, 5, 'E1', 'ANA'),
  ('e9000000-0000-0000-0000-000000000001', '2026-12-01', 'C1', 'i3', 'Wings', 10.00, NULL, false, 0, 'E1', 'ANA'),
  -- Lines that the D3 filter keeps out.
  ('e9000000-0000-0000-0000-000000000001', '2026-12-01', 'C1', 'm1', 'Ranch', 1.00, 'i3', false, 0, 'E1', 'ANA'),
  ('e9000000-0000-0000-0000-000000000001', '2026-12-01', 'C1', 'm2', 'Extra Cheese', 1.00, NULL, true, 0, 'E1', 'ANA'),
  ('e9000000-0000-0000-0000-000000000001', '2026-12-01', 'C1', 'f1', 'Dispatch Fee', 2.00, NULL, false, 0, 'E1', 'ANA'),
  ('e9000000-0000-0000-0000-000000000001', '2026-12-01', 'C1', 'e1', 'End of item', 1.00, NULL, false, 0, 'E1', 'ANA'),
  ('e9000000-0000-0000-0000-000000000001', '2026-12-01', 'C1', 'r1', 'Wings', -10.00, NULL, false, 0, 'E1', 'ANA'),
  ('e9000000-0000-0000-0000-000000000001', '2026-12-01', 'C1', 'z1', 'Wings', 0, NULL, false, 0, 'E1', 'ANA'),
  -- E3 (CAL): Wings x1.
  ('e9000000-0000-0000-0000-000000000001', '2026-12-01', 'C1', 'i4', 'Wings', 10.00, NULL, false, 0, 'E3', 'CAL'),
  -- E4 (DEE): no link. 100% Juice x1. Full comp of Wings (net 0).
  ('e9000000-0000-0000-0000-000000000001', '2026-12-01', 'C1', 'i5', '100% Juice', 4.00, NULL, false, 0, 'E4', 'DEE'),
  ('e9000000-0000-0000-0000-000000000001', '2026-12-01', 'C1', 'i6', 'Wings', 10.00, NULL, false, -10, 'E4', 'DEE'),
  -- No name, and a name longer than 200 characters: no rule can use them,
  -- so they are not candidates.
  ('e9000000-0000-0000-0000-000000000001', '2026-12-01', 'C1', 'n1', NULL, 3.00, NULL, false, 0, NULL, NULL),
  ('e9000000-0000-0000-0000-000000000001', '2026-12-01', 'C1', 'n2', repeat('L', 201), 3.00, NULL, false, 0, NULL, NULL),
  -- No login: not a POS login entry, but the item counts.
  ('e9000000-0000-0000-0000-000000000001', '2026-12-01', 'C1', 'i7', 'Hot_Dog', 5.00, NULL, false, 0, NULL, NULL),
  -- Voided check: out.
  ('e9000000-0000-0000-0000-000000000001', '2026-12-02', 'C2', 'i1', 'Sm Rnd Custom', 37.99, NULL, false, 0, 'E6', 'VOID'),
  -- 2026-12-04, E1 with a new POS name: Sm Rnd Custom x1, Back\slash x1.
  ('e9000000-0000-0000-0000-000000000001', '2026-12-04', 'C3', 'i1', 'Sm Rnd Custom', 37.99, NULL, false, 0, 'E1', 'ANA B'),
  ('e9000000-0000-0000-0000-000000000001', '2026-12-04', 'C3', 'i2', 'Back\slash', 1.00, NULL, false, 0, 'E1', 'ANA B'),
  -- R2.
  ('e9000000-0000-0000-0000-000000000002', '2026-12-01', 'D1', 'i1', 'Pizza', 10.00, NULL, false, 0, 'X1', 'XAN');

-- ---------------------------------------------------------------------------
-- 1-12: function shape and grants
-- ---------------------------------------------------------------------------
SELECT has_function('public', 'list_pos_logins', ARRAY['uuid', 'date', 'text[]', 'date'],
  'list_pos_logins exists with the D4 signature');
SELECT has_function('public', 'list_commission_item_candidates', ARRAY['uuid', 'date', 'text'],
  'list_commission_item_candidates exists with the D5 signature');
SELECT has_function('public', 'restaurant_has_commissions', ARRAY['uuid'],
  'restaurant_has_commissions exists with the D7 signature');

SELECT ok(NOT has_function_privilege('anon', 'public.list_pos_logins(uuid, date, text[], date)', 'EXECUTE'),
  'anon cannot execute list_pos_logins');
SELECT ok(has_function_privilege('authenticated', 'public.list_pos_logins(uuid, date, text[], date)', 'EXECUTE'),
  'authenticated can execute list_pos_logins');
SELECT ok(NOT has_function_privilege('anon', 'public.list_commission_item_candidates(uuid, date, text)', 'EXECUTE'),
  'anon cannot execute list_commission_item_candidates');
SELECT ok(has_function_privilege('authenticated', 'public.list_commission_item_candidates(uuid, date, text)', 'EXECUTE'),
  'authenticated can execute list_commission_item_candidates');
SELECT ok(NOT has_function_privilege('anon', 'public.restaurant_has_commissions(uuid)', 'EXECUTE'),
  'anon cannot execute restaurant_has_commissions');
SELECT ok(has_function_privilege('authenticated', 'public.restaurant_has_commissions(uuid)', 'EXECUTE'),
  'authenticated can execute restaurant_has_commissions');

SELECT is((SELECT p.prosecdef FROM pg_proc p
            WHERE p.oid = 'public.list_pos_logins(uuid, date, text[], date)'::regprocedure),
  false, 'list_pos_logins is SECURITY INVOKER');
SELECT is((SELECT p.prosecdef FROM pg_proc p
            WHERE p.oid = 'public.list_commission_item_candidates(uuid, date, text)'::regprocedure),
  false, 'list_commission_item_candidates is SECURITY INVOKER');
SELECT is((SELECT p.prosecdef::text || '/' || p.provolatile::text || '/' ||
                  COALESCE(array_to_string(p.proconfig, ','), '')
             FROM pg_proc p
            WHERE p.oid = 'public.restaurant_has_commissions(uuid)'::regprocedure),
  'true/s/search_path=""',
  'restaurant_has_commissions is STABLE SECURITY DEFINER with an empty search_path');

-- ---------------------------------------------------------------------------
-- 13-24: list_pos_logins as the owner, no item filter
-- ---------------------------------------------------------------------------
CREATE TEMP TABLE r (k text PRIMARY KEY, v jsonb);
GRANT ALL ON r TO authenticated;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"e9000000-0000-0000-0000-0000000000a1","role":"authenticated"}', true);

INSERT INTO r
SELECT 'all', public.list_pos_logins('e9000000-0000-0000-0000-000000000001', '2026-11-15',
                                     NULL, '2026-12-10');
-- On 2026-12-01, the E1 change to Bea (2026-12-04) is scheduled.
INSERT INTO r
SELECT 'before', public.list_pos_logins('e9000000-0000-0000-0000-000000000001', '2026-11-15',
                                        NULL, '2026-12-01');

SELECT is((SELECT jsonb_typeof(v) FROM r WHERE k = 'all'), 'array',
  'list_pos_logins returns a jsonb array');
SELECT is((SELECT array_agg(x->>'pos_employee_id' ORDER BY x->>'pos_employee_id')
             FROM r, jsonb_array_elements(r.v) x WHERE r.k = 'all'),
  ARRAY['E1', 'E3', 'E4', 'E5'],
  'one entry for each login with a sale since p_since or a link; no NULL, voided, or old login');

CREATE TEMP VIEW lg AS
SELECT x FROM r, jsonb_array_elements(r.v) x WHERE r.k = 'all';

SELECT is((SELECT x->>'pos_employee_name' FROM lg WHERE x->>'pos_employee_id' = 'E1'), 'ANA B',
  'E1 has the latest POS name');
SELECT is((SELECT (x->>'line_count')::int FROM lg WHERE x->>'pos_employee_id' = 'E1'), 5,
  'E1 line_count counts only sold item lines (D3 filter)');
SELECT is((SELECT x->>'last_sale_date' FROM lg WHERE x->>'pos_employee_id' = 'E1'), '2026-12-04',
  'E1 last_sale_date is the latest business date');
SELECT is((SELECT jsonb_build_object('e', x->'employee_id', 'c', x->'earns_commission', 'f', x->'effective_from')
             FROM lg WHERE x->>'pos_employee_id' = 'E1'),
  '{"e": "e9000000-0000-0000-0000-000000000011", "c": true, "f": "2026-12-04"}'::jsonb,
  'E1 shows the link version in effect on p_today');
SELECT is((SELECT jsonb_build_object('e', x->'employee_id', 'f', x->'effective_from', 'n', x->'next_change')
             FROM r, jsonb_array_elements(r.v) x
            WHERE r.k = 'before' AND x->>'pos_employee_id' = 'E1'),
  '{"e": "e9000000-0000-0000-0000-000000000010", "f": "-infinity",
    "n": {"employee_id": "e9000000-0000-0000-0000-000000000011", "earns_commission": true,
          "effective_from": "2026-12-04"}}'::jsonb,
  'before a scheduled version, E1 shows the active version and the scheduled one as next_change');
SELECT is((SELECT x->'next_change' FROM lg WHERE x->>'pos_employee_id' = 'E1'), 'null'::jsonb,
  'after the scheduled version starts, next_change is null');
SELECT is((SELECT jsonb_build_object('e', x->'employee_id', 'c', x->'earns_commission')
             FROM lg WHERE x->>'pos_employee_id' = 'E3'),
  '{"e": null, "c": false}'::jsonb,
  'E3 shows a link with no employee and earns_commission false');
SELECT is((SELECT jsonb_build_object('n', x->'pos_employee_name', 'l', x->'line_count',
                                     'd', x->'last_sale_date', 'e', x->'employee_id',
                                     'c', x->'earns_commission', 'f', x->'effective_from')
             FROM lg WHERE x->>'pos_employee_id' = 'E4'),
  '{"n": "DEE", "l": 2, "d": "2026-12-01", "e": null, "c": null, "f": null}'::jsonb,
  'E4 has sales and no link version');
SELECT is((SELECT jsonb_build_object('n', x->'pos_employee_name', 'l', x->'line_count',
                                     'd', x->'last_sale_date', 'f', x->'effective_from')
             FROM lg WHERE x->>'pos_employee_id' = 'E5'),
  '{"n": "EVE", "l": 0, "d": null, "f": "-infinity"}'::jsonb,
  'E5 has a link and no sale: the link name, line_count 0');

SELECT is(public.list_pos_logins('e9000000-0000-0000-0000-000000000002', '2026-11-15'),
  '[{"pos_system": "focus", "pos_employee_id": "X1", "pos_employee_name": "XAN", "line_count": 1,
     "last_sale_date": "2026-12-01", "employee_id": null, "earns_commission": null,
     "effective_from": null, "next_change": null}]'::jsonb,
  'R2 shows only its own login (restaurant isolation)');

-- ---------------------------------------------------------------------------
-- 23-26: list_pos_logins with p_item_names
-- ---------------------------------------------------------------------------
SELECT is((SELECT jsonb_agg(jsonb_build_object('id', x->'pos_employee_id', 'l', x->'line_count')
                            ORDER BY x->>'pos_employee_id')
             FROM jsonb_array_elements(public.list_pos_logins(
                    'e9000000-0000-0000-0000-000000000001', '2026-11-15',
                    ARRAY['SM RND CUSTOM'])) x),
  '[{"id": "E1", "l": 3}]'::jsonb,
  'p_item_names keeps only logins that sold the items, by item key, and counts those lines');
SELECT is((SELECT array_agg(x->>'pos_employee_id' ORDER BY x->>'pos_employee_id')
             FROM jsonb_array_elements(public.list_pos_logins(
                    'e9000000-0000-0000-0000-000000000001', '2026-11-15',
                    ARRAY['Wings', '100% Juice'])) x),
  ARRAY['E1', 'E3', 'E4'],
  'p_item_names with two items; a full comp still counts as a sold line');
SELECT is(public.list_pos_logins('e9000000-0000-0000-0000-000000000001', '2026-11-15',
            ARRAY['No Such Item']),
  '[]'::jsonb, 'p_item_names with no sale gives an empty array');
SELECT is(public.list_pos_logins('e9000000-0000-0000-0000-000000000001', '2026-11-15',
            ARRAY[]::text[]),
  '[]'::jsonb, 'an empty p_item_names gives an empty array');

-- ---------------------------------------------------------------------------
-- 27-34: list_commission_item_candidates as the owner
-- ---------------------------------------------------------------------------
SELECT is(public.list_commission_item_candidates('e9000000-0000-0000-0000-000000000001', '2026-11-15'),
  '[{"item_name": "Sm Rnd Custom", "quantity": 3, "net_sales": 103.97},
    {"item_name": "Wings",         "quantity": 2, "net_sales": 20.00},
    {"item_name": "100% Juice",    "quantity": 1, "net_sales": 4.00},
    {"item_name": "Back\\slash",   "quantity": 1, "net_sales": 1.00},
    {"item_name": "Hot_Dog",       "quantity": 1, "net_sales": 5.00}]'::jsonb,
  'candidates: one entry for each item key, D3 filter, highest quantity first');
SELECT ok(NOT EXISTS (
            SELECT 1
              FROM jsonb_array_elements(public.list_commission_item_candidates(
                     'e9000000-0000-0000-0000-000000000001', '2026-11-15')) x
             WHERE jsonb_typeof(x->'item_name') <> 'string'
                OR length(x->>'item_name') > 200),
  'candidates leave out a line with no name and a name of more than 200 characters');
SELECT is((SELECT jsonb_agg(x->'item_name')
             FROM jsonb_array_elements(public.list_commission_item_candidates(
                    'e9000000-0000-0000-0000-000000000001', '2026-11-15', 'rnd')) x),
  '["Sm Rnd Custom"]'::jsonb, 'p_search is a substring and ignores case');
SELECT is(public.list_commission_item_candidates('e9000000-0000-0000-0000-000000000001', '2026-11-15', '%'),
  '[{"item_name": "100% Juice", "quantity": 1, "net_sales": 4.00}]'::jsonb,
  'p_search escapes %');
SELECT is((SELECT jsonb_agg(x->'item_name')
             FROM jsonb_array_elements(public.list_commission_item_candidates(
                    'e9000000-0000-0000-0000-000000000001', '2026-11-15', '_')) x),
  '["Hot_Dog"]'::jsonb, 'p_search escapes _');
SELECT is((SELECT jsonb_agg(x->'item_name')
             FROM jsonb_array_elements(public.list_commission_item_candidates(
                    'e9000000-0000-0000-0000-000000000001', '2026-11-15', E'\\')) x),
  '["Back\\slash"]'::jsonb, 'p_search escapes the backslash');
SELECT is(jsonb_array_length(public.list_commission_item_candidates(
            'e9000000-0000-0000-0000-000000000001', '2026-11-15', '   ')), 5,
  'a blank p_search is no filter');

RESET ROLE;
-- 60 more distinct items for the cap of 50.
INSERT INTO public.focus_order_items
  (restaurant_id, business_date, focus_check_id, item_key, name, price,
   parent_key, is_modifier, discount_amount, pos_employee_id, pos_employee_name)
SELECT 'e9000000-0000-0000-0000-000000000001', '2026-12-04', 'C3', 'cap' || g,
       'Cap Item ' || g, 1.00, NULL, false, 0, 'E1', 'ANA B'
  FROM generate_series(1, 60) g;
SET LOCAL ROLE authenticated;

SELECT is(jsonb_array_length(public.list_commission_item_candidates(
            'e9000000-0000-0000-0000-000000000001', '2026-11-15')), 50,
  'list_commission_item_candidates returns at most 50 names');
SELECT is((public.list_commission_item_candidates(
            'e9000000-0000-0000-0000-000000000001', '2026-11-15'))->0->>'item_name',
  'Sm Rnd Custom', 'the cap keeps the highest quantity first');

-- ---------------------------------------------------------------------------
-- 35-38: capability checks
-- ---------------------------------------------------------------------------
SELECT throws_ok($$ SELECT public.list_pos_logins('e9000000-0000-0000-0000-000000000001', NULL) $$,
  '22023', NULL, 'list_pos_logins rejects a NULL p_since');
SELECT throws_ok($$ SELECT public.list_pos_logins('e9000000-0000-0000-0000-000000000001', '2026-11-15',
                     ARRAY(SELECT 'Item ' || g FROM generate_series(1, 501) g)) $$,
  '22023', NULL, 'list_pos_logins rejects more than 500 item names');
SELECT throws_ok($$ SELECT public.list_commission_item_candidates('e9000000-0000-0000-0000-000000000001', '2026-11-15',
                     repeat('x', 201)) $$,
  '22023', NULL, 'list_commission_item_candidates rejects a search over 200 characters');

-- The accountant has view:payroll but not edit:payroll.
SELECT set_config('request.jwt.claims',
  '{"sub":"e9000000-0000-0000-0000-0000000000a2","role":"authenticated"}', true);
SELECT is(jsonb_array_length(public.list_pos_logins('e9000000-0000-0000-0000-000000000001', '2026-11-15')), 4,
  'a view:payroll member can call list_pos_logins');
SELECT throws_ok($$ SELECT public.list_commission_item_candidates('e9000000-0000-0000-0000-000000000001', '2026-11-15') $$,
  '42501', NULL, 'list_commission_item_candidates needs edit:payroll');

-- The chef has neither.
SELECT set_config('request.jwt.claims',
  '{"sub":"e9000000-0000-0000-0000-0000000000a3","role":"authenticated"}', true);
SELECT throws_ok($$ SELECT public.list_pos_logins('e9000000-0000-0000-0000-000000000001', '2026-11-15') $$,
  '42501', NULL, 'list_pos_logins needs view:payroll');

-- ---------------------------------------------------------------------------
-- 39-44: restaurant_has_commissions
-- ---------------------------------------------------------------------------
SELECT is(public.restaurant_has_commissions('e9000000-0000-0000-0000-000000000001'), true,
  'a staff member (chef) sees true for a restaurant with rules');
SELECT is(public.restaurant_has_commissions('e9000000-0000-0000-0000-000000000002'), false,
  'a staff member (chef) sees false for a restaurant with no rule');

SELECT set_config('request.jwt.claims',
  '{"sub":"e9000000-0000-0000-0000-0000000000a1","role":"authenticated"}', true);
SELECT is(public.restaurant_has_commissions('e9000000-0000-0000-0000-000000000001'), true,
  'the owner sees true');

SELECT set_config('request.jwt.claims',
  '{"sub":"e9000000-0000-0000-0000-0000000000a4","role":"authenticated"}', true);
SELECT is(public.restaurant_has_commissions('e9000000-0000-0000-0000-000000000001'), false,
  'a non-member sees false');
SELECT is(public.restaurant_has_commissions(NULL), false,
  'a NULL restaurant gives false');

-- ---------------------------------------------------------------------------
-- Toast as a second POS. Restaurant R3 has a Focus login '17' and a Toast
-- server '17'.
-- ---------------------------------------------------------------------------
RESET ROLE;
INSERT INTO public.restaurants (id, name) VALUES
  ('e9000000-0000-0000-0000-000000000003', 'Commission Helpers Toast')
ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name;
INSERT INTO public.user_restaurants (user_id, restaurant_id, role) VALUES
  ('e9000000-0000-0000-0000-0000000000a1', 'e9000000-0000-0000-0000-000000000003', 'owner')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;
INSERT INTO public.focus_orders (restaurant_id, business_date, focus_check_id, is_voided) VALUES
  ('e9000000-0000-0000-0000-000000000003', '2026-12-01', 'F1', false);
INSERT INTO public.focus_order_items
  (restaurant_id, business_date, focus_check_id, item_key, name, price,
   parent_key, is_modifier, discount_amount, pos_employee_id, pos_employee_name)
VALUES
  ('e9000000-0000-0000-0000-000000000003', '2026-12-01', 'F1', 'i1', 'Focus Pie', 10.00, NULL, false, 0, '17', 'FOCUS SEVENTEEN');
INSERT INTO public.toast_employees (restaurant_id, toast_employee_guid, display_name) VALUES
  ('e9000000-0000-0000-0000-000000000003', '17', 'Toast Seventeen');
INSERT INTO public.toast_orders
  (id, restaurant_id, toast_order_guid, toast_restaurant_guid, order_date, raw_json) VALUES
  ('e9000000-0000-0000-0000-0000000000d1', 'e9000000-0000-0000-0000-000000000003', 'T1', 'tr', '2026-12-01',
   '{"server": {"guid": "17"}}'),
  ('e9000000-0000-0000-0000-0000000000d2', 'e9000000-0000-0000-0000-000000000003', 'T2', 'tr', '2026-12-01',
   '{"server": {"guid": "99"}, "voided": true}');
INSERT INTO public.toast_order_items
  (restaurant_id, toast_order_id, toast_order_guid, toast_item_guid, item_name, quantity, total_price, is_voided, discount_amount) VALUES
  ('e9000000-0000-0000-0000-000000000003', 'e9000000-0000-0000-0000-0000000000d1', 'T1', 'g1', 'Toast Pie', 2, 20.00, false, 0),
  ('e9000000-0000-0000-0000-000000000003', 'e9000000-0000-0000-0000-0000000000d1', 'T1', 'g2', 'Toast Void Item', 1, 9.00, true, 0),
  ('e9000000-0000-0000-0000-000000000003', 'e9000000-0000-0000-0000-0000000000d2', 'T2', 'g1', 'Toast Voided Order Item', 1, 9.00, false, 0);
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  '{"sub":"e9000000-0000-0000-0000-0000000000a1","role":"authenticated"}', true);

CREATE TEMP TABLE r3 (v jsonb);
GRANT ALL ON r3 TO authenticated;
INSERT INTO r3 SELECT public.list_pos_logins('e9000000-0000-0000-0000-000000000003', '2026-11-15', NULL, '2026-12-10');

SELECT is((SELECT count(*)::int FROM r3, jsonb_array_elements(r3.v) x), 2,
  'list_pos_logins returns Focus 17 and Toast 17 as two rows');
SELECT is((SELECT array_agg(x->>'pos_system' ORDER BY x->>'pos_system') FROM r3, jsonb_array_elements(r3.v) x),
  ARRAY['focus', 'toast'], 'each list_pos_logins row has its pos_system');
SELECT is((SELECT x->>'pos_employee_name' FROM r3, jsonb_array_elements(r3.v) x WHERE x->>'pos_system' = 'toast'),
  'Toast Seventeen', 'the Toast row name comes from toast_employees');
SELECT is((SELECT (x->>'line_count')::int FROM r3, jsonb_array_elements(r3.v) x WHERE x->>'pos_system' = 'toast'),
  1, 'Toast line_count skips a voided item and a voided order');
SELECT ok((SELECT bool_or(x->>'item_name' = 'Toast Pie')
             FROM jsonb_array_elements(public.list_commission_item_candidates(
                    'e9000000-0000-0000-0000-000000000003', '2026-11-15')) x),
  'list_commission_item_candidates includes a Toast item name');

RESET ROLE;
SELECT ok(NOT EXISTS (
  SELECT 1 FROM pg_proc p
   WHERE p.proname IN ('list_pos_logins', 'list_commission_item_candidates', 'restaurant_has_commissions')
     AND p.pronamespace = 'public'::regnamespace
     AND p.oid NOT IN ('public.list_pos_logins(uuid, date, text[], date)'::regprocedure,
                       'public.list_commission_item_candidates(uuid, date, text)'::regprocedure,
                       'public.restaurant_has_commissions(uuid)'::regprocedure)),
  'no other overload of the helper RPCs exists');

SELECT * FROM finish();
ROLLBACK;
