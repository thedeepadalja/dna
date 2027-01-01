# Engineering Workflow

This repository uses a disciplined branching, isolation, and verification workflow so contributors and automated sessions can work safely without stepping on each other or leaking private context.

## Read first

Before planning, editing, or reviewing code, read these files in order:

1. `AGENTS.md` (this file)
2. `MAINTAINERS.md` (product invariants and design laws)
3. `docs/ARCHITECTURE.md` (pipeline and directory layout)
4. Open GitHub Issues, Milestones, and Pull Requests (`gh issue list --state open`, `gh pr list --state open`)

If `gh` is unavailable or unauthenticated in your environment, state that explicitly rather than silently skipping issue checks.

## Ten non-negotiable laws (set in stone)

No contributor or session may compromise these rules without explicit owner approval:

1. **Zero false positives, or the rule ships `off`.** Every gating rule must be red-teamed against real codebases before it is enabled by default.
2. **Tri-state honesty.** Never print a green pass when nothing was verified or matched files were skipped unread (`npm run check:tristate`).
3. **Parser-only extraction.** Structured source (CSS, SCSS, Less, JS, TS, JSX, TSX, JSON) is always read through a real AST parser (`postcss`, TypeScript 5), never raw-file regexes.
4. **Zero destructive writes outside `.dna/`.** Before modifying user-owned files (`.gitignore`, git hooks, configs, instruction files), check ownership, refuse to overwrite foreign content without consent, and keep original bytes recoverable.
5. **Strict untrusted-repo containment (`--no-exec-config`).** Never execute repository code, follow symlinks outside root, hang on FIFOs/devices, or read hard-linked files (`nlink > 1`) in untrusted paths.
6. **Limitless framework-agnostic core.** Rules operate strictly on normalized Facts, never consumer-specific paths or hardcoded framework assumptions (`npm run check:generic` and `npm run check:generality-guard`).
7. **Sequential isolated branches.** Work on strictly 1 active issue at a time, each in an isolated `git worktree` based on current `origin/dev`. Every PR targets `--base dev`. Never branch from `main`, open a PR to `main`, push to `main`, tag, or run `npm publish` without explicit owner approval.
8. **Clean public authorship and privacy.** All commits, issues, PRs, and docs stay strictly under `Deep Adalja` (`noreply` email). Never include AI model/tool names, AI `Co-Authored-By:` trailers, secrets, local `/Users/...` paths, private repository references, or private consumer names. Avoid em dashes in newly authored prose (`npm run check:public-safety`, `.githooks/commit-msg`, `.claude/hooks/block-unsafe-commit.sh`).
9. **No silent workarounds.** If a test, Node version, lockfile, or dependency fails, stop and report the blocker instead of silently weakening tests, disabling gates, or patching lockfiles to force green CI.
10. **Independent pre-release verification and disk hygiene.** Every milestone requires an independent review pass (Node 18.17 + Node 22 CI, security checks, acceptance criteria, and real-world public-repo stress testing) before promoting `dev` to `main` or staging a release to npm. Delete every temporary test repository clone, git worktree, and `/tmp/dna-*` scratch directory immediately after verification so local disk storage never bloats.

## Branching model

- **`main`** is public and stable. Only the repository owner merges `dev` into `main` after a completed, reviewed milestone. Never branch from `main`, never open a PR targeting `main`, and never push directly to `main`.
- **`dev`** is the active integration trunk. Every feature/fix branch and worktree is created from current `origin/dev`, and every PR targets `--base dev`.
- **Use an isolated `git worktree`** for implementation and review (`git worktree add /tmp/dna-work-<n> -b <branch> origin/dev`) so concurrent sessions never switch branches out from under each other. Remove the worktree (`git worktree remove`) once merged or handed off.
- Before starting any work, confirm:
  1. `git fetch` has run and your branch starts from current `origin/dev`.
  2. `git status` is clean.
  3. No other open PR or active issue already touches the same files.

## Roles and milestone protocol

- **Lead / Planner:** Plans milestones, drafts completely self-contained GitHub Issues (reproducer, in-scope files, explicit out-of-scope guardrails, security/edge-case checklist, acceptance criteria, required tests), keeps architecture coherent, and never edits source files directly.
- **Builder:** Works through open issues in the assigned milestone strictly sequentially (1 issue at a time, each in an isolated worktree based on `origin/dev`). Reads each issue directly via `gh issue view <n>`, follows its in-scope and do-not-touch boundaries strictly, commits locally cleanly, opens a draft PR targeting `dev` (`gh pr create --base dev --draft`) with `Closes #<n>`, and stops after the last issue in the milestone. Never touches `main`, git tags, or `npm publish`.
- **Reviewer:** Reviews independently from only the GitHub Issue requirements, git diff (`origin/main..origin/dev`), CI results, security checks, and fresh public-repo stress tests (never trusting Builder self-reports). Cleans up all temporary test clones immediately after testing.
- **Owner / Founder:** Sets product direction, approves drafted issues, merges reviewed PRs/milestones, promotes `dev` to `main`, and approves staged npm releases with 2FA.

## Verification standard

Before opening a PR or approving a milestone, run these checks from the repository root:

```bash
npm ci
node scripts/pack-manifest.mjs check
node scripts/license-gate.mjs
node scripts/deps-gate.mjs
npm run check:generic
npm run check:public-safety
npm run check:lint
npm test
```

Verify every acceptance criterion directly, not only automated exit codes. If an existing test fails, compare against `origin/dev` before deciding whether it is a regression or pre-existing.

## Local project board config

Private project board IDs live only in the gitignored file `.claude/project-board.local.md` and must never be committed or copied into public issues, PRs, or docs.
