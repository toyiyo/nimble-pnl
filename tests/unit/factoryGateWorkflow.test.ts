import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { beforeAll, describe, it, expect } from 'vitest';

// The workflow runs with `pull_request_target`. That event has access to the
// base repository. Thus the workflow must never run code from the PR head.

type Step = { name?: string; uses?: string; run?: string; with?: Record<string, unknown>; env?: Record<string, string> };
type Job = { name?: string; permissions?: unknown; env?: Record<string, string>; 'timeout-minutes'?: number; steps: Step[] };
type Workflow = { on: Record<string, { branches?: string[] }>; permissions: unknown; jobs: Record<string, Job> };

describe('factory-gate workflow', () => {
  let workflow: Workflow;
  let job: Job;
  let scripts: string;

  beforeAll(() => {
    const file = path.resolve(__dirname, '../../.github/workflows/factory-gate.yml');
    workflow = parse(readFileSync(file, 'utf8')) as Workflow;
    job = workflow.jobs['factory-gate'];
    scripts = job.steps.map((step) => step.run ?? '').join('\n');
  });

  it('has one job with the name factory-gate', () => {
    expect(Object.keys(workflow.jobs)).toEqual(['factory-gate']);
    expect(job.name ?? 'factory-gate').toBe('factory-gate');
  });

  it('runs only on pull_request_target for main', () => {
    expect(Object.keys(workflow.on)).toEqual(['pull_request_target']);
    expect(workflow.on.pull_request_target.branches).toEqual(['main']);
  });

  it('can only read the repository contents', () => {
    expect(workflow.permissions).toEqual({ contents: 'read' });
    expect(job.permissions).toBeUndefined();
  });

  it('has a time limit', () => {
    expect(job['timeout-minutes']).toBeGreaterThan(0);
  });

  it('checks out the base with no saved credentials', () => {
    const checkouts = job.steps.filter((step) => step.uses?.startsWith('actions/checkout@'));
    expect(checkouts).toHaveLength(1);
    expect(checkouts[0].with).not.toHaveProperty('ref');
    expect(checkouts[0].with).not.toHaveProperty('repository');
    expect(checkouts[0].with?.['persist-credentials']).toBe(false);
  });

  it('uses only the checkout and the Node actions, with no package cache', () => {
    const actions = job.steps.flatMap((step) => (step.uses ? [step.uses.split('@')[0]] : []));
    expect(actions).toEqual(['actions/checkout', 'actions/setup-node']);
    expect(job.steps.find((step) => step.uses?.startsWith('actions/setup-node'))?.with).not.toHaveProperty('cache');
  });

  it('runs only git fetch and the gate', () => {
    const commands = scripts.split('\n').map((line) => line.trim()).filter(Boolean);
    expect(commands).toEqual([
      'git fetch --no-tags origin "refs/pull/${PR_NUMBER}/head"',
      'node dev-tools/factory-gate.mjs --base HEAD --head "$HEAD_SHA"',
    ]);
  });

  it('runs no package script and does not put the head in the working tree', () => {
    expect(scripts).not.toMatch(/\b(npm|npx|yarn|pnpm|bun)\b/);
    expect(scripts).not.toMatch(/git (checkout|switch|merge|pull|reset|restore|worktree)/);
  });

  it('gets the PR values through env, not in the script text', () => {
    expect(scripts).not.toContain('${{');
    const env = Object.assign({}, job.env, ...job.steps.map((step) => step.env));
    expect(env.PR_NUMBER).toBe('${{ github.event.pull_request.number }}');
    expect(env.HEAD_SHA).toBe('${{ github.event.pull_request.head.sha }}');
  });
});
