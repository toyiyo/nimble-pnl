import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, expect } from 'vitest';

// The programs that the script and the stub use.
const TOOLS = [
  'bash', 'sh', 'git', 'rm', 'find', 'date', 'cat', 'mktemp', 'grep', 'mkdir', 'mv',
  'dirname', 'sort', 'head', 'tail', 'sed', 'tr', 'wc',
];

// A cloud session can put a stand-in `rm` first on PATH. It does not work when it is the only `rm`.
function realTool(tool: string): string {
  const system = ['/bin', '/usr/bin'].map((dir) => path.join(dir, tool)).find((file) => existsSync(file));
  return system ?? execFileSync('which', [tool], { encoding: 'utf8' }).trim();
}

const script = path.resolve('dev-tools/codex-adversarial-review.sh');

describe('codex-adversarial-review.sh', () => {
  let root: string;
  let repo: string;
  let bin: string;
  let temp: string;
  let output: string;

  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=1', ...args], { cwd, stdio: 'pipe' });

  /** A codex on PATH that answers --version and then does `exec`. */
  const stubCodex = (exec: string, version = 'exit 0') => {
    const file = path.join(bin, 'codex');
    writeFileSync(file, `#!/bin/sh\nif [ "$1" = "--version" ]; then ${version}; fi\n${exec}\n`);
    chmodSync(file, 0o755);
  };

  // PATH holds the stub folder only. Thus a real codex in a system folder cannot run.
  const run = () => {
    const result = spawnSync('bash', [script, 'main'], {
      cwd: repo,
      encoding: 'utf8',
      env: { ...process.env, PATH: bin, TMPDIR: temp },
    });
    return { status: result.status, text: `${result.stdout}${result.stderr}` };
  };

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'codex-review-'));
    repo = path.join(root, 'repo');
    bin = path.join(root, 'bin');
    temp = path.join(root, 'tmp');
    mkdirSync(bin);
    mkdirSync(temp);
    for (const tool of TOOLS) {
      symlinkSync(realTool(tool), path.join(bin, tool));
    }
    git(root, 'init', '-q', '--bare', '-b', 'main', 'origin.git');
    git(root, 'clone', '-q', 'origin.git', 'repo');
    git(repo, 'commit', '-q', '--allow-empty', '-m', 'base');
    git(repo, 'push', '-q', 'origin', 'HEAD:main');
    output = path.join(repo, 'dev-tools/codex-review-output.md');
    mkdirSync(path.dirname(output));
    writeFileSync(output, 'old findings');
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('writes the output of codex to the output file', () => {
    stubCodex('echo "No adversarial finding."');
    const result = run();
    expect(result.status).toBe(0);
    expect(readFileSync(output, 'utf8')).toBe('No adversarial finding.\n');
    expect(result.text).not.toContain('no review');
    expect(readdirSync(temp)).toEqual([]);
  });

  it.each([
    ['fails', 'echo "partial text"; exit 1'],
    ['gives no output', 'exit 0'],
    ['gives only white space', 'printf " \\n\\t\\n"'],
  ])('gives no review and no file when codex %s', (_name, exec) => {
    stubCodex(exec);
    const result = run();
    expect(result.status).toBe(1);
    expect(result.text).toContain('no review');
    expect(existsSync(output)).toBe(false);
    expect(readdirSync(temp)).toEqual([]);
  });

  it.each([
    ['there is no codex', null],
    ['codex cannot start', 'exit 1'],
  ])('skips with no review and no old file when %s', (_name, version) => {
    if (version) stubCodex('echo unused', version);
    const result = run();
    expect(result.status).toBe(0);
    expect(result.text).toContain('::skip::');
    expect(result.text).toContain('no review');
    expect(existsSync(output)).toBe(false);
  });
});
