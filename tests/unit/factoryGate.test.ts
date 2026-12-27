import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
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
const RELEASE = 'docs/factory/releases/punch_reminders.json';
const gatePath = (step: string) => `docs/factory/gates/punch_reminders/${step}.json`;

type Files = Record<string, string>;
type Entry = { status: string; path: string; from?: string };
type Mode = 'off' | 'record' | 'on';

const reader = (files: Files) => (file: string) => files[file] ?? null;

function run(files: Entry[], { base = {}, head = {} }: { base?: Files; head?: Files } = {}) {
  return evaluate({ files, readBase: reader(base), readHead: reader(head), now: NOW });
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
VALUES ('punch_reminders', '${restaurantId}', '${mode}')
ON CONFLICT (feature_key, restaurant_id)
DO UPDATE SET mode = EXCLUDED.mode, updated_at = now();`;
}

const release = (demo = DEMO, first = FIRST, step = 'record') =>
  JSON.stringify({ feature: 'punch_reminders', step, restaurants: { demo, first }, history: [] });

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
    max_rows_in_run: 3,
    health_percent: 99.9,
    secrets_ok: true,
    ...change,
  };
}

const gateFiles = (...steps: string[]): Files =>
  Object.fromEntries(steps.map((step) => [gatePath(step), JSON.stringify(gateResult(step))]));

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

  it.each<[Mode, string | null]>([
    ['record', null],
    ['off', null],
    ['record', OTHER],
    ['off', OTHER],
  ])('passes a mode change to %s with no gate file (restaurant %s)', (mode, restaurantId) => {
    expect(runMigration(modeChange(restaurantId, mode))).toEqual({ ok: true, problems: [] });
  });

  it('fails a mode change to on with no gate file', () => {
    const result = runMigration(modeChange(null, 'on'), { base });
    expect(result.ok).toBe(false);
    expect(result.problems[0]).toContain(gatePath('first'));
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
    expect(runMigration(modeChange(null, 'on'), { base, head: gateFiles('first') }).problems).toEqual([]);
  });

  it.each<[string, string]>([
    ['a failed result', JSON.stringify(gateResult('first', { wrong: 1 }))],
    ['the result of another restaurant', JSON.stringify(gateResult('first', { restaurant_id: OTHER }))],
    ['text that is not JSON', '{'],
  ])('fails all restaurants with %s', (_name, text) => {
    const result = runMigration(modeChange(null, 'on'), { base, head: { [gatePath('first')]: text } });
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
    const head = { [RELEASE]: release(DEMO, FIRST, 'first') };
    expect(run([{ status: 'M', path: RELEASE }], { base, head }).problems).toEqual([]);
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

describe('evaluate: protected paths', () => {
  it.each([
    '.github/workflows/factory-gate.yml',
    '.github/CODEOWNERS',
    'dev-tools/factory-gate.mjs',
    'dev-tools/factory-gate-result.mjs',
    'dev-tools/lib/sql-statements.mjs',
    'dev-tools/lint-git.mjs',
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
    ];
    expect(run(files)).toEqual({ ok: true, problems: [] });
  });

  it('passes a path that is only similar to a protected path', () => {
    const files = [
      'src/hooks/useProducts.ts',
      'src/utils/multiplier.ts',
      'supabase/functions/toast-sync-data/index.ts',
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

  it.each(Object.keys(gateResult('record')))('fails when %s is missing', (field) => {
    const result = gateResult('record');
    delete result[field];
    const problems = checkGateResult(result, changeFor('record'), NOW);
    expect(problems.join()).toContain(field);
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
    ['checked_at is more than 48 hours old', 'record', { checked_at: '2026-12-31T15:59:59Z' }],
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
  ])('fails when %s', (_name, step, change) => {
    expect(check(step, change)).toHaveLength(1);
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
  /** Commit the files on a new branch from `start`. Then go back to main. */
  const branch = (name: string, files: Files, start = 'main') => {
    git('checkout', '-b', name, start);
    commit(files);
    git('checkout', 'main');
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

  it('exits 2 for a usage error or an unknown commit', () => {
    expect(gate('--base', 'main').status).toBe(2);
    expect(gate('--base', 'main', '--head', 'docs', '--x').status).toBe(2);
    expect(gate('--base', 'main', '--head', 'not-a-ref').status).toBe(2);
  });
});
