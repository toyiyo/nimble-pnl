import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { checkMigration, evaluate } from '../../dev-tools/factory-gate.mjs';

// The factory gate decides if Claude can merge a PR without the owner. Each
// test here is a way to hide a data change, to change the gate, or to turn a
// feature on without proof.

const OTHER = '33333333-3333-4333-8333-333333333333';
const MIGRATION = 'supabase/migrations/20270102000000_new.sql';
const OLD_MIGRATION = 'supabase/migrations/20270101000000_old.sql';
type Files = Record<string, string>;
type Entry = { status: string; path: string; from?: string };

const reader = (files: Files) => (file: string) => files[file] ?? null;

const input = (files: Entry[], base: Files, head: Files) => ({
  files,
  readBase: reader(base),
  readHead: reader(head),
  listBase: (directory: string) => Object.keys(base).filter((file) => file.startsWith(directory)),
  readAttributes: (): string[] => [],
});

function run(files: Entry[], { base = {}, head = {} }: { base?: Files; head?: Files } = {}) {
  return evaluate(input(files, base, head));
}

/** Evaluate one new migration, with more files at the base and at the head. */
function runMigration(sql: string, { base = {}, head = {} }: { base?: Files; head?: Files } = {}) {
  return run([{ status: 'A', path: MIGRATION }], { base, head: { ...base, ...head, [MIGRATION]: sql } });
}

const TURN_OFF = "SELECT public.stop_feature_for_all('punch_reminders');";
const TURN_ON = "SELECT public.release_feature_to_all('punch_reminders');";

describe('evaluate: migrations', () => {
  it('passes an additive migration', () => {
    const result = runMigration(`
      -- A new table. DROP TABLE in a comment is not a statement.
      BEGIN;
      CREATE TABLE IF NOT EXISTS public.notes (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        total numeric(10, 2) GENERATED ALWAYS AS (1 + 1) STORED,
        body text NOT NULL DEFAULT 'a; DELETE FROM x'
      );
      CREATE INDEX IF NOT EXISTS idx_notes_body ON public.notes USING btree (lower(body)) WHERE body IS NOT NULL;
      CREATE UNIQUE INDEX uq_notes ON notes (id, body);
      ALTER TABLE public.notes ENABLE ROW LEVEL SECURITY;
      ALTER TABLE ONLY public.shifts
        ADD COLUMN IF NOT EXISTS note_id uuid REFERENCES public.notes(id) ON DELETE SET NULL,
        ADD COLUMN kind text NOT NULL DEFAULT 'a' CHECK (kind IN ('a', 'b')),
        ADD COLUMN added_at timestamptz DEFAULT now();
      CREATE FUNCTION public.f() RETURNS void LANGUAGE plpgsql AS $fn$
      BEGIN
        UPDATE public.notes SET body = 'x';
      END;
      $fn$;
      COMMENT ON TABLE public.notes IS 'Notes';
      REVOKE ALL ON public.notes FROM anon, authenticated;
      GRANT ALL ON public.notes TO service_role;
      COMMIT;`);
    expect(result).toEqual({ ok: true, problems: [] });
  });

  it.each([
    ['DROP TABLE public.shifts'],
    ['DELETE FROM public.shifts'],
    ['UPDATE public.shifts SET notes = NULL'],
    ['TRUNCATE public.shifts'],
    ['DO $$ BEGIN DELETE FROM public.shifts; END $$'],
    ['CREATE OR REPLACE FUNCTION public.f() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$'],
    ['CREATE POLICY p ON public.shifts FOR SELECT USING (true)'],
    ['GRANT SELECT ON public.shifts TO authenticated'],
    ['GRANT SELECT ON public.shifts TO authenticated, service_role'],
    ['GRANT SELECT ON public.shifts TO service_role, authenticated'],
    ['GRANT SELECT ON public.shifts TO service_role WITH GRANT OPTION'],
    ['INSERT INTO public.shifts DEFAULT VALUES'],
    ['SELECT public.delete_all()'],
    ['WITH d AS (DELETE FROM public.shifts RETURNING 1) SELECT 1'],
    ['ALTER TABLE public.shifts DROP COLUMN notes'],
    ['ALTER TABLE public.shifts ADD COLUMN a int, DROP COLUMN notes'],
    ['ALTER TABLE public.shifts DISABLE ROW LEVEL SECURITY'],
  ])('fails %s', (sql) => {
    const result = runMigration(`CREATE TABLE a (id int);\n${sql};`);
    expect(result.ok).toBe(false);
    expect(result.problems).toHaveLength(1);
    expect(result.problems[0]).toContain(MIGRATION);
    expect(result.problems[0]).toContain(sql.slice(0, 15));
  });

  // Postgres runs these expressions during the migration. Thus a function call
  // can hide a data change in a statement that starts with an allowed word.
  it.each([
    ['CREATE TABLE a AS SELECT public.delete_all()'],
    ['CREATE TABLE a (x) AS SELECT public.delete_all()'],
    ['ALTER TABLE public.shifts ADD COLUMN a int DEFAULT public.delete_all()'],
    ['ALTER TABLE public.shifts ADD COLUMN a int DEFAULT delete_all()'],
    ['ALTER TABLE public.shifts ADD COLUMN a int DEFAULT "now"()'],
    ['ALTER TABLE public.shifts ADD COLUMN a int CHECK (shifts.delete_all > 0)'],
    ['CREATE INDEX i ON public.shifts (delete_all(id))'],
  ])('fails code that runs in %s', (sql) => {
    expect(runMigration(sql).ok).toBe(false);
  });

  // In JavaScript, the long s in upper case is `S`. In Postgres, it stays a
  // different letter, thus these are other names.
  it('fails a name with a letter that is only similar to ASCII', () => {
    expect(runMigration('GRANT ALL ON public.shifts TO \u017fervice_role').ok).toBe(false);
    expect(runMigration('ALTER TABLE public.shifts ADD COLUMN a int DEFAULT ab\u017f(1)').ok).toBe(false);
  });

  it('fails a new function with the name of a built-in function that the gate permits', () => {
    expect(runMigration('CREATE FUNCTION lower(a uuid) RETURNS text LANGUAGE sql AS $$ SELECT 1 $$').ok).toBe(false);
  });

  it('fails a statement that a comment tries to hide', () => {
    expect(runMigration('/* a /* b */ c */ DROP TABLE x;').ok).toBe(false);
    expect(runMigration('-- a\rDROP TABLE x;').ok).toBe(false);
    expect(runMigration("CREATE TABLE a (b text DEFAULT '/*'); DROP TABLE x; -- */").ok).toBe(false);
  });

  it('fails SQL that the parser cannot read', () => {
    const result = runMigration("COMMENT ON TABLE a IS 'abc");
    expect(result.ok).toBe(false);
    expect(result.problems[0]).toContain(MIGRATION);
  });

  it('fails a new migration that the gate cannot read', () => {
    expect(run([{ status: 'A', path: MIGRATION }]).ok).toBe(false);
  });

  it.each<[string, Entry]>([
    ['changed', { status: 'M', path: MIGRATION }],
    ['deleted', { status: 'D', path: MIGRATION }],
    ['type-changed', { status: 'T', path: MIGRATION }],
    ['renamed', { status: 'R', from: MIGRATION, path: 'supabase/migrations/20270103000000_new.sql' }],
    ['moved', { status: 'R', from: MIGRATION, path: 'docs/new.sql' }],
  ])('fails a %s old migration', (_name, entry) => {
    const files = { [MIGRATION]: 'CREATE TABLE a (id int);', [entry.path]: 'CREATE TABLE a (id int);' };
    const result = run([entry], { base: files, head: files });
    expect(result.ok).toBe(false);
    expect(result.problems[0]).toContain(MIGRATION);
  });

  it('reads the SQL of a file that moves into the migrations directory', () => {
    const entry = { status: 'R', from: 'docs/new.sql', path: MIGRATION };
    expect(run([entry], { head: { [MIGRATION]: 'DROP TABLE a;' } }).ok).toBe(false);
    expect(run([entry], { head: { [MIGRATION]: 'CREATE TABLE a (id int);' } }).ok).toBe(true);
  });
});

/** The problems of one new migration. The base has one old migration. */
function migrationProblems(sql: string, oldSql = 'CREATE FUNCTION public.old_f() RETURNS int AS $$ $$;') {
  return runMigration(sql, { base: { [OLD_MIGRATION]: oldSql } }).problems;
}

describe('evaluate: new functions', () => {
  const body = 'RETURNS void LANGUAGE sql AS $$ SELECT 1 $$';

  it.each([
    ['public.new_f(a int)'],
    ['new_f()'],
    ['PUBLIC.New_F()'],
    ['"public"."new_f"()'],
    // Postgres does not change the case of a quoted name.
    ['public."Old_F"()'],
    ['public."To_Char"(date)'],
  ])('passes the new function %s', (name) => {
    expect(migrationProblems(`CREATE FUNCTION ${name} ${body};`)).toEqual([]);
  });

  it.each([
    ['a built-in function', 'public.to_char(date, text)'],
    ['a built-in function in upper case', 'PUBLIC.TO_CHAR(date, text)'],
    ['a built-in function in quotes', '"public"."to_char"(date, text)'],
    ['a built-in function with no schema', 'date_trunc(text, date)'],
    ['a built-in type', 'public.int4(text)'],
    ['a function of an extension', 'public.similarity(date, date)'],
    ['an old function', 'public.old_f(int)'],
    ['an old function in upper case', 'Public.OLD_F(int)'],
    ['an old function in quotes', 'public."old_f"(int)'],
    ['an old function with no schema', 'old_f(int)'],
  ])('fails a new function with the name of %s', (_name, name) => {
    const problems = migrationProblems(`CREATE FUNCTION ${name} ${body};`);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/the function name \S+ is not new/);
  });

  it.each([
    ['CREATE OR REPLACE FUNCTION public.f(a int) RETURNS int AS $$ $$;'],
    ['create or replace function "public" . "f" (a int) returns int as $$ $$;'],
    ['CREATE FUNCTION /* a */ F() RETURNS int AS $$ $$;'],
    ['CREATE FUNCTION\n  Public.F() RETURNS int AS $$ $$;'],
    ['ALTER FUNCTION public.g() RENAME TO f;'],
    ['CREATE PROCEDURE public.f() LANGUAGE sql AS $$ $$;'],
    ['CREATE AGGREGATE public.f(int) (sfunc = int4pl, stype = int);'],
    ["DO $$ BEGIN EXECUTE 'CREATE FUNCTION public.f() RETURNS int AS ''SELECT 1'''; END $$;"],
    // `f(value)` can be a change of the value to the type.
    ["CREATE TYPE public.f AS ENUM ('a');"],
    ['CREATE DOMAIN f AS text;'],
    // The parser cannot read this text. The gate must find the name.
    ["CREATE FUNCTION public.f() RETURNS int AS $$ $$; SELECT 'a"],
  ])('finds the name of the old function in %s', (oldSql) => {
    expect(migrationProblems(`CREATE FUNCTION public.f(a text) ${body};`, oldSql)).toHaveLength(1);
  });

  it('finds an old function name that Postgres makes shorter', () => {
    const oldSql = `CREATE FUNCTION ${'a'.repeat(70)}() RETURNS int AS $$ $$;`;
    expect(migrationProblems(`CREATE FUNCTION ${'a'.repeat(63)}(a int) ${body};`, oldSql)).toHaveLength(1);
  });

  it('reads an old migration with a different form of name', () => {
    const base = { 'supabase/migrations/2026_old.sql': 'CREATE FUNCTION f() RETURNS int AS $$ $$;' };
    expect(runMigration(`CREATE FUNCTION f(a int) ${body};`, { base }).problems).toHaveLength(1);
  });

  it('fails a function that an earlier migration of the same PR makes', () => {
    const second = 'supabase/migrations/20270102000001_second.sql';
    const files = [second, MIGRATION].map((file) => ({ status: 'A', path: file }));
    const head = { [MIGRATION]: `CREATE FUNCTION f() ${body};`, [second]: `CREATE FUNCTION f(a int) ${body};` };
    const { problems } = run(files, { head });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(second);
  });

  it('fails a second function with the same name in one file', () => {
    expect(migrationProblems(`CREATE FUNCTION f() ${body}; CREATE FUNCTION "f"(a int) ${body};`)).toHaveLength(1);
  });

  it.each([
    ['auth.f()'],
    ['pg_catalog.f()'],
    ['"Public".f()'],
    ['postgres.public.f()'],
    ['f'],
    // Postgres removes the characters after 63 bytes, thus the name can be an old name.
    [`${'a'.repeat(64)}()`],
    ['U&"\\0074o_char"(date)'],
  ])('fails a function name that is not clear: %s', (name) => {
    expect(migrationProblems(`CREATE FUNCTION ${name} ${body};`)).toHaveLength(1);
  });

  it('fails a new function when the gate cannot read an old migration', () => {
    const base = { [OLD_MIGRATION]: 'SELECT 1;' };
    const head = { [MIGRATION]: `CREATE FUNCTION f() ${body};` };
    const files = [{ status: 'A', path: MIGRATION }];
    expect(evaluate({ ...input(files, base, head), readBase: () => null }).ok).toBe(false);
  });

  it('fails a new function when the caller gives no old names', () => {
    expect(checkMigration(`CREATE FUNCTION f() ${body};`).problems).toHaveLength(1);
  });
});

describe('evaluate: SECURITY DEFINER', () => {
  const wipe = 'CREATE FUNCTION public.wipe(a int) RETURNS void LANGUAGE sql SECURITY DEFINER AS $$ DELETE FROM shifts $$;';

  it.each([
    ['REVOKE ALL ON FUNCTION public.wipe(int) FROM PUBLIC, anon, authenticated;'],
    ['REVOKE ALL PRIVILEGES ON FUNCTION wipe(int) FROM public, anon, authenticated CASCADE;'],
    ['REVOKE EXECUTE ON ROUTINE "wipe" FROM authenticated, PUBLIC, anon, service_role;'],
    ['REVOKE ALL ON FUNCTION wipe(int) FROM PUBLIC; REVOKE ALL ON FUNCTION wipe(int) FROM anon, authenticated;'],
  ])('passes with %s', (revoke) => {
    expect(migrationProblems(`${wipe} ${revoke} GRANT EXECUTE ON FUNCTION wipe(int) TO service_role;`)).toEqual([]);
  });

  it.each([
    [''],
    ['REVOKE ALL ON FUNCTION public.wipe(int) FROM PUBLIC;'],
    ['REVOKE ALL ON FUNCTION public.wipe(int) FROM PUBLIC, anon;'],
    ['REVOKE ALL ON FUNCTION public.wipe(int) FROM anon, authenticated;'],
    ['REVOKE ALL ON FUNCTION public.wipe(int) FROM PUBLIC, "ANON", authenticated;'],
    ['-- REVOKE ALL ON FUNCTION public.wipe(int) FROM PUBLIC, anon, authenticated;'],
    [`COMMENT ON FUNCTION wipe IS 'REVOKE ALL ON FUNCTION public.wipe(int) FROM PUBLIC, anon, authenticated';`],
    ['CREATE FUNCTION g() RETURNS int AS $$ $$; REVOKE ALL ON FUNCTION g() FROM PUBLIC, anon, authenticated;'],
    ['CREATE TABLE wipe (id int); REVOKE ALL ON wipe FROM PUBLIC, anon, authenticated;'],
  ])('fails with %s', (revoke) => {
    const problems = migrationProblems(`${wipe} ${revoke}`);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('SECURITY DEFINER');
  });

  it('fails when the REVOKE is before the function', () => {
    const sql = `REVOKE ALL ON FUNCTION wipe(int) FROM PUBLIC, anon, authenticated; ${wipe}`;
    expect(migrationProblems(sql).join()).toContain('SECURITY DEFINER');
  });

  it.each([
    ['external security\n definer'],
    ['SECURITY /* a */ DEFINER'],
    ['SECURITY INVOKER SECURITY DEFINER'],
  ])('finds %s', (words) => {
    expect(migrationProblems(`CREATE FUNCTION f() RETURNS int LANGUAGE sql ${words} AS $$ $$;`)).toHaveLength(1);
  });

  it('does not use the words in the function body', () => {
    const sql = `CREATE FUNCTION f() RETURNS text LANGUAGE sql AS $$ SELECT 'SECURITY DEFINER' $$;`;
    expect(migrationProblems(sql)).toEqual([]);
  });
});

describe('evaluate: GRANT and REVOKE', () => {
  it.each([
    ['GRANT SELECT, INSERT ON TABLE public.shifts, employees TO service_role'],
    ['GRANT SELECT (id) ON public.shifts TO service_role'],
    ['GRANT EXECUTE ON FUNCTION public.old_f(int), g TO service_role'],
    ['GRANT USAGE ON SEQUENCE public.s TO service_role'],
    ['CREATE TABLE a (id int); REVOKE ALL ON TABLE public.a FROM anon'],
    ['CREATE TABLE public."A b" (id int); REVOKE ALL ON "A b" FROM PUBLIC, anon RESTRICT'],
    ['CREATE FUNCTION f() RETURNS int AS $$ $$; REVOKE ALL ON FUNCTION f() FROM anon'],
  ])('passes %s', (sql) => {
    expect(migrationProblems(`${sql};`)).toEqual([]);
  });

  it.each([
    // A role membership has no ON.
    ['GRANT postgres TO service_role'],
    ['GRANT "ON" TO service_role'],
    ['REVOKE authenticated FROM authenticator'],
    ['REVOKE ADMIN OPTION FOR authenticated FROM authenticator'],
    ['GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role'],
    ['GRANT ALL ON SCHEMA auth TO service_role'],
    ['GRANT ALL ON vault.secrets TO service_role'],
    ['GRANT SET ON PARAMETER log_statement TO service_role'],
    ['GRANT ALL ON public.shifts TO service_role GRANTED BY postgres'],
    ['REVOKE ALL ON public.shifts FROM authenticated'],
    ['REVOKE ALL ON FUNCTION public.old_f() FROM authenticated'],
    ['REVOKE ALL ON ALL TABLES IN SCHEMA public FROM authenticated'],
    ['REVOKE USAGE ON SCHEMA public FROM authenticated'],
    ['REVOKE ALL ON a, public.shifts FROM authenticated'],
    ['REVOKE ALL ON "A" FROM authenticated'],
    ['REVOKE ALL ON auth.a FROM authenticated'],
    ['REVOKE ALL ON FUNCTION a FROM authenticated'],
    ['REVOKE GRANT OPTION FOR ALL ON a FROM authenticated'],
    ['REVOKE ALL ON a FROM authenticated GRANTED BY postgres'],
    ['REVOKE ALL ON a'],
    ['REVOKE ALL ON a FROM'],
  ])('fails %s', (sql) => {
    expect(migrationProblems(`CREATE TABLE a (id int); ${sql};`)).toHaveLength(1);
  });

  it('fails a REVOKE on an old table that CREATE TABLE IF NOT EXISTS names', () => {
    const sql = 'CREATE TABLE IF NOT EXISTS public.shifts (id int); REVOKE ALL ON shifts FROM authenticated;';
    expect(migrationProblems(sql, 'CREATE TABLE "public".Shifts (id int);')).toHaveLength(1);
    expect(migrationProblems(sql)).toEqual([]);
  });

  it('fails a REVOKE before the CREATE TABLE', () => {
    expect(migrationProblems('REVOKE ALL ON a FROM anon; CREATE TABLE a (id int);')).toHaveLength(1);
  });
});

describe('evaluate: migration names', () => {
  const sql = 'CREATE TABLE a (id int);';
  const problemsFor = (...names: string[]) => {
    const paths = names.map((name) => `supabase/migrations/${name}`);
    return run(paths.map((file) => ({ status: 'A', path: file })), {
      base: { [OLD_MIGRATION]: sql, 'supabase/migrations/20261231000000_older.sql': sql },
      head: Object.fromEntries(paths.map((file) => [file, sql])),
    }).problems;
  };

  it('passes names that are later than each old migration', () => {
    expect(problemsFor('20270101000002_b.sql', '20270101000001_a.sql')).toEqual([]);
  });

  it.each([
    ['20270101000000_a.sql'],
    ['20270101000000_old2.sql'],
    ['20261231120000_a.sql'],
    ['00000000000000_a.sql'],
  ])('fails the timestamp of %s', (name) => {
    const problems = problemsFor(name);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('must be later than');
  });

  it('fails two new migrations with the same timestamp', () => {
    expect(problemsFor('20270102000000_a.sql', '20270102000000_b.sql')).toHaveLength(1);
  });

  it.each([
    ['new.sql'],
    ['2027010200000_a.sql'],
    ['202701020000000_a.sql'],
    ['20270102000000.sql'],
    ['20270102000000-a.sql'],
    ['20270102000000_a.SQL'],
    ['20270102000000_a.sql.txt'],
    ['20270102000000_a b.sql'],
    ['20270102000000_a\n.sql'],
    ['sub/20270102000000_a.sql'],
    ['README.md'],
  ])('fails the name %j', (name) => {
    const problems = problemsFor(name);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('14-digit timestamp');
  });

  it.each(['R', 'C'])('fails the timestamp for the status %s', (status) => {
    const file = 'supabase/migrations/20261231120000_a.sql';
    const { ok } = run([{ status, path: file, from: 'docs/a.sql' }], {
      base: { [OLD_MIGRATION]: sql },
      head: { [file]: sql },
    });
    expect(ok).toBe(false);
  });
});

describe('evaluate: data that the caller does not give', () => {
  const files = [{ status: 'A', path: MIGRATION }];
  const full = input(files, {}, { [MIGRATION]: 'CREATE TABLE a (id int);' });

  it('passes with all the data', () => {
    expect(evaluate(full).ok).toBe(true);
  });

  it.each(['listBase', 'readAttributes'])('fails a new migration with no %s', (name) => {
    expect(evaluate({ ...full, [name]: undefined }).ok).toBe(false);
  });

  it('fails a new migration that has a git attribute', () => {
    const { problems } = evaluate({ ...full, readAttributes: () => ['working-tree-encoding'] });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('working-tree-encoding');
  });
});

describe('checkMigration: mode changes', () => {
  it('returns each mode change', () => {
    expect(checkMigration(`${TURN_OFF}\n${TURN_ON}`)).toEqual({
      problems: [],
      modeChanges: [
        { feature: 'punch_reminders', mode: 'off' },
        { feature: 'punch_reminders', mode: 'on' },
      ],
    });
  });

  it.each([
    ['a subquery', TURN_ON.replace("'punch_reminders'", '(SELECT feature_key FROM a)')],
    ['two arguments', TURN_ON.replace("')", "', 'on')")],
    ['a path in the feature key', TURN_OFF.replace("'punch_reminders'", "'../x'")],
    ['no schema', TURN_OFF.replace('public.', '')],
    ['a quoted name', TURN_OFF.replace('stop_feature_for_all', '"stop_feature_for_all"')],
    ['a FROM clause', TURN_ON.replace(';', ' FROM public.restaurants;')],
    ['an INSERT for all restaurants', "INSERT INTO public.feature_releases (feature_key, restaurant_id, mode) VALUES ('a', NULL, 'on')"],
    ['a restaurant by name', "INSERT INTO public.feature_releases (feature_key, restaurant_id, mode) SELECT 'a', id, 'on' FROM public.restaurants WHERE name = 'a'"],
    ['an UPDATE', "UPDATE public.feature_releases SET mode = 'on'"],
    ['a function body', "CREATE FUNCTION f() RETURNS void LANGUAGE sql AS $$ UPDATE Feature_Releases SET mode = 'on' $$"],
    ['a call in a function body', "CREATE FUNCTION f() RETURNS void LANGUAGE sql AS $$ SELECT release_feature_to_all('a') $$"],
    ['the function of the operator', "SELECT public.set_feature_mode('a', NULL, 'on', 'test')"],
    ['a trial restaurant', "SELECT public.set_feature_trial('a', 'demo', (SELECT id FROM public.restaurants LIMIT 1))"],
    ['a trial restaurant in a function body', "CREATE FUNCTION f() RETURNS void LANGUAGE sql AS $$ SELECT public.set_feature_trial('a', 'demo', NULL) $$"],
    ['an ALTER TABLE', 'ALTER TABLE public.feature_releases ADD COLUMN a int'],
    ['a grant on the log', 'GRANT ALL ON public.feature_mode_log TO service_role'],
    ['a grant on the trials', 'GRANT ALL ON public.feature_trials TO service_role'],
    ['an index that stops a write of the log', 'CREATE UNIQUE INDEX a ON public.feature_mode_log (feature_key)'],
    ['an index on the status', 'CREATE UNIQUE INDEX a ON public.feature_status (status)'],
    ['a report function, which gives the proof', "CREATE FUNCTION public.a_gate_report() RETURNS jsonb LANGUAGE sql AS $$ SELECT '{}' $$"],
  ])('fails a mode-change statement in a different form: %s', (_name, sql) => {
    const { problems, modeChanges } = checkMigration(sql);
    expect(problems).toHaveLength(1);
    expect(modeChanges).toEqual([]);
  });
});

describe('evaluate: mode changes', () => {
  it('passes the mode off for all restaurants, because a stop must always be possible', () => {
    expect(runMigration(TURN_OFF)).toEqual({ ok: true, problems: [] });
  });

  it('gives the mode on for all restaurants to the owner', () => {
    const { problems } = runMigration(TURN_ON);
    expect(problems).toEqual([`${MIGRATION}: only the owner can turn punch_reminders on for all restaurants`]);
  });

  it('accepts each statement of the guide', () => {
    const guide = readFileSync(path.resolve('docs/FEATURE_RELEASES.md'), 'utf8');
    const statements = [...guide.matchAll(/```sql migration\n([\s\S]*?)```/g)].map(([, sql]) => sql.replace('<feature>', 'a'));
    expect(statements.flatMap((sql) => checkMigration(sql).modeChanges.map(({ mode }) => mode))).toEqual(['on', 'off']);
  });
});

// The product is open source. An install must not get the row of a different one.
describe('evaluate: a UUID in a migration', () => {
  it.each([
    ['a comment', `-- restaurant ${OTHER}\nCREATE TABLE a (id int);`],
    ['upper case', `COMMENT ON TABLE a IS '${OTHER.toUpperCase().replace(/3/g, 'A')}';`],
    ['a default', `CREATE TABLE a (id uuid DEFAULT '${OTHER}');`],
    ['no hyphen', `CREATE TABLE a (id uuid DEFAULT '${OTHER.replace(/-/g, '')}');`],
    ['hyphens at other places', `CREATE TABLE a (id uuid DEFAULT '{33333333-33334333-83333333-33333333}');`],
  ])('fails %s', (_name, sql) => {
    expect(runMigration(sql).problems.join()).toContain('the file has a UUID');
  });

  it.each([
    ['a hexadecimal escape', String.raw`CREATE TABLE a (id uuid DEFAULT E'\x33333333-3333-4333-8333-333333333333');`],
    ['an escape of a hyphen', String.raw`CREATE TABLE a (id uuid DEFAULT E'33333333\-3333\-4333\-8333\-333333333333');`],
    ['an escape after a double quote', String.raw`COMMENT ON TABLE a IS e'it''s 3\-3';`],
    ['a Unicode string', String.raw`COMMENT ON TABLE a IS U&'\0033';`],
  ])('fails %s, because it can hide a UUID', (_name, sql) => {
    // The parser refuses a Unicode string before the check of the escapes.
    expect(runMigration(sql).problems.join()).toMatch(/a string with an escape|cannot read a Unicode escape/);
  });

  it('passes a backslash that is not an escape', () => {
    expect(runMigration(String.raw`COMMENT ON TABLE a IS 'the pattern \x41 or \1';`).ok).toBe(true);
  });

  it('does not read an old migration', () => {
    const head = { [MIGRATION]: 'CREATE TABLE a (id int);' };
    const base = { [OLD_MIGRATION]: `COMMENT ON TABLE b IS '${OTHER}';` };
    expect(run([{ status: 'A', path: MIGRATION }], { base, head }).ok).toBe(true);
  });
});

describe('evaluate: protected paths', () => {
  it.each([
    ['.gitattributes'],
    ['supabase/migrations/.gitattributes'],
    ['docs/.gitattributes'],
    ['supabase/config.toml'],
    ['dev-tools/lib/postgres-function-names.mjs'],
  ])('fails a change of %s', (file) => {
    for (const status of ['A', 'M', 'D']) {
      const { problems } = run([{ status, path: file }]);
      expect(problems.join()).toContain('this path is protected');
    }
  });

  it.each([
    '.github/workflows/factory-gate.yml',
    '.github/CODEOWNERS',
    'dev-tools/factory-gate.mjs',
    'dev-tools/lib/sql-statements.mjs',
    'dev-tools/lint-git.mjs',
    'docs/factory/queries/punch-reminders-gate.sql',
    'supabase/functions/_shared/factoryGateReport.ts',
    'supabase/functions/_shared/punchRemindersHealth.ts',
    'supabase/functions/factory-gate-report/index.ts',
    'supabase/functions/_shared/cronAuth.ts',
    'supabase/functions/punch-reminders-health/index.ts',
    'supabase/functions/auto-bank-transfers-health/index.ts',
    'ops/grafana/punch-reminders/README.md',
    '.claude/skills/factory/SKILL.md',
    '.claude/skills/factory',
    '.claude/settings.json',
    '.claude/settings.local.json',
    'supabase/functions/stripe-create-invoice/index.ts',
    'supabase/functions/stripe-create-invoice/lib/a.ts',
    'supabase/functions/process-bank-statement/index.ts',
    'supabase/functions/bank-reauth-notices/index.ts',
    'src/hooks/useSubscription.ts',
    'src/lib/subscriptionPlans.ts',
    'supabase/functions/accept-invitation/index.ts',
    'supabase/functions/send-team-invitation/index.ts',
    'supabase/functions/signup-with-invitation/index.ts',
    'supabase/functions/validate-invitation/index.ts',
    'supabase/functions/toast-oauth/index.ts',
    'src/lib/permissions/index.ts',
    'src/lib/restaurantPermissions.ts',
    'src/hooks/usePermissions.ts',
    'src/hooks/useAssignRole.ts',
    'src/hooks/useRoles.ts',
    'src/utils/payrollCalculations.ts',
    'src/lib/payrollImport/parse.ts',
    'src/utils/compensationCalculations.ts',
    'supabase/functions/_shared/labor/compensationCalculations.ts',
    'src/hooks/usePayroll.tsx',
    'src/utils/tipPooling.ts',
    'src/hooks/useTipSplits.tsx',
    'src/hooks/useEmployeeTips.tsx',
  ])('fails each protected path: %s', (file) => {
    const result = run([{ status: 'M', path: file }]);
    expect(result.ok).toBe(false);
    expect(result.problems[0]).toContain(file);
  });

  it('fails when a protected file is renamed', () => {
    const entry = { status: 'R', from: '.github/workflows/factory-gate.yml', path: 'docs/a.yml' };
    expect(run([entry]).ok).toBe(false);
  });

  it('passes a docs-only PR', () => {
    const files = [
      { status: 'M', path: 'docs/ARCHITECTURE.md' },
      { status: 'A', path: 'docs/.github/workflows/a.md' },
      { status: 'M', path: 'docs/factory/README.md' },
    ];
    expect(run(files)).toEqual({ ok: true, problems: [] });
  });

  it('passes a path that is only similar to a protected path', () => {
    const files = [
      'src/hooks/useProducts.ts',
      'src/utils/multiplier.ts',
      'supabase/functions/toast-sync-data/index.ts',
      'supabase/functions/punch-reminders/index.ts',
      'dev-tools/factory-gate.mjs.md',
    ].map((file) => ({ status: 'M', path: file }));
    expect(run(files).problems).toEqual([]);
  });
});

describe('the CLI', () => {
  const script = path.resolve(__dirname, '../../dev-tools/factory-gate.mjs');
  let repo: string;

  const git = (...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], {
      cwd: repo,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  const commit = (files: Files) => {
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
      writeFileSync(path.join(repo, file), text);
    }
    git('add', '.');
    git('commit', '--no-verify', '-m', 'c');
  };
  /** Commit the files on a new branch from `start`. No checkout and no git attribute changes the text. */
  const branch = (name: string, files: Files, start = 'main') => {
    const index = path.join(repo, '.git', `index-${name}`);
    const plumbing = (args: string[], stdin = '') =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
        cwd: repo,
        encoding: 'utf8',
        env: { ...process.env, GIT_INDEX_FILE: index },
        input: stdin,
      }).trim();
    plumbing(['read-tree', start]);
    for (const [file, text] of Object.entries(files)) {
      const blob = plumbing(['hash-object', '-w', '--no-filters', '--stdin'], text);
      plumbing(['update-index', '--add', '--cacheinfo', `100644,${blob},${file}`]);
    }
    const parent = plumbing(['rev-parse', `${start}^{commit}`]);
    git('branch', name, plumbing(['commit-tree', plumbing(['write-tree']), '-p', parent, '-m', 'c']));
  };
  const gate = (...args: string[]) => spawnSync(process.execPath, [script, ...args], { cwd: repo, encoding: 'utf8' });

  beforeAll(() => {
    repo = mkdtempSync(path.join(tmpdir(), 'factory-gate-'));
    git('init', '-b', 'main');
    commit({ 'docs/a.md': 'a' });
    git('tag', 'old');
    // The base branch moves after the `stale` branch starts.
    commit({ 'src/hooks/useRoles.ts': 'a' });
    branch('docs', { 'docs/b.md': 'b' });
    branch('drop', { [MIGRATION]: 'DROP TABLE x;' });
    branch('off', { [MIGRATION]: TURN_OFF });
    branch('stale-docs', { 'docs/b.md': 'b' }, 'old');
  });

  afterAll(() => rmSync(repo, { recursive: true, force: true }));

  it('exits 0 for a pass', () => {
    expect(gate('--base', 'main', '--head', 'docs').status).toBe(0);
    expect(gate('--base', 'main', '--head', 'off').status).toBe(0);
  });

  it('exits 1 for a fail and prints the problem', () => {
    const result = gate('--base', 'main', '--head', 'drop');
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('DROP TABLE x');
  });

  it('does not count a change that is only on the base', () => {
    expect(gate('--base', 'main', '--head', 'stale-docs').status).toBe(0);
  });

  // Git keeps the target of a link as its text. The deploy reads the target file.
  it('fails a migration that is a symbolic link, also when its target looks like SQL', () => {
    git('checkout', '-b', 'link', 'main');
    mkdirSync(path.join(repo, path.dirname(MIGRATION)), { recursive: true });
    symlinkSync('COMMENT ON /../../../docs/a.md', path.join(repo, MIGRATION));
    git('add', '.');
    git('commit', '--no-verify', '-m', 'c');
    git('checkout', 'main');
    const result = gate('--base', 'main', '--head', 'link');
    expect(result.status).toBe(1);
    expect(result.stdout).toContain(MIGRATION);
  });

  // The attribute changes the character U+2019 to a quote in the checkout of the deploy.
  const HIDDEN_DELETE = `COMMENT ON TABLE public.shifts IS 'a\u2019; DELETE FROM public.shifts; --';`;
  const ATTRIBUTE = '*.sql working-tree-encoding=ASCII//TRANSLIT\n';

  it('fails a .gitattributes file that changes the SQL', () => {
    branch('attributes', { [MIGRATION]: HIDDEN_DELETE, 'supabase/migrations/.gitattributes': ATTRIBUTE });
    const result = gate('--base', 'main', '--head', 'attributes');
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('supabase/migrations/.gitattributes: this path is protected');
    expect(result.stdout).toContain(`${MIGRATION}: the file has the git attribute working-tree-encoding`);
  });

  it.each(['working-tree-encoding=UTF-16', 'filter=x', 'ident', '-ident'])(
    'fails a migration when the base has the attribute %s',
    (attribute) => {
      const name = attribute.replace(/\W/g, '_');
      branch(`base-${name}`, { '.gitattributes': `*.sql ${attribute}\n` });
      branch(`head-${name}`, { [MIGRATION]: 'CREATE TABLE a (id int);' }, `base-${name}`);
      const result = gate('--base', `base-${name}`, '--head', `head-${name}`);
      expect(result.status).toBe(1);
      expect(result.stdout).toContain('the file has the git attribute');
    },
  );

  it('compares a new migration with the migrations of the base', () => {
    const create = (name: string) => `CREATE FUNCTION public.${name}() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;`;
    branch('with-old', { [OLD_MIGRATION]: create('old_f') });
    branch('new-name', { [MIGRATION]: create('new_f') }, 'with-old');
    branch('old-name', { [MIGRATION]: create('old_f') }, 'with-old');
    branch('early', { 'supabase/migrations/20261231000000_a.sql': 'CREATE TABLE a (id int);' }, 'with-old');
    expect(gate('--base', 'with-old', '--head', 'new-name').status).toBe(0);
    expect(gate('--base', 'with-old', '--head', 'old-name').stdout).toContain('is not new');
    expect(gate('--base', 'with-old', '--head', 'early').stdout).toContain('must be later than');
  });

  it('exits 2 for a usage error or an unknown commit', () => {
    expect(gate('--base', 'main').status).toBe(2);
    expect(gate('--base', 'main', '--head', 'docs', '--x').status).toBe(2);
    expect(gate('--base', 'main', '--head', 'not-a-ref').status).toBe(2);
  });
});
