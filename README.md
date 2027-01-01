# @calibrate-ds/dna

Design-system conformance for codebases edited by humans and coding agents.

`dna` reads your existing design system from your own code (CSS custom properties, DTCG token files, Tailwind v3/v4 themes, and recurring values already in use), records it in `.dna/identity.yaml`, and checks every git diff against it locally on your machine. It makes zero network or model calls.

Learn more at [calibrateds.deepadalja.com/dna](https://calibrateds.deepadalja.com/dna). Report a false block or bug at https://github.com/thedeepadalja/dna/issues. Report security issues privately at https://github.com/thedeepadalja/dna/security/advisories/new.

## Why dna

Coding agents routinely invent near-miss values (`text-[11px]` when your type scale starts at `12px`, `#2c6f48` when your brand green is `#2c6e49`, `p-[13px]` on a 4px grid) and rebuild existing UI components instead of importing them.

`dna` catches drift on the changed lines before it lands:

```text
src/components/InvoiceBadge.tsx:14
  ✗ text-[11px] (11px) -> off-system near miss; nearest on your type scale is text-xs (12px)
    fix: use text-xs, or allow it explicitly:
    npx --no @calibrate-ds/dna allow type 11 --why "<reason>"
```

Every check runs on **diff-by-default** so you can adopt `dna` in a large existing codebase without fixing historical debt upfront. Unread syntaxes and empty scans are reported honestly and never given a false green check.

## Quick start

```bash
npm i -D @calibrate-ds/dna
npx --no @calibrate-ds/dna init
```

`init` runs three steps:

1. Extracts `.dna/identity.yaml` from your stylesheets, token files, and Tailwind config.
2. Installs a pre-commit hook that checks changed files on every commit.
3. Configures `.mcp.json` and agent instructions so coding tools can look up tokens (`dna_resolve`), inspect components (`dna_inventory`, `dna_similar`), and verify edits (`dna_check`) before committing.

To inspect what `dna` found or check an existing codebase without modifying files:

```bash
npx --no @calibrate-ds/dna check --audit
npx --no @calibrate-ds/dna doctor
```

## Core commands

| Command | Purpose |
| --- | --- |
| `dna init` | Guided one-command setup (extract identity, hook, agent block, MCP config) |
| `dna start` | Extract `.dna/identity.yaml` from your tokens, theme config, and existing usage |
| `dna check` | Check git-changed lines against `.dna/identity.yaml` (`--audit` scans all files, `--fix` applies safe rewrites, `--json` outputs machine-readable data) |
| `dna allow` | Adopt a deliberate exception (`color`, `type`, `spacing`, `radius`, `font`, `family`) with a recorded `--why` reason and optional `--in <path>` scope |
| `dna resolve <value>` | Reverse-lookup any colour, font, or length (including CSS custom properties) to the exact token name in your project |
| `dna similar` | Find near-duplicate components and rebuilds of existing primitives (`--audit` scans the whole library) |
| `dna doctor` | Diagnose config health, identity freshness, TypeScript reader status, hook status, and unreviewed values |
| `dna mcp` | Start the local stdio MCP server exposing `dna_check`, `dna_resolve`, `dna_inventory`, `dna_similar`, `dna_doctor`, and `dna_start_preview` |

## What dna reads today

- **Stylesheets:** CSS, SCSS, Less, CSS custom properties (`:root`, scoped blocks, Tailwind v4 `@theme`), and W3C Design Tokens (DTCG JSON).
- **Components & utilities:** JS, JSX, TS, TSX (Tailwind v3/v4 utility classes, `cva`, `cn`/`clsx`, inline styles). Ships its own TypeScript 5 parser so projects on TypeScript 7 or plain JavaScript are read automatically.
- **Rendered verification (optional):** `dna check --only=rendered` verifies computed CSS values in a real browser when `puppeteer-core` and Chrome/Chromium are available.
- **Honest boundaries:** CSS-in-JS runtimes, Vue SFCs, and Svelte files are not parsed yet and are explicitly listed as unread coverage rather than silently skipped.

## Untrusted repositories

By default, `dna` loads a repository's local theme config (`tailwind.config.*`), `cn()` helper, or project TypeScript compiler to match your build accurately. When inspecting a repository you do not trust, run an external install of `dna` with `--no-exec-config`:

```bash
dna check --audit --no-exec-config
```

In `--no-exec-config` mode, `dna` never executes repository code or loads project-local packages. See [SECURITY.md](https://github.com/thedeepadalja/dna/blob/main/SECURITY.md) and the untrusted repository section in [docs/REFERENCE.md](https://github.com/thedeepadalja/dna/blob/main/docs/REFERENCE.md).

## Requirements

- Node.js `>= 18.17`
- No external runtime required for static checks (optional `puppeteer-core` for rendered browser checks)

## Documentation

- [Full Reference Manual](https://github.com/thedeepadalja/dna/blob/main/docs/REFERENCE.md): every flag, rule, identity field, provenance seed format, MCP schema, and troubleshooting guide
- [Architecture Overview](https://github.com/thedeepadalja/dna/blob/main/docs/ARCHITECTURE.md): internal pipeline, module map, and design laws
- [Maintainer Notes](https://github.com/thedeepadalja/dna/blob/main/MAINTAINERS.md): invariants and lessons learned from production usage
- [Changelog](https://github.com/thedeepadalja/dna/blob/main/CHANGELOG.md): release history and upgrade notes
- [Security Policy](https://github.com/thedeepadalja/dna/blob/main/SECURITY.md): vulnerability reporting and threat model

## License

MIT. See [LICENSE](https://github.com/thedeepadalja/dna/blob/main/LICENSE).
