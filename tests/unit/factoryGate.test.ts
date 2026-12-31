import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { checkGateResult, checkMigration, evaluate } from '../../dev-tools/factory-gate.mjs';

// The factory gate decides if Claude can merge a PR without the owner. Each
// test here is a way to hide a data change, to change the gate, or to turn a
// feature on without proof.

const NOW = new Date('2027-01-02T16:00:00Z');
/** The one id on the demo list of the gate. */
const DEMO = '0a1812a5-33f8-4861-a9d1-801048712875';
const FIRST = '22222222-2222-4222-8222-222222222222';
const OTHER = '33333333-3333-4333-8333-333333333333';
const MIGRATION = 'supabase/migrations/20270102000000_new.sql';
const OLD_MIGRATION = 'supabase/migrations/20270101000000_old.sql';
const RELEASE = 'docs/factory/releases/punch_reminders.json';
const gatePath = (step: string) => `docs/factory/gates/punch_reminders/${step}.json`;

type Files = Record<string, string>;
type Entry = { status: string; path: string; from?: string };
type Mode = 'off' | 'record' | 'on';

const reader = (files: Files) => (file: string) => files[file] ?? null;

const input = (files: Entry[], base: Files, head: Files) => ({
  files,
  readBase: reader(base),
  readHead: reader(head),
  listBase: (directory: string) => Object.keys(base).filter((file) => file.startsWith(directory)),
  readAttributes: (): string[] => [],
  now: NOW,
});

function run(files: Entry[], { base = {}, head = {} }: { base?: Files; head?: Files } = {}) {
  return evaluate(input(files, base, head));
}

/** Evaluate one new migration, with more files at the base and at the head. */
function runMigration(sql: string, { base = {}, head = {} }: { base?: Files; head?: Files } = {}) {
  return run([{ status: 'A', path: MIGRATION }], { base, head: { ...base, ...head, [MIGRATION]: sql } });
}

function modeChange(restaurantId: string | null, mode: Mode) {
  return restaurantId === null
    ? `INSERT INTO public.feature_releases (feature_key, restaurant_id, mode)
VALUES ('punch_reminders', NULL, '${mode}')
ON CONFLICT (feature_key) WHERE restaurant_id IS NULL
DO UPDATE SET mode = EXCLUDED.mode, updated_at = now();`
    : `INSERT INTO public.feature_releases (feature_key, restaurant_id, mode)
SELECT 'punch_reminders', id, '${mode}' FROM public.restaurants WHERE id = '${restaurantId}'
ON CONFLICT (feature_key, restaurant_id)
DO UPDATE SET mode = EXCLUDED.mode, updated_at = now();`;
}

/** A release file in which each step started before the window of `gateResult`. */
const STARTED_AT = '2027-01-01T15:00:00Z';
const release = (demo = DEMO, first = FIRST, step = 'first', startedAt: unknown = STARTED_AT) =>
  JSON.stringify({
    feature: 'punch_reminders',
    step,
    started_at: startedAt,
    restaurants: { demo, first },
    // The history has the earlier steps only, in the order in which they started.
    history: ['record', 'demo', 'first']
      .slice(0, ['record', 'demo', 'first'].indexOf(step))
      .map((name) => ({ step: name, started_at: STARTED_AT, ended_at: STARTED_AT, result: 'passed' })),
  });

/** The release file in the PR that sets the mode `on` for all restaurants. */
function releaseForAll(base: string, change: Record<string, unknown> = {}) {
  const old = JSON.parse(base);
  const entry = { step: old.step, started_at: old.started_at, ended_at: '2027-01-02T15:00:00Z', result: 'passed' };
  return JSON.stringify({ ...old, step: 'all', started_at: null, history: [...old.history, entry], ...change });
}

const RESTAURANT_OF_STEP: Record<string, string | null> = { record: null, demo: DEMO, first: FIRST };

function gateResult(step: string, change: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    feature: 'punch_reminders',
    step,
    restaurant_id: RESTAURANT_OF_STEP[step],
    checked_at: '2027-01-02T15:00:00Z',
    window_start: '2027-01-01T15:00:00Z',
    window_end: '2027-01-02T15:00:00Z',
    records: step === 'demo' ? 3 : 7,
    wrong: 0,
    not_known: 1,
    no_channel: 0,
    sent: step === 'record' ? 0 : step === 'demo' ? 3 : 7,
    max_rows_in_run: 3,
    health_percent: 99.9,
    secrets_ok: true,
    ...change,
  };
}

const gateFiles = (...steps: string[]): Files =>
  Object.fromEntries(steps.map((step) => [gatePath(step), JSON.stringify(gateResult(step))]));

// A new database has no restaurants, and the row has a foreign key. Thus the
// statement for one restaurant writes no row when the restaurant does not exist.
describe('evaluate: the statement for one restaurant', () => {
  const base = { [RELEASE]: release() };
  /** The release file of the PR that starts a record. */
  const starts = (change: Record<string, unknown> = {}) => JSON.stringify({
    ...JSON.parse(release(DEMO, FIRST, 'record', null)), record_restaurant: FIRST, ...change,
  });
  const newRelease = (id: string, text: string) => run(
    [{ status: 'A', path: MIGRATION }, { status: 'A', path: RELEASE }],
    { head: { [MIGRATION]: modeChange(id, 'record'), [RELEASE]: text } },
  );

  it('accepts a record of the first restaurant with a new release file', () => {
    expect(newRelease(FIRST, starts())).toEqual({ ok: true, problems: [] });
  });

  it.each([
    ['the demo restaurant', DEMO, 'is not the first restaurant'],
    ['another restaurant', OTHER, 'is not the first restaurant'],
  ])('refuses a record of %s', (_name, id, problem) => {
    expect(newRelease(id, starts()).problems.join()).toContain(problem);
  });

  it.each([
    ['names no scope', { record_restaurant: undefined }],
    ['has another step', { step: 'demo' }],
    ['has a start', { started_at: STARTED_AT }],
  ])('refuses a record when the release file %s', (_name, change) => {
    expect(newRelease(FIRST, starts(change)).problems.join()).toContain('must write "step": "record", "started_at": null and its id');
  });

  it('refuses a record with no release file', () => {
    expect(runMigration(modeChange(FIRST, 'record')).problems.join()).toContain('is not the first restaurant');
  });

  it('refuses a record of all restaurants when the release file names one', () => {
    const { problems } = runMigration(modeChange(null, 'record'), { head: { [RELEASE]: starts() } });
    expect(problems.join()).toContain('must have no "record_restaurant"');
  });

  it('refuses a scope that is not the first restaurant', () => {
    const { problems } = run([{ status: 'A', path: RELEASE }], { head: { [RELEASE]: starts({ record_restaurant: DEMO }) } });
    expect(problems.join()).toContain('record_restaurant must be null or the id of the first restaurant');
  });

  describe('a new scope', () => {
    const old = release(DEMO, FIRST, 'record');
    const oldRecord = { step: 'record', started_at: STARTED_AT, ended_at: '2027-01-02T15:00:00Z', result: 'running' };
    const change = (from: string, to: string) =>
      run([{ status: 'M', path: RELEASE }], { base: { [RELEASE]: from }, head: { [RELEASE]: to } }).problems;

    it('starts the record again, and keeps the old one in the history', () => {
      expect(change(old, starts({ history: [oldRecord] }))).toEqual([]);
      expect(change(old, starts()).join()).toContain('must add the old record at the end of the history');
      expect(change(old, starts({ started_at: STARTED_AT })).join()).toContain('a PR that changes record_restaurant must write');
    });

    it('cannot take the start of the old record in the next PR', () => {
      const next = starts({ history: [oldRecord] });
      expect(change(next, starts({ history: [oldRecord], started_at: STARTED_AT })).join()).toContain('is not later than an earlier entry');
      expect(change(next, starts({ history: [oldRecord], started_at: '2027-01-02T15:30:00Z' }))).toEqual([]);
    });
  });

  // The base can have a bad scope only after the owner merged a PR that failed.
  it.each([[OTHER, OTHER], [5, 5], ['', ''], [OTHER, null]])('permits a rollback with the scope %s in the base and %s in the PR', (from, to) => {
    const file = (scope: unknown) => JSON.stringify({ ...JSON.parse(release()), record_restaurant: scope });
    const roll = (mode: Mode) => run([{ status: 'A', path: MIGRATION }, { status: 'M', path: RELEASE }], {
      base: { [RELEASE]: file(from) }, head: { [MIGRATION]: modeChange(null, mode), [RELEASE]: file(to) },
    }).ok;
    expect(roll('off')).toBe(true);
    expect(roll('record')).toBe(false);
  });

  it('refuses the mode on for another restaurant', () => {
    const { problems } = runMigration(modeChange(OTHER, 'on'), { base });
    expect(problems.join()).toContain(`the base does not name the restaurant ${OTHER}`);
  });

  it('accepts each statement of the README', () => {
    const readme = readFileSync(path.resolve('docs/factory/releases/README.md'), 'utf8');
    const statements = [...readme.matchAll(/```sql\n([\s\S]*?)```/g)].map(([, sql]) => sql.replace('<restaurant id>', FIRST));
    expect(statements.flatMap((sql) => checkMigration(sql).modeChanges)).toEqual([
      { feature: 'punch_reminders', restaurantId: FIRST, mode: 'record' },
      { feature: 'punch_reminders', restaurantId: null, mode: 'off' },
    ]);
  });

  it('permits the mode off for each restaurant, because a rollback must always be possible', () => {
    expect(runMigration(modeChange(OTHER, 'off'), { base }).ok).toBe(true);
  });

  const good = modeChange(FIRST, 'record');
  it.each([
    ['VALUES, which fails in a new database', good.replace(/SELECT.*/, `VALUES ('punch_reminders', '${FIRST}', 'record')`)],
    ['no WHERE', good.replace(/ WHERE id = '[^']*'/, '')],
    ['a second condition', good.replace(`'${FIRST}'`, `'${FIRST}' OR true`)],
    ['another column', good.replace('WHERE id =', 'WHERE owner_id =')],
    ['another operator', good.replace('WHERE id =', 'WHERE id <>')],
    ['another table', good.replace('public.restaurants', 'public.employees')],
    ['no schema', good.replace('public.restaurants', 'restaurants')],
    ['a second table', good.replace('public.restaurants', 'public.restaurants, public.employees')],
    ['another value for the id', good.replace(', id,', `, '${OTHER}',`)],
    ['an unknown mode', good.replace("'record'", "'all'")],
    ['an id that is not a UUID', good.replace(FIRST, 'x')],
  ])('refuses the statement with %s', (_name, sql) => {
    expect(sql).not.toBe(good);
    expect(runMigration(sql, { base }).problems.join()).toContain('it is not an exact mode change');
  });
});

// The base says where the record ran. The proof must have the same scope, or the
// good result of one restaurant hides the wrong records of the others.
describe('evaluate: the scope of the record proof', () => {
  const turnOnFirst = (scope: string | null | undefined, recordOf: string | null) => runMigration(modeChange(FIRST, 'on'), {
    base: { [RELEASE]: JSON.stringify({ ...JSON.parse(release()), record_restaurant: scope }) },
    head: { ...gateFiles('demo'), [gatePath('record')]: JSON.stringify(gateResult('record', { restaurant_id: recordOf })) },
  });

  it.each<[string | null | undefined, string | null]>([[undefined, null], [null, null], [FIRST, FIRST]])(
    'accepts the scope %s with a proof of %s', (scope, id) => {
      expect(turnOnFirst(scope, id)).toEqual({ ok: true, problems: [] });
    });

  it.each<[string | null | undefined, string | null]>([
    [undefined, FIRST], [null, FIRST], [FIRST, null], [null, DEMO], [FIRST, OTHER],
  ])('refuses the scope %s with a proof of %s', (scope, id) => {
    expect(turnOnFirst(scope, id).problems).toEqual([`${gatePath('record')}: restaurant_id is ${id}, not ${scope ?? null}`]);
  });
});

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
    expect(checkMigration(`${modeChange(null, 'record')}\n${modeChange(DEMO, 'on')}`)).toEqual({
      problems: [],
      modeChanges: [
        { feature: 'punch_reminders', restaurantId: null, mode: 'record' },
        { feature: 'punch_reminders', restaurantId: DEMO, mode: 'on' },
      ],
    });
  });

  it.each([
    ['a subquery', modeChange(null, 'on').replace("'on'", "(SELECT 'on')")],
    ['another conflict target', modeChange(null, 'on').replace(' WHERE restaurant_id IS NULL', '')],
    ['two rows', modeChange(null, 'off').replace("'off')", `'off'), ('punch_reminders', '${OTHER}', 'on')`)],
    ['a fixed mode in the update', modeChange(null, 'off').replace('EXCLUDED.mode', "'on'")],
    ['a condition on the update', modeChange(null, 'off').replace('now()', 'now() WHERE false')],
    ['an unknown mode', modeChange(null, 'off').replace("'off'", "'all'")],
    ['a path in the feature key', modeChange(null, 'on').replace("'punch_reminders'", "'../x'")],
    ['no schema', modeChange(null, 'off').replace('public.', '')],
    ['a quoted table name', modeChange(null, 'off').replace('feature_releases', '"feature_releases"')],
    ['an UPDATE', "UPDATE public.feature_releases SET mode = 'on'"],
    ['a function body', "CREATE FUNCTION f() RETURNS void LANGUAGE sql AS $$ UPDATE Feature_Releases SET mode = 'on' $$"],
    ['an ALTER TABLE', 'ALTER TABLE public.feature_releases ADD COLUMN a int'],
  ])('fails a mode-change statement in a different form: %s', (_name, sql) => {
    const { problems, modeChanges } = checkMigration(sql);
    expect(problems).toHaveLength(1);
    expect(modeChanges).toEqual([]);
  });
});

describe('evaluate: mode changes', () => {
  const base = { [RELEASE]: release() };

  /** One PR that sets the mode `on` for all restaurants, with a legal release file. */
  const turnOnAll = (head: Files, from = base[RELEASE]) =>
    run(
      [
        { status: 'A', path: MIGRATION },
        { status: 'M', path: RELEASE },
      ],
      { base: { [RELEASE]: from }, head: { [RELEASE]: releaseForAll(from), [MIGRATION]: modeChange(null, 'on'), ...head } },
    );

  it.each<[Mode, string | null]>([
    ['record', null],
    ['off', null],
    ['off', OTHER],
  ])('passes a mode change to %s with no gate file (restaurant %s)', (mode, restaurantId) => {
    expect(runMigration(modeChange(restaurantId, mode))).toEqual({ ok: true, problems: [] });
  });

  it('fails a mode change to on with no gate file', () => {
    const result = turnOnAll({});
    expect(result.problems).toEqual([`${gatePath('first')}: the gate result is missing`]);
  });

  it('fails a mode change to on with no release file at the base', () => {
    const result = runMigration(modeChange(null, 'on'), { head: { [RELEASE]: release(), ...gateFiles('first') } });
    expect(result.ok).toBe(false);
    expect(result.problems[0]).toContain(RELEASE);
  });

  it('fails a mode change to on when the release file is not JSON', () => {
    expect(runMigration(modeChange(DEMO, 'on'), { base: { [RELEASE]: '{' } }).ok).toBe(false);
  });

  it('passes the demo restaurant with no gate file', () => {
    expect(runMigration(modeChange(DEMO, 'on'), { base })).toEqual({ ok: true, problems: [] });
  });

  it('fails the demo restaurant when only the PR head names it', () => {
    const result = runMigration(modeChange(OTHER, 'on'), { base, head: { [RELEASE]: release(OTHER) } });
    expect(result.ok).toBe(false);
  });

  it('fails a restaurant that is not the demo or the first restaurant', () => {
    const result = runMigration(modeChange(OTHER, 'on'), { base, head: gateFiles('record', 'demo', 'first') });
    expect(result.ok).toBe(false);
  });

  it('passes the first restaurant with the record and the demo result', () => {
    expect(runMigration(modeChange(FIRST, 'on'), { base, head: gateFiles('record', 'demo') }).problems).toEqual([]);
  });

  it.each([
    ['record', 'demo'],
    ['demo', 'record'],
  ])('fails the first restaurant when the %s result is missing', (missing, present) => {
    const result = runMigration(modeChange(FIRST, 'on'), { base, head: gateFiles(present) });
    expect(result.problems).toHaveLength(1);
    expect(result.problems[0]).toContain(gatePath(missing));
  });

  it('needs the results when one restaurant is the demo and the first restaurant', () => {
    expect(runMigration(modeChange(DEMO, 'on'), { base: { [RELEASE]: release(DEMO, DEMO) } }).ok).toBe(false);
  });

  it('passes all restaurants with the first result', () => {
    expect(turnOnAll(gateFiles('first')).problems).toEqual([]);
  });

  // The step `all` in the release file makes the result of `first` old.
  it.each<[string, string]>([
    ['does not change the release file', base[RELEASE]],
    ['writes a start time for all', releaseForAll(base[RELEASE], { started_at: '2027-01-02T15:30:00Z' })],
    ['writes no started_at', releaseForAll(base[RELEASE], { started_at: undefined })],
    ['writes the step done', releaseForAll(base[RELEASE], { step: 'done' })],
  ])('fails all restaurants when the PR %s', (_name, text) => {
    const { problems } = turnOnAll({ ...gateFiles('first'), [RELEASE]: text });
    expect(problems).toEqual([expect.stringContaining('write "step": "all" and "started_at": null')]);
    expect(problems[0]).toContain(RELEASE);
  });

  it('fails the sequence on, off, on with the same first result', () => {
    const on = releaseForAll(base[RELEASE]);
    expect(turnOnAll({ ...gateFiles('first'), [RELEASE]: on }).problems).toEqual([]);

    const files = [{ status: 'A', path: MIGRATION }];
    const off = { [RELEASE]: on, [MIGRATION]: modeChange(null, 'off') };
    expect(run(files, { base: { [RELEASE]: on }, head: off }).ok).toBe(false);

    const { history, ...rest } = JSON.parse(on);
    const all = { step: 'all', started_at: null, ended_at: '2027-01-02T15:30:00Z', result: 'rolled_back' };
    const first = JSON.stringify({ ...rest, step: 'first', history: [...history, all] });
    const rollback = run([...files, { status: 'M', path: RELEASE }], {
      base: { [RELEASE]: on },
      head: { ...off, [RELEASE]: first },
    });
    expect(rollback.problems).toEqual([]);

    const again = turnOnAll({ ...gateFiles('first'), [RELEASE]: releaseForAll(first) }, first);
    expect(again.problems).toEqual([expect.stringContaining(gatePath('first'))]);
  });

  it('passes off for all restaurants in the step first with no release change', () => {
    expect(runMigration(modeChange(null, 'off'), { base }).problems).toEqual([]);
  });

  it.each<[string, string]>([
    ['a failed result', JSON.stringify(gateResult('first', { wrong: 1 }))],
    ['the result of another restaurant', JSON.stringify(gateResult('first', { restaurant_id: OTHER }))],
    ['text that is not JSON', '{'],
  ])('fails all restaurants with %s', (_name, text) => {
    const result = turnOnAll({ [gatePath('first')]: text });
    expect(result.problems).toHaveLength(1);
    expect(result.problems[0]).toContain(gatePath('first'));
  });

  it.each<Mode>(['on', 'record', 'off'])('fails %s for a demo restaurant that is not on the demo list', (mode) => {
    const result = runMigration(modeChange(OTHER, mode), { base: { [RELEASE]: release(OTHER) } });
    expect(result.problems).toHaveLength(1);
    expect(result.problems[0]).toContain(RELEASE);
    expect(result.problems[0]).toContain(OTHER);
  });

  it('fails a demo restaurant that is not on the demo list when it is also the first restaurant', () => {
    const head = Object.fromEntries(
      ['record', 'demo'].map((step) => [
        gatePath(step),
        JSON.stringify(gateResult(step, step === 'demo' ? { restaurant_id: OTHER } : {})),
      ]),
    );
    const result = runMigration(modeChange(OTHER, 'on'), { base: { [RELEASE]: release(OTHER, OTHER) }, head });
    expect(result.problems).toHaveLength(1);
    expect(result.problems[0]).toContain(OTHER);
  });

  it('fails the demo result in the file of the record step', () => {
    const head = { ...gateFiles('demo'), [gatePath('record')]: JSON.stringify(gateResult('demo')) };
    expect(runMigration(modeChange(FIRST, 'on'), { base, head }).ok).toBe(false);
  });
});

describe('evaluate: release files', () => {
  const base = { [RELEASE]: release() };

  it.each<[string, Entry, Files]>([
    ['the demo restaurant', { status: 'M', path: RELEASE }, { [RELEASE]: release(OTHER, FIRST) }],
    ['the first restaurant', { status: 'M', path: RELEASE }, { [RELEASE]: release(DEMO, OTHER) }],
    ['the file to text that is not JSON', { status: 'M', path: RELEASE }, { [RELEASE]: '{' }],
    ['the file: a delete', { status: 'D', path: RELEASE }, {}],
    ['the file: a rename', { status: 'R', from: RELEASE, path: 'docs/a.json' }, { 'docs/a.json': release() }],
  ])('fails a change to %s in a release file that exists at the base', (_name, entry, head) => {
    const result = run([entry], { base, head });
    expect(result.ok).toBe(false);
    expect(result.problems[0]).toContain(RELEASE);
  });

  it('passes a change to the step only', () => {
    const demo = { [RELEASE]: release(DEMO, FIRST, 'demo') };
    const head = { [RELEASE]: release(DEMO, FIRST, 'first') };
    expect(run([{ status: 'M', path: RELEASE }], { base: demo, head }).problems).toEqual([]);
  });

  it('does not read the README of the folder as a release file', () => {
    const path = 'docs/factory/releases/README.md';
    const result = run([{ status: 'M', path }], { base: { [path]: 'a' }, head: { [path]: 'b' } });
    expect(result.problems).toEqual([]);
  });

  it('passes a new release file with a demo restaurant on the demo list', () => {
    expect(run([{ status: 'A', path: RELEASE }], { head: base }).problems).toEqual([]);
  });

  it.each<[string, Entry]>([
    ['new', { status: 'A', path: RELEASE }],
    ['renamed', { status: 'R', from: 'docs/a.json', path: RELEASE }],
    ['copied', { status: 'C', from: 'docs/a.json', path: RELEASE }],
  ])('fails a %s release file with a demo restaurant that is not on the demo list', (_name, entry) => {
    const result = run([entry], { head: { [RELEASE]: release(OTHER) } });
    expect(result.problems).toHaveLength(1);
    expect(result.problems[0]).toContain(RELEASE);
    expect(result.problems[0]).toContain(OTHER);
  });

  it.each<[string, Files]>([
    ['no text that the gate can read', {}],
    ['text that is not JSON', { [RELEASE]: '{' }],
    ['no restaurants', { [RELEASE]: '{"feature":"punch_reminders"}' }],
    ['no demo restaurant', { [RELEASE]: JSON.stringify({ restaurants: { first: FIRST } }) }],
    ['a demo restaurant that is not a string', { [RELEASE]: JSON.stringify({ restaurants: { demo: [DEMO], first: FIRST } }) }],
  ])('fails a new release file with %s', (_name, head) => {
    const result = run([{ status: 'A', path: RELEASE }], { head });
    expect(result.problems).toHaveLength(1);
    expect(result.problems[0]).toContain(RELEASE);
  });

  it('passes a delete of a release file that the base does not have', () => {
    expect(run([{ status: 'D', path: RELEASE }]).problems).toEqual([]);
  });

  it('passes a new file in the release folder that is not a release file', () => {
    const readme = 'docs/factory/releases/README.md';
    expect(run([{ status: 'A', path: readme }], { head: { [readme]: 'text' } }).problems).toEqual([]);
  });
});

// A gate counts evidence from the start of its step. A window that starts before
// that time can hold rows from before the mode change.
describe('evaluate: the start of the step', () => {
  const file = gatePath('record');
  const gate = (change: Record<string, unknown> = {}) => JSON.stringify(gateResult('record', change));
  const problemsWith = (base: Files, text = gate(), head: Files = {}) =>
    run([{ status: 'A', path: file }], { base, head: { ...head, [file]: text } }).problems;
  const startsAt = (startedAt: unknown) => ({ [RELEASE]: release(DEMO, FIRST, 'record', startedAt) });
  const BEFORE = `${file}: window_start is before the start of the step record`;
  const UNKNOWN = `${file}: the release file of the base gives no started_at for the step record`;

  const AFTER = `${file}: window_start is not the start of the step record`;
  const SHORT = `${file}: window_start is later than the start of the step record, and the window is less than 30 days`;

  it('passes a window that starts at started_at', () => {
    expect(problemsWith(startsAt('2027-01-01T15:00:00Z'))).toEqual([]);
  });

  it('compares the instant and not the text', () => {
    expect(problemsWith(startsAt('2027-01-01T09:00:00.000000-06:00'))).toEqual([]);
  });

  it('fails a window that starts before started_at', () => {
    expect(problemsWith(startsAt('2027-01-01T15:00:01Z'))).toEqual([BEFORE]);
  });

  // A later start can leave out a wrong reminder.
  it('fails a window that starts after started_at', () => {
    expect(problemsWith(startsAt('2027-01-01T14:59:59Z'))).toEqual([AFTER]);
  });

  // window_end of the fixture is 2027-01-02T15:00:00Z.
  describe('a step that is older than 31 days', () => {
    const old = startsAt('2026-11-01T00:00:00Z');
    const from = (windowStart: string) => gate({ window_start: windowStart });

    it('passes a later window of 30 days', () => {
      expect(problemsWith(old, from('2026-12-03T15:00:00Z'))).toEqual([]);
    });

    it('fails a later window that is shorter than 30 days', () => {
      expect(problemsWith(old, from('2026-12-03T15:00:01Z'))).toEqual([SHORT]);
    });

    it('does not permit a later window when window_end is 31 days after started_at', () => {
      expect(problemsWith(startsAt('2026-12-02T15:00:00Z'), from('2026-12-03T15:00:00Z'))).toEqual([AFTER]);
    });

    it('permits a later window when window_end is 31 days and 1 second after started_at', () => {
      expect(problemsWith(startsAt('2026-12-02T14:59:59Z'), from('2026-12-03T15:00:00Z'))).toEqual([]);
    });

    it('fails a window that starts before started_at', () => {
      expect(problemsWith(old, from('2026-10-31T23:59:59Z'))).toEqual([BEFORE]);
    });
  });

  it.each<[string, Files]>([
    ['started_at null', startsAt(null)],
    ['started_at that is not a time', startsAt('soon')],
    ['no release file', {}],
    ['no entry for the step', { [RELEASE]: JSON.stringify({ step: 'demo', history: [] }) }],
  ])('fails when the base has %s', (_name, base) => {
    expect(problemsWith(base)).toEqual([UNKNOWN]);
  });

  it('reads started_at of an earlier step from the history', () => {
    const base = { [RELEASE]: release(DEMO, FIRST, 'demo', null) };
    expect(problemsWith(base)).toEqual([]);
    expect(problemsWith(base, gate({ window_start: '2026-12-31T00:00:00Z' }))).toEqual([BEFORE]);
  });

  it('does not read started_at from the head', () => {
    const head = { [RELEASE]: release(DEMO, FIRST, 'record', '2026-01-01T00:00:00Z') };
    expect(problemsWith(startsAt('2027-01-02T00:00:00Z'), gate(), head)).toEqual([BEFORE]);
  });

  it('checks no start for a replay', () => {
    const replay = gatePath('replay');
    const text = JSON.stringify(gateResult('replay', { restaurant_id: null }));
    expect(run([{ status: 'A', path: replay }], { head: { [replay]: text } }).problems).toEqual([]);
  });

  it('does not permit mode on with a window from before the step', () => {
    const base = { [RELEASE]: release(DEMO, FIRST, 'demo', '2027-01-02T00:00:00Z') };
    const result = run([{ status: 'A', path: MIGRATION }], {
      base,
      head: { [MIGRATION]: modeChange(FIRST, 'on'), ...gateFiles('record', 'demo') },
    });
    expect(result.problems).toEqual([`${gatePath('demo')}: window_start is before the start of the step demo`]);
  });
});

// After a rollback from the step all, or after done, the old proof must not turn
// the feature on again. The release file must go back to an earlier step.
describe('evaluate: a rollback from all or after done', () => {
  type Step = { step: string; started_at: string | null; ended_at?: string; result?: string };
  const ROLLED_BACK_AT = '2027-01-02T15:30:00Z';
  const past = (step: string, startedAt: string, endedAt: string, result = 'passed'): Step => ({
    step,
    started_at: startedAt,
    ended_at: endedAt,
    result,
  });
  const file = (step: string, startedAt: string | null, history: Step[]) =>
    JSON.stringify({
      feature: 'punch_reminders',
      step,
      started_at: startedAt,
      restaurants: { demo: DEMO, first: FIRST },
      history,
    });
  // The old `first` started at STARTED_AT, so the good `first.json` of the fixture is 1 hour old.
  const ALL_AT = '2027-01-02T15:10:00Z';
  const before = [
    past('record', STARTED_AT, STARTED_AT),
    past('demo', STARTED_AT, STARTED_AT),
    past('first', STARTED_AT, ALL_AT),
  ];
  const rolledBack = [...before, past('all', ALL_AT, ROLLED_BACK_AT, 'rolled_back')];
  const BASES: Record<string, string> = {
    all: file('all', ALL_AT, before),
    'all with no start time': file('all', null, before),
    done: file('done', null, [...before, past('all', ALL_AT, '2027-01-02T15:20:00Z')]),
  };
  const names = Object.keys(BASES);

  /** One PR with a mode change to `off` for all restaurants, and the release file `head`. */
  const rollBack = (base: string, head: string, sql = modeChange(null, 'off')) =>
    run(
      [
        { status: 'A', path: MIGRATION },
        ...(head === base ? [] : [{ status: 'M', path: RELEASE }]),
      ],
      { base: { [RELEASE]: base }, head: { [RELEASE]: head, [MIGRATION]: sql } },
    ).problems;

  describe.each(names)('from %s', (name) => {
    const base = BASES[name];

    it.each(['first', 'record'])('passes a rollback to %s with no start time', (step) => {
      expect(rollBack(base, file(step, null, rolledBack))).toEqual([]);
    });

    it.each<[string, string]>([
      ['all is still the present step', file('all', null, rolledBack)],
      ['done is still the present step', file('done', null, rolledBack)],
      ['demo is the present step', file('demo', null, rolledBack)],
      ['the present step has a start time', file('first', STARTED_AT, rolledBack)],
      ['the history does not have the step all', file('first', null, before)],
      ['all is not the last step of the history', file('first', null, [rolledBack[3], ...before])],
      ['the end of all is not a time', file('first', null, [...before, past('all', ALL_AT, 'soon')])],
      ['the end of all is later than now', file('first', null, [...before, past('all', ALL_AT, '2027-01-02T16:00:01Z')])],
      ['the end of all is before the end of first', file('first', null, [...before, past('all', ALL_AT, '2027-01-02T15:09:59Z')])],
    ])('fails when %s', (_name, head) => {
      expect(rollBack(base, head)).toHaveLength(1);
    });

    it('tells what to write when the PR does not change the release file', () => {
      const problems = rollBack(base, base);
      expect(problems).toHaveLength(1);
      expect(problems[0]).toContain(RELEASE);
      for (const text of ['"step": "first"', '"record" when a reminder was wrong', '"started_at": null', '"history"', '"all"', '"ended_at"']) {
        expect(problems[0]).toContain(text);
      }
    });

    it('fails when the PR deletes the release file', () => {
      const result = run([{ status: 'A', path: MIGRATION }, { status: 'D', path: RELEASE }], {
        base: { [RELEASE]: base },
        head: { [MIGRATION]: modeChange(null, 'off') },
      });
      expect(result.ok).toBe(false);
    });

    it('also applies to the mode record for all restaurants', () => {
      expect(rollBack(base, base, modeChange(null, 'record'))).toHaveLength(1);
      expect(rollBack(base, file('record', null, rolledBack), modeChange(null, 'record'))).toEqual([]);
    });

    it('permits off for one restaurant', () => {
      expect(rollBack(base, base, modeChange(OTHER, 'off'))).toEqual([]);
    });
  });

  const allWithNoStart = { ...rolledBack[3], started_at: null };

  it.each<[string, string]>([
    ['all', BASES['all with no start time']],
    ['done', file('done', null, [...before, { ...allWithNoStart, ended_at: '2027-01-02T15:20:00Z' }])],
  ])('passes a rollback from %s when all has no start time in the base and in the head', (_name, base) => {
    expect(rollBack(base, file('first', null, [...before, allWithNoStart]))).toEqual([]);
  });

  it.each(['all', 'done'])('fails a rollback from %s that removes the start time of all', (name) => {
    const problems = rollBack(BASES[name], file('first', null, [...before, allWithNoStart]));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('started_at of the history entry 4 (all)');
  });

  it.each(['{', '[]', '{}'])('fails when the gate cannot read the step of the base: %s', (base) => {
    expect(rollBack(base, base)).toHaveLength(1);
  });

  // A bad value in the base must not stop a rollback.
  describe('when the base has a step that is not known', () => {
    const base = file('al', null, before);

    it('passes the mode off, with a correction or without it', () => {
      expect(rollBack(base, base)).toEqual([]);
      expect(rollBack(base, file('first', null, before))).toEqual([]);
      expect(rollBack(base, JSON.stringify({ ...JSON.parse(base), note: 'a' }))).toEqual([]);
    });

    it('fails the mode off when the PR writes a different step that is not known', () => {
      expect(rollBack(base, file('alll', null, before))).toEqual([expect.stringContaining('the step alll is not known')]);
    });

    it('permits the mode record only with a correction', () => {
      const record = modeChange(null, 'record');
      expect(rollBack(base, base, record)).toHaveLength(1);
      expect(rollBack(base, file('record', null, before), record)).toEqual([]);
    });
  });

  describe.each<[string, unknown]>([
    ['null', null],
    ['absent', undefined],
    ['a number', 4],
    ['an object', {}],
  ])('when the step of the base is %s', (_name, step) => {
    const base = file(step as string, null, before);

    it('passes the mode off, with a correction or without it', () => {
      expect(rollBack(base, base)).toEqual([]);
      expect(rollBack(base, file('first', null, before))).toEqual([]);
      expect(rollBack(base, JSON.stringify({ ...JSON.parse(base), note: 'a' }))).toEqual([]);
    });

    it('fails the mode off when the PR writes a different bad step', () => {
      expect(rollBack(base, file('alll', null, before))).toEqual([expect.stringContaining('the step alll is not known')]);
      expect(rollBack(base, file(5 as unknown as string, null, before))).toEqual([
        expect.stringContaining('the step 5 is not known'),
      ]);
    });

    it('fails the mode record, with a correction or without it', () => {
      const record = modeChange(null, 'record');
      expect(rollBack(base, base, record)).toHaveLength(1);
      expect(rollBack(base, file('record', null, before), record)).toHaveLength(1);
    });
  });

  describe('when the history of the base has a null entry', () => {
    const NONE = null as unknown as Step;
    const bad = [before[0], NONE, before[2]];
    const base = file('first', STARTED_AT, bad);

    it('passes the mode off, with a correction or without it', () => {
      expect(rollBack(base, file('first', null, bad))).toEqual([]);
      expect(rollBack(base, file('first', null, before))).toEqual([]);
      expect(rollBack(file('all', ALL_AT, bad), file('first', null, [...bad, rolledBack[3]]))).toEqual([]);
    });

    it('passes the mode off when the entry is an empty list', () => {
      const history = [before[0], [] as unknown as Step, before[2]];
      expect(rollBack(file('first', STARTED_AT, history), file('first', null, history))).toEqual([]);
    });

    it.each<[string, Step[]]>([
      ['removes the entry', [before[0], before[2]]],
      ['removes the entry at the end', [before[0]]],
      ['writes a different bad entry', [before[0], {} as Step, before[2]]],
    ])('fails the mode off when the PR %s', (_name, history) => {
      expect(rollBack(base, file('first', null, history))).not.toEqual([]);
    });

    it('fails the mode off when the PR adds a null entry or replaces an entry with null', () => {
      const good = file('first', STARTED_AT, before);
      expect(rollBack(good, file('first', null, [...before, NONE]))).not.toEqual([]);
      expect(rollBack(good, file('first', null, bad))).not.toEqual([]);
      const noStep = file('first', STARTED_AT, [before[0], {} as Step, before[2]]);
      expect(rollBack(noStep, file('first', null, bad))).not.toEqual([]);
    });

    it('fails each PR that keeps the entry and does not only set the mode off', () => {
      const head = file('first', null, bad);
      for (const sql of [
        modeChange(null, 'record'),
        `${modeChange(OTHER, 'off')}\n${modeChange(null, 'record')}`,
        `${modeChange(OTHER, 'off')}\n${modeChange(DEMO, 'on')}`,
      ]) {
        expect(rollBack(base, head, sql)).toContainEqual(expect.stringContaining('the history entry 2 (undefined)'));
      }
    });
  });

  describe('when an earlier entry of the base has a bad end', () => {
    const bad = (endedAt: string | null) => [{ ...before[0], ended_at: endedAt as string }, ...before.slice(1)];

    it.each([null, 'soon', '2027-01-02T16:00:01Z'])('passes a rollback from all or done with the end %s', (endedAt) => {
      const head = file('first', null, [...bad(endedAt), rolledBack[3]]);
      expect(rollBack(file('all', ALL_AT, bad(endedAt)), head)).toEqual([]);
      const done = [...bad(endedAt), past('all', ALL_AT, '2027-01-02T15:20:00Z')];
      expect(rollBack(file('done', null, done), head)).toEqual([]);
      expect(rollBack(file('done', null, done), file('first', null, rolledBack))).toEqual([]);
    });

    it('fails a rollback that adds the bad end', () => {
      const problems = rollBack(BASES.all, file('first', null, [...bad(null), rolledBack[3]]));
      expect(problems).toEqual([expect.stringContaining('the history entry 1 (record) must have an ended_at')]);
    });

    it('passes the mode off when the base and the head have a bad end of all', () => {
      const history = [...before, { ...rolledBack[3], ended_at: 'soon' }];
      expect(rollBack(file('first', STARTED_AT, history), file('first', null, history))).toEqual([]);
    });
  });

  it.each(['record', 'demo', 'first'])('passes a rollback from %s that keeps the step', (step) => {
    const history = before.filter((entry) => entry.step !== step);
    expect(rollBack(file(step, STARTED_AT, history), file(step, null, history))).toEqual([]);
  });

  describe('a PR that changes the release file only', () => {
    const change = (base: string, head: string) =>
      run([{ status: 'M', path: RELEASE }], { base: { [RELEASE]: base }, head: { [RELEASE]: head } }).problems;

    it('passes the start time of all, and the step done', () => {
      expect(change(BASES['all with no start time'], BASES.all)).toEqual([]);
      expect(change(BASES.all, BASES.done)).toEqual([]);
    });

    it('fails when it removes the start time of all', () => {
      expect(change(BASES.all, BASES['all with no start time'])).toHaveLength(1);
    });

    it('fails when done becomes all again', () => {
      expect(change(BASES.done, BASES.all)).toHaveLength(1);
    });

    it.each<[string, Step[]]>([
      ['removes all from the history', before],
      ['gives all an earlier end', [...before, past('all', ALL_AT, ALL_AT)]],
    ])('fails after a rollback when it %s', (_name, history) => {
      expect(change(file('first', null, rolledBack), file('first', '2027-01-02T15:40:00Z', history))).toHaveLength(1);
    });

    const allUntil = (endedAt: unknown) => [...before, { ...past('all', ALL_AT, ''), ended_at: endedAt as string }];
    const BAD_END = `${RELEASE}: the last step all in the history must have an ended_at that is a time and not later than now`;
    const BAD_ENDS = [null, 'soon', '2027-01-02T16:00:01Z'];

    it.each(BAD_ENDS)('fails the step done when the end of all is %s', (endedAt) => {
      expect(change(BASES.all, file('done', null, allUntil(endedAt)))).toEqual([BAD_END]);
    });

    it.each(BAD_ENDS)('fails after a rollback when the end of all becomes %s', (endedAt) => {
      expect(change(file('first', null, rolledBack), file('first', null, allUntil(endedAt)))).toEqual([BAD_END]);
    });

    it('fails a new release file with a bad end of all', () => {
      const head = { [RELEASE]: file('done', null, allUntil(null)) };
      expect(run([{ status: 'A', path: RELEASE }], { head }).problems).toEqual([BAD_END]);
    });

    describe.each(BAD_ENDS)('when the end of all in the base is %s', (endedAt) => {
      it.each(['done', 'first'])('permits a correction in the step %s', (step) => {
        expect(change(file(step, null, allUntil(endedAt)), file(step, null, rolledBack))).toEqual([]);
      });

      it('fails a PR that keeps the bad end', () => {
        const history = allUntil(endedAt);
        expect(change(file('first', null, history), file('first', '2027-01-02T15:40:00Z', history))).toEqual([BAD_END]);
      });

      it('fails a PR that removes all', () => {
        const problems = change(file('first', null, allUntil(endedAt)), file('first', null, before));
        expect(problems).toHaveLength(1);
        expect(problems[0]).toContain('cannot remove the last step all');
      });

      it('permits a rollback from done with a good end', () => {
        expect(rollBack(file('done', null, allUntil(endedAt)), file('first', null, rolledBack))).toEqual([]);
      });
    });

    // The entry has the end of all from the step done, and not the time of the rollback.
    it('fails a rollback from done that keeps the end of all', () => {
      const end = '2027-01-02T15:20:00Z';
      const head = file('first', null, allUntil(end));
      for (const problems of [change(BASES.done, head), rollBack(BASES.done, head)]) {
        expect(problems).toHaveLength(1);
        expect(problems[0]).toContain(`This "ended_at" must be later than ${end}`);
      }
    });

    describe('the history of the base stays', () => {
      const [record, demo] = before;
      const T = (time: string) => `2027-01-02T${time}:00Z`;
      const replay = past('replay', '2026-12-29T18:00:00Z', '2026-12-29T18:00:00Z');
      const record1 = past('record', T('10:00'), T('11:00'));
      const demo1 = past('demo', T('11:00'), T('12:00'));
      const first1 = past('first', T('12:00'), T('13:00'));
      const record2 = past('record', T('13:00'), T('14:00'), 'running');
      const demo2 = past('demo', T('14:00'), T('15:00'));
      const cycle = [replay, record1, demo1, first1, record2];
      const inDemo = file('demo', T('14:00'), cycle);

      it('passes the next step with an honest history', () => {
        expect(change(inDemo, file('first', null, [...cycle, demo2]))).toEqual([]);
      });

      it('fails the next step when the PR replaces an entry', () => {
        const problems = change(inDemo, file('first', null, [...cycle.slice(0, 4), demo2, demo2]));
        expect(problems).toContain(`${RELEASE}: a PR cannot remove, move or change the history entry 5 (record) of the base`);
      });

      it.each<[string, Step[], string]>([
        ['removes the last entry', cycle.slice(0, 4), '5 (record)'],
        ['removes an entry in the middle', [replay, record1, demo1, record2], '4 (first)'],
        ['changes the order', [replay, record1, demo1, record2, first1], '4 (first)'],
        ['changes a step', [replay, record1, demo1, first1, { ...record2, step: 'demo' }], '5 (record)'],
        ['adds an entry before the others', [replay, ...cycle], '2 (record)'],
        ['changes a start time', [...cycle.slice(0, 4), { ...record2, started_at: T('10:00') }], '5 (record)'],
        ['removes a start time', [...cycle.slice(0, 4), { ...record2, started_at: null }], '5 (record)'],
        ['gives an earlier end', [...cycle.slice(0, 4), { ...record2, ended_at: T('13:30') }], '5 (record)'],
        ['removes an end', [...cycle.slice(0, 4), { ...record2, ended_at: null as unknown as string }], '5 (record)'],
        ['gives an end later than now', [...cycle.slice(0, 4), { ...record2, ended_at: T('16:01') }], '5 (record)'],
        ['has no history', [], '1 (replay)'],
      ])('fails a PR that keeps the step and %s', (_name, history, entry) => {
        const problems = change(inDemo, file('demo', T('14:00'), history));
        expect(problems[0]).toContain(`the history entry ${entry}`);
      });

      it.each<[string, Step]>([
        ['the result passed', { ...record2, result: 'passed' }],
        ['the result rolled_back', { ...record2, result: 'rolled_back' }],
        ['a later end', { ...record2, ended_at: T('15:00') }],
        ['the same start in a different time zone', { ...record2, started_at: '2027-01-02T14:00:00+01:00' }],
      ])('passes a PR that keeps the step and writes %s', (_name, entry) => {
        expect(change(inDemo, file('demo', T('14:00'), [...cycle.slice(0, 4), entry]))).toEqual([]);
      });

      it.each<[string, Step, Step]>([
        ['a start that is null', { ...record2, started_at: null }, record2],
        ['a start that is not a time', { ...record2, started_at: 'soon' }, record2],
        ['a start later than now', { ...record2, started_at: T('16:01') }, record2],
        ['an end that is null', { ...record2, ended_at: null as unknown as string }, record2],
        ['an end later than now', { ...record2, ended_at: T('16:01') }, record2],
        ['a step that is not known', { ...record2, step: 'recrod' }, record2],
      ])('permits a correction of %s', (_name, old, entry) => {
        const history = (last: Step) => file('demo', T('14:00'), [...cycle.slice(0, 4), last]);
        expect(change(history(old), history(entry))).toEqual([]);
      });

      it('fails when the entry of the old step has a different start time', () => {
        for (const startedAt of [T('11:00'), null]) {
          const head = file('first', null, [...cycle, { ...demo2, started_at: startedAt }]);
          expect(change(inDemo, head)).toContain(
            `${RELEASE}: started_at of the history entry 6 (demo) must be the started_at of the base`,
          );
        }
      });

      // The old record.json becomes good again when the last entry of record has the old start.
      it.each<[string, string, string, Step[]]>([
        ['a second new entry', inDemo, 'first', [...cycle, record1, demo2]],
        ['a new entry and the same step', inDemo, 'demo', [...cycle, record1]],
        ['the entry of a step with no start', file('record', null, cycle.slice(0, 4)), 'demo', [...cycle.slice(0, 4), record1]],
        [
          'an old entry with no start',
          file('demo', T('14:00'), [...cycle.slice(0, 4), { ...record2, started_at: null }]),
          'demo',
          [...cycle.slice(0, 4), { ...record2, started_at: record1.started_at }],
        ],
      ])('fails a PR that writes an old start in %s', (_name, base, step, history) => {
        const head = file(step, step === 'demo' ? T('14:00') : null, history);
        const place = history.length === 7 ? 6 : history.length;
        expect(change(base, head)).toContain(
          `${RELEASE}: started_at of the history entry ${place} (record) is not later than an earlier entry`,
        );
      });

      // The old gate file becomes good again when the present step has its old start.
      it.each<[string, string, string]>([
        ['demo, which had a new start', inDemo, file('demo', T('11:00'), cycle)],
        ['demo, which had no start', file('demo', null, cycle), file('demo', T('11:00'), cycle)],
        ['first, which starts again', inDemo, file('first', T('12:00'), [...cycle, demo2])],
        ['first, directly after record', file('record', T('13:00'), cycle.slice(0, 4)), file('first', T('12:00'), cycle)],
      ])('fails a PR that writes the old start in the present step %s', (_name, base, head) => {
        expect(change(base, head)).toEqual([
          `${RELEASE}: started_at of the present step (${JSON.parse(head).step}) is not later than an earlier entry`,
        ]);
      });

      it.each<[string, string, string]>([
        ['the first start', file('demo', null, cycle), inDemo],
        ['a corrected start', inDemo, file('demo', T('14:30'), cycle)],
        ['no start', inDemo, file('demo', null, cycle)],
        ['the same start in a different time zone', inDemo, file('demo', '2027-01-02T15:00:00+01:00', cycle)],
      ])('passes a PR that writes %s in the present step', (_name, base, head) => {
        expect(change(base, head)).toEqual([]);
      });

      it('fails a new entry with the same start as an earlier entry of the same step', () => {
        const base = file('record', null, [replay, record1]);
        const head = file('demo', null, [replay, record1, { ...record1, ended_at: T('12:00') }]);
        expect(change(base, head)).toEqual([
          `${RELEASE}: started_at of the history entry 3 (record) is not later than an earlier entry`,
        ]);
      });

      // The gate reads the order of the list, so the old demo.json stays good.
      it.each<[string, string, Step[]]>([
        ['a new entry', inDemo, [...cycle, { ...record2, started_at: T('15:00'), ended_at: T('15:30') }]],
        ['a new entry with a start later than now', inDemo, [...cycle, { ...record2, started_at: T('17:00') }]],
        [
          'an old entry with no start',
          file('demo', T('14:00'), [...cycle.slice(0, 4), { ...record2, started_at: null }]),
          [...cycle.slice(0, 4), { ...record2, started_at: T('15:00') }],
        ],
      ])('fails a start later than the start of the same present step in %s', (_name, base, history) => {
        expect(change(base, file('demo', T('14:00'), history))).toEqual([
          `${RELEASE}: started_at of the history entry ${history.length} (record) is later than the start of the present step (demo)`,
        ]);
      });

      it('passes a new entry that starts before the same present step', () => {
        const entry = { ...record2, started_at: T('13:30') };
        expect(change(inDemo, file('demo', T('14:00'), [...cycle, entry]))).toEqual([]);
      });

      it('passes the mode off when an old entry starts later than the present step', () => {
        const history = [...cycle, { ...record2, started_at: T('15:00'), ended_at: T('15:30') }];
        const base = file('demo', T('14:00'), history);
        expect(rollBack(base, base)).toEqual([]);
        expect(rollBack(base, JSON.stringify({ ...JSON.parse(base), note: 'a' }))).toEqual([]);
        expect(rollBack(base, file('demo', null, history))).toEqual([]);
      });

      it('fails a new entry that starts before an earlier entry of a different step', () => {
        const base = file('first', null, [replay, record1, demo1]);
        const head = file('all', null, [replay, record1, demo1, { ...first1, started_at: T('10:30') }]);
        expect(change(base, head)).toEqual([
          `${RELEASE}: started_at of the history entry 4 (first) is not later than an earlier entry`,
        ]);
      });

      it('passes the mode off when the base has entries in a bad order', () => {
        const history = [replay, demo1, record1];
        expect(rollBack(file('first', T('12:00'), history), file('first', null, history))).toEqual([]);
      });

      it('fails a bad value when the PR sets only a different feature to off', () => {
        const history = [record, { ...demo, ended_at: 'soon' }];
        const base = file('first', STARTED_AT, history);
        const head = file('first', null, history);
        const sql = modeChange(null, 'off');
        expect(rollBack(base, head, sql)).toEqual([]);
        expect(rollBack(base, head, sql.replace('punch_reminders', 'other_feature'))).toEqual([
          expect.stringContaining('the history entry 2 (demo) must have an ended_at'),
        ]);
      });

      it('passes a new entry at the end when the step does not change', () => {
        expect(change(inDemo, file('demo', T('14:00'), [...cycle, demo2]))).toEqual([]);
      });

      it.each<[string, string, string]>([
        ['the present step', file('firsst', null, [record, demo]), 'the step firsst is not known'],
        ['an entry', file('first', null, [{ ...record, step: 'recrod' }, demo]), 'the history entry 1 (recrod)'],
        ['the end of an entry', file('first', null, [record, { ...demo, ended_at: 'soon' }]), 'the history entry 2 (demo)'],
      ])('fails a new release file, and a PR that keeps it, with a bad value in %s', (_name, text, problem) => {
        const added = run([{ status: 'A', path: RELEASE }], { head: { [RELEASE]: text } }).problems;
        expect(added).toEqual([expect.stringContaining(problem)]);
        const kept = JSON.stringify({ ...JSON.parse(text), note: 'a' });
        expect(change(text, kept)).toEqual([expect.stringContaining(problem)]);
      });

      it('fails a PR that writes a step that is not known, and permits the correction', () => {
        const good = file('first', null, [record, demo]);
        const bad = file('firsst', null, [record, demo]);
        expect(change(file('demo', null, [record]), bad)).toEqual([expect.stringContaining('the step firsst is not known')]);
        expect(change(bad, good)).toEqual([]);
        expect(change(bad, file('first', null, [record]))).toEqual([expect.stringContaining('the history entry 2 (demo)')]);
      });
    });

    describe('a step cannot vanish', () => {
      const missing = (step: string) =>
        `${RELEASE}: a PR that changes the step must add the step ${step} of the base at the end of the history`;
      const [record, demo] = before;

      it('passes when the PR adds the present step to the history', () => {
        expect(change(file('record', STARTED_AT, []), file('demo', null, [record]))).toEqual([]);
        expect(change(file('first', STARTED_AT, [record, demo]), file('record', null, before))).toEqual([]);
      });

      it.each<[string, Step[]]>([
        ['adds no entry', before],
        ['puts the entry in a different place', [record, ...before]],
        ['removes the entries after an old entry of the step', [record]],
        ['has no history', []],
      ])('fails the change from record to first when the PR %s', (_name, history) => {
        expect(change(file('record', null, before), file('first', null, history))).toEqual([missing('record')]);
      });

      it('fails the step done with no entry for all', () => {
        expect(change(BASES.all, file('done', null, before))).toEqual([missing('all')]);
      });

      it('reads a history that is not a list as an empty history', () => {
        const head = JSON.stringify({ ...JSON.parse(file('demo', null, [])), history: 'record' });
        expect(change(file('record', null, []), head)).toEqual([missing('record')]);
      });

      it('passes a rollback from done, because all is in the history already', () => {
        expect(change(BASES.done, file('record', null, rolledBack))).toEqual([]);
      });
    });
  });

  describe('the next mode change', () => {
    const turnOn = (restaurantId: string | null, base: string, gates: Files, now = NOW) => {
      const files = [{ status: 'A', path: MIGRATION }];
      const head: Files = { [RELEASE]: base, ...gates, [MIGRATION]: modeChange(restaurantId, 'on') };
      if (restaurantId === null) {
        files.push({ status: 'M', path: RELEASE });
        head[RELEASE] = releaseForAll(base);
      }
      return evaluate({ ...input(files, { [RELEASE]: base }, head), now }).problems;
    };

    it('passes the old first.json before a rollback', () => {
      expect(turnOn(null, file('first', STARTED_AT, before.slice(0, 2)), gateFiles('first'))).toEqual([]);
    });

    it.each<[string, string]>([
      ['first with no start time', file('first', null, rolledBack)],
      ['first with the old start time', file('first', STARTED_AT, rolledBack)],
      ['record with no start time', file('record', null, rolledBack)],
      ['record with a new start time', file('record', '2027-01-02T15:40:00Z', rolledBack)],
      ['first with an end of all that is not a time', file('first', STARTED_AT, [...before, past('all', ALL_AT, 'soon')])],
    ])('fails the old first.json when the present step is %s', (_name, base) => {
      expect(turnOn(null, base, gateFiles('first'))).toContainEqual(expect.stringContaining(gatePath('first')));
    });

    // A rollback before the step all leaves no entry for all in the history.
    describe('after a rollback with no step all', () => {
      const old = (step: string, earlier: string) =>
        `${gatePath(step)}: the result of the step ${step} is old, because the earlier step ${earlier} started after it`;
      const again = past('record', '2027-01-02T15:40:00Z', NOW.toISOString());

      it('fails the old first.json after a rollback from first to record', () => {
        expect(turnOn(null, file('record', null, before), gateFiles('first'))).toEqual([old('first', 'record')]);
      });

      it('fails the old first.json after the later steps', () => {
        const base = file('demo', '2027-01-02T15:50:00Z', [...before, again]);
        expect(turnOn(null, base, gateFiles('first'))).toEqual([old('first', 'record')]);
      });

      it('fails the old first.json when a null entry is before the earlier step', () => {
        const history = [before[2], null as unknown as Step, again];
        const base = file('demo', '2027-01-02T15:50:00Z', history);
        expect(turnOn(null, base, gateFiles('first'))).toContain(old('first', 'undefined'));
      });

      it('fails the old demo.json, and a gate file that a PR adds', () => {
        const base = file('first', null, [...before, again]);
        expect(turnOn(FIRST, base, gateFiles('record', 'demo'))).toContain(old('demo', 'record'));
        const path = gatePath('demo');
        const { problems } = run([{ status: 'A', path }], { base: { [RELEASE]: base }, head: gateFiles('demo') });
        expect(problems).toEqual([old('demo', 'record')]);
      });

      it('passes the record and the demo result in the step demo', () => {
        const history = [past('record', STARTED_AT, STARTED_AT, 'running')];
        expect(turnOn(FIRST, file('demo', STARTED_AT, history), gateFiles('record', 'demo'))).toEqual([]);
      });
    });

    it('fails the old demo.json after a rollback when record has no start time', () => {
      const history = rolledBack.filter((entry) => entry.step !== 'record');
      expect(turnOn(FIRST, file('first', null, history), gateFiles('record', 'demo'))).toContain(
        `${gatePath('demo')}: the step demo started before the end of the last step all`,
      );
    });

    it('fails the old record.json when record starts again after all with the old start time', () => {
      expect(turnOn(FIRST, file('demo', null, [...rolledBack, before[0]]), gateFiles('record', 'demo'))).toContain(
        `${gatePath('record')}: the step record started before the end of the last step all`,
      );
    });

    // An owner can merge a rollback that has no release file.
    it.each(['all', 'done'])('fails the old first.json when the base has the step %s', (name) => {
      expect(turnOn(null, BASES[name], gateFiles('first'))).toContain(
        `${RELEASE}: the step of the base is ${name}, so the result of first is not new`,
      );
    });

    it('fails the old demo.json after a rollback to record', () => {
      const problems = turnOn(FIRST, file('demo', null, [...rolledBack, past('record', '2027-01-02T15:40:00Z', NOW.toISOString())]), gateFiles('record', 'demo'));
      expect(problems).toHaveLength(2);
    });

    it('fails the old demo.json with a new record.json', () => {
      const start = '2027-01-02T15:40:00Z';
      const end = '2027-01-03T15:40:00Z';
      const record = JSON.stringify(gateResult('record', { window_start: start, window_end: end, checked_at: end }));
      const head = { ...gateFiles('demo'), [gatePath('record')]: record };
      const problems = turnOn(FIRST, file('record', start, rolledBack), head, new Date(end));
      expect(problems).toHaveLength(1);
      expect(problems[0]).toContain(gatePath('demo'));
    });

    // The proof of `record` and `demo` stays good when no reminder was wrong.
    it('passes a new cycle after a rollback to first', () => {
      expect(turnOn(FIRST, file('first', null, rolledBack), gateFiles('record', 'demo'))).toEqual([]);
      const start = '2027-01-02T17:00:00Z';
      const end = '2027-01-03T17:00:00Z';
      const text = JSON.stringify(gateResult('first', { window_start: start, window_end: end, checked_at: end }));
      const now = new Date('2027-01-03T18:00:00Z');
      expect(turnOn(null, file('first', start, rolledBack), { [gatePath('first')]: text }, now)).toEqual([]);
    });

    it('passes a new cycle after a rollback to record', () => {
      const start = '2027-01-02T17:00:00Z';
      const end = '2027-01-03T17:00:00Z';
      const now = new Date('2027-01-03T18:00:00Z');
      const gate = (step: string) =>
        JSON.stringify(gateResult(step, { window_start: start, window_end: end, checked_at: end }));
      const head = Object.fromEntries(['record', 'demo', 'first'].map((step) => [gatePath(step), gate(step)]));
      const record = past('record', start, start);
      expect(turnOn(FIRST, file('demo', start, [...rolledBack, record]), head, now)).toEqual([]);
      expect(turnOn(null, file('first', start, [...rolledBack, record, past('demo', start, start)]), head, now)).toEqual([]);
    });
  });
});

describe('evaluate: gate files', () => {
  const problemsFor = (file: string, text: string, status = 'A') =>
    run([{ status, path: file }], { base: { [RELEASE]: release() }, head: { [file]: text } }).problems;

  it.each(['record', 'demo', 'first'])('passes a good %s file', (step) => {
    expect(problemsFor(gatePath(step), JSON.stringify(gateResult(step), null, 2))).toEqual([]);
  });

  it('passes a result that does not permit a change', () => {
    const result = gateResult('replay', { restaurant_id: null, wrong: 2 });
    expect(problemsFor(gatePath('replay'), JSON.stringify(result))).toEqual([]);
  });

  it('passes a delete of a gate file', () => {
    expect(run([{ status: 'D', path: gatePath('record') }]).ok).toBe(true);
  });

  const good = JSON.stringify(gateResult('record'));
  it.each([
    ['an unknown field', JSON.stringify(gateResult('record', { employee_email: 'x' }))],
    ['a missing field', JSON.stringify(gateResult('record', { wrong: undefined }))],
    ['a field with the wrong type', JSON.stringify(gateResult('record', { records: ['x'] }))],
    ['text in restaurant_id', JSON.stringify(gateResult('record', { restaurant_id: 'x' }))],
    ['a different feature', JSON.stringify(gateResult('record', { feature: 'other' }))],
    ['a different step', JSON.stringify(gateResult('demo'))],
    ['a field two times', `{"wrong":"x",${good.slice(1)}`],
    ['the field __proto__', `{"__proto__":{"a":"x"},${good.slice(1)}`],
    ['no JSON object', '[]'],
    ['no JSON', `${good} x`],
  ])('fails a file with %s', (_name, text) => {
    const problems = problemsFor(gatePath('record'), text);
    expect(problems.length).toBeGreaterThan(0);
    expect(problems[0]).toContain(gatePath('record'));
  });

  it.each(['M', 'R', 'C', 'T'])('checks a file with the status %s', (status) => {
    expect(problemsFor(gatePath('record'), '{}', status)).not.toEqual([]);
  });

  it('fails a file that the gate cannot read', () => {
    expect(run([{ status: 'A', path: gatePath('record') }]).ok).toBe(false);
  });

  it.each([
    ['docs/factory/gates/record.json'],
    ['docs/factory/gates/punch_reminders/notes.md'],
    ['docs/factory/gates/punch_reminders/a/record.json'],
    ['docs/factory/gates/punch_reminders/a@b.json'],
  ])('fails the path %s', (file) => {
    expect(problemsFor(file, good)).toHaveLength(1);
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
    'dev-tools/factory-gate-result.mjs',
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
      'dev-tools/factory-gate-result.mjs.md',
    ].map((file) => ({ status: 'M', path: file }));
    expect(run(files).problems).toEqual([]);
  });
});

describe('checkGateResult', () => {
  const changeFor = (step: string) => ({
    feature: 'punch_reminders',
    restaurantId: step === 'first' ? null : FIRST,
    mode: 'on' as const,
  });
  const check = (step: string, change: Record<string, unknown> = {}) =>
    checkGateResult(gateResult(step, change), changeFor(step), NOW);

  it.each(['record', 'demo', 'first'])('passes a good %s result', (step) => {
    expect(check(step)).toEqual([]);
  });

  it('passes each limit value', () => {
    expect(check('record', { records: 5, health_percent: 99, max_rows_in_run: 20 })).toEqual([]);
    expect(checkGateResult(gateResult('record'), changeFor('record'), new Date('2027-01-04T15:00:00Z'))).toEqual([]);
  });

  it.each(Object.keys(gateResult('demo')))('fails when %s is missing', (field) => {
    const result = gateResult('demo');
    delete result[field];
    const problems = checkGateResult(result, changeFor('demo'), NOW);
    expect(problems.join()).toContain(field);
  });

  // A replay file has no `sent`, because a replay sends nothing.
  it.each(['record', 'first'])('passes a %s result with no sent', (step) => {
    const { sent: _sent, ...result } = gateResult(step);
    expect(checkGateResult(result, changeFor(step), NOW)).toEqual([]);
  });

  it.each<[string, unknown]>([
    ['feature', 1],
    ['step', null],
    ['restaurant_id', 5],
    ['checked_at', 'yesterday'],
    ['window_start', 1],
    ['window_end', null],
    ['records', '7'],
    ['wrong', false],
    ['not_known', null],
    ['no_channel', 1.5],
    ['sent', '3'],
    ['max_rows_in_run', -1],
    ['health_percent', '99.9'],
    ['secrets_ok', 'true'],
  ])('fails when %s has the wrong type', (field, value) => {
    expect(check('record', { [field]: value }).join()).toContain(field);
  });

  it.each([[null], [[]], ['text'], [undefined]])('fails a result that is not an object: %j', (value) => {
    expect(checkGateResult(value, changeFor('record'), NOW)).toHaveLength(1);
  });

  it('fails a result of a different feature', () => {
    expect(check('record', { feature: 'other' })).toHaveLength(1);
  });

  it('fails a result of a different step', () => {
    expect(checkGateResult(gateResult('record'), changeFor('first'), NOW)).toHaveLength(1);
    expect(checkGateResult(gateResult('first'), changeFor('record'), NOW)).toHaveLength(1);
    expect(check('record', { step: 'replay' })).toHaveLength(1);
  });

  it.each<[string, string, Record<string, unknown>]>([
    ['checked_at is later than now', 'record', { checked_at: '2027-01-02T16:00:01Z' }],
    ['wrong is not 0', 'record', { wrong: 1 }],
    ['wrong is not 0 in the demo', 'demo', { wrong: 1 }],
    ['max_rows_in_run is more than 20', 'record', { max_rows_in_run: 21 }],
    ['secrets_ok is not true', 'record', { secrets_ok: false }],
    ['the record window is less than 24 hours', 'record', { window_start: '2027-01-01T15:00:01Z' }],
    ['the first window is less than 24 hours', 'first', { window_start: '2027-01-01T15:00:01Z' }],
    ['health_percent is less than 99 for record', 'record', { health_percent: 98.9 }],
    ['health_percent is less than 99 for first', 'first', { health_percent: 98.9 }],
    ['records is less than 5 for record', 'record', { records: 4 }],
    ['records is less than 5 for first', 'first', { records: 4 }],
    ['records is less than 3 for demo', 'demo', { records: 2 }],
    ['records is more than 3 for demo', 'demo', { records: 4 }],
    ['a demo message was not sent', 'demo', { sent: 2 }],
    ['no demo message was sent', 'demo', { sent: 0 }],
    ['a demo person has no channel', 'demo', { no_channel: 1 }],
    ['window_end is later than checked_at', 'record', { window_end: '2027-01-02T15:00:01Z' }],
    ['window_end is later than checked_at in the demo', 'demo', { window_end: '2027-01-02T15:00:01Z' }],
    [
      'window_end is more than 48 hours old',
      'record',
      { window_start: '2026-12-30T00:00:00Z', window_end: '2026-12-31T15:59:59Z' },
    ],
    [
      'window_end is more than 48 hours old in the demo',
      'demo',
      { window_start: '2026-12-30T00:00:00Z', window_end: '2026-12-31T15:59:59Z' },
    ],
    ['the demo window ends before it starts', 'demo', { window_start: '2027-01-02T15:00:01Z' }],
    ['there is an unknown field', 'record', { employee_email: 'x' }],
    ['restaurant_id is not a UUID', 'record', { restaurant_id: 'x' }],
  ])('fails when %s', (_name, step, change) => {
    expect(check(step, change)).toHaveLength(1);
  });

  // The window cannot end after `checked_at`, thus its end is also too old.
  it('fails when checked_at is more than 48 hours old', () => {
    const problems = check('record', {
      checked_at: '2026-12-31T15:59:59Z',
      window_start: '2026-12-30T00:00:00Z',
      window_end: '2026-12-31T15:59:59Z',
    });
    expect(problems).toEqual([
      'checked_at is more than 48 hours old',
      'window_end is more than 48 hours old',
    ]);
  });

  it('does not apply the window and health limits to the demo', () => {
    expect(check('demo', { window_start: '2027-01-02T14:00:00Z', health_percent: 50 })).toEqual([]);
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
    commit({ 'docs/a.md': 'a', [RELEASE]: release(OTHER) });
    git('tag', 'old');
    // The base branch moves after the `stale` branch starts.
    commit({ [RELEASE]: release(DEMO), 'src/hooks/useRoles.ts': 'a' });
    branch('docs', { 'docs/b.md': 'b' });
    branch('drop', { [MIGRATION]: 'DROP TABLE x;' });
    branch('demo', { [MIGRATION]: modeChange(DEMO, 'on') });
    branch('stale', { [MIGRATION]: modeChange(OTHER, 'on') }, 'old');
    branch('stale-docs', { 'docs/b.md': 'b' }, 'old');
  });

  afterAll(() => rmSync(repo, { recursive: true, force: true }));

  it('exits 0 for a pass', () => {
    expect(gate('--base', 'main', '--head', 'docs').status).toBe(0);
    expect(gate('--base', 'main', '--head', 'demo').status).toBe(0);
  });

  it('exits 1 for a fail and prints the problem', () => {
    const result = gate('--base', 'main', '--head', 'drop');
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('DROP TABLE x');
  });

  it('reads the release file from the base, not from the merge base', () => {
    expect(gate('--base', 'main', '--head', 'stale').status).toBe(1);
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
