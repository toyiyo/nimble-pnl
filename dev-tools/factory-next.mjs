/**
 * Tell a stopped factory run its next step. The plan, the SDD ledger, git and
 * the release file give the answer, so no memory of a chat is necessary.
 *
 * Usage: node dev-tools/factory-next.mjs --plan <file> --ledger <file>
 *
 * The release file of a plan is the `docs/factory/releases/<feature>.json`
 * path that the plan names.
 *
 * Exit: 0 the next step is printed, 1 git or the release file gives no answer,
 *       2 usage error, or a ledger of another plan.
 */
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { chdirToRepoRoot, git, runCli } from './lint-git.mjs';

const USAGE = 'usage: factory-next.mjs --plan <file> --ledger <file>';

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

/** The first task of the plan with no complete line, or undefined. */
function openTask(plan, ledger) {
  const complete = new Set(completeLines(ledger).map((line) => line.task));
  return planTasks(plan).find((task) => !complete.has(task));
}

/**
 * The commits from which new work starts: the head of each complete line. Before
 * the first complete line, the BASE commit of the open task, if the ledger has it.
 */
function startCommits(plan, ledger) {
  const heads = completeLines(ledger).map((line) => line.head);
  if (heads.length > 0) return heads;
  const base = ledger.match(new RegExp(`^Task ${openTask(plan, ledger)}:.*\\bBASE ([0-9a-f]{7,40})`, 'm'));
  return base ? [base[1]] : [];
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
 * @param {string} input.ledger text of the SDD ledger
 * @param {string[]} input.commits commits after the newest complete task
 * @param {{step: string, started_at: string | null} | null} input.release the release file
 * @returns {{kind: 'task' | 'check' | 'release' | 'done', id: string, text: string}}
 */
export function nextStep({ plan, ledger, commits, release }) {
  const task = openTask(plan, ledger);
  if (task === undefined) return releaseStep(plan.match(RELEASE_PATH)?.[0], release);
  const id = String(task);
  if (commits.length === 0) {
    return { kind: 'task', id, text: `Do Task ${id} of the plan.` };
  }
  const text = [
    `Task ${id} has no complete line, but these commits have no record in the ledger:`,
    ...commits.map((commit) => `  ${commit}`),
    `Do not build the task again. Look at these commits and at git status. Then finish or review Task ${id}.`,
  ].join('\n');
  return { kind: 'check', id, text };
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
    return values.plan && values.ledger ? values : null;
  } catch {
    return null;
  }
}

const samePath = (a, b) => existsSync(b) && realpathSync(a) === realpathSync(b);

export function main(argv) {
  const values = readOptions(argv);
  if (!values) {
    console.error(USAGE);
    return 2;
  }
  // The options are relative to the present folder. Read the files before the move to the root.
  const planFile = path.resolve(values.plan);
  const plan = readFileSync(planFile, 'utf8');
  const ledger = readFileSync(values.ledger, 'utf8');
  chdirToRepoRoot();

  const named = ledger.split('\n', 1)[0].trim().match(HEADER)?.[1];
  if (!named || !samePath(planFile, named)) {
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
    step = nextStep({
      plan,
      ledger,
      commits: commitsAfter(startCommits(plan, ledger)),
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
