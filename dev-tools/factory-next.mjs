/**
 * Tell a stopped factory run its next step. The plan, the SDD ledger, git and
 * the release file give the answer, so no memory of a chat is necessary.
 *
 * Usage: node dev-tools/factory-next.mjs --plan <file> [--ledger <file>]
 *
 * The default ledger is `.superpowers/sdd/<plan name>/progress.md` in the root
 * of the repository. git does not keep it, so it can be missing.
 *
 * A record is a commit on HEAD whose message has the line
 * `Factory-Plan: <plan path from the root>` and complete lines of the ledger.
 * The complete tasks are those of the ledger and those of the records.
 *
 * The release file of a plan is the `docs/factory/releases/<feature>.json`
 * path that the plan names.
 *
 * Exit: 0 the next step is printed, 1 git or the release file gives no answer
 *       (for example, the run has no start commit and git has no origin/main),
 *       2 usage error, or a ledger of another plan.
 */
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { chdirToRepoRoot, git, runCli } from './lint-git.mjs';

const USAGE = 'usage: factory-next.mjs --plan <file> [--ledger <file>]';

const HEADER = /^# SDD ledger — plan: (.+)$/;
const COMPLETE = /^Task (\d+): complete \(commits [0-9a-f]{7,40}\.\.([0-9a-f]{7,40}), (?:review clean|\d+ parked)\)/;
const RELEASE_PATH = /docs\/factory\/releases\/[\w-]+\.json/;

/** Task numbers of the plan. A heading inside a code fence is not a task. */
function planTasks(plan) {
  const tasks = [];
  let fence = null;
  for (const line of plan.split('\n')) {
    const mark = line.match(/^\s*(`{3,}|~{3,})(.*)$/);
    if (fence) {
      if (mark && mark[1].startsWith(fence) && !mark[2].trim()) fence = null;
    } else if (mark) {
      fence = mark[1];
    } else {
      const heading = line.match(/^### Task (\d+):/);
      if (heading) tasks.push(Number(heading[1]));
    }
  }
  return tasks;
}

/** Complete lines of the ledger: the task number and its head commit. */
function completeLines(ledger) {
  return ledger.split('\n').flatMap((line) => {
    const match = line.match(COMPLETE);
    return match ? [{ task: Number(match[1]), head: match[2] }] : [];
  });
}

/** The first task of the plan that is not complete, or undefined. */
function openTask(plan, ledger, records) {
  const complete = new Set([...completeLines(ledger), ...records].map((line) => line.task));
  return planTasks(plan).find((task) => !complete.has(task));
}

function releaseStep(releasePath, release) {
  if (release?.step === 'done') {
    return { kind: 'done', id: 'done', text: `All tasks are complete and ${releasePath} has the step done.` };
  }
  let id = 'missing';
  let text = 'The plan names no release file. Add one before the release starts.';
  if (release) {
    id = release.step;
    const start = release.started_at
      ? `The step started at ${release.started_at}.`
      : 'The step has no start time yet (started_at is null).';
    text = `Continue the release step "${id}" of ${releasePath}. ${start}`;
  } else if (releasePath) {
    text = `The release file ${releasePath} is missing. Add it before the release starts.`;
  }
  return { kind: 'release', id, text: `All tasks are complete. ${text}` };
}

/**
 * The next step of a run.
 * @param {object} input
 * @param {string} input.plan text of the plan
 * @param {string} input.ledger text of the SDD ledger, empty if there is none
 * @param {{task: number}[]} [input.records] complete tasks from the records in git
 * @param {string[]} input.commits commits after the newest complete task
 * @param {{step: string, started_at: string | null} | null} input.release the release file
 * @returns {{kind: 'task' | 'check' | 'release' | 'done', id: string, text: string}}
 */
export function nextStep({ plan, ledger, records = [], commits, release }) {
  const task = openTask(plan, ledger, records);
  if (task === undefined) return releaseStep(plan.match(RELEASE_PATH)?.[0], release);
  const id = String(task);
  if (commits.length === 0) {
    return { kind: 'task', id, text: `Look at git status first. Then do Task ${id} of the plan.` };
  }
  const text = [
    `Task ${id} has no complete line, and these commits have no record:`,
    ...commits.map((commit) => `  ${commit}`),
    `Do not build committed work again. Look at these commits and at git status. Then do, finish or review Task ${id}.`,
  ].join('\n');
  return { kind: 'check', id, text };
}

/**
 * Complete tasks from the records of this plan. The start commit of a record is
 * the record commit, because a squash merge can delete the commits in its text.
 * A squash message can hold the records of more than one commit and plan. A
 * complete line belongs to the last Factory-Plan line before it. A complete line
 * with no Factory-Plan line before it does not count.
 */
function gitRecords(planName) {
  let log;
  try {
    log = git(['log', '--grep=^Factory-Plan: ', '--format=%H%n%B%x00', 'HEAD', '--']);
  } catch (error) {
    // A repository with no commit has no record.
    try {
      git(['rev-parse', '--verify', '--quiet', 'HEAD']);
    } catch {
      return [];
    }
    throw error;
  }
  return log.split('\0').flatMap((entry) => {
    const [head, ...lines] = entry.trim().split('\n');
    const named = (line) => line.match(/^Factory-Plan: (.+)$/)?.[1].trim();
    let plan;
    return lines.flatMap((line) => {
      plan = named(line) ?? plan;
      const match = plan === planName && line.match(COMPLETE);
      return match ? [{ task: Number(match[1]), head }] : [];
    });
  });
}

/**
 * The commits from which new work starts: the head of each complete line and
 * each record commit. With none, the BASE commit of the open task, if the ledger
 * has it. With no BASE commit, the merge base of HEAD and origin/main.
 */
function startCommits(plan, ledger, records) {
  const heads = [...completeLines(ledger), ...records].map((line) => line.head);
  if (heads.length > 0) return heads;
  const task = openTask(plan, ledger, records);
  const base = ledger.match(new RegExp(`^Task ${task}:.*\\bBASE ([0-9a-f]{7,40})`, 'm'));
  if (base) return [base[1]];
  try {
    return [git(['merge-base', 'HEAD', 'origin/main']).trim()];
  } catch {
    throw new Error(
      'git gives no merge base of HEAD and origin/main, so the start of this run is not known. ' +
        'Fetch origin/main, then run factory-next again.',
    );
  }
}

/** Commits on HEAD that no start commit contains. Throws if git does not know one. */
function commitsAfter(starts) {
  if (starts.length === 0) return [];
  for (const start of starts) {
    try {
      git(['rev-parse', '--verify', '--quiet', `${start}^{commit}`]);
    } catch {
      throw new Error(`git does not know commit ${start} from the ledger`);
    }
  }
  const log = git(['log', '--format=%h %s', 'HEAD', ...starts.map((start) => `^${start}`), '--']);
  return log.split('\n').filter(Boolean);
}

function readRelease(plan) {
  const file = plan.match(RELEASE_PATH)?.[0];
  if (!file || !existsSync(file)) return null;
  const release = JSON.parse(readFileSync(file, 'utf8'));
  if (typeof release?.step !== 'string') throw new Error(`${file} has no step`);
  return release;
}

function readOptions(argv) {
  const options = { plan: { type: 'string' }, ledger: { type: 'string' } };
  try {
    const { values } = parseArgs({ args: argv, options, strict: true });
    return values.plan ? values : null;
  } catch {
    return null;
  }
}

const samePath = (a, b) => existsSync(b) && realpathSync(a) === realpathSync(b);

/** The default ledger can be missing: a new clone or cloud session has none. */
function readDefaultLedger(planFile) {
  const file = path.join('.superpowers/sdd', path.basename(planFile, '.md'), 'progress.md');
  return existsSync(file) ? readFileSync(file, 'utf8') : null;
}

export function main(argv) {
  const values = readOptions(argv);
  if (!values) {
    console.error(USAGE);
    return 2;
  }
  // The options are relative to the present folder. Read the files before the move to the root.
  const planFile = path.resolve(values.plan);
  const plan = readFileSync(planFile, 'utf8');
  const given = values.ledger === undefined ? null : readFileSync(values.ledger, 'utf8');
  chdirToRepoRoot();
  const ledger = given ?? readDefaultLedger(planFile);

  const named = ledger?.split('\n', 1)[0].trim().match(HEADER)?.[1];
  if (ledger !== null && (!named || !samePath(planFile, named))) {
    const found = named ? `names the plan ${named}` : 'has no "# SDD ledger — plan:" first line';
    console.error(`factory-next: the ledger ${found}. It does not agree with --plan ${values.plan}.`);
    return 2;
  }
  if (planTasks(plan).length === 0) {
    console.error(`factory-next: ${values.plan} has no "### Task <N>:" heading.`);
    return 2;
  }

  let step;
  try {
    const text = ledger ?? '';
    const records = gitRecords(path.relative(realpathSync('.'), realpathSync(planFile)));
    const open = openTask(plan, text, records);
    step = nextStep({
      plan,
      ledger: text,
      records,
      commits: open === undefined ? [] : commitsAfter(startCommits(plan, text, records)),
      release: readRelease(plan),
    });
  } catch (error) {
    console.error(`factory-next: ${error.message.split('\n')[0]}`);
    return 1;
  }
  const subject = step.kind === 'done' ? '' : ` ${step.id}`;
  console.log(`next: ${step.kind}${subject}\n${step.text}`);
  return 0;
}

runCli(import.meta.url, main, 'factory-next');
