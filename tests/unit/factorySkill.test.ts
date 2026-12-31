import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { beforeAll, describe, expect, it } from 'vitest';

// The factory skill is the procedure that a Claude session follows, on a
// computer or in the cloud. These tests keep its links, names and rules correct.

const ROOT = path.resolve(__dirname, '../..');
const SKILL = '.claude/skills/factory/SKILL.md';
const TEMPLATE = '.claude/skills/factory/outcome-contract.md';
const WORKFLOW = '.claude/skills/development-workflow/SKILL.md';

const STAGES = [
  'Outcome contract',
  'Build',
  'Merge',
  'Release control',
  'Proof',
  'Gates',
  'Demo and lessons',
];

// These skills come from a plugin, so the repo has no file for them.
const PLUGIN_SKILLS = new Set(['superpowers:brainstorming']);

const read = (file: string) => readFileSync(path.join(ROOT, file), 'utf8');

/** Joins wrapped lines, so a line break does not hide a sentence. */
const flat = (text: string) => text.replace(/\s+/g, ' ');

/** Returns the text from a heading to the next heading of the same level or higher. */
function section(text: string, heading: string): string {
  const lines = text.split('\n');
  const start = lines.findIndex(
    (line) => /^#+ /.test(line) && line.replace(/^#+ /, '').startsWith(heading),
  );
  if (start === -1) throw new Error(`No heading starts with "${heading}"`);
  const level = lines[start].match(/^#+/)![0].length;
  const length = lines
    .slice(start + 1)
    .findIndex((line) => (line.match(/^(#+) /)?.[1].length ?? 99) <= level);
  return lines.slice(start, length === -1 ? undefined : start + 1 + length).join('\n');
}

function skillExists(name: string): boolean {
  return (
    PLUGIN_SKILLS.has(name) ||
    existsSync(path.join(ROOT, `.claude/skills/${name}/SKILL.md`)) ||
    existsSync(path.join(ROOT, `.claude/commands/${name}.md`))
  );
}

/** The heading anchors of a Markdown file, in the GitHub format. */
const anchors = (text: string) =>
  text
    .split('\n')
    .filter((line) => /^#+ /.test(line))
    .map((line) =>
      line
        .replace(/^#+ /, '')
        .toLowerCase()
        .replace(/[^\w\- ]/g, '')
        .replace(/ /g, '-'),
    );

/** Returns each relative link of a file that has no target file or no target heading. */
function brokenLinks(file: string, text: string): string[] {
  return [...text.matchAll(/\]\(([^)\s]+)\)/g)]
    .map((match) => match[1])
    .filter((link) => !/^https?:/.test(link))
    .filter((link) => {
      const [target, anchor] = link.split('#');
      const full = target ? path.resolve(ROOT, path.dirname(file), target) : path.join(ROOT, file);
      if (!existsSync(full)) return true;
      return Boolean(anchor) && !anchors(readFileSync(full, 'utf8')).includes(anchor);
    });
}

describe('factory skill', () => {
  let skill = '';
  let rows: string[][] = [];

  beforeAll(() => {
    skill = read(SKILL);
    rows = section(skill, 'Stages')
      .split('\n')
      .filter((line) => /^\| \d/.test(line))
      .map((line) => line.split('|').slice(1, -1).map((cell) => cell.trim()));
  });

  it('has a valid name and description', () => {
    const front = parse(skill.match(/^---\n([\s\S]*?)\n---\n/)![1]);
    expect(front.name).toBe('factory');
    expect(front.description).toMatch(/Use when/);
    expect(front.description.length).toBeLessThanOrEqual(1024);
  });

  it('has 250 lines or fewer', () => {
    expect(skill.trimEnd().split('\n').length).toBeLessThanOrEqual(250);
  });

  it('names the 7 stages in order, in the table and in the headings', () => {
    const expected = STAGES.map((stage, i) => `${i + 1} ${stage}`);
    expect(rows.map((row) => row[0])).toEqual(expected);
    const headings = [...skill.matchAll(/^## Stage (\d) - (.+)$/gm)].map((m) => `${m[1]} ${m[2]}`);
    expect(headings).toEqual(expected);
  });

  it('calls only skills that exist', () => {
    // A name with no path and no file extension in the "Calls" column is a skill.
    const inTable = rows.flatMap((row) =>
      [...row[1].matchAll(/`([a-z][a-z:-]*)`/g)].map((match) => match[1]),
    );
    const anywhere = [...skill.matchAll(/`(?:\/([a-z][a-z-]*)|([a-z-]+:[a-z-]+))`/g)].map(
      (match) => match[1] ?? match[2],
    );
    expect(inTable).toEqual(
      expect.arrayContaining(['superpowers:brainstorming', 'dev', 'run-tla', 'qa']),
    );
    expect([...inTable, ...anywhere].filter((name) => !skillExists(name))).toEqual([]);
  });

  it('has no broken link', () => {
    expect(brokenLinks(SKILL, skill)).toEqual([]);
    expect(brokenLinks(TEMPLATE, read(TEMPLATE))).toEqual([]);
  });

  it('has no path of one computer', () => {
    expect(skill + read(TEMPLATE)).not.toMatch(/\/Users\/|\/home\/|~\//);
  });

  describe('merge rules', () => {
    let rules = '';
    beforeAll(() => {
      rules = flat(section(skill, 'Merge rules'));
    });

    it.each([
      'Claude merges only when all checks are green, all review threads are closed, the migration only adds, and the new behavior is `off`.',
      'Claude asks the owner about anything that deletes data, changes money, payroll or access rules, or costs money.',
      'Until the owner approves the rules for `main`, Claude asks before each merge.',
      'Claude never uses an administrator bypass.',
    ])('states: %s', (sentence) => {
      expect(rules).toContain(sentence);
    });

    it('compares the release file with production before a release merge', () => {
      expect(rules).toContain('`started_at`');
      expect(rules).toContain('`mode_since`');
      expect(rules).toContain('`factory-gate-report`');
      expect(rules).toMatch(/If they are different, do not merge/);
    });

    it('asks for a rollback before all other work and names the immediate stop', () => {
      expect(rules).toContain('A rollback question comes before all other work.');
      expect(rules).toContain('Ask the owner immediately to approve the merge');
      const types = read('src/lib/notificationTypes.ts');
      for (const label of ['Late clock-in', 'Missed clock-out']) {
        expect(rules).toContain(`\`${label}\``);
        expect(types).toContain(label);
      }
    });

    it('does an old gate check again before a merge', () => {
      expect(rules).toContain('gh api -X PUT repos/{owner}/{repo}/pulls/<number>/update-branch');
      expect(rules).toContain('gh api -X POST repos/{owner}/{repo}/actions/runs/<run id>/rerun');
      // A cloud session has no GraphQL, so these commands fail there.
      expect(rules).not.toMatch(/gh (pr|run) /);
    });

    it('reads all check runs, the commit statuses and the threads before a merge', () => {
      expect(rules).toContain('gh api --paginate "repos/{owner}/{repo}/commits/<head commit>/check-runs?per_page=100"');
      expect(rules).toContain('gh api "repos/{owner}/{repo}/commits/<head commit>/status?per_page=100"');
      expect(rules).toContain('gh api "repos/{owner}/{repo}/pulls/<number>/ccr/review_threads"');
    });

    it('does not accept an absent factory-gate check', () => {
      expect(rules).toContain('A check is green when its result is `success`, `skipped` or `neutral`.');
      expect(rules).toContain('`factory-gate` must be in the list with `success`. If it is absent, do not merge. Ask the owner.');
    });

    it('gives a command for the threads to a local session and to a cloud session', () => {
      expect(rules).toContain('the `graphql` command is for a local session only.');
      expect(rules).toContain('The `ccr` route is for a cloud session only.');
      const command = rules.match(/gh api graphql --paginate .*?\}\}\}'/)?.[0] ?? '';
      for (const part of ['-F number=<number>', 'reviewThreads(first:100,after:$endCursor)', 'isResolved', 'hasNextPage endCursor']) {
        expect(command).toContain(part);
      }
    });

    it('starts the check again without the permission to write to Actions', () => {
      expect(rules).toContain('The run id is in `details_url`, after `/runs/`.');
      expect(rules).toMatch(/HTTP 403, push an empty commit to the PR branch \(`git commit --allow-empty`\)/);
      expect(rules).toMatch(/After a new check or a new commit, do this paragraph again/);
      expect(rules).toContain('Merge the head commit that you read');
    });

    it('gives a PR with a protected path to the owner and does not copy the list', () => {
      expect(rules).toMatch(/protected path[^.]*fails by design/);
      expect(rules).toContain('The owner merges it');
      expect(rules).toContain('](../../../dev-tools/factory-gate.mjs)');
      const source = read('dev-tools/factory-gate.mjs');
      const list = source.match(/PROTECTED_PATHS = \[([\s\S]*?)\n\]/)![1];
      const paths = [...list.matchAll(/^\s*'([^']+)'/gm)].map((match) => match[1]);
      // The skill can name one gate script. It must not hold the patterns.
      const patterns = paths.filter((item) => item.includes('*'));
      expect(patterns.length).toBeGreaterThan(5);
      expect(patterns.filter((item) => skill.includes(item))).toEqual([]);
    });
  });

  it('asks the four business logic and UX questions', () => {
    const check = flat(section(skill, 'Business logic and UX check'));
    for (const question of [
      'Does production data show the problem?',
      'What does the person get in the worst case?',
      'Can a manager stop it immediately?',
      'Does each message or screen say what to do next?',
    ]) {
      expect(check).toContain(question);
    }
    expect(check).toMatch(/evidence/i);
  });

  describe('gates', () => {
    const source = read('dev-tools/factory-gate.mjs');
    const limit = (name: string) => source.match(new RegExp(`^const ${name} = (\\d+);$`, 'm'))![1];
    let gates = '';
    beforeAll(() => {
      gates = flat(section(skill, 'Stage 6'));
    });

    it('gives the same age limit and demo count as the gate script', () => {
      expect(gates.match(/more than (\d+) hours old/)?.[1]).toBe(limit('MAX_AGE_HOURS'));
      expect(gates.match(/exactly (\d+) records/)?.[1]).toBe(limit('DEMO_RECORDS'));
    });

    it('changes no mode on a tool error', () => {
      const row = gates.match(/\| Any other failure[^|]*\|[^|]*\|/)?.[0] ?? '';
      for (const cause of ['exit code 2', '`no file written`', 'HTTP error', 'no Grafana data']) {
        expect(row).toContain(cause);
      }
      expect(row).toContain('Change no mode');
      expect(row).not.toMatch(/roll back/i);
    });

    it('continues the daily check in the step all and after done', () => {
      expect(gates).not.toContain('The procedure stops');
      const check = gates.match(/\*\*Daily check\.\*\*.*?(?=\| Result \|)/)?.[0] ?? '';
      expect(check).toContain('In the step `all` and after `done`, ask the endpoint for the step `all`');
      expect(check).toContain('24 hours or more and 31 days or less');
      expect(check).toContain('not before `mode_since`');
      expect(check).toContain('`health_percent` from Grafana for the same window');
      expect(check).toContain('Write no gate file');
      expect(check).toContain('do not run the script: `--step all` gives exit code 2');
    });

    it('rolls back on a failed daily check, with the limits of the gate script', () => {
      const row = gates.match(/\| The daily check gives[^|]*\|[^|]*\|/)?.[0] ?? '';
      expect(row).toContain('`wrong` more than 0');
      expect(row.match(/`max_rows_in_run` more than (\d+)/)?.[1]).toBe(limit('MAX_ROWS_IN_RUN'));
      expect(row.match(/`health_percent` less than (\d+)/)?.[1]).toBe(limit('MIN_HEALTH_PERCENT'));
      expect(row).toContain('`secrets_ok` `false`');
      expect(row.split('|')[2].trim()).toMatch(/^Roll back\b/i);
    });

    it('uses the step all of the endpoint, not an id of zeros', () => {
      const readme = read('docs/factory/releases/README.md');
      expect(skill + readme).not.toContain('00000000-0000');
      expect(flat(readme)).toContain('| `step` | `record`, `demo`, `first` or `all`. |');
      expect(flat(readme)).toContain('Necessary for `demo` and `first`. Not permitted for `all`.');
    });

    it('hides no other failure of a demo with 0 to 2 records', () => {
      const demo = gates.match(/- A demo needs exactly.*/)?.[0] ?? '';
      expect(demo).toContain('do not roll back when only `records` and `sent` are too low');
      const other = demo.match(/For another failure \(([^)]*)\), do the action of the table/)?.[1] ?? '';
      expect([...other.matchAll(/`(\w+)`/g)].map((match) => match[1])).toEqual([
        'wrong',
        'no_channel',
        'max_rows_in_run',
        'health_percent',
        'secrets_ok',
      ]);
      expect(demo).toContain('If `sent` is less than `records`, a message did not go out or is in progress');
    });

    it('does not roll back the step record for a missing secret', () => {
      const row = gates.match(/\| `secrets_ok` is `false` in the step `record`[^|]*\|[^|]*\|/)?.[0] ?? '';
      expect(row).toContain('Fix the secret');
      expect(row).toContain('Do not roll back');
    });

    it('clears the start time in a rollback, and names the rollback in step 1', () => {
      const row = gates.match(/\| A written file fails[^|]*\|[^|]*\|/)?.[0] ?? '';
      expect(row).toContain('`started_at: null`');
      expect(row).toContain('](../../../docs/factory/releases/README.md#rollback)');
      expect(gates).toMatch(/1\. Read the step[^|]*After a rollback[^|]*2\. Read the counts/);
    });

    it('goes back to record when record fails while demo is the present step', () => {
      const row = gates.match(/\| A written file fails[^|]*\|[^|]*\|/)?.[0] ?? '';
      expect(row).toContain(
        'When `record` fails while `demo` is the present step, set `step` to `record` and add `demo` to `history`',
      );
    });

    it('goes back to an earlier step in a rollback from all or after done, as the gate does', () => {
      const row = gates.match(/\| A written file fails[^|]*\|[^|]*\|/)?.[0] ?? '';
      expect(row).toContain(
        'From `all` or `done`, also set `step` to `first`, or to `record` when `wrong` is more than 0.',
      );
      const rollback = flat(section(read('docs/factory/releases/README.md'), 'Rollback'));
      expect(rollback).toContain('Set `step` to `first`. If a reminder was wrong, set it to `record`.');
      expect(rollback).toContain('Make `all` the last entry of `history`.');
      expect(rollback).not.toContain('makes `all` the present step again');
    });
  });

  it('sets done only with a green check now, and keeps the daily session', () => {
    const lessons = flat(section(skill, 'Stage 7'));
    expect(lessons).toContain('the mode `on` for all restaurants');
    expect(lessons).toContain('`health_percent` after the change is 99 or more');
    expect(lessons).toContain('The alert query of the feature (`alert.yaml` in its folder of `ops/grafana/`) gives 1 now');
    expect(lessons).toContain('The daily session continues with the daily check');
    expect(lessons).not.toMatch(/stop the daily session/);
  });

  it('has an outcome template of one page with each section', () => {
    const template = read(TEMPLATE);
    expect([...template.matchAll(/^## (.+)$/gm)].map((match) => match[1])).toEqual([
      'Who',
      'What changes for them',
      'Start value',
      'Target',
      'SLO',
      'Gates',
      'What must not happen',
      'Owner decisions',
    ]);
    expect(template.trimEnd().split('\n').length).toBeLessThanOrEqual(60);
  });

  it('is the source of the merge rules for development-workflow', () => {
    const workflow = read(WORKFLOW);
    const step = section(workflow, '9a.1');
    expect(step).toContain('](../factory/SKILL.md#merge-rules)');
    expect(step).toContain('Never turn on auto-merge');
    expect(brokenLinks(WORKFLOW, step)).toEqual([]);
  });
});
