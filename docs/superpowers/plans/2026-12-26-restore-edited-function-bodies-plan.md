# Plan: write two edited function bodies again

Design: `docs/superpowers/specs/2026-12-26-restore-edited-function-bodies-design.md`.

1. Extend `supabase/tests/tip_keyword_matching.sql`. Add a tip-named expense
   account. Check the categorized path and the uncategorized path.
2. Extend `supabase/tests/link_invited_employee.test.sql`. Check a shared email
   with an explicit employee id.
3. Put the text of the first commits in a local database. Check that the new
   tests fail and that the md5 values are equal to production.
4. Add `supabase/migrations/20261226183700_restore_edited_function_bodies.sql`.
   Check that the tests pass and that the grants stay the same.
5. Run all checks and open the pull request.

## Check after the deploy

Run this read-only query on production. Each row must show `is_equal = true`.

```sql
SELECT f.sig,
       md5(pg_get_functiondef(f.sig::regprocedure)) = f.expected AS is_equal
FROM (VALUES
  ('public.get_pos_tips_by_date(uuid,date,date)',
   '469e9f041708a9848415383cfb398629'),
  ('public.link_invited_employee(uuid,uuid,uuid,text)',
   'fc2b1f33c8c7f538240b7f735582f4e6')
) AS f(sig, expected);
```

The expected values come from a local PostgreSQL 17.6 database with all the
migrations of `main`, before this change.
