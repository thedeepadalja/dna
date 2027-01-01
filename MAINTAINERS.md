# MAINTAINERS — read before "improving" anything

The code is robust; the **judgment** behind it is what breaks. This tool was built
through several weeks of adversarial review on a real product codebase, and most of
its unusual choices are scar tissue from a specific failure. Each section below is a
decision that looks improvable and is not. A fixture tells you *what* broke; this file
tells you *why the rule exists* — without it, every "improvement" below has already
been tried and already failed.

## Handoff status

**License is assigned; the mechanical publish gate passes.** `license` is `"MIT"`
(`Copyright 2026 Deep Adalja`), `"private"` is not set, and `node scripts/license-gate.mjs`
exits 0. `npm publish` remains a separate, explicit, owner-approved step; nothing in this
package runs `npm publish` on its own (see `scripts/bump-version.mjs`).

The gate itself stays in `prepublishOnly` permanently as cheap insurance against ever
silently reverting to `"UNLICENSED"` or `"private": true`. Do not remove it.

## The non-negotiables

### 1 · Zero false positives, or the rule ships `off`
One false positive and a rule gets disabled by its users forever — and a disabled
rule catches nothing. A rule that misfires does **not** ship "tuned down"; it ships
`off` (see `similar.exclude`, `prefer-token`, `prefer-semantic` — all off or opt-in
by default). Every gating rule in this repo was red-teamed to zero FPs on a real
codebase before it was allowed to gate. If you add a rule, that is the bar.

### 2 · `similar` is advisory and exits 0 — on purpose
Structural similarity is scored, fuzzy, and can be coincidental. The moment it gates
a commit, its first false positive gets it disabled (see #1) and its true positives
die with it. Advisory-with-findings is the maximum enforcement level this class of
detection can sustain. Do not make it exit non-zero by default.

**The one opt-in exception (founder decision, 2026-11-22, #662):** `similar.block: true` in
a project's config makes a REBUILD match at or above `threshold` an error (exit 1), in
`dna similar` and in the hook (`DNA_HOOK_SIMILAR=1 dna check --only=lint,cn`); a rebuild a diff's file
already had before the change stays a warning. The default stays advisory (a warning that
names the component and its path), and the clone pass never blocks, with or without it.

`dna similar` runs **two** detection classes, and this rule covers **both** of them:
- **Rebuild of an existing component** — a scanned subtree scored against the inventory
  library. The original behaviour.
- **Clone of a net-new shape** (issue #143) — near-identical subtrees clustered across the
  scanned files themselves (candidate↔candidate), reporting a shape repeated ≥2× that no
  component backs. This closes a *structural* blind spot in the first class: with nothing on
  the library side to score against, two cloned copies of an un-extracted shape were never
  compared to each other, so the check was weakest exactly on greenfield surfaces where new
  shapes are invented and cloned.

Both reuse the one feature-bag/containment scorer (no second scorer) and both are **advisory,
exit 0, always** — a clone is just as structural/fuzzy/coincidental as a rebuild (two
different-purpose subtrees can share a shape), so it belongs in the same advisory class. The
original report suggested making the clone pass "promotable to error so a hook blocks a third
copy"; that was **deliberately not built** — it is the exact gate this non-negotiable forbids.
Whether an exact/near-exact multi-copy clone is ever a high-enough-precision signal to justify
a gate-able mode is a real but **separate** founder decision; until that decision is made, the
clone pass has no non-zero exit path. Do not add one. The clone pass is also deliberately
precision-first (near-identical bidirectional match, star clustering to avoid transitive
drift, minEvidence + `exclude` reuse, reports only the outermost repeated shape, and never
double-reports a shape the rebuild pass already owns) — it under-reports on purpose (#1).

### 3 · Diff-default, never audit-by-default
Every check runs on changed lines/files by default; `--audit` is explicit. This is
the single reason adoption works: a team can turn the tool on against a codebase with
hundreds of pre-existing violations and their next commit is judged only on itself.
Audit-by-default produces a wall of red on day one, and a wall of red gets the tool
removed. The backlog is a ratchet (violations burn down as files are touched), not a
gate.

### 4 · The tool proposes, the human confirms
Never auto-write rules, tokens, or values into the identity outside `dna start` — and
even `dna start` writes a **draft for review**, refuses to overwrite an existing
identity without `--force`, and stamps provenance on everything. The identity is a
record of human decisions, with the tool as scribe. Auto-updating it converts drift
detection into drift laundering.

### 5 · Extraction surfaces, never silently drops
Every candidate the extractor sees reaches the human, annotated
(`# seen once — REVIEW: delete if outlier, keep if real step`) — even the ones that
are probably noise. A "smart" filter that drops low-confidence values was tried: it
traded one false negative for a flood of false positives (every legitimate seen-once
value became a violation) and, worse, the human never saw what was removed. Deleting
an outlier belongs in the ten-minute review pass, where the judgment actually lives.

### 6 · `intent` is recorded, never enforced
The identity's `intent` block carries design intent ("density: comfortable, not
compact") with reasons. No rule reads it, no rule ever should, and **no output may
imply otherwise**. Enforcing "feel" produces false positives (see #1) — the manifest
checker deliberately gates presence+order only, never density or hierarchy, for the
same reason.

### 7 · A ✓ is a claim that something was verified
Three outcomes everywhere: **pass** (with counts — "292 elements", "72 pairs"),
**nothing-to-check** (neutral, names the reason AND the fix, never a green tick,
status `no-op`/`no-identity`), **fail**. The middle one is never green. Enforced by
`npm run check:tristate` (11 empty-input cases). A green tick over an empty scan is
the one lie this product cannot afford — it fires on a new user's first run, exactly
when trust is decided.

### 8 · `decisions.jsonl` defaults to committed — a deliberate solo→team flip

`.dna/decisions.jsonl` (the append-only trust-decision ledger — every severity
change/rule override, with a reason) is documented as **commit**, alongside
`identity.yaml`, in the README's "What to commit" section — while `log.jsonl` and
`state.json` stay gitignored as local-only derived state (`dna start`'s `.gitignore`
writer enforces exactly that split; see `core/gitignore.mjs`).

This was not the original design. In the solo-developer shape this tool was built
against first, `decisions.jsonl` living purely in one person's local `.dna/` was the
*correct* call — there was no second person for it to inform, and keeping it out of
the repo kept the ledger from becoming repo noise. That reasoning was right for one
person and wrong for a team: the entire value of a *reason* attached to a trust
decision is that someone other than the person who made it can read it later. A
teammate who hits a disabled rule with no ledger entry to explain it has no way to
tell "this was a considered call" from "nobody ever looked at it" — exactly the kind
of silently-disappeared information this tool exists to prevent everywhere else (see
the design law below).

The lesson generalizes: **when a rule/default was disabled or scoped down for a
reason specific to the situation it was designed in, that reason is exactly the
context missing when the situation changes** (solo → team, prototype → production,
etc.). Don't just flip the default silently if the situation changes again — write
down *why* the old default existed, the way this section does, so the next flip is a
decision instead of an archaeology project.

### 9 · `typescript` is a dependency (`^5.5.0`), not a peer

It was an optional peer until #753: `^5` at first (#89), then `>=5` (#99), because a narrow
peer range made `npm install typescript@latest @calibrate-ds/dna` fail with `ERESOLVE`.
TypeScript 7 (the Go-based compiler, npm's `latest` since July 2026) has a version-only root
export and no compiler API (`createSourceFile`, `ScriptTarget`, …), so with only a peer dna
read no JS/TS file in such a project, and a project has one `typescript`: its team could not
install 5 for dna. As a dependency, npm reuses the project's copy when it is in range and
nests one for dna when it is not, and there is no peer range left to conflict.

What must stay in place:
- **The lookup order** (`core/ts-capability.mjs`, #330, #611): the project's copy first, by
  capability and not by version number; dna's own second; never the project's copy under
  `--no-exec-config`.
- **#89 and #98**: with no usable copy at all (a broken install, an `overrides` entry), the run
  degrades to CSS-only without a throw and reports each file as skipped coverage.

Do not widen the range past 5: a TypeScript 7 in dna's own `node_modules` is the bug again.
Reading JS/TS through TypeScript 7's native API is a separate initiative, not started.

## The design law

**Information must never disappear silently.** Every check reports what it verified.
Every artifact affects behaviour. Every candidate the extractor sees reaches the
human — even as a line marked for deletion.

Extracted from four real failures in one week, each a different disguise:
1. a green tick over an empty scan (check reported success, verified nothing)
2. an identity written but never read (artifact with zero effect on behaviour)
3. extracted values silently dropped by a recurrence filter (candidates never reached
   the human)
4. colours extracted-but-omitted because palette extraction read *declarations* while
   type extraction read *usage* — two extractors disagreeing about what counts as a
   source, each individually correct, the bug living only in the disagreement

Four tests for every future change:
1. Can this path emit success without doing work?
2. Can this artifact exist without affecting behaviour?
3. Can a candidate be excluded without the human seeing it?
4. Can two extractors disagree about what counts as a source? (the easiest to miss)

**Information must never be invented — the design law's inverse.** The four tests above
guard against real information silently disappearing. The confirmed inverse also
happens: a regex without parse context reads structured source and invents data that
isn't real usage — a corrupted string crossing a `}` it shouldn't have, a syntactically
broken file's degraded-but-parseable AST harvested as clean source, or hex-shaped text
inside a comment/`url()` id/quoted string recorded as real color usage (three confirmed
incidents: #111's `cssVarValues`/`inventory.mjs` fixes, #113's observed-colour scanner).
**The rule: structured source is read through its parser; regex is for values already
extracted, never for locating them.** Every value entering an artifact is validated as
well-formed for its type before it's written — a parser's error-recovery output, or a
regex's coincidental match, is not data.

**A synthetic display name the tool generates for a human to read is not a codebase
identifier, and no rule may treat it as one.** Same fabrication class, one door further
in: the earlier incidents were an *extractor* inventing structure; #130 was a *rule*
doing it. `dna start` synthesizes a readable name (`blue-dark`) for a color it only
observed in usage, never declared anywhere as `--name: value` — that name is a display
label for a human, never a real `var()`-referenceable identifier. `ghost-tokens` used to
treat every identity palette entry (declared and observed alike) as if it were a real
custom property, so an observed-only entry was always reported "unused," contradicting
`prefer-token-class` recommending the SAME entry in the same run. Fixed by building
`varDefs` purely from the direct `tokenSources` declaration scan, never from
`cfg.identity.palette`.

**A destructive write is the sharpest case of the design law, not a separate one.**
Both tests above assume a bad report is the worst outcome — wrong output, recoverable
by re-running the check. A write to something outside `.dna/` that a human already
owns (a git hook, a config file, anything this tool didn't create) has no re-run: if it
silently replaces existing content with no check and no backup, that content is gone,
not just misreported (#121's `dna hook install` unconditionally overwriting an
existing, foreign pre-commit hook). Anywhere this tool writes outside its own `.dna/`
directory, ask the destructive-write question explicitly: is what's already there
either this tool's own prior output (safe to replace) or something the human owns
(never replace without an explicit flag, and never without leaving the original
byte-for-byte recoverable)?

## The standing acceptance test

**Could this run unchanged on a completely different project by editing only
config?** Rules never see source syntax (that's the resolvers' job); no consumer
names, app paths, or config filenames in tooling logic (`npm run check:generic`
enforces it — consumer names are config: `check-generic.config.json`); flat one-tier
projects are first-class (tier logic must be *inert*, and no output may mention tiers,
when none are inferred); naming conventions are signals, never requirements.

## Operational notes

- `engines: >=18.17` (feature-audited; newest APIs are global `fetch` and `structuredClone`).
  GitHub Actions CI (`.github/workflows/ci.yml`) runs on pushes and PRs to `dev` and `main`,
  executing safety/lint gates plus 4-way sharded test runs (`DNA_CHECK_SHARD=1/4..4/4`) on
  Node 18.17 and Node 22.
- `prepublishOnly` runs `pack-manifest`, `license-gate`, `deps-gate`, and `npm test`, so
  publishing with failing checks or a stale install is structurally blocked.
- **Release dates in the CHANGELOG (issue #355).** `CHANGELOG.md` ships in the npm package.
  `scripts/bump-version.mjs` writes `## X.Y.Z — not published`; on publish day, replace
  `not published` with the UTC date of `npm view @calibrate-ds/dna time --json` for that
  version. A version never put on npm keeps its merge date as `YYYY-MM-DD (not published)`.
  `test/changelog-format.test.mjs` checks the heading format offline.
- `render/` resolves Chrome via `PUPPETEER_EXECUTABLE_PATH` / `CHROME_PATH` / per-OS
  install paths (macOS, Linux, Windows). Test on Linux CI before releasing render changes.
- Isolation is non-negotiable: `dna check` in a bare directory with no config, no git, no
  network, and no credentials reports the seed message, exits 0, and writes **nothing**.
  It owns `.dna/` and touches nothing else. Never read design-tool credentials.

## Release run

Once per release, before the version bump, the published version and `dev` are run side by
side, and every difference is explained by an issue number before the CHANGELOG entry is
written (issue #357). Two fixture projects stand in for the real projects between releases.
Each builds itself in a temp dir and runs against any dna `bin/dna.mjs`:

- `test/fixtures/no-json-token-projects.mjs` (#328): two projects with JSON files that are not
  token files, one configured and one with no config (`dna start` discovers its sources).
- `test/fixtures/field-shadcn-scoped.mjs` (#357): shadcn on Tailwind 3 (`:root` + `.dark`, HSL
  channels, `darkMode: ['class']`), a scoped `.app` override with inline ignores, `includePaths`
  narrower than `tokenSources`, `ledgerDir`, a provenance seed and a committed ledger.

Each prints its capture as JSON: `dna start`, `start --force`, `check --audit` and `doctor`,
plus the fixture's own steps, with paths and dates normalised. Install the published version
with the TypeScript that `npm ci` gives this package, so both versions read the `.tsx` files:

```sh
mkdir /tmp/dna-old && (cd /tmp/dna-old && npm init -y >/dev/null && npm i @calibrate-ds/dna@<published> typescript@5)
# in the repository root: the one command, once per fixture and version
node test/fixtures/<fixture>.mjs <path to bin/dna.mjs> > <fixture>-<version>.json
```

Run it with `bin/dna.mjs` and with `/tmp/dna-old/node_modules/@calibrate-ds/dna/bin/dna.mjs`,
then `diff` the two files. `field-shadcn-scoped.mjs` also takes `--text`, which prints one
`=== <name>` section per capture for a line-by-line diff. Compare captures made on one machine
and one Node version: the order of findings within one folder follows the file system's
directory order, and the render line names the browser the machine has.

`npm test` runs both fixtures. `test/dtcg-token-sources.test.mjs` compares the first with
`test/fixtures/no-json-token-baseline.json`, and `test/field-shadcn-scoped.test.mjs` asserts
each pinned behaviour of the second by name.
