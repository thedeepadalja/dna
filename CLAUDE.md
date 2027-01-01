# @calibrate-ds/dna

Read `AGENTS.md` first for workflow, branching, role boundaries, and verification rules.
See `MAINTAINERS.md` for product invariants and `docs/ARCHITECTURE.md` for the pipeline layout.

## Design law: information must never disappear silently

Every check reports what it verified. Every artifact affects behaviour. Every candidate
the extractor sees reaches the human, even as a line marked for deletion.

**Five tests for every feature:**
1. Can this path emit success without doing work? (tri-state: pass, no-op, fail; no-op is never green, enforced by `npm run check:tristate`).
2. Can this artifact exist without affecting behaviour? (if it is written, something must read it).
3. Can a candidate be excluded without the human seeing it? (classify and annotate with `# seen once`, never silently drop).
4. Can two extractors disagree about what counts as a source? (each side looks correct alone; the bug lives in the disagreement).
5. Can a matched file end up neither examined nor accounted for? (every parse error, unsupported type, unavailable resolver, or permission error must land in a named skip bucket reconciled against the matched-file total).

**Information must never be invented (the inverse law):**
A parser's error-recovery output or a greedy regex match is never valid data. Structured
source (CSS, JS/TS, JSON) is always read through its real parser (PostCSS or TypeScript
AST); regex runs only on values already extracted by a parser, never on raw source text to
locate declarations. Every value entering an artifact is validated before writing.

**A synthetic display name is not a codebase identifier:**
Display labels synthesized for observed values (such as `blue-dark`) are for human review
only and must never be treated by rules as real declared custom properties.

**No destructive writes outside `.dna/`:**
Before modifying any file owned by the user (`.gitignore`, git hooks, instruction files,
configs), check whether the existing content belongs to `dna` or to the user. Never replace
user-owned content without explicit consent and full recoverability.

## The wall

`npm run check:generic` greps tooling logic for project-specific strings (consumer names,
hardcoded app source paths, baked-in build config filenames) and fails if any leak in.
Escape a genuinely unavoidable line with `// generic-ok: <reason>`.

## Verification

Run `npm test` (including `check:generic`, `check:public-safety`, `check:lint`, and all
contract/security fixtures). See `AGENTS.md` for the full verification checklist.

## Isolation (non-negotiable)

`dna check` runs in a bare directory with no config, no git, no network, and no
credentials. It owns `.dna/` (or `ledgerDir` when configured) and writes nowhere else.
With no identity, it prints the seed message, exits 0, and makes zero writes. Never read
design-tool credentials.
