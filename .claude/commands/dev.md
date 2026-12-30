---
description: Start the full development workflow (brainstorm, plan, worktree, TDD build, review, verify, QA, finish)
---

# Development Workflow

Invoke the `development-workflow` skill from `.claude/skills/development-workflow/SKILL.md` and follow it exactly.

## Context
- Branch: !`git branch --show-current`
- Recent commits: !`git log --oneline -5`
- Worktree status: !`git worktree list`
- Progress file: !`cat progress.md 2>/dev/null || echo "(no active progress file)"`

## Instructions

1. **Check for in-progress work:** If `progress.md` exists above, validate it before resuming:
   - Current branch matches the branch/task context in `progress.md`
   - Status is **not** `Complete` or `Ready for merge`
   - Referenced plan file exists and is accessible
   If all checks pass, read the plan file, check git log, and resume from the last incomplete phase. If validation fails (stale file, wrong branch, completed run), treat as a fresh start and delete the stale `progress.md`.

2. **Fresh start:** If no `progress.md`, use the Skill tool to invoke the development-workflow skill, then follow every phase in order. Ask the user what they want to build if no task was provided alongside this command.

3. **Never commit to `main`:** After Phase 0, immediately create a feature worktree (Phase 1: Isolate) BEFORE writing any design doc, plan, or code. Every artifact produced for this task — specs, plans, code, tests — must land on the feature branch, not on `main`. If you find yourself about to `git commit` while checked out on `main`, stop and move the work to a feature branch first.

4. **Autonomy after Phase 3:** Once the user approves the plan, execute Phases 4–9 autonomously. In a run of the [factory](../skills/factory/SKILL.md), the approved outcome page replaces the approval of the plan: do not wait for it. Only pause for genuine blockers or ambiguous review feedback. Phase 8.5 (QA, `.claude/skills/qa/SKILL.md`) is mandatory: do not push until it passes. Update `progress.md` at each phase transition.

5. **Completion:** Notify the user when the PR is green and ready for review, or when stuck after exhausting retry loops.
