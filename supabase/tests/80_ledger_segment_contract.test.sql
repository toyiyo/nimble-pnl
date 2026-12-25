BEGIN;
SELECT plan(5);
SELECT has_column('public', 'bank_transaction_splits', 'segment_id', 'a split line can name a brand');
SELECT ok(public.resolve_segment(gen_random_uuid(), gen_random_uuid()) IS NULL,
  'the default brand is Shared');
SELECT ok(NOT has_function_privilege('authenticated',
  'public.resolve_segment(uuid,uuid,uuid,uuid,text,text,text)', 'EXECUTE'),
  'a signed-in client cannot call resolve_segment');
SELECT ok(NOT has_function_privilege('anon',
  'public.resolve_segment(uuid,uuid,uuid,uuid,text,text,text)', 'EXECUTE'),
  'an anonymous client cannot call resolve_segment');
SELECT ok(has_function_privilege('service_role',
  'public.resolve_segment(uuid,uuid,uuid,uuid,text,text,text)', 'EXECUTE'),
  'the service role can call resolve_segment');
SELECT * FROM finish();
ROLLBACK;
