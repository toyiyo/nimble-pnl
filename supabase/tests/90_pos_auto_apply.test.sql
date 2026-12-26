-- In the background only a point of sale rule with auto_apply on runs. A user who
-- applies rules by hand applies all active rules. Invented data only.
-- Design: docs/accounting/packages/10-ai.md, "Point of sale rules".
BEGIN;
SELECT plan(26);
SET LOCAL role TO postgres;
INSERT INTO auth.users (id, email) VALUES ('99100000-0000-0000-0000-000000000001', 'posauto-owner@example.com');
INSERT INTO restaurants (id, name) VALUES
  ('99100000-0000-0000-0000-0000000000a1', 'POS Auto A'), ('99100000-0000-0000-0000-0000000000b1', 'POS Auto B');
INSERT INTO user_restaurants (user_id, restaurant_id, role) VALUES
  ('99100000-0000-0000-0000-000000000001', '99100000-0000-0000-0000-0000000000a1', 'owner'),
  ('99100000-0000-0000-0000-000000000001', '99100000-0000-0000-0000-0000000000b1', 'owner')
ON CONFLICT (user_id, restaurant_id) DO UPDATE SET role = EXCLUDED.role;
INSERT INTO chart_of_accounts (id, restaurant_id, account_code, account_name, account_type, account_subtype, normal_balance) VALUES
  ('99100000-0000-0000-0000-00000000ac01', '99100000-0000-0000-0000-0000000000a1', '4000', 'Food Sales', 'revenue', 'food_sales', 'credit'),
  ('99100000-0000-0000-0000-00000000ac02', '99100000-0000-0000-0000-0000000000a1', '4010', 'Drink Sales', 'revenue', 'beverage_sales', 'credit'),
  ('99100000-0000-0000-0000-00000000ac03', '99100000-0000-0000-0000-0000000000b1', '4000', 'Food Sales', 'revenue', 'food_sales', 'credit')
ON CONFLICT (restaurant_id, account_code) DO NOTHING;
CREATE FUNCTION pg_temp.id(n int) RETURNS uuid LANGUAGE sql AS $$ SELECT ('99100000-0000-0000-0000-00000001' || lpad(n::text, 4, '0'))::uuid $$;
CREATE FUNCTION pg_temp.sale(n int, item text, rest text DEFAULT 'a1') RETURNS void LANGUAGE sql AS $$
  INSERT INTO unified_sales (id, restaurant_id, pos_system, external_order_id, item_name, quantity, sale_date, total_price)
  VALUES (pg_temp.id(n), ('99100000-0000-0000-0000-0000000000' || rest)::uuid, 'toast', 'posauto_' || n, item, 1, '2026-03-05', 10) $$;
CREATE FUNCTION pg_temp.rule(n int, item text, d text, auto boolean, split boolean DEFAULT false, prio int DEFAULT 0, rest text DEFAULT 'a1') RETURNS void LANGUAGE sql AS $$
  INSERT INTO categorization_rules (id, restaurant_id, rule_name, applies_to, item_name_pattern, item_name_match_type, category_id, auto_apply, priority, is_split_rule, split_categories, created_at, updated_at)
  VALUES (pg_temp.id(1000 + n), ('99100000-0000-0000-0000-0000000000' || rest)::uuid, item || n, 'pos_sales', item, 'contains',
    CASE WHEN split THEN NULL WHEN rest = 'b1' THEN '99100000-0000-0000-0000-00000000ac03'::uuid ELSE '99100000-0000-0000-0000-00000000ac01'::uuid END, auto, prio, split,
    CASE WHEN split THEN '[{"category_id":"99100000-0000-0000-0000-00000000ac01","percentage":60},{"category_id":"99100000-0000-0000-0000-00000000ac02","percentage":40}]'::jsonb END,
    d::timestamptz, d::timestamptz) $$;
CREATE FUNCTION pg_temp.done(n int) RETURNS text LANGUAGE sql AS $$
  SELECT CASE WHEN is_split THEN 'split' WHEN is_categorized AND category_id IS NOT NULL THEN 'category' WHEN is_categorized THEN 'broken' ELSE 'open' END
  FROM unified_sales WHERE id = pg_temp.id(n) $$;
CREATE FUNCTION pg_temp.jwt(on_ boolean) RETURNS text LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims', CASE WHEN on_ THEN '{"sub":"99100000-0000-0000-0000-000000000001","role":"authenticated"}' ELSE '' END, true) $$;

-- The sales are older than the rules, so only the sweep can reach them.
SELECT pg_temp.sale(1, 'Taco'), pg_temp.sale(2, 'Soda'), pg_temp.sale(3, 'Combo'), pg_temp.sale(4, 'Platter'), pg_temp.sale(5, 'Nothing'), pg_temp.sale(6, 'Pie');
SELECT pg_temp.rule(1, 'Taco', '2026-01-02', true), pg_temp.rule(2, 'Soda', '2026-01-01', false),
       pg_temp.rule(3, 'Combo', '2026-01-01', false, true), pg_temp.rule(4, 'Platter', '2026-01-01', true, true),
       pg_temp.rule(5, 'Pie', '2026-01-01', false, false, 9), pg_temp.rule(6, 'Pie', '2026-01-01', true);
SELECT pg_temp.jwt(false);
SELECT drain_categorization_backlog();
SELECT is(pg_temp.done(1), 'category', 'background: a rule that is on applies');
SELECT is(pg_temp.done(2), 'open', 'background: a rule that is off applies nothing');
SELECT is(pg_temp.done(3), 'open', 'background: a split rule that is off applies nothing');
SELECT is(pg_temp.done(4), 'split', 'background: a split rule that is on applies');
SELECT is(pg_temp.done(6), 'category', 'background: a rule that is off does not hide a rule that is on');

-- A register sync that a user starts is not a request to apply rules.
SELECT pg_temp.jwt(true);
SELECT is((SELECT applied_count FROM apply_rules_to_pos_sales_internal('99100000-0000-0000-0000-0000000000a1', 100)), 0, 'a sync that a user starts applies no rule that is off');

-- The insert triggers
SELECT pg_temp.sale(11, 'Taco'), pg_temp.sale(12, 'Soda'), pg_temp.sale(13, 'Combo'), pg_temp.sale(14, 'Platter'), pg_temp.sale(15, 'Pie');
SELECT is(pg_temp.done(11), 'category', 'insert: a rule that is on applies');
SELECT is(pg_temp.done(12), 'open', 'insert: a rule that is off applies nothing');
SELECT is(pg_temp.done(13), 'open', 'insert: a split rule that is off applies nothing');
SELECT is(pg_temp.done(14), 'open', 'insert: a split rule that is on leaves the sale for the sweep');
SELECT is(pg_temp.done(15), 'category', 'insert: a rule that is off does not hide a rule that is on');
SELECT ok(NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'unified_sales'::regclass AND tgname = 'trigger_auto_apply_pos_split_rules'), 'no older split trigger applies a rule on insert');
SELECT is((SELECT count(*)::int FROM pg_trigger WHERE tgname = 'trigger_auto_apply_bank_split_rules'), 0, 'no older split trigger is on the bank lines');
SELECT is((SELECT count(*)::int FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname LIKE 'apply\_split\_rule\_to\_%' AND has_function_privilege('authenticated', oid, 'EXECUTE')), 0, 'a client calls no older split helper');

-- The background stamp is newer than the rules that are off. The manual run must still see the sales.
SELECT pg_temp.jwt(false);
SELECT drain_categorization_backlog();
SELECT is((SELECT count(*)::int FROM unified_sales WHERE id IN (pg_temp.id(2), pg_temp.id(5)) AND rules_evaluated_at = '2026-01-02'::timestamptz), 2, 'the background run stamps the open sales');
SELECT pg_temp.jwt(true);
SELECT is((SELECT applied_count FROM apply_rules_to_pos_sales('99100000-0000-0000-0000-0000000000a1', 100)), 4, 'by hand: all active rules apply');
SELECT is(pg_temp.done(2) || '/' || pg_temp.done(3) || '/' || pg_temp.done(12) || '/' || pg_temp.done(13), 'category/split/category/split', 'by hand: also a rule and a split rule that are off');
SELECT is((SELECT total_count FROM apply_rules_to_pos_sales('99100000-0000-0000-0000-0000000000a1', 100)), 0, 'by hand: a second run claims nothing, so the loop of the screen ends');

-- Off to on
SELECT pg_temp.jwt(false);
SELECT pg_temp.sale(21, 'Soda');
SELECT drain_categorization_backlog();
SELECT is(pg_temp.done(21), 'open', 'the sweep reads the sale and leaves it');
UPDATE categorization_rules SET auto_apply = true WHERE id = pg_temp.id(1002);
SELECT drain_categorization_backlog();
SELECT is(pg_temp.done(21), 'category', 'the switch from off to on applies the rule in the next sweep');

-- A changed sale is due again for the two kinds of run.
UPDATE unified_sales SET item_name = 'Combo' WHERE id = pg_temp.id(5);
SELECT is(pg_temp.done(5), 'open', 'a changed sale stays open');
SELECT pg_temp.jwt(true);
SELECT is((SELECT applied_count FROM apply_rules_to_pos_sales('99100000-0000-0000-0000-0000000000a1', 100)), 1, 'by hand: a changed sale is due again');

-- Only rules that are off
SELECT pg_temp.sale(31, 'Soda', 'b1');
SELECT pg_temp.rule(7, 'Soda', '2026-01-01', false, false, 0, 'b1');
SELECT is((SELECT applied_count || '/' || total_count FROM apply_rules_to_pos_sales_internal('99100000-0000-0000-0000-0000000000b1', 100)), '0/0', 'with only rules that are off, the background run claims nothing');
SELECT is(categorization_rules_watermark('99100000-0000-0000-0000-0000000000b1', 'pos_sales', true), NULL, 'the background watermark reads only the rules that are on');
SELECT is(categorization_rules_watermark('99100000-0000-0000-0000-0000000000b1', 'pos_sales'), '2026-01-01'::timestamptz, 'the manual watermark reads all active rules');

-- A rule with only a bank condition says nothing about a sale. It must not take each sale.
INSERT INTO categorization_rules (restaurant_id, rule_name, applies_to, description_pattern, description_match_type, category_id, auto_apply) VALUES
  ('99100000-0000-0000-0000-0000000000b1', 'Bank text', 'both', 'DEMO RENT', 'contains', '99100000-0000-0000-0000-00000000ac03', true);
SELECT pg_temp.sale(32, 'Cake', 'b1');
SELECT is(pg_temp.done(32), 'open', 'a rule with only a bank description takes no sale');
SELECT * FROM finish();
ROLLBACK;
