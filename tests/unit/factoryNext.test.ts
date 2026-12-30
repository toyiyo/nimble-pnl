import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, expect } from 'vitest';
import { nextStep } from '../../dev-tools/factory-next.mjs';

const PLAN_PATH = 'docs/plan.md';
const RELEASE_PATH = 'docs/factory/releases/reminders.json';
const PLAN = [
  '# Plan',
  '',
  `The release file is \`${RELEASE_PATH}\`.`,
  '',
  '```markdown',
  '### Task 9: an example in a code fence',
  '```',
  '',
  '### Task 1: first',
  '### Task 2: second',
  '### Task 3: third',
].join('\n');
const HEADER = `# SDD ledger — plan: ${PLAN_PATH}`;
const done = (task: number, head = 'bbbbbbb', end = 'review clean') =>
  `Task ${task}: complete (commits aaaaaaa..${head}, ${end})`;
const ledger = (...lines: string[]) => [HEADER, ...lines].join('\n');
const next = (lines: string[], extra: { commits?: string[]; release?: object | null } = {}) =>
  nextStep({ plan: PLAN, ledger: ledger(...lines), commits: [], release: null, ...extra });
const allDone = [done(1), done(2), done(3, 'ccccccc', '2 parked')];

describe('nextStep', () => {
  it('gives the first task with no complete line', () => {
    expect(next([done(1)])).toMatchObject({ kind: 'task', id: '2' });
    expect(next([])).toMatchObject({ kind: 'task', id: '1' });
  });

  it('gives a task that is open before a later task with a complete line', () => {
    expect(next([done(2), done(1)])).toMatchObject({ kind: 'task', id: '3' });
    expect(next([done(1), done(3)])).toMatchObject({ kind: 'task', id: '2' });
  });

  it.each([
    'Task 1: files complete (commits aaaaaaa..bbbbbbb, review clean)',
    'Task 1: BASE aaaaaaa',
    'Task 1: fix round 1/5 (commits aaaaaaa..bbbbbbb)',
    'Task 1: minor (deferred): the task is complete',
    'Task 1: complete (commits aaaaaaa..bbbbbbb, review open)',
  ])('does not read "%s" as a complete line', (line) => {
    expect(next([line])).toMatchObject({ kind: 'task', id: '1' });
  });

  it('gives kind check when commits exist after the last complete line', () => {
    const result = next([done(1)], { commits: ['1234567 feat: half of task 2'] });
    expect(result).toMatchObject({ kind: 'check', id: '2' });
    expect(result.text).toContain('1234567 feat: half of task 2');
    expect(result.text).toContain('git status');
    expect(result.text).not.toMatch(/Task 2 is complete/);
  });

  it('gives the release step when all tasks are complete', () => {
    const release = { step: 'record', started_at: '2027-01-01T00:00:00Z' };
    const result = next(allDone, { release, commits: ['1234567 chore: release'] });
    expect(result).toMatchObject({ kind: 'release', id: 'record' });
    expect(result.text).toContain(RELEASE_PATH);
    expect(result.text).toContain('2027-01-01T00:00:00Z');
  });

  it('says that a release step with a null start time did not start', () => {
    const result = next(allDone, { release: { step: 'demo', started_at: null } });
    expect(result.text).toContain('no start time');
  });

  it('gives the release step and says that the release file is missing', () => {
    const result = next(allDone);
    expect(result).toMatchObject({ kind: 'release', id: 'missing' });
    expect(result.text).toContain(`${RELEASE_PATH} is missing`);
  });

  it('gives done when the release step is done', () => {
    expect(next(allDone, { release: { step: 'done', started_at: null } })).toMatchObject({ kind: 'done' });
  });
});

describe('the command', () => {
  const script = path.resolve('dev-tools/factory-next.mjs');
  let repo: string;

  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
  const write = (file: string, text: string) => {
    mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    writeFileSync(path.join(repo, file), text);
  };
  const commit = (subject: string) => {
    git('-c', 'user.name=t', '-c', 'user.email=t@t.test', 'commit', '-q', '--allow-empty', '-m', subject);
    return git('rev-parse', '--short=7', 'HEAD');
  };
  const run = (args = ['--plan', PLAN_PATH, '--ledger', 'ledger.md'], cwd = repo) =>
    spawnSync('node', [script, ...args], { cwd, encoding: 'utf8' });
  const writeLedger = (...lines: string[]) => write('ledger.md', ledger(...lines));
  const setOriginMain = () => git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  const DEFAULT_LEDGER = '.superpowers/sdd/plan/progress.md';
  const header = (plan = PLAN_PATH) => `Factory-Plan: ${plan}`;
  const record = (...lines: string[]) => commit(['chore: record', '', ...lines].join('\n'));
  const planOnly = (cwd = repo) => run(['--plan', PLAN_PATH], cwd);

  beforeEach(() => {
    repo = realpathSync(mkdtempSync(path.join(tmpdir(), 'factory-next-')));
    git('init', '-q', '-b', 'main');
    write(PLAN_PATH, PLAN);
    git('add', PLAN_PATH);
    commit('plan');
    setOriginMain();
  });
  afterEach(() => rmSync(repo, { recursive: true, force: true }));

  it('reads the commits after the newest head, not after the head of the last line', () => {
    const first = commit('task 1');
    const second = commit('task 2');
    writeLedger(done(2, second), done(1, first));
    const result = run();
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('next: task 3');

    commit('half of task 3');
    expect(run().stdout).toContain('next: check 3');
    expect(run().stdout).toContain('half of task 3');
    expect(run().stdout).not.toContain('task 2');
  });

  it('uses the BASE line of the open task before the first complete line', () => {
    const base = commit('start');
    writeLedger(`Task 1: started, BASE ${base}`);
    expect(run().stdout).toContain('next: task 1');

    commit('half of task 1');
    expect(run().stdout).toContain('next: check 1');
  });

  it('gives a task and no check claim with no complete line and no BASE line', () => {
    commit('start');
    setOriginMain();
    writeLedger();
    expect(run().stdout).toContain('next: task 1');
  });

  it('reads the release file that the plan names', () => {
    const head = commit('all tasks');
    writeLedger(done(1, head), done(2, head), done(3, head));
    write(RELEASE_PATH, JSON.stringify({ step: 'done', started_at: null }));
    expect(run().stdout).toContain('next: done');
  });

  it.each([`./${PLAN_PATH}`, 'absolute'])('accepts the plan path %s in the ledger', (form) => {
    commit('start');
    const named = form === 'absolute' ? path.join(repo, PLAN_PATH) : form;
    write('ledger.md', `# SDD ledger — plan: ${named}`);
    expect(run().status).toBe(0);
  });

  it('accepts paths relative to a subdirectory', () => {
    commit('start');
    writeLedger();
    expect(run(['--plan', 'plan.md', '--ledger', '../ledger.md'], path.join(repo, 'docs')).status).toBe(0);
  });

  it('exits 2 when the ledger names another plan', () => {
    write('ledger.md', '# SDD ledger — plan: docs/other.md');
    const result = run();
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('docs/other.md');
  });

  it('exits 2 when the ledger has no identity line', () => {
    write('ledger.md', done(1));
    expect(run().status).toBe(2);
  });

  it('exits 2 for a missing option, a missing file and a plan with no task', () => {
    writeLedger();
    expect(run([]).status).toBe(2);
    expect(run(['--plan', PLAN_PATH, '--ledger', 'none.md']).status).toBe(2);
    write(PLAN_PATH, '# Plan');
    expect(run().status).toBe(2);
  });

  it('exits 1 when git does not know the head commit', () => {
    commit('start');
    writeLedger(done(1, 'fffffff'));
    const result = run();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('git does not know commit fffffff');
    expect(result.stdout).toBe('');
  });

  it('exits 1 when the release file is not JSON', () => {
    const head = commit('all tasks');
    writeLedger(done(1, head), done(2, head), done(3, head));
    write(RELEASE_PATH, '{');
    expect(run().status).toBe(1);
  });

  it('continues in a clone with no ledger from the records in git', () => {
    git('switch', '-q', '-c', 'feature');
    commit('feat: task 1');
    record(header(), done(1, 'fffffff'));
    const clone = `${repo}-clone`;
    try {
      execFileSync('git', ['clone', '-q', '--branch', 'feature', repo, clone]);
      execFileSync('git', ['update-ref', 'refs/remotes/origin/main', 'origin/main'], { cwd: clone });
      const result = planOnly(clone);
      expect(result.stderr).toBe('');
      expect(result.stdout).toContain('next: task 2');
    } finally {
      rmSync(clone, { recursive: true, force: true });
    }
  });

  it('does not count a record of another plan', () => {
    record(header('docs/other.md'), done(1));
    setOriginMain();
    expect(planOnly().stdout).toContain('next: task 1');
  });

  it('does not count a complete line that comes before the plan line', () => {
    record(done(1), header());
    expect(planOnly().stdout).toContain('next: check 1');
  });

  it('reads each record of one squash message', () => {
    record(
      '* chore: record task 1',
      '',
      header(),
      done(1),
      '',
      '* chore: record task 2',
      '',
      header(),
      done(2),
      '',
      header('docs/other.md'),
      done(3),
    );
    expect(planOnly().stdout).toContain('next: task 3');
  });

  it('adds the records to the complete lines of the default ledger', () => {
    const first = commit('task 1');
    record(header(), done(2, 'fffffff'));
    write(DEFAULT_LEDGER, ledger(done(1, first)));
    const result = planOnly();
    expect(result.stderr).toBe('');
    expect(result.stdout).toContain('next: task 3');

    commit('half of task 3');
    expect(planOnly().stdout).toContain('next: check 3');
  });

  it('gives check for commits after the merge base with no ledger and no record', () => {
    git('switch', '-q', '-c', 'feature');
    commit('half of task 1');
    const result = planOnly();
    expect(result.stdout).toContain('next: check 1');
    expect(result.stdout).toContain('half of task 1');
    expect(result.stdout).not.toContain(' plan\n');
  });

  it('tells the agent to look at git status before a task', () => {
    expect(planOnly().stdout).toContain('Look at git status first.');
  });

  it('exits 1 with no record, no BASE line and no origin/main', () => {
    git('update-ref', '-d', 'refs/remotes/origin/main');
    const result = planOnly();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('origin/main');
    expect(result.stdout).toBe('');
  });

  it('reads the records for a plan path from a subdirectory', () => {
    record(header(), done(1));
    expect(run(['--plan', 'plan.md'], path.join(repo, 'docs')).stdout).toContain('next: task 2');
  });

  it('checks the identity of the default ledger', () => {
    write(DEFAULT_LEDGER, '# SDD ledger — plan: docs/other.md');
    expect(planOnly().status).toBe(2);
  });
});
