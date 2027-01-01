# Engineering Workflow

This repository uses a disciplined branching, isolation, and verification workflow so contributors and automated sessions can work safely without stepping on each other or leaking private context.

## Read first

Before planning, editing, or reviewing code, read these files in order:

1. `AGENTS.md` (this file)
2. `MAINTAINERS.md` (non-negotiable product invariants and design laws)
3. `docs/ARCHITECTURE.md` (pipeline and directory layout)
4. Open GitHub Issues and Pull Requests (`gh issue list --state open`, `gh pr list --state open`)

If `gh` is unavailable or unauthenticated in your environment, state that explicitly rather than silently skipping issue checks.

## Branching model

- **`main`** is public and stable. Only the repository owner merges into `main` in deliberate release batches. Never branch from `main`, never open a PR targeting `main`, and never push directly to `main`.
- **`dev`** is the active integration trunk. Every feature/fix branch and worktree is created from current `origin/dev`, and every PR targets `--base dev`.
- **Use an isolated `git worktree`** for implementation and review (`git worktree add <path> -b <branch> origin/dev`) so concurrent sessions never switch branches out from under each other.
- Before starting any work, confirm:
  1. `git fetch` has run and your branch starts from current `origin/dev`.
  2. `git status` is clean.
  3. No other open PR or active issue already touches the same files.

## Roles and boundaries

- **Lead / Planner:** Plans milestones, drafts clear scoped issues with acceptance criteria, keeps architecture coherent, and never edits source files directly.
- **Builder:** Implements one approved issue in one isolated worktree on `dev`, commits locally as work progresses, stays strictly within scope, and hands off what changed and why. Builder does not push, open PRs, or merge.
- **Reviewer:** Reviews independently from only the issue requirements and the git diff. Runs the full verification suite locally without trusting self-reports. Only after independent checks pass does Reviewer push the branch and open a draft PR targeting `dev` (`gh pr create --base dev --draft`) with `Closes #<n>` and recorded verification evidence.
- **Owner / Founder:** Sets product direction, approves releases, merges PRs into `dev`, promotes batches to `main`, and triggers npm publishes.

## Verification standard

Before opening a PR or approving a milestone, run these checks from the repository root:

```bash
npm ci
node scripts/license-gate.mjs
node scripts/deps-gate.mjs
npm run check:generic
npm run check:public-safety
npm run check:lint
npm test
```

Also verify the issue's acceptance criteria directly, not only automated test exit codes. If an existing test fails, compare against `origin/dev` before deciding whether it is a regression or pre-existing.

## Public repository standards

1. **Authorship:** Every commit, issue, pull request, and documentation file stays strictly under the repository owner's name (`Deep Adalja`). Never add AI model names, tool attribution, or AI `Co-Authored-By:` trailers to commits, issues, PRs, or public files.
2. **Privacy and cleanliness:** Never reference private repositories, private workspaces, private project board IDs, local machine paths (`/Users/...`), secrets, or private consumer names. Local project board settings belong only in gitignored local files (such as `.claude/project-board.local.md`).
3. **Zero em dashes in new writing:** Avoid em dashes in newly authored docs, issues, PR descriptions, and commit messages.
4. **No silent workarounds:** If the environment does not match what a task assumes, stop and report the blocker instead of silently altering lockfiles, configs, or gates.
