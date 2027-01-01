# Architecture

`@calibrate-ds/dna` is a standalone, local-first design-system conformance engine. It separates syntax reading from design-system judgment so rules operate on normalized facts rather than framework-specific syntax.

## High-level pipeline

```text
Source files (CSS / SCSS / Less / DTCG JSON / JS / TS / JSX / TSX)
        |
        v
  1. Readers & Resolvers     (core/reader.mjs, core/dialects.mjs, core/system-sources.mjs)
        |   Parse real ASTs (PostCSS, TypeScript 5 compiler API) into raw observations
        |   and track every unread or failed file in an explicit coverage accounting bucket.
        v
  2. Normalized Model & IR   (core/model.mjs, core/bind.mjs, core/identity.mjs)
        |   Resolve tokens, CSS custom properties, Tailwind themes, DTCG files,
        |   and `.dna/identity.yaml` into one unified lookup and scope model.
        v
  3. Statistical Learning    (core/learn.mjs, core/usage-record.mjs)
        |   Infer active scales, frequency distributions, and open vs. closed axes
        |   from the project's own declared tokens and usage history.
        v
  4. Conformance Judgment    (core/judge.mjs, core/lint.mjs, core/block-policy.mjs)
        |   Evaluate changed lines (or full audit) against the model, applying
        |   confidence-gated blocking, scoped allows, inline ignores, and safe autofixes.
        v
  5. Outputs & Interfaces    (bin/dna.mjs, mcp/, render/, figma/)
            Terminal CLI, JSON schema v1, git hooks, stdio MCP server,
            rendered browser probe, and Figma manifest diffing.
```

## Directory layout

| Directory | Responsibility |
| --- | --- |
| `bin/` | CLI entrypoint (`dna`) and argument dispatch |
| `core/` | Parsers, dialects, identity extraction (`start.mjs`), model binding, rules, learned engine (`learn.mjs`, `judge.mjs`), reverse lookup (`resolve.mjs`), component similarity (`similar.mjs`), autofix (`fix.mjs`), diagnostics (`doctor.mjs`), git/hook safety, and security containment |
| `mcp/` | Local stdio MCP server (`server.mjs`, `registry.mjs`, `tools/*`) exposing read/check/resolve/similar/doctor/start-preview tools |
| `render/` | Optional headless Chrome verification (`rendered.mjs`, `cn` resolution, per-route checks) via optional `puppeteer-core` |
| `figma/` | Offline Figma frame manifest parsing and diff checks (`manifest.mjs`, `diff.mjs`, `shapes.mjs`) |
| `data/` | Built-in static tables (Tailwind default palettes/scales and fingerprints) |
| `scripts/` | Build-free test runner with watchdog & sharding (`run-checks.mjs`), pack manifest stripping (`pack-manifest.mjs`), license/deps/generic/safety gates, and version bumping |
| `test/` | End-to-end, unit, security, contract, and corpus verification suites |

## Core design laws

1. **No silent loss of information:** Every check returns a truthful tri-state verdict (pass with verified counts, neutral no-op with reason and fix, or fail). Every matched file is either parsed or listed in an explicit skip bucket.
2. **No fabricated data:** Structured source is always read through a real parser (PostCSS or TypeScript AST). Regexes run only on already-extracted values, never on raw file text to locate declarations. Synthetic display labels are never treated as codebase identifiers.
3. **No destructive writes outside `.dna/`:** Before touching any file owned by the user (`.gitignore`, git hooks, agent instruction files, configs), `dna` checks ownership, refuses to overwrite foreign content without consent, and preserves original bytes.
4. **Strict execution containment:** All file reads and writes verify path containment and symlink safety (`core/inside-root.mjs`, `core/safe-read.mjs`, `core/safe-write.mjs`). Under `--no-exec-config`, no repository JavaScript, TypeScript, or project-local dependency is loaded.
5. **Project-agnostic core:** No consumer names, hardcoded app source directories, or stack-specific config assumptions live in tooling logic (`npm run check:generic` enforces this mechanically).
