# @calibrate-ds/dna

Design-system conformance for codebases that have a design identity — or need one
extracted. `dna` reads what your codebase already believes (tokens, type scale, spacing
grid, observed colours), records it as `.dna/identity.yaml` with **per-rule provenance**
(`{ value, from, at }` — which side held authority, and when), and then keeps both your
**source** and your **rendered output** conformant to it.

Report a false block or a bug at https://github.com/thedeepadalja/dna/issues. Report a security problem privately at https://github.com/thedeepadalja/dna/security/advisories/new, not in a public issue.

## Why dna

AI coding agents drift from the design system: a one-off size next to the type scale, a raw colour where the project has a token, a spacing value nobody designed. Review catches some; a lot ships.

dna checks for that drift. dna is not an AI model, and it makes no model calls: it reads your own code (CSS custom properties, design token files, your Tailwind theme and the values the code already uses), records it as your identity in `.dna/identity.yaml`, and checks each change against it on your machine. dna itself calls no network service. It does run some of your project's own code to read the theme (listed under [A repository you do not trust](#a-repository-you-do-not-trust)), and the optional render check starts your dev server and a headless Chrome on your machine.

A real block from the blind-graded commit replay below: a commit to a list component added `text-[11px]` in three places, a size the project had never used, while a sibling element four lines above rendered `text-xs`. In outline (paraphrased, not the project's code):

```tsx
<span className="text-muted text-xs">Nothing here yet.</span>
…
<ol className="flex flex-col gap-1 text-[11px]">
```

dna blocked the commit, and the blind grader judged it real drift: "a one-off size off the scale". On a small project of the same shape (the names are made up), the pre-commit hook stops the commit with:

```
✗ ds-lint — 3 error(s), 0 warning(s) — staged vs HEAD (changed lines) · 3 new · 0 existing — examined 14 · skipped 0 …
  ERROR  off-system-near-miss src/ui/RecentRows.tsx:8  text-[11px] → off-system near-miss; to keep it: dna allow type 11 --why "…" (did you mean 12px? 1px from the declared value 12px)
  …
```

- **A pre-commit hook** checks only what the commit changes. It blocks a commit that adds a value dna is confident is off your scale or palette (a near miss written as an arbitrary class such as `text-[11px]`, or a `font-size` in a stylesheet); other near misses and unusual values are warnings by default. A near miss your code already uses often next to a declared value is a warning, not a block, except on an axis you close at `error` (below). See [Block policy](#engine).
- **`dna allow`** records an intended exception, with a reason, for the files that use it. `--everywhere` makes it legal in every file.
- **A closed design system** (only your own tokens legal, not a framework's defaults) says so with `"learn": { "closed": … }`: on a closed axis a framework's default is legal only when you declare or adopt it, and every finding is at least the level you set for the axis (a near miss at `error` is never held at warn). See [Closed design systems](#engine).
- **An MCP server** lets an agent look up the token for a raw value and check its edit before the hook does.
- **`dna init`** sets up the identity, the hook, the agent block in `CLAUDE.md` / `AGENTS.md` and the `.mcp.json` entry in one command.

**Measured.** We replayed 548 real commits from 30 public repositories dna had never seen, and a blind grader judged every block. dna blocked 16 commits: 11 were judged justified, 3 debatable and 2 false. That is 2 false blocks in the 320 commits that had something to check (0.6%). These numbers are for the engine 0.2.43 shipped (dev `688b25ae`), not re-measured for later versions. The sample is small: the 16 blocks came from 6 repositories, and 12 repositories failed to install, so the block count may be low.

## Requirements

Node.js >= 18.17. Nothing else: dna brings its own TypeScript 5 to read JS/TS files, and works beside any `typescript` version the project has, TypeScript 7 included. npm reuses the project's copy when it is in dna's range (`^5.5.0`) and otherwise installs one for dna, about 24 MB.

## Quick start

In your own project, install dna and run `init`:

```
npm i -D @calibrate-ds/dna
npx --no @calibrate-ds/dna init
```

`pnpm add -D`, `yarn add -D` and `bun add -d` work the same. Install first: run through `npx` with no install, `init` sets up everything but the hook, which then has no dna to run (`init` says `needs you: npm i -D @calibrate-ds/dna`).

`dna init` runs four steps you could also run one by one:

1. **Identity** (`dna start`): reads your tokens, Tailwind theme and the values your code uses into `.dna/identity.yaml`. An existing identity is kept: `init` never runs `dna start --force`.
2. **Pre-commit hook** (`dna hook install`): checks what each commit changes. A hook file dna did not write is never replaced; under husky and the like, dna appends its marked block or prints the line to add.
3. **Agent instructions** (`dna agent-block`): a dna block in `CLAUDE.md` / `AGENTS.md`.
4. **MCP server**: a `"dna"` entry in the project's `.mcp.json`. Other servers in the file are kept; user-level and editor-wide configs are never touched.

Each step prints `done`, `already set` or `needs you: <command>`, then the files to commit. Every write stays inside the project and nothing goes to the network. `--dry-run` shows the plan and writes nothing. Run with no terminal (an agent, CI) and no `--yes`, `init` leaves `ds-lint.config.json` and `.gitignore` alone and asks you to run `dna init --yes`, but it still writes the git hooks, the block in `CLAUDE.md` / `AGENTS.md` and `.mcp.json`: use `--dry-run` first to see the plan. Full details: [`dna init` in detail](#dna-init-in-detail).

**On a large existing repository, start with the hook,** not a whole-repo `dna check --audit`. The hook judges new changes; an audit reports every finding the code already has, all at once.

### A repository you do not trust

dna runs the repository's own code to read its theme: `tailwind.config.js`, the files a stylesheet's `@config` / `@plugin` loads, the `cn()` helper, the project's `typescript`, and the dev server for `check:rendered`. Every command that reads a project does this (`check`, the hook, `start`, `doctor`, `resolve`, `inventory`, `similar`, `allow`, `init`, `mcp`), as ESLint, Tailwind and Vite do.

For a repository you do not trust (a stranger's clone an agent works in, a fork's pull request), do both:

- pass **`--no-exec-config`**, which runs none of that code, and
- run a **dna installed outside the repository**. Do not start `npx` inside it: npx reads the repository's `.npmrc`, whose `node-options` can run the repository's code before dna starts, and it runs a dna the repository installed.

```
cd ~ && npm i -g @calibrate-ds/dna      # once, outside the repository
cd ~ && dna check --cwd=<repo> --no-exec-config
# or, with no global install:
cd ~ && npx -p @calibrate-ds/dna dna check --cwd=<repo> --no-exec-config
```

For an agent in such a repository, register that global dna as `dna mcp --no-exec-config`, not an `npx` entry (see [MCP server](#mcp-server)). The [threat model](#security) explains why.

## Installation

```
npm install -g @calibrate-ds/dna
```

Or run it one-off with no install, via `npx` — note the full package name (`dna`
alone resolves an unrelated package on npm):

```
npx @calibrate-ds/dna check
```

In a repository you do not trust, do not start `npx` inside it: see [A repository you do not trust](#a-repository-you-do-not-trust).

JSX and TypeScript files are read with the `typescript` package. dna uses **the project's
own** copy — the one that resolves from the project root, as it would for the project's own
build — when it can, and otherwise the TypeScript 5 it brings as a dependency. There is
nothing extra to install, and no version to change in the project.
`dna doctor` names the copy in use (`typescript 5.6.3 (project)`). With no usable copy
anywhere (a broken install), JS/TS files are not read and `dna check`, `dna start`, `dna doctor`, `dna inventory`
and `dna similar` each say so with the fix: `typescript not found in this project or next to dna — install dna
again: it brings its own typescript 5` (`npm i -D @calibrate-ds/dna`, or `npm i -g @calibrate-ds/dna`
for a global one). A
project whose own `typescript` lacks the compiler API dna reads (`createSourceFile`,
`ScriptTarget` — TypeScript 7's module shape, for example; dna checks for the API, not the
version number) is read with dna's copy, and every one of those commands — and the
`dna_check`, `dna_inventory`, `dna_similar` and `dna_doctor` MCP tools — says so, once per run
and with nothing to fix (on an `ℹ` line; `dna doctor` on its `✓ typescript` line):
`JS/TS is read with dna's own typescript 5.9.3: project typescript 7.1.2 has no compiler API dna can use`.
If dna's own copy is missing too, the reason names both and the fix is to install dna again.
With `--no-exec-config` dna never imports the project's `typescript`, only its own install's copy, and names the project's (see [Security](#which-project-packages-dna-imports)).

**As a library.** The package root (`import … from '@calibrate-ds/dna'`) exports the
commands (`runLint`, `runStart`, `runDoctor`, `runInventory`, `runSimilar`,
`runCheckManifest`, …); each looks TypeScript up for the `root` it is given, as the CLI
does, and `runInventory` / `runSimilar` / `runCheckManifest` return Promises. The
lower-level readers (`RESOLVERS`, `resolverFor`) have no root of their own: call
`await loadDefaultTypescript(root)` once first, or they treat JS/TS as unavailable
(`RESOLVERS` has only `postcss`). `getTypescript(root)` returns the lookup itself
(`{ ts, version, origin, file, reason, note, notImported, localInstall }`) and `withProjectTypescript(root, fn)` runs
`fn` with it.

Once installed globally, the `dna` command is available directly:

```
dna check     # → "No identity found — nothing to check. Run `dna start` …"
dna start     # extract the identity + a starter config from this codebase
dna check     # now it checks — and it is clean on the code it extracted from
```

### Starting from a Figma design system

If your design tokens live in Figma (via the CalibrateDS plugin or otherwise), `dna`
doesn't import a token file directly — it only ever extracts from real, checkable
source in your own codebase, the same as everything else it does. The reliable path:
export the plugin's **`.tokens.css`** format (real CSS custom properties, including
`var()` aliases), commit it into your repo, and either add it to `tokenSources` in
`ds-lint.config.json` or just run `dna start` with it present under an `includePaths`
directory — `dna` reads it through the same `postcss`-based extractor it uses for any
other CSS, with the same tier inference, alias resolution, and fabrication guards.
Verified directly against a real, 200+-variable plugin export: colors, aliases, and
tiers all extract correctly with zero manual cleanup. Length-valued semantic tokens
(`--font-size-*`, `--spacing-*`, `--border-radius-*`/`--radius-*` aliasing a raw scale
via `var()`, e.g. `--font-size-body-md: var(--scale400)`) are classified by what they
actually RESOLVE to, not by reference syntax — they route into `scales.type`,
`scales.spacingObserved`, and `scales.radius` respectively, the sections that actually enforce
type/spacing/radius membership, rather than landing in `palette` or a generic
`declaredScale` bucket. A plain (non-semantically-named) length custom property still
falls back to `scales.declaredScale`, used by `off-grid-spacing`'s scale mode. All four
axes — palette, type, spacing, radius — are enforceable from a `.tokens.css` import with
zero manual cleanup. The CSV/JSON/JS export formats aren't a supported input today;
`.tokens.css` is the one that goes through `dna`'s real, hardened parser rather than a
bespoke importer.

**Check the plugin's CSS export before you commit it as a token source.** The CalibrateDS
plugin's `.tokens.css` export has three known limits, and dna reads the file as written:

- it carries only the **first mode** of each collection: a dark mode, or any other mode, is
  dropped;
- an alias it cannot resolve is written as **`inherit`**;
- it adds **`px` to unitless numbers** (a line height of `1.5` is written `1.5px`).

Check those values in the file before you commit it. "Zero manual cleanup" above holds only for an
export with one mode, every alias resolved, and no unitless numbers.

## Commands

`dna --help`, `dna -h` and `dna help [command]` print usage; `--help` / `-h` on any command prints that command's usage and exits 0 before anything runs (no writes, no spawned processes). It wins anywhere in the arguments, including where a value would go (`dna allow color --help`). An unrecognised `--flag` is named on stderr (`dna <cmd>: unknown flag --x — ignored`) and otherwise changes nothing; a single-dash token such as `-4px` is a positional value (`dna resolve -4px`), never a flag.

`dna --version` (or `dna -v`) prints the installed version and exits 0, with no writes. After a command, `--version` does the same and the command does **not** run (`dna start --version` prints the version and writes nothing) — the same rule as `--help`, which wins if both are given. `-v` means the version only as the first argument; after a command it is a positional value like any other single-dash token. `dna help --version` prints the version as well.

A `--config` path with nothing at it is named with the path dna looked for, resolved from the project root: `✗ config file not found: cfg.json (looked for /home/me/web/cfg.json)`, exit 1 — the same line with or without `--cwd` (an absolute `--config` is already that path, and is named once). `dna doctor`'s `rules` line says the same: `config: cfg.json (missing — named by --config, not found at /home/me/web/cfg.json)`, with the fix `create /home/me/web/cfg.json, or pass an existing --config path`. A `--config` value that exists but is not a file — an empty `--config=`, or a directory — is the same named failure as a missing one (`✗ config file not found: (empty path)`, exit 1), not a stack trace. `dna doctor` reports it on its `rules` line with a fix for that case: `<dir> is a directory — give --config the path of a ds-lint config file, or drop --config to read ds-lint.config.json`, or `--config was given no value — write --config=<path to a ds-lint config file>, …`; only a path with nothing at it is told to `create <path>`. A directory at the *default* path, with no `--config` given, is described as what it is (`✗ ds-lint.config.json is a directory, not a config file — rename or remove the directory`, and on doctor's `rules` line `ds-lint.config.json is a directory, not a config file` with the fix `ds-lint.config.json is a directory — rename or remove it so dna can read a ds-lint config file at that path`): no `--config` is mentioned, since none was given.

A ds-lint config that is not valid JSON (a trailing comma, a merge-conflict marker, an empty file) is a named failure too: `✗ ds-lint.config.json is not valid JSON (line 3, column 1: Expected double-quoted property name) — nothing was checked`, exit 1, no stack trace, from `dna check`, `dna start`, `dna inventory`, `dna similar`, `dna resolve` and `dna allow` (each line ends with what was not done), and as a structured error from the MCP tools (`dna_check`, `dna_similar`, `dna_inventory`, `dna_resolve` and `dna_start_preview` return `status: "error"` with that message; `dna_doctor` puts it on its `rules` check; the server keeps running). A config that is JSON but not an object (`null`, a list, a number) gets its own line: `✗ ds-lint.config.json is not a JSON object (its top level is null) — nothing was checked`. `dna doctor`'s `rules` line names the file, the position and the reason. An invisible or control character in the parser's reason is shown escaped (`\ufeff`, `\u0000`). Comments and trailing commas are not accepted. A leading UTF-8 byte-order mark (some Windows editors write one) is ignored, in this file and in `check-rendered.config.json` and `manifest.config.json`; when `dna start` adds `inventory.dirs` to a config that has one, it keeps the BOM and the file's own formatting.

A flag that takes no value — `--audit`, `--all-findings`, `--fix`, `--all`, `--force`, `--json`, `--yes`, `--dry-run`, `--no-exec-config` — may also be written `--flag=1` / `--flag=true` (on) or `--flag=0` / `--flag=false` (off). When a flag is given more than once the last spelling wins. Any other value is named on stderr (`dna check: flag --all-findings takes no value — "--all-findings=yes" ignored …`) and the flag is not applied; it is never dropped without a word.

A flag that takes a value — `--base`, `--only`, `--config` (every command), `--fresh` (`figma diff`), `--cwd` (every project command, and `mcp`), `--as` and `--why` (`allow`) — is written `--flag=value` or `--flag value`; the two are the same run. A value flag with no value is named on stderr and the command exits 1 without running: `dna check: --base needs a value — --base is the last argument …`. That covers a flag that is last, one followed by another `--flag` (`--base --only=lint`), and an empty value (`--base=`, `--base ''`), so a CI job whose diff base went missing fails instead of quietly diffing against `HEAD`. The one empty value that is passed on is `--config=` / `--config ''`, which keeps its own named failure (`config file not found: (empty path)`). A flag's value is never a command's positional (`dna resolve --config cfg.json 8px` resolves `8px`; `dna allow color --config cfg.json '#123456' --as navy --why x` adopts `#123456`), and only a `--` token is a flag, so `dna resolve -4px` and `--why "-x"` are values. A value that itself starts with `--` is written with `=` (`--base=--x`); the free-text `--as` / `--why` also take it after a space unless it is one of that command's own flags. When a value flag is given more than once, the first value wins, except in `allow`, where the last wins. `dna check --only` takes a comma-separated list of the steps `lint`, `cn`, `render` and `manifest`; a name that is not one of them (`--only=lnt`), or an empty item (`--only=lint,,cn`), is named on stderr with the valid steps and exits 1 without running anything, and the MCP `dna_check` `only` input answers the same way (`status: "error"`). `--help` still wins wherever it appears.

`--cwd=<dir>` (or `--cwd <dir>`) runs a project command — `check`, `doctor`, `start`, `init`, `inventory`, `similar`, `resolve`, `allow`, `hook install`, `ledger copy`, `agent-block`, `gen-manifest`, `figma diff`, `shapes` — exactly as if it were started in `<dir>`: `dna check --cwd=web --config=ds-lint.config.json` is `cd web && dna check --config=ds-lint.config.json`, the same output, exit code and files written. dna moves into `<dir>` before anything runs, so everything that would follow the current directory follows it: a relative `--config` or `--fresh` path (read from `<dir>`, not from the shell's directory), `.dna/` and `ledgerDir`, the git calls, the TypeScript lookup, a theme config that reads a file by a relative path, and a relative `CHROME_PATH` or `PATH` entry. Nothing is written outside `<dir>` that `cd <dir> && dna …` would not write. A `<dir>` that does not exist, is a file or cannot be entered (`EACCES`) is one named error, exit 1, with nothing run or written (`dna check: --cwd "web" (/home/me/web): no such directory — nothing was run …`), naming the path as given and as resolved; `--cwd` with no value is named like any value flag. `dna mcp --cwd` is the MCP server's own flag and is unchanged (see [MCP server](#mcp-server)).

`dna start --force` over an existing identity heads its output `identity re-extracted` (`✓`, or `⚠` when something was skipped), followed by the diff of what changed or `identity unchanged`; `identity created` is the first run, or a `--force` with no identity on disk. A value `dna allow` limits to some files, and that no token source declares, is not recorded again for every file; the run names it (see [`in`](#where-an-allowed-value-is-legal-in)).

| Command | What it does |
|---|---|
| `dna <command> --cwd=<dir>` | Run any project command (every command below but `mcp`) exactly as if it were started in `<dir>`; a relative `--config` is read from `<dir>`. A missing directory or a file is a named error, exit 1, nothing run. See above. |
| `dna start` | Extract an identity → `.dna/identity.yaml` (palette with tiers inferred from the resolution graph, type scale, observed-in-usage values annotated for review — the extractor surfaces, never silently drops). An observed colour is named by hue (`green`, `grey-dark`) and never takes a key the palette already holds — a declared `green` makes the observed one `green-2`. An observed value the palette already holds (declared, or adopted via `dna allow`/any non-`code` provenance, compared after colour normalisation) is not re-listed; the summary line counts them (`N observed value(s) already covered by palette entries`) and `dna_start_preview` lists them as `observedCovered`. The type scale does the same for a size observed in CSS usage that an adopted type entry (or, #673, a Tailwind 4 `@theme` `--text-*` step) already holds (`N observed value(s) already covered by type entries`, listed as `typeObservedCovered`), and so do `spacingObserved` and the radius scale for a px an adopted spacing or radius entry already holds (`already covered by spacing entries` / `already covered by radius entries`, listed as `spacingObservedCovered` / `radiusObservedCovered`); a `dna allow spacing 12` adoption therefore no longer leaves a `spacing-12` beside its `step-12` (or beside its `gutter`, when it was adopted `--as gutter`). Only adopted (non-`code`) entries cover a scale value — a Tailwind-theme spacing step does not, and `declaredScale` (real custom-property declarations) is never filtered. An observed size or radius whose generated name (`step-20`, `radius-8`) an adopted entry already uses for a different value takes the next free suffix (`step-20-2`, `radius-8-2`), exactly as colours do, instead of being left out of the file. A **declared** name an adopted entry also holds is the one case where the adopted entry keeps the name and the declared one is not written (a recorded decision survives `--force`, and dna does not rename a real source identifier) — reported on every run that meets it, never silent: a `⚠ declared name shadowed by an adopted entry: palette.<name> — declared in source as <value> (the value read: <context>, <file>:<line>), but the identity's "<name>" is an adopted entry (from: …) holding <other value>` line per name — ending `the declared value is NOT in the identity`, or, when the adopted value is another declaration of the same property, naming that declaration (a same-value shadow says so instead), `N declared name(s) shadowed by an adopted entry — see warnings` on the summary line, and `declaredShadowed` in `dna_start_preview` (`{ rule, axis, name, declaredValue, adoptedValue, adoptedFrom, sameValue, declaredAt?, adoptedMatches? }`; palette and type, the two axes with a declared source). Delete or rename the adopted entry to have the declared one listed. **Outside `.dna/` it changes nothing without asking** (#329): the starter `ds-lint.config.json` for a bare project, `inventory.dirs` added to an existing config, the agent-instruction block in `CLAUDE.md`/`AGENTS.md` and the two `.gitignore` lines are each a *proposed change* — see [What `dna start` asks before writing](#what-dna-start-asks-before-writing). `--yes` (or `-y`) makes them all without asking. |
| `dna check` | The gate, diff-default: lint (tokens/literals/grid/scale) · cn-merge guard · rendered conformance (headless Chrome, needs `puppeteer-core`) · structural manifests. `--audit` for the whole tree, `--only=lint,cn,render,manifest`, `--fix` to preview — and `--fix --yes` to write — the rewrite of every finding with exactly one exact token answer (see [`dna check --fix`](#dna-check---fix--exact-token-rewrites)), `--all-findings` to print every lint finding (by default the first 1,000 errors and 1,000 warnings, then a line saying how many more — see [A run with more than 1,000 findings](#a-run-with-more-than-1000-findings)), `--json` to write the result as one JSON document to stdout (see [`dna check --json`](#dna-check---json--a-machine-readable-result)), `--allow-empty` to exit 0 instead of 2 when nothing was checked (see [Exit codes](#exit-codes)), `--config=<path>` to read a ds-lint config other than `ds-lint.config.json` — the default file being absent is fine (built-in defaults apply, noted with one `ℹ no ds-lint.config.json — built-in defaults` line); an **explicit** `--config` path that does not exist fails loudly instead (exit 1, names the path) rather than silently falling back to defaults. `--config` is honoured the same way by every other command that reads the ds-lint config — `doctor`, `hook install`, `similar`, `inventory`, `start`, `resolve`, and `allow` — not just `check`. Every step that builds the token model — lint, cn and render, each on its own under `--only=` too — names a `tailwind.config.*` it did not read (`⚠ config-load-error: …` / `⚠ config-not-read: …`) and prints `⚠` instead of `✓`: see [Theme config that fails to load](#theme-config-that-fails-to-load). An ignore with no reason that suppresses a finding turns the lint headline `⚠` too, with a count (`— 1 ignore has no reason`), the exit code unchanged: see [Ignoring findings](#ignoring-findings). An identity entry whose `from` is not `code` and whose value the code declares otherwise (a [pinned value](#from-seed-rules-and-hand-fixes)) gets one `⚠ N pinned identity entr… differ… from the code` line, every run, the exit code unchanged. When a `from: code` entry's declared value changed since `dna start` (a rebrand, a token edit), one `⚠ identity is out of date: N declared values changed (…) — run \`dna start --force\` to refresh, read the "would make legal" list it prints, then commit .dna/identity.yaml` line takes the place of the commit-count staleness line (see [An out-of-date identity](#from-seed-rules-and-hand-fixes)). When the identity holds [unreviewed values](#unreviewed-identity-values), the run ends with one `ℹ N identity values are unreviewed (…) — run \`dna doctor\` to see them` line; it never changes the exit code or any step's verdict. |
| `dna resolve <value>` | Reverse-lookup a raw value → identity token. Given a colour (`#2E7D32`, `#2e7d32`, or the equivalent `rgb(...)` — all resolve identically; also `hsl()`, `hwb()`, `oklch()`, `oklab()`, `lch()`, `lab()`, `color()` — see [Colour forms](#colour-forms)) or a length (`16px`/`1rem`), prints the matching identity token name(s) labeled by axis; a value on multiple scales (type/spacing/radius) reports **all** of them, and a colour held by several palette entries (`card`, `popover` and `paper` all `#ffffff`, stored as hex, an opaque 8-digit hex, `hsl()`, or `rgb()`/`rgba()` with commas or spaces) reports **every** name, sorted by name. A size held by several tokens is the same: `dna resolve 16px` with `--font-size-body` and `--font-size-lead` both 16px lists both under `type`, one line each, sorted by name (code unit, as the colour names are), with the `N tokens hold this value` note; likewise several radius tokens, several named spacing steps (two adopted steps, or two design-token-file tokens, at one size) and a font family held by two `fonts` entries. A size held by one token per axis prints as it always did. A length is also looked up in the CSS custom properties of the token sources, and each one holding it is named by its real name: see [Lengths declared as CSS variables](#lengths-declared-as-css-variables). `prefer-token-class` and `builtin-type-size` name the same holders (`use one of your type tokens ("font-size-body", "font-size-lead")`, at most five, the rest counted). An opaque colour is one colour in every spelling: `#336699`, `#336699ff`, `rgb(51,102,153)`, `rgb(51 102 153)` and `rgb(51 102 153 / 100%)` all resolve to the same entries. A translucent one is not the opaque colour: `rgba(51,102,153,0.5)` and `#33669980` name only entries holding that translucent value, and a fractional channel (`rgb(51.4, 102, 153)`) is not rounded to a hex. When the identity has a `fonts` block, one font family name (`dna resolve "Alpha Sans"`, quoted or not, any case) resolves on the `font` axis to the entry holding it; a generic family is answered as always legal. The proactive counterpart to `dna check` — author in the token vocabulary first pass instead of writing a literal and getting it flagged after the fact. Tri-state and honest: a well-formed value that isn't in your identity prints "not a token" (no green tick), no identity prints the `dna start` prompt, and malformed input is a clean error. Relative colour syntax (`rgb(from #123456 r g b)`) is answered as a computed colour with no value, exit 0, and a malformed one (`rgb(from nonsense garbage)`) is a clean error, exit 1 — see [Colour forms](#colour-forms). When a `tailwind.config.*` among the token sources was not read, the answer is followed by a `⚠ config-load-error: …` / `⚠ config-not-read: …` line — the lookup then covers only what `.dna/identity.yaml` records, and a value only that config declares comes back "not a token" (exit code unchanged; `configLoad` on the result). A colour or length that is not a token is followed by what it is near — the palette tokens within ΔE2000 2.0, the spacing and type steps within 2px, or `no token within ΔE 2.0` — see [Near matches](#near-matches-nearmatch). Detector only — reads the identity, writes nothing. |
| `dna allow <axis> <value> --why "<reason>" [--in <path>]… [--everywhere]` | Adopt a deliberate arbitrary value (`type`/`radius`/`color`/`spacing`, or a font family: `dna allow font "<family>" --why "…"`, see [`font-family-allowlist`](#font-families-the-fonts-block-and-font-family-allowlist)) directly into `identity.yaml`'s enforced section — immediate effect on the next `dna check`, no `dna start` re-run, no hand-editing YAML. **Since 0.2.43 an allow is for the files of the change that use the value** (the staged ones, else the changed ones, else every file that uses it — see below), not for every file: the entry records them as `in`, and anywhere else the value stays a finding that names where it is allowed. `--in <file or folder>` names the files instead; `--everywhere` makes it legal in every file. See [Where an allowed value is legal](#where-an-allowed-value-is-legal-in). It is the decision that clears an observed value's REVIEW note: the value leaves `dna doctor`'s unreviewed-values at once, and the next `dna start --force` writes the adopted entry in place of the observed one (see [Unreviewed identity values](#unreviewed-identity-values) for the other decisions). A Tailwind colour family is kept with `dna allow family <name> --why "…"` (`white`, `black`, `slate`, `blue`, …): it adds the family to the ds-lint config's `rules["color-family-allowlist"].allowedFamilies` — a file outside `.dna/`, so it asks first in a terminal, `--yes` / `-y` accepts, and with no terminal nothing is written and the change is printed with its command — and, with that change, writes the family's `families.allowed` line in `identity.yaml` with the reason in place of REVIEW, the decision ledger line and the seed line (see [`dna allow family`, step by step](#unreviewed-identity-values)). `--why` takes the real reason: an empty one, and the placeholder a finding prints (`--why "…"`, or `...`), are refused with nothing written. `--as <name>` names it on **every** axis (required for `radius`/`color`; `type` and `spacing` default to `step-<px>`). A name follows the same rule as a token name (letters, digits, `_`, `-`, non-ASCII letters — `my_token`, `9lives`, `Upper` — see [Custom property names](#custom-property-names)), so any key `dna start` writes can be passed to `--as`; it may not start with `-` (that is a mistyped flag), and a name the identity file could not read back is refused with nothing written. On `spacing` the name is the entry's key in `scales.spacingScaleAdopted` (`dna allow spacing 14 --as gutter` writes `gutter`, and `dna resolve 14px` / `prefer-token-class` then say `gutter`; an un-named `step-<px>` stays a px-only step, since that label is generated, not chosen). A name that already holds a *different* value is refused on every axis (exit 1, nothing written) — pick another name. Relative colour syntax (`dna allow color "rgb(from #123456 r g b)"`) is refused by name, exit 1: it is computed, never a value, and would match nothing (see [Colour forms](#colour-forms)). A colour is compared with the palette after whitespace normalisation, so `rgba(#aabbcc,0.5)` is already legal once `rgba(#aabbcc, 0.5)` is adopted. If an **adopted** entry (or one of the three seeded radius idioms, `999px` / `9999px` / `50%`) already holds the value nothing is written, and when you passed `--as` the output says the name was not applied and which entry holds the value. A value that is on the scale *without* an adoption — a type step or radius step extracted from source, a radius idiom `dna start` observed in source (a value of 100px or more) or someone typed into `radiusIdioms`, a declared or observed colour, a `scales.spacingScale` value the theme declares or someone typed in — is **recorded as adopted** (`✓ recorded as adopted — … was already in scales.type (as "body"), but without an adoption …`): an extracted value is removed by `dna start --force` once source stops declaring or using it, and the adoption is what keeps it. On `spacing` the array line is left as it is and the `spacingScaleAdopted` entry is written; on the other axes a new entry is written under your `--as` name, or, when that name is the extracted entry's own (`dna allow type 16` on a `step-16`, `dna allow color "#111" --as ink` on a declared `--ink`), that entry is **re-attributed in place** rather than written twice: `from` becomes `"dna allow"`, `at` today, `reason` your `--why`; its `tier` / `resolves` and the hand-written part of its trailing comment are kept. The output says so, and when the entry carried a `reason` or a `from` other than `code` (recorded by hand, or stamped by a seed rule) it names what was replaced — `! palette.ink: recorded provenance { from: code, at: 2025-01-01, reason: "body text" } replaced by this adoption → { from: "dna allow", at: …, reason: "keep ink" }` — and the same three fields are kept in that adoption's `.dna/decisions.jsonl` line under `replaced`. When the name is one **source declares** (a custom property, a theme `fontSize` key), an in-place adoption means the entry no longer follows the source declaration — an adopted entry keeps its recorded value — and every later `dna start --force` reports it as a declared name shadowed by an adopted entry. Use a different `--as` name to keep both the declared token and a durable copy. The entry is written exactly where and how `dna start` renders it (a block's adopted entries are sorted by name; `spacingScale` / `spacingScaleAdopted` sit directly under `spacing:`), so a `dna start --force` straight afterwards reports "identity unchanged" — or a real diff, when the value you adopted is in use and its observed duplicate is dropped. Stamps provenance and appends to `.dna/decisions.jsonl` (and, when [`provenanceSeed`](#provenanceseed--importing-prior-authorship) is configured, one line to that seed file: the output names it as `seed line appended → <file>`). Adoptions survive `dna start --force` on **all four axes**, value *and* provenance verbatim, whether or not a fresh scan still finds the value in source — the survival rule is by PROVENANCE SOURCE (any `from` other than `code`, so `dna allow` entries and hand-recorded ones alike — a hand-recorded one that still holds a seed rule's exact stamp is the seed's, see [`from`, seed rules and hand fixes](#from-seed-rules-and-hand-fixes)), not by axis. A value the fresh scan no longer sees is kept and annotated `adopted; not seen by the static scan (may be used from data or dynamically) — delete only if obsolete`, never silently dropped and never silently relabelled `from: code`. (That note deliberately does not claim the value is unused: a static scan cannot see a colour held as data in a TS file and rendered dynamically.) |
| `dna inventory [--json]` | The component vocabulary, parsed fresh from code: name · props · use-when · path, and each entry's `kind` (`component`, or `re-export` with its `source`). Every exported capitalised binding under `inventory.dirs` is listed or named as skipped — see [The component library](#the-component-library-what-dna-inventory-and-dna-similar-read). Read it at session start — the component failure mode is ignorance, not defiance. |
| `dna similar` | Two advisory duplication checks over the same scorer (role-normalized shape + class shape, asymmetric containment), diff-default (`--audit` for the whole tree). **(1) Rebuild of an existing component** — changed JSX scored against the component library — the same files and components `dna inventory` lists ([The component library](#the-component-library-what-dna-inventory-and-dna-similar-read)) — ("you rebuilt `<Metric>` by hand"). **(2) Clone of a net-new shape** — near-identical subtrees clustered across the scanned files themselves, reporting a shape repeated ≥2× with *no* backing component ("extract one and reuse it") — the case rebuild-matching is structurally blind to, since neither copy has a library entry to match against. **Both are advisory (exit 0) by default** — see MAINTAINERS.md non-negotiable #2; `similar.block: true` (opt-in, #662) makes a rebuild an error, never a clone. A component nearly identical to a library component (the same root element and almost the same classes) counts even when its feature bag is small, and a changed library component is compared whole with the rest of the library (`--audit`: every pair once). See [`similar` config](#similar-config) below to tune it. |
| `dna shapes [--json] [--allow-empty]` | Derive a component set from committed design-frame dumps (distribution-ranked, rule of three). With no dump configured, or a dump that is missing, it is skipped and exits 2 (`--json`: `{ "status": "skipped", "reason", "message", "exitCode" }`); see [Exit codes](#exit-codes). |
| `dna gen-manifest` | Structural screen manifests from design frames (`Sec-*` children, y-order). |
| `dna figma diff --fresh=<dir> [screen]` | **Advisory, optional, hermetic** structural change detector. Diffs a freshly-produced dump against the committed baseline dump and reports the `Sec-*` section delta per screen — sections **added**, **removed**, and **reordered** (same set, new y-order — a distinct category). See below. |
| `dna hook install [--force] [--strict] [--config=<path>]` | Pre-commit hook running `DNA_HOOK=1 DNA_HOOK_SIMILAR=1 dna check --only=lint,cn` — the static gate only (since 0.2.41 it also runs `similar` on the staged change: a rebuild of a library component is a warning naming the component and its path, an error only with [`similar.block: true`](#similar-config); see [Rebuilds in the hook and merge commits](#rebuilds-in-the-hook-and-merge-commits)); `render` (headless Chrome) and `manifest` are too slow/environment-dependent for every commit and belong in CI or an explicit `dna check --only=render,manifest` instead. Prefers the project-local `./node_modules/.bin/dna` so the hook runs the version your `package.json` pins, falling back to `dna` on `PATH` for global-only installs. With dna installed in neither place the hook prints `dna: not installed (run npm install) — commit not checked` and lets the commit through (it used to exit 127 and block every commit); `--strict` writes the form that blocks instead (`dna: not installed (run npm install) — commit blocked (hook installed with --strict)`). The hook runs `DNA_HOOK=1 dna check …`: under that variable `dna check` appends nothing to `decisions.jsonl` (the committed ledger, which a hook never stages, so every commit used to leave it modified) and does not write `state.json` (so `dna check --audit` still records the decisions, and the hook run says how many it left unrecorded); `log.jsonl` is still written (it is gitignored). A hook run judges what the commit holds: the staged content (the index git commits, which `git commit -a` and `git commit -- <paths>` fill too) against HEAD, never the working tree, so an unstaged edit neither blocks nor passes a commit, and an untracked or git-ignored file is never read; its headline says `staged vs HEAD`. On a repository's first commit (no HEAD yet) it says `no base` on one line and judges every staged value as new (before 0.2.34 a first commit failed with `cannot resolve base ref 'HEAD'`). `dna check` by hand, `--base`, `--fix` (it rewrites the working tree) and the MCP `dna_check` still read the working tree. A hook written by dna 0.2.30 or earlier does not set `DNA_HOOK=1`, so it still judges the working tree until it is rewritten (see below). The same holds for the guarded line dna printed then for a pre-commit file outside the project: `dna doctor` calls it outdated, and `dna hook install` exits 1 and prints the line to put in its place. A hook run also warns, and never blocks, when `package.json` pins `@calibrate-ds/dna` (dependencies or devDependencies; an exact version, `^x.y.z` or `~x.y.z`) to a version the running dna does not satisfy. The hook file is the one git runs (`git rev-parse --git-path hooks/pre-commit`), so a linked `git worktree` installs into the shared hooks directory instead of crashing. Run from the top of the repository: from a directory below it nothing is written (exit 1) and the top is named — `✗ <dir> is inside the git repository at <top>, not at its top — run dna from <top>`; for a dna project of its own below the top (a monorepo package) it writes that package's own marked block — `# >>> dna hook install (<package>) >>>` … `# <<< dna hook install (<package>) <<<`, holding `(cd '<package>' && unset GIT_DIR GIT_WORK_TREE && PATH="<each directory above it>/node_modules/.bin:$PATH" && <dna's check line>) || exit 1` — into the pre-commit file git runs at the top, only with `--force` or a yes at the prompt in a terminal (otherwise it prints the block, writes nothing and exits 1); what else is in that file is kept, a re-run changes only that package's block, and a top-level install then keeps its own `(.)` block instead of replacing the file, and dna's whole-file hook at the top becomes that `(.)` block in the package's write, so an older dna refuses the file instead of replacing it; `dna check --base=<base ref>` and `dna check --audit` run there are named for CI (see [The pre-commit hook and `core.hooksPath`](#the-pre-commit-hook-and-corehookspath)). With git's own `.git/hooks`: refuses to overwrite an existing `.git/hooks/pre-commit` it didn't write itself — pass `--force` to replace a foreign hook: dna first copies it, byte for byte, to `pre-commit.dna-backup-<timestamp>` in the same directory and prints that path (a copy is made only past every refusal below, and a name that exists is never overwritten; a hook dna wrote itself is replaced without a copy). Hooks written by dna 0.2.30 and earlier are still dna's own: `dna doctor` calls them outdated, and `dna hook install` (the whole-file hook) or `dna hook install --force` (a block or line in a hooks file) rewrites them to the current form. When `.git/hooks/pre-commit` is a symlink, dna never writes through it to a file outside the project or one git ignores, `--force` or not: it names the link and its target and says to replace the link with a regular file or to install in the repository that owns the target; a link to a file inside the project that git does not ignore is written through, the link kept (see [When `.git/hooks/pre-commit` is a symlink](#when-githookspre-commit-is-a-symlink)). Re-running over its own prior install proceeds without `--force`: a hook that would be byte-identical is reported `already up to date` and not rewritten; one that differs is replaced, and the output says the previous dna-installed hook was replaced (so a hand-edit made directly to it isn't silently lost — this includes replacing a hook that was installed with a *different* `--config`). With `core.hooksPath` set (a hook manager such as husky, or a hand-set directory) git never runs `.git/hooks`, and the pre-commit file there is not dna's: without `--force` nothing is written, and dna prints the directory, the reason and the one line to add; `--force` appends that line as a marked block and never changes what was already there — see [The pre-commit hook and `core.hooksPath`](#the-pre-commit-hook-and-corehookspath). Pass `--config=<path>` to have the installed hook's own `check` call carry that same `--config` on every commit, so a project reading its ds-lint config from a non-default location stays covered by the pre-commit gate too; omitted, the hook body is byte-identical to before this flag existed. `dna start` prints a one-line reminder to run this when the project is a git repo and no dna-managed hook exists yet. |
| `dna init [--yes] [--dry-run] [--json] [--strict] [--no-exec-config] [--config=<path>]` | Set dna up in a project in one command: `dna start` (when there is no identity), `dna hook install`, `dna agent-block` and a `"dna"` entry in `.mcp.json`, then `done` / `already set` / `needs you: <command>` per step and the files to commit. Idempotent; `--dry-run` writes nothing. See [`dna init` in detail](#dna-init-in-detail). |
| `dna agent-block` | Insert or refresh the dna agent-instruction block (the same one `dna start` proposes, and writes with a yes or `--yes` — see [What `dna start` asks before writing](#what-dna-start-asks-before-writing)) in `CLAUDE.md`/`AGENTS.md`, without re-extracting an identity. It is the command a non-interactive `dna start` prints for that change, and it writes without asking: running it is the yes. Inserts the block if the delimiters are absent (creating `CLAUDE.md` if neither file exists), replaces only the delimited region if present, and writes nothing when the computed content is already byte-identical — run twice and the second run reports "already up to date". The file is written atomically (a temporary file beside it, then a rename). A `CLAUDE.md`/`AGENTS.md` that is a link to a regular file inside the project (`CLAUDE.md -> AGENTS.md`) is written through its real target: the block goes into that file and the link stays. A link that leads outside the project, a dangling link and a path below a directory link that leads outside are refused with a named message and exit 1, never written through. `dna start` refuses them the same way: it names the file, exits 1, reports the `setup` entry as `outcome: "refused"`, and keeps the identity and everything else it wrote. Works with or without an identity present, since the block's own wording never depends on one. `dna check` warns (non-failing) when an identity exists but the block is missing from both files, naming this command as the fix. |
| `dna ledger copy [--dry-run] [--config=<path>]` | (#723) Copy the decisions of a ledger at the place a ds-lint config's old `ledgerDir` / `decisionsFile` names — dna no longer reads a ledger there (#685) — into `.dna/decisions.jsonl` (or your `--ledger-dir`). A copy, never a move; nothing is copied without this command. Only a regular file inside the repository, reached through no link and not in `.git`, with no second hard link and at most 10 MiB, is read; a line that is not a decision is named and not copied; a decision already there is not copied again. `--dry-run` says how many would be copied and writes nothing. Exit 0 when copied or nothing to copy, 1 when refused (named). See [Security](#security). |
| `dna doctor [--json] [--config=<path>]` | One-screen integration status: is the harness actually wired in, not just installed? Each line is one of four statuses with the one fix command: `ok` (present and right — nothing to do, never carries a `fix`), `warn` (present but not right — action recommended: a stale identity, a pre-commit hook whose body is outdated, or a local/PATH version mismatch), `missing` (not there at all), or `unknown` (can't be determined, e.g. no git — never a guessed state). Includes: (1) identity present + whether it is out of date, by the one test `dna check` makes and in its words (#723): a value the identity recorded from a declaration that is declared with another value now, or a declared one not recorded → `warn` with `dna check`'s `⚠ identity is out of date: …` line and the refresh, then the commit count as context; commits since but every compared value matching → `ok` with `dna check`'s `ℹ identity: N commit(s) have touched checked source since; its declared values match the code — nothing to refresh` (`freshness` in `--json`: `out-of-date`, `current`, `not-compared` (`unknown`: nothing the identity holds could be compared) or `stale`); only when the values could not be compared does the commit count alone make it `warn` (stale), naming `dna start --force` (the count is the commits touching checked source after the identity's last commit — checked source being the scope `dna check` reads: the ds-lint config's `includePaths` minus its `excludePaths` (the one passed with `--config` included) — or touching the files the identity is read from wherever they sit: every file `tokenSources` matches (stylesheets, design token files, the theme config — a file deleted since included) and the ds-lint config the command loaded (the default `ds-lint.config.json`, or the one passed with `--config`); a commit touching several of them counts once, and when a counted commit touched one of those files outside checked source the line says `N commit(s) have touched checked source or the files the identity is read from (token sources, theme config, ds-lint config) since`, naming only the kinds that moved (with nothing but checked source moved it reads `have touched checked source since`, as it always did); a `tokenSources` pattern git cannot be asked about — not a string, one dna cannot read (a NUL character, an unclosed `[`, a `\` at the end, an absolute path), empty or outside the project — is not counted and is named, and so is an `includePaths` or `tokenSources` entry that matches only because the file system ignores case (`tokenSources "Styles/tokens.css" (matches styles/tokens.css only because this file system ignores case)`, `includePaths "Src" (…)`, advice `write it as "styles/tokens.css"`): `⚠ not counted for staleness: tokenSources "<pattern>" (<reason>) …` in `dna check`, the same words on the identity line in `dna doctor` (`warn`, never `ok`; the advice is to list the source by a path inside the project, or to take the entry out if its commits need not mark the identity stale — dna then no longer reads its tokens either; no setting accepts the line, which stays while the entry does — or, for an entry dna cannot read, to write it as a string file or glob relative to the project root), and `stalenessNotCounted: [{ pattern, reason }]` in `dna_check` and `--json`/`dna_doctor` (a case entry also carries `write`, its spelling on disk, and an include entry `key: "includePaths"`); a user's `GIT_LITERAL_PATHSPECS` (or `GIT_GLOB_`/`GIT_NOGLOB_`/`GIT_ICASE_PATHSPECS`) does not change what is counted; `dna check`, `dna doctor` and `dna_doctor` give the same count (a rename counts when either of its paths is in scope; a merge counts only when a file in scope differs from all its parents — a conflict resolution, or an edit made in the merge — and a merge that only brings in a branch's commits counts nothing, those commits being counted themselves; if git does not answer within its time limit, prints more than its output limit or fails (a repository git refuses to read, a corrupt object, git missing beside a `.git`), the count is not made and says so, with git's reason: `⚠ identity staleness not checked — …` in `dna check` (`stalenessNotChecked` in `dna_check`, with `stalenessNotCheckedFix`, the fix `dna doctor` gives), an `unknown` identity line in `dna doctor`, never `✓`; for a failure the line also says what to fix — for a repository another user owns, git's `git config --global --add safe.directory '<dir>'` — while no repository at all, or one with no commit yet, still gets no staleness line — a branch ref git cannot read is not "no commit yet": it is not checked, with the fix); a ds-lint config that cannot be read leaves the line `unknown`, staleness not checked — and a depth-1 clone, where that commit cannot be told apart from the clone boundary, gets no staleness count at all, while a deeper shallow clone counts only the commits after its boundary, so its line says `at least N commit(s)` and `at least N day(s)`, names the shallow clone, and `dna_check`'s `staleness` carries `historyTruncated: true` — unless the clone holds the identity's commit and every commit after it, when the count is exact and printed as in a full clone) and duplicate keys (a key written twice in one block of `identity.yaml` → `warn`, naming each key with its line numbers and values and which one is in effect — the first; `--json`/`dna_doctor` carry them as `duplicateKeys`) and text the identity parser does not read (a line under no block it reads, a field it does not carry, text after an entry's closing brace … → `warn`, each with its line number and text, the first 8 then `… and N more`; `unreadText` in `--json`/`dna_doctor`), (2) `.dna/identity.yaml` tracked in git (not ignored), (3) agent-instruction block present in `CLAUDE.md`/`AGENTS.md`, (4) pre-commit hook present, dna-marked, and whether its body matches what `dna hook install` currently ships (outdated body → `warn`, names `dna hook install`, no `--force` needed to replace dna's own hook; a `.git/hooks/pre-commit` that is a symlink to a file outside the project or one git ignores is named with its target, and the fix is to replace the link, never `--force`) — in the hooks directory git runs: with `core.hooksPath` set the line names that directory and says a `.git/hooks/pre-commit` is not run (naming a dna hook left there), is `missing` until dna's line or block is in the pre-commit file git runs and `ok` naming that file once it is, and is `warn` when the line is there but would not run (the file is not executable, has Windows line endings, is not a shell script, or a column-0 line before it may end the script) or the block is outdated; an empty or unusable `core.hooksPath` is `missing` — `git runs no hooks` (see [The pre-commit hook and `core.hooksPath`](#the-pre-commit-hook-and-corehookspath)); git that cannot be asked → `unknown`, (5) `dna mcp` registered in a project-level `.mcp.json` (per-user client configs report "unknown — not checked", never guessed), (6) a CI step invoking `dna check` — a heuristic scan of `.github/workflows/*.yml`, `.gitlab-ci.yml`, `pipelines/*.yml`, each folder in path order, so with several files that run it the line names the first in that order on every machine; "not detected" is not "absent" (an indirect invocation, e.g. via an npm script, isn't seen), (7) which `dna` would actually run — `./node_modules/.bin/dna` against every other dna a developer can run (#723): PATH without the directories npm, npx, pnpm, pnpm dlx, yarn, yarn berry, bun and bunx add for one run (each `node_modules/.bin`, `_npx`, `dlx`, `bunx-…`, `yarn--…`, `xfs-…`, `bun-node-…`, `node-gyp-bin`), so `npm run doctor` and `npx dna doctor` no longer compare the local copy with itself, and the global bin directory the package manager names in the environment (`npm_config_global_prefix` / `npm_config_prefix` / `NPM_CONFIG_PREFIX`, `PNPM_HOME`, `BUN_INSTALL`); each is named with its version (read from its `package.json`, through a pnpm or Windows shim read as text — nothing found is ever run, and every path is printed escaped), the first on PATH marked as what `dna` in a terminal runs, and `installs` in `--json` lists them (mismatch, or any one older than the local install → `warn`, with the update or remove command for the manager that installed it; a version that cannot be read → `unknown`, never "agree"; with no local install, a `dna` on `PATH` older than the dna running the check → `warn` too, naming both versions, saying the pre-commit hook falls back to the `PATH` one, and giving the fix — install dna in the project, or update the global; if the project's `package.json` declares `@calibrate-ds/dna`, the declared range is named as information; an equal or newer `PATH` dna stays `ok`; a `PATH` dna whose version cannot be read, or is not a plain `x.y.z`, is `unknown` and says it was not compared), then a `typescript` line: which copy reads JS/TS files — `typescript 5.6.3 (project)` (the project's own) or `(dna install)` (the TypeScript 5 dna brings, when the project has none or one without the compiler API dna reads, such as TypeScript 7; the line then names both versions) with its file, `ok`, nothing to fix; none usable while a JS/TS file is in scope (the scope `dna check` lints) → `missing`, with the same reason `dna check` and `dna start` print (with no JS/TS file in scope it is not needed: `ok`, `typescript not found; not needed: no JS/TS files in scope`) (`typescript: { version, origin, file, note? }` or `{ version: null, origin: null, reason }` in `--json`/`dna_doctor`), (8) the `rules` line — which ds-lint config it actually read (`--config`, same flag and same `loadConfig` `dna check --config` uses; omitted reads the default `ds-lint.config.json`, missing default → "config: none found — built-in defaults"; a named `--config` path that doesn't exist → `missing`, not `unknown`, naming the path) plus which rules are active/off and why, and — **only when it applies** — (9) `theme-config`: a `tailwind.config.*` among your `tokenSources` that could not be loaded (`warn`, naming the file and the error; `--json`/`dna_doctor` carry `themeConfig: { file, reason, detail }`), and/or further ones that matched and were [not read](#more-than-one-theme-config) because dna reads one (`warn`, naming each; `themeConfigsNotRead: [{ file, reason: "config-not-read", detail }]`). The line is absent when the one config loads or there is none, so every other project's doctor output is unchanged. Doctor imports the config (its code runs, as under `dna check`) through the same loader `dna check` and `dna start` use, which [writes nothing](#how-a-theme-config-is-loaded), so the line says what `dna check` would. With no identity yet, the `warn` says a `dna start` would extract one without the config rather than talking about `identity.yaml`. (10) `tokenScopes` — a `token-scopes` line, present when the config sets [`tokenScopes`](#choosing-which-declaration-is-read-tokenscopes) or, without the key, when a custom property in the token sources is declared with more than one value: then `warn` with the count, the first 8 names, both values of each and the exact `"tokenScopes": { "prefer": [...] }` snippet that would record the other value plus `dna start --force` as the fix (`redefinedTokens` and `tokenScopesHint` in `--json`/`dna_doctor`); when the [dark-mode rule](#dark-mode-the-dark-value-is-never-the-default) decided a value the line names the variant (`darkModeVariant`), and an identity that still records the dark-mode values is named stale (`tokenScopesStale`). With the key: `ok` with each `prefer` entry and how many custom-property declarations it matches, `warn` naming each entry that matches none (`tokenScopesUnmatched`), each part of the key that is malformed (`tokenScopesProblems`) and each palette entry whose recorded value the key no longer chooses — the identity is older than the key, and `dna start --force` re-reads it (`tokenScopesStale`). (11) `unreviewed-values` — present only when the identity holds [unreviewed values](#unreviewed-identity-values): always `warn`, one row per value — under the reason it is unreviewed, most used first — with where it is used now, the count `dna start` recorded when that differs, and the `dna allow` command that keeps it (`unreviewedValues` in `--json`/`dna_doctor`). (11a) `review-notes` — present only when the `# … REVIEW` notes in `identity.yaml` disagree with the rule that list follows (an identity written by an older dna keeps its notes until `dna start --force`): `warn`, with the count, the entries that carry REVIEW the rule would not give and those that lack the REVIEW it would give (the first 8 names of each), and `dna start --force` as the fix; they are the entries on which `--force` reports a REVIEW change (`REVIEW note added` / `removed`, or `REVIEW → decided`; entries of another `from` in the spacingObserved and fontSizeObserved blocks are not compared), and after it the line is gone (`reviewNotesStale: { total, extra, missing }` in `--json`/`dna_doctor`; `dna check` is unchanged). (11b) `decisions` — present only when a recorded decision [drifted](#decisions-that-drifted): always `warn`, one row per decision under its kind — a stale or inert `ghost-tokens` allow, an allow with no decision in the ledger, an ignore that suppresses nothing, an ignore naming an old rule (learned engine), an ignore with no reason, a ledger entry whose ignore is gone — each with its file:line, config key or ledger line, and its fix (`decisions` in `--json`/`dna_doctor`). (12) `identity-health` — present only when the recorded identity has a [health note](#identity-health) or the config sets `identityHealth`: `warn` with each note (type scale shape, small text, alpha clusters) and the id that acknowledges it, `ok` when every note is acknowledged with a reason (`identityHealth` in `--json`/`dna_doctor`). (13) `unscanned-styles` — present only when a [style-bearing file is neither checked nor a source for the identity](#style-bearing-files-dna-does-not-scan) or the config sets `unscannedStyles`: `warn` with one row per file — or per directory, for files of a type dna reads — saying what was counted, under the reason it is not checked, `ok` when every one is acknowledged with a reason (`unscannedStyles` in `--json`/`dna_doctor`). (14) `scan-paths` — present only when an `includePaths` or `excludePaths` entry [cannot work](#which-files-dna-reads-includepaths-excludepaths-tokensources): always `warn`, naming each entry that is ignored (empty, or not a string), each that is outside the project, each include entry under an exclude entry, an exclude entry that is the project root, each that does not exist (an entry holding a glob character is told that entries are not patterns) and each include entry inside `node_modules`, and also present when a `tokenSources` entry is one dna cannot read — not a string, a NUL character, an unclosed `[`, an absolute path — each named once (`tokenSources 42 is not a string — not read`, `tokenSources "styles/[ab.css" is not a pattern dna reads (unclosed "[") — not read`, `tokenSources "/styles/*.css" is not a pattern dna reads (an absolute path) — not read; patterns are relative to the project root: write it as "styles/*.css"`), and when an `includePaths`, `excludePaths` or `tokenSources` entry matches only because the file system ignores case (macOS), named with its spelling on disk (`tokenSources "Styles/tokens.css" matches styles/tokens.css only because this file system ignores case — git does not, so a commit to it does not mark the identity stale; write it as "styles/tokens.css"`), and when a `tokenSources` entry the config lists matches no file (`tokenSources "styles/tokns.css" matches no file — no token is read through it`; not the built-in entries) (`scanPathProblems` in `--json`/`dna_doctor`). (15) `contrast` — present only when the identity has a [`pairs` block](#contrast-pairs): `warn` while a pair is below its WCAG threshold, is not checked or the block is malformed, `ok` when every pair passes (`contrast` in `--json`/`dna_doctor`). (16) `inventory-dirs` — present only when an `inventory.dirs` entry reads nothing: always `warn`, naming each entry that does not exist, is not a directory or is not a path (`inventoryDirProblems` in `--json`/`dna_doctor`). (17) `token-sources` — present only when a `.json`/`.tokens` file is among the `tokenSources` or the config sets `tokenAxes`: `ok` with the [design token files](#design-token-files-dtcg-as-token-sources) read and their tokens per axis, `warn` naming each token file not read (`not-dtcg`, `parse-error`, `unreadable`), how many tokens were not recorded by reason, and each `tokenAxes` entry that does nothing (`tokenSources` in `--json`/`dna_doctor`). (18) `provenance-seed` — present only when the configured [`provenanceSeed`](#provenanceseed--importing-prior-authorship) cannot be used: `warn` when the file does not exist (no seed rule is applied; `dna start` goes on and says so), `missing` when it is a directory, cannot be read, runs through a file, or the key holds no path (`dna start` and `dna allow` stop on it and write nothing); the line names the path as configured (`provenanceSeed: { path, problem: "missing" | "not-a-file" | "unreadable" | "blocked" | "not-a-path", detail? }` in `--json`/`dna_doctor`). A project with no `provenanceSeed` key, or one whose seed file reads, has no such line. When `ds-lint.config.json` is a directory at the default path (no `--config`), the `rules` line says so without mentioning `--config`. Read-only, advisory: never fixes anything, never writes, exit 0 always. No git repo → lines 2 and 4 report "unknown — not a git repository" rather than a guessed state. Run below the top of a repository, they report `unknown` naming the top (`<dir> is inside the git repository at <top>, not at its top — run dna from <top>`); for a dna project of its own there (a package of a monorepo), line 4 checks that package's own marked block in the pre-commit file git runs at the top (`ok`, `warn` when outdated or git would not run it, `missing` with `dna hook install --force` run in the package as the fix), while line 2 and the identity's staleness are asked of git from the package, as at the top. A git that does not answer is named as such — never "not a git repository". Exposed as the `dna_doctor` MCP tool with the same structure, plus an optional `config` input mirroring this `--config`. |

### `dna init` in detail

The [Quick start](#quick-start) in full. Install dna in the project first, with `npm i -D @calibrate-ds/dna` (`pnpm add -D`, `yarn add -D` or `bun add -d` work the same). `npx @calibrate-ds/dna init` without the install sets up the identity, the agent block and `.mcp.json`, but the hook then has no dna to run, so `init` says `needs you: npm i -D @calibrate-ds/dna` for it.

`dna init` sets dna up in one command. It runs, in order, the steps you could run one by one:

1. **Identity** — `dna start`: extracts `.dna/identity.yaml` when there is none, with its usual questions about files outside `.dna/` (the starter `ds-lint.config.json`, the `.gitignore` lines); `--yes` (or `-y`) makes those changes without asking. An identity that exists is kept — `init` never runs `dna start --force` — and when it is out of date, the line `dna check` prints for that is printed; the changes `dna start` proposes for it (the starter config while there is no config file, the `.gitignore` lines) are asked about, or made with `--yes`, as on a first run. With no terminal (an agent, CI) and no `--yes`, this step changes nothing outside `.dna/` and is `needs you: dna init --yes`; steps 2 to 4 do write (see below). It is also `needs you` when no file is in scope for `dna check` (with no config file, dna's built-in `includePaths: [src]` reads nothing in a Next app or at a monorepo's top).
2. **Pre-commit hook** — `dna hook install` (`--strict` passes through). A pre-commit file dna did not write is never replaced: under `core.hooksPath` (husky and the like) dna's marked block is appended and what is in the file is kept (asked in a terminal, made with `--yes`), except in a file git ignores (husky 9's generated `.husky/_`) or one outside the project, where the step prints the line to add to the hook script the tool runs (`.husky/pre-commit`); in git's own `.git/hooks` a hook that is not dna's (a plain hook, lefthook's) is left alone, and the step prints the exact line to add. Not in a git repository, the step is `needs you: git init`. The hook runs `./node_modules/.bin/dna` (in a monorepo package, also the one of each directory above it, up to the top, where a workspace installs it) or a `dna` on `PATH`; when it would find neither on the next commit (`init` run through npx, pnpm dlx, yarn dlx or bun x, which install dna nowhere; dna not installed in the package or the workspace), the step is `needs you: <the install command for the project's package manager>`, e.g. `needs you: npm i -D @calibrate-ds/dna`. Under Yarn Plug'n'Play there is no `node_modules/.bin`, so the step is `needs you: yarn config set nodeLinker node-modules && yarn install` (or install dna globally).
3. **Agent instructions** — `dna agent-block`: the dna block in `CLAUDE.md` / `AGENTS.md`. Its commands are written as they run in the project: `npx --no @calibrate-ds/dna …` when dna is installed there (or `init` ran through npx and the like, or the project's `package.json` lists it), `yarn dna …` under Yarn Plug'n'Play, `dna …` for a global install.
4. **MCP server** — a `"dna"` entry under `"mcpServers"` in the project's `.mcp.json`, only when no server there already runs `dna mcp`. An existing file is edited in place, its other servers, keys and formatting kept; a file that does not parse (or whose `"mcpServers"` is not an object) is never rewritten — the snippet is printed instead. The command written is `npx --no @calibrate-ds/dna mcp` when dna is installed in the project, `yarn dna mcp` under Yarn Plug'n'Play, `dna mcp` for a global install, and `npx -y @calibrate-ds/dna@<this dna's exact version> mcp` when `init` ran from npx, pnpm dlx, yarn dlx or bun x. An entry that runs `dna mcp` with no `dna` on `PATH` (a client would fail with ENOENT) is `needs you`, with the entry to put in its place. An MCP client starts the command with no terminal, so npx would install whatever the name resolves to without asking: the full package name keeps a fresh clone (before `npm install`) from fetching the unrelated npm package `dna`, `--no` makes npx run only the project's own install (or fail, fetching nothing), and the exact version keeps an npx entry from pulling a newer `latest` on every client start. User-level and editor-wide configs are never touched.

**With no terminal and no `--yes`, steps 2 to 4 still write, without asking.** `dna init --dry-run` shows the plan first and writes nothing. They write:

- **the git hooks**: `.git/hooks/pre-commit` and `.git/hooks/pre-merge-commit`, when there is no `pre-commit` there or it is an older one of dna's. A hook dna did not write is left as it is, and under `core.hooksPath` or in a monorepo package the hook step writes only with `--yes` or on a yes in a terminal;
- **the dna block** in `CLAUDE.md` / `AGENTS.md` (`CLAUDE.md` is created when neither exists);
- **the `"dna"` entry in `.mcp.json`** (created when there is none).

When that leaves `dna check` with no file to check (no config, and no `src/` with a file dna reads: a Next.js or Remix `app/`, a monorepo's `apps/` and `packages/`), `dna init` and `dna start` end with the `includePaths` they found and, as the last line, the command that writes the config: `npx --no @calibrate-ds/dna init --yes` or `… start --yes`.

Then one line per step — `done`, `already set` or `needs you: <command>` — and the files to commit. A step is `done` only when it works on the next commit: `init` checks, after writing, that the hook finds a dna to run, that a file is in scope, and that `dna mcp` can start. A second `dna init` changes no byte and says `already set` for each step. `--dry-run` prints the plan and writes nothing; `--json` prints the summary as one JSON document on stdout (`{ "schema": 1, "dryRun", "steps": [{ "id", "status", "detail", "command"? }], "commit", "exitCode" }`; the other lines go to stderr, and nothing is asked). `--no-exec-config` and `--config` pass through. Every write stays inside the project, through the same link refusals `dna agent-block` and `dna hook install` apply; nothing goes to the network. Exit 0 when every step is done, already set or needs you; exit 1 when a step was refused (a link out of the project, for example) or failed.

### Where an allowed value is legal (`in`)

A one-off exception is the common case — one banner colour, one designer spec — so `dna allow` records **where** the value is legal, and nowhere else:

```yaml
palette:
  banner-orange: { value: "#ff5a1f", from: "dna allow", at: 2026-12-02, reason: "approved banner", in: "src/components/Banner.tsx" }
```

- **Default: the files of the change that use it.** With neither flag, `dna allow` reads the project as `dna check` does and finds the files that use the value now — a use on a line a ds-lint-ignore covers does not count (the ignore already settles it; such a file is named as not included). In a git repository it then records the **staged** files among them; when none is staged, the **changed or untracked** ones; when no change uses the value, **every** file that does — and names those on a line of their own (`⚠ no staged or changed file uses it, so the default took every file that does — …`), so a wider scope than meant is seen at once. Outside git it records every file that uses it. When no file uses it, nothing is written and the two flags are named.
- **`--in <file or folder>`** (repeat it, or separate paths with commas): those paths. A folder is written with a trailing `/` and covers every file under it. Each path must stay inside the project (a link leading out is refused); it may name a file not written yet (allowed before the code that uses it — the output says so), and is stored relative to the project root, with `/`.
- **`--everywhere`**: every file, written as `in: "*"` so the choice is on the line.
- In any other file the value is a finding as before, and the finding says where it is allowed: `… (allowed only in src/components/Banner.tsx (palette.banner-orange); to allow it here as well, add --in src/pages/Footer.tsx to the dna allow command)` (`allowedIn` in `--json`).
- Running `dna allow` again for a value an entry already holds writes nothing when the entry's `in` covers the files asked for, and otherwise **widens** that entry's `in` in place (the union, or `*`); the ledger line records the widening.
- **Renames:** in a diff or the hook a file renamed in the change is covered through the path it had at the base, so a move that keeps the content does not start to block. `dna doctor` names an `in` path that no longer exists (the `allow-scope` line) so the entry can be updated.
- **Spacing:** a step allowed for some files is not added to `scales.spacingScale` (that array is every file's); its `scales.spacingScaleAdopted` entry carries the `in`.
- **A colour family** (`dna allow family`) is kept in the ds-lint config and is for every file; `--in` is refused there.
- **An allow never makes a value less legal.** When the entry `dna allow` takes is legal in every file — recorded from the code or declared (`dna allow color "#111" --as ink` on a declared `--ink`, `dna allow type 16` on a `step-16`), or adopted with no `in` / `in: "*"` — it stays legal in every file (`in: "*"`), said on one line: `palette.ink was legal in every file (recorded from the code), so it stays legal in every file (in: "*"): an allow never makes a value less legal. To limit it to some files, run this again with --in <file or folder>.` Only an explicit `--in` narrows such an entry, and the output says so with the files it leaves out: `⚠ this tightens palette.ink: it was legal in every file, and is now legal only in <paths>. 3 other files using it will now be findings: …`. When another entry recorded from the code still holds the value, the output says the value stays legal everywhere through it.
- **Entries with no `in`** — every allow written before 0.2.43, and hand entries — stay legal in every file, as they were: nothing tightens on upgrade. `dna doctor` lists the `dna allow` entries that have no `in`; add `in: "<paths>"` to one by hand to narrow it, or `in: "*"` to say it is meant for every file.
- `in` paths are data only: compared as text with the files dna scans, never passed to a shell or to git. A path that is absolute, holds `..`, a backslash or a control character covers no file and is named (`dna check` one ⚠ line, `dna doctor`).
- `dna start --force` keeps `in` verbatim, and does not record the value a second time for being used: that entry would have no `in`, and would make the value legal in every file. The run names each such value used outside its files, the entry that allows it, those files, and the `dna allow … --in` command that adds them. That is for a value that comes from usage alone. One that any definition in a token source holds (a custom property in any theme or media block, an SCSS or Less variable, a design token, a theme key) is recorded as before, and so is one the identity already held for every file, and any value when the theme config cannot be read or lists `presets` (dna does not read a preset, so it cannot tell); it is then legal wherever that entry makes it legal. A length counts by its name: `--spacing-7: 7px` declares a spacing step, while `--radius: 7px` or `--gutter: 7px`, whose name dna places on no axis, declares 7px on every axis. dna 0.2.45 and older did write that second entry. It is never removed for you: `dna doctor` names the pair (`allow-scope-pairs`, information only), and you delete the second entry by hand if the files in `in` are the ones you meant (`dna start --force` writes it again when a token source declares the value, when a token source or the theme config cannot be read, or when the config lists `presets`).
- `dna resolve` answers with project-wide tokens only: a value allowed in some files is not a token.
- **Learned engine:** a scoped allow is a declared value only in the files it covers; it adds no use to `.dna/usage.json`, so it cannot make the value a convention, or a frequently used near miss, anywhere else.
- **Mixed dna versions — pin one version for the whole team.** dna 0.2.42 and older read `in` as a field they do not carry (named as unread text, no crash):
  - every scoped entry — colour, type step, radius, font and spacing step alike — is legal in **every** file there (a spacing step through `scales.spacingScaleAdopted`, which those versions read as legal everywhere), so a value this dna flags outside its files passes on a teammate's older dna;
  - an older `dna start --force` drops every `in`, after which this dna reads those entries as every-file allows. `dna doctor` names such an entry by the `in` its decision ledger line still records (`lost the in the decision ledger records`); put it back by hand.

A `ds-lint-ignore` is a one-line exception too, and never adds to the identity: a value whose every use sits on a line an ignore covers is not recorded by `dna start` (it is named as an `ignored-only-usage` skip, with the `dna allow` command that keeps it for the files that use it).

### Exit codes

`dna check` exits with one of three codes (`core/exit-contract.mjs`). `dna check --json`'s `exitCode` and the MCP `dna_check` tool's `exitCode` are the same code for the same inputs.

| Exit | Meaning | Examples |
| --- | --- | --- |
| `0` | Checked and clean: no error-level finding (warnings allowed). Also a diff that found nothing to check in what changed, and a run in which some steps checked while others had nothing to check. | `✓ ds-lint clean — 3 file(s), 41 declaration(s) — audit (whole repo) — examined 3 · skipped 0`; a commit that changes only `README.md`; a commit that changes only a `.vue`, `.mdx` or `.html` file, a `.css` that does not parse, or a `.tsx` with no TypeScript (each named on a `⚠` line); `--only=render` in a diff with no render code changed; `--only=lint,cn` with no `cn.module` (cn is named on an `ℹ` line). |
| `1` | An error-level finding, or a real failure. | A finding at `error`; a config that cannot be read; a bad flag or `--only` value; a render or figma module `--only` asks for that is not installed; a log or ledger write that failed; `--fix` with changes not written; a malformed Figma dump. |
| `2` | dna was expected to read something and could not: no step of the run checked anything, and a step that had to check something checked nothing. | `--audit` where lint examined 0 files or 0 declarations (a JS/TS-only project with no TypeScript; a stylesheet with no declaration; a Vue project, whose `.vue` files no reader reads). A diff (no `--audit`) is never 2 for what changed. A run in which every step `--only` names checked nothing: `--only=render` with no `check-rendered.config.json`, or a render run that verified 0 elements; `--only=manifest` with no manifest config; `--only=cn` with no `cn.module`, or with a `cn.module` whose file is missing. |

When several steps run, the codes combine by precedence: **1 outranks 2, and 2 outranks 0**, and 2 is decided for the run as a whole: it is given only when **no** step checked anything. An error finding beside a step that checked nothing exits 1. A step that checked something beside one that checked nothing exits by the first; the second is named on a closing `ℹ` line. A step that `--only` did not name (cn, render or manifest in a plain `dna check`) is never named and never makes a run exit 2: when it is not configured, it prints its own `nothing to check (…)` line, as before.

A `var()` reference counts as a checked declaration: a stylesheet that only uses tokens is clean, never "nothing to check".

A run that exits 2 ends with one line saying which step checked nothing and why:

```
✗ dna check — nothing was checked: lint checked 0 declarations (examined 1 · skipped 0) — exit 2 (pass --allow-empty to exit 0 when nothing is checked)
```

A run in which something was not checked but the exit code is not 2 ends with an `ℹ` line instead:

```
ℹ dna check — lint: no changed file holds anything dna reads; cn was asked for with --only and checked nothing (cn-not-configured) — this does not change the exit code
```

A diff whose changed files dna is meant to read were none of them examined names each one, grouped by why, and keeps the exit code:

```
⚠ 3 changed file(s) not checked: app/A.vue, app/B.mdx (no reader for .vue/.mdx) · app/bad.css (parse error) — the exit code is unchanged
```

- **`--allow-empty`** turns 2 into 0, which is the behaviour before 0.2.31. The line is still printed, as `ℹ … — exit 0 (--allow-empty)`. The MCP `dna_check` tool takes it as the `allowEmpty` input. `--json` and `dna_check` list what was not checked in `nothingChecked` (`[{ step, reason, requested, examined?, skipped?, unexamined? }]`; lint's reason is `no-files-examined`, `no-declarations`, `nothing-changed` or `changed-files-unexamined`, the last with `unexamined: [{ file, reason }]`; render's `no-changes`), with or without the flag.
- **The pre-commit hook never blocks a commit for "nothing checked".** It runs a diff, and a diff is never exit 2 for what changed, whichever hook runs it, a hook written by 0.2.30 or earlier included, and with no `cn.module`. A commit that changes only files dna does not read passes with an `ℹ` line; one that changes files dna is meant to read and cannot (a `.vue`, `.mdx` or `.html` file, a `.css` that does not parse, a `.tsx` with no TypeScript) passes with the `⚠` line naming them. Findings still block: a commit with an error finding fails as before. A hook run (`DNA_HOOK=1`, which `dna hook install` writes since this version) also behaves as if `--allow-empty` were given. Rewriting an older hook with `dna hook install` (or `dna hook install --force` for a block in a hooks file) is still a good idea, for #499's fixes, but not needed for this.
- **No identity yet is exit 0.** A first `dna check` before `dna start` prints the seed message (`No identity found — nothing to check. Run dna start …`) and exits 0, by design: it writes nothing and has nothing to compare against.
- **The other commands follow the same contract when they check nothing.** Each prints a closing `✗ dna <command> checked nothing — exit 2 …` line, and each takes `--allow-empty`:
  - `dna figma diff`: no manifest config, no screens, no fresh dump for a screen, or no screen with both dumps. A malformed dump stays 1.
  - `dna shapes`: no `shapes.dump`, or the dump is missing. `dna shapes --json` then prints `{ "status": "skipped", "reason": "no-dump-configured" | "dump-not-found", "message", "exitCode" }`.
  - `dna similar` and `dna inventory`: no TypeScript, or no `inventory.dirs`. `dna inventory --json` then prints one JSON document, `{ "status": "no-op", "reason": "no-inventory-dirs" | "typescript-unavailable", "count": 0, "components": [], "skipped": null, "message" }` (the same keys as its normal output), and the closing line goes to stderr.
- **`dna allow family` with no terminal exits 1.** Without `--yes`, and with no terminal to ask in, it changes nothing, prints the change and the command that applies it, and exits 1.

Every lint summary line carries the coverage counts, `examined N · skipped K`, also when nothing was skipped (`examined N` counts the files that `includePaths` matched and a reader read, in every mode). The `nothing to check (…)` line, the clean line and the findings headline all carry them.

### `similar` config

`dna similar` is tuned with a `similar` config namespace (`core/similar.mjs` L43-46,
274, 318):

```json
"similar": { "threshold": 0.8, "minEvidence": 8, "exclude": [], "enabled": true, "minCoverage": 0, "block": false }
```

- **`block`** (default `false` — #662) — `true` makes a rebuild match (at or above
  `threshold`) an error: `dna similar` and the hook (`DNA_HOOK_SIMILAR=1 dna check --only=lint,cn`)
  exit 1, the headline starts `✗` and says how many block. In a diff (the hook, `--base`)
  a rebuild the file already had before the change stays a warning (`(already in this file
  before the change — a warning, not blocking)` under its line): the file at the base had
  as many rebuilds of that component, or, for a library component that duplicates another,
  the base already declared it. A file new in the change blocks. `--audit` blocks on every
  rebuild. Clone clusters never block. Anything but `true`/`false` is a named config warning
  and the default is used.

- **`threshold`** (default `0.8`) — the minimum containment score (how much of a
  candidate subtree a library component's feature bag explains) for a rebuild match.
- **`minEvidence`** (default `8`) — the minimum feature-bag size a subtree/component
  needs to be compared by containment; tiny bags match everything, so anything smaller is
  skipped by the containment rule and the clone pass. #662 — a second rule, **near-identical**,
  needs no `minEvidence`: the same root and a Jaccard similarity of the two feature SETS at or
  above `threshold`, with at least 5 distinct features on each side (`NEAR_MIN_FEATURES`) —
  a Tag that is Badge's span with Badge's classes, or one class fewer. Both rules print the
  same finding line; the result's `findings[].via` says which matched (`containment` or
  `near-identical`).
- **`exclude`** (default `[]`) — library component names too structurally generic to
  match on (e.g. a plain icon+text link that matches every icon+text row). Excluded
  from the rebuild pass, and a clone cluster that resembles an excluded component is
  treated as already backed, so it isn't clone-reported either.
- **`enabled`** (default `true`) — set `false` to turn the rule off without losing the
  rest of the config.
- **`minCoverage`** (default `0`, disabled — issue #216) — an ADDITIONAL, opt-in floor on
  top of the rebuild pass's existing, unconditional "size comparability" guard (a
  candidate must already be ≥50% of the matched component's feature-bag size before its
  score is even computed — unaffected by this knob). Coverage = the candidate subtree's
  feature-bag size ÷ the matched library component's feature-bag size (smaller ÷ larger,
  the same multiset sizes the built-in 50% guard already compares). A rebuild match is
  reported only when this coverage is **≥ `minCoverage`**, in addition to `threshold` and
  the built-in guard — raise it above the default to require more of a component's shape
  to be present before flagging a small fragment as a rebuild (the case of a small subtree
  matching a large library component at 80%+ containment while only covering a modest
  fraction of its size). `minCoverage: 0` means "at least 0% coverage",
  which every match already satisfies, so the default changes nothing — output is
  byte-identical to before this knob existed. Values at or below `0.5` change nothing
  either way: the built-in size guard already excludes any candidate below 50% of the
  component's bag, so the useful range is `0.5` to `1`. A match dropped for coverage is never
  silently dropped: it's counted and printed once per run
  (`N match(es) below similar.minCoverage (<value>) — not reported; raise or lower the
  knob`), plus the dropped pairs (`file:line`, matched library component, coverage), and
  carried on the result object (`droppedForCoverage: { count, matches }`) and the
  `dna_similar` MCP payload. Only affects the REBUILD pass (pass 1) — the clone/all-pairs
  pass (pass 2) clusters candidate subtrees against each other, not against the library, so
  a per-component coverage floor has no meaning there and pass 2 is untouched by this knob.
  A value that isn't a number in `[0, 1]` is reported as a named config warning (`similar.
  minCoverage must be a number in [0, 1] — got …; ignored, using the default (0,
  disabled)`) and the knob is ignored — never an invented fallback.

Since #163, JSX behind a conditional (`&&`/`||`/`??`, both ternary branches) counts as a
structural child like any other, so a component built mostly from conditional sections
is no longer scored as small/generic on that basis alone — an `exclude` entry added to
work around that specific false-positive class may now be redundant; worth rechecking
before carrying it forward.

### The component library: what `dna inventory` and `dna similar` read

`"inventory": { "dirs": [...] }` in the ds-lint config names the folders that hold your
components. `dna inventory` lists what they export and `dna similar` matches against it,
and both read them through **one** definition (`core/library.mjs`), so they cannot
disagree about which files or which components count:

- **Files.** Every `.js`/`.jsx`/`.ts`/`.tsx` file under each entry, up to 3 folders down
  (`src/components/Button/Button.tsx` is one folder down), skipping hidden folders,
  `node_modules`, `dist` and `build`. Each folder is read in path order (the entries in
  the order `dirs` lists them), so which of two same-named components is listed first,
  the order of the `⚠ skipped:` lines and the spelling of a file reached through a link
  are the same on every machine. A file reached by two entries is read once, and one
  within 3 folders of any entry is read. A file more than 3 folders down from every entry
  is not read and is named: `⚠ skipped: <file> — more than 3 folders below
  inventory.dirs entry "<dir>" — not read` (`too-deep`; an entry such as `["src"]` on a
  deep app prints one such line per file). A symbolic link to a folder is followed; one
  that leads back into a folder being read (`symlink-cycle`) or to nothing
  (`broken-symlink`) is named. Each file is parsed in the grammar of its extension
  (`.ts` as TypeScript, `.tsx` as TSX, `.js`/`.jsx` as JavaScript with JSX), so
  `<T>(x: T) => x` in a `.ts` file is not a parse error. `dna check` and `dna similar`
  pick the grammar per extension the same way (`.ts`, `.mts` and `.cts` as TypeScript, so
  JSX in a `.ts` file is a parse error there too).
- **Entries.** Every exported binding whose name starts with a capital letter is either
  listed or named as skipped. Each listed entry has a `kind`:
  - `component` — a function declaration, an arrow or function expression, a call
    (`forwardRef(...)`, `memo(...)`, `styled(...)`), a class with a `render` method, and
    the `export default X` / `export { X }` / `export { X as Y }` forms of one of those
    declared in the same file.
  - `re-export` — the value is another module's: `export const Card = LibCard` (an
    import), `export const Text = Lib.Text`, `export { Badge as Pill } from 'some-ui-lib'`.
    The entry carries `source` (the module specifier, or the expression as written when it
    is not an import) and `sourceName` (the name inside that module). Nothing is read from
    the package: no props are guessed for a re-export. The text inventory shows it in the
    props column: `Pill (re-export of Badge from some-ui-lib)`.
- **Barrels.** A relative re-export (`export { Button } from './Button'`,
  `export { default as Button } from './Button'`) and a relative `export * from './x'` are
  followed to the library file they point at, so an `index.ts` barrel never lists a second
  `Button`: the component is listed where it is written, and `--json` names the barrels
  in `alsoExportedFrom`. A renamed one (`export { Button as Primary } from './Button'`) is
  a `re-export` entry with `resolvesTo` the component's file; a re-export of that
  re-export (`export { Primary } from './buttons'`) is named on it in `alsoExportedFrom`,
  not listed again. A relative re-export whose file is not read says why, in `target`:
  `"outside"` (the file exists outside `inventory.dirs`; `targetPath` names it),
  `"missing"` (no such file) or `"not-read"` (the file is in the skip report) — and in the
  text inventory: `Primary (re-export of Button from ../lib/Button — lib/Button.tsx,
  outside inventory.dirs; not read)`. A chain of `export *` that leads back to itself is
  followed once and named (`star-export-cycle`).
- **Not components** (#3). A capitalised value made by a call that never returns a component is
  not listed and never matched by `dna similar`: everything built with `zod`, `yup`, `valibot`,
  `arktype` or `superstruct` (`z.object({…}).strict()`, and `Base.extend({…})` of a schema in the
  same file), and a call of `createContext`, `createStore`, `cva`, `tv` or `createTheme` imported from
  a package known for it (`react`, `zustand`, `redux`, `class-variance-authority`, `tailwind-variants`,
  `@mui/material`, …; the list is `NON_COMPONENT_CALLS` in `core/library.mjs`). The same name from
  anywhere else, such as your own `createTheme('Body', 'p')`, is still listed as a component, and so
  is a schema built from one imported from another file of yours. Each has the reason
  `not-a-component` in `skipped.files` in `--json`. The text inventory names them on one `ℹ` line,
  the first five and a count of the rest.
- **Named, not listed** (in the skip report, `skipped.files` in `--json`, each with the
  export's `name`): `unrecognised-export` — exported and capitalised, but not a shape
  above (an object, a number, an enum, a tagged template such as ``styled.div`…` ``, a
  class with no `render`, a default export with no name — `export default Lib.Button`,
  an object, a call —, each capitalised name of `export const { A, B } = obj`, a name
  exported but not declared or imported in the file, a relative re-export of a name the
  file does not export), with the node kind; `unexpanded-star-export` — `export * from
  'some-ui-lib'` (a package's whole export list is not read; name its components with
  `export { … } from` to list them), or a relative `export *` with no library file to
  follow (outside `inventory.dirs`, or no such file); `parse-error` as before. Types
  (`interface`, `type`, `export type { … }`) are not value bindings and are not counted.
  A type re-exported from a **package** without the `type` keyword cannot be told from a
  value and is listed as a `re-export`.
- **Dirs that read nothing.** An `inventory.dirs` entry that does not exist, is not a
  directory, or is not a path is named by `dna inventory`, `dna similar` and `dna doctor`:
  `⚠ inventory.dirs entry "src/compnents" does not exist — nothing is read from it`
  (`missingDirs: [{ dir, problem }]` in `--json`, `dna_inventory` and `dna_similar`;
  the `inventory-dirs` doctor line). `dna check` does not read the inventory, so it does
  not repeat these.

`dna similar` fingerprints every `component` entry with a JSX body: a function's body, the
function a call wraps (`forwardRef(fn)`, `memo(forwardRef(fn))`), or a class's `render`.
A `re-export` has no body to fingerprint, so a hand-rebuild of it cannot be detected;
`dna similar` says so once per run — `ℹ 2 inventory component(s) are re-exports with no
local shape — a hand-rebuild of these cannot be detected: Card, Pill`
(`reexportsWithoutShape: { count, names }` on the result and in `dna_similar`). A
`re-export` that `resolvesTo` a local component is matched through that component.

#662 — the shape of a component is what it renders: the JSX its own `return`s give (a nested
function's are that function's), the largest element among them, so an early `if (!rows.length)
return <>{empty}</>` (a Table) or `if (src) return <img …/>` (an Avatar) no longer becomes the
shape or drops the component. A component nothing can match is named once per run, with why:
`ℹ 5 of 7 library component(s) can be matched; a rebuild of these cannot be detected: BellIcon
(made by calling base(…), which dna does not follow), PageActions (renders no JSX dna can see)`
(`unmatchedComponents: { count, components: [{ name, path, reason, detail }] }` on the result;
reasons `no-function-body`, `no-jsx`, `too-few-features`).

### Rebuilds in the hook and merge commits

`dna hook install` writes a hook whose check is `DNA_HOOK=1 DNA_HOOK_SIMILAR=1 dna check
--only=lint,cn` (#662): the variable asks for the `similar` step as well. The `similar` step reads the staged change, as lint does: each changed `.jsx`/`.tsx` screen is scored
against the library, and each changed library file's components are compared whole with the rest
of the library by the near-identical rule (a new `Tag` beside `Badge`). A vendored copy (a file in a
`components.json` ui directory or `vendored.dirs`, or a copy of the bundled shadcn registry's
component of its name) is never compared: shadcn's `DialogHeader` and `AlertDialogHeader` are the
same div by design, so adding one never blocks; the skip is named on one `ℹ N vendored library
component(s) not compared …` line. #690 — vendoring covers the copies a project already has, not
additions: in a diff, a file in a vendored directory that the base does not have is compared like
any library file, unless it is a copy of the registry component of its name (`npx shadcn add`
stays quiet). Each one is named: `ℹ 1 file(s) in a vendored directory compared as the project's
own code … src/components/ui/status-chip.tsx (new in this change)` (`vendoredNew` on the result). A
base that cannot be read judges such a file as the project's code too; `--audit` has no base, and
the directory decides. A change whose changed JSX files are all library files says how many there
were (`similar — 2 changed JSX file(s) vs HEAD, all in the library (inventory.dirs); …`), never "no
JSX files changed". A finding is a warning, the same line `dna similar` prints:

```
⚠ similar — 1 subtree(s) look like a rebuild of an existing component (1 checked, 1 file(s), threshold 80%):
  src/components/Tag.tsx:16  100% match to <Badge> (src/components/Badge.tsx); use it instead of rebuilding it
      (library component Tag is nearly identical to Badge: the same root element and almost the same classes)
```

With `similar.block: true` a new rebuild blocks the commit (see [`similar` config](#similar-config)).

#690 — three more things the duplicate check reads:

- **The look of a one-element component.** A component that renders ONE element with its children
  passed through (a Badge, a Chip, a Card shell) is matched by its classes, whatever the size of its
  feature bag: the classes its `className` holds and the ones it names in its own file (a
  `cva(…)`/`tv(…)` it calls: the first argument or `base` is its base, the variants are variants; a
  table of classes it looks up, `tones[tone]`; a string constant). An element is a copy when its
  base classes are explained by the component's base (80%, the `threshold`), sharing at least 4 of
  them, covering at least half of the component's base, with at least 2 of the shared ones visual
  (not layout: `flex flex-col gap-2 p-4` is every stack). A semantic root (`<button>`, `<a>`) is
  matched only by the same element. The line after the finding says `(the same look: …)`. A
  shadcn Badge was "1 feature(s), too few to compare" before, so a hand-built copy passed.
- **Shared visual evidence.** Every other match (containment, near-identical) also needs DOM on
  both sides and 3 classes in common with the component, 2 of them visual. A tree of components
  with no host element and no classed element (a provider tree, an email template's
  `<Html><Body>`) is not DOM; a styled-components or Mantine tree has no classes. On five public
  repositories most of the structure-only claims were false. A match the rule drops is never
  dropped in silence: `ℹ 12 structural match(es) not reported — no shared visual evidence …` names
  the first three with why, and `droppedNoEvidence: { count, matches: [{ file, line, name, path,
  why }] }` is on the result and in `dna_similar`.
- **Composition is never a rebuild (#722).** A component that renders another, directly or
  through a component that renders it (in the library or in its own file), is not reported as a
  rebuild of it, whichever of the two is checked, and neither is a screen's JSX that renders it.
  A match this drops is named: `ℹ 2 match(es) not reported — composition, not a rebuild (one
  renders the other): …` with the first three, and `droppedComposition: { count, matches: [{ file,
  line, component?, name, path, why }] }` (`component` when both are library components) is on
  the result and in `dna_similar`.
- **Exact copies, and pairs too thin to score (#752).** Two library components made of the same
  library components, with fewer than 5 features of their own (a `<div className="space-y-3">`
  around two `<FileDrop>`s), are a rebuild only when one is an exact copy of the other: the same
  file with only its own names changed. Every statement counts (types, statics, decorators, exports,
  imports); comments and formatting do not. The names a file declares at its top level may differ,
  one for one, and so may a `displayName` that is the component's name; an import must name the same
  thing from the same module: a relative path by the file it points at, anything else (a package, an
  alias) by its text, and only when both files have the same nearest `package.json`. A copy in
  another package of a monorepo is therefore reported only when all its imports are relative. Any
  other such pair (two `<FileDrop>`s with other labels, a `<DataTable columns={columns}>` whose
  `columns` are each file's own, two components in one file) is not reported and never blocks, and
  is named: `ℹ 1 pair(s) of library components not scored …` with the first three. `unscoredPairs: {
  count, pairs: [{ file, line, component, name, path }] }` is on the result and in `dna_similar`
  (there the first 50, with `truncated: true` when the list was cut), and the summary line gives the
  count. An exact copy of any size says so: `(library component ExtraUploadsCopy is an exact copy of
  ExtraUploads: the same file with only its own names changed)`.
- **Wrappers.** A component a change ADDS to the library whose whole render is one library
  component, with no JSX of its own, is reported as a wrapper: `⚠ similar — 1 new component(s) only
  wrap an existing one: … StatusPill renders only <Badge tone={…}> (…); use <Badge tone={…}>
  directly, or record why it exists: add "StatusPill" to similar.exclude` (a prop written as a
  literal is shown as written, `tone="bad"`). It is advisory and never blocks, `similar.block`
  included: a wrapper reuses the component, so nothing drifts from the system's look, and it may be
  on purpose (a priority-to-tone mapping); the cost is a second name for one thing.
  `wrapperFindings` on the result, `kind: "wrapper"` in `dna_similar`. `--audit` does not list the
  wrappers a project already has.

#691 — **duplicates made on two branches.** Two chats that each add a status component next to
Badge pass alone; the duplicate exists only once both are merged. On a merge, the library
components each side ADDED since the merge base are compared with each other and with the library
(the rules above), and the one to keep is named: the existing library component, else the one on
the branch merged into (it is there already).

```
⚠ similar — 1 duplicate(s) across the sides of this merge (components each side added since the merge base d305e9b):
  src/components/ui/status-chip.tsx:23  StatusChip (HEAD) and src/components/ui/state-badge.tsx:23  StateBadge (feature/b): both wrap <Badge> (src/components/ui/badge.tsx); keep <Badge>, the existing component, and use it in place of both, or record why one of them exists: add its name to similar.exclude
```

A pair is a duplicate when the two are nearly identical or have the same look, when both are copies
of the same existing component, or when both stand for one (both wrap it, or one wraps it and the
other copies it). `similar.block: true` makes a duplicate an error, as for a rebuild; two wrappers
never block; each line says how to record why both exist (`similar.exclude`), and a refused merge
says that `git commit` concludes it once the duplicate is removed or excluded. A pair one branch
already held before the merge (a commit cherry-picked onto the target, a stacked branch after a
squash merge: one side's commit has the other's component at the same path) is not this merge's: it
is named on the `ℹ merge:` line, not reported. A merge is: the pre-merge-commit hook (git names the branch it merges in the hook's
environment, before it writes `MERGE_HEAD`), the `git commit` that concludes a conflicted merge or a
`git merge --no-commit` (`MERGE_HEAD`), and a diff whose HEAD is a merge commit and whose base is not
HEAD (`dna similar --base HEAD^1`, CI on a pull request's merge commit), whose sides are its parents.
One `ℹ merge: library components each side added since <base> — HEAD 1, feature/b 1 — compared with
each other` line says what was compared. A vendored copy (a registry copy, or a file the vendored
folder had at the merge base) and a component listed in `similar.exclude` are not compared.
`mergeFindings` and `merge` on the result, `kind: "merge-duplicate"` in `dna_similar`.

`similar` runs in `dna check` when `--only` names it (`--only=lint,cn,similar`) or a hook run asks
for it; it is not part of a bare `dna check`, of `dna check --json` or of `dna_check`
(`--json --only=similar` is refused and says so). A hook written by 0.2.31 to 0.2.40 is dna's and
outdated: `dna doctor` says so, and `dna hook install` (the whole-file hook) or `dna hook install
--force` (a block or line) rewrites it.

No commit fails because of a version mismatch. The step is asked for with the variable, never with
`--only`, so a dna without it (an older pinned local install, a teammate's shared hooks directory,
an older branch checked out) ignores the variable and checks the commit with lint and cn as before.
This costs nothing per commit (no probe, no second process). When `dna hook install` can read that
the dna the hook will run (`./node_modules/.bin/dna`, else `dna` on PATH) has no similar step, it says
so in one line: `ℹ the dna this hook runs (./node_modules/.bin/dna, 0.2.39) has no similar step:
commits are checked by lint and cn until it is upgraded …`. dna reads that package's files and never
runs it; a wrapper script it cannot read says nothing.

A merge git commits itself (`git merge` with no conflict) runs the `pre-merge-commit` hook, never
`pre-commit`, so before 0.2.41 a merge commit was not checked. `dna hook install` now also writes
`pre-merge-commit` next to the pre-commit file git runs: it runs that pre-commit file, so the
merge's index is checked against HEAD like any other change (a conflicted merge is concluded with
`git commit`, which runs pre-commit itself). A `pre-merge-commit` dna did not write is kept byte for
byte and the line to add is printed (`"$(dirname "$0")/pre-commit" || exit 1`); none is written
next to a pre-commit file outside the project or through a link. With a directory of generated
stubs (husky's `.husky/_`) nothing is written there; the file the stub runs
(`.husky/pre-merge-commit`) and that line are named for you to create. A monorepo package's block
(`dna hook install` below the top) does not add one.

When `dna start` proposes a starter config, or `inventory.dirs` for an existing config
that has no `inventory` key (both written only on a yes or `--yes` — see [What `dna start`
asks before writing](#what-dna-start-asks-before-writing)), it looks for a folder named `component` or
`components`. When it finds none it says so in one line — ``inventory.dirs not set — no
folder named components/ found under src. Set "inventory": { "dirs": [...] } in
ds-lint.config.json to enable `dna inventory` / `dna similar`.`` — and writes no
`inventory` key (`inventoryDirsNotFound: { searched, configFile }` in
`dna_start_preview`). Folders are found by that name only; set `inventory.dirs` by hand
for any other layout (`src/ui`, `lib`, `packages/*/src`).

### `dna gen-manifest` and `manifest.config.json`

`dna gen-manifest [screen]` writes `<manifestDir>/<screen>.json` (default `manifests/`) for each screen in
`manifest.config.json`, from the committed frame dump `<cacheDir>/<screen>.figma.json`;
`dna check --only=manifest` then holds the built page to it. `dna figma diff` and `dna shapes` read the same file.

`manifestDir` must be inside the project (a link in it that leads out counts as outside, and the message names the real location), and a screen name is one file name (no `/`, `\` or NUL character): a `manifestDir` such as `../out`, or a screen named `a/b` or `..`, is one named error with exit 1 before anything is written. `cacheDir` is read, never written, and may be an absolute path (used as given).

```json
{ "screens": { "home": { "figma": "<file key>", "page": "src/pages/Home.tsx" } } }
```

A config that cannot be used is one named line, never a stack trace, and it says what did not run:

- **No `screens`:** `gen-manifest — nothing to generate (no screens configured)`, exit `0` (as `dna figma diff` says it for itself). With a screen named on the command line: `unknown screen 'home' (no screens configured in manifest.config.json)`, exit `1`. An empty `"screens": {}` still prints `0 manifest(s) generated.`.
- **`screens` that is not an object, or a screen that is not an object:** `✗ manifest.config.json — "screens" must be an object mapping each screen name to { "figma": …, "page": … } (got a list) — gen-manifest did not run; no manifest was written`, exit `1`, nothing written. `dna figma diff` makes the same check and says `figma diff did not run; nothing was compared`, exit `1`. (`check:manifest` does not read `screens`; it checks the manifests that exist.)
- **Not valid JSON, or not an object at the top level:** `✗ manifest.config.json is not valid JSON (line 1, column 18: Expected double-quoted property name) — gen-manifest did not run; no manifest was written`, exit `1`. The position and reason are worded exactly as for `ds-lint.config.json` (on every Node version); `dna check --only=manifest` says `✗ check:manifest — … — the manifest check did not run`, `dna figma diff` and `dna shapes` the same with their own name, all exit `1`. `dna_check` returns the step as `steps.manifest` `fail` with reason `config-invalid` and that text in `message`; the other steps still run and the server keeps answering.
- **A `manifests/<screen>.json` that cannot be checked:** not valid JSON, not an object, or valid JSON with no `page` (a path string) or `sections` that is not a list of strings. `dna check --only=manifest` prints one line naming the file and the reason, e.g. `✗ manifests/about.json is not valid JSON (line 1, column 19: …) — this screen was not checked; fix the file or re-run gen-manifest` or `✗ manifests/about.json: "page" is missing — this screen was not checked; add "page" to the screen in manifest.config.json and re-run gen-manifest`, and goes on to check the other screens. The headline reconciles what was found with what was checked — `✗ check:manifest — 1 screen(s) checked, 1 manifest(s) not read: 0 error(s), 0 warning(s) — …` — so an unread manifest is never counted as an error of a screen that was checked; the exit code is `1`. `dna_check` returns `steps.manifest` `fail` with reason `manifest-invalid`, the line(s) in `message`, and `checked`, `notRead`, `errors` and `warnings` with the same numbers; the lint, cn and render results are in the payload as usual. A `*.json` in the manifest folder that is not a file (a directory, a link to one or to nothing, a named pipe, a file that cannot be read) is named the same way (`✗ manifests/a.json is a directory, not a manifest — not checked`) and counted as not read. A manifest with no `screen` is checked under its file name, with a `⚠` line saying the key is missing; `dna_check` returns it as a warn finding, rule `manifest-no-screen`, `file` the manifest path, counted in `summary.warnings`.
- **`gen-manifest` for a screen with no `page`:** the manifest is still written and the exit code is unchanged, with one line naming it: `⚠ about: manifests/about.json written without a page — check:manifest cannot check it until you add "page" in manifest.config.json`.

### `dna figma diff` — structural change detector

`dna figma diff --fresh=<dir>` answers "what changed structurally in the frames since I
last looked?" without touching the network. It's **optional and advisory** — most useful
to a team still treating Figma as a source of truth. dna is code-first, so a frame change
is *information*, not automatically a code violation; this ships as a reporting command,
never a gate.

- **Baseline vs fresh.** The **baseline** is the committed dump `gen-manifest` already
  reads, `<cacheDir>/<screen>.figma.json` — the last frame state you accepted into git.
  The **fresh** dump is one you just produced (the identical extractor step
  `gen-manifest` uses, aimed at a scratch directory) and pass via `--fresh=<dir>`; per
  screen the fresh file is `<dir>/<screen>.figma.json`. One invocation diffs every
  configured screen; pass a screen name to diff just one.
- **Hermetic.** Pure local dump-vs-dump. dna never fetches a dump, reads no credentials,
  and has no network-capable import — same isolation guarantee as `dna check`.
- **Structural only.** Reports the `Sec-*` section delta (added / removed / reordered),
  reusing the exact prefix-filter + y-order + schema-validation path `gen-manifest` uses.
  A malformed baseline or fresh dump fails **loud** at validation (naming the file and
  the bad node), never a silent wrong or empty delta. Token-value and shape deltas are
  deliberately out of scope for now (future, separate axes).
- **Tri-state, middle never green.** `pass` (✓, both dumps present and structurally
  identical) · `no-op` (•, no baseline — or no fresh — dump to diff against, naming the
  reason) · `delta` (Δ, a real structural change). A no-op never renders as a green tick.
- **Exit convention.** Advisory: a real structural delta reports and exits `0` (like `dna
  similar`). Exit 1 is a hard error — a malformed dump (schema
  validation) or a missing `--fresh` argument — i.e. "couldn't compute a trustworthy
  answer", not "the frames changed." Exit 2 is a diff that compared nothing (see
  [Exit codes](#exit-codes)): no manifest config, no screens, no screen with both dumps, or
  a screen with a baseline and **no fresh dump** in the `--fresh` directory (`✗ figma diff —
  no fresh dump found for 'home' in <path>`); `--allow-empty` makes it 0. `--fresh` and `cacheDir` may be absolute paths (used as given; a relative one is read from the project root).

### `dna check --only=render` — rendered conformance

Renders the routes listed in `check-rendered.config.json` in headless Chrome (needs the
optional `puppeteer-core` peer and a system Chrome) and asserts that token classes /
`data-ds-size` roles actually compute to their token value in the DOM.

```json
{
  "scopePaths": ["src"],
  "rootSelector": "#root",
  "routes": [
    { "path": "/" },
    { "path": "/confirm", "waitFor": "[data-screen=confirm]" },
    { "path": "/settings", "minElements": 8 }
  ]
}
```

`scopePaths` lists the app source whose change starts a diff-mode run (the default; `--audit` never reads it). Without it the list is empty, and every such run says so once — `⚠ check:rendered — no "scopePaths" in check-rendered.config.json, read as an empty list: this run starts only when a token source or check-rendered.config.json changed vs HEAD (--audit does not read it).` — so only a changed token source or a changed render config starts the run (the line is in `steps.render.notices` for `dna_check`). `"scopePaths": []` is the same list and is not remarked on. An entry that is not a non-empty path string (a number, `null`, `""`) cannot name anything and is left out, and one `⚠` line (also in `notices`) names each by its index and value: `⚠ check:rendered — 1 "scopePaths" entry in check-rendered.config.json is not a non-empty path string and was ignored: [1] 3.` (ten are shown, the rest counted). A `scopePaths` that is present but not a list (a string, an object, `null`) fails the run by name before anything is probed: `✗ check:rendered — invalid "scopePaths" in check-rendered.config.json — it must be a list of paths or globs (got a string); the render check did not run.`, exit `1`, reason `invalid-scope-paths`.

A `check-rendered.config.json` that is not valid JSON (or whose top level is not an object) is one named line, exit `1`, no stack trace: `✗ check:rendered — check-rendered.config.json is not valid JSON (line 1, column 26: Expected double-quoted property name) — the render check did not run`, worded exactly as for `ds-lint.config.json`. `dna_check` reports `steps.render` as `fail` with reason `config-invalid` (or `invalid-scope-paths`) and the text in `message`; the other steps still run and the server keeps answering.

Every `routes` entry must be an object of this shape — a plain string, or an object
missing `path`/with `path` not starting with `/`, fails the whole run by name with
reason `invalid-routes` (naming each bad entry by index) before anything is probed,
spawned, or launched; an entry with an unrecognized key is only warned by name (one line per key, with how many routes carry it and which), never
failed.

- **Readiness, per route.** A route is inspected once its ready selector exists —
  `waitFor` if set, otherwise the fallback `rootSelector` (default `body`).
  - With an explicit `waitFor`, that selector *is* the "did it render" signal: no
    element-count floor applies, so a legitimately small screen (a confirmation card)
    is inspected normally.
  - Without `waitFor`, the fallback selector must also hold at least `minElements`
    descendant elements (default `21`), because the app shell can exist before the
    screen does. Set `minElements` per route to lower or raise that floor (`0` disables
    it). A `minElements` set alongside `waitFor` is honoured too; a value that isn't a
    non-negative integer fails that route rather than being silently defaulted.
- **Which browser, and what happens when there is none.** The browser is the first of
  these that exists: `PUPPETEER_EXECUTABLE_PATH`, `CHROME_PATH`, `chromePath` in
  `check-rendered.config.json`, then the usual macOS, Linux and Windows install paths.
  - *A configured path that does not exist is named.* One `⚠ check:rendered — browser path
    <path> (set in <where>) does not exist; using <browser> instead` (or `no other Chrome
    was found`) line per wrong `PUPPETEER_EXECUTABLE_PATH`, `CHROME_PATH` or `chromePath`,
    on every run that gets as far as looking for a browser (not the no-op runs that stop
    earlier: no `check-rendered.config.json`, no identity, or no render code changed in
    the default diff mode). A relative `chromePath` is read from the project root, not the
    working directory (the line shows it as written and as resolved); the two environment
    variables are read from the working directory. The warning never changes the exit code
    by itself, and the run goes on with the next candidate. `dna_check` carries the line in `steps.render.notices`.
  - *No browser, or no `puppeteer-core`, with `--only=render` named:* `✗ check:rendered —
    could not run: no Chrome found (looked in: …)` (or `… puppeteer-core is not
    installed`), exit 1, and `dna_check` reports `steps.render` as `fail` with reason
    `no-chrome` / `no-puppeteer-core` and a `message` saying where it looked. When lint
    ran too (e.g. `only: ["lint", "render"]`) the payload also has a
    `rendered-step-failed` finding; with `only: ["render"]` alone there is no `findings`
    key and `steps.render.message` carries the reason. A CI job `dna check --audit
    --only=render` therefore cannot pass on a runner with no browser (without `--audit`,
    a run where no render code changed stops earlier with `nothing to check (no render
    code changed …)`, as before).
  - *Without `--only=render`* (a plain `dna check`) the step stays a `no-op` with exit 0,
    and its text now lists where it looked.
- **It does not inspect, or kill, a server it did not start.** Three separate guarantees,
  and the last two hold regardless of how the first one goes:
  - *Refuse an occupied port.* Before spawning anything, the port (`port`, default `5174`)
    is probed on the pinned host plus the **loopback addresses** — `127.0.0.1` and `::1`,
    which `localhost` may resolve to either of, plus whatever `localhost` resolves to on
    this machine. If anything already holds it, the step refuses outright:
    `✗ check:rendered — port 5174 is already in use by another process; the render check
    did not run. Stop it or set a different "port" in check-rendered.config.json.` —
    status `fail`, exit `1`, nothing inspected, and the teardown backstop **does not run**.
    The port is never silently changed for you: your config says which port, and quietly
    moving would hide the problem. If the dev server this step spawned exits before the
    port answers (a port clash, a broken vite config, a crash), that is named immediately —
    `✗ check:rendered — the dev server exited before it was ready (exit code 1); the render
    check did not run.` with a bounded tail of its stderr — never a 30-second wait timeout
    and never a false "ready". In that case too the backstop stays off: a server that never
    became ready never owned the port, so whatever is listening there is not ours to kill.
  - *The server it inspects is the server it spawned.* vite is bound to **one literal
    address** (`host`, default `127.0.0.1` — never the name `localhost`), and the readiness
    poll and every navigation use that exact same literal. A connection is always served by
    the most specific bound socket, so a foreign wildcard (`0.0.0.0`) listener — which on
    macOS/BSD can share the port without either bind failing — can never answer in our
    server's place; and if a foreign process holds that exact address, our own bind fails
    and the early-exit message above names it. Set `host` only if your app genuinely needs
    a different address; a name (rather than a literal) reopens the ambiguity this closes.
    A `host` you do set must be a literal, non-wildcard IP address (IPv4/IPv6, bracketed
    IPv6 accepted) — a hostname (`localhost` included), a wildcard/unspecified form
    (`0.0.0.0`, `::`), a scoped IPv6 literal carrying a zone id (`fe80::1%en0` — a
    link-local address means nothing without its interface and has no URL form Chrome can
    navigate to), or a value carrying a scheme/port/path is rejected before anything
    is probed, spawned, or launched: `✗ check:rendered — "host" must be a literal IP
    address (e.g. "127.0.0.1" or "::1"), not "<value>"; the render check did not run.`
    Leaving `host` unset (missing, blank, or non-string) is "not set", not "set wrong" —
    it always falls through to the default and is never affected by this check.
  - *The teardown backstop kills only its own process group.* vite's esbuild children can
    outlive the signal sent to the dev server, so surviving listeners on the port are
    SIGKILLed — but sharing a port *number* was never evidence of ownership. The dev server
    is spawned detached, leading its own process group, and only listeners whose process
    group is that child's are killed. Anything else is left running and named in one line:
    `⚠ check:rendered left tcp:5174 listener pid 4242 alone: not started by this run.`
    If ownership cannot be established at all (no `ps`, unreadable `ps` output), **nothing
    is killed** and the refusal is reported rather than silently skipped:
    `⚠ check:rendered port backstop skipped: could not establish process-group ownership
    (unrecognised ps output); nothing was killed. …` Neither line changes the exit code or
    the tri-state status. (Windows is unchanged: the backstop does not run there.)
- **Each route stands alone.** A route that can't be inspected is reported by path with
  the wait that failed — `✗ /confirm — selector wait failed: … (selector [data-screen=confirm])`
  or `✗ / — content-count wait failed: … (selector #root)` — and the remaining routes
  still run. Any failed route (a failed wait or an identity violation) makes the step
  exit `1`.
- **Redirects are never a pass.** If the browser ends on a different path than the one
  requested (a guarded route bouncing to sign-in), the route prints
  `⚠ /verify — redirected to /signup; the requested route was not inspected` and counts
  as **not verified** — not a pass, not a violation. Only the path is compared (trailing
  slash and query string ignored; the hash is compared only when the configured route
  itself contains one). To verify a guarded screen, give the check a route that renders
  it without the guard.
- **A route that answers with an error status is a failure, not an inspection (#501).** The
  HTTP status of each route's page is recorded; a 4xx or 5xx is
  `✗ /missing — navigation returned HTTP 404; the route was not inspected (selector body)`
  (`rendered-route-failed` in `dna check --json`), and the page is not inspected. A redirect
  is still judged as a redirect first. The dev server counts as ready only when `/` answers
  a 2xx or 3xx: a server that keeps answering 404 or 500 times out with
  `vite did not become ready on <url> within 30000ms (it kept answering HTTP 404; ready means a 2xx or 3xx response)`.
- **A variant class hides a check only when it can override it (#501).** Each variant
  `text-*` class (`!` and a trailing `/modifier` such as `/7` or `/50` ignored) is classified.
  A size (`md:text-lg`, `md:text-2xl`, `md:text-[14px]`) hides the size check of a bare
  `text-xs`; a colour (`dark:text-ink`, `md:text-red-500`, `hover:text-[#123456]`,
  `hover:text-[var(--x)]`, `md:text-opacity-50`) hides the colour check of a bare `text-ink`. A utility that sets
  neither (`ltr:text-right`, `md:text-center`, `text-balance`, `text-ellipsis`) hides nothing,
  so the bare class is checked. A bare class is told from a variant one the way the class reader does
  it: a `:` inside brackets (`text-[color:red]`) is part of the class, and a `!` before or after it
  (`!text-xs`, `text-xs!`) does not hide it from the check. An unknown `text-*` class (or `text-[inherit]`) is ambiguous
  and hides both, since dna cannot tell which breakpoint applies.
- **The summary reconciles.** The last line always accounts for every configured route:
  `routes: 3 configured = 1 passed + 1 failed + 1 not verified (1 redirected)`. A run
  where no route was verified (all redirected, or nothing token-classed to inspect) is a
  `no-op`, never a green tick; a pass that left some routes unverified says so.
- **Which colour classes are checked, and against what (#724).** Each colour class is read
  from what the project declares, never from a variable name built out of a token's key:
  - a Tailwind theme colour (`theme.colors` / `theme.extend.colors`, nested keys and `DEFAULT`
    named as Tailwind names the class) is checked against its value as written. With
    `'text-semantic': { error: 'hsl(var(--text-error))' }`, an element with
    `text-text-semantic-error` must compute to `hsl(var(--text-error))` as the page resolves
    it. Any `var(--x)` form is read: wrapped in `hsl()` / `rgb()` / `oklch()` / `color-mix()`
    or bare, with a fallback (`var(--x, #fff)`, used when `--x` is not set), several in one
    value, and through aliases (`--brand: var(--ocean)`). `<alpha-value>` counts as `1`. A
    literal colour (`'#123456'`) is checked as written;
  - a Tailwind 4 `@theme` colour `--color-x` is checked as the class `x`, against
    `var(--color-x, <its @theme value>)`: under a plain `@theme` the page's live `--color-x` is
    read, so an override (`.dark { --color-x: … }`) is the expected colour; under `@theme
    inline` there is no `--color-x` on the page, so with shadcn's `@theme inline {
    --color-primary: var(--primary) }` `bg-primary` must compute to `var(--primary)`. An
    `@theme` colour that is `var()` of another `@theme` colour is followed to it;
  - a CSS custom property is checked under its own name unless its value is clearly not a
    colour — a number, a length, a percentage, a duration, an angle, a `calc()` / `clamp()` /
    `min()` / `max()` expression or an easing, followed through a `var()` alias — and no
    identity palette entry holds it. So `--radius: 0.5rem` and `--shell-header-height: 56px`
    are not colour tokens: the probe checks font sizes and colours only, and these are never
    listed as colours. A value dna cannot read (`--brand: #{$brand}` in SCSS) or bare channels
    (`--surf: 10 20 30`) are still checked, and named as not verifiable when they do not
    resolve on the page.
- **What the probe could not check is named, once, at the end of the run:**
  - `⚠ N colour token(s) not verifiable by the render probe (neither hsl(var(--x)) nor
    var(--x) resolved): …`: a colour custom property whose value did not resolve on the page;
  - `⚠ N colour token(s) not verifiable by the render probe (the theme value did not resolve
    to a colour on the page): surface-raised — rgb(var(--surface-raised) / 1): --surface-raised
    is not set on the page`: a theme colour, its value and why (each variable that is not set,
    or what the value came to);
  - `⚠ N colour token(s) not render-checkable: ghost (its theme value "currentColor" depends on
    the element it is used on)`: a theme colour the probe cannot compute (also a value that is
    not a string);
  - `⚠ 2 colour token(s) with no declared custom property — not render-checkable: blue-dark,
    brand-hover`: a colour with nothing to probe (only ever *observed* in usage, adopted via
    `dna allow color`, or a design-token colour with no custom property).
  None of these lines changes `checked`, counts as a violation, or affects the exit code/status.

### `dna check --json` — a machine-readable result

`dna check --json` writes the run's result to **stdout** as one JSON document, for a CI job,
an agent or a test harness to read instead of the printed text. The human lines (and
anything a project's theme config or `cn()` helper prints) go to **stderr**. Every other
flag works as without `--json` (`--audit`, `--base`, `--only`, `--config`, `--cwd`,
`--all-findings`); `--fix` is refused with `--json` (nothing runs, exit 1): each finding's
`fix` field holds the rewrite `--fix` would make.

The process exits with the code `dna check` exits with for the same inputs, and the
document carries it as `exitCode`. The MCP `dna_check` tool returns the same document: both
are built by one function (`buildCheckDocument`, `core/check-document.mjs`), from the steps'
result objects, never from their printed lines.

```jsonc
{
  "schema": 1,                     // the version of this shape
  "status": "fail",                // pass | no-op | fail | error | no-identity — see below
  "exitCode": 1,                   // what `dna check` exits with: 0 clean, 1 an error finding or a failed step, 2 nothing checked (see "Exit codes")
  "mode": "audit",                 // or "diff vs <base>"; "staged vs HEAD" in a hook run (DNA_HOOK=1)
  "steps": { "lint": { "status": "fail" }, "cn": { … }, "render": { … }, "manifest": { … } },
  "summary": { "errors": 4, "warnings": 0 },
  "findings": [
    {
      "rule": "arbitrary-values", "severity": "error",
      "file": "styles/app.css", "line": 6,
      "value": "font-size: 15px",  // the value as data
      "snippet": ".bad { … }",     // lint: the source line, trimmed (null when there is none)
      "kind": "fontSize",          // what the finding is about (below)
      "message": "font-size: 15px (nearest type step: 16px (step-16))", // the text the human line prints
      "hint": "…"                  // optional, as are nearMatch, suggestions, pair, fix, tokenClass
    }
  ],
  // … the informational fields `dna_check` lists (staleness, skipped, typescript, unreviewedValues, …)
  "stepResults": [
    { "id": "lint", "status": "fail", "examined": 1, "skipped": [], "unread": [] },
    { "id": "cn", "status": "no-op", "reason": "cn-not-configured", "examined": null, "skipped": [], "unread": [] },
    { "id": "render", "status": "no-op", "reason": "no-config", "examined": null, "skipped": [], "unread": [] },
    { "id": "manifest", "status": "skipped", "reason": "not-requested", "examined": 0, "skipped": [], "unread": [] }
  ]
}
```

- **`findings`** — at most 1,000 lint findings of each severity (as the printed report),
  unless `--all-findings`; when some are left out, `findingsTruncated` says how many and
  where they are, and `summary` counts all of them. Then the render step's findings, then
  the manifest step's. Absent (with `summary`) when no step ran: `steps` says why.
  - Lint findings: `kind` is the kind of value — `color`, `spacing`, `fontSize`, `radius`,
    `fontFamily`, `ref` (a `var()` reference) — or `token` (`ghost-tokens`), `class`
    (`unknown-utility`, `contradicting-utilities`), `ignore-comment` (`ds-lint-ignore-syntax`).
  - Render findings (`"source": "render"`, `file` the route, `line` null): `rendered-<property>`
    (`kind: "element"`, an element that does not render its token), `rendered-route-failed`
    (error) and `rendered-route-not-verified` (warn) (`kind: "route"`), and, when the step
    failed with no route finding, `rendered-step-failed` (`kind: "step"`, `file` null) with the
    step's `✗ check:rendered — …` text, including the lines printed on stderr (a render config
    that is not valid JSON, an invalid `host` or `routes`).
  - Manifest findings (`"source": "manifest"`, `file` the screen, or the manifest's path when
    it has no screen name): `manifest-section-missing`, `manifest-section-order` (errors),
    `manifest-extra-section` (warn) (`kind: "section"`); `manifest-no-screen` (warn),
    `manifest-page-not-found` and `manifest-page-parse-error` (errors) (`kind: "screen"`).
    `summary` then matches the printed `N error(s), M warning(s)`.
- **`stepResults`** — one entry per step, always all four, in step order:
  - `status`: `pass`, `no-op` (nothing to check — never a pass), `fail`, or `skipped` (the step
    did not run: `reason` is `not-requested` when `--only` left it out, `module-unavailable`
    when its optional module is not installed, else why the run stopped: `no-identity`,
    `config-not-found`, `config-invalid`, `invalid-only`). A cn helper that could not be
    loaded, and a render/manifest module `--only` asked for that is not installed, are `fail`
    (both make the run exit 1). `steps` keeps each step's detail and its own spelling
    (`unavailable`, `not-run`).
  - `examined`: how many files the step read — lint: files examined; manifest: manifests
    read. `null` for a step that reads no files (cn checks class pairs, render checks routes:
    see `steps.cn.pairs`, `steps.render.checked`); 0 for a step that did not run.
  - `skipped`: `[{ file, reason, detail? }]`, the files the step matched and did not
    examine (lint: `no-resolver`, `resolver-unavailable`, `parse-error`, `unreadable`;
    manifest: `invalid-json`, `invalid-shape`, `not-a-file`, `unreadable`, and a page that
    did not parse, `parse-error`), sorted by file.
  - `unread`: `[{ file, line, construct }]`, what a reader saw and could not read. Empty in
    this version; filled as the readers report it.
- **`status`** is the `dna_check` status: lint's own when lint ran (`error` when a write of
  `.dna/` failed, the diff base could not be resolved or the config could not be read), else
  `fail` / `pass` / `no-op` from the steps that ran; `no-identity` when there is no identity
  and lint was asked for (then nothing else runs, exit 0), or the ds-lint config could not be
  read and lint was asked for (`error`, exit 1). With `--only` leaving lint out, the other
  steps run as `dna check --only=…` runs them: without an identity (cn and render then
  report `no-identity` and the steps after them are `not-run`, reason `no-identity`; a
  manifest step that comes first checks its manifests), and with a ds-lint config that could
  not be read (cn fails on it; render and manifest read their own configs).
- **Order is defined**, so two runs on the same tree print the same bytes: keys in the order
  above; lint findings in the order of the report (errors, then warnings; files in path
  order); render findings in route order; manifest findings in manifest path order.
  (`findingsTruncated.runId` names the run, so a truncated document differs per run.)
- **Size.** The document is written in pieces of about 64 KB, each list element serialised
  on its own, so `--all-findings` on a very large repository never builds the whole text as
  one string.
- `schema` changes only when a field is removed or renamed or its meaning changes; a new
  field does not change it.

### A run with more than 1,000 findings

`dna check` prints at most **1,000 errors and 1,000 warnings**. When a run has more of
either, the lines it does print are followed by one that says how many it did not, and
where they are:

```
✗ ds-lint — 2250000 error(s), 0 warning(s) — audit (whole repo)
  ERROR  color-family-allowlist src/legacy/a.css:1  color: #400000
  …
  ERROR  color-family-allowlist src/legacy/a.css:1000  color: #401b51
  … 2249000 more error(s) not printed — every finding of this run is in .dna/log.jsonl (runId 2026-10-07T15:43:45.796Z#27753); `dna check --all-findings` prints them all
```

The headline, the exit code, the summary recorded for the next diff-mode run and the
`errors`/`warnings` on the library result all still count every finding. A run with 1,000
or fewer errors and 1,000 or fewer warnings prints exactly what it always printed.

- **`dna check --all-findings`** prints every finding, with no limit and no "more" line.
  Use it when another program reads the output and needs the complete list.
- **When stdout is not a terminal** (a pipe, a file, CI), the "N more … not printed" line
  is written to **stderr as well as stdout**. `dna check --audit | grep ERROR` filters
  out both the headline and the stdout copy; the stderr copy is what still tells you the
  1,000 lines you are looking at are not all of them. In a terminal it is printed once.
- **Finding the rest in the log.** `.dna/log.jsonl` is appended to by every run, so the
  `runId` on the line is what selects this run's entries
  (`grep '"runId":"<id>"' .dna/log.jsonl`). Entries of two runs that write at the same
  time may be interleaved in the file — a line is never split — so select by `runId`
  rather than by position.
- The MCP `dna_check` payload has the same limit and no flag to lift it — see
  `findingsTruncated` under [MCP server](#mcp-server).

The size of the output is not what limits a run: the log and the decision ledger are
written, and the ledger read back, in pieces, however long they are. Memory is. Every
finding and every log line is held until the run ends, and each stylesheet is parsed
whole. On Node's default heap (about 4 GB) the largest runs measured to completion were 8
million findings across 800 stylesheets (a 2 GB log), and 4 million ignored findings
across 400 (then a 690 MB ledger; since 0.2.22 one run writes each decision once — one
line per rule, file and reason — so the same findings give a ledger of a few hundred
lines).

<a id="stylesheet-size-limit"></a>**A stylesheet larger than 32 MiB is not read.** Parsing
holds the whole tree in memory, about fifty times the file: measured, a 16 MB stylesheet
does not fit a 512 MB heap, a 32 MB one does not fit 1 GB, and a 66 MB one ran `dna check`
and `dna start` out of a 2 GB heap — and running out of heap is not an error dna can catch:
Node aborts the process (`FATAL ERROR: … JavaScript heap out of memory`), with no report,
no log, no ledger. Above the limit the file is skipped and named, wherever it is read (a
file in `includePaths`, a token source), like any file that could not be parsed:

```
⚠ parse-error: dist/bundle.css — 66.0 MiB (69206016 bytes) stylesheet, larger than the 32 MiB (33554432 bytes) dna parses — not read (parsing a stylesheet this large can exhaust the memory of the process); split it, or keep a generated bundle out of includePaths / tokenSources
```

The limit is a fixed number (`STYLESHEET_PARSE_LIMIT_BYTES`), so the verdict on a file is
the same on every machine; it counts UTF-8 bytes. A file under it can still exhaust a
heap much smaller than the default (a 24 MB stylesheet on a 160 MB heap does): the limit
is set for the heap Node gives a process on an ordinary machine, not for every heap. A
hand-written stylesheet is a small fraction of it; a whole framework build is a few MB.

### `dna check --fix` — exact token rewrites

`dna check --fix` rewrites the findings that have **exactly one exact token answer**, and
nothing else:

- a `prefer-token-class` arbitrary **colour** class whose value one palette token holds:
  `bg-[#2f79da]` → `bg-border-info`, `hover:text-[#2f79da]/50` → `hover:text-border-info/50`
  (variants and the opacity modifier kept), in a `className` string and in `@apply`;
- with `prefer-token` on (it is `off` by default), a CSS declaration whose **whole value** is a
  colour one palette token holds, declared as a CSS custom property:
  `color: #2f79da` → `color: var(--border-info)`.

A rewrite is made only when all of these hold. Otherwise the finding is left as it is and
listed once, with the reason:

| Not rewritten | Reason printed |
| --- | --- |
| two or more tokens hold the value | `several holders` — choose one by hand |
| no token holds it exactly, one is near ([Near matches](#near-matches-nearmatch)) | `near only` |
| the token's name is one `dna start` gave an observed colour — no custom property, theme colour or token file declares it | `declared nowhere` |
| its identity entry has a `from` other than `code` (the value is kept by hand, and may differ from the code) | `kept by hand` |
| the custom property of that name is written as another colour somewhere (`.dark`, another scope; for a `var()` rewrite, also in a stylesheet in scope that is not a token source) | `more than one value` |
| a `var()` rewrite, and no definition of the custom property applies where the declaration is: it is defined only under another selector (`.btn { --btn-color: … }` for a `.card` declaration), a nested scope, only in a dark theme, or only in `@theme reference` (see [Where a `var()` rewrite lands](#where-a-var-rewrite-lands)) | `defined only in another scope` |
| a `var()` rewrite, and a file in scope that is not a stylesheet names the custom property anywhere outside a `var()` reference — a write (`setProperty('--x', …)`, `style="--x: …"`, `style={{ '--x': … }}`, a `<style>` block) or a read (`getPropertyValue('--x')`), which dna cannot tell apart — or a computed name could be it, or a file in scope could not be read (see [the mention rule](#where-a-var-rewrite-lands)) | `set or read at runtime` |
| a `var()` rewrite of a custom property registered with `inherits: false` (`@property --x { inherits: false }`, `CSS.registerProperty({ name: '--x', inherits: false })`): its definition on `:root` does not reach another element, which reads its `initial-value`. Only a definition in the declaration's own scope is used | `registered with inherits: false` |
| a definition of that custom property is not one dna reads as a colour — a bare channel triple a theme colour wraps (`--brand: 213 70% 52%` with `hsl(var(--brand))`), a `var()`, an interpolation — so dna cannot tell the token is this colour | `value not read` |
| your Tailwind does not make the exact new class — its variants and opacity modifier included: Tailwind 3 makes `bg-brand` but not `bg-brand/50` for a `var()` colour without `<alpha-value>` — or Tailwind could not be asked (dna asks the project's own Tailwind, as `unknown-utility` does) | `not a class your Tailwind makes` / `Tailwind not asked` |
| the file's path is a symbolic link, or leads through a linked directory (inside the project or out of it): dna writes no file through a link | `a link` |
| a second path to a file already rewritten under another path (a hard link): the file is rewritten once | `the same file as another path` |
| the file is gone by the time it would be written (deleted, or its path now a link to nothing) | `no longer there` |
| a `style={{…}}` object | `inside a style object` (not rewritten in this version) |
| a line a `ds-lint-ignore` covers for that rule | `ignored` |
| a template literal with `${…}`, or a string joined with `+` | `inside an interpolated string` |
| a colour that is part of a longer value (`border: 1px solid #2f79da`) | `part of a longer value` |
| a spacing, type or radius `prefer-token-class` finding: the token's name is not known to be a class name | `not a colour` (this version rewrites colours only) |
| a Tailwind 4 theme colour whose class stem is taken: a built-in colour (`--color-red-500`, `--color-white`, which dna reads as the built-in), a Tailwind keyword (`--color-transparent`, `--color-current`, `--color-inherit`: `bg-transparent` is always `transparent`), the name of another token (`--color-brand` and an unrelated `--brand`), or a token `--brand` whose class `bg-brand` is the theme colour `--color-brand` that is not `var(--brand)` (when `--color-brand` wraps `--brand` in a function, `hsl(var(--brand))`, the reason is `value not read` instead) | `class name already taken` |
| your Tailwind makes the new class, but its CSS is not this colour: a colour named like another utility's value makes that utility — `--color-sm` gives `shadow-sm` (a shadow size), `--color-2` gives `decoration-2` (a thickness), `--color-dashed` gives `border-dashed` (which also sets a border style); Tailwind 3 config colours named `sm` or `dashed` do the same. A class is written only when the CSS Tailwind makes for it sets exactly the properties the arbitrary class sets, each from this token's variable (`var(--brand)`, or `var(--color-plant, #7c3aed)` with this colour as the fallback, as Tailwind 4 makes an `@theme reference` colour) or with the same value | `not this colour` (the CSS Tailwind makes for both classes is named) |

#### Where a `var()` rewrite lands

A `var(--x)` rewrite renders as the literal only if `--x` is defined where the declaration is,
and only if nothing changes it at runtime (#497). So a `var()` rewrite is made only when **one
definition of `--x` applies where the declaration is**:

- on the root element: `:root` or `html`, in a selector list (`:root, :host`) and under
  `@layer` (`@layer base › :root`);
- in a top-level Tailwind 4 `@theme` block (`@theme`, `@theme inline`, `@theme static`), which
  Tailwind emits on `:root`. `@theme reference` is not one: Tailwind does not emit it as a
  variable;
- or in exactly the declaration's own scope (`.card { --c: … }` for `.card { background: … }`).
  A selector list covers each of its selectors: `.a, .card` covers a use in `.card`, but `.card`
  does not cover a use in `.card, .x`; the enclosing at-rules must be the same.
  A definition from another file counts only when neither file is a CSS Module
  (`*.module.css`, `.scss`, `.less`, `.pcss`): a CSS Module's class names are hashed per file, so
  its `.card` is not another file's `.card`.

A property registered with `inherits: false` (`@property`, read with the parser in the token
sources and in-scope stylesheets, or `CSS.registerProperty` and a `<style>` block's `@property`,
found in other files' text) does not inherit, so only a definition in the declaration's own
scope counts: its `:root` definition does not reach `.card`, and the rewrite is refused as
`registered with inherits: false`. `@property --x { inherits: true }` in a stylesheet changes
nothing. A `CSS.registerProperty({ name: '--x', inherits: true })` in a script still refuses,
because the mention rule below comes first: it names `--x` outside a stylesheet.

Its other definitions are allowed only because each must already be this colour (`more than
one value` otherwise). That is how a dark theme is decided: `:root { --brand: #2f79da }` with
`.dark { --brand: #2f79da }` is rewritten, `.dark { --brand: #0b1220 }` is `more than one
value`, and a `--brand` defined only under `.dark` or `@media (prefers-color-scheme: dark)` is
`defined only in another scope` (in the light theme it is undefined).

**Runtime writes: the mention rule.** Whenever a `var()` rewrite is possible — with `--fix`,
and on every `dna check --json` and `dna_check` (MCP) run, which always plan the rewrites for
their `fix` fields — dna reads every file in scope (`includePaths` minus `excludePaths`), of
every type. It skips `.git`, the ledger directory (`.dna`, or your `--ledger-dir` when it is
inside the project), links to directories (the scope walk does not follow them),
and dangling or cyclic links (they hold no file; `dna check` counts them among its skipped
files). A file in scope that cannot be read refuses every `var()` rewrite, and is named.
- **Stylesheets** — the token sources and every `.css`, `.scss`, `.less` and `.pcss` file in scope
  — are read with the parser: their custom-property definitions are compared as described above.
- **Every other file** — script, markup, template, any extension (`.vue`, `.svelte`, `.blade.php`,
  `.erb`, `.styl`, …), and a stylesheet that does not parse — refuses the rewrite of `--x` when it
  names `--x` **anywhere**, unless that place is a `var(--x` reference or Tailwind's shorthand
  for one in a class: Tailwind 4's `bg-(--x)`, `text-(--x)/50` and Tailwind 3.3's `bg-[--x]`,
  `text-[--x]/50`. The arbitrary property `[--x:…]` writes it, and still refuses. dna does not
  parse that code, so it cannot tell a read (`getPropertyValue('--x')`) from a write (`setProperty('--x',
  …)`, `$(el).css('--x', c)`, d3's `.style('--x', c)`, `useCssVar('--x')`, `<Child --x={c}/>`,
  `style="--x: …"`, a `<style>` block): both are refused, as `set or read at runtime`. That only
  ever skips a fix. A mention in a comment or in documentation counts too. `--x-2` is another
  name. A file that starts with a UTF-16 byte order mark is decoded first.
- **Computed names**, in that text and in the raw declarations of every stylesheet above:
  `--<prefix>` directly followed by `${`, `{{`, `{`, `<%`, `<?`, `#{` or `@{`, or by a closing
  quote and `+`, is a name dna cannot read. It counts for every variable whose name starts with
  `<prefix>`, and a bare `--` for every variable: `` el.style.cssText = `--${k}: …` ``, Blade
  `--{{ $k }}: …`, ERB `--<%= k %>`, PHP `--<?= $k ?>`, Vue `` :style="`--${k}: …`" ``, SCSS
  `@each … { --#{$k}: … }`, LESS `--@{n}: …`, `'--color-' + k`. A `--` inside a word is not a
  name: a BEM modifier (`'card--' + v`, `` `card--${v}` ``) refuses nothing. A command-line style
  string such as `` `--${flag}` `` does look like a computed variable name, and refuses every
  `var()` rewrite on purpose: dna cannot tell it is not one.

**Not seen.** Each of these can still change what `var(--x)` renders without dna knowing, so
review a `var()` rewrite by hand where your project does one:
- a name with no literal part at all: `setProperty(name, …)`, `style={{ [name]: … }}`, a name
  read from data or joined as `'-' + '-x'`, `CSS.registerProperty({ name, inherits: false })`;
- anything outside `includePaths`, under `excludePaths`, in `.git` or in the ledger directory: a
  server template, a stylesheet loaded at runtime (an uploaded theme, a CDN file), a browser
  extension, an iframe's own page;
- a file in UTF-16 without a byte order mark, or in another encoding that does not spell `--x`
  as ASCII bytes (UTF-32, for example);
- a name spelled with escapes: HTML entities (`&#45;&#45;brand`), CSS escapes (`\2d\2d brand`),
  JS escapes (`\u002d\u002dbrand`).

**Tailwind 4 theme colours.** A custom property `--color-x` declared directly in an `@theme`
block (`@theme`, `@theme inline`, `@theme static`, …) of a token source is a colour Tailwind 4
makes classes of under the stem `x`: dna writes `bg-[#2f79da]` → `bg-brand` for
`--color-brand`, never `bg-color-brand` (which Tailwind 4 does not make), and reads `bg-brand`
back as that token. The identity keeps the token's name (`color-brand`); only the class
changes. The shadcn setup — `:root { --brand: #2f79da }` and
`@theme inline { --color-brand: var(--brand) }` — is **one** holder, not two, and is written
`bg-brand`: the `var(--brand)` link (exactly that, no fallback) is not a value, and `--brand`'s
own definitions are what is compared, so a `.dark { --brand: … }` with another colour is still
`more than one value`. Tailwind 4 makes an opacity modifier on such a colour
(`hover:text-brand/50` is `color-mix(in oklab, var(--brand) 50%, transparent)`), and dna still
asks it about the exact class. `--color-x: hsl(var(--x))` (a function around the variable) is
not the link: it is named as `value not read`.

Not mapped to classes: the other `@theme` namespaces (`--spacing-*`, `--font-*`; `--radius-*`
and `--text-*` are identity steps since #663, see [the Tailwind theme as identity
entries](#the-tailwind-theme-as-identity-entries)); an `@theme` nested in `@layer` or `@media` (Tailwind 4 accepts one; dna reads only
a top-level `@theme`); and `--color-x` outside `@theme` (in `:root`, under `@media`), which is a
custom property like any other. A project with no `@theme` colour reads and prints exactly as
before.

Reading `bg-brand` as `--color-brand` also counts it as a use of `--color-brand`, so
`ghost-tokens` no longer reports a theme colour used through its class — once the project's
Tailwind says that class's CSS reads the colour (#480). A colour named like another utility's
value is not used by that utility: with `--color-md` in `@theme`, Tailwind 4 makes `shadow-md`
as a shadow size, so `--color-md` stays a ghost, and the line says why (`--color-md (not a use:
your Tailwind makes shadow-md set --tw-shadow, box-shadow, none of them from var(--color-md))`). It does
make `ring-2` and `border-dashed` from `--color-2` and `--color-dashed`, so those count. These
classes are asked of Tailwind in the run's one question, only for a theme colour with no other
use. When Tailwind cannot be asked, a class whose stem is size-like (`sm`, `md`, `2xl`, a
number, `none`, `inner`, `dashed`, …) is not counted as a use, and the ghost line says so; any
other stem class (`bg-brand`) is counted. `dna doctor` does not ask Tailwind: an allow whose
token appears only in such a class (`bg-lg` for `--color-lg`, which Tailwind 4 does make
from the colour) is neither stale nor unrecorded there — doctor names it as one it cannot decide,
and `dna check --audit` decides. It still reports one
used only in a place dna does not read as a class string — the `variants` of a `cva(…)`, for
example (`--color-secondary` in a shadcn button; #473) — so not every false ghost is gone.
`prefer-semantic` and the bridge (#478): an `@theme` colour whose definition is exactly
`var(--x)` is Tailwind 4's name for `--x`, so it takes the tier of `--x`, and a reference from it
(or from its other `@theme` definitions, `hsl(var(--x))`) does not make `--x` a primitive. With
the primitive `--ocean`, `--brand: var(--ocean)` and `@theme inline { --color-ocean:
var(--ocean) }`, `bg-ocean` is a primitive use: `bg-ocean → use brand`. A `--muted-foreground`
that only its bridge refers to is no primitive, nor is its bridge, so shadcn's classes
(`text-muted-foreground`) are not findings: on nextjs/saas-starter, with the rule on, there are
none (dna 0.2.28 gave 49, all false), and a `var(--muted-foreground)` is not one either. The
identity file is unchanged; this is how `dna check` reads its tiers.

dna asks the project's Tailwind ONE question per run, for `unknown-utility`,
`contradicting-utilities`, the `--fix` rewrites and the class `prefer-token-class` names
together: a Tailwind that does not answer is waited for once, and every class that needed it
is named as not asked.

A `prefer-token-class` finding whose one holder (or one chain) is such a colour names its
class once your Tailwind says it makes it — `bg-[#2f79da] → use your "color-brand" palette
token instead of the arbitrary class (its class: bg-brand)`; for the chain, `(one token,
--color-brand is var(--brand); its class: bg-brand)` — and carries `tokenClass` in `dna_check`.
The class is the base class, without the finding's variants, and it is named only when its CSS
is this colour, as `--fix` requires. The finding's `value` (what the log and the decision ledger
record) is unchanged. A class Tailwind does not make, a class that is not this colour, a stem
that is taken, and a Tailwind that could not be asked are said on the line instead (`no class
named: …`, `its class bg-brand is not named: Tailwind could not be asked (…)`).

A plain string literal anywhere dna [reads classes](#which-class-strings-dna-reads-in-jsts) is
rewritten in place: a `cn()` argument (`cn('bg-[#2f79da]', x)`), a branch of `?:`, the right of
`&&`, a `clsx({…})` key, a string inside a template's `${…}`. A string dna does not read as
classes (a compared string, an element-access key, a tagged template, an object value, an
argument of a call that is not a class helper) gives no finding, so nothing there is rewritten.

**Preview by default.** `--fix` prints a unified diff of every change and writes nothing. It
exits 1 when anything would change, and names the command that writes. When stdin and stdout
are a terminal it asks once after the preview (`[y/N]`, default no; Ctrl-D is no).
`--fix --yes` (or `-y`) writes without asking.

**Writing.** One atomic write per file. Each rewrite replaces text within one line, so line
endings (CRLF included), a BOM and every other byte stay as they were. A file that changed
since dna read it is not written, and is named; so is a file whose bytes are not valid UTF-8.
After writing, dna checks again, prints the counts, and lists the findings that remain in the
files it wrote; the exit code is that second check's. A second `--fix` changes nothing.

**Scope.** `--fix` rewrites the findings the run reports: the changed lines (against
`--base`, default `HEAD`), or the whole repository with `--audit`. It settles right after the
lint step, so the steps after it check the written files. `--fix` with an `--only` that does
not include `lint` is refused before anything runs (it would have nothing to rewrite).
`--yes` without `--fix` is named on stderr and ignored. A project with nothing to rewrite
prints exactly what `dna check` prints, with the same exit code (plus the not-fixed list, when
there are findings it could not rewrite). `dna_check` (MCP) writes nothing: each finding that
has a rewrite carries it as `fix` — see [MCP server](#mcp-server).

### Unreviewed identity values

`dna start` records every value it sees in usage, and nothing is filtered out. The ones
dna questions are written with a `REVIEW` note (`# seen once — REVIEW: …`,
`# seen 3× in usage, declared nowhere — REVIEW: token or delete`); the others carry only
their count (`# seen once`, `# seen 4×`). The REVIEW entries are a backlog of decisions
nobody has made yet. dna counts it on every `dna check` and lists it in `dna doctor` —
the same values, decided by one rule, so a REVIEW note is exactly a line in doctor's list:

```
$ dna check
…
  ℹ 3 identity values are unreviewed (spacing 2, radius 1) — run `dna doctor` to see them

$ dna doctor
…
  ⚠ unreviewed-values: 3 identity values are unreviewed (spacing 2, radius 1)
      spacing — not a multiple of 4:
          13px  2 uses in 1 file  ui/card.css:12  dna allow spacing 13 --why "…"
          30px  1 use in 1 file   ui/hero.css:4   dna allow spacing 30 --why "…"
      radius — not a multiple of 4:
          26px  1 use in 1 file  ui/card.css:3  dna allow radius 26 --as <name> --why "…"
      fix: keep a value with the command on its row, or remove its usage and run `dna start --force`
```

Colours, Tailwind colour families and fonts are listed the same way, each with what keeps it:

```
      palette — a colour used in code and declared nowhere:
          #0c2b16  2 uses in 1 file  ui/hero.tsx:4  dna allow color "#0c2b16" --as <name> --why "…"
      families — a Tailwind colour family the config does not list:
          white  1 use in 1 file  ui/x.tsx:1  dna allow family white --why "…"
      fonts — a font family used in code and declared nowhere:
          "Inter"  1 use in 1 file  ui/x.tsx:1  dna allow font "Inter" --why "…"
```

The values are grouped by why they are unreviewed, which is said once on the group's
line (for a type size, `type — recorded as used once:` — what `dna start` recorded,
whatever the row's current count). A row is the value, its current usage, the first place it is used and the command
that keeps it; within a group the most used value comes first. `dna doctor --json` (and
the MCP `dna_doctor` tool) carry the same list with every field, under a longer `detail`
and `fix` that define the check in words.

A value is **unreviewed** — its note says REVIEW and doctor lists it — when the identity
holds it only as an observation (`from: code`, not declared, not adopted), dna has grounds
to question it, and no decision covers it. The grounds:

| Axis | Unreviewed when |
|---|---|
| spacing | an entry of `scales.spacingObserved` that `off-grid-spacing` would not accept — off the grid after the rule's `exceptions` (0, 1 and 2 by default) and your adopted values, or off the scale in `mode: "scale"`, however often it is used. An on-grid observed step is not questioned, even seen once. |
| radius | an observed entry of `scales.radius` that is not a multiple of the spacing base and is not one of `scales.radiusIdioms`. A radius idiom is never questioned. |
| type | an observed entry of `scales.type` or `scales.fontSizeObserved` that `dna start` saw once. A size used more than once is not questioned. |
| palette | every observed colour (`seen N× in usage, declared nowhere`). |
| families | every observed Tailwind colour family in `families.allowed` that the config's `rules["color-family-allowlist"].allowedFamilies` does not list. |
| fonts | every observed font family (`seen N× in usage`). |

A decision takes a value out of both places — its note and doctor's list — on the next
`dna start --force` (and out of doctor's list at once, where it is recorded in the identity
or the config). Each of these is one:

- **`dna allow`.** Run the command on its row with the real reason:
  `dna allow spacing <px> --why "…"`, `dna allow type <px> --why "…"`,
  `dna allow radius <px> --as <name> --why "…"` (radius is keyed by name),
  `dna allow color "<value>" --as <name> --why "…"`, `dna allow font "<family>" --why "…"`
  (a family: `dna allow family <name> --why "…"`, below).
  It leaves doctor's list at once; the next `dna start --force` writes the adopted entry in
  place of the observed one.
- **Declaring it.** A custom property (or theme key, or DTCG token) that declares the value:
  the next `dna start --force` records it as declared, not observed.
- **`dna allow family <name> --why "…"`, or `allowedFamilies`.** A family listed in the
  config's `rules["color-family-allowlist"].allowedFamilies`. `dna allow family` is the
  documented way to put it there: it adds the family to that list (the config is a file
  outside `.dna/`, so it asks first — see below) and, with that change, writes the family's
  `families.allowed` line in `.dna/identity.yaml` with your reason in place of REVIEW
  (`- white   # dna allow: "text on dark surfaces"`), the decision ledger line and, when
  `provenanceSeed` is configured, the seed line. It leaves doctor's list at once, and the
  next `dna start --force` keeps the line as it is. Listing the family in the config by
  hand works too; the REVIEW note then goes on the next `dna start --force`. See
  "`dna allow family`, step by step" below.
- **A reasoned ignore on every usage.** A value with at least one usage, every one of which
  carries a `ds-lint-ignore-line`, `-next-line` or `-start`/`-end` **with a reason**
  (`/* ds-lint-ignore-next-line color-family-allowlist — one deliberate hex */`) that
  `dna check` honours for the rule flagging that usage, is decided: doctor does not list
  it, and its note shows the reason in place of REVIEW
  (`# seen 1× in usage, declared nowhere — decided by ds-lint-ignore: "one deliberate hex"`).
  "Every usage" is every usage in code the note counts. The rule is the one that would flag the
  usage if the identity did not hold the observation (`color-family-allowlist` for a colour
  or family, `font-family-allowlist` for a font, `arbitrary-values` for a radius or font
  size) — once `dna start` has recorded the value it may raise nothing, and the ignore you
  wrote before that still counts. An ignore naming another rule does not, and **an ignore
  with no reason does not either**: it still suppresses the finding in `dna check`, but it
  decides nothing, and doctor's row says so (`2 uses in 1 file, 2 ignored (2 with no reason)`;
  its `decisions` line names each such ignore by file:line — see [Decisions that
  drifted](#decisions-that-drifted)).
  A value with even one bare usage stays listed, and its row says how many usages are
  ignored (`2 uses in 1 file, 1 ignored`) and gives the first one no reasoned ignore covers
  (`ui/a.css:12 (first not ignored)`); a value with no usage at all (a stale entry) stays
  listed too. Doctor's headline says how many values it left out this way (`; 2 more
  settled by a ds-lint-ignore`).

A hand-written comment beside an entry (`# keep: brand accent`) is not a decision — it is
kept byte for byte, but the REVIEW note beside it stays until one of the above is made.
Two more ways out, both yours — dna never edits or deletes these entries:

- **The rule is off.** An axis whose rule is `off` is not questioned: `off-grid-spacing`
  for spacing, `arbitrary-values` (the rule that flags an off-scale radius or font size)
  for radius and type, `color-family-allowlist` for colours and families,
  `font-family-allowlist` for fonts. At `warn` the axis still counts.
- **Remove it.** Change the code that uses it, then `dna start --force`: the entry is no
  longer observed, so it is no longer written.

**`dna allow family`, step by step.** `dna allow family white --why "text on dark surfaces"`:

- **The name** must be a family `color-family-allowlist` can flag: Tailwind's built-in
  palette families (`slate`, `gray`, `zinc`, `neutral`, `stone`, `red` … `rose`) and the
  shadeless `white` and `black`. Anything else is refused by name, exit 1, nothing written
  (`White` and `blue-500` are told the name to use). `--as` does not apply.
- **Already allowed** (the config lists it): `✓ "white" is already allowed`, nothing written.
  If the identity still says REVIEW on its line, or its non-empty `families.allowed` list does
  not hold the family (so `dna check` still flags it), that is said, with `dna start --force`
  as the fix.
- **The config change is asked about**, as `dna start` asks (ADR-0002): in a terminal the
  change is shown and you are asked once, default no; `--yes` (or `-y`) accepts without
  asking; when stdin or stdout is not a terminal (CI, an agent's shell) nothing is written
  and the change is printed with the command that makes it
  (`apply: dna allow family white --why "…" --yes`), exit 0. The identity, the ledger and the
  seed are written only together with the config change: a no, a closed input or a run with
  no terminal writes nothing at all, and the family stays unreviewed.
- **The config keeps its formatting**: the family is appended to `allowedFamilies`, and a
  missing `rules` key, `color-family-allowlist` entry or `allowedFamilies` list is added, in
  the file's own indentation, line endings and one-line or multi-line layout (a BOM is kept).
  A rule entry that is not an object (`"color-family-allowlist": "off"`, the short form of a
  severity, which dna reads as `{ "severity": "off" }`) or an `allowedFamilies` that is not a list cannot be extended without rewriting it:
  exit 1, nothing written, and the entry to write by hand is printed. A config dna cannot
  read (comments, a trailing comma) is the usual named error, nothing written. A rule set to
  `"severity": "off"` is written, and the output says `dna check` does not check families
  until the rule is switched on.
- **No config file**: the file it proposes to create is the starter config `dna start`
  proposes (the folders and token files it finds), with the family in `allowedFamilies` — a
  config holding only `rules` would stop `dna start` finding your sources, which it does only
  while there is no config file. From then on `dna check` and `dna start` read that file.
- **The identity line** is written where `dna start` writes a family the config lists — after
  the families the config already listed — so the next `dna start --force` reproduces the file.
  An inline `allowed: [a, b]` cannot hold the reason (a note belongs to an item's own line), so
  it is rewritten one item per line, in its own order, and the output says so
  (`families.allowed rewritten from an inline list to one item per line, to hold the note`);
  the next `dna start --force` puts the list back in the config's order and names that as a
  re-ordered line, and after that the file is a fixed point. Quoted items (`["blue", 'slate']`)
  are read as the names they are.
  A one-item list in the config takes the separator another one-line list in the file uses,
  else `, `.
  When the identity's `families.allowed` was empty (`dna check` then reads the config's list),
  the config's families are written into it too, and the output names them; without that, the
  one new line would become the whole enforced list.
- **Every file written is named**: the config, `.dna/identity.yaml`, `decision recorded → …`
  and `seed line appended → …`. A seed line for a family is reported by `dna start --force` as
  an `adopted-only seed rule` — the config keeps the family, not the seed.

`dna start --force` names every entry whose review state changed, on every axis: a REVIEW
note added or removed, a value that was declared and is now only seen in usage (or the other way
round), a decision made or undone. Each is an annotation change in its axis line, with one `~`
line per entry and the reason where there is one, and the run is never "identity unchanged"
(a change in the `seen N×` count alone is still counted as a re-derived count):

```
    palette: 0 added, 0 removed, 0 value changed, 0 value reformatted, 0 provenance changed, 1 annotation changed
      ~ green-dark: REVIEW → decided by a ds-lint-ignore ("one deliberate hex")
    spacingObserved: 0 added, 0 removed, 0 value changed, 0 value reformatted, 0 provenance changed, 2 annotation changed
      ~ spacing-8: REVIEW note removed (nothing for dna to question: not listed by `dna doctor`)
      ~ spacing-13: REVIEW note added (not a multiple of 4)
    fonts: 0 added, 0 removed, 0 value changed, 0 value reformatted, 0 provenance changed, 2 annotation changed
      ~ inter: declared → seen in usage, REVIEW
      ~ roboto: seen in usage, REVIEW → declared
```

The first `--force` after upgrading to the one rule names each on-grid step that loses its
note and each off-grid one that gains it. "Every usage" is every usage `dna check` reads: a
custom property that aliases the value (`--spacing-xs: var(--scale13)`) is a declaration,
counted in the note's `seen N×` but needing no ignore.

The line in `dna check` is a pointer, not a finding. It is printed last, after every step,
in audit and diff mode alike (so the pre-commit hook shows it too), whenever the lint step
ran; it changes no exit code, no `✓`/`✗` and no finding, and a project with nothing to
review prints nothing — its `dna check` and `dna doctor` output is what it was. A row's
usage (`2 uses in 1 file`) is where the value is found now, by the same pass over your
files that `dna check` makes, counting each declaration or class once. `(recorded: N)`
after it is the count in the identity, from the last `dna start`, and is printed only
when it is not the same number: the code has moved on since the identity was extracted,
or one declaration repeats a value (`padding: 7px 8px 7px` is one use, recorded as seen
twice). `not used now` means the entry is stale and the next `dna start --force` drops
it; such a row has no location, and comes last in its group. `dna doctor --json` and `dna_doctor` carry the full list as `unreviewedValues` on the
check (per value `count`, `sites`, `ignored`, `unreasoned` (only when there is one), `bare`,
`files`, `firstUse`; and `ignored`, the number of values left out because every usage carries
an ignore with a reason); `dna_check` carries the count,
which is the same in a diff run as in an audit — it is taken from every scanned file, not
from the changed lines.

**Which values cause most of the findings.** A run with dozens of `off-grid-spacing`
findings is usually a handful of decisions. When this run has at least 10 of them and its
three most frequent values account for at least half, `dna check` prints one more closing
line, just above the one about unreviewed values:

```
  ℹ 45 of 65 off-grid-spacing errors are 3 values: 10px ×16, 6px ×15, 14px ×14 — keep one with dna allow spacing <n> --why "…"
```

It counts the findings of this run (not the ignored ones) by the value each is about — the
magnitude, so `-10px` counts with `10px` — and says `warnings` when the rule is at `warn`.
Like the unreviewed line it is a pointer: no exit code, no finding and no `✓`/`✗` changes,
and a run that does not meet the condition prints exactly what it printed before. `dna_check`
carries it as `offGridTopValues` (`{ findings, covered, values: [{ px, count }], summary }`),
present under the same condition.

### Identity health

`dna start` turns the current state into the standard, so a codebase with ten text sizes a
pixel apart gets an identity with ten text sizes a pixel apart, and from then on dna
protects them. `dna doctor` has a section about the shape of the identity itself. It is
advisory: never an error, no exit code, nothing in `dna check`, and dna changes neither
the identity nor your code. A note is a suggestion in words.

```
$ dna doctor
…
  ⚠ identity-health: 3 identity health notes (type scale 1, small text 1, alpha clusters 1) — advisory
      type scale: 5 steps; 3 within 1px of another
          near-duplicates: 10px seen 3× · 11px seen 5× · 12px seen 2×
          suggested scale, 4 steps: 10, 12, 16, 24
          folds: 11 → 12
          kept in each run, in order: at least 12px · declared or adopted · most used · larger; a step only
              folds into one within 1px
          id: type-scale:10,11,12,16,24
      small text: 2 steps under 12px — 10px seen 3× · 11px seen 5×
          id: small-text:10,11
      alpha: #112233 has 4 translucent levels, more than 3 — name at most 3 levels
          levels: 0.5 (ink-50) · 0.35 (ink-35) · 0.2 (ink-20) · 0.08 (ink-08)
          not counted: 1 (ink)
          id: alpha-cluster:#112233:0.08,0.2,0.35,0.5
      fix: to act on a note, change the code and run `dna start --force` (dna never applies a suggestion)
           to keep one, add { "id": "<its id>", "reason": "…" } to "identityHealth.acknowledge"

$ dna start --force
…
  ℹ 3 identity health notes — run `dna doctor`
```

There are four kinds of note. Each reads only what `.dna/identity.yaml` records (the
entries, and the usage counts in `dna start`'s `# seen N×` notes); doctor scans no file
for them.

| Note | Raised when | Default | Why that number |
|---|---|---|---|
| type scale | two or more type steps are within `typeStepGap` px of another… | 1 | two text sizes this close are not told apart as two levels; they read as one size, set inconsistently |
| | …or the scale has more than `maxTypeSteps` steps | 8 | a scale from caption to display rarely needs more than eight sizes; past that, sizes stop mapping to roles |
| small text | a type step is under `minTextSize` px | 12 | 12px is the usual floor for text meant to be read; smaller sizes suit short labels at most |
| alpha cluster (one note per colour) | the palette holds one colour at more than `maxAlphaLevels` translucent levels… | 3 | three translucent levels of one colour are distinct roles; more are usually near-copies of each other |
| | …or two of its translucent levels are within `alphaGap` of each other | 0.02 | alphas 0.02 apart differ by about 5 of the 255 steps of opacity: on screen they are one level |
| font families | the `fonts` block holds more than `maxFontFamilies` families (declared, observed and adopted alike) | 3 | a text face, a display face and a monospace cover most interfaces; a fourth family is usually one page's exception |

- **A type step** is one distinct size. Every entry of `scales.type` and
  `scales.fontSizeObserved` holding that px is the same step, and its count is the sum of
  the counts on them. A step comes from one of three places: `adopted` (a provenance
  other than `from: code` — `dna allow`, `figma`, `design`), `declared` (a `from: code`
  entry with no usage count of its own, which is what `dna start` writes for a theme or
  custom-property step) or `observed` (seen in usage, with its count). The text names an
  adopted or declared step with its origin and names (`12px declared as xs, no usage
  count`); an observed one is its size and count alone (`13px seen 40×`). A count carried
  from an earlier scan keeps its mark (`seen 2× (prior scan)`; `prior: true` on the step
  in `--json`).
- **Near-duplicates** are a run of steps in ascending order, each within the gap of the
  next: 10, 11, 12, 13 is one run; 10, 11, 13 is 10–11, and 13 on its own.
- **The suggested scale** is derived, not chosen. In each run the steps are taken in
  order — a size at or above `minTextSize` before one below it (so the suggestion does
  not keep a size the small-text note lists when a readable one is within reach), then
  adopted or declared before observed (a recorded decision outranks an observation),
  then most used, then larger — and each one not already folded is kept and takes every
  remaining step within the gap of it. No step moves further than the gap, so a run of
  nine sizes becomes four or five, not one — and a small size with no readable step
  within the gap stays, with the small-text note still naming it. Steps outside a run are
  kept. A run none of whose steps has a usage count (a fully declared scale) is listed
  and not folded: there is nothing to choose by. If the result is still longer than
  `maxTypeSteps` the text says so and suggests nothing further; with nothing to fold it
  suggests no fold (`suggestion: null`). It is text: dna never applies it.
- **One colour** means the same channels after dna's own normalisation: hex (3, 4, 6 or
  8 digits), `rgb()`/`rgba()` and `hsl()`/`hsla()` are compared by their sRGB hex;
  `oklch()`, `oklab()`, `lch()`, `lab()`, `hwb()` and `color()` by their own text without
  the alpha, and never against a hex (this check does not convert them). Declared, observed and
  adopted entries are grouped together, and two names at one alpha are one level.
- **A level** is an alpha strictly between 0 and 1. The opaque colour is the colour
  itself, not a level of it, and alpha 0 shows no colour: neither is counted or compared,
  and the line shows them after `not counted:`. So `#fff` with whites at 0.6, 0.3 and 0.1
  raises nothing, a fourth translucent white does, and whites at 0.03, 0.04 and 0.05 do
  because they are near-duplicates. Near-duplicates are runs, as for type (0.03 and 0.05
  are joined through 0.04), and the gap is inclusive. The gap is measured on the alpha as
  written: an 8-digit hex's is its last byte over 255, so `#00000008` and `#0000000e`
  (0.031 and 0.055) are 0.024 apart and are not near-duplicates, though each level is
  named by two decimals (0.03, 0.05) in the text and in the note's id. The text says which rule fired —
  `N translucent levels, more than 3`, `0.03, 0.04, 0.05 within 0.02 of each other`, or
  both — and suggests naming at most that many levels, or that the near ones read as one
  level. A palette entry written as a colour that dna cannot read at an alpha (a relative
  colour, `none`, `rgba(black, .5)`, an inner `var()`) is left out and counted in the section.

Off-base spacing and radius values are not health notes: they are
[unreviewed values](#unreviewed-identity-values), listed once, there.

#### Thresholds and acknowledging (`identityHealth`)

One key in the ds-lint config holds both:

```json
{
  "identityHealth": {
    "minTextSize": 11,
    "acknowledge": [
      { "id": "alpha-cluster:#112233:0.08,0.2,0.35,0.5", "reason": "overlay ramp, four steps by design" }
    ]
  }
}
```

- `typeStepGap`, `maxTypeSteps`, `minTextSize`, `maxAlphaLevels`, `alphaGap`, `maxFontFamilies` replace the defaults in
  the table. A threshold that differs from its default is stated under the doctor line
  (`thresholds from the config: minTextSize 11 (default 12)`), so a note a threshold
  removed is not removed out of sight.
- `acknowledge` is a list of `{ "id", "reason" }`. The id is the one printed under the
  note. An acknowledged note is no longer listed and no longer counted by `dna start`;
  the doctor line still says how many are acknowledged (`; 1 acknowledged`) and a row
  under it which (`acknowledged in the config, not listed: …`), and `--json` /
  `dna_doctor` carry each with its reason. When every note is acknowledged the line is `ok`.
- An entry **without a reason** acknowledges nothing: the note stays listed and the
  entry is named. So is an entry whose id matches no current note, a repeated id, an
  entry that is not `{ "id", "reason" }`, an unknown key, and a threshold that is not a
  usable number (the default is then used). Any of these makes the line `warn`, and is
  named on a `config:` row — also when there is no identity yet, where a malformed
  `identityHealth` key is the one thing the check reports (a well-formed key, or none,
  prints nothing until `dna start` has run).

An id is the note's kind and the values it is about — the step sizes, the colour and
its translucent levels, or the family names (`font-families:alpha sans,beta mono,…`) — so a usage count moving never changes it. A change of membership does: a new
type step, or a fifth translucent level of a colour acknowledged at four, is a different note with a
different id. The new note is listed, and the old acknowledgement is reported as matching
nothing until you remove or rewrite it.

`dna start` (and `--force`) prints one line, ``ℹ N identity health notes — run `dna doctor` ``,
only when at least one note is unacknowledged. A project with no note and no
`identityHealth` key prints nothing new anywhere: no doctor line, no pointer.
`dna doctor --json` and `dna_doctor` carry the section as `identityHealth` on the
`identity-health` check: `{ configured, thresholds, overridden: [{ key, value, default }],
notes, acknowledged: [{ id, kind, reason }], problems, alphaSkipped }`, where a note is
`{ id, kind: "type-scale", stepCount, maxTypeSteps, tooMany, typeStepGap, steps: [{ px,
origin, names, count, prior? }], clusters, suggestion: { scale, folds: [{ into, from }],
stillTooMany } | null }`, `{ id, kind: "small-text", minTextSize, steps }` or `{ id, kind:
"alpha-cluster", color, maxAlphaLevels, tooMany, alphaGap, near, levels: [{ alpha, names }],
notCounted }` (`near` is the runs of near-duplicate levels; `notCounted` the opaque and
alpha-0 entries) or `{ id, kind: "font-families", maxFontFamilies, families: [{ family,
names }] }`.

### Contrast pairs

A hand-written `pairs:` list in `.dna/identity.yaml` names the text/background pairs that
must stay readable; `dna doctor` measures each against WCAG 2.x AA. dna never guesses a
pair from names (a wrong guess is a false warning) and never writes one.

```yaml
pairs:
  - { fg: ink, bg: paper, use: text }
  - { fg: muted, bg: paper, use: text, min: 3.5, reason: "captions, 18px and up" }
```

`fg`/`bg` are `palette` names; `use` is `text` (4.5:1), `large-text` (3:1) or `ui` (3:1);
`min` replaces the threshold, and a `min` below the standard needs a `reason`. The
`contrast` check is absent without the block, `warn` while a pair is below its threshold,
cannot be measured, or the block is malformed, and `ok` when every pair passes; the exit
code never changes. Each failing pair is a row with both names, both values, the ratio
(two decimals) and the threshold; passing pairs are a count, and each problem with the
block is a row of its own (`pairs: …`). Hex, `rgb()`/`rgba()` and `hsl()`/`hsla()` are
computed at 8 bits per channel, and `hwb()` and `color(srgb …)` within 0–1 as the sRGB they
are. `oklch()`, `oklab()`, `lch()`, `lab()` and `color(display-p3 …)` are converted to CIE
XYZ (D65) by the CSS Color 4 formulas **for comparison only**, and their luminance is the
XYZ Y (see [Colour forms](#colour-forms)); the token's value stays as written. A
translucent foreground is composited over the background first, in sRGB. A pair is named
**not checked**, with the reason, when a name is not in the palette, a value is not a
colour, a form is not converted (`color-mix()`, `light-dark()`, `var()`, relative colours,
a `none` channel, a `color()` space other than srgb and display-p3), the background is
translucent, or the foreground is translucent and either side is **out of sRGB gamut**
(compositing needs an sRGB value, and dna never clips one). When the reason is one of
those newer ones (an out-of-gamut colour under a translucent foreground, a `none` channel,
a `color()` space dna does not convert, relative colour syntax, an unreadable `oklch()` …
component), the `fix:` line says "give it a hex, rgb(), hsl(), oklch(), oklab(), lch(),
lab(), hwb() or color(srgb|display-p3 …) value"; for every other reason it still says "give
the token a hex, rgb() or hsl() value". A **measured** pair with a colour outside sRGB
gamut gets a short note, "(fg ink = oklch(…) is out of sRGB gamut; a screen may show a
clipped colour)": on its row when it fails, and as a row of its own when it passes. The
ratio and the pass/fail are unchanged (still from XYZ Y), and a pair with only hex, `rgb()`
and `hsl()` colours prints exactly what it did.
`dna start --force` writes the block back exactly as typed, after `intent:` (after
`history:` when it was below it). `dna doctor --json` and `dna_doctor` carry the check as
`contrast: { pairs: [{ fg, bg, use, min, standard, reason, fgValue, bgValue, ratio,
composited, status: "pass" | "fail" | "not-checked", why, outOfGamut? }], problems, counts }`
(`outOfGamut`, `["fg"]`, `["bg"]` or both, exists only on a measured pair with a colour outside sRGB). Nothing
is added to `dna check` or `dna start`. `dna resolve` names a near token's declared pairs
(see [Near matches](#near-matches-nearmatch)).

### Lengths declared as CSS variables

`dna resolve` and `dna_resolve` name every custom property of the token sources that holds the
length, after the identity's own tokens. With `--space-2: 8px` and `--radius-md: 8px`:

```
$ dna resolve 8px
✓ '8px' resolves to:
    radius   --radius-md
    —        --space-2 (a declared length, its name does not say what it is for)
  (2 tokens hold this value — use the one for the property you're setting)
```

- **Axis.** The name decides it: `--spacing-…`, `--radius-…`, `--border-radius-…`, `--font-size-…`.
  Any other name (`--space-2`) is listed with no axis (`axis: null` in the data). dna does not guess.
- **Which values.** `px`, `rem` (at 16px) and `pt`, also through a `var()` chain. A value dna does not read
  as px (`calc()`, which dna resolves only under the [name the identity has for it](#the-tailwind-theme-as-identity-entries), `em`, a `var()` that leads out of the token sources) is not named, and neither is a
  bare number (`--z-modal: 10`).
- **Defined more than once.** A property is named for each value it is given, with its other values
  beside it: `--space-m (…; 28px in @media (min-width: 40em) › :root)`. One not declared on `:root` says
  where: `declared in .card`.
- **Aliases.** A property set to `var(--other)` is listed for the value it has where it is declared, not
  for an override of `--other` elsewhere. It is left out where dna cannot be sure.
- **All of them.** Every other holder is listed, however many there are: those declared in `@theme` first,
  then by axis (type, radius, spacing, none), then by name.
- **Named once.** A property the identity records under its own name (`font-size-body` for
  `--font-size-body`, or a DTCG token of that name) is that one token.
- **Tailwind 4 `@theme`.** A length the identity holds under its theme key (`lg` for `--radius-lg: 8px`)
  is answered with that key, and no `@theme` variable is added to an answer that names a token or a step
  of the spacing scale. Any other length your `@theme` declares is named like the rest:
  `--spacing-18: 72px` on the spacing axis. Of two `@theme` definitions the last one counts, and one
  set to `initial` holds nothing. A reset of a whole namespace (`--spacing-*: initial`) written after
  a step is not taken into account. Tailwind's own defaults are never named.
- **Only seen in usage.** A size `dna start` recorded from usage has no token name. The label in
  `identity.yaml` (`radius-8`, `step-14`) is dna's own, and is not given as a token: `'8px' was seen in
  usage (radius), and your identity has no token name for it.` In the data, a radius or a type size known
  only this way is a match with `token: null`. An entry you adopted or wrote yourself is a token whatever
  its name.
- **"`dna check` would flag this literal."** For a length, dna asks the checker, with your engine, rule
  levels and closed axes. The sentence is printed only when the length is reported as spacing, as a
  type size and as a radius, both as a declaration and as an arbitrary class. When it depends, the
  sentence is left out.
  The data has the answer as `checkFlags`: `yes`, `no` or `depends`.

### Near matches (`nearMatch`)

For a value that is not a token, `dna resolve` and `dna_resolve` name the tokens it is close
to, and the findings that already fire for such a value carry the same hint. It is a hint
only: an exact match is answered as before, no finding is added, and no rule or severity
changes.

```
$ dna resolve '#3a7bd5'
— '#3a7bd5' is not in your identity — not a token. `dna check` would flag this literal.
  nearest token within ΔE 2.0 (CIEDE2000):
    border-info  ΔE 0.9  (#2f79da) — declared as text on paper, 4.31:1 — under the 4.5 it needs
$ dna resolve 13px
— '13px' is not in your identity — not a token. `dna check` would flag this literal.
  nearest spacing step: 12px (spacing-3)
  no type step within 2px
```

- **Colours.** The distance is CIEDE2000 (ΔE00), between CIE Lab values, D65 white: hex,
  `rgb()`, `hsl()`, `hwb()` and `color(srgb …)` within 0–1 go sRGB → XYZ → Lab; `oklch()`,
  `oklab()`, `lch()`, `lab()` (D50, adapted with Bradford) and `color(display-p3 …)` go to
  XYZ by the CSS Color 4 formulas → Lab. That conversion is **for comparison only**: the
  token is named with its own value, never a hex, and a colour outside sRGB is measured
  from its XYZ, not clipped. A palette token counts when its ΔE is at most
  `nearMatch.colorDeltaE` (default 2.0). At most 3 are named, nearest first, by ΔE at one
  decimal and then by name (code unit); more within the threshold are counted (`… and 2
  more`). Nothing within it is said plainly — `no token within ΔE 2.0`; `no compared token
  within ΔE 2.0` when some palette tokens were not compared; `no palette token in a form
  dna compares` when none was — and no nearest token is offered anyway. Only opaque
  colours are compared. A colour with alpha is `not compared: has alpha`; another form (a
  named colour, `var()`, `color-mix()`, a `none` channel, a `color()` space other than
  srgb and display-p3) is `not compared` with the reason; and the palette
  tokens that were not compared for the same reasons are listed by name under the answer.
- **Roles.** Only from the identity's [`pairs:`](#contrast-pairs): `declared as text on
  paper, 4.31:1`, or `declared as the background of ink (text), 7.10:1`, with ` — under the
  4.5 it needs` when the pair fails. A role is never guessed from a token's name.
- **Spacing and type.** The steps within `nearMatch.lengthPx` (default 2) px: spacing from
  the identity's spacing scale (by magnitude, as the spacing rule reads it), type from the
  named type tokens — each step with its name when it has one (`12px (spacing-3)`), at
  most 3, nearest first, then the smaller step. Each axis says `no spacing step within 2px`
  when nothing is near, and `not compared on spacing: the identity has no spacing steps`
  when there is nothing to compare with. Radius is not compared.
- **On findings.** `color-family-allowlist` (a colour literal), `off-grid-spacing`, and a
  spacing or type `arbitrary-values` finding end with the hint in brackets when something
  is near — `bg-[#3a7bd5] (nearest token: border-info, ΔE 0.9)`, `margin: 13px → … (nearest
  spacing step: 12px)`, `font-size: 15px (nearest type step: 14px (body))` — naming only
  steps the rule that fired would accept (in `mode: "scale"`, only steps on the rule's
  scale). A spacing hint can end with the nearest value of the rule's own grid: when none of
  the nearest grid values is already named, it adds the (smaller) one, whether it is nearer
  than the step named, as near or farther — `margin: 7px → … (nearest spacing step: 6px;
  nearest on-grid: 8px)`, and with steps `[2, 6, 10, 14]` on a 4px grid, `3.5px` gets
  `nearest spacing step: 2px; nearest on-grid: 4px`. In `mode: "scale"`, where the grid is
  the scale, it reads `nearest on-scale: 16px`. Zero is never named.
  The `distance` of a step in `dna_resolve` is in px, as the px are printed. The finding's `value` (the log, the decisions ledger) is unchanged; the hint is
  beside it as `nearMatch`, in `.dna/log.jsonl` and `dna_check`. With nothing near, a
  finding is exactly what it was. `prefer-token-class` (an exact match) is unchanged.

```json
{ "nearMatch": { "colorDeltaE": 2, "lengthPx": 2 } }
```

Both are numbers of 0 or more. A value that is not, a `nearMatch` that is not an object,
and a key nothing reads are each named in one line — by `dna check` with the rule
warnings, by `dna doctor` on its `rules` line, and by `dna resolve` under a not-a-token
answer — and the default is used.

### `engine`

`"engine": "learned" | "old"` in `ds-lint.config.json` chooses which engine judges values. Since
#694 the default is `"learned"`. `"old"` is the rules dna ran by default before (a blind grade on 28
public repositories: about 86% of the old engine's blocks were false, about 50% of the learned
engine's); it stays selectable and unchanged. **Upgrading:** a project whose identity predates
this has no `.dna/usage.json`, so a diff or hook run has no convention tier and says so on a `⚠ no
usage counts` line: commit your work, run `dna check --audit --record` once (it records counts only from
committed code, and names any file that is not, #723) and commit `.dna/usage.json`. **A closed
design system** (only your own tokens are legal, a framework's defaults are not) keeps its
strictness on the learned engine without pinning the old one: the old engine's value rules your
config turns on are carried out there, never more strictly than they were (below, *Closed design
systems*). **To keep the old engine**, write
`"engine": "old"` in `ds-lint.config.json`, or pass `--engine=old` (MCP: `engine: "old"`). The learned engine differs
from `"old"` in five ways: Tailwind's default spacing steps, font sizes and palette count as
declared values when the project uses Tailwind and does not replace them (a Tailwind 3
`theme.spacing` / `theme.fontSize` / `theme.colors`, or `presets`; a Tailwind 4 `--*: initial`,
`--color-*: initial`, `--spacing-*: initial`, `--text-*: initial` or another `--spacing`), and an
SCSS `$x:` variable definition is read as a token definition, not linted as usage (`dna check`
names how many on a closing line, and the library's `runLint` returns them as
`definitionsNotLinted`; `check --json` and MCP do not carry it yet). Tailwind 4 is
recognised by `@import "tailwindcss"` in a `tokenSources` stylesheet. When the `tailwind.config.*`
did not load (a load error, or `--no-exec-config`) and the project is on Tailwind 3, the default
spacing scale is still declared (origin `default`; not the font sizes or colours), and the
`config-load-error` line says `Tailwind 3 defaults assumed`: a theme override in the config is not
known (a `theme.extend` value is missed, and so is a full `theme.spacing` replacement). The
version is read without running anything: the `tailwindcss` range of the nearest `package.json`
(the checked folder's own, else an ancestor's up to the repository root; one that does not
declare it counts as no dependency) and the lockfile (`package-lock.json`, `pnpm-lock.yaml`,
`yarn.lock`) as a check or tie-break. A range that does not pin 3.x (`latest`, `*`, `workspace:*`,
`>=3`) is decided by the lockfile alone; a lockfile that disagrees with a 3.x range, or nothing to
decide it, assumes nothing and the line says why; a lockfile that resolves another major (Tailwind 4) is silent. On Tailwind 4, or with no `tailwindcss`
dependency, nothing changes. On Tailwind 4 with the
default `--spacing`, only the spacing steps Tailwind names are declared: Tailwind 3's names
(`0.5`, `1.5`, `2.5`, `3.5` among them) and every whole number (`13`, `18`). Any other quarter
step (`p-3.25`, `px-5.5`, `pl-9.5`), and an arbitrary value of the same length (`p-[13px]`,
`gap-[22px]`), is judged against the named steps, as on Tailwind 3: within the near-miss
distance of one (2px by default) it is an `off-system-near-miss` error ("did you mean 12px?"). Such a step that the project uses at least
`conventionMinUses` times in `conventionMinFiles` files is a convention and legal, although it
is near a named step; `dna allow spacing <px>` makes it legal at once. Third, it counts how often
each value is used (by kind, property and value) and in which files, and saves the counts as JSON
in `.dna/usage.json`, never in `identity.yaml`: `dna start` writes the file and `dna check --audit --record`
refreshes it (a plain `dna check --audit` writes no tracked file, #665), each saying so on one line. Below 10 files with style values or 50 uses, a line says
the repo is too small for a convention tier. A `.dna/usage.json` that is a link leading outside
the project is refused, as `.dna` itself is; one that cannot be read (not JSON, another
`version`) is named on one line, and the next `dna check --audit` or `dna start` writes it again.

Fourth, it sorts every value in use into one of three **tiers** and infers the spacing **grid**,
and reports both on every `dna check` (and `dna start`); fifth, it judges every value by them
(below):

- **declared** — a value the system declares: a custom property, a theme config or `@theme` value
  or name, a DTCG token, a TS/JS theme object's value or an SCSS/Less variable's value (below), a framework default, an identity entry adopted with `dna allow` or written
  by hand, or one dna recorded from a declaration. An identity entry that only records what usage
  showed (dna's `# seen N× …` note, whatever you wrote beside it) declares nothing. A custom
  property's length counts on the axis its name gives it (`--spacing-*`, `--radius-*`,
  `--font-size-*`); any other name (`--space-2`, `--radius`) declares its value as spacing, but
  is never what a near miss is measured against, and neither is a spacing step kept with
  `dna allow spacing` (an exception to the grid). Nor is a step of a **sparse axis** (#617): when
  the project's own declarations (every source but a framework's defaults; not what `dna allow`
  adopts) give a spacing, radius or font-size axis fewer than 3 distinct steps, those steps are
  declared, but too few to say what a near value meant, so usage decides around them (an ℹ line
  names the axis; the library's `runLint` result: `learnedSystem.sparseAxes`; not in `dna check
  --json` or MCP). `#fff` and `#000` are `white` and `black`.
- **convention** — not declared, but used at least `conventionMinUses` times in at least
  `conventionMinFiles` files, and not a near miss of a declared value.
- **suspect** — every other value in use.

A value is counted on its axis whatever property it is used under (a length as px, spacing by its
size, a colour however it is spelled, a font list by its first family). **Declared outranks
usage**: a value within the near-match distance of a declared one (`nearMatch.colorDeltaE`, ΔE 2,
for a colour; `nearMatch.lengthPx`, 2px, for a length) is never a convention, however often it is
used (zero excepted: 1px is not "probably 0px"); a line names it and the declared value it
probably meant (five at most, then a count). In a
small repo, or with no `.dna/usage.json` yet, there is no convention tier: only declared values
are legal, and a line says so. The **grid** is the largest step (2px to 64px) that at least 90%
of the uses of declared and convention spacing values are multiples of (with no usage counts, of
the spacing values the project itself declares, by a name that says spacing); it needs two values at least, and the line says
which grid and how it was found. `dna check --audit` tiers the counts it writes; a diff or hook
run tiers the counts in `.dna/usage.json`. The thresholds are config (every key optional; a value
that is not one the key takes is named and the default used — on doctor's `rules` line too):

```json
{
  "engine": "learned",
  "learn": {
    "conventionMinUses": 3,
    "conventionMinFiles": 2,
    "smallRepoFiles": 10,
    "smallRepoUses": 50,
    "grid": 4
  }
}
```

`grid` pins the grid in px (absent or `null`: inferred). The defaults were calibrated on the public
corpus (#541, ADR-0006): the starting values held — lower thresholds legalised labelled drift,
higher ones brought back labelled false positives — and so did the grid's 90% share and the 2px
near-match distance. On the old engine a `learn` key is named once as not used.

**Closed design systems (`learn.closed`, #721).** On an open axis (the default) a framework's
defaults are declared values: Tailwind's palette, font sizes and spacing steps are legal where the
project keeps them. A project whose design system is closed says so per axis — `color`, `fontSize`,
`spacing`, `radius`, `fontFamily` — and on a closed axis:

- a framework's default is not a declared value: not legal by declaration, and never what a near
  miss is measured against ("did you mean" names only the project's own values);
- a value the framework names (a palette class such as `bg-violet-500`, a built-in size such as
  `text-sm`, a default spacing step such as `p-3.5`) is legal only when the project declares or
  adopts it (its theme, `dna allow`, a family in `allowedFamilies` or the identity's `families`),
  never by use alone, however often it is used;
- a built-in size class is legal by its name (your theme declares `sm`) or in one of
  `typography-role`'s `allowFiles` (your type primitives) only, not because one of your type tokens
  has the same px (#754): with a `body` token of 14px, `text-sm` is an `unusual-value` that says
  `use the "body" type token`. No `dna allow` command is offered there, since the size is already
  yours; a size you did keep with `dna allow type <px>` stays legal, in the files the allow covers.
  When your theme sets the name to a value dna does not read (`sm: 'var(--fs-sm)'`), or dna does not
  read the theme (a preset, a config that did not load), the class is judged by its default px as on
  0.2.45;
- every other value is judged as before: the project's tokens, adoptions and conventions are legal,
  and a spacing value on the grid is; with no grid inferred from the project's own values, the grid
  the identity records (`scales.spacing`, else the config's `scale`, else dna's 4px) is used, and the
  grid line says which;
- every finding on the axis (`unusual-value`, `off-system-near-miss`) is at least the axis's level,
  and a near miss there at `error` is never held at warn as "not a confident block".

```json
{ "learn": { "closed": true } }
{ "learn": { "closed": ["color", "fontSize"] } }
{ "learn": { "closed": { "color": "error", "spacing": "warn", "radius": false } } }
```

`true` closes every axis at `error`, `false` none; a list closes those axes at `error`; an object
sets a level per axis (`"error"`, `"warn"`, `true` for error, `false` or `"off"` for open), and an
axis it does not name is open. A value it cannot read is named (on `dna check`, where the headline
is then `⚠`, and on doctor's `rules` line) and the key is read as not written. Written,
`learn.closed` is the whole answer: no old-engine rule closes or narrows anything then.

**Without `learn.closed`, a config written for the old engine keeps working.** Each old-engine
value rule the config **turns on** is carried out on the learned engine, and never more strictly
than the rule itself judged:

| rule turned on | on the learned engine |
|---|---|
| `color-family-allowlist` | closes `color` (as above): the framework's palette is not declared; a family in `allowedFamilies` or the identity's `families` stays legal |
| `builtin-type-size` | closes `fontSize`: the framework's type sizes are not declared, and a built-in size class is legal by its name or in a type primitive (`allowFiles`) only, not because a type token of yours has its px |
| `font-family-allowlist` | closes `fontFamily` |
| `arbitrary-values` | on `spacing`, `fontSize` and `radius`, an arbitrary literal (`p-[14px]`; on type size and radius a stylesheet literal too) is legal only when the project declares, adopts or conventionally uses its value — not because a framework step or the grid has it — and its finding is at least the rule's severity; nothing else on those axes changes |
| `off-grid-spacing` | a spacing value off the grid the project records (the identity's, else `scale`) is not kept by a framework step or an inferred grid, and its finding is at least the rule's severity; an on-grid value is untouched |
| `prefer-scale-step` | the same, for a stylesheet's spacing value off the reviewed scale (`off-grid-spacing`'s `mode: "scale"`) |

A rule is **turned on** when the config states a severity for it (`"warn"` or `"error"`, in the
entry's `severity` or as the short form `"arbitrary-values": "error"`) that is not its built-in
one, or states its built-in one in a config that is not dna's own copy. Not turned on:

- the placeholder `dna start` writes into a new project's config,
  `"color-family-allowlist": { "severity": "error", "allowedFamilies": [] }`;
- an entry at its built-in severity in the whole rule table `dna start` wrote up to 0.2.17 (a
  config whose `rules` holds every entry of one of those tables, unchanged): such a config keeps
  0.2.43's verdicts. Edit any entry of the copy and it is your own config: every severity it states
  turns its rule on.

A family listed in `allowedFamilies` closes the palette, as on the old engine, whether written by
hand or by `dna allow family`; on an open palette `dna allow family` says so before and after it
writes, with how to keep the palette open, and the learned engine's own "to keep it" for a
framework colour class on an open palette is `dna allow color <value> --as <name>`, which does not
close it. A config with none of these entries (the starter, or none at all) is unchanged: every
axis is open. `ghost-tokens` turned on runs again on `dna check --audit`, as on the old engine.
`dna check` names the closed axes and what each turned-on rule does on `ℹ` lines, and so does
doctor's `rules` line.

A rule the config turns on that `learn.closed` leaves open without naming the axis (or closes
below the rule's severity) does not run, and the run is never `✓`: the headline is `⚠` and ends
`· <rule> not run`, a `⚠ <rule> did not run (learned engine)` line says why, `check --json` lists it
in `rulesNotRun` (`reason: "not-honoured-by-engine"`), doctor's `rules` line warns, and the exit
code is unchanged. Close the axis in `learn.closed`, or set the rule to `"off"`. An axis
`learn.closed` names as open (`false`) is your decision: one `ℹ` line says the rule does not run
there, and the headline is unchanged. A `learn.closed` value dna cannot read is read as not
written, and the run is not `✓` either: the headline ends `· learn.closed not run` and
`rulesNotRun` carries it (`reason: "learn-closed-not-read"`).

Dna reads framework defaults for Tailwind (3, from its config, and 4, from `@import "tailwindcss"`)
today; what counts as a framework default is the value's source, not the framework, so a closed
axis covers any framework whose defaults dna reads. On a project with no framework defaults
(plain CSS, CSS Modules, SCSS) closing an axis raises its findings to the axis's level.

**TS/JS theme objects.** The learned engine also reads a theme written as a TypeScript or
JavaScript object, in any JS/TS file in scope or among the `tokenSources` (never a
`tailwind.config.*`, which is the Tailwind source's). It is parsed with TypeScript and read
statically: nothing in the file is imported or run. A file holds a theme only when an exported
binding clearly is one: an object with a `theme` key holding `extend` or a scale map (a Tailwind
config's shape, whatever it is called); an export named `theme` or `…Theme`
(`export const darkTheme = {…}`) holding at least one scale map; or a default export holding one
in a file whose name or folder says theme (`theme.ts`, `theme/index.ts`). A scale map is
`colors` / `palette`, `spacing` / `space`, `fontSize` / `fontSizes`, `borderRadius` / `radius` /
`radii` or `fontFamily` / `fonts`, written as an object or an array. Its values are declared
(colours, lengths, font lists — the values, not the names): a use elsewhere is legal, and a near
miss of one is `off-system-near-miss` against it. A value is read when it is a literal, or a
reference to a constant of the same file (`colors: { stroke: palette.stroke }`, `...base`).
Anything else — a call, a function, a conditional, a template with substitutions, a name imported
from another file, a Tailwind config's `plugins` — is named on a `⚠` line with its file and line,
never guessed, and so is an export named like a theme that is not read but holds style data
(`createTheme({ palette })`, an object with colours but no scale map); a function (`useTheme`), a
plain value (`defaultTheme = 'dark'`) or an object with no style data in it (a story, a schema) is
not named. A JS/TS token source with no theme is named too. Reading is bounded: a theme whose
references fan out past 10,000 values, or a reference cycle, is read that far and named. The
theme's own definitions are not linted as usage: its scale sections (for a Tailwind-shaped object,
its `theme` and `plugins`), the tables a section reads (`colors: palette`), and a constant of the
file that only these use (a table a computed section or a plugin is built from). A constant that is
exported, or also used by other code in the file, is linted as usage as before (the values the
theme reads from it are declared, so they are legal), and so are a theme's other keys
(`components`, `typography`). `dna check` (and `dna start`) name the themes read and count the definitions on
`ℹ` lines, and the library's `runLint` returns `themeDefinitionsNotLinted` and
`learnedSystem.tsThemes` (not in `check --json` yet, like the rest of `learnedSystem`). A config
object, data table or set of strings that is not exported as a theme is read as usage, as before.

**SCSS and Less variables (#599).** The learned engine also reads the top-level SCSS `$name: value`
and Less `@name: value` definitions of the `.scss` / `.less` files in scope and among the
`tokenSources`, statically (parsed as every stylesheet is; nothing is compiled, and an `@use` or
`@import` is not followed). A colour value is a declared colour. A px or rem length is declared on
the axis its name says — spacing (`spacing`, `spacer`, `space`, `gap`, `gutter`, `padding`, `margin`,
`inset`), radius (`radius`, `rounded`, `corner`) or font size (`font-size`, `text-size`, `fs-`); a
length whose name says no axis (`$header-height`, `$bp-m`, `$xs`) or two is not declared. A font
list under a name that says font or family is a declared font list. `!default` is not part of the
value. A reference (`$card-radius: $radius-sm`, `@a: @b`, `v.$x`) is followed, at most 16 deep,
in the same file first (Sass reads a file top to bottom), else to the one value the other files
agree on. A simple map or list of pairs (`$spacing: (xs: 4px, s: $s)`,
`$spacing: (('xs', $xs), ('s', $s))`) is read entry by entry on the map's axis, so a scale of
bare names that a `$spacing` map lists is declared as spacing. A function, math, interpolation or
a reference that cannot be followed is never evaluated: `dna check` (and `dna start`) name it on an
`ℹ` line, with what was read, and the lengths with no axis. A variable inside a rule, mixin or
`@if` is local and not read. A file under a `vendor`, `vendors`, `third_party`, `third-party`,
`bower_components` or `jspm_packages` folder is a library's (a committed copy of Bootstrap's
`_variables.scss`): nothing in it is declared, and it is named on a `⚠` line (so is a file reached
through a link that leads out of the project, which is not read); `node_modules` is never read. The
definitions themselves are not linted as usage. The library's `runLint` returns
`learnedSystem.styleVariables`.

**The learned verdict.** On the learned engine one verdict judges every value — a spacing, a
font size, a radius, a colour (a literal, or a framework colour class such as `bg-red-500`) and a
font family (where the identity has a `fonts` block) — against the learned system, never against
a rule's own constants:

| The value is | Finding |
|---|---|
| declared, adopted (`dna allow`), a convention, a multiple of the inferred spacing grid, zero, or one of `off-grid-spacing`'s `exceptions` | none (legal) |
| within the near-match distance of a target: a declared value, or a convention used at least as often as it (below) | `off-system-near-miss` (an error only when it is a confident block, else a warning: see **Block policy** below): `p-[13px] → off-system near-miss; to keep it: dna allow spacing 13 --why "…" (did you mean 12px? 1px from the declared value 12px)` |
| anything else | `unusual-value` (warn): the printed line says why (its uses, what a convention needs, the grid it is off); `"unusual-value": { "severity": "error" }` makes it an error |
| a convention only, that bypasses a declared token: a raw length in a CSS Module on an axis with a token scale, or a declared colour written with an alpha (#694, below) | `raw-value` (**off by default**, #697; `"raw-value": "warn"` opts in): `gap: 0.2rem → raw value in a CSS Module: legal only as a convention of this project, not one of the 7 spacing steps it declares; …` |

**Block policy (0.2.40, #658).** Learned engine only; the old engine is unchanged. A blocker that
cries wolf gets switched off, so only findings dna is confident about block:

- **Confident near misses.** An `off-system-near-miss` finding stays an **error** only when it is a
  Tailwind arbitrary-value class, on any axis (`p-[13px]`, `text-[#3b82f5]`, `rounded-[7px]`,
  `text-[15px]`), or a `font-size` declaration in a stylesheet (`.css`, `.scss`, `.less`, `.pcss`).
  Every other near miss (a style object's `padding: 13`, a stylesheet's `margin: 13px` or `color`,
  a framework colour class) is a **warning**, and its line says so: `(warning: not a confident
  block)`. `"rules": { "off-system-near-miss": { "block": "all" } }` is the behaviour before
  0.2.40 (every near miss blocks, and the rule below is off too), `"none"` blocks no near miss; the
  default is `"confident"`. Any other value is named on
  one `⚠` line and the default is used. A near miss set to `"severity": "warn"` is a warning anyway.
- **Already in the file at the base.** In a diff, hook or `--base` run, a finding that would still
  block whose rule, axis and value (the property aside: a base `p-[13px]` holds the value of a new
  `m-[13px]`) are already among the same file's findings at the base is a **warning**: `(warning:
  already in this file before the change)`. The base is the one count-rose compares with, read from
  git blobs only; the change's own additions are never in it, so a value the change adds twice
  still blocks twice, and a new file has no base. An `--audit` has no base and is unchanged.
- **Used often (#643).** A confident near miss that has a **declared** value within the near-miss
  distance, and that the project already uses at least **7 times in at least 3 files**, is a house
  value, not confident drift: a **warning** that names the counts and the declared value, `(warning:
  used 46× in 17 files; near the declared 12px — consider the token)`. The declared value need not
  be the closest target (#702): when a convention is nearer, the "did you mean" still names the
  convention and the warning names the declared value. It is still a near miss (never legal, never a
  "did you mean" target for other values); `"block": "all"` blocks it again. The counts are the **recorded**
  ones, `.dna/usage.json` as it was before the run (written by `dna start` and `dna check --audit --record`),
  never the run's own: a change that sprays a new near miss across many files still blocks in a
  diff, the hook and an `--audit`, and a project with no `.dna/usage.json` holds none. A near miss with
  only a convention in range is not held this way; one whose declared neighbour is another theme's is (#4). The threshold is set from a blind grade of 28 unseen
  repositories (ADR-0006 §2): every real drift there was used at most 6 times in at most 2 files.

- **Optical nudges (#4).** A confident near miss on spacing under **1px**, or of **1.5px**, either way
  (`mt-[0.5px]`, `mr-[-1.5px]`), is a **warning**: `(warning: an optical nudge, under 1px or 1.5px)`.
  Only spacing: `text-[11.5px]`, `rounded-[3.5px]` and `p-[13.5px]` still block.
- **A margin and a padding that cancel each other out (#4).** In one class string, a negative margin
  and a padding of the same length, on the same side and with the same variants (`-mr-[7px] pr-[7px]`,
  `mx-[-6px] px-[6px]`, `md:-m-[7px] md:p-[7px]`), move nothing: both are **warnings**, `(warning: this
  margin and padding cancel each other out)`. One of them alone, another length, side (`-mx-` beside
  `pr-`) or variant, or the two in separate strings (two arguments of `cn(…)`) still blocks. In a
  stylesheet's own declarations a spacing near miss is never a confident block, paired or not.

A value used often is named so first. `"block": "all"` and an axis closed at `error` (`learn.closed`) block all of these.

Each held finding carries `blockPolicy: "not-confident"`, `"present-at-base"`, `"frequent"`,
`"optical-nudge"` or `"self-canceling"` in `--json` (a `"frequent"` one also `frequentUse: { uses, files, near }`); one
`ℹ block policy (#658): …` line counts them, and the result (and `check --json`) carries
`blockPolicy: { block, notConfident, presentAtBase, frequent, opticalNudge?, selfCanceling?, problem? }` when any was held or the
config value is wrong.

**Near-miss targets (#588).** A declared value is a target however rarely it is used (except the
ones named above that a near miss is never measured against, and a theme-only value outside its
theme, below). A convention is a target only
when it is used at least as often as the value near it (a tie counts): a convention used less is
passed over, and the value is measured against the nearest remaining target, or is
`unusual-value` when none is left. The uses are the counts the verdict judges with (`--audit`:
this run's; a diff or hook run: `.dna/usage.json`, where a value not recorded counts 0). A value
that only TS/JS theme objects declare is a target only in files of its own theme: the theme files
of the nearest enclosing folder that has any, else of the single folder nearest in the tree, else
none (a tie). In any other file a farther target is named instead, or, with none left, the finding
is `unusual-value` (warn, no `nearMatch`) and its text names the other theme's value and file.
Themes that all sit in one folder are project-wide, as before.

The value a near miss is near, and the counts, are printed beside the finding and carried as
`nearMatch` in `--json`, never in its `value` (which the log and the ledger record, so a
decision does not change when the system does). A legal value still gets the form checks: an
arbitrary class whose value a token holds is `prefer-token-class`, a colour literal that is a
palette value `prefer-token` (off by default); `prefer-semantic` and `typography-role` run as on
the old engine. A framework colour class is legal when the system declares it (a kept default
palette, or the project's own) or its family is allowed (`dna allow family`); a CSS keyword it
happens to spell (`bg-white` with the palette replaced) does not make it legal. A framework size
class the system does not declare by name (`text-sm` where a preset's theme is not read, or the
scale is replaced) is legal when the class is a convention by its name; otherwise it is judged as
the framework's default size for it, which is a guess, so it is never a near miss of anything
(`unusual-value` at most).

A diff or hook run (`dna check`, the pre-commit hook) judges with the system recorded in
`.dna/usage.json` — a value a change adds three times does not make itself a convention; `dna
check --audit` judges with the counts it takes (and writes). The result of `runLint` (the
library) carries it as `learnedSystem.counts` (`"this run"` or `".dna/usage.json"`); `learnedUsage`
always describes this run's counts. Neither is in `check --json` yet.

**A finding blocks only when its value's count rose (learned engine, diff and hook runs).** For
each changed file, dna counts the findings of the whole file by `(rule, kind, property, value)` at
the base and at the head, judged by the same recorded system. The base is the merge base of
`--base` and HEAD (`dna check --base=origin/main`), and HEAD in the hook. A finding on a changed
line is **new** — reported and blocking as before — only when its key's count rose in that file;
otherwise it is **existing**: an edited line that keeps its value, or a use moved within the file
(one removed, one added), does not block. Existing findings are never dropped: they are printed
after the others (`exists  <rule>  <file>:<line>  …  (<severity>)`), logged with `type:
"existing"`, and carried as `existing` (in the shape of `findings`) with `countRose: { base, new,
existing, notCompared?, moved?, renamed?, movedIn? }` on the result and in `check --json`; the summary line says `N new · M
existing`. When more of one key are on changed lines than the count rose by, the lines the diff only
added are taken as new first. A changed file whose base cannot be counted (no merge base, a git
failure, a link or a submodule at the base, a base that does not parse) is named on one `⚠` line,
and its findings count as new. A file not in the base (new, untracked) has nothing to compare: its
findings are new. A finding with no value key — a utility-class finding, a font stack's custom
property, a `ds-lint-ignore-syntax` warning — is not counted and is new, as before. Only the
changed files holding a counted finding on a changed line are compared; `countRose.base` is the
commit compared with, or `null` when no finding needed a comparison. Cost, for those files only: one
`git merge-base`, one `git ls-tree`, one `git cat-file --batch`, and per file one parse of its base
content (through the run's parse cache); such a file is judged whole at both ends. The old engine
counts nothing.

**Moves and renames are not new (#555).** A renamed file (dna asks git for renames, whatever
`diff.renames` says) is compared with its old path at the base. Then the rises are netted across the
changed files: a key may block no more often than its count rose over all of them, so a use moved
from one changed file to another — a component moved to a new file, a file deleted and its content
put elsewhere — is existing, and a move plus one extra use blocks once (the line whose text was in
no base first). A use removed in one file and one of the same key added in an unrelated file is
netted the same way: the repo's count did not rise. A use that only gained a `ds-lint-ignore` did
not leave its file, so it never nets one added elsewhere. Each is said on one `ℹ` line — `N finding(s)
moved, not new … <from> → <to> (n)` and `N renamed file(s) compared with their old path …` — and
carried as `countRose.moved` (`[{ file, count, from }]`) and `countRose.renamed` (`[{ from, to }]`).
Only changed files take part. The files a value may have moved from (the changed files that lost
lines) are counted only when a key rose somewhere, only for the keys that rose; their base is read
in the same `git cat-file --batch`; one that cannot be read (its base does not parse, a link at the
base, a directory where it was) is named on the not-compared `⚠` line, and no move is counted from
it. A file renamed from one dna does not scan (an excluded folder, a type no resolver reads) is
compared as a new file. A pure rename (no changed line) is not reported: nothing in it is checked.

**Moves from outside the checked folder (#642).** When dna checks a folder below the top of its
repository (`apps/web` of a monorepo), the diff it reads stops at that folder, so a file moved in
from another package (`packages/features/…/Event.tsx` → `apps/web/modules/…`) looked like a new
file and every value it carried blocked. Now, when the change adds a file, dna asks git once for the
renames of the whole repository (`git diff --raw -z --find-renames`, the same similarity as above),
and an added file git pairs with a file deleted outside the checked folder is compared with that
source at the base. Its values were never judged against this folder's system, so the file is judged
in full: a finding whose count did not rise against the source (with no counted value: one on a line
the move did not change) is **held at warn**, never an error, and says so on its line (`(moved in
from <source>: held at warn, an error otherwise)`, `movedInFrom` in `--json`); what the move added or
edited (the rename's own hunks, where the count rose) keeps its severity and still blocks. A pure
move therefore blocks nothing, and every off-system value it carries is named. A carried use moved on
into another file of the folder in the same change (netted against the moved-in file's fall, above)
is held and named the same way, never listed as existing. The summary line counts held findings on
their own — `N new · M moved in (held at warn) · K existing` (`countRose.movedInHeld`; `new` leaves
them out); a run with none prints the line as before. A rename inside the folder (above) is
unchanged. The
source is read only from git (`ls-tree`, then the same `git cat-file --batch` and size limit), never
from disk. It is a base only when it is an ordinary source file; otherwise the file is judged as a
new file, as before, and named with why: a test file by the `testFiles` patterns (on the test-files
line, as a rename out of a test path), a generated file at the base, a path under a library folder
(`node_modules`, `vendor`, `third_party`, …), a hidden folder, `dist` or `build`, a type no resolver
reads, a link or a submodule, or a source not in the base. One `ℹ moved in (#642): …` line names
both lists (paths escaped) and how many findings are held at warn, and `countRose.movedIn` carries
`{ compared: [{ from, to }], asNew: [{ from, to, reason }], held, heldErrors, problem? }` (`from` is
named from the top of the repository). Values deleted from a file
outside the checked folder are not a place a value moved from (only renames are). dna at the top of
its repository asks git nothing more. The old engine is unchanged.

**Declared in this change (#618).** The system sources read the working tree, so a declaration the
change itself adds counted as declared in that same run: an agent could make any drift legal by
declaring it beside its use, or escape a near miss by deleting the step it was near. Now a diff, hook
or `--base` run also judges every value by the **base's** declarations. Every source at once, so they
agree: SCSS `$` and Less `@` variables, a TS/JS theme object, a token source's custom properties
(`@theme` entries among them), a DTCG token file, the Tailwind config, and `.dna/identity.yaml`
(`dna allow` included). dna asks git which files the change touches (`git diff --name-status
--no-renames` against the commit count-rose compares with, and the untracked files), reads the
declaration files among them at the base from git blobs only (one `ls-tree`, one `cat-file --batch`,
the same size limit), and builds the base's model with the same sources and parsers. The Tailwind
config is never run at the base: the head's result, without every spacing or font-size step a
static reading of the config text does not see (a step imported from another module, a preset's,
a computed value: dna runs the config but not its base, so whether the change added such a step is
unknown, and a use legal only through one is held at warn, `notKnownAtBase`, whichever file
changed); when the config itself changed, also without the steps the static reading finds added
and with the ones it finds removed. Removals are judged by value: a declaration file moved to
another path dna reads declares the same values there (nothing removed), while one moved or copied
anywhere dna does not read has left the system, and its values count as removed. Then, for each
value:

- legal at the head, a finding at the base, and the axis gained a declaration: the base's finding
  **held at warn** and named, `(spacing 22px declared in this change at sass/_new.scss:1: confirm it
  belongs to the system — a warning, not an error, until the declaration is in the base)`
  (`declaredInChange: { at, values }` in `--json`). Once the declaration is committed, its uses are
  legal as before;
- legal at the head only because the axis **lost** declarations (deleting 1 of 3 steps makes the
  axis sparse, #617), or a finding at both with the base's the more severe: the base's finding, at its
  own severity, `(judged against the base's declared spacing: this change removes 16px
  (sass/_vars.scss:2))` (`judgedAgainstBase`);
- legal at the base (already declared elsewhere, a convention, a framework default): unchanged, no
  warning. A declaration moved between files adds and removes nothing.

A declaration changed in place is one removed and one added. An untracked `.dna/identity.yaml` (a
project that keeps `.dna` out of git) is the checkout's own and never part of the change. A declaration in a file dna does not
judge (a test file, #641; a generated one, #640) still declares, so it is compared the same way.
One `ℹ declared in this change (#618): …` line counts the values the change declares and removes
(each with where, escaped) and how many findings were held or judged against the base, and names any
declaration file not compared; `countRose.declarations` carries `{ added, removed, held,
judgedAgainstBase, notCompared?, problem? }`. A change that touches no declaration file costs three
git calls (`merge-base`, the name list, the untracked list) and prints nothing new. `--audit` and the old engine are unchanged: an audit judges the
repository as a whole, where every declaration is part of the system. The first commit of a
repository has no base, so nothing is compared there.

**Vendored copies are library code (#589, learned engine).** A shadcn-style project copies library
components into its own tree (`npx shadcn add button` writes `components/ui/button.tsx`). An
**unchanged** copy is library code: its values are not findings. A change the
project makes inside that copy is judged as usual.

- **Which files.** Every directory a `components.json` names as its `aliases.ui` (else
  `aliases.components` + `/ui`), resolved through the `compilerOptions.paths` of the `tsconfig.json`
  or `jsconfig.json` beside it (comments and trailing commas read; a relative `extends` followed;
  `references` read when the file has no `paths`). dna looks for `components.json` at the project
  root and up to 3 folders below it, never in `node_modules` or a dot-folder. Only a directory inside
  the project counts; an alias that resolves to nothing here is named on a `⚠` line, and nothing
  under it is treated as vendored. `"vendored": { "dirs": ["src/vendor/ui"] }` adds directories,
  `"vendored": { "exclude": ["components/ui/my-card.tsx"] }` marks files as the project's own (globs),
  and `"vendored": false` turns all of it off.
- **Which lines are library code.** dna ships an offline fingerprint of the shadcn registry
  (`data/shadcn-registry.json`: the lines of every component in every style and registry version
  of its history, Tailwind 3 and 4, hashed; its snapshot date is printed). A file in such a
  directory is a **registry copy** when at least 60% of its lines that hold a string or a number are
  lines of the registry component of the same name (`button.tsx` → `button`). Lines are compared
  after normalizing what the shadcn CLI and formatters change: quotes, whitespace, class order,
  import paths and aliases, `"use client"`, icon names, and the `tailwind.prefix` of
  `components.json`. In a registry copy, a finding is a **library value** only when its own line
  is a line of that component and its class is written in a string on that line; every other line
  (an edited class, an added variant, a new line) is the project's code and judged as usual, and so
  is a value outside the strings of a registry line (`style={{ padding: 13 }}`) or a string or style
  object that starts on it and goes on below it. A file below 60%, with no registry component of its name
  (an agent writing `components/ui/fancy-card.tsx`), or under a `components.json` with
  `"cssVariables": false` (the CLI rewrites every colour class then) is the project's own code, and
  doctor says why. No git history is read: it is the same in an audit, a diff run, the hook, a
  shallow clone and a folder that is no repository.
- **Library values** are printed on the `ℹ vendored copies` line's count, logged with `type:
  "library"`, carried in `vendored.library`, and never block. Every use, the library's too, is still
  counted in `.dna/usage.json`: a value the project shares with the library it adopted (Tailwind's
  `py-3.5` that shadcn's components use) is one of its conventions, so the project's own use of it
  is judged as before.
- **Disclosure.** The headline adds `· N library value(s) (vendored)`; one `ℹ` line names the
  directories, the library values, how many files matched and how many are the project's own;
  `check --json` and the result carry `vendored: { dirs, unresolved?, registry, libraryCount,
  library, matched: [{file, component, share}], own: [{file, reason}], problem? }` (the files this
  run read); `dna doctor` has a `vendored` line over every file of the directories, naming each one
  not matched and why.
- **Offline.** Nothing here uses git or the network. The fingerprint is rebuilt by a maintainer
  (`node scripts/build-shadcn-fingerprint.mjs <local clone of shadcn-ui/ui>`); a registry release
  after its snapshot date is not covered until then, and a copy of it is judged as the project's
  own code. The old engine reads none of this.
- **Known gaps.**
  - A component's registry lines are the union of every shadcn style, so a project edit that swaps
    a line for the same component's line from **another style** (a lyra `button.tsx` given nova's
    `text-[0.8rem]` line) counts as library, not as the project's change.
  - The `tailwind.prefix` is taken off as Tailwind 4's first variant (`tw:`) and, for a prefix that
    ends in `-` (`tw-`), as Tailwind 3 writes it. A prefix without a trailing `-` (`"t"`, `"tw"`) is
    never taken off the start of a utility (#606: before, `"t"` turned `text-sm` into `ext-sm`), so
    a Tailwind 3 setup with such a prefix (`tbg-muted`) reads as the project's own code: its
    findings block rather than being hidden.

**Generated files are library code too (#640, learned engine).** A file whose first 5 lines, or its
first comment block, hold `@generated`, `auto-generated`, `do not edit` (any case) or `This file was
generated` is generated: nobody hand-wrote its values, so it is treated like a vendored copy. Its
facts still count as usage, its findings are library values (never errors), and the headline adds
`· N library value(s) (generated: M file(s))` with one `ℹ generated files (#640)` line naming every
generated file and its marker. `check --json` carries `generated: { files: [{file, marker}],
libraryCount, library, own: [{file, marker, reason}] }`.
- **A marker is text anyone can write, so a diff or hook run needs it at the base too.** A file
  counts as generated there only when the marker was already in the base version (the merge base;
  a renamed file's old path is read). A new file with a marker, a marker added in the change,
  a base dna cannot read: the file is judged as the project's own code, and the `ℹ` line says why
  (`own`). A file whose marker the change removes has no marker at the head, so it is judged as
  usual and not named. An audit has no base, so the marker in the file decides.
- **Known route.** In the hook and in `dna check` against HEAD, the base is HEAD, so a marker
  committed earlier on the branch is believed. Run the PR gate with `--base <main branch>`; it
  judges any marker the branch added.
- **Bounded.** Only the first 4096 characters of a file are looked at (the base through a
  byte-limited `git cat-file blob`, with no filter or hook), at most 400 characters of a line and 60
  lines of a comment block; CR and U+2028/U+2029 count as line ends. The old engine reads none of this.

**Render targets are not the web UI (#639, learned engine).** A file that renders video frames or
images has inline styles the web design system never meant to judge. A file is a **render target**
when it imports `remotion`, `remotion/*` or `@remotion/*`; or imports `ImageResponse` from `next/og`
or `@vercel/og` (another `next/og` symbol, a type-only import (`import type`, or a list whose every name is
`type`, for remotion too; a mixed list counts), a name in a string or a comment is not an import); or is a Next.js metadata image route (`opengraph-image`, `twitter-image`, `icon`,
`apple-icon`, an optional number after the name, in a folder below an `app/` folder, in a project whose
nearest `package.json` (walking up from the file's folder to the root; that one file decides alone,
so a Remix app below a root that lists `next` has no routes) lists `next`, and not below a `_private` folder or a
`components`, `ui`, `lib`, `utils`, `hooks`, `helpers` or `public` folder: an `icon.tsx` elsewhere, or
in a Remix or Vite project, is a component); or is named by the `renderTargets` config
list. Detection is static (imports and names; nothing is run). Email templates are not a signal. Like
a vendored or generated file, a render target's facts still count as usage and its findings are
library-like values (never errors, not in `summary`); the headline adds
`· N library value(s) (render targets: M file(s))` and one `ℹ render targets (#639)` line names every
file, why, and its finding count. `check --json` carries `renderTargets: { files: [{file, why,
findings}], findings, library, becameInChange: [{file, why, reason}], problems? }`. The old engine
reads none of this.
- **Config.** `"renderTargets": ["registry/remocn*/**", "scenes"]` (globs relative to the project
  root: `*` in one folder or file name, `**` any number of folders, `?` one character; a path naming a
  folder takes everything below it; no braces, brackets or `!`; `**/**` is one `**`, and at most 8
  `**` per glob). A wrong entry is named (`⚠` line, `problems`) and ignored. A project can say what its render tree is; dna does not guess from the
  import graph (files a composition imports, a scene with no import of its own, stay judged).
- **A signal is text an agent can write, so a diff, hook or `--base` run is careful about it.** An
  *existing* file (in the base; a renamed file's old path is read) is a render target only when it
  was one at the base: it held an import, or a route name in a project whose nearest `package.json` listed `next`
  at the base (read from the base commit by git blob), or the base config's `renderTargets` named
  it (read as JSON from the base commit, never run). One the change turns into a render target (an
  import added, a rename into a route name, `next` added to a `package.json`) is judged as web UI, and the `ℹ` line says it "became a
  render target in this change — judged normally until it is committed" (`becameInChange`). A file
  the change *adds* was never web UI, so its import or route name decides at once, with the head's `package.json`
  (a real `remotion`, `next/og` or `next` dependency shows in review). A `renderTargets` glob is judged against the base config
  for every file, new ones too: a glob the change adds or widens takes effect once committed. The
  first commit has no base (every file is new). An audit has no base, so the head decides.
- **Known route.** In the hook and in `dna check` against HEAD, the base is HEAD, so a signal
  committed earlier on the branch is believed. Run the PR gate with `--base <main branch>`.

**Test files are not judged, stories warn (#641, learned engine).** Test fixtures and story wrappers
hold style-shaped data that ships to no user (a saved reader setting `fontSize: 22`, a ThemeProvider
test's `borderRadius: 8`).
- **Test files** (`*.test.*`, `*.spec.*`, a `__tests__/` folder, a `tests/` or `test/` folder) are not
  judged and their values do not count as usage (`dna start` and `dna check --audit --record` write the same
  counts). A `tests/` or `test/` folder under an `app/` or `pages/` folder is a route that ships
  (`app/test/page.tsx`, `src/pages/tests/index.tsx`), so the folder pattern does not apply there;
  `__tests__/` and the file-name patterns still do.
- **Story files** (`*.stories.*`, `*.story.*`) are judged at warn only: a finding that would be an
  error is a warning, an ignore comment still suppresses it, and their values still count as usage.
- **Never silent.** The headline adds `· N test file(s) not judged` and `· M story finding(s) at warn`,
  and one `ℹ test files (#641)` line says how many files were skipped by which pattern, which of them
  are in this diff or hook run, and how many story findings were held at warn. `check --json` carries
  `testFiles: { problems?, skipped: { count, files: [{file, why}], changed?, renamedOut? }, stories: { count,
  files, changed?, warned, downgraded } }` (`changed` only in a diff or hook run; `problems` a wrong
  `testFiles` config). A diff or hook run prints the story part of the line only when a story is in
  the change or a finding was held at warn. A file renamed out of a test path (a `git mv`, or a
  delete plus the same content elsewhere, which git pairs as a rename) is judged in full as a new
  file and named (`renamedOut`).
- **Override.** `"testFiles": false` judges test files and stories as any other file;
  `"testFiles": { "include": ["tests/e2e", "app/Foo.test.tsx"] }` judges the test files at or under
  those paths. `includePaths` is not the switch: `dna start` writes every top-level folder that holds
  source into it, `tests/` and `test/` included, so an entry there says nothing about intent.
  `excludePaths` already takes a path out of the run, so it is not named here. A wrong `testFiles`
  value is named (closing line, `testFiles.problems`) and the default applies. Run `dna start` (or
  `dna check --audit --record`) once to refresh `.dna/usage.json`, which until then still holds the test
  files' counts.
- **Still read test files:** `dna doctor`, `dna similar`, `dna inventory`, and `dna start`'s token
  inference (palette and scale), so a value only a test uses can still be inferred into the identity.
  A value deleted from a test file and added to shipped code is judged as new, not as moved.
- **Not a guarantee for an agent's new UI.** A file an agent adds under `test/` or as `*.test.tsx` is
  not judged; the `ℹ` line and `testFiles.skipped.changed` name every such file in the change, so a
  reviewer or the PR gate sees it. Nothing blocks it.

**Bundled files are not read (#694, both engines).** A minified, bundled or served CSS/JS file is a
copy of a library, not the project's own source: it is not linted, and its values do not count as
usage. Only a stylesheet or a plain script (`.css`, `.scss`, `.less`, `.pcss`, `.js`, `.mjs`,
`.cjs`; never `.ts`, `.tsx` or `.jsx`), and only by its structure, never by a library's name:
- `*.min.*` — a `min` part in the file name (`graphiql.min.css`);
- `minified` — most of its text (60% of the first 64 KB) sits in lines of 500 characters or more
  that are dense code: at most 15% white space, and at least one `{`, `}` or `;` per 100
  characters. A long data URI, SVG path or class string has none of these, so a hand-written file
  holding one is read. Accepted false negatives: a minified file of data with few such marks, and
  one whose long lines are under 60% of it;
- `source map` — it ends with a `sourceMappingURL=` comment (build output).

A file under `public/` or `static/` is judged by these same tests: a hand-written `static/js` file
is the project's own code.

**The guard.** The shape is text an agent can write, so in a diff or hook run a changed file is
skipped only when its base version (the merge base; the path before a rename) was bundled too. A
new file, a file that became bundled in this change (renamed `*.min.*`, minified, a source-map
comment appended) or a base dna cannot read is judged as the project's code, and a `⚠ bundled
files (#694)` line names it with why (`bundledFiles.judged` in `--json`). Once committed it is
skipped; a genuinely vendored file can be listed in `excludePaths` at once. An audit decides by the
working tree.

The headline adds `· N bundled file(s) not read`, and one `ℹ bundled files (#694)` line counts them
by reason and names them. `check --json` and MCP carry `bundledFiles: { count, files: [{file, why}],
judged?, problems? }`. These files are not in the `examined` / `skipped` counts: they were never in scope for
linting, like test files. `"bundledFiles": false` reads every file as before; `"bundledFiles":
{ "include": ["vendor/editor.css"] }` reads the bundled files at or under those paths. A wrong value
is named and the default applies. `dna start`'s identity inference (palette and scales) still reads
them, as it reads test files; `.dna/usage.json` does not count them.

The old engine's value rules do not run on the learned engine: `arbitrary-values`,
`off-grid-spacing`, `prefer-scale-step`, `color-family-allowlist`, `font-family-allowlist` and
`builtin-type-size` (removed: a built-in size class such as `text-sm` is judged as the size it
is; on a closed type axis it is legal by its name or in a type primitive only, see `learn.closed`
above). `ghost-tokens` moves to `dna doctor` as information: its `unused-tokens` line lists the custom
properties the token sources declare that nothing dna reads uses (`ok`, no fix; Tailwind is not
asked about a class read through a size-like theme stem, and those are listed apart). A config
that names one of these rules is told so in one line (`dna check`, and doctor's `rules` line); the
options they carry are still read (`off-grid-spacing`'s `exceptions`, `mode` and `scale`,
`color-family-allowlist`'s `allowedFamilies`). An ignore comment naming one is honoured as an alias on
the learned engine: it also suppresses `off-system-near-miss` and `unusual-value` findings of the
matching axis on the lines it covers (`ds-lint-ignore-line`, `-next-line` and `-start`/`-end`
blocks alike), and those uses are not counted by the count-rose comparison. A name on another
axis suppresses nothing there. A finding suppressed this way is recorded in the decision ledger
under the name the comment holds. `dna check` says how many such comments there are, and which
rules, in one line (`runLint`'s `learnedSystem.ignoresNamingOldRules`), and doctor's decisions
line lists each: as an ignore naming an old rule while it still applies, as one that suppresses
nothing when it covers nothing. The axes (`OLD_RULE_AXES` in `core/judge.mjs`, taken from
what the old rule judged):

| old name | axes it covers |
| --- | --- |
| `off-grid-spacing`, `prefer-scale-step` | spacing |
| `arbitrary-values` | spacing, font size, radius (never colour or font family) |
| `color-family-allowlist` | colour |
| `font-family-allowlist` | font family |
| `builtin-type-size` | font size |

**Raw values that bypass a token (#694, `raw-value`, off by default since #697).** The learned
verdict makes a value legal once the project uses it often enough (a convention). Two such values
can still be drift the old engine caught, and the learned engine can name them as `raw-value`. The
rule is **off by default**: in a blind grade of 20 of its warnings on real repositories, 14 were the
project's own conventions (a `border-radius: 4px` used 92 times). Opt in with
`"rules": { "raw-value": "warn" }` in `ds-lint.config.json` (or `"error"` to block); off, the values
are judged exactly as without the rule. Opted in, it reports:
- a raw length (spacing, type size, radius) in a CSS Module's declaration (`*.module.css`,
  `.scss`, `.sass`, `.less`, `.pcss`) on an axis whose token scale the project declares (at least 3
  distinct non-zero steps): `gap: 0.2rem` where the spacing comes from tokens;
- a translucent colour literal (`rgba()`, `rgb(… / a)`, an 8- or 4-digit hex) whose opaque colour is
  a colour the system declares: `rgba(255, 55, 199, 0.1)` where `#ff37c7` is a token. Never a
  fully transparent one (alpha 0), and never a grey, white or black base (`rgba(0, 0, 0, 0.1)`):
  a neutral overlay or shadow is not a brand colour.
Only a convention: a value that is declared, adopted with `dna allow` (the fix each line names),
zero, an `off-grid-spacing` exception, or legal by the inferred grid alone is not raised, and a
value that is neither declared nor a convention is an `unusual-value` as before.

**Theme definitions are not drift (#694, learned engine).** Beside SCSS/Less variables (#537) and
TS/JS theme objects (#570), these are read as definitions of the theme, never linted as usage, and
counted on one `ℹ` line (the library's `runLint` returns `shapeDefinitionsNotLinted: { count,
files: [{file, count}] }`; `check --json` and MCP do not carry it, as for `definitionsNotLinted`):
- the page background a global stylesheet (not a CSS Module) sets on the root element: a
  `background` / `background-color` declaration, or a `bg-*` class of an `@apply`, written directly
  in a rule whose every selector is `:root`, `html` or `body` (alone or qualified on that element:
  `:root.dark`, `html[data-theme="dark"]`), also inside `@media` or `@layer`. `body .card` and any
  other property are judged as before;
- in a theme stylesheet, by its name: `_variables`, `_palette` or `theme` (with or without the
  partial's `_`, any stylesheet extension: `_variables.scss`, `themes/dark/theme.scss`), every
  declaration in a root-element rule (`:root`, `html`, `body`) or an `@theme` block, beside its
  `$x:` variables. Its other rules are still judged, at warn only, never blocking (as a story is):
  an `ℹ theme stylesheets (#694)` line counts them (`runLint`: `themeStylesheets`). Any other
  stylesheet that declares a `$local` keeps its usage lines judged;
- the `typography` and scale sections (`palette`, `spacing`, `fontSize`, …) of a theme made by a
  call named `create…Theme` or `extend…Theme` (`createTheme({ typography: { h1: { fontSize: 30 } } })`),
  written as an object or array. They are not read as a declared source (the call is named as a theme
  dna does not read); its other keys (`components`, overrides) are judged as before.

`dna check --engine=old` (also `start`, `doctor`, `resolve` and `mcp`) overrides the config
for that run; the MCP tools `dna_check`, `dna_doctor`, `dna_resolve` and `dna_start` (preview)
take the same choice per call as `engine`. Any other value, in the config or the flag, is a named
error (exit 1, nothing checked). `dna doctor` names the engine in use on its `rules` line: `engine:
learned (the default)` when none was chosen, else the one chosen (config, flag or MCP `engine`). The
library's `checkDecl` judges through the same switch.

For the maintainers' corpus, `npm run corpus -- --engine learned` runs dna with that engine; the
snapshots and the default label record it, and `--compare` / `--score` work across engines.

### Which files dna reads: `includePaths`, `excludePaths`, `tokenSources`

One rule decides which files are sources, and `dna start`, `dna check` and `dna doctor`
all use it: `dna check` lints exactly the files `dna start` reads for the identity, and
`dna doctor` reports on the same set. `dna similar` takes its `.jsx`/`.tsx` files from the
same scope, in `--audit` and in diff mode. (`dna inventory`, and `dna similar`'s library,
are not part of this: they read `inventory.dirs` — see
[The component library](#the-component-library-what-dna-inventory-and-dna-similar-read).)

- **`includePaths`** and **`excludePaths`** are lists of literal paths relative to the
  project root. An entry is a directory (everything under it) or a single file. A file is
  in scope when it is under an include entry and under no exclude entry.
- **`excludePaths` applies to `dna start` too.** A file under an excluded path contributes
  nothing to the identity: no observed colour, spacing, type size or radius, no class
  usage, and no `var()` or `hsl(var())` usage counted from it.
- **Entries are normalised once**, the same way for all three: backslashes are
  separators, repeated separators are one, a leading `./` and a trailing `/` are dropped.
  `lib/`, `./lib` and `lib//` all mean `lib`; `a/../b` means `b`; `.` is the project
  root. An absolute path inside the project is read as its relative path.
- **Entries stay inside the project.** One that resolves outside the project root (`..`,
  `../shared`, an absolute path elsewhere) reads nothing and is named as outside the
  project. (`C:\x` is an absolute path only on Windows; elsewhere it is a relative name.)
- **Entries are not patterns.** `src/*/ui` is not expanded. An entry that does not exist
  (a typo, or a glob) reads nothing; it is named by `dna doctor` on a `scan-paths` line
  and by `dna check` as a `⚠` line, never passed over in silence.
- **`node_modules` is never a source**, wherever it sits, for any of the three. Nothing
  else is left out by name: a dot-directory, `dist` or `build` inside an include entry is
  read unless you list it in `excludePaths`. (One scan differs: when `dna start` looks for
  `hsl(var(--x))` compositions it does not enter dot-directories, `dist` or `build`.)
- **A file reached by more than one entry is read once.** `["app", "app/forms"]` and
  `["lib", "./lib"]` do not count anything twice.
- **Files are read in the same order on every machine.** Entries are read in the order
  you list them. The files one entry matches (a `tokenSources` glob, or the files under an
  `includePaths` directory) are read in order of their path from the project root,
  compared character by character — code unit order, not your locale's: `-` and `.` come
  before `/`, capitals before lower case — whatever order the file system lists a directory
  in. A file matched by more than one entry is read once, at its first. `dna check` prints
  its findings in this order.
- **That order decides which value is recorded** when two token sources declare one custom
  property: `dna start` reads the last one declared (see
  [A token declared with more than one value](#custom-property-names)). With a glob alone,
  `["src/**/*.css"]` reads `src/app/app.css` before `src/index.css`, so `src/index.css`'s
  value is recorded over a scoped override in `src/app/app.css`. To have a base file read
  first, list it before the glob: `["src/index.css", "src/**/*.css"]` reads
  `src/index.css` first and the files under `src/app/` after it. To have a file read last,
  list it after the glob and keep it out of the glob (`["src/app/**/*.css",
  "src/index.css"]`): a file the glob also matches is read where the glob reads it. The
  warning `dna start` prints for such a property names every value and where it is
  declared, and gives the `tokenScopes` entry that records another one.
- **`tokenSources` are explicit.** A file named by `tokenSources` (a path or a glob) is
  read wherever it sits, under an excluded path included: its token definitions are
  read, and `dna start` still looks in it for `hsl(var(--x))` compositions. Its usage
  (colours, spacing, type sizes, radii, `var()` consumption) is not scanned, and
  `dna check` does not lint it, unless the file is also in scope.
- **The file-name part of a `tokenSources` glob is read as a glob.** `*` is any run of
  characters, `?` exactly one character (`styles/a?.css` reads `ab.css` and `ax.css`, not
  `a.css`; `styles/?.css` reads `a.css`), `[ab]` and `[a-c]` a class of characters, `[!ab]`
  and `[^ab]` the characters that are not in it (a `]` right after the `[`, or after its
  `!` or `^`, is a member: `[]a]` is `]` or `a`), and `**` in the directory part reaches
  every level below. `?` is one character as a person counts it, one code point
  (`styles/a?.css` reads `a😀.css`). Inside a class `*` and `?` are themselves. A backslash
  makes the next character itself, whatever it is: `\?`, `\[`, `\*` and `\\` are a literal
  `?`, `[`, `*` and `\`, and `\w` is a `w`, not a regular expression's word character. A
  `\` at the end, and a `[` with no `]`, are named as patterns dna cannot read. Every other
  character is itself. In the directory part `?` and `[` are literal too (a `[id]` folder
  is read as `[id]`), as is every character but `*`. (Before, `?` made the character
  before it optional, `[!ab]` read as "a, b or `!`", and a backslash, as in `a\d.css` or
  `a\w.css`, was a regular expression's, so those entries read other files.)
- **A token source is a stylesheet, the theme config (`tailwind.config.*`) or a W3C design
  token file** (`.json` or `.tokens`, read as DTCG — see
  [Design token files (DTCG)](#design-token-files-dtcg-as-token-sources)). A JSON file in
  `tokenSources` is read as one or named in a skip line with the reason (`not-dtcg`,
  `dtcg-resolver-not-read`, `parse-error`, `unreadable`) — never dropped in silence.
- **An entry that cannot work is said, not skipped.** An empty entry or one that is not a
  string is ignored (`""` is not the project root). An include entry under an exclude
  entry reads nothing. An exclude entry that is the project root (`.`) is honoured and
  excludes every file. `dna check` and `dna start` print each as a `⚠` line and
  `dna doctor` lists them on `scan-paths`.
- **A `tokenSources` entry dna cannot read is named, and the others are read.** An entry
  that is not a string (`42`), holds a NUL character, or whose file-name part dna cannot
  read as a pattern (an unclosed `[`, as in `styles/[ab.css`, or a `\` at the end, reported as `a "\" at the end`) matches nothing. `dna start`
  and `dna check` print it once as a `⚠` line (`⚠ tokenSources 42 is not a string — not
  read`, `⚠ tokenSources "styles/[ab.css" is not a pattern dna reads (unclosed "[") — not
  read`), `dna doctor` lists it on `scan-paths`, and it is listed as not counted for
  identity staleness. (Before, such an entry stopped all three commands with a stack trace.)
- **A `tokenSources` entry is relative to the project root; an absolute one is not read.**
  `"/styles/*.css"` names the file system's root, so it matches nothing, is named with the
  entry to write instead (`⚠ tokenSources "/styles/*.css" is not a pattern dna reads (an
  absolute path) — not read; patterns are relative to the project root: write it as
  "styles/*.css"`), and is listed as not counted for staleness. An absolute path inside the
  project (through a symlink too) is given its root-relative path; one outside the project
  whose directory exists is given its path from the project root (`"../shared/tokens.css"`),
  which is then named as outside the project; for any other — the file system root itself
  (`"/"`, `"//"`, `"/.."`), a directory that holds the project (its parent), or a path that
  exists nowhere — the line says to write a path inside the project. (Before, `dna start` read it as the project's
  `styles/*.css` while staleness did not count it; a project that used one records no tokens
  from it on its next `dna start --force` until the entry is rewritten.)
- **An entry that matches only because the file system ignores case is named.** On macOS's
  default file system `"Styles/tokens.css"` finds `styles/tokens.css`, and `"includePaths":
  ["Src"]` finds `src/`; git compares names with their case, so commits there would not
  count for staleness, and diff mode would not check an include entry's changes. Such an
  entry is still read, and `dna start`, `dna check` and `dna doctor`'s `scan-paths` name it
  with its spelling on disk (`⚠ tokenSources "Styles/tokens.css" matches styles/tokens.css
  only because this file system ignores case — git does not, so a commit to it does not mark
  the identity stale; write it as "styles/tokens.css"`). It is also listed as not counted for
  staleness, so `dna doctor`'s identity line is `warn`, never `ok`, and `dna check` prints
  the same sentence (`⚠ not counted for staleness: tokenSources "Styles/tokens.css" (matches
  styles/tokens.css only because this file system ignores case) — … write it as
  "styles/tokens.css"`; an include entry is listed as `includePaths "Src"`), with
  `stalenessNotCounted: [{ key?, pattern, reason, write }]` in `dna_check` and
  `--json`/`dna_doctor` (`key: "includePaths"` for an include entry, `write` its spelling on
  disk). An `excludePaths` entry spelled with another case (`"Src/legacy"` for `src/legacy/`)
  is named the same way (`⚠ exclude path 'Src/legacy' matches src/legacy only because this
  file system ignores case — dna compares paths with their case, so the files under
  src/legacy are not excluded; write it as 'src/legacy'`). When an include entry is spelled with the same case
  (`"includePaths": ["Src"]`), dna's walk names the files `Src/legacy/…` and the entry does
  exclude them; the line then says so and to write both as on disk. On a case-sensitive file system
  such an entry does not exist and reads nothing, as before.
- **A name is compared in one Unicode form.** `café` can be written with one code point
  (NFC) or with an `e` and a combining accent (NFD); macOS's file systems read both as one
  name, and git on macOS stores the NFC one. dna compares the paths it reads with the names
  git gives in NFC, so a `tokenSources` or `includePaths` entry written either way is counted
  for staleness and is not listed as unscanned, and `"CAFÉ/t.css"` against `café/` on disk
  gets the case line above whichever form each is in. A name that differs from the disk only
  in its form is no case mismatch and gets no line. On Linux and Windows the two forms are
  two names to the file system, and dna compares them as written.
- **A `tokenSources` entry that matches no file is named.** A typo (`"styles/tokns.css"`) or a
  folder that is not there reads nothing: `dna start` and `dna check` print it as a `⚠` line
  (`⚠ tokenSources "styles/tokns.css" matches no file — no token is read through it`; when
  its directory part holds a `?` or `[`, the line adds that those are glob characters only in
  the file name) and `dna doctor` lists it on `scan-paths`. `tailwind.config.*` is never
  named (the starter config `dna start` writes lists it on every project), and the built-in
  `src/**/*.css` is not named while it is the built-in default (no config file, or one with
  no `tokenSources`); a config file that lists it itself is told when it matches nothing.
- **Each of the three keys is a list.** One written as a bare string (`"includePaths":
  "src"`) is read as a list of that one entry; any other value that is not a list (a
  number, an object, `null`) is ignored. Either way it is named on the same lines.
- **A project below the top of its git repository** (a package of a monorepo: `.dna/` and
  `ds-lint.config.json` in `packages/web/`, `.git` at the top) is read from its own root, like
  any other. In diff mode (`dna check`, `--base=<ref>`, `dna similar`) git names a changed
  file from the top of the repository (`packages/web/src/a.css`); dna reads it from the
  package (`src/a.css`, using the package's place in the repository as git gives it, `git
  rev-parse --show-prefix`), so the lines changed in the package are checked. A changed file
  outside the package is not in its scope and is never checked; git only lists one there when
  the package has no include entry, and then it is named, never dropped: `⚠ N changed file(s)
  outside this project, not checked: …` (`outsideProject` in `dna_check` and `dna_similar`).
  At the top of a repository nothing changes. Settings that change what `git diff` prints
  do not change what diff mode reads, in a package or at the top: `diff.relative`, an external
  diff (`diff.external`, `GIT_EXTERNAL_DIFF`), a textconv driver, `color.ui=always` and custom
  `diff.srcPrefix`/`diff.dstPrefix` (each of the last four used to hide changed lines, so diff
  mode could pass with a violation staged). Identity staleness (the commits are counted
  over the package's own scope) and the `.dna/identity.yaml` tracking warning (`dna check`'s
  `⚠` line, doctor's `identity-tracked`) are asked of git from the package the same way (see
  [The pre-commit hook and `core.hooksPath`](#the-pre-commit-hook-and-corehookspath) for the
  hook). Before this, diff mode in a package checked no file and said `nothing to check`, and
  staleness and tracking were not asked there, so those lines can appear after upgrading.

**Upgrading.** These rules took effect together. If your config has `excludePaths`, the
values `dna start` used to record from the excluded files leave the identity on your next
`dna start --force`, and `dna doctor` lists the style-bearing files there as not checked.
If an include entry was written with a trailing `/`, a leading `./` or a backslash,
`dna check` linted nothing under it before and lints it now, so findings can appear. If two
entries overlapped, usage counts in the identity (`seen N×`) drop to the true number. An
entry that points outside the project root (`../shared`, an absolute path elsewhere) used
to be read by both commands and now reads nothing. Files in a `node_modules` directory
under an include entry used to be read and linted and no longer are. An empty exclude
entry (`""`) still excludes nothing, and is now named.
Nothing changes in a recorded identity until you run `dna start --force`.

**Upgrading to the fixed read order.** The files one entry matched used to be read in the
order the file system listed them, which is not the same on every machine. Where that order
was already the path order, nothing changes. Otherwise `dna check` prints the same findings
in a different order, and, on a project where two files one glob matches declare the same
custom property, the next `dna start --force` can record the other value — its diff shows
the change, and the redefinition warning names both values. A starter config that
`dna start` writes lists its `includePaths` and `tokenSources` in the same path order.

### Design token files (DTCG) as token sources

A `.json` or `.tokens` file in `tokenSources` is read as a **W3C design token file**: the
format Figma variables, Tokens Studio, Style Dictionary 4 and Penpot export. dna follows
the **Design Tokens Format Module 2025.10 and Color Module 2025.10** (Design Tokens
Community Group, Final Community Group Reports, 28 October 2025), and also reads the older
string spellings many exports still write (`"#ff8800"`, `"16px"`, `"1rem"`).

```json
{ "tokenSources": ["src/styles/tokens.css", "tokens/*.json"] }
```

**What is read.** The file is read with a JSON parser. A token is an object with `$value`;
any other object is a group; `$type` is the token's own or the nearest enclosing group's
(dna never guesses a type from a value); keys starting with `$` are properties, except
`$root`, a group's own token. A value that is exactly `{group.token}` is an alias: dna
follows the chain to its end, across all the token files it reads, and a `{ "$ref":
"#/…" }` JSON Pointer into the same file — as a whole value or inside one
(`{ "value": { "$ref": "#/base/spacing/$value/value" }, "unit": "px" }`). These types are read:

| `$type` | Accepted values | Recorded as |
| --- | --- | --- |
| `color` | a CSS colour string, or `{ colorSpace, components, alpha?, hex? }` | a `palette` entry — an `srgb` object as its hex (its `hex` fallback must match the components), translucent as `rgb(… / alpha)`, other colour spaces as their CSS function |
| `dimension` | `"16px"`, `"1rem"`, or `{ value, unit }` with unit `px` or `rem` | a spacing step, a radius or a type step, by the axis rule below |
| `number` | a JSON number, read as px | the same, only when the axis rule places it |
| `fontFamily` | a name or a list of names | a `fonts` entry (the first family that is not generic) |
| `typography` | the composite's `fontSize` and `fontFamily` parts | a type step and a `fonts` entry |

**Names.** A token is recorded under its dotted path joined with `-`:
`color.brand.primary` is `color-brand-primary` (Style Dictionary's convention); a
typography part is `<token>-fontSize` / `<token>-fontFamily`. dna records no generated CSS
variable name. Each entry's note says where it came from — `# declared as DTCG token
color.brand.primary in tokens/colors.tokens.json`. An alias is recorded like a CSS
`var()` alias, with tiers inferred from the alias graph the same way:

```yaml
palette:
  color-base-orange: { value: "#ff8800", tier: primitive, from: code, at: … }   # declared as DTCG token color.base.orange in tokens/core.tokens.json
  color-brand-primary: { value: "{color.base.orange}", tier: semantic, resolves: "#ff8800", from: code, at: … }   # declared as DTCG token color.brand.primary in tokens/core.tokens.json
```

A file with no aliases gets no tier fields at all.

**Which axis a size goes to.** DTCG has no notion of spacing or radius — both are
`dimension`. dna uses the one name rule it already applies to CSS custom properties: a
name starting `spacing-` is a spacing step, `radius-` or `border-radius-` a radius,
`font-size-` a type step (`spacing.4` → `spacing-4` → spacing). A size whose name says
none of these is **not guessed onto an axis**: it is named `unmapped-dimension` (or
`unmapped-number`), with its path and value and the exact entry that would place it —
`add to ds-lint.config.json "tokenAxes": [{ "path": "space.*", "axis": "spacing" }]`. The
axis in that hint is suggested from an obvious segment of the path (`space`/`gap` →
spacing, `radii`/`rounded` → radius, `text`/`fontSize` → type), or written
`"<spacing|radius|type>"` when nothing suggests one; it is only a suggestion, and nothing is
mapped until the entry is in your config. Tokens at the root of a file (`size-0`, `size-1`, …)
have no group to name, so the ones of one file on no axis are one line, with the entry
`{ "path": "size-*", … }` — their longest common name prefix and `*` (a bare `*` when they
share none, which matches every root-level token). A `tokenAxes` entry places a token by its
path alone, whatever its type, so when that glob would also match a root-level token that is
not one of them (a colour, a size the name rule already places) the hint is narrower
entries instead, and says so. Place such tokens with `tokenAxes`:

```json
{ "tokenAxes": [
  { "path": "space.*", "axis": "spacing" },
  { "path": "radii.**", "axis": "radius" },
  { "path": "text.size.*", "axis": "type" }
] }
```

`path` is a glob over the dotted token path as the file writes it: `*` matches inside one
segment, `**` across one or more segments. `axis` is `spacing`, `radius`, `type` or
`palette`. The first matching entry decides, before the name rule; it applies to colour,
dimension and number tokens. A colour placed on a size axis, or a size on `palette`, is
named `axis-mismatch` and not recorded. Each entry that is malformed (not an object, no
`path`, an unknown `axis`, an empty segment) or matches no token is printed as a
`⚠ tokenAxes:` line by `dna start` and listed by `dna doctor` — never silently ignored.

**Where each axis lands.** Colours are `palette` entries, radii `scales.radius` entries
and type sizes `scales.type` entries, each under the token's name. Spacing steps are the
declared spacing scale, `scales.spacingScale`, as a Tailwind `theme.spacing` is; the
identity keeps that scale as numbers, and `dna check` and `dna resolve` read each step's
name from the token file. So `dna resolve 16px` answers `spacing-md` when a spacing token
holds 16px, `dna_resolve` the same, and `off-grid-spacing` (in `mode: "scale"`), the
radius scale and the type scale check against the DTCG-declared values. A font token is a
`fonts` entry. A DTCG token is never a CSS custom property: `ghost-tokens` does not count
it, and a `var(--color-brand-primary)` in source is not taken as a use of it.

**Named, never dropped.** Every token dna does not record is named on a `⚠` line by
`dna start`, with the file and token path, and counted on its summary line:
`unsupported-token-type` (with the type: `shadow`, `border`, `gradient`, `transition`,
`cubicBezier`, `duration`, `fontWeight`, `strokeStyle`, an unknown type, or an
`$extensions`-only node), `unread-token-part` (a typography token's `fontWeight`,
`lineHeight`, `letterSpacing`), `invalid-token-value` (a `$value` that does not validate
for its `$type`, or no `$type` at all), `unresolved-alias` (an alias to nothing, to a
group, or in a cycle — each token of the cycle named, with the cycle), `invalid-token-name`
(a name the identity cannot carry, or a token nested in a token), `unmapped-dimension` /
`unmapped-number`, `axis-mismatch`, and `negative-dimension` (a size below zero: dna reads
spacing by magnitude and records no negative step, so it never enters a scale). A large
export can leave hundreds of these: `dna start` groups them by reason — a size on no axis by
the `tokenAxes` entry that would place it, printed once — with the count, the first 8 and
how many more (`--all` with `--force` lists every one; the summary line and
`dna_start_preview` count and list them all), and `dna doctor` gives the counts per reason
and the first few (`--json` lists every one). A whole file is named `not-dtcg` (valid JSON with no
`$value` anywhere — the Style Dictionary 3 / Tokens Studio legacy format, `value` without
`$`, is named as such), `dtcg-resolver-not-read` (a DTCG resolver document, recognised by
its shape — no token, and a `resolutionOrder` list, or `sets` that each have `sources`, or
`modifiers` that each have `contexts`; its set and modifier names, inline ones in
`resolutionOrder` included, are listed, and dna does not apply it. Any other file with no
token, a bare `sets` key included, stays `not-dtcg`), `parse-error` or `unreadable`, and a token source of a type dna has
no reader for (a `.yaml`, say: not a stylesheet, not JS/TS, not `.json`/`.tokens`) is named
`unsupported-token-source`. `dna check` names such a file too (`N token file(s) not read`
on its headline, which is then `⚠`, never `✓`), and `dna doctor` reports the token sources
on a `token-sources` line.

**A token is never repeated.** One name declared twice — by a CSS custom property and a
DTCG token, by the theme's `fontSize` and a DTCG token, or by two DTCG files (the same
path, or two paths that make the same name) — is ONE entry in the identity.

- **A CSS custom property wins a shared name only when dna records that property itself as
  an entry on the same axis**: a colour in the palette, or a length whose name makes it a
  type step (`--font-size-…`). dna records no named entry for a radius or spacing custom
  property (it counts its value, under no name), for a font stack (recorded by its family),
  or for a value it cannot read (bare HSL channels, preprocessor interpolation). Then the
  DTCG token is the entry, and the CSS property is named as also declaring it, with its
  value and why dna records nothing for it. When that CSS value is one dna can read (a
  length, for a size token; a font stack with a family, for a font token) and differs, it is
  a `conflicting-token-value` like any other — the DTCG value is recorded, because dna
  records no named entry for the CSS property, and `dna check` and `dna doctor` warn. An
  unreadable CSS value is never a conflict.
- **The same value** (colours after normalisation, sizes in px): the CSS (or theme, or
  first file in tokenSources order) entry, and no warning.
- **Different values**: still one entry, holding the CSS value (what the app ships; the
  theme's, or the first file's, when no CSS declares it) — never both and never the DTCG
  value. It is named `conflicting-token-value`, with the name, both values and both files,
  by `dna start`, by `dna check` (`N token(s) declared with conflicting values` on its
  headline, which is then `⚠`; `skipped.tokenConflicts`) and by `dna doctor`.
- **Only declarations dna accepts take part.** A declaration it rejects (no `$type`, an
  invalid value) never wins first-wins and is never compared: the next valid declaration
  of the path is recorded. Two identical declarations of a token dna does not read (two
  `shadow`s, say) are one skip naming both files.

Every shared name is said: `dna start` prints `ℹ N token name(s) declared by more than one
source` and a line per name saying which source is recorded, the summary line counts them,
and `dna doctor` and `dna_start_preview` (`dtcg.alsoDeclared`) list them.

Different names holding the same value are two tokens, and both are recorded.

**Token modes.** A theme exported once per mode (a light and a dark file, say) declares the
same token paths in two files with different values. dna treats two DTCG files as a **mode
pair** when the token paths it accepts from one are exactly the token paths it accepts from
the other, at least 2 of them, and at least one has a different value. Any other overlap —
a brand override file that redefines some of the core tokens, a mode file with one extra
token — is per-token, as above: a `conflicting-token-value` for each differing token.
Nothing about the file names is read.

- **The base is the file that comes first in `tokenSources` order**: the entries in the
  order your config lists them, and the files one glob matches in path order (each file
  once, at its first entry). Every shared path is recorded from the base. To make another
  mode the base, list it first:

  ```json
  { "tokenSources": ["tokens/theme-light.tokens.json", "tokens/*.tokens.json"] }
  ```

- A shared path is not a conflict and has no "also declared" line: it is counted on the
  pair.
- The other mode's values are in no identity entry, the way the value of a custom property's
  definition that [`tokenScopes`](#choosing-which-declaration-is-read-tokenscopes) did not
  choose is in none: `dna check` judges a literal against the base's values only.
- It is said once per pair, never as a warning. `dna start` prints `ℹ token modes:
  tokens/theme-dark.tokens.json declares the same 110 tokens as
  tokens/theme-light.tokens.json, 96 with different values (another mode?): recorded from
  tokens/theme-light.tokens.json, the first in tokenSources; to use the other as the base,
  list it first in tokenSources`. `dna doctor`'s `token-sources` line mentions it without
  turning `warn`, `dna check`'s headline stays as it was, and its result carries the pairs as
  a top-level `tokenModes` (`[{ base, other, shared, differing, baseOnly, otherOnly }]`, in
  `dna_check` too) — not `skipped`, which stays absent when nothing was skipped.
- A starter config lists each file of a pair by path, in path order, so you can reorder
  them. On a first `dna start` the `ℹ token modes` line above names the pair, the base and
  how to swap, and the starter-config line only counts them (`token modes: 1 pair, see
  above`). dna does not guess which mode should be the base.

**Starter config.** With no `ds-lint.config.json`, `dna start` also looks for token files:
`*.tokens.json`, `*.tokens`, `tokens.json` and `.json` files under a `tokens/` directory,
anywhere in the project outside dot-directories, `node_modules`, `dist` and `build`. Each
one that holds a DTCG token is added to the proposed `tokenSources`, and the "starter config
written" line lists them; one that does not is named (`not-dtcg`, `dtcg-resolver-not-read`,
`parse-error`) and not added. The files are looked at in path order, so these lines come in
the same order on every file system.

**Not read:** a UI library's theme object (`createTheme({ … })` and the like), and the
legacy `value`-without-`$` formats. dna never writes to a token file.

### The Tailwind theme as identity entries

`dna start` records the project's own Tailwind theme as declared identity entries, named by the
theme's keys, from the two Tailwind sources dna already reads (#663):

- **Tailwind 3** — `theme` with `theme.extend` merged in the way Tailwind merges it (extend adds to
  a key, and its entry wins over a same-named base entry), read through the guarded config loader:
  - `theme.colors` → `palette` entries, nested keys joined with `-` and `DEFAULT` naming its parent
    (`primary: { 500: '#4f6ef7' }` → `primary-500: { value: "#4f6ef7" }`);
  - `theme.borderRadius` → `scales.radius` steps (`lg: '0.5rem'` → `lg: 8`); a `var()` reference
    (shadcn's `var(--radius)`, `calc(var(--radius) - 2px)`) is named with the theme's other
    references, below; any other value that is not a length (`50%`, `1em`) is an
    `unclassified-value` skip;
  - `theme.fontSize` and `theme.spacing` → `scales.type` and `scales.spacingScale`, as before.
  A function-valued `borderRadius` is evaluated as Tailwind evaluates it, or named as not read.
- **Tailwind 4** — a top-level `@theme` block: `--radius-<key>` → `scales.radius.<key>`,
  `--text-<key>` → `scales.type.<key>` (`--text-sm--line-height` is no size). `--color-<key>` stays
  the palette entry `color-<key>` it always was. The values the stylesheets use stay observed
  next to these (#673): a `font-size` no `--text-*` holds is still a `step-<px>` entry with its
  count (a Tailwind 3 `theme.fontSize` still replaces that scan, as before), and a size a
  `--text-*` holds is counted as covered (`N observed value(s) already covered by type entries —
  N declared`, listed in `typeObservedCovered`); radii and colours stay observed as before.
  `--font-<key>` (#3) is a declared font: `--font-sans: "Inter", sans-serif` declares Inter, and
  `--font-sans: var(--font-inter)` declares what `--font-inter` holds. `--font-weight-*`,
  `--font-size-*`, a name ending in another font property (`--font-feature-settings`,
  `--font-features`, `--font-heading-weight`) and a modifier such as `--font-sans--font-feature-settings` are no fonts, nor
  is a keyword value (`--font-bold: bold`): dna names these as `unclassified-value`. A font whose value is set at run time (`next/font`) is still named as not known.

**Constant `calc()` and `var()`** (#3). A custom property of a token source whose value is a `calc()` of known
lengths is read as its px, as a radius, spacing step or text size: with `--radius: 0.625rem`,
`--radius-sm: calc(var(--radius) - 4px)` is 6px.

- **Read:** `+`, `-`, `*`, `/`, parentheses and nested `calc()` over numbers, `px`, `rem` (at 16px),
  `pt`, and a `var()` of a property the token sources declare with such a value. A value that is only a
  `var()`, such as `--radius-lg: var(--radius)`, is a declared 10px radius on the learned engine, and
  never a "did you mean"; the identity records no entry `lg` for it.
- **More than one value.** When `--radius` is set again under `.compact` or a media query, the identity
  records the steps of the definition dna reads ([which one](#choosing-which-declaration-is-read-tokenscopes)).
  On the learned engine the steps the other definitions make are legal too, and never a "did you mean". dna
  reads the first 64 selectors and media queries that set such a property; the steps of any further one are judged as usual.
- **Not read:** `%`, `em`, viewport units, `min()`, `max()`, `clamp()`, a number added to a length, a
  division by zero, a property that refers to itself or to one dna does not know, a negative radius or
  text size, and an expression over 1,000 characters, 24 parentheses deep or 64 properties long. These stay an
  `unclassified-value` skip. dna never guesses a px for them.
- **Only declarations.** A `calc()` in a rule (`padding: calc(1rem + 2px)`) or in a Tailwind 3 theme
  config is still not read.

Each entry carries the note `# declared in the Tailwind theme: theme.colors.primary.500
(tailwind.config.js)`. A colour keyword (`transparent`, `currentColor`) is not recorded. A theme
colour whose value is not a colour literal (a `var()` reference, `hsl(var(--x))`, a function), a
name the identity cannot hold as a key, or a name a CSS custom property or DTCG token already
records, is not recorded either: one `ℹ` line per reason names the first few
(`ℹ 22 Tailwind theme values are var() references (border, input, ring, …): recorded through the
custom properties they name`), and `dna_start_preview` lists each, with why, as
`themeTokensNotRecorded` (`{ axis, name, key, file, reason, why }`). A theme value becomes an entry only when it is a literal.

A class of a stock colour family name that the theme declares itself (`text-white`, `bg-gray-700`
with `white` and `gray.700` in `theme.colors`, or `--color-white` in `@theme`) is that theme
colour: `color-family-allowlist` does not flag it, and `dna start` does not list the family for
review. A shade the theme does not declare (`bg-gray-300` when `theme.colors` replaces the
palette) is still a stock family. With only `theme.extend.colors`, a stock name stays a stock
family on the old engine, which reads no part of Tailwind's default theme.

**`--no-exec-config`.** The config is never run, and the `config-load-error` line names it. Its
theme is not read (dna does not read a Tailwind config statically yet). On `dna start --force`
the palette and radius entries the previous identity recorded from the theme are carried forward
byte for byte, named on the `⚠ carried forward` line and in `carriedForward`, exactly as type and
spacing steps are; `dna check` reads those colours' names as the theme's.

### Style-bearing files dna does not scan

`dna check` lints the files under `includePaths` that dna has a reader for (stylesheets
and JS/TS); `dna start` builds the identity from those and from the `tokenSources`. A page
at the repository root, an email template in a directory nobody listed, a `.html` or
`.vue` file anywhere: such a file is not checked, and is not a source for the identity.
`dna doctor` says which files those are. It is advisory: never an error, no exit code,
nothing in `dna check`, and it only counts. No value from these files enters the identity
or the checker, and dna has no reader for `.html` (a real one would be a separate
feature).

With no usable `typescript` (a broken install, since dna brings its own; see `dna doctor`'s `typescript` line), an in-scope JS/TS file
that carries styles is listed too, with the reason `the resolver for <ext> is
unavailable` (`<ext>` is the file's own extension: `.tsx`, `.ts`, `.js`, `.mjs` …): its
style values are read by neither tool. `dna start` still reads its text for
`hsl(var(--x))` compositions and `var()` references, except a `.mjs`/`.cjs`/`.mts`/`.cts`
file under a `dist`, `build` or dot directory, which it does not read at all. So such a
file is not "not read for the identity" the way the others are, and the fix for it is
the one on the `typescript` line, not `includePaths`. The same goes for a JS/TS file outside
`includePaths` that `dna start` reads through a symbolic link inside it (`ui/link.mjs` →
`../shared/x.mjs`): it is listed under its own path, with both reasons, and doctor says
`dna start` still reads its `var()` references.

```
$ dna doctor
…
  ⚠ unscanned-styles: 23 style-bearing files (3 files, 1 directory) are not checked
      outside includePaths:
          admin/ — 20 style-bearing files (`--json` names each): 25 <style> blocks, 44 style= attributes, 46 colour literals
      outside includePaths; no resolver for .html:
          emails/welcome.html — 2 <style> blocks, 38 style= attributes, 70 px literals, 35 colour literals
          profile.html — 1 <style> block, 26 px literals, 14 colour literals, 1 font link
      excluded by excludePaths; no resolver for .vue:
          ui/legacy/card.vue — 1 <style> block, 9 px literals, 4 colour literals
      164 files looked at (git's file list); a file listed here is not read for the identity either
      fix: to have a file checked, put it under includePaths (dna reads stylesheets and JS/TS, not markup)
           to leave one out, add { "path": "<file or glob>", "reason": "…" } to "unscannedStyles.acknowledge"

$ dna start --force
…
  ℹ 23 style-bearing files (3 files, 1 directory) are not checked — run `dna doctor`
```

The rows are grouped by why a file is not checked, which is said once, on the group's
line; within a group they are in path order. A file of a type dna cannot read (`.html`
and the other markup types) gets a row of its own. Files of a type dna can read, which
are unscanned only because of where they are, get
[one line per directory](#one-line-per-directory). When the two differ, the count says
both: 23 files, shown as 3 file rows and 1 directory row. The row after the groups says
how many files were looked at and where the list came from; `--json` carries the same
check with a longer `detail` and `fix`, which spell out what the text leaves to this
section (which directories a walk skips, the markup types dna has no reader for).

**Which files are looked at.** Every file of the project with one of these extensions
that neither `dna check` nor `dna start` reads as a source:

| Kind | Extensions |
|---|---|
| markup | `.html` `.htm` `.vue` `.svelte` `.astro` `.mdx` |
| stylesheet | `.css` `.scss` `.less` `.pcss` |
| script | `.js` `.jsx` `.mjs` `.cjs` `.ts` `.tsx` `.mts` `.cts` |

- **The project's files** come from git when the project root is in a git work tree (it
  holds `.git`, or it is a package below the repository root and git lists at least one
  file under it): `git ls-files --cached --others --exclude-standard`, that is, tracked
  files and untracked files no ignore rule covers. Ignored files and build output therefore never
  appear, and a path with a `node_modules` segment is dropped even if it is tracked.
  git does not list the files inside a nested repository or a submodule: each one is
  counted under the doctor line as not looked at, and named.
  Outside a git work tree, or when git cannot be run or does not answer within 5 seconds
  (it normally takes well under one; past that it is stuck), the directory is walked instead,
  skipping dot-directories, `node_modules`, `dist`, `build`, `out` and `coverage` at any
  depth; a walk cannot know your ignore rules, so it may list a file git would not. The
  section says which of the two was used, and why if git failed. Neither listing
  follows a symbolic link.
- **A file is left out of the list when either tool reads it as a source**: `dna check`
  lints it ([in scope](#which-files-dna-reads-includepaths-excludepaths-tokensources), of
  a type dna has a resolver for); or `dna start` reads it for the identity (the same files,
  and a `tokenSources` match that is a stylesheet, a JS/TS file or a theme config). Both
  take the files under `includePaths` from one scope, so a stylesheet under `excludePaths`
  is read by neither and is listed, like a `.vue` file there. A file either tool reads is
  never listed, whatever it holds — nor is a file either tool reads through a symbolic link
  (a link inside an include entry, or an include entry that is one).
- **Why a file is listed** is on its line after `not checked:`, and each reason is true of
  that file: `outside includePaths`, `excluded by excludePaths`, `no resolver for .html`
  (or `the resolver for <ext> is unavailable`, with the file's own extension, when no usable
  `typescript` is found in the project or next to dna; that reason also lists an in-scope
  JS/TS file that carries styles, since nothing reads its style values without `typescript`,
  though `dna start` still reads the `var()` text of those it reads at all: not a
  `.mjs`/`.cjs`/`.mts`/`.cts` file under a `dist`, `build` or dot directory).
- This is about being linted and being a source for the identity. It is not a claim that
  dna never opens the file: for its `ghost-tokens` rule `dna check --audit` reads the
  resolvable files under the top-level directory of each `includePaths` entry
  (`node_modules` left out, `excludePaths` not applied), looking for token usage.

**What is counted.** Text patterns only: no HTML or CSS parser runs, so every number can
be redone by hand with a search.

| Count | In | Rule |
|---|---|---|
| `<style>` blocks | markup, script | each `<style …>` opening tag; the block's text runs to the next `</style` (or the end of the file) |
| `style=` attributes | markup, script | `style=` directly followed by `"…"`, `'…'`, `{{…}}` or `{…}`, where `style` is not preceded by a letter, digit, `_`, `-`, `.` or `$` (so `data-style=`, `el.style=` and `style = "…"` are not counted; `:style="…"` is) |
| declarations | stylesheet | each declaration value in the file (see below) |
| px literals | all | a number directly followed by `px` (`12px`, `.5px`, `0px`), counted only inside `style=` values and declaration values |
| colour literals | all | a hex colour of 3, 4, 6 or 8 digits, or the opening of `rgb(` `rgba(` `hsl(` `hsla(` `hwb(` `lab(` `lch(` `oklab(` `oklch(` `color(`, counted in the same places |
| stylesheet links | markup, script | each `<link …>` tag whose `rel` contains `stylesheet`, unless it is a font link |
| font links | markup, script | each `<link …>` tag whose `href` is a font URL and whose `rel` is not `preconnect` or `dns-prefetch` |
| font `@import`s | all | each `@import …` (to the next `;` or line end) that holds a font URL |
| `@font-face` | all | each occurrence of the text `@font-face` |

- **A declaration value**, in a `<style>` block or a stylesheet: with `/* … */` comments
  removed, the text after a `:` up to the next `;` or `}`, when no `{` comes first. So
  `#nav { color: #abc }` holds one colour (the selector is not a value) and
  `@media (max-width: 600px) {` holds no px literal.
- **A font URL** contains `font` or `typekit`, or ends in `.woff`, `.woff2`, `.ttf`,
  `.otf` or `.eot`.
- **Not counted:** class names (a `.tsx` file styled only with utility classes shows
  nothing here), named colours (`red`), unitless numbers (`fontSize: 12`), other units,
  and anything outside the places above. A zero count is not printed.
- **Style-bearing**, and so listed, is a file with a `<style>` block, a `style=`
  attribute, a font `@import`, an `@font-face`, or (a stylesheet) a declaration. A
  `<link>` alone does not make a file style-bearing: a page whose only style is a
  stylesheet or font link keeps its styles elsewhere and is not listed. The link counts
  are still printed on a file listed for another reason.

##### One line per directory

Stylesheets and scripts outside the scan are summed per directory, so a module you left
out of `includePaths` is one line, not one per component. Each such file belongs to the
**highest directory above it that lies wholly outside the scan**: no `includePaths` entry
is that directory, lies inside it, or contains it — or an `excludePaths` entry is that
directory or contains it (so it holds no file `dna check` lints and none `dna start` reads
from `includePaths`). The row gives the directory, how many style-bearing files it holds and their counts
added up; it sits under the reasons true of every one of them (a reason true of only some is
counted on the row: `; 1 of them excluded by excludePaths`).

- With `includePaths: ["ui/shared"]`, style-bearing files in `ui/admin/pages/` and
  `ui/admin/layout/` are one line, `ui/admin/` — not `ui/`, which holds the scanned
  `ui/shared`.
- A file directly in the project root, a file whose own directory holds an `includePaths`
  entry, and a file alone in its directory group are printed as file lines.
- A token source inside the directory does not keep it apart: it is read for its
  definitions only, and is not one of the files counted.
- `includePaths` entries are literal paths; a `*` is not expanded (and `dna doctor` names
  such an entry on its `scan-paths` line). An entry holding one (`packages/*/ui`) is taken
  here to reach anything under its leading literal directories (`packages`), so nothing
  there is called wholly outside the scan: those files are grouped by their own directory
  and no higher, and the line says so. With an entry that starts with a wildcard that
  holds for the whole project.
- Markup files are never part of a directory line, and neither are files that were not
  read.

**Limits.** Both are fixed, and the section says when one cut the reading short.

| Limit | Value | Why |
|---|---|---|
| file size | 256 KB | a page or stylesheet written by hand is rarely a quarter of this; past it a file is a bundle, a build or embedded data. A larger file is not read and is listed as `not read: 300 KB, over the 256 KB limit` |
| files looked at | 2000 | reading this many small files takes a few tenths of a second, which is what an advisory line can spend. Candidates are taken in path order; past the first 2000 the line says `N more were not looked at` |

A file that cannot be read is listed the same way (`not read: could not be read (EACCES)`).

#### Acknowledging (`unscannedStyles`)

A page that is deliberately off the system is acknowledged in the ds-lint config, with
the reason:

```json
{
  "unscannedStyles": {
    "acknowledge": [
      { "path": "profile.html", "reason": "a standalone page, not product UI" },
      { "path": "emails/**", "reason": "email markup, inline styles by necessity" }
    ]
  }
}
```

- `path` is a file, or a glob read by the `tokenSources` matcher: `*.html` (files directly
  in the root), `emails/*`, `emails/**`, `ui/**/*.vue`.
- An acknowledged file is no longer listed and no longer counted by `dna start`. The
  doctor line still says how many are acknowledged (`; 2 acknowledged`) and a row under it
  which (`acknowledged in the config, not listed: …`), and `--json` / `dna_doctor` carry
  each with its reason. When every file is acknowledged the line is `ok`.
- A glob covering every file of a directory line (`admin/**`) clears the line. One
  covering some of them leaves the line with the remaining files and their counts; a
  single remaining file is printed as a file line.
- An entry **without a reason** acknowledges nothing: the files stay listed and the entry
  is named. So is an entry that matches no listed file (the file is gone, is scanned now,
  or holds nothing that is counted), a path that is not a pattern dna reads (an unclosed
  `[`, a `\` at the end, a NUL character, an absolute path — named as such, with what to
  write instead), a repeated path, an entry that is not
  `{ "path", "reason" }`, and an unknown key. Any of these makes the line `warn`, and is
  named on a `config:` row. With no identity yet a malformed `unscannedStyles` key is
  still reported (it is the one thing the check says then); a well-formed key, or none,
  prints nothing until `dna start` has run.

`dna start` (and `--force`) prints one line, ``ℹ N style-bearing files are not checked — run `dna doctor` ``,
only when at least one file is unacknowledged. A project with no such file and no
`unscannedStyles` key prints nothing new anywhere: no doctor line, no pointer.
`dna doctor --json` and `dna_doctor` carry the section as `unscannedStyles` on the
`unscanned-styles` check: `{ configured, source: "git" | "walk", gitError, unreadableDirs,
projectFiles, candidates, examined, notExamined, limits: { maxFiles, maxFileBytes }, files:
[{ path, kind, counts, reasons, group }], groups: [{ path, files, counts, reasons, also:
[{ reason, files }], fallback }], notRead: [{ path, kind, why, reasons }], acknowledged:
[{ path, by, reason }], problems }`. `files` holds every unacknowledged style-bearing file,
whatever the text shows; `group` is the directory line it is under (`"admin/"`), or `null`. `candidates` is how many unscanned files of a listed
type were found, `examined` how many were looked at, `notExamined` how many were past the
file limit; `counts` holds every count for the file's kind, zeros included.

## MCP server

`dna mcp [--cwd=dir]` runs a standalone MCP server that exposes `dna`'s findings as
structured data to an MCP client (an AI IDE/chat), instead of a human reading CLI
output. `--cwd` sets the project root to operate on; it defaults to the MCP client's
workspace root, else the server process's own `cwd`. Independent of the `@calibrate-ds/
cli` MCP server — no shared code, no shared process.

**Agents working in a repository you do not trust.** `dna mcp` runs the project's theme config on a `dna_check`, `dna_doctor`, `dna_resolve` or `dna_start_preview` call, like the CLI. Register a dna installed outside the repository with the flag: `npm i -g @calibrate-ds/dna` (run outside the repository), then `claude mcp add dna -- dna mcp --no-exec-config`. Do not use an `npx` entry: the client starts it in the repository, and npx reads the repository's `.npmrc`. The flag is a ceiling for the server: a call that passes `execConfig: true` still runs nothing from the project's config, and its result says so in one extra line naming the flag. Do not approve a `dna` server defined in the repository's own `.mcp.json`. See [Security](#security).

A call's theme config is loaded where the CLI loads it: in the project root. When the root a
call runs on is not the server's own working directory, the config is imported and evaluated
in a child process started in that root (the server never changes its own directory, since
calls can overlap), so a `tailwind.config.js` that reads `theme.json` by a relative path reads
the project's file, as `cd <root> && dna check` does. The answer is reused while the config's
bytes are unchanged; the first load of given bytes costs about 75-140 ms. A config whose top
level calls `process.exit()` there ends that child, not the server, and is a named
`config-load-error`; so is one whose top level alone takes longer than 30 s (the same backstop
as the worker's import), and that child is stopped. After the import, the theme functions are
evaluated under the worker's own limits ([Where the functions run](#where-theme-functions-run)),
so a slow top level is not counted twice. The root may be relative (`dna mcp --cwd=web`, a
relative `cwd` argument): it is resolved from the server's directory first. No child outlives
the server: when it exits, or is ended by SIGTERM, SIGINT or SIGHUP, it stops any child still
running, and still ends by that signal; if it is killed outright (SIGKILL), the child notices
its parent is gone within about a second and ends itself, even while project code is running
(tested on macOS; on Windows the child checks that its parent's process still exists, which is
not tested).

A `dna mcp --cwd` that names no directory (missing, or a file) is one named error on stderr, exit 1,
and the server is not started (`dna mcp: --cwd "web" (/home/me/web): no such directory — the server
was not started …`).

The project a call runs on is chosen in this order: the tool's own `cwd` argument, then
`--cwd`, then the client's first workspace root — asked for only if the client declared
the `roots` capability, and waited for at most 3 seconds — else the server's working
directory. A client that answers later is not lost: the next call uses its root, and a
changed workspace (`roots/list_changed`) is asked for again. A result produced on the
server's working directory because a roots-declaring client gave no usable root carries one
extra text item that names the directory and says why (no answer, an error, no roots, a
root that is not a local path, or one naming a directory that does not exist on this
machine), so a pass is never silently about the wrong project. A root whose `uri` is a bare
absolute path (`/home/me/app`) rather than a `file://` URI is used as that directory.

The server is one long-lived process, which matters in two ways the one-shot CLI never
meets:

- **It re-reads an edited theme config.** A `tailwind.config.*` is imported again
  whenever its bytes have changed since it last loaded — and only then — whatever kind
  of file it is. What stays as first loaded until you restart the server is everything
  the config *imports*. See
  [a config edited while `dna mcp` runs](#a-config-edited-while-dna-mcp-runs).
- **An error nothing caught does not end it — and a client that has gone does.** A tool
  that throws is answered as an MCP error result. An error *outside* a tool's own call —
  a promise rejected with nobody holding it, or a throw from a timer, in project code
  dna executes (a theme config, a `cn()` helper) or in dna itself — would by Node's
  default print a stack and exit, after which every call fails with a closed transport
  and no reason. The rule:

  - **Reported, not fatal** — every uncaught exception and unhandled rejection except
    the ones below. One block on stderr (`dna mcp: unhandled promise rejection —
    reported, not fatal; the server is still running:` / `dna mcp: uncaught exception —
    …`, then the stack), and the server keeps serving: a read-only detector holds no
    state a half-finished call could corrupt, since every call re-reads the project.
    A failed write of the project's own — a config that hits `ENOSPC` on a file it
    writes, an `EPIPE` from a pipe it opened — is one of these while the protocol
    streams are alive (up to 0.2.21 any error with `syscall: 'write'` ended the server).
    The first 3 occurrences of one error (same kind, same type, same stack frames — the
    message is not compared, so `throw new Error('x' + n++)` is one error) are printed
    in full; after that they are counted and the count is printed at most every 10
    seconds. And whatever the errors are, at most 10 such lines are printed per 10
    seconds; one line at the end of those 10 seconds says how many were not. A config
    that throws from a `setInterval` cannot flood the log.
  - **Fatal** — the server exits 1:
    - the protocol streams themselves: an `error` event on stdout (one line on stderr,
      `dna mcp: the protocol stream (stdout) failed (EPIPE) — the client has stopped
      reading; the server is exiting`), an `error` event on stderr (no line: there is
      nowhere left to write it), or an uncaught error whose code is `EPIPE`,
      `ERR_STREAM_DESTROYED` or `ERR_STREAM_WRITE_AFTER_END`, or any failed `write`,
      while stdout or stderr is destroyed or ended — the client is gone, and reporting
      it would be another write to the same dead stream;
    - a stack overflow (`RangeError: Maximum call stack size exceeded`) and an
      out-of-memory error (one line on stderr, with the stack);
    - **a request line larger than the transport accepts.** The MCP SDK's stdio
      transport (1.30.0 and later) holds at most 10 MB of one line; past that it stops
      reading, and neither that request nor any later one can be answered. The server
      prints `dna mcp: a request exceeded the stdio transport's limit (ReadBuffer
      exceeded maximum size of 10485760 bytes) — the transport has stopped reading, so
      neither that request nor any after it can be answered; the server is exiting` and
      exits 1. (Up to 0.2.21 it exited 0 with nothing on stderr, with the client's
      stdin still open.) A line that is not JSON, and every request under the limit,
      are handled as before.
  - **stdin ending** means the client has exited. The server answers every call still
    in flight, hands what it has written to stdout, and exits 0 — also when project
    code holds a timer that would otherwise keep the process alive. (So
    `printf '<requests>' | dna mcp` still gets all its answers.) Every request must end
    with a newline: if stdin ends in the middle of a line, that last line is **not**
    processed (it may be a request cut off by a client that died mid-write). The
    server answers the calls before it, prints one line — for a cut-off `tools/list`,
    `dna mcp: stdin ended in the middle of a line — 46 byte(s) after the last newline
    (starting "{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/list\"}") were not
    processed: every request must end with a newline; the server is exiting` (at most
    the first 60 characters are quoted) — and exits 1. (Up to 0.2.22 it exited 0 with
    nothing on stderr.) Text after the last newline that is only spaces, tabs or
    carriage returns is not a request and changes nothing.

  stderr is where an MCP client collects a server's log; the tool payloads do not carry
  these lines.
- **Project output goes to stderr, not to the protocol stream — with limits.** Code the
  server executes (a theme config's top level, a theme section function, a timer either
  starts) may call `console.log` / `console.info` / `console.table` or
  `process.stdout.write`; the server sends all of that to **stderr**, and only the
  transport writes to stdout. (Up to 0.2.21 it landed on the JSON-RPC stream as a line
  that is not JSON.) This holds during tool calls too, overlapping ones included: dna
  keeps its own printed output out of the stream per call, without touching
  `console.log`, so a project line is never dropped, never taken into a tool's result,
  and never held back after the calls end. (Up to 0.2.22, during a `dna_inventory`,
  `dna_similar` or `dna_check` call, project `console.log` output was discarded or taken
  into dna's own buffer, and after overlapping calls it could stay discarded for the
  rest of the server's life.) What this does not cover:
  - writes that bypass `process.stdout.write` — `fs.writeSync(1, …)`, the stream's
    internals (`process.stdout._write`), a child process started with stdio `'inherit'` —
    still reach stdout and corrupt the stream;
  - if the client closes the server's stderr, the next project `console.log` ends the
    server with exit 1 and no line (there is nowhere to write one).

| Tool | What it does |
|---|---|
| `dna_check` | Run `dna`'s design-system conformance check and return the findings as structured data (rule, severity, file, line, value, and an optional "what would satisfy this" hint) — the same findings `dna check` prints to stdout and logs to `.dna/log.jsonl`. Also returns `steps` — one entry per step (`lint`, `cn`, `render`, `manifest`) reporting what it actually verified: `cn`'s status is `pass`/`fail` (with `pairs` checked, and on `fail` the `failingPairs` cn is dropping) / `no-op` (`cn.module` not configured — reason `cn-not-configured`) / `unavailable` (the project's cn() helper couldn't be loaded at all — one of the five `cn-deps-missing`/`cn-import-not-found`/`cn-syntax-error`/`cn-no-export`/`cn-load-failed` reasons, no stack trace) / `not-run` (excluded via the `only` input). Takes optional `config` (ds-lint config path, mirroring `dna_doctor`'s `config` and the CLI's `dna check --config` — reaches the `cn` step too, matching #214/#215) and `only` (an array of `lint`/`cn`/`render`/`manifest`) inputs — `only` mirrors the CLI's `--only` **exactly**, including `lint` itself: excluding `lint` here reports `steps.lint.status === "not-run"`, and `findings`/`summary` hold the findings of the steps that ran — with `only: ["manifest"]` the manifest step's (a `manifest-no-screen` warning included), with `only: ["cn"]` an empty list and zero counts when cn passed or failed (cn reports through `steps.cn`, never as findings). A step ran when its status is `pass` or `fail`: when no step ran — every step excluded, or only steps that were `no-op`/`unavailable` (`only: ["manifest"]` with no manifest config) — `findings`/`summary` are absent, never an empty list standing in for a check that did not happen. If every step is excluded, `status` is `"no-op"`, never `"pass"` — nothing ran, so nothing passed. `only` omitted runs every step, and the payload is otherwise unchanged from before this field existed. A `tailwind.config.*` that was not read is on every step that built the token model: `skipped.configLoad` (lint), `steps.cn.configLoad`, `steps.render.configLoad` — each `[{ file, reason: "config-load-error" \| "config-not-read", detail }]`, absent when every config loaded — so a call with `only: ["cn"]` reports it too. `unreviewedValues` (`{ total, counts, summary }`) is present when the identity holds [unreviewed values](#unreviewed-identity-values) — a count only, `dna_doctor` has the list; it never affects `status`. `typescript` says which copy read the JS/TS files (`{ version, origin: "project" \| "dna install", file, note? }` — `note` when the project's own copy could not be used — or `{ version: null, origin: null, reason }` when none could), whenever lint ran past the identity check. Detector only: this never edits source, config, or anything outside `.dna/` — use the returned findings to make your own edits with your own tools. A finding with exactly one exact token answer — the rewrite [`dna check --fix`](#dna-check---fix--exact-token-rewrites) makes — carries `fix`: `{ file, line, column, from, to }` (replace the text `from`, which starts at that 1-based line and column, with `to` — the line is numbered as the file's findings are, and in a `className` written over several lines it is the token's own line; a BOM is not counted as a column); a finding without one has no exact rewrite. |
| `dna_inventory` | Return `dna`'s current component inventory (name, props, one-line "use when" description, file path) as structured data — the same data `dna inventory --json` prints. Check this before building a new component: a component that looks missing may already exist under a different name. Each entry also carries `descriptionSource`: `own` (the component's own JSDoc/comment), `file` (fell back to a file-level header comment), or `none` (no description found anywhere), and `kind`: `component`, or `re-export` with `source`/`sourceName` (and `resolvesTo` when it leads to a local component); `alsoExportedFrom` names the barrels that re-export it. `skipped` (exports and files not listed, with the reason) and `missingDirs` (`inventory.dirs` entries that read nothing) are present when non-empty — see [The component library](#the-component-library-what-dna-inventory-and-dna-similar-read). Read-only — this tool never writes anything. |
| `dna_similar` | Run `dna`'s structural duplication check and return the findings as structured data, each tagged with `kind`: `"rebuild"` (a hand-rebuild of an existing component — file, line, matched component name/path, score) or `"clone"` (a net-new shape repeated across files with no backing component — size and the list of occurrences to extract). Same findings `dna similar`/`dna similar --audit` prints. Call this (alongside `dna_inventory`) before writing new component code: it catches reinvention that slips past a name-only inventory check, and net-new shapes being cloned across files. `reexportsWithoutShape` (`{ count, names }` — inventory re-exports whose hand-rebuild cannot be detected) and `missingDirs` are present when non-empty. Detector only. |
| `dna_resolve` | Reverse-lookup a raw design value to the project's identity token(s): given a colour (hex like `#2E7D32`, or `rgb()`/`rgba()`/`hsl()`/`hwb()`/`oklch()`/`oklab()`/`lch()`/`lab()`/`color()` — see [Colour forms](#colour-forms)) or a length (e.g. `16px`, `1rem`), returns the matching token name(s) labeled by axis — a value on multiple scales (e.g. both a spacing step and a radius step) reports **all** of them, never one, a size held by several type, radius or spacing tokens (or a font family held by several `fonts` entries) returns every holder, one match each, sorted by name, and a colour held by several palette entries returns every name (sorted), whether an entry stores it as hex, an opaque 8-digit hex, `hsl()`, or `rgb()`/`rgba()` with commas or spaces; a translucent value (`rgba(51,102,153,0.5)`, `#33669980`) is not the opaque colour. A CSS custom property of the token sources that holds the length is a match too: `token` is its real name (`--space-2`), `axis` is `null` when the name does not say what the length is for, with `value`, `context` and `otherValues`. A length only seen in usage has `seenInUsage` and no token name; that one and a `not-a-token` length have `checkFlags` (see [Lengths declared as CSS variables](#lengths-declared-as-css-variables)). The same lookup `dna resolve <value>` prints. Call this **before** writing a raw literal pulled from a design/frame, so you author with the token instead of a hardcoded value — the proactive counterpart to `dna_check`. Tri-state and honest: `resolved`, `not-a-token`, `no-identity`, or `invalid`. Carries `configLoad` (`[{ file, reason, detail }]`) when a `tailwind.config.*` among the token sources was not read — the answer then covers only what `.dna/identity.yaml` records. A `not-a-token` colour or length carries `near` (the tokens and steps it is close to, a hint and never a match — see [Near matches](#near-matches-nearmatch)) and, when a `nearMatch` config value is not used, `nearMatchProblems`. Detector only — never writes. |
| `dna_doctor` | One-screen integration status — the same checks `dna doctor` prints, as structured data: `{ checks: [{ id, status, detail, fix }], summary: { ok, warn, missing, unknown } }`. `status` is `ok` (nothing to do — never carries a `fix`), `warn` (present but not right — action recommended), `missing`, or `unknown`. `fix` names the one command/edit for a `warn`/`missing` line, or is `null` when nothing needs fixing. The `typescript` check carries `typescript` (as on `dna_check`). The `identity` check additionally carries `duplicateKeys` (`[{ block, key, rule, used: { line, value }, occurrences }]`) when the identity has a key written twice. It carries `unreadText` (`[{ line, rule?, kind, text }]`) when the identity holds text the parser does not read. A ninth check, `theme-config`, is present only when a `tailwind.config.*` could not be loaded (`warn`, with `themeConfig: { file, reason, detail }`) or a further one matched and was not read (`warn`, with `themeConfigsNotRead`). An `unreviewed-values` check is present only when the identity holds [unreviewed values](#unreviewed-identity-values) (`warn`, with `unreviewedValues: { total, counts, ignored, values: [{ axis, value, entry, count, why, keep, sites, ignored, bare, files, firstUse }] }`). A `review-notes` check is present only when the identity's REVIEW notes disagree with that rule (`warn`, with `reviewNotesStale: { total, extra, missing }`, each a list of `{ rule, name }`; fix `dna start --force`). An `identity-health` check is present only when the identity has a [health note](#identity-health) or the config sets `identityHealth` (`warn` or `ok`, with `identityHealth: { configured, thresholds, overridden, notes, acknowledged, problems, alphaSkipped }`). An `unscanned-styles` check is present only when a [style-bearing file is neither checked nor a source for the identity](#style-bearing-files-dna-does-not-scan) or the config sets `unscannedStyles` (`warn` or `ok`, with `unscannedStyles: { configured, source, gitError, unreadableDirs, projectFiles, candidates, examined, notExamined, limits, files, groups, notRead, acknowledged, problems }`). A `contrast` check is present only when the identity has a [`pairs` block](#contrast-pairs) (`warn` or `ok`, with `contrast: { pairs, problems, counts }`). Takes an optional `config` input (ds-lint config path, relative to the project root) that the `rules` check reads from — mirrors `dna doctor --config`, and reads the config through the same `loadConfig` `dna check --config` uses: omitted reads the default `ds-lint.config.json` (missing is fine), an explicit path that doesn't exist reports the `rules` check as `missing`, naming the path. Read-only and advisory — never fixes anything or writes anything. |
| `dna_start_preview` | Preview what `dna start` would extract and write — the palette (declared + observed-in-usage), type scale, spacing grid/scale, radius scale/idioms, Tailwind color families, and per-rule provenance annotations — as structured data, WITHOUT writing anything to disk. Use this to show a user what `dna start` is about to set up before they run it themselves. `skipped` (`{ count, byReason, files: [{ file, reason, detail }] }`) names everything the extraction looked at and did not put in the draft — an unreadable or unparseable file, a custom property with an unclassifiable value or an unsupported name, an observed colour it could not name (with `ignored` when a `ds-lint-ignore` already covers some of its sites); for a token or a value, `file` holds the token name or the value. `redefinedTokens` lists every custom property declared with more than one value (the draft holds the last one declared outside the declared [dark-mode variant](#dark-mode-the-dark-value-is-never-the-default); `darkModeVariant` says what that rule did). Both are absent when there is nothing to report. With a theme config that could not be loaded, `notesNotReevaluated` (`[{ rule, axis, name, value, note: "present" \| "absent" }]`) lists each adopted type / spacing entry the scan did not see — its "not seen by the static scan" note, or the lack of one, is the previous run's. With `force: true` over an existing identity, `forceDiff` (`{ lines, diff }`) is the diff `dna start --force` would print against the identity on disk: `lines` exactly as the run prints them (every row, as with `--all`) and `diff` the same comparison as data (per axis `added` / `removed` / `valueChanged` / `valueReformatted` / `provenanceChanged` / `annotationChanged`, and the hand-written notes and comments it would not carry forward) — one computation, shared with `dna start --force`; absent without `force` or with no identity on disk. `identityContent` is the file exactly as `dna start` would write it — with `force` over an existing identity, in that file's own line endings, BOM and final newline — and `fileForm` (`{ eol: "\n" | "\r\n" | "\r", bom, finalNewline }`) states that form (LF, no BOM, a final newline with no file on disk); `eolNormalised` (a count) is present when the file mixes CRLF and LF and would be written as LF. The call can take a minute or more on a large project: it reads the whole codebase and executes the theme config. Preview only: `dna start` itself (CLI, user-initiated) is the only thing that writes. |

Every tool is detector-only — none of them ever write source, config, or anything
outside `.dna/`; a calling agent uses the returned findings to make its own edits with
its own tools. `dna_check`'s payload also folds in the optional `render`/`figma`
sub-checks (rendered conformance, structural manifests) when those peers are installed
and configured, matching the CLI's own `dna check` behavior. The payload is the document
`dna check --json` prints (one builder; `audit` defaults to true here): `schema`,
`exitCode`, `stepResults` and each finding's `kind` and `message` are described under
[`dna check --json`](#dna-check---json--a-machine-readable-result). `exitCode` follows
[Exit codes](#exit-codes): it is 2 when dna was expected to read something and could not,
with `nothingChecked` naming the step and the reason; the `allowEmpty` input
(`dna check --allow-empty`) makes it 0.

Those sub-checks also report themselves in an additive `steps` object, so zero findings
from a step is never mistaken for "it passed" — the tri-state rule applied to the surface
agents actually read:

```jsonc
"steps": {
  "render": {
    "status": "pass",        // "pass" | "no-op" | "fail" | "unavailable" | "not-run"
    "routes": { "configured": 3, "passed": 3, "failed": 0, "notVerified": 0 },
    "checked": 29,           // elements verified — the number in the CLI's ✓ summary line
    "notices": ["⚠ …"]       // present only when there were any
  },
  "manifest": { "status": "no-op", "reason": "no-config" }
}
```

Both keys are always present. `unavailable` means the optional module is not installed;
`not-run` means the step was never reached (no identity on a call that runs lint, `reason: "no-identity"`; or the config could not be read on a call that runs lint, `reason: "config-not-found"` or `"config-invalid"`, with `status: "error"` and the message naming the file; or `only` left it out; or an earlier step reported no identity, `reason: "no-identity"`). A call whose `only` leaves lint out runs its steps as `dna check --only=…` does, even with no identity or a ds-lint config that cannot be read: each says what it found (cn and render report `no-op` with `reason: "no-identity"` and the steps after them are `not-run`; a manifest step alone checks its manifests; cn fails on a ds-lint config it cannot read).

`reason` names *which* no-op it was, and — for a failure the step could not even start —
which one. It is present on every `no-op`, and on a `fail` that never got as far as
inspecting routes. It is **absent** on a `pass`, and absent on a `fail` produced by the
routes themselves (identity violations, or routes that could not be inspected): there the
`routes` counts and the findings say what happened, so there is nothing a single word
would add. Values — for `render`: `no-config`, `no-identity`, `unresolvable-base`,
`no-changes`, `no-puppeteer-core`, `no-chrome`, `no-routes`, `invalid-host`,
`invalid-routes`, `every-route-redirected`, `no-token-classed-elements`, `no-route-verified`,
`port-occupied`, `child-exited`, `not-ready`, `could-not-run`; for `manifest`: `no-config`,
`no-manifests`, `typescript-unavailable`, `screen-not-found`. `notices` carries lines the
step printed that are neither findings nor its status (the port-teardown backstop's
skip/left-alone lines, colour tokens the render probe could not verify).

`dna_check`'s payload also conditionally includes a few purely-informational fields —
present only when they apply, absent otherwise, and never affecting `status` or exit
code: `ruleWarnings` (config `rules` keys that match no known rule, so they do nothing),
`rulesNotRun` (`[{ rule, reason, detail, unchecked }]` — `unknown-utility` or
`contradicting-utilities` had classes to check and could not run; see [Utility
classes](#utility-classes-unknown-utility-and-contradicting-utilities)),
and `malformedLedgerLines` (one entry per invalid-JSON line found in
`.dna/decisions.jsonl` this run — e.g. an unresolved git merge conflict marker — the
same non-failing warning `dna check` prints on stdout; the line itself is left as-is,
never rewritten or dropped).

One conditional field **does** set `status`: `writeFailures` (`[{ file, what, detail }]`,
`what` one of `log`, `ledger`, `ledger-read`, `state`), present only when a write of the
log, the ledger or the state failed, or the ledger could not be read. `status` is then
`"error"`, whatever the findings say; see [`could not write`](#could-not-write).

`findings` holds at most 1,000 lint findings of each severity (errors first, then
warnings, each in the order lint found them). When a run has more, the payload carries
`findingsTruncated`: `{ limitPerSeverity, omitted: { errors, warnings }, log, runId,
message }` — how many findings of each severity are **not** in `findings`, and the log
file and `runId` under which every one of them is recorded. `summary` always counts all
of them, so `summary.errors` can be larger than the number of error entries in
`findings`. The key is absent when `findings` is complete.

To make this self-serve for an agent working in a consumer project, `dna start` (and
`dna start --force`) proposes a short, delimiter-scoped instruction block for that
project's own `CLAUDE.md`/`AGENTS.md` — written on a yes at its prompt, with `--yes`, or
by `dna agent-block` (a non-interactive `dna start`, such as one run by an agent, only
prints it; see [What `dna start` asks before writing](#what-dna-start-asks-before-writing)) — telling a coding agent to call `dna_inventory`/
`dna_similar` before creating a new component, `dna_resolve` before writing a raw value
pulled from a design/frame (to author with the token instead of a literal), and
`dna_check` after editing a design-relevant file — on its own initiative, no manual step
required from the human,
as long as `dna mcp` is configured as an MCP server in the agent's client. This is a
cooperation convention, not an enforcement guarantee — `dna hook install`'s pre-commit
hook remains the real backstop regardless of whether an agent follows it.

If that block is ever lost (a hand-edit, a merge conflict, a regenerated convention
file), restore it with `dna agent-block` — a cheap, standalone command that does the
same delimiter-scoped insert/replace `dna start` does, without re-extracting an
identity. `dna check` also warns (non-failing) when an identity exists but neither
`CLAUDE.md` nor `AGENTS.md` carries the block, so this never goes silently missing.

`dna check` separately warns (also non-failing) when `.dna/identity.yaml` exists in a
git repo but is untracked or git-ignored — an ignored one names the rule git names (`git
check-ignore -v`: the pattern, its file and line, such as a broad `.dna/` rule, see #93 below,
or a `.gitignore` above a monorepo package that ignores the package), and doctor's
`identity-tracked` fix says what to change in it; an identity that lives on only one machine
means CI and everyone else's `dna check` is checking nothing shared.

## CI / Team Usage

### What to commit

`.dna/` holds four files with genuinely different commit semantics — treat them
asymmetrically, not as one directory to gitignore wholesale:

| File | Commit? | Why |
| --- | --- | --- |
| `.dna/identity.yaml` | **Commit** | The shared design-system record — the whole team reads the same palette/scales/families. Not derived output; it's a record, never overwritten without `--force`. **Hand-maintain it after the first `dna start`.** `dna start --force` is a full re-extraction that **merges with what is already in the file** — it does not start blank. **Values** are always re-derived from source. Everything below survives it. (1) **Provenance other than `from: code`** — `dna allow` adoptions, `from: figma`, `from: design`, anything you recorded by hand, unless a seed rule governs the entry (5), and except on the observed scales (`spacingObserved`, `fontSizeObserved`), which are always `from: code` — kept verbatim on all four axes and on the `spacing:` grid line, value *and* `from`/`at`/`reason`, even when the fresh scan no longer observes the value (it is then annotated `adopted; not seen by the static scan (may be used from data or dynamically) — delete only if obsolete`, which deliberately does not claim the value is unused — a static scan cannot see a colour held as data and rendered dynamically). (2) **Hand-written `reason:` text** on a `from: code` entry — carried through, including when the value changed, where the diff additionally flags it as possibly out of date rather than deleting it, and when a glob seed rule claims the entry (a glob has no reason of its own to put in its place: the entry gets the glob's `from` and keeps your reason). (3) **Hand-written trailing `# comments`** — on **every** entry axis (palette / type / spacing / radius / `declaredScale` / `spacingObserved` / `fontSizeObserved`), on `families.allowed` items, `radiusIdioms` labels and `history` lines (a `history` comment stays with its line, matched by the line's own text, so two seed lines for one rule each keep their own), and on the lines that carry no entry: a block's key line (`palette:`, `  type:`, `forbidden:`, `families:`, `  allowed: []` …), the `spacingScale: [...]` array (whether or not the run changes the array) and the `- pattern:` items — preserved verbatim. Where the key line already carries a note of dna's own (`spacingScaleAdopted:`, `radiusIdioms:`, `intent:` …), text you append to that note stays attached to it, and a comment you write in its place is kept with dna's note re-attached after ` · ` (the diff names the re-composed line). `dna allow` keeps these comments too (and, on the `spacingScale: [...]` line, an item that is not a number — kept, after the numbers — and text before the `[` or after the `]`, while it adds its number). `dna allow spacing` updates the one `spacingScale` line dna reads, wherever the brackets are on it; a `spacingScale:` line dna does not read (no `[…]`, indented by a tab or by more than two spaces, or at column 0 outside `scales:`) is refused with its line number and nothing written, never answered with a second line. A `spacingScale:` line inside `intent:` or `pairs:` is your text there, not a setting, and is never a reason to refuse. It writes the numbers as dna reads them — sorted, `, `-spaced, `12px` → `12`, `08` → `8`, a duplicate removed — and says in one `note:` line which items it re-spelled or removed. The one that cannot be kept is a comment on a line the rewrite no longer has (a block that became empty, the second copy of a key line written twice): it is named, with its line number and text. A standalone comment line sitting **above a block's first entry** is kept too, re-emitted at the top of that block; one that belongs to no block dna re-writes (above the first section, between blocks, or trailing the file) cannot be — and is not silently dropped either: the diff names the exact line and says where to move it to keep it. When a generated review note also applies, your comment comes first and the generated note is appended after ` · ` (`# keep: deliberate one-off · seen 3× in usage — REVIEW: token or delete`); on the next run that generated half is recognised and replaced, never accumulated. (3b) **`intent:`** — every line under it is written back **byte for byte**: items, their trailing comments, a multi-line item's continuation lines, trailing spaces, and the blank lines and comment lines (at any indent) that sit between two of its lines — a blank line inside a `- |` block scalar is content and stays. What follows the block's last line is not part of it: a blank line there is removed like any other, and a comment at column 0 or 1 there is reported like any other standalone comment. The key line keeps whatever you typed after the colon; its trailing comment is handled like any other key line's (above). It is recorded, never enforced, and dna does not interpret it; replace the `[]` on the generated `intent: []` line with a list (`intent:` then `  - "…"` lines) — a list left under `intent: []` is kept as well. (4) **`at` stability** — an entry whose value did not change keeps the date it was set. `at` moves only on a new entry, a changed value or changed authority, so re-running `--force` on an unchanged project on a later day is byte-identical and reports "identity unchanged" instead of re-stamping every line with today's date. (5) **Seed authorship** from a configured `provenanceSeed` is re-applied on every extraction to the entries it governs — an entry holding exactly what its rule stamps — `from`, `at` and `reason` under an exact rule, the `from` alone under a glob (see [`from`, seed rules and hand fixes](#from-seed-rules-and-hand-fixes)) — so a seed-governed entry is re-derived from the seed file rather than frozen (the seed file, not this file, stays authoritative for those), and an edited seed `reason` replaces the one recorded here, with the diff naming both. A seed-governed entry's **value** is re-derived from the code like a `from: code` one. An entry whose `from` you changed (or, under an exact rule, its `reason`, or its `at` where the rule stamped one) is your **hand fix**: kept verbatim, value included, the rule not applied, and the diff says so. A glob rule stamps a token it newly matches (new on the run, or recorded `from: code` before the glob was added) with its `from` and that day's date, never its own `at` or `reason`; a reason the entry already holds is kept. Remove a seed rule later and the entry it governed does **not** revert to `from: code` — it becomes a preserved entry as-is, since this file is then the only remaining record of that authority. What is **not** kept is a value you edited by hand while leaving the entry marked `from: code`, or while leaving a seed-governed entry's stamp as its rule wrote it (`from`, `at` and `reason`; under a glob, its `from` — a reason you add or edit there does not pin the value) — indistinguishable from a fresh observation by construction, so it is recomputed away. **Change `from` when you change a value by hand** (and add an `at` and a `reason`) and the edit becomes permanent. The bare `scales.spacingScale` array has no per-value `from`: where a loaded `tailwind.config.*` declares a spacing scale the array is re-derived from it (a value typed into the array is removed and named in the diff); where none does, the array is left as it is (see [`off-grid-spacing`'s scale sources](#off-grid-spacing-scale-sources)). On every axis, **`dna allow <axis> <value> --why "…"` makes a value that is already on the scale permanent**: it records the adoption even though the value is already legal, and an adopted entry is never removed. Likewise, a seed-governed entry (one still holding its rule's stamp) that is no longer observed in source is re-derived to nothing and disappears — and if it carried a hand-written note, the diff reports it by name as `- <entry> … (had a hand-written note: "…")`, never silently. Every `--force` run over an existing identity prints a diff — entries added, removed, value-changed, **value-reformatted**, provenance-changed and annotation-changed, per **every** axis the file has (palette, type, radius, spacing, `declaredScale`, `spacingObserved`, `fontSizeObserved`, `radiusIdioms`, families and `history`, each listed even when unchanged) — and says "identity unchanged" explicitly when it changed nothing, so nothing moves silently. When no entry changed but the bytes did, the line says exactly what moved: `identity unchanged (3 lines re-formatted (2 re-ordered, 1 re-quoted or re-spaced), no content change; 1 review count re-derived)`. *Re-ordered* is a line put back in the order dna writes (a hand-added entry placed elsewhere in its block, or a block an older `dna allow spacing` wrote at the end of `scales:`); *re-quoted or re-spaced* is an entry re-spelled in dna's own form (`from: "code"` → `from: code`, `from: figma` → `from: "figma"`, `value: 14` → `value: "14"`, `{value: "x",from: y}` spacing); a stray blank line is counted as removed. None of those is a loss, and none is reported as one. **What `--force` does not write back is named, never only counted.** Text in the file that dna does not read is listed under the diff, on every run — whether or not an entry also changed — one line per piece, with its line number in the file as it was on disk (the `-` side of a `git diff`) and the text itself: `not carried forward — 2 pieces of text in the file on disk that this run did not write back (line numbers are in the file as it was on disk):` then `- line 31 (scales.type.step-16): text after the entry's closing brace: "# keep me"` (with the hint that a comment needs a space before its `#`) and `- line 33 (scales.type.display): a field dna does not carry: "owner: "sam""`. The kinds: text after an entry's closing brace (`}# note`); a field dna does not carry (an empty `owner:` included — the key is text someone typed); the earlier copy of a field written twice **with a different value** (the last is the one read, and the line says which); a line dna does not read at all (an unknown top-level key or `scales:` key and the lines under it, an entry with no `{ value: … }` map, the earlier of two `spacing:` lines); a hand-added `forbidden` pattern (dna writes its own three and enforces nothing from that list); a `spacingScale` item that is not a number; a value with no px (`"50%"`, `"1.5em"`) on a `type` / `radius` / observed entry the rewrite does not keep; text after a block key's colon; the dropped line of a duplicated key when it carries a `reason` or a provenance other than `code`; and a comment on a line the rewrite no longer has. A run that lists any of these is not "identity unchanged". Each list under the diff (the not-carried-forward pieces, the standalone comment lines, the last-resort lines) shows its first 8 rows and then `… and N more`; the heading keeps the full count, and `dna start --force --all` lists every row. The same text is named **before** any `--force`, too: `dna doctor`'s `identity` line lists each piece with its line number and text (the first 8, then `… and N more`; `unreadText` in `--json` / `dna_doctor` holds them all), and `dna check` prints one line with the count and the first line number (`⚠ identity: 3 pieces of text in .dna/identity.yaml dna does not read (the first on line 28) — …; dna doctor lists them`, `identityUnreadText` on the result and in `dna_check`), never changing the exit code. A value with no px and a line under `pairs:` are named where they already are, not again. A re-spelling is never in this list: `tier: "semantic"`, a field written twice with one value (`reason: "x", reason: x`) and an empty field dna knows (`reason: ""`) are the same entry written another way, and are reported as a re-quoted line. **Every older report of removed or replaced text carries its line number too**, in the same file-on-disk numbering: a removed entry or list item (`- step-99: 99   (from: code, at: …)  (had a hand-written note: "…") — line 36 on disk`, which is also where text glued to a family, idiom or `history` item shows up, since the glued text makes it a different item), a `reason` / `tier` / `resolves` / comment change on an entry (`~ step-20: tier "semantic" → (none) — line 35 on disk`), a reason a seed rule replaced, and a standalone comment line that was not carried (`- line 31: comment line not carried forward …`, `- line 6: comment line above the first section not carried forward …`, `… leading comment line not carried forward (line 41 on disk): …`). **Quoted text round-trips exactly.** A `reason` (or any quoted value) is written with JSON-style escapes (`\t`, `\n`, `\r`, `\\`, `\"`, `\uXXXX` — U+2028 and U+2029 included, which are never written raw) and read back as the same text, so `dna allow --why` with a tab or a newline in it, or a literal tab typed between the quotes, is settled by one `--force` and stays put after it; a quoted reason is not trimmed. Every JSON escape is decoded when read (`\/` and `\u0041` too, though dna never writes them); a backslash sequence that is not a JSON escape (`\q`) is kept as typed, and a raw tab, U+2028 or carriage return typed between the quotes is part of the text. The diff prints such a reason in its JSON spelling, so a tab and the two characters backslash-t never look alike. **Identity text is escaped for reading; source text and commands are printed as written.** Where `dna start` (and `--force`), `dna allow`, `dna check` (a finding that names a token included), `dna doctor` and `dna resolve` print text read from `.dna/identity.yaml` — an entry's name, a value, provenance, a reason, a comment, a rule key, an unread line — an invisible character in it is shown escaped (`\ufeff`, `\u200b`): a BOM in the middle of the file, a zero-width space, joiner or non-joiner, a word joiner, a bidi control, any Unicode format character. Every format character in identity text is escaped, so a zero-width joiner inside an emoji sequence or a zero-width non-joiner in Persian text is printed escaped there too. This is display only: the file, `--json` and the MCP data keep the characters as written. Text from your source — file paths, CSS and JS values, class names, theme-config values — is printed exactly as written, and so is every command dna prints for you to copy (`dna allow font "…" --why "…"`), so pasting it works. The same goes for identity text printed without quotes (an entry's name or value in the `--force` diff, the entries a `carried forward` warning names): the character is escaped and no quotes are added. **Line endings:** a file saved with CRLF line endings is read exactly as the LF file and written back with CRLF (an unchanged one stays byte-identical); so is a file saved with CR-only (classic Mac) line endings, written back CR-only; a file that mixes CRLF and LF is written back as LF and the run says so — `N CRLF line endings written as LF (the file mixed CRLF and LF line endings)` — on the `identity unchanged (…)` or `also rewritten` line; `dna allow` does the same and says it under its own output. A UTF-8 BOM at the start of the file and a missing final newline are likewise not text: the file is read without them and written back with them, by `--force` and by `dna allow`, so neither is reported as a change or as a dropped first line. Behind those named kinds there is a last resort for a line that differs and that nothing above accounts for: with no entry change the run prints `identity rewritten — .dna/identity.yaml: no entry changes, but 1 line differs from the file on disk and nothing dna records accounts for it — compare before committing`, followed by `line 12 on disk: "…" → now "…"` (or `→ not in the rewritten file`) for each such line; anything merely re-formatted in the same run is listed after it as `N other lines re-formatted`. The same accounting is printed when entries **did** change: after the entry diff, one line states whatever else the run rewrote — `also rewritten, not an entry change: header "generated on" date moved from 2026-09-17 to 2026-10-06; 5 lines re-formatted (5 re-ordered), no content change; 10 review counts re-derived` — using the same clauses in the same words, and only the ones that apply (a run whose entry changes are all that moved prints no such line). When the header's wording **and** its date both change (the first `--force` after a dna upgrade that re-words the header), both are stated: `header text updated to the current dna wording; header "generated on" date moved from 2026-09-17 to 2026-10-07`. A key line that only gains or re-words dna's own note is `N block note(s) written in the current dna wording`. If a line that was in the file changed and neither the entry diff, the not-carried-forward list nor those clauses account for it, the line ends `; N other line(s) differ that neither the entry diff above nor this accounting explains — compare the file diff before committing` and each such line is printed under it as `line 12 on disk: "…" → now "…"`, so it never reads as a complete accounting when it is not one (lines the writer merely adds, lines the not-carried-forward list names, and lines belonging to an entry the diff names, are not counted — except an entry whose `{ … }` map had no closing brace: the rewrite repairs that line, which no entry diff names, so it is always printed here, even when its comment changed in the same run). **A `tailwind.config.*` that cannot be loaded removes nothing**: see [Theme config that fails to load](#theme-config-that-fails-to-load). *Value reformatted* is a spelling change that renders identically (`#2E7D32` → `#2e7d32`, `rgb(46,125,50)` → `rgb(46, 125, 50)`, an opaque colour respelled — `#2e7d32` → `rgb(46 125 50)` or `#2e7d32ff` — since #316, `12px` → `12.0px`): the entry keeps its `at` and provenance, because nothing was set that day, and the respelling is still reported rather than absorbed — no cross-unit or cross-colour-space equivalence is ever claimed (`1rem` is not `16px`). One generated note carries a marker of its own: a `# seen N×` review count this run could not re-derive is re-emitted as `# seen N× (prior scan)`, so a real but older count is never presented as the current one. **A key written twice in one block** (a hand edit, or a file written by an earlier dna, whose observed-colour names could repeat a declared key) is read **first occurrence wins** — the declared entry, given the order dna writes — and reported by `dna check` and `dna doctor` with each line and value; `dna start --force` rewrites the file without it and names every duplicate it repaired. |
| `.dna/decisions.jsonl` | **Commit** | The append-only trust-decision ledger: every severity change/rule override, with a reason. A new teammate reads this to understand *why* a rule was disabled — without it, that context only exists in one person's local `.dna/` and is invisible to everyone else. Written by `dna allow`, `dna start` and `dna check --audit --record` — never by a plain `dna check`, the pre-commit hook or the MCP `dna_check` (0.2.41, #665; see "A check writes no tracked file" below). Never pruned by dna, and edited in one case only: a `severity` line whose reason is the built-in one an older dna wrote (`new in 0.2.x — …` for `builtin-type-size`, `unknown-utility` and `contradicting-utilities`) gets the current reason, which names the version that added the rule, in place, on the next `dna start --force`, which names the line it changed; its date and every other byte stay, and `dna check` reads the old text as the same decision, so it never appends a second line. When a file an `ignore`-type entry's `scope` points at is deleted or moved, `dna check --audit` warns "N ledger entr(y/ies) reference paths that no longer exist" and names them, so a human knows what to prune; a plain `dna check` (diff mode) stays quiet. `dna doctor` names every `ignore` entry whose comment is gone — the file deleted, no longer scanned, or holding no ignore for that rule with that reason — by its ledger line, and the config allows with no decision here (see [Decisions that drifted](#decisions-that-drifted)). A malformed line (invalid JSON — e.g. an unresolved git merge conflict's `<<<<<<<`/`=======`/`>>>>>>>` markers, since this file is committed and two branches can each append a decision) never crashes `dna check`: it's reported every run as a non-failing `⚠ .dna/decisions.jsonl:<line> is not valid JSON — skipped` warning (with a merge-conflict-specific hint when applicable), the line is left exactly as-is — never rewritten or dropped — and new decisions are still appended after it. Its place is fixed: a config's `ledgerDir`/`decisionsFile` is ignored (#685); only `--ledger-dir` moves it. |
| `.dna/log.jsonl` | Gitignore | Per-run violation noise, appended to on every `dna check` (each entry carries its run's `runId`; dna never truncates the file — delete it whenever you like). Local scratch, not a record. Its place is fixed (#685): a repository config's `ledgerDir`, `logFile`, `decisionsFile` and `stateFile` are ignored, and named once on stderr and by `dna doctor` (`ledger-paths`) — a committed `"logFile": ".git/hooks/pre-commit"` once had every check append to the git hook. A ledger file that is a link (even one that stays inside the project), or sits under a `.dna` that is one, is refused by every command that loads the config (exit 1, nothing written), and so is one through a loop or a chain of more than 32 links. To keep the ledger outside the project, pass `--ledger-dir=<absolute directory>` (or set `DNA_LEDGER_DIR`): `log.jsonl`, `decisions.jsonl` and `state.json` are then written in that directory, whatever the config says, and `dna check` (and `dna similar --audit`) print `ℹ ledger directory from --ledger-dir — dna writes outside the project: log → … · decisions → … · state → …` (see [Security](#security)). |
| `.dna/state.json` | Gitignore | A severity cache plus the last full-audit summary (`lastAudit.lint` / `lastAudit.similar`: date and counts, written only by an `--audit` run of `dna check`/`dna similar`, each touching only its own key) — derived, not authoritative. Because it is gitignored local state, a fresh clone or CI has no record, and a diff-mode no-op there says `no full audit recorded yet — run with --audit` rather than quoting counts it does not have. Always `.dna/state.json` (or `state.json` in your `--ledger-dir`): a config's `stateFile` is ignored (#685). Written atomically: dna writes a temporary file beside it (`.state.json.<pid>.<random>.tmp`, removed if the write fails) and renames it over the old one, so a crash or a second `dna` run at the same moment sees the old file or the new one, never half of one — a process killed at exactly the wrong moment can leave that temporary file behind (`state.json` itself is untouched; the next successful write removes leftovers of dead runs, and any that remain are safe to delete — dna does not add them to `.gitignore`, so `git add -A` would pick one up). The atomic write needs room for a second copy of `state.json`: on a nearly full disk dna names the error (`ENOSPC`) and leaves the file intact. A `state.json` that is a symbolic link is refused (#685: dna writes through no link in the project). One with a second hard link, read-only (mode 444), or in a read-only `.dna/` is not replaced: dna writes it in place, as before, and a refusal is the usual `could not write` line. A `state.json` that exists but cannot be used (empty, not valid JSON, not an object, a directory, unreadable) is named in one line — `⚠ .dna/state.json could not be read (…) — starting from an empty state` — by `dna check` and `dna similar` (the `stateWarning` of `dna_check` / `dna_similar`), and the run goes on as if it held nothing. A file that is not dna's state (not JSON, unless cut short after one of dna's keys; not an object; or an object with none of dna's keys) is never replaced (#685): the write is refused and named, exit 1 — move it away and dna writes a new one. An empty file is written as before. A missing file is the normal first run and says nothing. |

**A check writes no tracked file (0.2.41, #665).** `dna check` (text, `--json`), the pre-commit
hook's run and the MCP `dna_check` tool leave `git status` as they found it. Before 0.2.41 a
check appended its decisions (a severity, an `ignore`, an `allow`, the `rules-merge` marker) to the
committed `.dna/decisions.jsonl` and refreshed `.dna/usage.json` on `--audit` (learned engine), so
the next chat inherited a dirty tree. Now:

- `dna check --audit --record` is the one check that writes them: it appends the new
  trust-decisions to `decisions.jsonl`, advances the severities in `state.json` and refreshes `usage.json`, exactly
  as a plain `--audit` did before. Since #723 `--record` writes `usage.json` only from committed code: when a file
  the counts hold a value from is untracked or differs from the last commit (staged or not), the file is not
  written and a `⚠ usage counts not written — N file(s) … not committed: …` line names them; commit them, or set
  them aside (`git stash -u`), and run it again. Outside a git repository the counts are written, and the line
  says they are of every file on disk. When the write is held, `dna check --json` carries
  `usageNotRecorded: { file, problem, uncommitted }`, every such file listed. Known gap: `dna start` still
  writes `usage.json` from every file on disk (untracked ones included). `dna allow` and `dna start` write the ledger as they always did.
- A check that has decisions to record counts them (`N new trust-decision(s) not recorded in
  .dna/decisions.jsonl`) and `--json` / `dna_check` carry `decisionsNotRecorded: { count, file, fix }`.
- What still writes during a check (not the hook's) is local, gitignored state: `.dna/log.jsonl`, and `.dna/state.json` with the last
  full audit (so a plain check after `--audit` still quotes it) and the rules notice already shown. The severities in `state.json`
  are left as they were, so the decisions are still counted as not recorded. A repository without the `.gitignore` lines `dna start`
  proposes sees these two as untracked. On a project's first run the default severities are only the baseline `--record` writes
  first and are not counted as "not recorded".
- Everything that read what a check recorded still works: `dna doctor`'s orphaned-ignore and
  unrecorded-allow lines and the dead-path warning read the ledger as before, and say less only
  for decisions nobody has recorded yet. `--ledger-dir` / `DNA_LEDGER_DIR` and the rule that the
  ledger stays inside the repository are unchanged (#653).
- **Migration.** Nothing moves. If your CI or a script relied on `dna check --audit` to record
  decisions, add `--record`. The rules-upgrade notice (`rules` key merge) is shown once per machine
  (kept in `state.json`); `dna check --audit --record` also writes the ledger marker, so it is shown once per clone.

**`dna_check` is paged (0.2.41, #665).** The MCP result keeps to about 8,000 characters
(`maxChars`, 2,000 to 60,000): `status`, `exitCode`, `summary` and `identityOutOfDate` first, then
`counts` by rule and by file, then `findings` (errors first, the first 3 of each file) with
`page: { offset, returned, total, next, hint }`. `offset` fetches the next page, `file` lists one
file's findings (it must be a file in the result), and `include: ["<field>"]` returns a field named
in `omittedFields` whole. `dna check --json` is not paged.

The file named by [`provenanceSeed`](#provenanceseed--importing-prior-authorship), when set, is
not one of the four: it lives wherever you put it, is yours to commit, and `dna allow`
appends one line to it per adoption (the output names it).

`dna start` proposes this: it offers to create or append to your project's
`.gitignore`, ignoring exactly `.dna/log.jsonl` and `.dna/state.json` (never the whole
`.dna/` directory), so `identity.yaml` and `decisions.jsonl` are committed by default.
With `--ledger-dir` set, the two lines are the files `dna check` really writes (a
config's `ledgerDir`, `logFile` and `stateFile` are ignored since #685), and the one-time
rules-merge notice names the real `decisions.jsonl` too. A ledger directory outside the
project cannot be a line of this `.gitignore`: `dna start` names its path and says it is
not proposed. Each line matches that one file, and a name that git would read as syntax
(a leading `#` or `!`, `*`, `?`, `[`, `\`, a trailing space) is escaped. `dna doctor`'s
fix for a git-ignored `identity.yaml` names the same
lines. Lines an older run added are never removed.
It is written on a yes or with `--yes`; otherwise the two lines are printed for you to
add. Re-running `dna start`/`dna start --force` is idempotent — it won't duplicate entries
that are already there (a `.gitignore` that has both is reported `already up to date` and
not written), and it never touches unrelated `.gitignore` content.

**dna's design-history ledgers are `.dna/identity.yaml` and `.dna/decisions.jsonl` — and,
only if you configure [`provenanceSeed`](#provenanceseed--importing-prior-authorship), the
seed file it names.** If your project keeps other design bookkeeping — a
`token-provenance.jsonl` recording per-token code↔design authority, a
`design-deviations.jsonl` of intentional differences, anything similar — those are *your
team's* conventions; dna neither writes nor reads them, **unless** you point `provenanceSeed`
at one: dna then reads that file (`dna start`) and `dna allow` appends to it. In
particular, `dna allow` writes **two** files by default: it adopts the value into
`.dna/identity.yaml` and appends one line to `.dna/decisions.jsonl`, and nothing else. With
`provenanceSeed` set it writes a **third**: one appended line in the seed file, which the
output names (`seed line appended → <seed file>`, under `decision recorded → …`). To undo a
`dna allow`, revert each file it wrote: `.dna/identity.yaml` and `.dna/decisions.jsonl` (both
committed, so `git checkout` restores them) and, with a seed, delete the one line it
appended to the seed file (a line with `"from":"dna allow"`; the seed is only ever appended
to, never rewritten). Beyond `.dna/`, dna
writes only what you asked for: on `dna start`, with a yes at its prompt or `--yes`, the
starter `ds-lint.config.json` (or `inventory.dirs` added to an existing one), the
agent-instruction block in `CLAUDE.md`/`AGENTS.md` and the two `.gitignore` lines (see
[What `dna start` asks before writing](#what-dna-start-asks-before-writing)); the block in
`CLAUDE.md`/`AGENTS.md` on `dna agent-block`; a `manifests/*.json` on `gen-manifest`; and
the pre-commit hook on `dna hook install`: `.git/hooks/pre-commit` (which it refuses to
replace without `--force` when it did not install it; when that file is a symlink, the file the
link ends at, only if it is inside the project and not ignored by git, with its directory
created when the link dangles, and never a file outside the project or an ignored one), or, with `core.hooksPath` set, only
with `--force`, one marked block appended to the pre-commit file git runs (see
[The pre-commit hook and `core.hooksPath`](#the-pre-commit-hook-and-corehookspath)).

### What `dna start` asks before writing

`dna start` always writes the identity, `.dna/identity.yaml`. Every other file it would
change belongs to you, so each change is a **proposal**, settled once per file (#329):

A proposal whose file dna will not write (a `CLAUDE.md`/`AGENTS.md` that is a link leading outside the project, or a dangling link) is not a "no": it is named (`✗ not written — …`), `dna start` exits 1, and that entry of the result's `setup` has `outcome: "refused"`. The identity and every other file already written stay written.

- **In a terminal** (stdin and stdout both a TTY): after the identity's report, each
  change is shown — the file, `create` or `edit`, and the exact lines (`+` added, `-`
  removed) — followed by one question, `Add the dna agent-instruction block to AGENTS.md?
  [y/N]`. Only `y` or `yes` writes; Enter, anything else, Ctrl-D or Ctrl-C writes nothing.
  The summary then says which changes were made and, for each one that was not, the
  command that applies it later.
- **Not in a terminal** (CI, an agent's shell, `dna start | cat`): nothing outside `.dna/`
  is written and nothing waits for input. The run prints `not changed — N proposed
  changes outside .dna/` and each change in full with its `apply:` command — `dna
  agent-block` for the agent block, the lines to add for `.gitignore`, `dna start --yes`
  for `inventory.dirs` or a starter config (with an identity already in `.dna/`, it
  changes only that config file). `dna start --force --yes` re-extracts the identity and
  makes every change `dna start` proposes in one command.
- **`--yes` / `-y`** makes every proposed change without asking — the writes earlier
  versions of `dna start` made unasked (the `inventory.dirs` change now keeps your
  formatting), for scripts and anyone who wants them.

A file that already has exactly the proposed content is not written (its modification
time does not move) and is reported `already up to date`. The `inventory.dirs` change to
an existing config adds only that key, in the file's own indentation (spaces or tabs, any
width), line endings and key spacing, and leaves everything else byte-for-byte; when the
key cannot be added that way (the config already has an `inventory` object without
`dirs`), nothing is written and the snippet to add is printed instead.

While a project has no `ds-lint.config.json` file, every `dna start` (the first run, a
plain re-run over an existing identity, and `--force`) finds its sources the way the first
run does — the top-level folders that hold CSS/JS/TS, the stylesheets that declare
custom properties and the [design token files](#design-token-files-dtcg-as-token-sources) —
extracts from those, and proposes the starter config again; so the
printed commands always apply. A project with a config file is read from that file, as
before. Declining has consequences dna states rather than hides: without the starter
config, `dna check` reads dna's built-in defaults instead of the folders `dna start`
found; without the agent block, `dna check` warns that it is missing and `dna doctor`'s
`agent-block` line says `missing`, both naming `dna agent-block`. A file edited while its
question is open is not overwritten: the run says it changed on disk and names the
command that applies the change to it as it is now.
`dna allow family` asks the same way about the one file it changes outside `.dna/`, the
ds-lint config (see [Unreviewed identity values](#unreviewed-identity-values)); no other
`dna allow` axis writes outside `.dna/` except the `provenanceSeed` file you configured.
The MCP tools never write outside `.dna/`: `dna_start_preview` writes nothing at all.

**Recommended: add a `CODEOWNERS` entry for `.dna/identity.yaml`.** Changing the
design system should go through a reviewed PR, not land as a silent commit buried in
an unrelated change:

```
# CODEOWNERS
.dna/identity.yaml  @your-design-system-owners
```

### The pre-commit hook and `core.hooksPath`

`dna hook install`, the `hook` line of `dna doctor` (and `dna_doctor`) and the hook tip at the
end of `dna start` all use the file git runs — `git rev-parse --git-path hooks/pre-commit`,
asked of git, never assumed. Without `core.hooksPath` that is `.git/hooks/pre-commit` (in a
linked `git worktree`, the main checkout's shared one), and nothing below applies except
[the symlink rule](#when-githookspre-commit-is-a-symlink).

**When dna is not installed, what the hook does, and what a hook run writes.** The hook runs
`./node_modules/.bin/dna` when it is there, else `dna` from `PATH`. With neither, it prints
`dna: not installed (run npm install) — commit not checked` to stderr and the commit goes through;
`dna hook install --strict` writes the form that prints `dna: not installed (run npm install) —
commit blocked (hook installed with --strict)` and exits 1 instead (`dna hook install` without
`--strict` writes the default form again; `dna doctor` reads both as current). The check line
carries `DNA_HOOK=1`, which marks the run as the hook's: `dna check` then appends nothing to
`decisions.jsonl` and does not write `state.json`, so a commit leaves `git status` as it found it;
the decisions it would have recorded are counted (`N new trust-decision(s) not recorded in …`) and a
`dna check --audit --record` outside the hook records them (since 0.2.41 no check records without `--record`). `log.jsonl` is still written (it is gitignored). The same
run warns once, on stderr and never blocking, when `package.json` pins `@calibrate-ds/dna` to a
version the running dna does not satisfy (`dna 0.2.31 is running, but package.json pins
@calibrate-ds/dna 0.0.1 — run npm install …`); only an exact version, `^x.y.z` and `~x.y.z` are
compared, and a tag, a range or a `workspace:`/`file:` spec is not. A hook already installed keeps
its old line (it has neither the missing-dna branch nor `DNA_HOOK=1`) until `dna hook install`
(a whole-file hook) or `dna hook install --force` (a block or line in a hooks file) rewrites it.

**Run from the top of the repository.** Git runs the pre-commit hook in the top directory of
the repository (of the worktree, or of the submodule), so `dna hook install` installs only from
there. Run from a directory below the top, git is asked where the top is (`git rev-parse
--show-toplevel`) and nothing is written, `--force` or not (exit 1):

```
✗ <this directory> is inside the git repository at <top>, not at its top — run dna from <top>
```

Doctor's `hook` line is `unknown` with the same text. A directory that is in no repository
still gets `✗ not a git repository — nothing to hook` (doctor: `unknown — not a git
repository`), and a git that does not answer within its time limit, or fails another way, is
named in git's words (`could not ask git where it runs hooks from — nothing written: git did not
answer within … ms (git rev-parse)`), never as "not a git repository".

**A dna project below the top (a package of a monorepo)** — a directory with its own `.dna/` or
`ds-lint.config.json` — is not checked by a hook that runs `dna check` in the top directory.
`dna check` run in the package checks the lines changed there (see
[Which files dna reads](#which-files-dna-reads-includepaths-excludepaths-tokensources)), so
`dna hook install` run in the package puts the line that does it, with your `--config`, in a
block of the package's own in the pre-commit file git runs at the top (the path that `git
rev-parse --git-path hooks/pre-commit` prints there), its marker lines naming the package's
directory from the top:

```sh
# >>> dna hook install (packages/web) >>> added by dna; delete from this line through the <<< line to remove it
(cd 'packages/web' && unset GIT_DIR GIT_WORK_TREE && PATH="$PWD/../node_modules/.bin:$PWD/../../node_modules/.bin:$PATH" && if [ -x ./node_modules/.bin/dna ]; then DNA_HOOK=1 DNA_HOOK_SIMILAR=1 ./node_modules/.bin/dna check --only=lint,cn || exit 1; elif command -v dna >/dev/null 2>&1; then DNA_HOOK=1 DNA_HOOK_SIMILAR=1 dna check --only=lint,cn || exit 1; else echo "dna: not installed (run npm install) — commit not checked" >&2; fi) || exit 1
# <<< dna hook install (packages/web) <<<
```

The line runs dna in the package (named from the top, so every worktree of the repository can
use it) and fails the commit when the check fails; each package gets a block of its own.
`unset GIT_DIR GIT_WORK_TREE` is needed in a linked `git worktree`: git runs the hook there with
`GIT_DIR` set to the worktree's git directory, and after the `cd` git would read the package as
the top of the work tree. The `PATH="…"` puts the `node_modules/.bin` of each directory above the
package, up to the top, before `PATH`: a workspace installs dna once, at the top (npm and yarn
hoist it; a pnpm root devDependency is only there), so the package's own
`./node_modules/.bin/dna` is absent and the line finds that one. A block written before 0.2.43
(without it) is dna's and outdated: `dna hook install --force` in the package rewrites it.

- **Consent.** The file is the top's, so dna writes the block only with `--force`, or when you
  answer yes at the prompt in a terminal (stdin and stdout both a terminal; the change is shown
  first, default No — as `dna start` asks, ADR-0002). Otherwise — CI, an agent's shell, piped
  output — nothing is written: the block is printed with the command that writes it, exit 1.
- **What is there is kept.** The block is appended (the file is created, executable, when it
  does not exist); every other byte stays, and the output says which lines to delete to undo
  it. A line you pasted by hand is replaced by the block in place, never doubled.
- **Re-running** changes only that package's block, in place (another `--config`, an older
  line); an up-to-date block is reported and the file is not rewritten.
- **The top.** Once a package's block is in git's own `.git/hooks/pre-commit`, `dna hook install`
  at the top never replaces that file whole: it keeps the top's check in a block of its own,
  `# >>> dna hook install (.) >>>` … `# <<< dna hook install (.) <<<` (`.`, the top of the
  repository — no package is ever named that), and never removes the packages' blocks. When the
  file holds nothing but dna's blocks it needs no `--force`; with other content in it, `--force`
  appends the block and keeps that content. A package's line pasted there by hand (the line dna
  prints for a package) counts as a package's block: the top's install never replaces the file
  whole while one is in it, so that package's check keeps running. With no package block and no
  pasted package line, the top's hook is dna's whole file, as it always was.
- **dna's whole-file hook at the top.** When a package's block goes into a file that starts with
  the hook `dna hook install` wrote at the top (the one carrying `# installed by \`dna hook
  install\``), the same write turns that hook into the `(.)` block — the same check. The file then
  no longer carries that marker line, so an older dna's `dna hook install` at the top refuses the
  file (`already exists and wasn't installed by \`dna hook install\``) instead of replacing it
  whole and losing the packages' blocks. The output names the lines that changed; printed without
  `--force`, the block comes with that change spelled out. This happens only when those lines are
  byte for byte the hook dna writes (for the `--config` they carry). When anything in them is
  yours — a line your team added, a line pasted inside them — dna changes none of them: it appends
  the package's block, keeps every byte, and prints a `⚠`: the file still carries that marker, so
  an older dna at the top would replace it whole, the package's block included. The `⚠` names the
  fix, with line numbers: replace the marker line with `# >>> dna hook install (.) >>> added by
  dna; delete from this line through the <<< line to remove it`, and add `# <<< dna hook install
  (.) <<<` right after dna's check line (`DNA_HOOK=1 DNA_HOOK_SIMILAR=1 "$DNA" check --only=lint,cn || exit 1`). dna's hook,
  your lines included, is then the top's `(.)` block: an older dna refuses the file, and a later
  `dna hook install` at the top reports that block as its own (`dna's check on line N, beside
  lines of your own`) — it never rewrites it, and adds no second check; asked for another
  `--config`, it prints the check line to edit instead. Doctor reads it the same way.
- **A package's line pasted after dna's whole-file hook.** When the package's install finds its
  own line pasted by hand after that hook, the line counts as present, and dna names the risk
  with a `⚠`: an older dna's install at the top would replace the whole file and drop the line.
  With `--force` (or a yes at the prompt) the same write turns both into blocks when the hook is
  byte for byte dna's: the hook becomes the `(.)` block and the line becomes the package's block,
  exactly what a fresh install writes; a no at the prompt reports it present, as without `--force`.
  #416's first form of the line, pasted, is read as an older line: `--force` replaces it by the
  block, so one check remains. Doctor in the package says `warn` with the same risk, its fix
  `dna hook install --force (run here)`. The output names the replaced line by its number in the
  file as it was. When the hook holds lines that are not dna's, dna converts nothing, keeps every
  byte and prints the `⚠` with the edit that removes the risk; doctor in the package says `warn`
  with that sentence, the edit by hand as its fix. At the top, doctor calls dna's exact hook with a
  package's line pasted after it what it is ("exact, with dna's line for … pasted after it"), not
  outdated.
- **The top's install over dna's whole-file hook with a package's check in the file** (a block,
  or a pasted line): when that hook is byte for byte dna's, it becomes the `(.)` block and every
  package's check is kept. When it holds lines that are not dna's, the install refuses, `--force`
  or not: it names the package's line or block and prints the edit by hand (the marker line
  replaced by the `(.)` begin line, the end line added after dna's check line). Doctor gives the
  same edit as its fix.
- **Whose block it is.** dna rewrites a marked block only when what sits between its marker
  lines is exactly something dna writes: the package's line (in any form dna has printed,
  #416's first form included), the top's line, or dna's whole hook body for some `--config`. A
  block holding anything else — a line you added, a line you changed — is yours: dna never
  rewrites it, `--force` or not. When it holds a dna check line (the line itself, or dna's
  `DNA_HOOK=1 DNA_HOOK_SIMILAR=1 "$DNA" check --only=lint,cn … || exit 1` after a `DNA=` assignment), dna reports it present
  (`dna's check on line N, beside lines of your own`); when that line needs another `--config`
  or a newer form, dna prints the exact line to put on line N and exits 1. When it holds none,
  dna prints the line to add to it. Doctor's fix for such a block is the same edit by hand,
  never "replaces only that block".
- **Refused, from a package as at the top**, each named with what to do instead: every link and
  file rule of the top's hook (a symlink to a file outside the project or one git ignores, a
  `.git/hooks` linked outside, a chain of more than 32 links, a `core.hooksPath` file outside the
  repository, a script that is not a shell, marker lines that do not pair up — each named with
  its own label and line — or two blocks for one package), and a package whose directory name
  holds a line break (the marker lines cannot carry it: the line to add by hand is printed). A
  file other repositories run too — reached through `.git/hooks` linked to a shared directory, a
  link to a file outside the project, or an outside `core.hooksPath` — gets no line to add at
  all: the package's line would `cd` into a directory those repositories do not have and fail
  their commits. dna names the per-repository alternative instead (`git config --local
  core.hooksPath .githooks`, then `dna hook install --force` in the package and at the top). With `core.hooksPath` inside the
  repository, the package's block goes in that file, beside the top's own dna block.
- **Doctor** in the package checks that package's block: `ok` when it is there, current and git
  would run it; `warn` when it is outdated or would not run (the file is not executable, …);
  `missing` with `dna hook install --force` (run in the package) when it is not there. At the
  top, doctor checks the `(.)` block (or dna's hook body the blocks follow), or the whole file
  as before when there are no package blocks.
- **Removing a block:** there is no `dna hook uninstall`; delete the block's lines, from its
  `>>>` line through its `<<<` line.

For CI, `dna check --base=<base ref>` run in the package (the changed lines) and `dna check
--audit` (a full scan) are named too. Doctor's `identity-tracked` line
there asks git from the package (`git ls-files --error-unmatch -- .dna/identity.yaml`), as at
the top: `ok`, `missing` (untracked or git-ignored) or `unknown` when git does not answer.

When `core.hooksPath` is empty, or names a place no file can be under (`/dev/null`, a regular
file), **git runs no hooks** at all: `dna hook install` writes nothing and exits 1, doctor's
line is `✗ git runs no hooks: core.hooksPath is "<value>"`, and both say to run `git config
--show-origin core.hooksPath` to find where it is set, then unset or correct it.

When `core.hooksPath` points elsewhere (husky and similar hook managers set it; so can a team
by hand), git never runs `.git/hooks/pre-commit`, and the pre-commit file it does run belongs
to you or to that tool. So dna never writes a whole file there:

- **Without `--force`** nothing is written. dna names the directory git runs hooks from, says
  a hook in `.git/hooks` would not run, prints the one line to add, and exits 1:

  ```sh
  if [ -x ./node_modules/.bin/dna ]; then DNA_HOOK=1 DNA_HOOK_SIMILAR=1 ./node_modules/.bin/dna check --only=lint,cn || exit 1; elif command -v dna >/dev/null 2>&1; then DNA_HOOK=1 DNA_HOOK_SIMILAR=1 dna check --only=lint,cn || exit 1; else echo "dna: not installed (run npm install) — commit not checked" >&2; fi
  ```

  (the project's local install first, `dna` on `PATH` otherwise; `--config=<path>` is carried
  into it like the hook body's). Pasting the line yourself is enough: dna and doctor recognise
  it, its guarded form (below), and a copy of dna's whole `.git/hooks` hook (the one carrying
  `# installed by \`dna hook install\``) — `--force` never adds a second check next to any of
  them.
- **With `--force`** dna appends that line between two marker lines, `# >>> dna hook install
  >>>` and `# <<< dna hook install <<<`, and creates the file (executable) and its directory
  when they do not exist. What was in the file is never changed: the output says which lines
  it added, so deleting them gives back the original byte for byte (when the last line had no
  newline, one is added first, and the output says so).
- **Running it again** adds nothing: an up-to-date block (or your pasted line) is reported and
  the file is not rewritten. A block that differs — another `--config`, or an older line — is
  replaced in place with `--force`, never added a second time. Marker lines that do not pair
  up are named and never edited.
- **Never written, `--force` or not** — each is named, with what to do instead:
  - a pre-commit file **outside the project**, directly or through a symlink (both the link
    and its target are named). A global `core.hooksPath` file runs in every repository using
    that directory, so dna's line there would break each one without dna; dna prints the
    **guarded** form instead, which does nothing where dna is not installed locally —
    `if [ -x ./node_modules/.bin/dna ]; then DNA_HOOK=1 DNA_HOOK_SIMILAR=1 ./node_modules/.bin/dna check --only=lint,cn || exit 1; fi`
    (with your `--config`) — and the per-repository alternative, `git config --local
    core.hooksPath .githooks` plus a project hook file. The guarded line from 0.2.30 and
    earlier has no `DNA_HOOK=1`, so a commit through it checks the working tree, not the staged
    content: it is outdated. In a file dna does not write (outside the project, or one git
    ignores) doctor (`warn`) and `dna hook install` (`--force` too, exit 1) say so and print the
    guarded line above to put in its place; in a project hook file it is an outdated line like
    any other (`dna hook install` exit 1 without `--force`, replaced by dna's block with it). A
    guarded line with `DNA_HOOK=1` reads as current;
  - a file **git ignores** (it may be generated, or personal: `.git/info/exclude`) — asked of
    the file a write would land in, so a symlink to an ignored file counts. When dna's line is
    already in such a file and would run, it is reported present (`dna hook install` exit 0,
    doctor ✓ with a note that the file is not shared with the team);
  - a file **run by a program that is not a shell** — a shebang naming anything but `sh`,
    `bash`, `dash`, `zsh`, `ksh` or `ash` (directly or through `env`); no shebang counts as
    `sh`. dna names the interpreter and prints the line, to call from that script (for
    example with `child_process` or `subprocess`). The husky v9 `.husky/pre-commit` is run
    with `sh -e` by husky's runner, so its shebang is not read;
  - a file with unpaired marker lines.
- **Would not run:** named by `dna hook install` (exit 1) and by doctor (`warn`), with the
  fix — a file that is not executable (git skips it; dna never changes the mode of a file it
  did not create), a CR at the end of the shebang line (a Windows-line-ending file the system
  cannot start), dna's line in a non-shell script, the guarded line in a project without
  `./node_modules/.bin/dna`, and a line before dna's that **may end the script**. That last
  one is a column-0 check, a heuristic: a column-0 `exit`, or an `exec` that runs a command
  (`exec 1>&2` and `exec < /dev/tty`, which only redirect, are not counted), counts even
  inside `if … fi`; an indented `exit` inside a function is not seen.

Which file is named:

| Layout | `core.hooksPath` | File dna's line goes in |
| --- | --- | --- |
| No hook manager | unset | `.git/hooks/pre-commit` (dna's own file, as before) |
| husky v9 | `.husky/_` — generated stubs that each run `.husky/<hook>` | `.husky/pre-commit` (the stub in `.husky/_` is regenerated on every install; dna recognises a stub that sources `h` beside it and runs the hook one directory up) |
| husky v5–v8, or a hand-set directory | `.husky`, `.githooks`, … | `<that directory>/pre-commit` |
| husky v4 and other managers that write `.git/hooks` | unset | `.git/hooks/pre-commit` is the manager's file: refused without `--force` (as before), and `--force` replaces it |

A dna hook left in `.git/hooks` from before `core.hooksPath` was set is named as not running;
dna leaves it alone.

#### When `.git/hooks/pre-commit` is a symlink

Without `core.hooksPath`, `dna hook install` writes `.git/hooks/pre-commit` itself (a regular
file, or none, behaves exactly as before). If that path is a **symlink**, a write lands in the
file the chain of links ends at (a link whose target is itself a link is followed all the way,
including a dangling end), so the rule above applies to this layout too. dna follows a link the
way the system does, one name at a time: in a target such as `lnk/../pc`, `lnk` is followed
first and the `..` is taken from where it points, so the file is `pc` beside the directory `lnk`
points to — not `pc` beside `lnk`. The same holds for a `core.hooksPath` value (`lnk/../hk`)
and for a link in the `core.hooksPath` layout.

- **A link to a file outside the project, or to a file git ignores** (inside the project, in
  `.gitignore` or `.git/info/exclude`): never written, `--force` or not. A dangling link gets
  nothing created at its target. `dna hook install` exits 1 and names the link and its target
  (for an outside target it adds that every repository whose hooks use the file runs it), then
  says what to do: replace the link with a regular file (delete the link, only the link, the
  target is kept, and run `dna hook install`), or, for an outside target, run `dna hook install`
  in the repository the target belongs to. `--force` is not offered as the fix, because it
  would be refused too. `dna doctor`'s `hook` line names the same link and target and gives the
  same fix instead of `dna hook install --force`. In a linked `git worktree` the target is
  judged against the worktree: the main checkout's git directory is not outside, its working
  tree is (`outside this worktree`). When git cannot say whether the target is ignored,
  install writes nothing and says so, and doctor is `unknown`. A chain of more than 32 links (the most macOS follows), or
  a loop, is refused and named; so is a link that cannot be followed to a file — a `..` under a
  directory that does not exist (where it leads depends on what is created later), a path that
  goes on through a regular file, or one that ends in `/` or `.` where nothing exists — and
  nothing is created for it. In both cases the fix is to delete the link and run
  `dna hook install`. In a submodule (where `.git` is a file too) the message says `outside this
  submodule`.
- **A target that already holds dna's current hook** is reported `already up to date` (nothing
  is written) and the output still names the link; a target holding an older dna hook is
  refused like any other. When that target is not executable, git skips it and dna will not
  change it: install says so, and doctor is `warn` with the `chmod +x` to run yourself.
- **A link to a file inside the project that git does not ignore** is written through and the
  link is kept, as under `core.hooksPath`; the output names both
  (`.git/hooks/pre-commit (a link to hooks/pre-commit.sh)`). For a dangling link of that kind
  the target, and its directory, are created.
- **`.git/hooks` itself a symlink to a directory outside the project** is judged like an
  outside `core.hooksPath`: nothing is written (the pre-commit file in it is run by every
  repository that uses that directory), and `dna hook install` and doctor name the link, say who
  else runs the file and print the guarded line and the per-repository alternative
  (`git config --local core.hooksPath .githooks`). A linked hooks directory that is inside the
  project, and a linked worktree's shared hooks directory, are written as before.
- **A pre-commit that is a directory, or a link to one** is named (`is not a file — nothing
  written`; doctor is `unknown`), and so is a file that cannot be read.

### `provenanceSeed` — importing prior authorship

If your project already knows *who* decided a value before `dna start` ever ran — a
design review, a migration doc, an earlier hand-maintained record — you can feed that
authorship in so freshly-extracted identity entries carry it instead of a generic
`from: code`. Point the config key at a JSONL file:

```json
{
  "provenanceSeed": "design/token-history.jsonl"
}
```

(a relative path, resolved from the project root — the file itself is yours to name and
commit; dna doesn't require or assume any particular filename).

dna reads this file on `dna start`, and `dna allow` **appends** to it: each adoption adds
one line (`{"rule":…,"from":"dna allow","at":…,"reason":…}`), and the command's output names
it (`seed line appended → design/token-history.jsonl`). It is never rewritten.

A configured seed that cannot be used is named, never passed over:

- **A directory** (or another non-file) — `✗ provenanceSeed "design/token-history" is a directory, not a JSONL file — nothing was written`, exit 1, no stack trace, from `dna start` and from `dna allow` (on every axis, before it writes anything: no adoption, no ledger line, no seed line). `dna doctor` names it on a `provenance-seed` line of its own (`missing`), and `dna_start_preview` returns it as `status: "error"`.
- **A file that cannot be read** (permission denied and the like) — `✗ provenanceSeed "design/token-history.jsonl" cannot be read (EACCES: permission denied) — nothing was written`, handled the same way.
- **A path that runs through a file** (`"src/a.css/seed.jsonl"` where `src/a.css` is a file) — `✗ provenanceSeed "src/a.css/seed.jsonl" cannot be used: "src/a.css" is a file, not a directory — nothing was written`, handled the same way. **A value that is no path** (`123`, `true`, an object, a list) — `✗ provenanceSeed is not a path (got a number) — nothing was written`, the same way.
- **A file that does not exist** — a first `dna start` before anyone has written the file is a normal state, so this is a warning, not an error: `dna start` prints `⚠ provenanceSeed "design/token-history.jsonl" does not exist — no seed rules were applied; create the file, or correct the path in your ds-lint config` and goes on (the identity it writes is still correct `from: code` data; `dna_start_preview` carries the path as `seedMissing`), and `dna doctor` shows a `provenance-seed` warning. `dna allow` goes on as before: its append creates the file, and its output says so (`seed line appended → … (the file did not exist, so it was created with this one line)`).
- **A file outside the project that does not exist** (`"../x.jsonl"`, or a path inside the project that a symlink takes outside it) — `dna allow` does not create it: `✗ provenanceSeed "../x.jsonl" is outside the project — dna will not create it; create it yourself or point it inside the project`, exit 1, with nothing written (no adoption, no ledger line, no seed line). `dna start` and `dna doctor` add the same to their `does not exist` lines, with the real path (`dna_start_preview`: `seedMissingOutside`; `dna_doctor`: `provenanceSeed.outside`). A seed file outside the project that **does** exist is read (its rules apply), but #653: `dna allow` does not append to it — `provenanceSeed` comes from the config, a repository file, which cannot send dna's writes outside the repository: `✗ provenanceSeed "../x.jsonl" is outside the project (/path/x.jsonl) — dna will not append to it: a path in the config cannot send dna's writes outside the repository; copy the seed into the project and point provenanceSeed there`, exit 1, with nothing written (its real path, symlinks followed).

With no `provenanceSeed` key, or a seed file that reads, none of these lines appears.

Each line is one JSON object, one entry per line:

```json
{"rule":"palette.on-dark-panel-from","from":"design","at":"2026-01-01","reason":"dark-mode panel gradient"}
```

| Field | Required | Meaning |
| --- | --- | --- |
| `rule` | yes | Which identity entry this authorship applies to — see rule namespace below. |
| `from` | no | The authority to record (e.g. `"design"`, a person, a team) — defaults to `code` when omitted. |
| `at` | no | The date to record — defaults to today when omitted. |
| `reason` | no | A human-readable note, rendered alongside the entry. |
|  |  | `rule`, `from`, `at` and `reason` are text (JSON strings): a line where one is a number, a boolean, an object or a list is named and not applied (see dead rules below). |
| `value` | no | Recorded for your own reference only — never read back by `dna start`; the extracted value always comes from source. |

**Rule namespace — one rule per identity entry, no lists or joins.** `rule` matches
exactly one entry's key, per axis (the full set, derived directly from every seed
lookup `dna start` performs):

| Axis | Rule form |
| --- | --- |
| Palette (declared or observed-in-usage) | `palette.<name>` |
| Type scale | `scales.type.<name>` |
| Spacing grid (the single grid value) | `scales.spacing` |
| Declared scale (raw CSS length custom properties) | `scales.declaredScale.<name>` |
| Radius scale | `scales.radius.<name>` |

The `scales.spacingObserved.<name>` and `scales.fontSizeObserved.<name>` forms no longer
apply: the observed scales are always `from: code`, so a rule written in either form (or a
glob that reaches them) is not applied to them, and `dna start` names it once (`⚠ seed rule
"<rule>" does not apply to observed scales …`). An adopted spacing entry
(`scales.spacingScaleAdopted`) consults no seed either: its `from` is kept as written. To
record a decision on an observed value, use `dna allow spacing` / `dna allow type`.

There is no list, alternation, or path-join syntax — `"a/b"`, `"a + b"`, and
`"a (note)"` are not rule syntax, they're a single literal string that will match
nothing. Write one seed line per entry instead. A rule also can't stop at a bare axis
name (`"scales.type"`, `"scales.radius"`) expecting it to cover every entry on that
axis — write `"scales.type.*"` instead (see glob below); `"scales.spacing"` is the one
exception, since it addresses a real single-valued entry, not a per-name axis.

**Glob (`*`) matching.** A `*` inside a rule matches any run of characters, so
`"palette.on-dark-*"` matches `palette.on-dark-a`, `palette.on-dark-panel-from`, etc.
When more than one rule matches the same entry, specificity decides the winner — by a
deterministic order, not by which rule string happens to be longer:

1. **An exact rule (no `*` at all) always beats any glob**, regardless of length.
2. **Among two globs, the one with more literal (non-`*`) characters wins** —
   `"palette.on-dark-*"` (13 literal characters) beats `"palette.*"` (8) for an entry
   both match, even though as raw strings they may differ from what plain length would
   suggest.
3. **A genuine tie** — two or more globs with the same literal-character count, all
   matching the same entry — has no winner decidable from the rule text alone. `dna
   start` reports it once as `⚠ ambiguous seed rules for <entry>: "<a>" and "<b>"
   match with equal specificity — "<used>" was used` (every tied rule is named, not
   just the first two, when three or more tie), and **none of the tied rules is ever
   reported as a dead rule** (see below) — all of them genuinely matched. Which one is
   used is deterministic, not random: seed-file order — among equally-specific rules,
   whichever appears first in the seed file is used.

So a broad glob and a precise literal for one entry can coexist, with the literal
taking precedence.

**The bare `"*"` rule is a global note, not per-entry authority.** It is never matched
against individual entries; it's recorded once, verbatim, at the top of the generated
`history:` block as a standing note for the whole file, and it is never reported as a
dead rule (see below) since it isn't meant to match anything itself.

**Dead rules are reported, never silent.** After extraction, `dna start` /
`dna start --force` reports every seed rule (other than the bare `"*"`) that matched
zero identity entries, printed with the rule text and its line number in the seed
file, plus a hint (unsupported syntax like a slash/`+`/parentheses, an axis-level rule
missing `.*`, or simply "matches no identity entry"). A rule that would only ever have
matched a value adopted via `dna allow` is reported separately as `adopted-only`,
since that entry's provenance is already self-preserving and doesn't depend on the
seed. Malformed JSON lines in the seed file are reported by line number too, instead
of being silently dropped. So is a line that is valid JSON but no seed rule — a `rule`,
`from`, `at` or `reason` that is not text (`"reason":42`, `true`, an object, a list), or a
line that is not a JSON object (`42`, `null`), or one with no `rule` (or `"rule":""`, named
as `"rule" is missing`, never as a dead rule): `⚠ seed line 1: "reason" is a number, not
text — line not applied; write it as text: "reason":"42"`. Such a line is **not applied**
(dna never guesses the text you meant: a number recorded as `"42"` would be what the seed
never said) and is counted with the malformed lines in the summary (`N malformed seed
line(s) — see warnings`), and `dna_start_preview` lists it as `seedInvalidLines`
(`[{ line, problem, fix }]`). A field set to `null` is the same as leaving it out. This is
reporting only: which entry a live rule resolves to
never changes, the run never fails because of a dead or malformed line, and every
seed line — dead or live — still renders into the generated `history:` block verbatim
(a malformed line, or one that is no seed rule, is not applied and so is not written there).
The same dead-rule list is included in the `dna_start_preview` MCP tool's payload when
there is at least one (omitted entirely, never an empty array, when there isn't).

### `from`, seed rules and hand fixes

`from` is free text: dna never checks it against a list, and a typo (`figam`) behaves like
any other value that is not `code`. What `dna start --force` does with an entry depends
only on which of these it is:

| The entry's `from` | What `dna start --force` does |
| --- | --- |
| `code`, or no `from` | Re-derives it from source: value, `from`, `at` (kept while the value is unchanged) and, when a live seed rule matches, that rule's provenance. A value edited by hand on a `from: code` entry is recomputed away. |
| `"dna allow"` | Keeps it verbatim, value included, always — a seed rule never governs it. |
| Anything else, with **no** live seed rule matching the name (`figma`, `design`, a person, a team…) | Keeps it verbatim, value included, even when the scan no longer sees the value (annotated `adopted; not seen by the static scan …`). |
| Anything else, with a live seed rule matching the name, **holding exactly what the rule stamps** (under a glob: the glob's `from`, whatever the `at` and `reason`) | Seed-governed: re-derived like a `from: code` entry — its **value comes from the code**, its provenance from the rule (a glob's `from`; the entry's own `reason` is kept). Edit the seed file and the edit lands. |
| Anything else, with a live seed rule matching the name, **holding anything else** | Your hand fix: kept verbatim, value included, and the rule is not applied. The `--force` diff says so. |

**The observed scales are always `from: code`.** `scales.spacingObserved` and
`scales.fontSizeObserved` record what the code does, not a decision: a `from` typed on one of
their entries (`from: design`) is turned back to `from: code` by the next `dna start --force`,
whose diff line says `observed scales are always from: code — record a decision with dna allow
instead` and gives the command (`dna allow spacing 13 --why "…"`, `dna allow type 17 --why
"…"`). Until then the entry still counts as an observation: its REVIEW note, `dna doctor`'s
`unreviewed-values` and its `review-notes` line all read it as one, whatever its `from` says.
No `provenanceSeed` rule applies to them either: a rule that would stamp one of their entries
(exact, or a glob such as `scales.spacingObserved.*`) is skipped there and named once per run
(`⚠ seed rule "<rule>" does not apply to observed scales (always from: code) — record a
decision with dna allow instead`; `dna_start_preview`: `seedObservedSkipped`), while a glob
that also matches other blocks still applies to those. An entry an earlier dna stamped from
such a rule goes back to `from: code` on the next `--force`, with the same diff line.

**When a seed rule governs an entry.** Under an **exact** rule, an entry is seed-governed
only while its `from`, `at` and `reason` are exactly what the rule stamps: the rule's `from`;
its `at` (a rule with no `at` has dna give the date, so `at` is then not compared); and its
`reason`, or no reason when the rule has none. Under a **glob**, it is seed-governed while its
`from` is the glob's: a glob gives a token no `at` or `reason` of its own (below), so the
entry's date and reason are not part of its stamp — a reason on it is yours, kept by every
`--force`, and adding or editing one does not make the entry a hand fix. (An entry an earlier
dna wrote with a glob's full stamp — its `from`, `at` and `reason` — keeps that stamp.) They
are compared as dna writes and reads
them, so a reason with quotes, a `#`, a tab or a non-ASCII character is the same reason after
the round trip, and a CRLF identity reads the same as an LF one. The stamp is compared with
the seed file as it is now **and** as the identity recorded it in its `history` block, so an
entry still holding the stamp of the seed it was written under is the seed's: edit the seed
line's `at` or `reason` and the next `--force` writes the new one (the diff names a replaced
reason). Where several rules match one entry, the one that wins (see the order above) is the
one compared. Change its `from` by hand — `from: design` — and the entry is yours; under an
exact rule, so does your own `reason`, or a changed `at` where the rule stamped one. Under a
rule with no `at`, a changed `at` alone does not make a hand fix; under a glob, neither a
changed `at` nor a `reason` does: change `from`.

```
  1 hand fix kept — a seed rule governs an entry only while its from, its at (where the rule stamped one) and its reason are what the rule stamps; this entry was edited, so the rule is not applied and the entry is kept as recorded:
      palette.card: kept your hand fix (from: design, at: 2026-10-21, reason: "hand fix: light value") — line 29 on disk; seed rule "palette.card" (docs/seed.jsonl line 1) not applied — it would stamp from: figma, at: 2026-08-01, reason: "from the design file"
      to hand an entry back to its seed rule, set its `from:` to `code` in .dna/identity.yaml and run `dna start --force`
```

Under a glob rule the line says only the `from` the rule would stamp (`it would stamp from:
design (a glob stamps no at or reason of its own)`). It is printed under the diff of every
`--force` run that keeps one (a kept hand fix is not a
change, so the run can still say "identity unchanged"), and is `seedNotApplied` in
`dna_start_preview`. A seed rule that only matches hand fixes is not reported as a dead rule.
**A value you change by hand on a seed-governed entry is recomputed away.** Changing only the
value, with `from`, `at` and `reason` left as the rule stamped them, is not a hand fix: dna
cannot tell that edit from a change in the code, so the value is re-derived from source, as
for `from: code`. To keep a value you set by hand, change its `from` too (under an exact
rule, a `reason` of your own does it as well; under a glob it does not).

**If the `history` block is deleted** (or edited) while the seed file was also edited, an
entry nobody touched no longer holds the stamp of either seed, and reads as a hand fix: it is
kept, and named on the `hand fix kept` line like any other — never silently. Set its `from:`
to `code` to hand it back.

**A hand-written entry under a glob that the code does not declare** — one holding the glob's
stamp, so the glob governs it — is re-derived to nothing by `--force` and removed, and the diff
names it (`- <entry> …`), as it did before 0.2.25. Give it a `from` of its own to keep it (a
`reason` alone does not: under a glob the reason is the entry's annotation, not its stamp).

**A glob rule never back-dates a token.** A glob (`palette.accent-*`) says nothing about
when or why a token it did not stamp was decided. A token it newly matches — one new on the
run (in no entry of the identity on disk, which on a first `dna start` is every token), or one
the identity already recorded `from: code` before the glob was added — is stamped with the
rule's `from` and that day's date, never the glob's own `at` and `reason`, and keeps that
date while its value is unchanged (a `from: code` token whose `from` the glob does not
change — a glob with no `from`, or `"from":"code"` — keeps the date it had). A `reason` you
wrote on a `from: code` token is kept when the glob claims it — the diff shows only the
provenance change (`~ ink: from: code, at: …, reason: hand note → from: design, at: …,
reason: hand note`) — and stays through every later `--force`; remove the glob rule later
and the entry is kept as recorded, reason included. The run names
each one once, on the run where the glob begins to govern it (under the diff on `--force`,
with the seed warnings on a first `dna start`, and as `globNewlyMatched` in
`dna_start_preview`, each with `kind: "new"` or `"claimed"`), under a heading that says which
it is:

```
  1 token newly matched by a glob seed rule — recorded with the rule's from, today's date and no reason (a glob rule never back-dates a token that is new on this run):
      palette.accent-2: glob "palette.accent-*" (docs/seed.jsonl line 2) → from: figma, at: 2026-10-21 (not the rule's at: 2026-08-01, reason: "accent ramp from design")
  1 token newly matched by a glob seed rule — recorded `from: code` before, now governed by the glob: given the rule's from and none of its at or reason (the date moves to today only when the from changes; a reason written on the entry is kept):
      palette.accent-1: glob "palette.accent-*" (docs/seed.jsonl line 2) → from: figma, at: 2026-10-21 (not the rule's at: 2026-08-01, reason: "accent ramp from design")
```

A later run prints nothing for a token the glob already governs, so an unchanged project
reaches `identity unchanged` with no such line. For a glob whose `from` is `code`, which
changes nothing in a `from: code` entry, "already governs" is read from the identity's
`history` block: the token is named on the first `--force` after the glob is added, and not
after.

To give such a token the rule's date and reason, add an exact rule for it. A token that
already holds the glob's full stamp (`from`, `at` and `reason`, as an earlier dna wrote it)
keeps it, so such an identity is unchanged by this. An exact rule names its token and always
stamps all three.

**An out-of-date identity is named, with the refresh (#664).** The identity changes only on
`dna start --force`, so after a rebrand or a token edit it still holds the old values: the old
brand is still a token and the new one is not. When an entry `--force` re-derives (`from: code`)
is declared with another value now — a CSS custom property, a DTCG token, a Tailwind 3
`theme.colors` / `theme.borderRadius` key or a Tailwind 4 `@theme` `--color-*` / `--radius-*`,
read the way `dna start` reads it — or when the code declares a name the identity does not record
(a colour custom property, a DTCG colour or radius token, a Tailwind theme colour or radius: what
`--force` would add, e.g. an identity written before the brand tokens existed) — `dna check` (the
hook and `dna_check` too) prints one line in place of the commit-count staleness line (`… N declared
values not recorded (…)`, or `changed or not recorded` for both):

```
  ⚠ identity is out of date: 9 declared values changed (palette.color-primary-100 #dbe6fe → #ccfbf1, palette.color-primary-50 #eef4ff → #f0fdfa, palette.color-primary-500 #4f6ef7 → #14b8a6, … 6 more) — run `dna start --force` to refresh, read the "would make legal" list it prints, then commit .dna/identity.yaml
```

`--json` and `dna_check` carry `identityOutOfDate: { count, changed: [{ rule, axis, name,
recorded, declared, file, line?, key?, path? }], added: [{ rule, axis, name, declared, file, … }],
notCompared?, refresh, message }`. The exit code
never changes, and dna never refreshes the identity during a check. While it is out of date, a
diff or hook run on the old engine holds the finding that the code's new value is not in the
system (`color-family-allowlist` for a colour, `arbitrary-values` for a radius or a font size) on
exactly a changed or not-recorded declaration's value at warn, naming the declaration
(`identityOutOfDate: { rule, declared, at }` on the finding), so a rebrand does not block its own
commit. The hook judges the index while the sources read the working tree, so in a hook run
nothing is held while a token source has an unstaged or untracked edit: an unstaged token edit
never relaxes a staged commit. The learned engine holds a value its change declares through
"declared in this change" (#618), on the axes #618 compares. An audit holds nothing. Not compared: an entry with another `from` (the pinned
line below), an observed entry and a name the code no longer declares.

When nothing is out of date, the commit-count staleness is one short line in `dna check`, the
hook and `dna_check`'s printed output, not the paragraph:
`ℹ identity: 2 commit(s) have touched checked source since; its declared values match the code — nothing to refresh`. While a declaration could not be compared (a preprocessor interpolation) it says how many instead of "nothing to refresh".
It never says the values match when nothing could be compared (#674): an identity whose entries
are all observed in usage (or recorded with another `from`) says `the identity holds no declared
\`from: code\` value to compare with the code (…), so a changed colour or size is not detected here —
after a rebrand or a theme change, run …`, and a Tailwind theme whose `var()`s name custom properties no token source
declares says how many, which, and to add the stylesheet that declares them to `tokenSources`.

**A refresh never legalises in silence (#674).** `dna start --force` records what the code
uses now, so a value committed past the hook (a designer's `p-[18px]`, `text-[#3b82f5]`) would
become an observed entry, and an error on it a warning. So `--force` runs `dna check --audit` in
process (writing nothing) under the identity it replaces and under the one it writes. A value the
refresh records as an OBSERVED entry (a palette colour seen in usage, a `spacingObserved` /
`fontSizeObserved` step, a type or radius step seen in usage), that the previous identity held on
no entry of that axis (a palette entry counts on the axis its name routes it to; `declaredScale`
and the grid count for spacing; an ignore-decided value is not one), is listed after the diff
only when an error on it under the previous identity is not an error under the new one:

```
  ⚠ would make legal: palette blue #3b82f5; spacing 14px, 18px; type 13px, 15px, 22px; radius 10px — `dna check --audit` reports 11 errors on these 7 values under the previous identity, and none under this one, which records them as observed entries (the findings become warnings or pass).
    Read each one before committing .dna/identity.yaml: a value that is a mistake → fix the code and run `dna start --force` again (or delete its entry); a deliberate value → keep it and record why with `dna allow <axis> <value> --why "<reason>"`.
```

Declared tokens and `dna allow` decisions are never listed, nor a value the check never flagged
or still flags. When the two checks cannot run, a ⚠ line says so (`diff.wouldMakeLegalError`) —
never an empty list. The list is `diff.wouldMakeLegal` (`[{ axis, rule, name, value, errors }]`) on the `runStart` result and in `dna_start_preview`'s
`forceDiff` (with `force: true`), whose `lines` carry the same two lines.

**A refresh keeps what the code still holds (#674).** A previous `from: code` palette entry
whose colour the code no longer uses directly, but a custom property in a stylesheet that is
NOT among the `tokenSources` still holds (its light value, read as a declared one is), is kept
under its name and value with the note `kept from the previous identity: --ink holds it in
src/index.css, which is not a token source — REVIEW: add that file to "tokenSources", or
delete` (`keptColorEntries` in the draft), and a ⚠ line names them with that fix. Before, such
a project (colours moved into `--page`, `--brand`, … that the Tailwind theme names by `var()`)
got an empty palette. A Tailwind theme value whose `var()` names a property no token source
declares is now a ⚠ line naming the stylesheet that declares it and the `tokenSources` fix
(`themeTokensNotRecorded[].reason: "var-undeclared"`, with `props` and `declaredIn`), not
"recorded through the custom properties they name".
`--json` / `dna_check` `staleness` and `dna doctor`'s identity line keep the full count and message.

**Pinned values warn.** An entry that `--force` keeps verbatim — any `from` other than
`code` that no seed rule governs, `dna allow` included — is pinned: it stops following the
code. A seed-governed entry is not pinned: its value is re-derived from the code by the next
`--force`. When the code declares the same token with another value, `dna check` prints one
line on every run (the exit code and every step's verdict are unchanged):

```
  ⚠ 1 pinned identity entry differs from the code — `dna start --force` keeps a value whose `from` is not `code` as recorded: palette.card (from: design) holds "hsl(0 0% 100%)"; the code declares "0 0% 99%" in :root (src/index.css:1) — `dna doctor` lists it with the fix
```

and `dna doctor` a `pinned-values` line with each entry, both values, where the code declares
it (file:line for a custom property), and — when the pinned value is another declaration of the property (the `:root`
one while `.dark` is read) — that one too:

```
  ⚠ pinned-values: 1 identity entry pinned with a `from` other than `code` holds a value the code does not declare — `dna start --force` keeps it as recorded
      palette.card (from: design): pinned "hsl(0 0% 100%)"; the code declares "0 0% 99%" in :root
          (src/index.css:1)
      fix: if the code is right, set the entry's `from:` to `code` in .dna/identity.yaml and run `dna start --force` (it records the declared value), or update the pinned value there with a new `at` and `reason`; if the pin is right, change the declaration
```

"What the code declares" is the definition `dna start` reads — the `tokenScopes.prefer`
choice, otherwise the last one declared outside the dark-mode variant (see
[Dark mode](#dark-mode-the-dark-value-is-never-the-default)) — so a pin is never compared
with the dark value unless you chose it. The values are compared as declared, as dna
canonicalises a colour function, as the `hsl(…)` bare channels compose to, and through a
`var()` chain (a differing chain is shown with the value it resolves to:
`"var(--white)" (→ "#ffffff")`); a pin equal to any of those is not reported. A declaration
holding a preprocessor interpolation cannot be compared: `dna check` says so on its line and
`dna doctor` names it (`unknown`). The axes are the ones `--force`'s "declared name shadowed by
an adopted entry" line compares, with the same comparison: a palette entry against a custom
property or else a DTCG colour token (`as DTCG token card (tokens/core.tokens.json)`); a type
step against a theme `fontSize` key (`as theme.fontSize.body (tailwind.config.js)`), a DTCG
type token or a custom property routed to the type scale (`--font-size-*`), compared by px;
a radius step against a DTCG radius token. `pinnedValues` is on `dna_check` and `dna_doctor`.

### CI

The pre-commit hook (`dna hook install`) only ever runs `--only=lint,cn` (plus similar, asked with `DNA_HOOK_SIMILAR=1`) — the static,
fast checks. `render` (headless Chrome) and `manifest` are the right checks to run in
CI instead, either as part of the same `dna check` invocation below (drop `--only` to
run everything installed/configured) or as a separate `dna check --only=render,manifest`
step, since they're too slow and environment-dependent to gate every local commit.

Gate PRs on `dna check` in GitHub Actions by diffing against the PR's base commit,
so the check only flags lines actually touched by the PR (not pre-existing issues
elsewhere in the repo). `dna check` defaults to `--base=HEAD`, which isn't useful in
CI — pass the PR's base SHA explicitly so the diff is computed against the branch
being merged into, not the last commit on the PR branch itself.

`--base=<ref>` and `--base <ref>` are the same run (since #352). A `--base` with no ref is
named and fails the run; it never falls back to `HEAD`.

```yaml
name: dna check

on:
  pull_request:

jobs:
  dna-check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 0 # full history so the base SHA below is resolvable

      - uses: actions/setup-node@v4
        with:
          node-version: 20

      - run: npx @calibrate-ds/dna check --base=${{ github.event.pull_request.base.sha }}
```

**Pull requests from forks.** Run this workflow on `pull_request` (as above). Never run it on `pull_request_target`, or on a `workflow_run` that checks out the pull request's head: those jobs hold your secrets and a write token, and dna on the head runs the head's code. That includes its theme config and, for an `npx` step, its `.npmrc`. `--no-exec-config` alone does not make that safe. On `pull_request`, a fork's job gets no secrets and a read-only token. To also keep the head's theme config from running (a self-hosted runner, for example), install dna before the checkout and pass the flag:

```yaml
      - uses: actions/setup-node@v4
        with: { node-version: 20 }
      - run: npm i -g @calibrate-ds/dna   # before checkout: the PR's .npmrc is not there yet
      - uses: actions/checkout@v4
        with: { fetch-depth: 0 }
      - run: dna check --no-exec-config --base=${{ github.event.pull_request.base.sha }}
```

With the flag, dna does not read the Tailwind theme (a `config-load-error` line names it) and checks fewer things.

A pull request that changes no file dna reads exits 0, with an `ℹ` line saying so. One whose
changed style files dna could not read (a `.vue` file, a file that does not
parse) also exits 0, and a `⚠` line names each file (see [Exit codes](#exit-codes)); add a
`dna check --audit` step to fail a job whose project dna cannot read at all (exit 2).

In a monorepo, run it in each dna package (`working-directory: packages/web` on the step):
the lines the pull request changed in that package are checked (see
[Which files dna reads](#which-files-dna-reads-includepaths-excludepaths-tokensources)).

`fetch-depth: 0` matters here: with the default shallow checkout, the base commit
often isn't present locally. `dna check` verifies `base` resolves before diffing and
exits non-zero with `cannot resolve base ref '<ref>' — is the history shallow?
(actions/checkout needs fetch-depth: 0)` when it doesn't — it will never silently
report "nothing to check" for an unresolvable ref.

## Security

**Trust rule:** dna runs the repository's own code to read its theme. For a repository you do not trust, pass `--no-exec-config` and run a dna installed outside that repository; the commands are in the [quick start](#quick-start). The reasons are in the threat model below.

**Threat model.** `--no-exec-config` protects you from the project you run dna on **only when dna
is not installed in that project**: a dna installed inside the project (`node_modules/@calibrate-ds/dna`)
is under the project's control, its dependencies and its `typescript` included. For a repository you
do not trust, run a global dna (`npm i -g @calibrate-ds/dna`) with `--no-exec-config`, or
`npx` started **outside** the repository with `--cwd` (`cd ~ && npx -p @calibrate-ds/dna
dna check --cwd=<repo> --no-exec-config`). An `npx` started inside the repository is not
safe: npm reads the repository's `.npmrc`, whose `node-options` can make the repository's code run
before dna starts, whose `registry` chooses where dna is downloaded from, and npx runs a dna the
repository installed. `dna doctor` warns when the dna it runs is installed inside the project root
it checks, with the flag, and (#606) when the project is inside the directory that owns a
`node_modules` on dna's real path (a monorepo root's dna run from `packages/app`) or dna is inside
the project's git top-level (found from the `.git` entries above the project; git is not run). The
warning changes nothing that is imported.

**`pnpm dlx` and `yarn dlx` (#613)** have the same exposure as `npx`: start them outside the
repository and pass `--cwd=<repo>`. Tested (pnpm 10.32): `pnpm dlx @calibrate-ds/dna …` started
inside a repository reads that repository's `.npmrc`, so its `registry` chooses where dna is
downloaded from. Not tested (only corepack's yarn shim is on this machine, and it would download yarn): Yarn 2+
reads the repository's `.yarnrc.yml`, whose `yarnPath` runs a file of the repository as yarn itself
before any command, `yarn dlx` included, and whose `npmRegistryServer` picks the registry; with
corepack, the repository's `packageManager` field picks (and corepack downloads) the pnpm or yarn
version that runs.

**git runs nothing the repository configures (#613).** A repository can arrive as an archive with its
own `.git/config`, and git runs programs that config names, even for the read-only commands dna uses
(`diff`, `log`, `ls-files`, `cat-file`, …). Every git call dna makes therefore passes
`core.fsmonitor=false`, `core.hooksPath=` the null device (`git diff` can run a `post-index-change`
hook), an empty `diff.external` and `--no-ext-diff --no-textconv` on every diff, `core.pager=cat`,
`log.showSignature=false` (a signed commit runs `gpg.program`), `protocol.allow=never` with an empty
`GIT_ALLOW_PROTOCOL` (no transport at all, whatever the repository's own `protocol.<name>.allow` says)
and `GIT_NO_LAZY_FETCH=1` (a partial clone fetches a missing object, running `core.sshCommand` or an
`ext::` url's command; the variable exists only from git 2.44, the empty allow list on every git), an empty
`credential.helper` and `core.askPass`, and `--ignore-submodules=dirty` on every diff (so git never
runs `git status` inside a submodule, under the submodule's own config). Before each call dna lists
the filter drivers git's config defines (`git config --get-regexp '^filter\.'`, which only reads)
and empties each one's `clean`, `smudge` and `process` for that call (`required=false`): as `-c`
options, and as `GIT_CONFIG_KEY_<n>` variables for a name `-c` cannot carry (one holding `=`, git
2.31 or later). The list is read once per directory per command. A repository that defines more than
1,000 filter drivers (or more than the system takes on one command line) is not handed to git at all:
the git step names that it was not checked. No dna git call needs the network. **git-lfs:** its filter is emptied too, so for a
file stored in LFS dna sees the pointer text git stores (`version https://git-lfs…`), not the file;
in diff mode such a file can read as wholly changed. Style files are rarely in LFS.

**Files dna does not read (#613).** dna reads a file of the project only when it is a regular file
(opened without blocking, checked on the open file), at most 64 MiB, whose real path is inside the
repository (the nearest directory at or above the project root with a `.git`, else the project root).
A FIFO, a device, a socket, a larger file, or a link leading out of the repository (a committed link
to `/dev/zero` or `/etc/hosts`) is not read: `dna check` counts it as skipped (`unsafe`), names
every such file (escaped) on one `ℹ N file(s) not read …` line, and `--json` / `dna_check` list
them as `notReadUnsafe: [{ file, why }]`; `dna start` names each as `unreadable` with the reason. An
include entry or a `tokenSources` directory that leads out of the repository is not walked, and is
named on the same line. A link that stays inside the repository is read as before. An entry that lies outside the repository is
named as written, with the fix (copy or vendor the file into the repository). dna's own files
(`.dna/identity.yaml`, `state.json`, `decisions.jsonl`, `log.jsonl`, `usage.json`, wherever the config
puts them, a `--ledger-dir` included) and the config file are checked for kind before they are
read or written: a FIFO, a device or a socket (and an identity, state, usage or config file over 64 MiB)
stops the command with a line naming it and the fix, never a hang or a stack. The root
`package.json` reads (the Tailwind setup check, `dna doctor`'s dna pin, the hook's pinned version)
take the same guard, at 4 MiB. Before dna asks Node to find the project's `typescript`,
`tailwindcss` or `tailwind-merge`, or imports the theme config, it checks the `package.json` files
Node would read on the way (the nearest one above the root, and `node_modules/<name>/package.json`
at each level): Node reads them with a blocking read, so one that is not a regular file is not looked
up (the package is treated as not installed, the config as not loaded, and each says why). Hook
files, the seed file, a dna install's `package.json` and a theme config's imports are checked for
kind and size only (a worktree's hooks and a global `core.hooksPath` lie outside the worktree). Not
covered: a config file you name with `--config`, the ledger and state files (a ledger may be outside
by your `--ledger-dir`), the theme config and cn helper themselves (they run anyway: see above),
and the `figma` commands' dump files.

**A file name cannot rewrite dna's output (#704).** Everything dna writes to stdout and stderr (the
finding lines, `⚠ parse-error:`, `dna doctor`, the hook run, `--json`) and every MCP text result is
escaped where it is written: a C0 or C1 control character other than a line break and a tab (ESC,
BEL, CR, …), a format character (a bidi override such as U+202E, a zero-width character) and
U+2028/U+2029 print as `\uXXXX`. Two format characters pass as written: ZWNJ (U+200C) and ZWJ
(U+200D), which move no cursor and reorder no text, and which Persian, Indic and emoji text needs (a
printed `dna allow font "…"` command pastes back as written); tag characters (U+E0000–U+E007F) are escaped. A file named with `ESC[1A ESC[2K` or `OSC 0 … BEL` cannot move the
cursor, erase an ERROR line or set the terminal title. JSON stays JSON: such a character can only
stand inside a JSON string, where `\uXXXX` is the same character, so the data (`file` in `--json`)
holds the real name. A value echoed in a finding line is cut at 80 characters with `…` (a
20,000-digit `padding:`); `--json`, `dna_check` and `.dna/log.jsonl` keep it whole. dna prints no
colour or other escape sequence of its own; the yes/no prompt (readline) is the one writer whose
cursor sequences pass, its question escaped. Output a project's own code prints while dna runs it
(the theme config, the cn helper) is escaped the same way.

**dna writes nothing into `.git`, through a link, or over a file that is not its own (#685).** #653
kept writes inside the repository, but `.git/` is inside it: a committed link
`.dna/log.jsonl -> ../.git/hooks/pre-commit` made every check (the CLI, the hook itself, MCP
`dna_check`) append JSON lines holding file names the repository chose into the executable hook, and
a file named `` $(touch x).tsx `` ran its command at the next commit. A committed config's
`"logFile": ".git/hooks/pre-commit"` did the same with no link, `"decisionsFile": ".git/config"`
broke every git command, and `"stateFile": "src/App.tsx"` had a plain `dna check --audit` replace the
source file with JSON. Now:

- **One rule for every write into the repository** (the ledger, the identity, `usage.json`, the
  config, `.gitignore`, `CLAUDE.md` / `AGENTS.md`, `.mcp.json`, `--fix`, manifests, the seed line):
  no name on the way below the top of the repository may be a link (the last name included), and
  nothing is written into the git directory (`.git` in any case, any name the disk folds to it, or the
  directory a `.git` file names). A refused write is named (`.dna/log.jsonl is a link (to
  ../.git/hooks/pre-commit) — dna writes nothing through a link inside the repository …`) and the
  command exits 1. A ledger file that is such a link (or under a `.dna` that is one) is refused when the
  config is loaded, before anything is read or written. The exceptions are the hook files
  `dna hook install` manages, under its own rules (below), and a root `CLAUDE.md` that is one link
  straight to the root `AGENTS.md` (or the reverse): a regular file, not a link, outside `.git`, which
  dna writes into. A chain of links, or one out of the project or into `.git`, is refused. A link that stays inside the project used
  to be written through; it is now refused: make it a regular file.
- **A repository config cannot choose where dna writes.** `ledgerDir`, `logFile`, `decisionsFile`
  and `stateFile` in `ds-lint.config.json` are **ignored**, said once on stderr (`dna: "logFile":
  ".git/hooks/pre-commit" in ds-lint.config.json is ignored — a repository file cannot choose where
  dna writes: …`) and by a `ledger-paths` warning in `dna doctor`. The ledger is always
  `.dna/log.jsonl`, `.dna/decisions.jsonl` and `.dna/state.json`, or your `--ledger-dir` /
  `DNA_LEDGER_DIR`. Only the config keys dna reads become run options; any other key does nothing.
  **A ledger left at the old place** (#723): when such a key names a decisions file that exists,
  `dna doctor`'s `ledger-paths` line names it and how many decisions it holds (and how many are not
  in `.dna/decisions.jsonl`), and `dna ledger copy` (`--dry-run` first, if you like) copies them
  there — a copy, never a move, and only on that command. It reads only a regular file inside the
  repository, reached through no link and not in `.git`; every line is read as any ledger line (one
  JSON object with a `"type"`), one that is not is named and not copied, and each decision is
  written as the JSON it parsed to. A decision already in `.dna/decisions.jsonl` (same type, rule,
  scope and reason) is not copied again; an `allow` recording an `in` for a rule that
  `.dna/decisions.jsonl` already records one for is refused (merge those lines by hand: the last one
  is the one dna reads). Then commit `.dna/decisions.jsonl`, delete the old file and the key.
- **A state file that is not dna's is never replaced.** A `state.json` that is not JSON, not an
  object, or an object holding none of dna's keys (`severities`, `lastAudit`, `rulesNoticeShown`) is
  named (`… is not dna's state file …`) and left byte for byte; the command exits 1. Move it away and
  dna writes a new one. An empty file, `{}`, and one a crash cut short (`{ "severities": …`) are
  written as before.

**dna writes nothing outside the repository (#653).** A repository's own `ds-lint.config.json` could
set `"ledger": { "allowOutside": true }` and point `logFile` at `~/.zshrc`; `dna check` then appended
lines holding file names the repository chose, and a file named `` app/$(touch x).css `` ran its
command when a shell read that file. Now every file dna writes — the ledger (`log.jsonl`,
`decisions.jsonl`, `state.json`), `.dna/identity.yaml` and `usage.json`, the config `dna start` /
`dna allow family` write, `.gitignore`, `CLAUDE.md` / `AGENTS.md`, `dna check --fix`'s rewrites,
`gen-manifest`'s manifests and the `dna allow` seed line — must have its real path (links resolved,
dna's own count of links) inside the repository, whatever the config, `.dna/` or a link says. It
must be a regular file or not exist yet, and is opened at that real path without following a link at
its last name (`O_NOFOLLOW`) and without blocking (a FIFO is refused on the open file). A refused
write is named (`… leads through a link to /x, outside the repository — dna writes nothing outside
the repository it checks; not written`, escaped) and the command exits 1. Specifically:

- `"ledger": { "allowOutside": true }` in a config is **ignored**, and said once on stderr:
  `dna: ledger.allowOutside in ds-lint.config.json is ignored — a repository file cannot send dna's
  writes outside the repository; to keep the ledger outside the project, pass
  --ledger-dir=<absolute directory> or set DNA_LEDGER_DIR`. A ledger key leading outside the
  project is refused as before (exit 1, nothing written).
- **The one way out is yours:** `--ledger-dir=<absolute directory>` (`check`, `similar`, `allow`,
  `start`, `doctor`, `mcp`) or the environment variable `DNA_LEDGER_DIR` (the flag outranks it).
  dna writes only `log.jsonl`, `decisions.jsonl` and `state.json` there, at exactly the directory
  named: a relative path, a directory that is a link (a link above it, such as macOS's `/tmp`, is
  fine), a ledger file there that is a link, or one that is not a regular file is named and the
  command exits 1, nothing written. (The config's `ledgerDir`, `logFile`, `decisionsFile` and
  `stateFile` are never used, #685.)
- A `provenanceSeed` outside the project is read but never appended to (see above).
- A path **you** type with `--config` that is outside the repository as written is yours: `dna start`
  and `dna allow family` write it as before. One inside the repository (or reached through a link
  in it) is held to the rule above.
- The git hook is the one write that may lawfully land outside the checkout: a linked worktree's
  hooks live in the main checkout's git directory. `dna hook install` never writes through a link
  leading outside, nor into a `core.hooksPath` outside the project (`--force` or not), and writes at
  the real path with `O_NOFOLLOW` (the mode set on the open file). Where the hooks land is judged on
  real paths: git's own git directory and common directory (`git rev-parse --git-dir
  --git-common-dir`). Both inside the checkout: as before. Otherwise only what git makes is
  followed — a linked worktree (its git directory is exactly `<common>/worktrees/<name>` and its
  `gitdir` file leads back to this `.git`) or a submodule (its git directory is the common
  directory, and that config's `core.worktree` is this checkout). A `.git` file or link naming
  another repository, a `commondir` leading out, or a git directory shipped beside the checkout
  with a forged back-pointer is refused by name, `--force` or not, and `dna doctor`'s hook line
  says why (`… dna does not install a hook in another repository, --force or not; nothing
  written`).
- `dna_check` (MCP) writes the same ledger `dna check` does, under the same rule; the other MCP
  tools write nothing.
- Not covered: a file with a second hard link (dna writes such a file in place, so the other name
  changes too; git does not store hard links, an archive may), and a race in which another process
  swaps a directory for a link between dna's check and its write.

**dna runs five kinds of your project's code, and nothing else:** your Tailwind config
(`tailwind.config.*`), the files a Tailwind 4 stylesheet loads with `@config "…"` and `@plugin "…"`
(only when dna asks your Tailwind which classes exist), your `cn()` helper (the file named by
`"cn": { "module": … }`), for `check:rendered` only, your dev server (`node_modules/.bin/vite`, which
runs your Vite config and your app) and the browser a `chromePath` in `check-rendered.config.json`
names, and your project's `typescript` package (to parse JS/TS). It
never runs your scripts or your build. Each is named below, and `--no-exec-config` stops all of
them, on every command that takes it: `check`, `start`, `doctor`, `resolve`, `mcp`, and `inventory`,
`similar` and `allow` (which run none of the first four in any mode, and with the flag do not
import the project's `typescript` either). The packages it imports from your project are listed
[below](#which-project-packages-dna-imports).

**`dna start`, `dna check`, `dna doctor`, `dna resolve` and `dna mcp` run your Tailwind config.**
A `tailwind.config.*` among your `tokenSources` is JavaScript or TypeScript, and the only way to
read its theme exactly as Tailwind does is to run it. dna imports it with a native `import()` in
its own process; theme sections written as functions are called in a worker thread, and `dna mcp`
loads a config of another project root in a child process. When Tailwind 3 or 4 is installed, the
`unknown-utility` and `contradicting-utilities` rules and `dna check --fix` ask the project's own
Tailwind, in a child process, which loads the config and its plugins too. That code runs with your
rights, exactly as `npx tailwindcss` would run it. dna does not sandbox it.

- **It says so.** The first time a process runs either file it prints one line on **stderr**:
  `dna: loading tailwind.config.ts (this runs the file's code)`, or the same with the Tailwind 4
  `@config` / `@plugin` file or the `cn()` helper's name. dna reads the `@config` and `@plugin`
  lines of the Tailwind 4 entry stylesheets and names each file before asking Tailwind; one that is
  only reached through an `@import` of another stylesheet is run by Tailwind without a line of its
  own. Once per file per process (a
  `dna mcp` server prints it once, not on every call), never on stdout, so `dna check --json` and
  the MCP protocol stream stay clean.
- **`--no-exec-config` runs none of it.** `dna start --no-exec-config`, `dna check
  --no-exec-config`, `dna doctor --no-exec-config`, `dna resolve <value> --no-exec-config` and
  `dna mcp --no-exec-config` never import the config: not in dna's own process, not in the worker,
  not in a child process, and the project's Tailwind is not asked either. The theme is named
  `not loaded (exec disabled)` where a config that failed to load is named today (a
  `config-load-error` entry, `⚠ config-load-error: tailwind.config.ts — not loaded (exec
  disabled) …`, `skipped.configLoad` in `dna check --json`, a `theme-config` line in `dna doctor`),
  and `unknown-utility` and `contradicting-utilities` are listed as not run (`exec-disabled`).
  **With the flag the theme config is not read at all**: dna does not parse it as text either,
  so nothing that only the config declares (its colours, type scale, spacing scale, `darkMode`) is
  in the token model, and `dna start --force` carries those entries forward unverified, as it does
  for a config that cannot be loaded. Everything else is read as before: stylesheets, design
  token files, the identity, your source files.
- **The `cn()` helper.** `check:cn` (and the `contradicting-utilities` rule, in a child process)
  imports the file `"cn": { "module": … }` names, to call `cn()`. With `--no-exec-config` it is not
  imported: the step prints `check:cn — did not run (exec disabled) …` and reports `status:
  "no-op"`, `reason: "exec-disabled"` (`steps.cn` in `dna check --json` and `dna_check`). The exit
  code follows the [exit contract](#exit-codes): an explicit `dna check --only=cn` that did not run
  is exit 2 (add `--allow-empty` to keep 0); in any other run the step is named and the exit code
  is what the other steps decide.
- **The render step.** `check:rendered` (a `check-rendered.config.json` with routes) starts your
  dev server, `node_modules/.bin/vite`, which runs your Vite config and app code. With
  `--no-exec-config` (or `execConfig: false`) it is not started and no browser is launched: the step prints `check:rendered
  — did not run (exec disabled) …` and reports `status: "no-op"`, `reason: "exec-disabled"`
  (`steps.render`), with the same exit code rule as `check:cn`. (Earlier releases did not
  stop it: #611.)
- **MCP.** Every tool that reads the theme (`dna_check`, `dna_doctor`, `dna_resolve`,
  `dna_start_preview`) takes `execConfig: false` for that call. `dna mcp --no-exec-config` is a
  ceiling for every call: a call that gives `execConfig: true` is run with execution off, and its
  result has one extra line saying the server flag stopped it (before 0.2.43 such a call ran the
  config: #710). On a server started without the flag, a call that gives no `execConfig` runs the
  config. The disclosure
  line is on the server's stderr, which is not part of a tool's result.
- **Not a sandbox.** Neither the flag nor the line limits what the code does once it runs: they
  let you decide, and see, which of your files dna runs.

<a id="which-project-packages-dna-imports"></a>**Which project packages dna imports, and when.**
Importing a package runs its code, so this is the full list of packages dna resolves from your
project root (as Node does) and loads:

| Package | When | Under `--no-exec-config` |
|---|---|---|
| `typescript` | Every command that reads JS/TS (`check`, `start`, `doctor`, `inventory`, `similar`, `allow`, `figma`, the MCP tools), when the project has a copy dna can use | Never imported: dna uses its own install's copy (below) |
| `tailwindcss` (3 or 4), and the `@config` / `@plugin` files and packages a Tailwind 4 stylesheet names | `unknown-utility`, `contradicting-utilities` and `check --fix`, in a child process | Never imported |
| `tailwind-merge` | `contradicting-utilities`, in the same child process, when no `cn()` module is configured | Never imported |
| your `cn()` module, and what it imports | `check:cn`, and `contradicting-utilities` | Never imported |
| your Tailwind config, and what it imports (plugins, presets) | every command that reads the theme | Never imported |

dna only *locates* `tailwindcss` and `tailwind-merge` (`require.resolve`, and a read of
`tailwindcss/package.json` for its version) before deciding whether to ask them; locating runs
nothing.

- **`typescript` (#611).**
  - **With config execution on** (the default), dna imports the project's `typescript` — the one
    that resolves from the project root, as for the project's own build — and falls back to the
    copy next to dna. This mode already runs your Tailwind config, so the
    project's `typescript` is no new trust: whatever it is (`file:`, a link, a workspace package)
    runs, like the config does.
  - **With `--no-exec-config`** (or `execConfig: false`, or a `dna mcp --no-exec-config` server),
    dna **never imports the project's `typescript`**, whatever it is and however it was installed.
    It uses only the copy dna's own install resolves (from dna's own files), imported by that
    file. The project's copy is only located (which runs nothing) and named: `dna start` and `dna
    check` print `the project's typescript (<file>) was not imported: dna was run with
    --no-exec-config …`, `dna doctor` puts it on its `typescript` line, and `dna doctor --json`,
    `dna check --json` and `dna_check` carry it as `typescript.notImported: [{ copy, file, reason
    }]`. dna's install brings its own TypeScript 5, a global or `npx` one too. When that copy is
    missing (a broken install), JS/TS files are not read and every command says so.
  - **A dna installed inside the project.** Its own `typescript` resolves through the project's
    `node_modules`, so it is whatever the project put there. dna does not try to vet it: under
    `--no-exec-config` `dna doctor` warns `dna is installed inside this project (…), so the
    project controls dna's own install … --no-exec-config cannot protect you from this project`,
    and `--json` carries `typescript.localInstall`. #606: a dna above the project root that the
    project still controls gets the same warning, worded `dna is installed in the node_modules of a
    directory this project is inside (…)` or `dna is installed inside this project's git repository
    (…)`. See the threat model above.
- **dna's own dependencies** (`postcss`, `postcss-scss`, `postcss-less`, `es-module-lexer`, `typescript`,
  `zod`, `@modelcontextprotocol/sdk`, and the optional `puppeteer-core`) are loaded from where dna is
  installed. For a local install that is your project's `node_modules`, under the project's
  control; for an untrusted repository, run a global or `npx` dna (the threat model above).

## Troubleshooting

**`⚠ N JS/TS files not read (…)`, or `skipped N (N resolver-unavailable)`.** dna brings its own
TypeScript 5 and reads JS/TS beside any `typescript` version the project has, so this means dna's
install is broken: its copy is missing, or an `overrides` entry replaced it. Install dna again
(`npm i -D @calibrate-ds/dna`, or `npm i -g @calibrate-ds/dna` for a global one); the project's
own TypeScript can stay as it is. Up to 0.2.45 dna had no copy of its own, and every project on
TypeScript 7 got this.

<a id="could-not-write"></a>**`✗ ds-lint: could not write .dna/log.jsonl (…)` and exit 1 on a run with no
errors.**

`dna check` writes three files at the end of a run: the log (`.dna/log.jsonl`), the
decision ledger (`.dna/decisions.jsonl`) and `.dna/state.json` (or in your
`--ledger-dir`). When one of those writes fails — a full
disk, a read-only checkout, a directory where the file should be — the run still prints
its whole report, then one line per failed write on stderr naming the file, the system's
error and what was not recorded, and exits **1** with `status: "error"`, whatever the
findings were: a run whose record could not be kept did not do all of its work. The MCP
`dna_check` payload carries the same as `writeFailures: [{ file, what, detail }]` (`what`
is `log`, `ledger`, `ledger-read` or `state`). Up to 0.2.21 a failed write ended the run
with a stack trace.

- When the **ledger** could not be written, `state.json` is left as it was, so the next run
  that can write records this run's decisions; the `N new trust-decision(s) →` line is not
  printed. A ledger that exists and cannot even be **read** (`could not read …`; a
  write-only file, a directory) gets nothing appended — without its entries every
  decision would look new. An `--audit` run reads the ledger once more at the end (for
  entries naming files that no longer exist); if that read fails — the file made
  unreadable while the run was going — it is named too (`could not read … again at the
  end of the run … this run's decisions were recorded before that`), exit 1.
- The line says exactly what reached the file — dna counts the bytes each write put in:
  `none of this run's 3005 log entries were recorded` when no whole line was added;
  `1200 of this run's 3005 log entries were written in full before the write failed,
  followed by part of the next one; the rest are not recorded. The partial line stays as
  it is at the end of the file; the next write starts on a new line after it` when the disk
  filled up part-way (the "part of the next one" sentence only when a partial line was
  left). For the ledger it adds that the next run records the decisions that are missing.
- A write that stopped part-way through a line (the disk filled up mid-append) leaves that
  partial line exactly where it is. The next append starts on a new line, so it cannot be
  glued onto it: in the ledger the partial line is then reported as malformed on every run
  (`.dna/decisions.jsonl:<n> is not valid JSON — skipped`), until you delete it by hand.

**`✗ dna allow: could not read|write .dna/decisions.jsonl (…)`.** `dna allow` checks the
ledger before it touches `.dna/identity.yaml`: one it cannot read or write is one named
line, exit 1, and nothing is adopted — an adoption whose reason is recorded nowhere is
the invisible decision `--why` exists to prevent. Fix the ledger and run the same command
again. If the append itself then fails (a disk filling up), the line says the value **was**
adopted, that the decision was **not** recorded, and gives the exact ledger line to add by
hand. When the failed write left part of that line at the end of the ledger, it says how
many bytes, and to add the line on a **new** line after them (or replace them with it) —
appended straight on, the two would be one malformed line. Or run the same `dna allow`
again once the ledger can be written: an entry `dna allow` wrote (`from: "dna allow"`)
whose rule has no `allow` decision in the ledger is a lost decision, and the re-run
records it — one line, with the reason identity.yaml holds for the entry (and an
`adoptedAt` field with the entry's `at`) — and says so, exit 0, identity.yaml untouched.
A `--why` different from that reason is not used, and the line says so. A ledger that
already has a decision for the rule gets nothing, whatever `--why` the re-run gives. Up to
0.2.21 either case ended in a stack trace, after identity.yaml had changed; up to 0.2.22 a
re-run answered "already legal" and recorded nothing.

**`✗ dna allow: … but the provenance seed <file> could not be written (…)`.** With
`provenanceSeed` configured, `dna allow` also appends a line for the adoption to the seed
file. When that append fails (a read-only seed, a full disk) the adoption and its
decision are already written: the command prints what it did, then this line, with the
seed line to add by hand, and exits 1. The seed file is appended to, never rewritten, so a
failed write never shortens it — but a disk that fills up part-way can leave part of the
new line at its end, with no newline. The line says which: nothing written (add the line
by hand), or how many bytes were left (add the line on a **new** line after them, or
replace them with it, so the two are not one malformed line). The adopted entry survives
`dna start --force` without the seed line. Up to 0.2.22 this ended in a stack trace, and a
full disk could leave the seed file empty (it was rewritten whole).

**`✗ dna similar: could not write .dna/state.json (…)` and exit 1.** `dna similar --audit`
records its summary (`lastAudit.similar`) in `.dna/state.json` (or your `--ledger-dir`). When that
write fails, the run still prints its findings, then this line on stderr, and exits 1 with
`status: "error"`; `dna_similar` carries `status: "error"`, the line as `error`, and
`writeFailures: [{ file, what: "state", detail }]`. The summary is not recorded, so a
later diff-mode `dna similar` reports the last one that was. Up to 0.2.22 this ended in a
stack trace.

<a id="state-unreadable"></a>**`⚠ .dna/state.json could not be read (…) — starting from an empty state`.** The severity
cache and last-audit summaries (`.dna/state.json`, or your `--ledger-dir`) are derived and local,
so dna never stops a check over them: the run goes on as if the file held nothing, which
means the "last audit" line says `no full audit recorded yet` and every rule's severity
looks new. The line gives the reason (`line 3, column 1: …` for text cut short, `the file is
empty`, `its top level is a list, not an object`, or the system's error such as `EISDIR` for
a directory or `EACCES`). A run that writes the file replaces it with a valid one, so the line
appears once; delete the file (or run `dna check --audit`) to be rid of it. A directory in its
place is not touched: the write is refused with the usual `could not write` line. Up to 0.2.25
the file was read as empty without a word.

**`dna mcp` seems to hang / print nothing when I run it in a terminal.**

This is expected — it's not stuck or broken. `dna mcp` starts a standalone MCP server
that holds the process open on stdio, waiting for an MCP client to send it JSON-RPC
messages. Run directly in a terminal with no client attached, there's nothing to
respond to, so it just sits there until you `Ctrl+C`. It isn't meant to be run
standalone to "see output" — the real usage path is registering it as an MCP server in
an IDE or chat client, e.g.:

```
claude mcp add dna -- dna mcp
```

Once a client is talking to it, `dna_check` / `dna_inventory` / `dna_similar` /
`dna_resolve` / `dna_start_preview` become available as tools it can call — see [MCP server](#mcp-server)
above.

**`Cannot find package '@modelcontextprotocol/sdk'` / `ERR_MODULE_NOT_FOUND` when
running `dna mcp`.**

This means dependencies have not been installed in a local git clone of this repository.
It does not happen on a real `npm install -D @calibrate-ds/dna` or `npx @calibrate-ds/dna`
install, because `@modelcontextprotocol/sdk` is a regular dependency in `package.json`.

If you are working from a git clone, install dependencies from the repository root:

```
npm ci
```

## Colour forms

One definition (`core/color-forms.mjs`) decides what counts as a colour, for extraction
(`dna start`), enforcement (`dna check`), `dna resolve` and `dna allow color` alike.

**Recognized**

| Form | Examples |
| --- | --- |
| hex | `#fff` `#ffff` `#2e7d32` `#2e7d32cc` (3/4/6/8 digits — any other length is malformed) |
| sRGB functions | `rgb()` `rgba()` `hsl()` `hsla()` `hwb()` |
| modern functions | `oklch()` `oklab()` `lch()` `lab()` `color()` |

**A function is a colour only with a colour function's arguments.** The name alone is not
enough: `color(primary)`, `rgb(a)`, `lab(foo)` and `hsl(brand)` are calls to something
else — typically an SCSS or LESS helper that shares the name — and are not colour forms.
What is accepted, in any letter case:

| Syntax | Examples |
| --- | --- |
| legacy, comma-separated: three components and an optional alpha | `rgb(255, 0, 0)` `rgba(0,0,0,.5)` `hsl(120deg, 100%, 50%)` `hsla(120, 100%, 50%, 30%)` |
| modern, space-separated: three components and an optional `/ alpha` | `rgb(255 0 0 / 50%)` `hsl(0.5turn 100% 50%)` `hwb(120 10% 20%)` `lab(50% 40 59.5)` `oklch(70% 0.1 150 / .5)` |
| `color()`: a colour space, its components, an optional `/ alpha` | `color(display-p3 1 0 0 / .5)` `color(srgb-linear .5 .5 .5)` `color(--my-space 0 1 1 0)` |
| Sass `rgb()` / `rgba()` over a colour and an alpha — the colour a hex or a CSS named colour | `rgba(#fff, .5)` `rgba(black, .5)` `rgba(white, .2)` |

A component is a number, a percentage, an angle (`deg`, `grad`, `rad`, `turn`) or `none`,
in any position — which component may be a percentage or an angle is not checked. The
colour spaces of `color()` are `srgb`, `srgb-linear`, `display-p3`, `display-p3-linear`,
`a98-rgb`, `prophoto-rgb`, `rec2020`, `rec2100-pq`, `rec2100-hlg`, `rec2100-linear`, `xyz`,
`xyz-d50`, `xyz-d65` (three components each) and any custom `--dashed-ident` (one or
more).

The Sass form takes any of the 148 CSS named colours, in any letter case, and only those:
`rgba(black, .5)` is a colour form — a non-hex literal like `rgba(0, 0, 0, .5)`, so `dna
check` flags it when the palette does not hold it, `dna start` lists it as an
`unnamable-observed-color`, and `dna allow color` / `dna resolve` accept it — while
`rgba(brand, .5)`, `rgba(primary, .5)` and `rgba(transparent, .5)` are not
(`transparent`, `currentcolor` and the system colours are not named colours here). A name
that could pass for a key of your own — `tan`, `linen`, `snow`, `gold`, `navy` — is a CSS
colour and counts: Sass resolves `rgba(tan, .5)` to that colour, whatever else in the
project is called `tan`. This is the only place a named colour is read. A bare keyword
(`color: red`, `border: 1px solid black`) is still not a colour form and produces
nothing.

Anything else is not a colour form: an identifier where a component belongs (`rgb(a)`,
`hsl(brand)`, `rgba(brand, .5)`, `hsl(black, .5)`), the wrong number of components
(`rgb(1)`, `rgb(1 2 3 4)`), a length (`rgb(1px 2px 3px)`), a `color()` with no known
colour space (`color(primary)`, `color(brand 500)`), a misplaced separator
(`rgb(1, 2, 3 / .5)`). For such a call `dna check` reports nothing, `dna start` neither
records it nor lists it as an `unnamable-observed-color` skip nor suggests `dna allow` for
it, and `dna allow color` and `dna resolve` refuse it (exit 1), in every property and
position below. The `border` and `box-shadow` shorthands follow the same test as every
other position: the shorthand's colour is the first literal in it that is a colour form,
so a hex-like run of the wrong length (`1px solid #12345`) holds no colour there, as it
holds none in `color:`.

**Relative colour syntax is not a colour form either** — `rgb(from #123456 r g b)`,
`oklch(from var(--brand) l c h / .5)`, `color(from #123456 display-p3 r g b)`, any colour
function whose arguments start with `from`. It is a colour *computed* from another one, so
it has no value dna can state, and it is treated the same way in every position and every
command:

- `dna check` reports it as a `relative-color-syntax` value-level skip (see *Computed /
  context-dependent forms*, below) wherever it sits — a whole `color:` / `background:`
  value, a `border` / per-side border / `outline` / `column-rule` component, any layer of
  a `box-shadow` or `text-shadow`, a `drop-shadow()` argument, a gradient stop, a `mask`,
  a `var()` fallback, an SCSS `$var`, a JS/TS style key, an arbitrary class
  (`bg-[rgb(from_#123456_r_g_b)]`) — one line per relative colour, never a colour finding;
- nothing inside it is read as a literal: neither its origin (`#123456`) nor a `var()`
  fallback or colour call within it. A declaration holding one relative colour is one
  line, not a relative colour plus a finding on its origin;
- `dna start` records nothing from it. One that holds a colour literal is listed by name
  as a `relative-color-syntax` skip, with where it was seen, because earlier versions
  observed that literal as a colour of its own;
- `dna allow color` refuses it by name (exit 1) — it would match nothing;
- a custom property holding one is an `unclassified-value` skip whose reason names
  `relative-color-syntax`, never a palette value;
- `dna resolve` answers a well-formed one as relative colour syntax (exit 0) and refuses
  a malformed one as invalid input, exit 1 — `rgb(from nonsense garbage)`,
  `oklch(from #123 l c)`, a comma'd `rgb(from #123, r, g, b)`, an origin that is not a
  colour (`rgb(from brand r g b)`), another function's channels (`rgb(from #123456 l c h)`).
  Well-formed means, after CSS comments are removed, `fn(from <origin> <channel> <channel>
  <channel> [/ <alpha>])` or `color(from <origin> <space> <channel> <channel> <channel>
  [/ <alpha>])`, with no comma:
  - the **origin** a hex, a CSS named colour, `currentcolor`, `transparent`, or a function
    call (`var(--brand)`, a colour function, a nested relative colour);
  - each **channel** (and the alpha) one of the function's own channel keywords — `r g b`
    for `rgb()` / `rgba()`, `h s l` for `hsl()` / `hsla()`, `h w b` for `hwb()`, `l a b` for
    `lab()` / `oklab()`, `l c h` for `lch()` / `oklch()`; for `color()`, `r g b` in an RGB
    space (`srgb`, `srgb-linear`, `display-p3`, `display-p3-linear`, `a98-rgb`,
    `prophoto-rgb`, `rec2020`, `rec2100-pq`, `rec2100-hlg`, `rec2100-linear`) and `x y z` in
    an XYZ space (`xyz`, `xyz-d50`, `xyz-d65`), any other space malformed — or `alpha`, a
    number, `none`, or one function call such as `calc(l + .1)` or `var(--x)` (what is
    inside a call is not checked; `var(--a)var(--b)` is two calls, malformed). A
    percentage is accepted in every channel but the hue, and an angle in the hue channel
    only — the first of `hsl()` / `hsla()` / `hwb()`, the third of `lch()` / `oklch()`.
  Keywords in any letter case. This is `dna resolve`'s test only: `dna check` reports any
  `fn(from …)` call, well-formed or not, under
  `relative-color-syntax`.

Upgrading from 0.2.21 or earlier:

- a relative colour in a `border` / `box-shadow` was a `color-family-allowlist` error (and
  a `dna start` `unnamable-observed-color` line); it is now a `relative-color-syntax`
  line. Its origin hex was a second finding (`(rgb() argument #123456)`); it is gone. A
  relative colour over a named origin in `text-shadow`, `outline`, a `var()` fallback or a
  `$var` was not reported at all; it is now a `relative-color-syntax` line;
- an origin hex is no longer an observed colour: `dna start --force` removes an observed
  palette entry that only a relative colour's origin produced (named in the identity diff
  and by the `relative-color-syntax` skip line);
- a custom property holding a paren-free relative colour (`--x: rgb(from #123456 r g b)`)
  was a palette entry; `dna start --force` removes it and names it as an
  `unclassified-value` skip;
- a palette entry you adopted with `dna allow color` holding a relative colour stays
  (nothing removes an adopted entry), but it matches nothing: `dna start --force` names it
  (`unclassified-value: palette.<name>`) and notes on its line that it legalises nothing
  — delete it;
- `dna resolve` on a malformed relative colour now exits 1.

A custom
property holding a non-colour call (`--accent: color(primary)`) is an
`unclassified-value` skip, never a palette value. A call with a nested call in its
arguments (`rgb(var(--c), .5)`, `rgb(calc(1 * 2) 2 3)`) is not a colour form either, as
before: dna cannot evaluate it.

Upgrading from 0.2.19 or earlier, where the function name alone made a call a colour:

- a finding on a helper call (`color: color(line)`, `border-top: 1px solid rgb(a)`)
  disappears, and so does its `unnamable-observed-color` line. If you adopted such a value
  with `dna allow color`, the palette entry stays (nothing removes an adopted entry) but no
  longer matches anything: delete it;
- a mistyped colour function is no longer read: `rgb(1 2 3 4)`, `rgb(0, 0, 0 / .5)`,
  `color(srgb 1 0)`. dna reported these as off-palette literals; it does not report them
  as typos, and the browser drops the declaration;
- a hex recorded from a division (`color: #888 / 2` gave an observed `#888888`) is no
  longer observed. `dna start --force` removes that entry and names it in its identity
  diff (`- grey: #888888`); an entry adopted with `dna allow` stays;
- `border: 1px solid #12345` and `box-shadow: 0 0 1px #1234567` (not a hex length) are no
  longer `dna check` errors. `dna start` never observed them.

A declared token in any of these forms enters `palette` with provenance like any other,
and a raw literal in any of them (`color: oklch(0.7 0.1 150)`, `bg-[oklch(0.7_0.1_150)]`
— Tailwind's `_` space encoding is decoded) is seen by `color-family-allowlist` /
`prefer-token` / `prefer-token-class` like any other.

**Gradient stops are colour literals too.** In a colour declaration (`background`,
`background-image`, `color`, … — CSS and JS/TS inline `style` objects alike), every stop
of a `linear-gradient()`, `radial-gradient()`, `conic-gradient()` or `repeating-*` form is
checked on its own: `background: linear-gradient(160deg, #3a3e3b, #181b19 50%)` is two
literals, each reported by `color-family-allowlist` exactly as `background: #3a3e3b` would
be, and a `var(--x)` stop is a token reference. Angles, directions, positions and keywords
(`transparent`, `currentColor`) are not colours and produce nothing. The legacy forms are
read the same way: every literal stop of `-webkit-linear-gradient()`,
`-moz-radial-gradient()` and the other vendor-prefixed gradients, and of
`-webkit-gradient(linear, …, from(#a), to(#b), color-stop(.5, #c))`.

**So are the plain colour layers of a `background`.** In `background` and
`background-image`, every top-level token that is itself a colour is checked too, beside
any gradient stops: `background: url(x.png) #010101`, `background: #fff url(y.png)
no-repeat` and `background: linear-gradient(…), #c0c0c0` each report the plain colour
(`… (colour layer #010101)`) exactly as `background: #010101` alone would.

**Every colour literal in a declaration is checked, whatever the property and wherever it
sits.** `dna check` does not stop at a list of colour properties. In a stylesheet, every
declaration has its colour literals read — hex and function forms alike — and each one is
reported by `color-family-allowlist` exactly as `color: <literal>` would be (a palette
value is legal, and is the opt-in `prefer-token` nudge, as everywhere else):

| Position | Example | The finding reads |
| --- | --- | --- |
| `outline`, the per-side and logical borders, `column-rule`, and their `-color` longhands | `outline: 1px solid #abcdef`, `border-top: …`, `border-inline-start: …`, `border-block-color: …` | `outline: 1px solid #abcdef` |
| every layer of `text-shadow` | `text-shadow: 0 0 2px #a1a1a1, 1px 1px 0 #b2b2b2` | `… (colour #a1a1a1)` and `… (colour #b2b2b2)` |
| a value holding more than one colour | `border-color: #a1a1a1 #b2b2b2`, `fill: url(#g) #fff` | `… (colour #b2b2b2)` |
| a function that takes a colour | `filter: drop-shadow(0 0 2px #abcdef)`, `color-mix(in srgb, #abcdef 40%, white)`, `light-dark(#111, #eee)` | `… (drop-shadow() argument #abcdef)` |
| a gradient outside `background` | `mask-image: linear-gradient(#abcdef, transparent)` | `… (gradient stop #abcdef)` |
| a `var()` fallback | `color: var(--x, #fff)` | `… (var() fallback #fff)` |
| a hex argument of a colour function | `rgba(#fff, .5)` — **one** literal: the call. The hex inside it is read too (`dna start` records it), and is reported *with* the call, never as a second finding | `color: rgba(#fff, .5) (argument #fff is not in the palette either)` — or just `color: rgba(#fff, .5)` when `#fff` is a palette colour |
| an old IE filter, written without quotes | `filter: progid:DXImageTransform.Microsoft.gradient(startColorstr=#80abcdef, …)` | `… (gradient() argument #80abcdef)` |
| an SCSS `$var` definition, also inside a map | `$brand: #abcdef`, `$map: (primary: #abcdef)` | `$brand: #abcdef` |

A literal that is the value's only one and sits at its top level is reported as the plain
declaration; any other names the literal and where it sat. **Where it sat is its innermost
enclosing construct**, one rule for every position: the fallback in
`linear-gradient(var(--a, #fff), …)` is a `var() fallback`, the hex in
`linear-gradient(color-mix(in srgb, #abc 40%, white), …)` is a `color-mix() argument`, and
only a stop written directly in the gradient is a `gradient stop` (`from()` / `to()` /
`color-stop()` inside the legacy `-webkit-gradient()` are that gradient's stops). A hex
inside a colour function does not make the call a second literal: `text-shadow: 0 1px 0
rgba(#fff, .6)` is labelled exactly as `text-shadow: 0 1px 0 rgba(0, 0, 0, .6)` is — not
at all, being the value's only literal.

**One finding per literal.** `rgba(#abc, .5)` is one colour the author wrote, and it is
one finding: on the call, which is what `dna allow color "rgba(#abc, .5)" …` adopts and
what `dna start` lists. When the hex inside it is not a palette colour either, the finding
says so — `(argument #abc is not in the palette either)` — so you can tell an alpha
variant of one of your colours from a colour that is new altogether. The hex never
produces a finding of its own: once the call is a palette value (declared, or adopted with
one `dna allow`), nothing about it is flagged. `dna start` is unchanged — it still records
the hex as an observed colour and names the call as the `unnamable-observed-color` skip.

A `var(--x)` reference in any
of these positions is a reference, never a finding. What is **not** read, by either tool:

- a custom property (`--brand: #abcdef` is a token definition, not usage) and the
  properties whose value is never a colour — `content`, `font-family`,
  `grid-template-areas`, `quotes`, `counter-reset`, `will-change`, `transition-property`,
  `animation-name`;
- the body of a `url(…)` (`url(#fade)` is a fragment id) and quoted text — which includes
  an IE `progid:` filter whose colours are written in quotes
  (`startColorstr='#80abcdef'`): that is a string, and neither tool reads a colour out of
  a string;
- a preprocessor expression (below).

In a JS/TS inline `style` object the same positions are read, under their camelCase names
— `outline`, `textShadow`, `borderTop`, `borderInlineStart`, `borderTopColor`, `filter`,
`maskImage`, `columnRule`, … — with a vendor prefix (`WebkitMaskImage`, `MozBoxShadow`) or
as a quoted kebab-case key (`'text-shadow'`). Unlike a stylesheet declaration, an object
key is not known to be a CSS property (`{ href: '#fade' }`), so there the key must be the
name of a CSS property that can hold a colour; a string under any other key — a
PascalCase data key such as `Color` or `Background` included — is not read as a style, by
either tool.

With `prefer-token` switched on, a palette literal in one of these positions is nudged
like any other; with it off (the default), a project whose literals in these positions
are all palette values gets the findings it got before. Its clean headline counts more
declarations, because more were checked.

**Preprocessor expressions are not colour literals.** Neither tool reads a colour out of
an expression the preprocessor computes, in `.scss`, `.less` and plain CSS alike:

- a colour function whose arguments hold a preprocessor variable, interpolation or a LESS
  escape — `rgba($c, .5)`, `rgba(@c, .5)`, `hsl(#{$h}, 50%, 50%)`, `rgba(~"@{c}", .5)`,
  `rgba(#fff, $alpha)` — is not a colour form at all: `dna check` reports nothing for it,
  `dna start` neither records it nor lists it as an `unnamable-observed-color` skip, and
  `dna allow color` / `dna resolve` refuse it as they refuse any non-colour. A custom
  property holding one is an `unclassified-value` skip, never a palette value;
- colour arithmetic — an operand of `+` or `*`, of a standalone `-` or `%`, of a `-`
  written against a hex (`#d40001-#111`, `-#d40004`), or of `/` (below) — and an argument
  of any function that is not a CSS function taking a colour (`darken(#123, 10%)`,
  `mix(#fff, #000)`, `color.adjust(…)`, `fade(…)`) is not a usage of that colour. Neither
  tool records or flags the operand, in a whole value, a `border`/`box-shadow` shorthand,
  a gradient stop or a background layer. Everything outside the expression is read as
  before: `1px solid #fff` is still `#fff`, and a call in an old IE
  `progid:DXImageTransform…(color=#e50001)` filter still holds a colour;
- division. `/` is division inside a bracket group (`(#c30009 / 2)`), and anywhere a
  colour is one of its two operands: `color: #888 / 2`, `2 / #888`, `rgb(1, 2, 3) / 2`.
  CSS never puts a colour next to a `/` — the separator sits between a position and a
  size (`background: #fff url(x.png) center / cover`), a font size and a line height, two
  grid lines, or a colour function's channels and its alpha (`rgb(0 0 0 / .5)`) — so those
  are read exactly as before, colours included. A stylesheet holding `#888 / 2` emits
  either the computed colour or the text `#888 / 2`, which no browser reads as a colour;
  in neither case is `#888` the colour used. Earlier versions read that `#888` as a
  literal in both tools;
- a hex inside a call that has a colour function's name but not its arguments —
  `color(#fff)`, `rgb(#fff)`, `rgba(#fff, half)` — is that call's argument, like the
  `#123` of `darken(#123, 10%)`. The hex inside a real colour function is still read:
  `rgba(#fff, .5)`, a `var()` fallback (`rgb(var(--c, #fff))`). The origin of a relative
  colour (`oklch(from #123456 l c h)`) is not: nothing inside a relative colour is a
  literal.

**A colour inside a function dna does not know is not read, and is not reported.** The
functions a colour is read inside are the CSS ones that take a colour: the colour
functions, the gradients (vendor-prefixed and `-webkit-gradient()` forms included),
`color-mix()`, `light-dark()`, `contrast-color()`, `device-cmyk()`, `var()` / `env()` /
`attr()` / `if()`, `drop-shadow()`, the image functions (`image()`, `image-set()`,
`cross-fade()`, `element()`, `paint()`), the maths functions, and the calls of an IE
`progid:` filter. A hex inside any other call is unread by both tools, and neither prints
a notice for it. That is deliberate. A function dna does not know is, in practice, a
preprocessor or plugin function (`darken()`, `mix()`, `color.adjust()`, `color-mod()`),
and it cannot be told apart by name from a CSS function added after this list was
written. A per-literal notice would turn `dna check`'s clean headline into a warning on
every run of a correct SCSS or LESS codebase, with nothing the author could do to clear
it. The cost is the other case: when CSS gains a new colour-taking function, a literal
inside it goes unread until the function is added to the list above.

**What `dna start` does with a colour literal it observes.** `dna start` reads a CSS
declaration with the same classification `dna check` uses — every colour literal in the
value, in every property and position listed above — and a JS/TS inline `style` value or
arbitrary class (`bg-[…]`) through the checker's own resolver, so the two sides decide
the same way, form by form:

| Literal form (CSS and JS/TS alike) | What `dna start` does | `dna check` straight after |
| --- | --- | --- |
| hex (`#1a2b3c`) | recorded as an observed palette entry, auto-named by hue (`blue`, `blue-dark`); two colours with one name get `-2`, `-3`, … in order of use, most used first, and colours used equally often in colour-value order, the lower hex first (`#2244aa` is `blue`, `#3355cc` is `blue-2`) — never the order files were read in, which differs between filesystems. An identity whose tied names followed that order (written by dna 0.2.22 or earlier) has them renamed on the next `--force`, each named in the diff: `~ blue: value #3355cc → #2244aa — #3355cc is now blue-2 (renamed)`; observed entries used equally often whose lines were in that old order are also put back in the new order on that `--force`, and the diff counts them as `re-ordered`. Only a rename between two observed entries is called one (decided from the scan, not from the line's comment): a declared token whose value changed is a plain value change. A name whose declaration was deleted from source is treated as observed on the next `--force`, so a swap it takes part in is named as a rename | clean |
| `hsl()` / `hsla()` | converted to its hex (`hsl(10 50% 40%)` → `#994433`, an alpha becomes 8-digit hex) and recorded exactly like a hex | clean |
| `rgb()` / `rgba()`, `oklch()` / `oklab()` / `lch()` / `lab()` / `hwb()` / `color()` | never auto-named (a hue name is read from hex channels): reported as an `unnamable-observed-color` skip, counted in the summary line and listed with the `dna allow color '<value>' --as <name> --why …` command | still flagged, until you declare it as a token or adopt it |
| any form the palette already holds — declared, or adopted (`dna allow`, `from: figma`, …), compared after colour normalisation | not re-listed; counted as `already covered by palette entries` | clean |
| one opaque colour in several spellings (`#336699`, `#336699ff`, `#369f`, and an `rgb()` of it), not declared | **one** observed entry: stored as its most frequent hex spelling (on a tie, the one that sorts first — never the order files were read in), counted for all of them, named by its colour, and its line says `(also written …)` for the other hex spellings; an opaque `rgb()` / `rgba()` of that colour is counted as covered by the entry (`already covered … N observed`), not an `unnamable-observed-color`. A translucent spelling (`#33669980`, `rgba(…, 0.5)`) is a colour of its own. An identity written by an earlier dna with one entry per spelling has them merged on the next `--force`: the diff lists each extra entry as removed — or, when the next colour takes over the name it freed (`blue-2` going from `#336699` to `#33669980` once `blue-3` is no longer needed), as a value change of that name | clean |

A colour seen twice in one declaration (`linear-gradient(#ff0000, hsl(0 100% 50%))`) is
two usages; one literal is never counted twice. On the stylesheet side `dna start` reads
exactly the files `dna check` lints as stylesheets — `.css`, `.scss`, `.less` and `.pcss`
(or whatever your `resolvers` config routes to the `postcss` resolver) — with the same
parser `dna check` uses, for colours, spacing, radius and font sizes alike. That parser is
chosen by extension: `.scss` is read with `postcss-scss`, `.less` with `postcss-less`, and
`.css`/`.pcss` with core postcss. So idiomatic preprocessor source parses — `//`
comments, nesting, `@use`, `@mixin`/`@include`, maps, nested properties (`font: { size:
14px }` is read as `font-size`), LESS mixin calls and `@var:` definitions — and both
tools read it the same way:

- comments are never values, including a `//` comment LESS leaves inside a value;
- an interpolated property (`#{$side}-color`, `@{prop}-color`) is not read at all, and an
  interpolated value (`#{$x}px`, `~"@{x}"`) is not a literal: no colour, length or font
  size is taken from it, though a `var(--x)` inside it still counts as a reference. A
  custom property with an interpolated value (`--brand: #{$brand}`) is declared but has
  no palette value — `dna start` lists it as an `unclassified-value` skip;
- arguments to `@include` and LESS mixin calls are not declarations, so they are not read.

A file the chosen parser still rejects is a `parse-error`: `dna start` lists the file as
skipped, and `dna check` counts the same file as skipped. A `//` comment inside a block
of a `.css` or `.pcss` file is such an error. Only CSS custom properties (`--name: value`)
count as declared palette tokens. An SCSS `$var` is not one: a colour it holds (also
inside a map) is recorded as an observed, review-annotated entry like any other literal,
and linted by `dna check` like any other literal. A LESS `@var: value;` definition
(`@brand: #abcdef;`) is not a declaration, so neither tool reads it — but an entry inside
a LESS detached ruleset (`@map: { a: #abcdef; }`) is one, and both tools read it: `dna
start` records its colour and `dna check` flags it when it is off-palette.

**`dna start` records nothing that `dna check` does not read.** Both take a value's
colour literals from the same function, so the set `dna start` observes in a project and
the set `dna check` classifies are equal — in stylesheets and in JS/TS alike. Earlier
versions listed positions here that `dna start` recorded and the checker did not lint
(`outline`, the per-side borders, `text-shadow`, `filter`, `mask-image`, a `var()`
fallback, a hex argument of a colour function, `color-mix()` / `light-dark()` arguments,
a value with more than one colour, vendor-prefixed gradients, an SCSS `$var`). All of
them are linted now, and the list is empty. (The operand of a top-level `/` was on that
list too; it is now read by neither tool — see division, above.) Consequences worth
knowing before upgrading:

- in a stylesheet, an off-palette literal added in one of those positions after your
  last `dna start` is now a `color-family-allowlist` error, where it used to pass;
- in a stylesheet, a hex in those positions that `dna start` already recorded is a
  palette value, so it stays clean;
- in a JS/TS inline `style` object it is different: a colour under one of the newly read
  keys (`borderTop`, `borderBottom`, `outline`, `textShadow`, `filter`, `maskImage`, …)
  was read by **neither** tool before, so an existing hex there is not in your identity.
  It is a `color-family-allowlist` error on upgrade until you run `dna start --force`,
  which adds it as an observed entry — and raises the `seen N×` count of an entry whose
  colour was already recorded from somewhere else;
- a **non-hex** literal in those positions, in a stylesheet or a JS/TS style object — the
  `rgba()` of a `text-shadow` or a `drop-shadow()`, an `rgb()` in `border-top` — was read
  by neither tool before. It is now flagged by `dna check`, and `dna start` handles it as
  the table above says: `hsl()` becomes an observed entry, any other form an
  `unnamable-observed-color` skip with its `dna allow color` command.

**Normalisation rule.** For `oklch()`, `oklab()`, `lch()`, `lab()`, `hwb()` and
`color()`, values are compared after: trim → lowercase → collapse internal whitespace
runs to one space → no space just inside the parens → the alpha separator written as
exactly ` / `. So `OKLCH( 0.70  0.10 150/50% )` and `oklch(0.70 0.10 150 / 50%)` are one
value. **Nothing else is equated**: percentage and number forms (`oklch(70% …)` vs
`oklch(0.7 …)`), `none` and `0`, and differing precision (`0.70` vs `0.7`) stay
*different* values, because proving them equal needs colour maths this tool does not do.
Hex and `rgb()`/`hsl()` keep exactly the normalisation they always had (hex casing and
short-hex expansion; `hsl()` canonicalized to its hex, per the shadcn/Tailwind channel
convention). The legacy `rgb()` / `rgba()` / `hsl()` / `hsla()` text a value is *printed and
stored* as is unchanged, but it is *compared* after the same whitespace rules plus the
spacing around `,`: `rgba(#aabbcc, 0.5)` and `rgba(#aabbcc,0.5)` are one colour to `dna
check`, `dna resolve`, `dna allow color` (adopting the second after the first is a no-op)
and `dna start` (covered by the entry, not an `unnamable-observed-color`). Earlier versions
compared that text with its whitespace, so `bg-[rgba(#aabbcc,0.5)]` was still flagged after
`dna allow color "rgba(#aabbcc, 0.5)"`.

**An opaque colour is its hex in every spelling.** When `dna check`, `dna resolve`, `dna
allow color` and `dna start` compare a colour with the palette, an `rgb()` / `rgba()` with
three whole-number channels from 0 to 255 — commas or spaces — and no alpha or an alpha of 1
(100%), an 8-digit hex ending in `ff` and a 4-digit hex ending in `f` are the 6-digit hex
they spell: `border-[rgb(51,102,153)]`, `bg-[#336699ff]` and `text-[rgb(51_102_153)]` are the
palette's `#336699` (a `prefer-token-class` warning naming its entries, not a
`color-family-allowlist` error), and a palette stored as `rgb(51 102 153)` makes `#336699`
legal. Nothing translucent is equated — `#33669980`, `rgb(51 102 153 / 50%)` and
`rgba(51,102,153,0.5)` are not `#336699`, and no alpha is rounded to a hex byte — and a
fractional channel is not rounded. The value is still printed and stored as written.

**What dna deliberately does NOT do**

- **No colour-space conversion of a stored value.** `oklch()`/`oklab()`/`lch()`/`lab()`/`color()` are
  stored, printed and matched exactly as their normalised original string. Converting them to sRGB hex
  needs gamut mapping, and an out-of-gamut colour has *no* exact hex — a clipped hex
  presented as your token's value would be invented data.
- **Converted for comparison only** (#456). [Near matches](#near-matches-nearmatch) and
  [contrast pairs](#contrast-pairs) convert `oklch()`, `oklab()`, `lch()`, `lab()`,
  `hwb()`, `color(srgb …)` and `color(display-p3 …)` to CIE XYZ (D65) with the CSS Color 4
  formulas (`lab()`/`lch()` are D50, adapted with Bradford) — dna's own maths, no
  dependency. The result is used to measure ΔE2000 and luminance and nothing else: it is
  never stored, printed or used for an exact match. A colour outside sRGB is measured from
  its XYZ; where an sRGB value would be needed (compositing a translucent foreground) it
  is named "out of sRGB gamut" instead of clipped. Not converted, each named with its
  reason: a `none` channel, relative colour syntax, `color-mix()`, `light-dark()` and
  every other `color()` space.
- **No cross-space equivalence.** An `oklch()` value and its visual hex twin are
  different values to dna. With `red-500: oklch(0.637 0.237 25.331)` in the palette,
  `dna resolve '#fb2c36'` does not *resolve* to `red-500`; it names it as a near token,
  `red-500  ΔE 0.1  (oklch(0.637 0.237 25.331))` (0.15 unrounded: a twin written to
  three decimals is rarely ΔE 0).
- **No colour family for these forms.** Family inference (`blue`, `green`, …) reads a
  hex's channels; a non-sRGB value has none dna will claim, so such a token is
  family-less — stated, never guessed. Consequences: a raw non-sRGB literal that is not
  a palette value is still reported by `color-family-allowlist` (naming the literal, not
  a family — exactly how a raw hex is reported today), and an *observed* non-sRGB
  literal is never auto-named into `palette` (that name is derived from hex channels);
  it is reported as an `unnamable-observed-color` skip instead, with the
  `dna allow color '<value>' --as <name> --why …` command to adopt it deliberately. For
  the same reason `dna allow color` requires `--as` for any non-hex value.
- **`hwb()` is not stored as a hex either**, although it is plain sRGB and *could* be. One
  rule for every colour function is easier to trust than "some functions silently equal
  a hex and others don't". (Near matches and contrast measure it as the sRGB it is.)
- **Computed / context-dependent forms are not colours here.** `color-mix(...)`,
  relative colour syntax (`oklch(from var(--brand) l c h)`), `light-dark(...)` and
  anything containing an inner `var()` have no single value dna can state, so they are
  never half-parsed: a declared token holding one is reported as `unclassified-value`
  with its reason, and such a value in a **CSS declaration** produces no colour finding.
  **Relative colour syntax splits in two, and the two halves point opposite ways.**
  `bg-[oklch(from_var(--b)_l_c_h)]` (and the plain-CSS `color: oklch(from var(--b) l c h)`)
  used to be read as a reference to the token `b`, exactly as `bg-[var(--b)]` is — which
  was wrong about its *value*: the colour is computed **from** `--b`, it is not `--b`'s
  colour. Its value is therefore never resolved, never a palette entry, never adoptable
  and never a colour finding — in any position, not only a whole value (see *Relative
  colour syntax is not a colour form either*, above); it is reported as a
  `relative-color-syntax` **value-level skip** (see *Coverage is accounted for, not
  assumed*, below). But `from var(--b)` does
  **consume** `--b` — delete the token and the declaration breaks — so `ghost-tokens`
  still counts it as a live use and will not report `--b` as dead, the same way it counts
  `hsl(var(--b))`. Not resolvable, still alive: the two are separate questions, answered
  separately. A malformed or unterminated call (`oklch(`), an **empty argument list**
  (`oklch()`, `rgb()`, `hwb(  )` — a function name is not a colour), and an invalid hex
  length (`#12`, `#1234567`) are parse failures routed to the same skip bucket — never
  written to an artifact, never silently dropped.
- **`dna resolve` keeps its exit-code contract.** A well-formed value that simply isn't
  in your identity answers "not a token" at exit 0 — including `hsl(var(--primary))` and
  any other colour function wrapping a `var()`, which is valid CSS that dna cannot
  resolve through, and says so, and well-formed relative colour syntax. Only genuinely
  malformed input (an invalid hex length, an empty call, a malformed relative colour such
  as `rgb(from nonsense garbage)`) is a usage error at exit 1.

### Behaviour changes for existing projects

Recognising more colour forms also corrected four things that were wrong before. If you
have an identity from an earlier version, expect these on your next run:

1. **Observed `rgb()`/`rgba()` (and modern-function) usage colours are no longer
   auto-named.** A colour seen only in usage was named from its hex channels; for a
   non-hex literal that produced a hue out of `NaN` (a green could land in the palette as
   `red`). Such a value now leaves the palette and is reported as an
   `unnamable-observed-color` skip instead (an `hsl()`/`hsla()` literal is converted to
   its hex first, so it is still named) —
   and a class that used to get a `prefer-token-class` warning pointing at that
   fabricated token now gets a `color-family-allowlist` error until you adopt the value
   deliberately with `dna allow color '<value>' --as <name> --why …`.
2. **Underscore-written arbitrary classes are decoded.** `bg-[rgb(0_0_0)]` and
   `bg-[hsl(142_71%_29%)]` previously carried a value no browser would parse
   (`rgb(0_0_0)`) and so could never match their own token; Tailwind's `_` space
   encoding is now decoded before the value is read. Comma forms and hex are unchanged.
3. **Shorthands no longer half-parse a `var()` colour.** Inside `border` /`box-shadow`,
   `rgba(var(--x), .5)` used to be truncated at the inner `)` and reported as a colour
   that was never written; it is now left alone.
4. **`dna resolve` rejects invalid hex lengths.** `#12` and `#1234567` answered "not a
   token" (exit 0); they are malformed, and are now `invalid` (exit 1).

## Custom property names

**Which `--name` declarations are tokens.** Every command reads a custom property's name
with one rule, taken from the CSS grammar: `--` followed by one or more letters, digits,
`_`, `-` or non-ASCII characters. Names are **case-sensitive** — `--Upper` and `--upper`
are two tokens — and a digit or a `_` may come first (`--9lives`, `--_priv`). The same
rule reads the name inside `var(--name)`, so a declaration, its aliases, its uses and
`ghost-tokens` always agree on which token is meant. A reference is one `var()` call:
`var(`, optional CSS whitespace (space, tab, newline, form feed, or a CSS comment), the
name, optional CSS whitespace, then `)` or the `,` of a fallback — so `var(--a/**/)` in a
theme config is a use of `--a`. `dna start` (tiers, aliases, the
`hsl(var())` composition scan, consumption) and `dna check` read that one rule, so
`var(--a b)` and a `var()` with a U+00A0 before or after the name are a reference in
neither. The name is written to
`.dna/identity.yaml` exactly as declared, and `dna resolve`, `prefer-token-class` and
class matching (`bg-Upper`) use it with its case.

Three kinds of `--…` declaration are valid or near-valid CSS that dna does not carry. Each
is a **named skip**, never dropped:

| Declared as | Why it is not carried |
| --- | --- |
| `--a\:b`, `--a\31` (a CSS escape) | One name has many escaped spellings and dna does not decode them, so it could not match the declaration to its `var()` references; an escaped `:` would also end the key in `identity.yaml`. |
| a name containing a non-ASCII whitespace character (U+00A0, U+3000, …) | CSS allows it; the identity file is whitespace-delimited text and cannot hold it in a key. |
| `--` on its own, or a name with any other character (`--a.b`, `--a$b`) | Not a custom property name. |

`dna start` prints one line per such property with every place it is declared and the
value there, counts it on the summary line and turns the headline to `⚠`:

```
⚠ identity created — .dna/identity.yaml
  palette: 3 declared + 0 observed-in-usage … · 1 token(s) skipped (1 unsupported-token-name) — see warnings
  ⚠ unsupported-token-name: --a\:b — declared in src/tokens.css:4 with value "#666666"; the name uses a CSS escape, … — not recorded in the identity
```

**What the summary line counts as skipped.** Each skipped thing is counted as what it is:
a *file* dna could not read or parse (`parse-error`, `unreadable`, `config-load-error`), a
*theme section* of a config that loaded and could not be read
([`theme-section-not-read`](#theme-sections-written-as-functions)), a declared *token* it
could not take in (`unclassified-value`, `duplicate-type-name`, `unsupported-token-name`),
or a *value* observed in usage that it could not record (`unnamable-observed-color`). Only the units that occur are named — `3 token(s) skipped
(…)`, `5 value(s) skipped (5 unnamable-observed-color)`, `1 file(s), 2 token(s) and 5
value(s) skipped (…)` — and the counts add up to `skipped.count`. (Up to 0.2.19 a bucket
that was not purely token-level was labelled `file(s)` whatever was in it.)

**An unnamable value the project has already decided on.** A literal `dna start` cannot
name (`rgba(255, 255, 255, 0.1)`) that carries a `ds-lint-ignore` — `-line`, `-next-line`
or a `-start`/`-end` block — is still listed and still counted, but the line says so and
shows the recorded reason instead of suggesting `dna allow`:

```
  ⚠ unnamable-observed-color: rgba(255, 255, 255, 0.1) — observed in usage but dna cannot derive a colour name from it (…); its one site carries a ds-lint-ignore (ignored at src/a.css:12: "white hairline") — nothing to adopt
```

A value ignored at some sites and bare at others says both (`1 of 2 sites carries a
ds-lint-ignore (…) and 1 is bare (src/b.css:9) — adopt it deliberately …`). A list of
more than 5 locations — the ignored sites of one reason, or the bare ones — is printed
as its first 5 and `and N more`, and the line ends by naming `dna start --force --all`,
which prints every location; `detail` and `ignored.at` / `ignored.bareAt` in the result
and in `dna_start_preview` always hold them all. "Covered" is
`dna check`'s own answer, read with its own ignore reader: every finding `dna check`
would raise on that site is suppressed by an ignore there (an ignore naming a rule that
does not fire, a rule set to `off`, or a line in `.dna/decisions.jsonl` — which `dna check`
writes and never reads back — cover nothing). In `skipped.files[]` of `dna_start_preview`
the entry gains `ignored` (`{ sites, covered, bare, at: [{ file, line, via: "inline" |
"block", reason }], bareAt? }`), absent when no site is covered.

**A name that is also a JavaScript object member** — `--constructor`, `--toString`,
`--hasOwnProperty`, `--__proto__` — is an ordinary token: recorded with its own value and
its real tier, diffed, checked, resolved and adoptable under that name like any other. The rendered check
(`dna check --only=render`) verifies it like any other too, and a class such as
`text-valueOf` that names no token of yours is simply not a token class. (Up
to 0.2.19 the first three were written with `tier: undefined`, and `--__proto__` was
reported as an `unclassified-value` skip.)

`dna check --audit` names the same properties (`N custom properties not tracked
(unsupported name)` on the headline, the same `⚠ unsupported-token-name:` line, and
`skipped.unsupportedNameCount` / `skipped.unsupportedNames` — `[{ prop, reason, detail,
declarations: [{ file, line, value }] }]` — on the result and the `dna_check` payload).
Such a property is not a `ghost-tokens` candidate and a `var()` reference to it is not
counted as a use of any token; like `aliasScan`, it sits outside the file-coverage
reconciliation.

**A token declared with more than one value.** A custom property is often declared again
under another selector or at-rule — `.dark { --bg: … }`, a `prefers-color-scheme` media
query, a scoped theme class, a second file. `dna start` reads **the last value declared**
(token sources in [the order they are read in](#which-files-dna-reads-includepaths-excludepaths-tokensources) —
the entries as listed, the files one glob matches by path — then source order within a
file) — **except a value under the project's declared dark-mode variant**, which is never
the default while another definition exists (see [Dark mode](#dark-mode-the-dark-value-is-never-the-default)
below) — and that is the value in the
identity. Every *other* value is reported, with the selector / at-rule it sits in and its
file and line (here a project with no declared dark-mode variant, so `.dark` is an ordinary
selector):

```
  palette: 2 declared + 0 observed-in-usage … · 1 custom property declared with more than one value (the last is read) — see warnings
  ⚠ 1 custom property is declared with more than one value — dna reads the LAST one declared; the other value is in no identity entry:
      --bg: reads "#000000" in .dark (src/tokens.css:9) — 1 other value: "#ffffff" in :root (src/tokens.css:2)
      to record another value, add this to ds-lint.config.json, then run `dna start --force`:
        "tokenScopes": { "prefer": [":root"] } — reads 1 property from :root instead: --bg
      to keep the values read now and record that choice: add "tokenScopes": { "prefer": [".dark"] } to ds-lint.config.json
```

**The block ends with the config that reads the other value** while the config sets no
[`tokenScopes`](#choosing-which-declaration-is-read-tokenscopes) key. Each snippet is one
member of the config object, ready to paste, and is worked out by running the same choice
`dna start` makes with that one `prefer` entry: its count is exactly the properties whose
recorded value it changes, and the contexts it names are the ones it really reads them
from. For each other value, the entry is that value's context written the shortest way that
reads it: `@layer base › :root` is written `":root"` (a layer is skipped), unless `":root"`
would also match a later `:root` declaration and read that one instead — then the layer is
named (`"@layer base › :root"`). When the other values sit in more than one context, there
is one snippet per context, each with its count, the largest first (to prefer several, list
them in one `prefer` array: a later entry overrides an earlier one). A value that no
one-entry list can read — every entry matching its declaration also matches a later one, as
with a fallback pair in one block, or a `:root` in one file overridden by a `:root` in a
later file — gets no snippet: a line names each such value, where it is declared and what is
read instead, and says to remove the declaration that is not wanted or move it to a scope of
its own. The last line is the
entry that keeps every value read now — adding it records that choice, and `dna doctor`
stops warning. With `--config=<file>` the lines name that file and the command passes it
on. The same data is `tokenScopesHint` on the `runStart` result and in `dna_start_preview`
(`{ suggestions: [{ entry, snippet, count, names, contexts }], keep: { entry, snippet } |
null, unreachable: [{ name, value, context, file, line, instead: { context, file, line } }],
unspellable: [context], lines }`, `lines` being the text printed; `unspellable` names a
context no entry can spell — a selector holding ` › ` — on a line of its own). With the key set none of
this is printed: the key's own report below says what it does. `dna doctor` gives the same
text on its `token-scopes` line until the key is set (see below).

The block prints the first 8 properties (by name) and then `… and N more`; the header and
the summary line always give the full count. **`dna start --all`** prints every property
instead (and every row of the other lists `dna start` cuts short: the `--force` diff's rows
per kind and the `tokenScopes` "declared in no preferred scope" line, at 8, and the
locations of an unnamable value that carries an ignore, at 5); over an existing
identity that is `dna start --force --all`. The `… and N more` lines name that flag first;
the MCP route they also name needs `force: true` on `dna_start_preview` once an identity
exists, or the tool answers `no-op`. The `--force` diff's own cap line is different: the run
that printed it has already replaced `.dna/identity.yaml`, so repeating it shows "identity
unchanged" and no rows. Give `--all` on the run itself; to see the rest afterwards, compare
the file with its previous version in version control. (`--all-findings` stays `dna check`'s.) Every record is in
`redefinedTokens` of the `dna_start_preview` payload (`[{ name, value,
context, file, line, others: [{ value, definitions: [{ context, file, line }] }] }]`) and
in `redefinedTokens` on the `runStart` result — the cap shortens the printout, not the
record. Values are compared the way the `--force`
diff compares them, so `#FFF` declared again as `#ffffff`, or one value repeated under
several selectors, is not a second value and is not reported — and neither is a value
that is only *spelled* differently: whitespace that separates nothing (`var(--x)` /
`var( --x )`, `rgb(1,2,3)` / `rgb(1, 2, 3)`), or the case of a keyword that is the whole
value (`red` / `RED`, `currentColor` / `currentcolor`). Colours are equal exactly when
`dna check` and `dna resolve` treat them as equal: `rgb(255, 0, 0)` and `#ff0000` are one
opaque colour, `rgba(255, 0, 0, 0.5)` is another (see [Colour forms](#colour-forms)), and
`var(--Brand)` / `var(--brand)` are two values — names are case-sensitive. A project with no such
token prints nothing new. The report does not change what is recorded or enforced: a
literal equal to one of the *other* values is still treated as a value the identity does
not hold. To record a different value than the last one, name the context that is
canonical with [`tokenScopes`](#choosing-which-declaration-is-read-tokenscopes) below, or
edit the entry in `.dna/identity.yaml`, or adopt the value with `dna allow color`.

#### Dark mode: the dark value is never the default

A project that writes its light theme in `:root` and its dark theme in `.dark` after it
would otherwise have its dark values recorded, as the last declared: `card` near-black while
every card in the app is white, a correct light literal a `color-family-allowlist` error,
`dna resolve "#ffffff"` answering "not a token", a contrast pair checked on the wrong
colours. So a definition under the project's **declared dark-mode variant** is never the
one read by default when the same property has another definition (ADR-0004). The
variant is what the project declares, plus the two conventional dark selectors (#674) —
never another selector that happens to contain the word "dark":

| The project declares | The dark-mode variant |
| --- | --- |
| anything, with or without a theme config | a definition inside `@media (prefers-color-scheme: dark)` (the feature as one of the query's `and` terms, any spacing or case; not under `not`, and not when another query of the list lacks it) |
| anything, with or without a theme config (#674) | the conventional dark selectors `.dark` and `[data-theme=dark]` (any quoting), each also on `:root` / `html` (`:root.dark`, `html[data-theme="dark"]`); a row says `(passed over :root.dark, a conventional dark-mode selector)` |
| `darkMode: 'class'`, `['class']`, `'selector'` or `['selector']` in the theme config dna reads | `.dark`, and `:root.dark` / `html.dark` |
| `darkMode: ['class', '<selector>']` or `['selector', '<selector>']` | that selector (`[data-mode="night"]`), and the same on `:root` / `html`, besides the conventional ones |
| `darkMode: 'media'`, `false`, or no `darkMode` | the media query and the conventional selectors only |
| `darkMode: ['variant', …]`, any other form, `presets` with no `darkMode` of the config's own, a `darkMode` getter that throws (the rest of the config is still read), a config that does not load | the media query and the conventional selectors only — and `dna start` and `dna doctor` print `darkMode not read: …` with the value and why, whenever a property is declared with more than one value |
| Tailwind 4's `@custom-variant dark (…)` (or `@custom-variant dark { … }`) in a token-source stylesheet | not read as a selector — named the same way, with the at-rule and its file and line: `darkMode not read: @custom-variant dark (&:is(.dark *)) in src/index.css:2 is a Tailwind 4 custom variant, which dna does not read — …` (also `darkModeVariant.notRead`) |

A selector is the variant when it is the definition's whole context (`@layer` wrappers
skipped, as for [`tokenScopes`](#choosing-which-declaration-is-read-tokenscopes)), or a
list each of whose selectors is: `.dark .card`, `body.dark`, `@media (min-width: …) ›
.dark`, `.dark-sidebar`, `.theme-dark` and `[data-theme=night]` (unless `darkMode` names
it) are ordinary scopes. Before #674 a `.dark` or `[data-theme=dark]` block that no `darkMode`
named was read as any other selector, so a project with `:root.dark` and no `darkMode` key
had its dark values recorded as the tokens on `dna start --force` (team-scenario b2); it is
now the dark theme with or without a theme config. Tailwind 4's CSS `@custom-variant dark (…)` is named, not read (the table's last row).

Everything else keeps the last-declared rule: a scoped override declared after `:root`
(`.app { --primary: … }`) is still the value read, and a property declared **only** under
the variant (a `.dark`-only `--glow`) is still recorded from there — never dropped. When
every definition is under the variant, the last one is read. [`tokenScopes`](#choosing-which-declaration-is-read-tokenscopes)
overrides all of it (`"prefer": [".dark"]` records the dark values). The rule is applied
in the one function every axis reads through — palette, type, spacing, radius, the
declared scale, `var()` chains, the font table — so `dna check`, `dna resolve` and the
MCP tools follow it through the identity.

The choice is printed. On the shadcn layout (`:root` and `.dark` in `@layer base`,
`darkMode: ['class']`):

```
  palette: 2 declared … · 2 custom properties declared with more than one value (the last outside the dark-mode variant is read) — see warnings
  ⚠ 2 custom properties are declared with more than one value — dna reads the last one declared outside the dark-mode variant ".dark" (tailwind.config.js darkMode: ['class']) or @media (prefers-color-scheme: dark); the other values are in no identity entry:
      --card: reads "hsl(0 0% 100%)" in @layer base › :root (src/index.css:2) (passed over @layer base › .dark, the Tailwind darkMode variant) — 1 other value: "hsl(60 4% 12%)" in @layer base › .dark (src/index.css:3)
      --muted: reads "hsl(60 5% 95%)" in @layer base › :root (src/index.css:2) (passed over @layer base › .dark, the Tailwind darkMode variant) — 1 other value: "hsl(60 4% 18%)" in @layer base › .dark (src/index.css:3)
      to record another value, add this to ds-lint.config.json, then run `dna start --force`:
        "tokenScopes": { "prefer": [".dark"] } — reads 2 properties from @layer base › .dark instead: --card, --muted
      to keep the values read now and record that choice: add "tokenScopes": { "prefer": [":root"] } to ds-lint.config.json
```

When the rule changed a choice, each `redefinedTokens` record (on the `runStart` result,
in `dna_start_preview` and on `dna doctor`'s line) carries `reason` —
`"last-declared-outside-dark-mode"`, `"last-declared"` or `"tokenScopes.prefer"` — and
`passed` (`[{ context, file, line, how: "selector" | "convention" | "media" }]`, the dark-mode definitions
passed over; a row says `(passed over @layer base › .dark, the Tailwind darkMode variant)`, or
`…, the prefers-color-scheme: dark variant` for the media query), and the result carries `darkModeVariant`: `{ variant, selector, config,
declared, notRead, applied }`. A project with no declared variant, or with no property
defined both in and out of it, prints and returns exactly what it did before.

**Upgrading.** An identity written by dna 0.2.24 or earlier on such a project records the
dark values, and `dna check` reads values from the identity — so its findings change only
once `dna start --force` re-reads them. Until then `dna doctor`'s `token-scopes` line is
`warn` ("The identity is stale against the dark-mode rule — N palette entries record a
value `dna start` no longer chooses"), with a row per entry giving both values and
`dna start --force` as the fix (`tokenScopesStale` in `--json` / `dna_doctor`). That run's
diff names each entry that moves (`~ card: value hsl(60 4% 12%) → hsl(0 0% 100%)`); a
second run is byte-identical.

#### Choosing which declaration is read (`tokenScopes`)

On a project whose scopes dna cannot tell apart — a `[data-mode="night"]` block no
`darkMode` names, a brand class, two files that both write `:root` — the default can
still record a value the app does not show by default. `tokenScopes`
in `ds-lint.config.json` names the contexts whose declarations are the canonical ones:

```json
{ "tokenScopes": { "prefer": [":root", ".app"] } }
```

**It is opt-in.** Without the key the default rule above is read (the last value declared,
outside the declared dark-mode variant); the only additions are the snippets above and the
`dna doctor` warning below, and only for a project that redefines a custom property. With it, the
values change on the next `dna start --force` — never before, and never on `dna check` —
and that run's diff names each entry that moved, as it does for any other value change.

**An entry is a context as dna prints it**: the enclosing selectors and at-rules of a
declaration, outermost first, joined with ` › ` — the text after `in` on each line of the
block above (`:root`, `.dark`, `@media (prefers-color-scheme: dark) › :root`), so an entry
can be copied from that printout. An entry matches a declaration when, segment by segment,
it is that declaration's context:

| Rule | Example |
| --- | --- |
| Segments are compared exactly, after runs of whitespace are collapsed. No regex, no wildcard, no prefix match; case-sensitive; quotes and combinator spacing are not rewritten. | `:root` does not match `:root.dark`, `.dark :root` or `:ROOT`; `[data-theme="dark"]` does not match `[data-theme=dark]`. |
| `@layer` wrappers are skipped: a cascade layer changes which rule wins, not which scope a declaration is for. An entry may still name the layer, and then matches only that. | `:root` matches `@layer base › :root`. `@layer base › :root` does not match a bare `:root`. |
| Every other at-rule is part of the scope and must be named. | `:root` does not match `@media (prefers-color-scheme: dark) › :root` or `@supports (…) › :root`; the entry `@media (prefers-color-scheme: dark) › :root` does. |
| A selector segment also matches one selector of a comma-separated list. | `:root` and `.light` each match `:root, .light`; so does `:root, .light` itself. |
| A nested rule (SCSS, LESS, CSS nesting) is one segment per level, `&` left as written; a rule nested inside a scope is not that scope. | `:root` does not match `:root › .card`; the entry `:root › .card` does. |

**Order is precedence, written like the cascade:** a LATER entry overrides an earlier one.
`[":root", ".app"]` means "the app scope overrides root": a property declared in both is
read from `.app`, one declared only in `:root` from `:root`. Among several declarations in
the winning scope (two `:root` blocks, a second file) the last one declared is read, as
always. **A property no entry matches is never dropped**: it is read by the default rule,
exactly as without the key (the last declaration outside the
[dark-mode variant](#dark-mode-the-dark-value-is-never-the-default)), and `dna start` names
each such property.
`var()` chains follow the same choice — with `--card: var(--white)` and `--white` declared
in both `:root` and `.dark`, `card` resolves through the `--white` the preferred scope
declares. Every axis that reads custom properties does (palette, type, spacing, radius,
the declared scale), and because `dna check`, `dna resolve` and the MCP tools read
custom-property values only from the identity `dna start` wrote, they agree with it.

The report says which rule chose, and still lists every other value:

```
  palette: 2 declared + 0 observed-in-usage … · 1 custom property declared with more than one value (read per tokenScopes.prefer) — see warnings
  ⚠ 1 custom property is declared with more than one value — dna reads the one declared in a tokenScopes.prefer scope (":root" — within the scope the last declared is read), and the LAST one declared where no preferred scope declares the property; the other value is in no identity entry:
      --bg: reads "#ffffff" in :root (src/tokens.css:2) (tokenScopes.prefer) — 1 other value: "#000000" in .dark (src/tokens.css:9)
  ⚠ tokenScopes: 1 custom property is declared in no tokenScopes.prefer scope and is read as last declared: --glow in .dark (src/tokens.css:12)
```

A redefined property that no preferred scope declares has `(last declared: in no
tokenScopes.prefer scope)` in its row instead — or, when the dark-mode rule passed over its
last definition, `(last declared outside the dark-mode variant: in no tokenScopes.prefer
scope; passed over .dark, the Tailwind darkMode variant)`, and the header's "the LAST one
declared where no preferred scope declares the property" names the variant. The "declared in
no tokenScopes.prefer scope" line is then two: the properties read as last declared (a
`.dark`-only one among them), and, on a line of its own, those read as the last declared
outside the dark-mode variant. `dna doctor`'s
`ok` line then adds `where no entry declares a property, the last one declared outside the
dark-mode variant … is read`. With the key set, each `redefinedTokens`
record adds `reason` (`"tokenScopes.prefer"` or `"last-declared"`) and, for the former,
`preferred` (the entry that matched), and the `runStart` result and
`dna_start_preview` carry `tokenScopes`: `{ prefer, problems, unmatched,
outsidePreferred: [{ name, context, file, line }] }`. Without the key neither is present.

**Nothing about the key is silent.** A `prefer` entry that matches no custom-property
declaration in the token sources is a `⚠` line in `dna start` and a `warn` on the
`token-scopes` line of `dna doctor` (`tokenScopesUnmatched` in `--json` / `dna_doctor`),
which otherwise states each entry and how many declarations it matches. A key of the
wrong shape is named the same way (`tokenScopesProblems`): `tokenScopes` not an object,
`prefer` missing, not an array, or empty (`{ "prefer": [] }` does nothing), an entry that is not a non-empty string, a repeated
entry, or a key other than `prefer` — there is no `report` list, because every value that
is not chosen is already reported. The usable entries of a partly malformed list still
act.

**Without the key, `dna doctor` warns while a custom property is declared with more than
one value**, reading the token sources the way the key's own check does:

```
  ⚠ token-scopes: 3 custom properties are declared with more than one value and the ds-lint config sets no "tokenScopes" key — `dna start` records the LAST one declared
      card: reads "60 4% 12%" in @layer base › .dark (src/index.css:3);
          also "0 0% 100%" in @layer base › :root (src/index.css:2)
      …
      fix: to record another value, add this to ds-lint.config.json, then run `dna start --force`:
             "tokenScopes": { "prefer": [":root"] } — reads 3 properties from @layer base › :root instead: --card, --muted, --muted-foreground
           to keep the values read now and record that choice: add "tokenScopes": { "prefer": [".dark"] } to ds-lint.config.json
```

— a row per property (the first 8, then `… and N more`) with each value as declared, then
the same lines `dna start` prints (`dna start` instead of `dna start --force` while there is
no identity). When the [dark-mode rule](#dark-mode-the-dark-value-is-never-the-default)
changed a choice, the line says `dna start` records the last one declared outside the
dark-mode variant (naming it, as `dna start` does) and carries `darkModeVariant`; an
identity that still records the dark-mode values is named stale on the same line, its
entries first and `dna start --force` the first fix (see Upgrading, above). `--json` / `dna_doctor` carry the count and the first 8 names in `detail`, the
snippet in `fix`, every record in `redefinedTokens` (the shape `dna start` gives) and the
suggestions in `tokenScopesHint`. Once the key is set the line is the one described next. A
project that declares every custom property once (or repeats one value) gets no line.

**An identity older than the key.** `dna check` and `dna resolve` read values from the
identity, so setting or changing `tokenScopes` does nothing until `dna start --force` has
re-read them. `dna doctor` says when that is pending: the `token-scopes` line is `warn`
and names each palette entry that records one declaration's value while the config now
chooses another, with both values on a row of its own —

```
  ⚠ token-scopes: tokenScopes.prefer: ":root" — 2 declaration(s). The identity is stale against tokenScopes — 1 palette entry records a value the config no longer chooses — run `dna start --force`
      bg: records "#000000" from .dark; :root now gives "#ffffff"
      fix: run `dna start --force`: it re-reads each value, and its diff names every entry that changes
```

— the first 8, then `… and N more`; `tokenScopesStale` in `--json` / `dna_doctor` holds
every one (`[{ name, recorded, recordedContext, now, context, file, line }]`). It is read
from the token sources alone, and it names an entry only when the recorded value is
another declaration's and not the chosen one's: an entry you adopted (anything not
`from: code`) is not compared, nor a property declared once, nor a value `dna start`
rewrote on the way in that matches no declaration as written.

**Entries you recorded keep their value.** An adopted entry (`dna allow`, `from: figma`,
`from: design`, anything not `from: code` that no seed rule governs) survives `--force`
verbatim, as it always has. When it disagrees with the newly preferred declared value, the
"declared name shadowed by an adopted entry" line names both values — the declared one being
the preferred one, with where it is declared, and, when the adopted value is another
declaration of the property, that one by name — and `dna check` and `dna doctor` warn while
the two differ (see [pinned values](#from-seed-rules-and-hand-fixes)). Set the entry's `from`
to `code` (or delete it) if the declared value should be recorded instead.
Entries observed in usage can come and go with the choice: a literal equal to the newly
recorded value is no longer listed as "declared nowhere", and one equal to the value no
longer recorded may be. dna only reads: nothing in your stylesheets is rewritten, and the
other theme's values stay outside the identity (a literal equal to one is still a value
the identity does not hold).

### Behaviour changes for existing projects

Projects whose custom properties are all lowercase-kebab (`--text-primary`) and declared
once are unaffected: `dna start`, `identity.yaml` and `dna check` output are unchanged.
Otherwise, on the first run after upgrading:

1. **Names that were left out are now entries.** A property with an uppercase letter or a
   `_` anywhere in its name (`--fontSize`, `--my_token`, `--Upper`, `--_priv`) was read by
   no command — not in the identity, not a `ghost-tokens` candidate, and `var(--fontSize)`
   was not a reference. It is now a declared entry (palette, or the scale its value
   belongs to); `dna start --force` lists each one as added, and `dna check --audit` may
   report it as an unused token or count uses of it for the first time.
2. **A digit-first or `-`-first name gets its real value.** `--9lives: #444` was written to
   the identity as `9lives: var(--9lives)`, a reference to itself. It now holds `#444`;
   `--force` reports the value change.
3. **`--force` names a `tier` or `resolves` change.** When an entry's inferred `tier` or
   `resolves` moved, the diff could only say that one line differed with no explanation.
   It is now listed with the entry's other annotation changes (`~ brand: tier (none) →
   "primitive"`). A newly read alias can make an existing entry a primitive, which is
   where you will see it.
4. **A themed project gets the "more than one value" block** above on every `dna start`
   that writes an identity. Nothing in the identity changes because of it.

## Rules

### How the `rules` config combines with the built-in defaults

`rules` merges with the built-in rule table **per rule**. Every default rule is active
unless your config names it — listing one rule does not disable the rest:

```json
"rules": {
  "color-family-allowlist": { "severity": "error", "allowedFamilies": ["green"] }
}
```

Here `color-family-allowlist` takes your settings; `arbitrary-values`, `ghost-tokens`,
`off-grid-spacing`, `prefer-token-class`, `builtin-type-size` and `prefer-scale-step` keep
their built-in defaults and run (and `font-family-allowlist`, once `.dna/identity.yaml`
has a `fonts` block: until then that rule is not in the table at all; and `unknown-utility` and
`contradicting-utilities` in a project with a Tailwind setup only — see [Utility
classes](#utility-classes-unknown-utility-and-contradicting-utilities)). Each rule you *do* name is merged **shallowly** on top of
its default, so a partial entry keeps the fields you left out:

```json
"rules": { "ghost-tokens": { "allow": { "legacy-ink": "kept for the old theme" } } }
```

keeps `ghost-tokens`' default `severity` (`warn`) and `severityReason`. (An `allow` key is the
bare token name: `"legacy-ink"` keeps `--legacy-ink`. A key written `"--legacy-ink"` matches no
token, and `dna doctor` names it; so does an allow for a token that is used now, or one the
theme config references, which `ghost-tokens` counts as use — see [Decisions that
drifted](#decisions-that-drifted).) A `severity` or
`severityReason` you write always wins over the default's.

**To turn a rule off, say so explicitly** — omission no longer disables anything:

```json
"rules": { "prefer-token-class": { "severity": "off" } }
```

**A rule written as a plain string is its severity.** `"prefer-token": "error"` is
`{ "severity": "error" }` (the rule keeps its other defaults), and `"error"`, `"warn"` and
`"off"` are the three allowed. Before 0.2.31 a string was read as `off` with only a warning. A
string that is not one of the three (`"prefer-token": "eror"`) is a named config error, exit 1,
nothing checked or written (`dna doctor`, which is advisory, names it on its `rules` line); an
entry that is neither an object nor a string (`3`, a list) is still named and read as off.

Every other top-level config key (`includePaths`, `tokenSources`, `scale`, `resolvers`,
`tokenScopes`, …) still *replaces* the default outright. `rules` is the only key that merges.

**`resolvers`** (default `'auto'`) picks which parser resolves a matched file to the
normalized IR. `'auto'` (the default) tries each registered resolver's own file-type
test (`jsts` for `.js`/`.jsx`/`.mjs`/`.cjs`/`.ts`/`.tsx`, `postcss` for
`.css`/`.scss`/`.less`/`.pcss`) and uses whichever matches. Set it to an object —
`{ "<file>": "<resolverName>", "default": "<resolverName>" }` — to force a specific
resolver per file or as a fallback, bypassing the auto-detect test entirely
(`core/lint.mjs` L32; `resolverFor` in `core/resolvers.mjs` L321-323).

### Which class strings dna reads in JS/TS

Every rule that judges a class — `color-family-allowlist`, `arbitrary-values`,
`prefer-token-class`, `off-grid-spacing`, `builtin-type-size`, `unknown-utility`,
`contradicting-utilities` — and [`dna check --fix`](#dna-check---fix--exact-token-rewrites)
and `dna start`'s observed values read the classes of a JSX `className` — or `class`, as Solid and
Preact write it — and of a [`cva` / `tv` call](#cva-and-tv-variants) and a component's own
[class props](#class-props-of-your-components-classattributes) through **one** walk, so
they always agree on which strings hold classes. It reads the attribute's string or template
literal and every string below it:

- the arguments of a class helper — `cn`, `clsx`, `classnames`, `classNames`, `cx`,
  `twMerge`, `twJoin`, and the names your config lists in [`classHelpers`](#your-own-class-helpers-classhelpers)
  (`cn('p-2', on && 'bg-brand')`);
- both branches of `?:`, both sides of `&&`, `||` and `??`, and array elements;
- the **keys** of an object (`clsx({ 'bg-brand': active })`), never its values;
- the strings inside a template's `${…}` (`` `${on ? 'p-2' : 'p-4'}` ``), and a template's
  static parts.

It does not read: a string that is compared (`variant === 'primary'`, a `case` label), an
element-access key (`styles['card']`), a tagged template, a string passed to a function that is
not a class helper, an object property's value, and a token that touches a `${…}` or a `+`
(`` `text-${size}` ``, `'bg-' + tone` — not a whole class; in `'p-2 bg-' + tone` only `bg-` is
left out). The same holds for a string inside a `${…}` that the template's text touches with no
space between: in `` `${on ? 'bg-brand' : ''}/50` `` the class is `bg-brand/50` and in
`` `hover:${on ? 'bg-brand' : ''}` `` it is `hover:bg-brand`, so that edge token is not read, and
`--fix` rewrites nothing in such a string. Each finding is on its own string's line: in a `cn(`
written over several lines, an argument's finding is on that argument's line, and a diff run
checks the classes of the lines it changed. A token left out this way is [counted](#what-dna-cannot-read-is-named)
as "a class joined to a `${…}`" or "a class joined with +", once per expression. One shape is
not a join: a `${…}` that is a `?:` whose two branches are plain strings, each empty or starting
with a space (for the class before it) or ending with one (for the class after it), as in
`` `card${on ? ' on' : ''}` `` — `card` is read as a whole class and not counted (an empty branch
also needs the text on the far side of the `${…}` to be separated: `` `a${c ? '' : ' x'}b` `` is
`ab`). A branch may also be a template with its own `${…}` when its static text at that edge is
spaced (`` `card${cls ? ` ${cls}` : ''}` ``); its own glued tokens (`` ` dev dev-${d}` ``) are
still counted. `&&` (`${on && ' x'}` renders `false`), `||`, `??`, a variable, a call, and a
template branch that starts (or ends) with its own `${…}` or with no space still join. `--fix`
still rewrites nothing in such a string.

**Variants.** A class's variants are split off at every `:` outside brackets, parentheses and the
quotes inside them, and the class after them is read exactly as it is without them: `md:`,
`hover:`, `dark:`, `2xl:`, and also `data-[state=open]:`, `has-[>svg]:`, `aria-[…]:`,
`supports-[display:grid]:`, `[&_svg]:`, `[&_[cmdk-item]]:`, `group-hover/item:`,
`peer-checked/name:`, `*:`, `**:`, `@md:`, `@[17.5rem]:` and `has-(--x):`. So
`has-[>svg]:px-2.5` is `off-grid-spacing` like `px-2.5`, and `group-hover/item:bg-[#…]` gives the
finding `hover:bg-[#…]` gives; the finding names the class with its variants, as written, and
`--fix` keeps them byte for byte (it asks your Tailwind about the exact new class, variants
included). A token whose variants dna cannot tell from the class — a bracket, parenthesis or quote
that does not close (`data-[state=open:p-2`), an empty segment (`hover::p-2`), a segment of no
form Tailwind writes (`!hover:p-2`) — is not read, and is [counted](#what-dna-cannot-read-is-named)
as "a class whose variants dna cannot parse" (an `@apply` too). Before 0.2.30 the class behind a
bracketed, named, `*`, `@` or digit-led (`2xl:`) variant was read by no rule; upgrading can add
findings behind `2xl:` too. A variant name is lowercase letters, digits and `-` (a `/label` may
also hold capitals and `_`, be arbitrary — `group-hover/[x]:` — or be empty — `group-hover/:` —
as Tailwind 3.4 and 4.1 both allow), so `Foo:` or `motion_safe:` is counted as not parsed, not read.
`dna doctor` now also reads your stylesheets for this count (an `@apply`), as `dna check` does.

**The important modifier and an arbitrary `/[…]` modifier.** The class behind the important modifier
(`!bg-[#2f79da]`, `md:!bg-[#2f79da]`, `aria-[sort=ascending]:!bg-[#2f79da]`, and Tailwind 4's
trailing `bg-[#2f79da]!`) and behind an arbitrary `/[…]` modifier (an opacity after a colour, a line height after `text-*`: `bg-[#2f79da]/[.3]`,
`[&>*]:bg-[#2f79da]/[.3]`, Tailwind 4's `bg-[#2f79da]/(--o)`) is judged as it is without them, on both engines, and the finding
names the class as written. A bare `/30` is read as before. `--fix` keeps the modifier byte for
byte (`!bg-[#2f79da]` → `!bg-brand`, `bg-[#2f79da]/[.3]` → `bg-brand/[.3]`) and asks your Tailwind
about that exact class, so `bg-brand!` is written only where your Tailwind makes it. A token whose
`!` or `/[…]` dna cannot tell from the class — a second `!` (`!!p-2`, `!p-2!`), a bracket that does
not close in a token with a `!`, a `/[` or a `/(` (`bg-[#fff/[.3`), an empty `/[]`, a `/[` inside the
`/[…]`, a control or format character in it (ESC, a line break, a bidi mark), text after its `]`, two `/[…]` — is not read, never rewritten, and
is [counted](#what-dna-cannot-read-is-named) as "a class whose ! or /[…] modifier dna cannot
parse" (an `@apply` too; `dna doctor` names the token, escaped and cut at 80 characters).
Before this, such classes were read by no rule and not counted; upgrading can add findings for
them.

#### cva and tv variants

A `cva(…)` (class-variance-authority, or cva 1.x) or `tv(…)` (tailwind-variants) call is read
**wherever it is** — `const buttonVariants = cva(…)` at the top of a module included — when the
file imports it from that package: `import { cva } from "class-variance-authority"`, an alias
(`import { cva as variants }`), a namespace (`CVA.cva(…)`), `const { cva } = defineConfig(…)`
from `cva`, or `const tv = createTV(…)`. Read, each through the walk above (so every exclusion
above holds inside each position), each finding on its own string's line:

- the base: cva's first argument (a string or an array), or the config's `base`;
- every class under `variants.<name>.<value>` — for tv, a value may be an object of slots, and
  each slot's class is read;
- tv's top-level `slots.<slot>`;
- `class` / `className` of each `compoundVariants[]` and `compoundSlots[]` entry.

Never read: a variant's name, a value's key, `defaultVariants`, and a compound entry's conditions
(`{ size: 'sm', class: '…' }` reads only `class`). `dna check --fix` rewrites a plain literal in
any of these positions, with every gate it has elsewhere (a `+` or `${…}` string is refused, and
so on).

dna reads what is written in the call itself. A position written by reference — a variable
(`cva(base, …)`, `variants: { size: sizes }`, `compoundVariants: cv`), a spread
(`{ ...sizes }`), a shorthand property (`{ sm }`), a property access (`theme.base`) or a call of a
function that is not a class helper (`sm: foo('p-2')`) — is not followed yet, and the call is
**counted** (below) as "cva variants written by reference", once per call; the classes written
in the call beside it are still read. `undefined`, `null` and `defaultVariants` hold no class and
are not counted.

A `cva` / `tv` that the file does not import from its package — a function of your own with
that name, or one defined in a module of your project (a `defineConfig` / `createTV` wrapper
included) — is **not read**, and is counted (below): dna cannot follow it yet.

#### Class props of your components (`classAttributes`)

A component often takes classes for one of its parts in a prop of its own. dna reads them too (#5):

| Prop | Read |
| --- | --- |
| `iconClassName`, `containerClassName` (any `*ClassName`) | exactly like `className` |
| a name listed in `classAttributes` | exactly like `className` |
| `valueClass`, `wrapperClass` (any other `*Class`) | only when a class in it has a utility's form, and never by `unknown-utility` |

A `*Class` prop may hold a value of your domain instead (`assetClass="residential"`, `taxClass="B"`),
so one is read only when it holds a class that starts like a color, spacing, radius or type utility
(`p-4`, `md:text-sm`, `rounded-[3px]`). `unknown-utility` does not report its names, because `toneClass="text-heavy"` may be no
class at all. A value written exactly like a utility (`cabinClass="m-1"`) is read as one. List the prop to have it read in full:

```json
{ "classAttributes": ["classes", "tw", "valueClass"] }
```

The value must be a list of JSX attribute names. Anything else (a value that is not a list, an
entry that is not a name) is an invalid config: nothing is checked and no identity is written, with exit 1
(`dna doctor` names it on its `rules` line). An object passed to one of these props (`classes={{ root: 'p-2' }}`) is not read, and is counted [as not read](#what-dna-cannot-read-is-named).

#### Your own class helpers (`classHelpers`)

```json
{ "classHelpers": ["classes", { "name": "myCn", "merges": true }] }
```

A listed helper is read inside a `className` / `class` like `cn`: its arguments are class
strings, with every rule above. Whether it **merges** (drops the earlier of two conflicting
classes, as `cn` and `twMerge` do) decides what `contradicting-utilities` says about two classes
in it:

- a bare name (`"classes"`): dna does not know whether it merges, so only two classes that set
  exactly the same properties are reported, as "keep one", naming no winner
  (`classes("px-4 px-2")`; `classes("pl-4 px-2")` is not reported);
- `{ "name": "myCn", "merges": true }`: read exactly like `cn` — the later class applies
  (`myCn("pl-4 px-2")` → remove `pl-4`);
- `{ "name": "classes", "merges": false }`: like `clsx` — the class Tailwind's stylesheet puts
  later applies.

The value must be a list. A value that is not a list, an entry that is neither a function name
nor such an object, a `"name"` that is missing or not a function name, a `"merges"` that is not
`true` or `false` (read as not known), and a key nothing reads are each named on `dna check`'s
warning lines and on `dna doctor`'s `rules` line, and the rest of the list is still read. Absent,
it is empty.

#### What dna cannot read is named

When a class expression could not be read, `dna check` ends with one line, and `dna doctor` lists
each one with its file and line under `unread-class-expressions`:

```
  ℹ 3 class expressions dna could not read (unknown helper classes ×2, cva not imported from its package ×1) — see `dna doctor`
```

Counted, once per expression: a `className` / `class` holding a class string passed to a function
that is not a class helper (`classes('p-2')` — add it to `classHelpers`), a `cva` / `tv` call
holding class text that is not imported from its package, an imported `cva` / `tv` call with
a position written by reference, and (0.2.30) a class joined to a `${…}` or a `+`
(`` `bg-${tone}` ``, `'bg-' + tone`, `` `${on ? 'bg-x' : ''}/50` `` — "a class joined to a `${…}`",
"a class joined with +") and a class whose variants dna cannot parse ("a class whose variants dna
cannot parse"; `dna doctor` names the token; an `@apply` is counted the same way) and, (#487) a class
whose `!` or `/[…]` modifier dna cannot parse ("a class whose ! or /[…] modifier dna cannot parse"), and (#5)
an object passed to a [class prop](#class-props-of-your-components-classattributes) ("an object in classes").
In a `className`, a property access (`styles.card`), a
variant function's call (`buttonVariants({ size })`) or a compared string is not counted: there is
no class string there to read. The line never changes the exit code; with nothing unread it is not
printed, and the `dna check` / `dna doctor` output is what it was. MCP `dna_check` carries the
count as `unreadClassExpressions`.

#### CSS-in-JS styling: reported, not read yet

dna does not read CSS-in-JS styling yet. It finds it, without reading any value, so a project
styled that way never passes as clean on styling dna did not look at. A construct counts only
when the file imports its function or component from the library (`css`, `styled`, `style` and
`recipe` are common names; one of your own is not counted):

| Library | What is counted |
| --- | --- |
| styled-components, Emotion | `styled.x` / `styled(X)` / `css` / `keyframes` / `createGlobalStyle` / `injectGlobal` templates; `styled.x({…})`, `styled(X)(fn)`, `css({…})` object styles; the `css` prop in a file that imports the library |
| MUI | `styled()` templates and object styles; the `sx` prop on an MUI element, or on any element in a file that imports MUI |
| Chakra, Mantine, Panda JSX | style props on an element imported from the library (`<Box p="4">`, `<chakra.div>`, `<Card.Root>`; Panda's from `styled-system/jsx`), one block per element; its `sx` / `css` prop |
| vanilla-extract | `style()`, `styleVariants()`, `globalStyle()`, `keyframes()`, `fontFace()`, `recipe()` (a `.css.ts` file imports them) |
| Panda | `css()`, `cva()`, `sva()` from `styled-system/css`; `styled()` with a recipe; patterns; `defineRecipe` / `defineSlotRecipe` / `defineGlobalStyles` |
| Linaria | `styled.x` / `styled(X)` and `css` templates |

Style props are counted only from a fixed list: the props whose CSS property dna judges (colour,
spacing, font size and family, radius). Chakra and Panda: the margin and padding props and their
shorthands (`m`, `mt` … `p`, `px` …, `marginInline` …), `gap`, `rowGap`, `columnGap`, `gapX`,
`gapY`, `spaceX`, `spaceY`, `inset`, `color`, `bg`, `bgColor`, `background`, `backgroundColor`,
`bgGradient`, `bgImage`, `backgroundImage`, the border colours, `outlineColor`, `fill`, `stroke`,
`border`, `boxShadow`, `shadow`, `fontSize`, `fontFamily`, `textStyle`, `borderRadius`, `rounded`
and its sides and corners. Mantine: `m`, `mt` … `p`, `pt` …, `gap`, `rowGap`, `columnGap`,
`inset`, `c`, `bg`, `bd`, `color`, `fz`, `ff`, `bdrs`, `radius`. Layout props (`display`, `w`,
`flex`) and a prop with no value are not counted. Not counted: MUI system props (`<Box p={2}>`),
a `css` prop in a file that imports neither Emotion nor styled-components (a `jsxImportSource`
set in tsconfig), style props on a component of your own that wraps a library one, a `styled`
or `css` re-exported from a module of your own (`import { styled } from "@/lib/styled"`), Panda
modules outside an outdir named `styled-system`, and theme definitions. A plain CSS literal inside an object style (`sx={{ color: '#fff' }}`) is still read
as an inline style, as before.

`dna check` names the blocks on its headline and in one closing line, and never shows ✓ while
there is one. When the blocks are at least as many as the style values read, the headline does
not say clean. A block is counted once, however many declarations it holds (a styled template
usually holds several), so the comparison leans toward saying "clean": when even one per block
outweighs what was read, most of the styling was not read.

```
⚠ ds-lint — no findings, but most styling was not read — 12 file(s), 30 declaration(s) — audit (whole repo) — examined 12 · skipped 0 · 41 style blocks not read (styled-components, MUI)
  ℹ 41 style blocks not read yet (styled-components template ×36, MUI sx prop ×5) — reported, not judged; see `dna doctor`
```

The exit code is unchanged, and no finding is added. `check --json` lists every block in the lint
step's `stepResults[].unread` (`{ file, line, construct, reason, library }`) and the counts in
`unreadStyling`; `dna doctor` has an `unread-styling` check with the count per file. A project
with no CSS-in-JS prints what it did.

#### A `cva` / `tv` from your own module (`variantModules`)

A `cva` or `tv` your project defines or re-exports (`import { cva } from "@/lib/cva"`) is counted
as unread, because dna cannot see what it is. List the module and which function it exports:

```json
{ "variantModules": { "@/lib/cva": "cva", "~/utils/tv": "tv" } }
```

A named `cva` / `tv` import from a listed module (an alias too: `import { tv as t }`) and a namespace
member (`import * as T … T.tv(…)`) are then read exactly like the package's: same positions, same
exclusions, same `dna check --fix` gates. A default import is not read (it can be any function of
the module: `import cn from "@/lib/utils"`), nor are other names from the module, a type-only
import and modules you did not list. An entry naming a package dna already reads
(`class-variance-authority`) or a specifier with whitespace around it is named and not used.
`dna doctor` names the module an unread `cva` / `tv` is imported from. A module is listed as one
kind only: if it exports both a `cva` and a `tv`, list the one you use, or split them into two
modules (a `tv` imported from a module listed as `cva` stays counted, and doctor says so). The key is an object of module
specifier to `"cva"` or `"tv"`; a value of any other kind is named by `dna check` and `dna doctor`
and not used. **dna matches the specifier exactly as the import writes it.** It resolves no
`tsconfig` path alias and follows no re-export, so `"@/lib/cva"` and `"../lib/cva"` are two
entries. A project without the key, or whose listed module no file imports, is read as before.

**Upgrading to 0.2.29 (#473).** Before 0.2.29 a `cva` / `tv` call outside a `className` was read by
no rule, and inside a `className` only its base was read; `class=` was not read. Upgrading can add
findings in variant files (`components/ui/button.tsx` and the like), and `dna start --force` can
observe more values there (colours, spacing, type and radius steps written only in variants), so
a token used only in a `cva` is no longer reported unused. A `cva` / `tv` not imported from its
package is no longer read inside a `className` either; it is counted as unread instead.

**Upgrading to 0.2.28 (#470).** Before 0.2.28 the IR rules (`color-family-allowlist`,
`arbitrary-values`, `prefer-token-class`, `off-grid-spacing`, …) read only the first string of an
attribute expression, so they never saw `cn()` arguments, conditional branches, `clsx` keys or
strings inside `${…}`, and they put every finding on the attribute's line. Upgrading can add
findings in that code, and `dna start --force` can observe more values (colours, spacing, type
and radius steps written there). Also:

- **An ignore by the `className=` line no longer covers a string on a later line.** In
  `className={` with the string on the next line, a `// ds-lint-ignore-next-line` above
  `className=` (or a `ds-lint-ignore-line` on it) covers only that line, and the finding is now on
  the string's line. Put the ignore above the string's line, or wrap the attribute in
  `// ds-lint-ignore-start <rule> — <reason>` … `// ds-lint-ignore-end`.
- **Object values are not read by any rule.** That includes lookup maps
  (`{ sm: 'h-8', lg: 'h-12' }[size]`), and `clsx({ a: '…' })` values; `unknown-utility` read
  them before (since 0.2.29 a `cva` / `tv` call's variants are read by their own positions, above). An object's
  values are not class strings in general — `defaultVariants: { size: 'sm' }` names a variant,
  and `sm` is not a class — so none of them is read. Keys are read (`clsx({ 'bg-brand': on })`).

**Upgrading from 0.2.17 or earlier.** A `rules` key used to replace the whole default
table, so every rule you had not re-listed was silently off — including rules added in
later releases, which therefore never ran for you. The first `dna check` after upgrading
prints one block naming the built-in default rules that are running and that your config
does not mention, with each rule's severity, why it carries that severity, and how to turn
it off. The same text is on the `dna check` result object and on MCP `dna_check` as
`rulesUpgradeNotice`. Some defaults are `error` severity, so a commit hook or CI job that
was green can go red after the upgrade — the notice tells you which rule and why. See the
CHANGELOG's migration note for the release-level summary.

The notice states the cause **conditionally** ("if you upgraded from 0.2.17 or earlier,
these were previously off"), because the same block also announces a default rule added in
a later release, which was never disabled by anything — it simply did not exist yet.

It is shown **once per repository**, not once per machine. The record is a `rules-merge`
line in `.dna/decisions.jsonl`, which is committed (see "What to commit"), so you, your
teammates and CI see the notice exactly once between you once `dna check --audit --record` has recorded it (since 0.2.41 a check writes no ledger line, so until then it is shown once per machine, kept in `state.json`):

```json
{"ts":"…","type":"rules-merge","scope":"arbitrary-values,builtin-type-size,ghost-tokens,off-grid-spacing,prefer-scale-step,prefer-token-class","reason":"…"}
```

`scope` is every built-in default rule that was **running** on that run — not just the ones
announced — or `none` if no default rule runs at all. Recording what runs is what makes
ordinary config edits quiet: adding a `rules` key to a config that never had one, or
trimming a config that listed the whole table, changes nothing about which rules run, so
nothing is announced. Tracking is per rule, so a default added in a future release is not
covered by an older marker and is announced on its own.

What this guarantees, precisely: **as long as `.dna/decisions.jsonl` is committed**, every
clone and CI job agrees on what has already been seen, and no checkout is told about an
upgrade it did not go through. If you git-ignore the ledger against the advice in "What to
commit", the fallback is `.dna/state.json`, which is local — the notice then appears once
per machine instead. A project checked for the first time ever stays silent and records the
marker on that run.

One more visible change on a project's first run: `typography-role` is now part of the
default table, so a first run records one extra `severity` decision for it (at `off`)
compared with earlier releases.

`dna doctor` has a `rules` line listing every rule that is off and whether it is off
because *your config* said so or because that is its *default*, and it warns about any
`rules` key that matches no real rule (a typo does nothing, silently, otherwise). A rule
your config names whose identity block does not exist yet — `font-family-allowlist`
without a `fonts:` block — is counted as `waiting for an identity block, not running`,
not as active; a utility-class rule your config names in a project with no Tailwind setup is
counted as `waiting for a Tailwind setup, not running`.

- **`typography-role`** (**off** by default) flags a type *token* used outside the files
  that **are** your type primitives — it enforces role (`<SectionTitle>`), not just value.
  It ships off because it needs `allowFiles` to mean anything: with an empty allowlist
  every type-token use anywhere would flag. Name your primitives, then raise it:
  ```json
  "typography-role": { "severity": "error", "allowFiles": ["src/components/typography"] }
  ```
  `builtin-type-size` shares the same `allowFiles` list (see below).

- **`off-grid-spacing`** checks **grid divisibility, not scale membership**, by
  default: a value that's a multiple of the configured grid (`scale`, default `4`)
  passes even if it was never one of the actual declared steps — e.g. at `grid: 4`,
  `p-11` (44px) passes because `44 % 4 === 0`, even though 44 isn't in a scale like
  `[4, 8, 12, 16, 24, 32]`. This is deliberate: a literal-membership check false-
  positived on legitimate section spacing (`py-8`, `py-12`) that wasn't in an
  initially-declared scale, so grid divisibility is the permissive default for every
  existing user.
  Opt in to stricter checking with `mode: "scale"`. In this mode, a value must be an
  exact member of a declared scale array — `p-11` (44px, on-grid but not a real step)
  is flagged; `p-8` (32px, in the array) is not. `mode` unset, or `"grid"`, keeps the
  default divisibility-only behaviour unchanged.

  **Every length in a spacing declaration is checked on its own.** In a stylesheet
  (`.css` / `.scss` / `.less`) that is `padding`, `margin`, `gap`, `inset` and their
  per-side and logical longhands (`padding-top`, `margin-inline`, `row-gap`,
  `inset-block-start`, …). In a JS/TS style object it is exactly the keys `padding`,
  `margin`, `gap`, `rowGap`, `columnGap` and `inset`, when the value is a string literal
  (`'13px 15px'`) or a numeric literal (`13`); a template literal, a negated number
  (`-13`), and the per-side and logical keys (`paddingTop`, `marginInline`, …) are **not
  read**. `padding: 13px 15px` is two findings, each naming the declaration and the value:

  ```
  ERROR  off-grid-spacing  src/card.css:3  padding: 13px 15px (13px) → not a multiple of 4; to keep it: dna allow spacing 13 --why "…"
  ERROR  off-grid-spacing  src/card.css:3  padding: 13px 15px (15px) → not a multiple of 4; to keep it: dna allow spacing 15 --why "…"
  ```

  Negative values are checked like positive ones (`margin: -3px` is off-grid, `-4px` is
  not). A value a declaration repeats (`margin: 7px 8px 7px`) is reported once. `auto`,
  percentages, keywords and `var()` references produce nothing, and so does anything inside
  a function: the lengths in `calc()` / `min()` / `max()` / `clamp()` are **not read** (a
  number there may be a multiplier, and `calc(100% - 57px)` is layout arithmetic, not a
  spacing step), nor is a SCSS/LESS arithmetic expression (`$gutter * 2`). `!important`
  and a value written over several lines are read normally.

  <a id="units"></a>**Units.** `px` is read as written, `rem` at 16px, `pt` at 96/72 px
  and a bare number as px. A length is rounded to at most 2 decimals, once, where it is
  converted: `5pt` is `6.67`, `0.35rem` is `5.6`, and that one number is the value
  `dna start` records, the identity key (`spacing-6.67`), the px a finding prints and the
  value its `dna allow` hint names. A value with 2 decimals or fewer is unchanged; a
  length below 0.005px rounds to zero, and `13.004px` reads as `13`. A value recorded in
  the identity is read with the same rounding, so an entry written by an earlier version
  (`step-6.666666666666666`, from `dna allow spacing 6.666666666666666`) is the 6.67 step:
  it stays legal without re-adopting, `dna start --force` keeps an adopted entry as it is
  spelled, and an observed one is re-keyed (`spacing-6.67`) and named in the diff. A
  finding names a stylesheet property as the source writes it (`padding-inline`,
  `$card-padding`); a style-object key stays as written too (`paddingInline`), and a
  class keeps its variants (`md:p-[13px]`). **`em` is not read, on any axis** — spacing, radius or font
  size, in a stylesheet, a style object or an arbitrary class (`p-[0.5em]`,
  `text-[1.2em]`, `rounded-[0.3em]`). An `em` is relative to the font size of the element
  it is written on, which dna does not know, so a px value for it would be invented.
  `padding: 0.15em 0.4em` and `font-size: 1.2em` produce no finding and no `dna allow`
  hint, and `dna start` records no entry for them; in `padding: 0.5em 13px` the `13px` is
  still checked. Like a percentage, an `em` value in a declaration or a class is not
  reported anywhere. A custom property declared in em (`--gap: 1.5em`) is not a declared
  step: `dna start` lists it as an `unclassified-value` skip, and `dna resolve 1.5em`
  answers that the value is not one it recognizes. An identity written by an earlier
  version may hold entries that came from an em value read at 16px (`spacing-6.4`,
  `radius-3.2`, a type step, a `declaredScale` entry whose value is `1.5em`). The
  numeric ones stay as they are until the next `dna start --force`, which removes each
  one source no longer backs and names it in the diff; a `declaredScale` entry written in
  em is no longer read as a step by `dna check`, and the same `--force` removes it.
  The other relative units (`%`, `ex`, `ch`, `lh`, `cap`, `vw`, `vh`, `cqw`, …) are not
  read either, and never were. A value typed by hand into the identity's `scales.type`,
  `scales.radius`, `spacingObserved` or `fontSizeObserved` block is read the same way: a
  plain number is px, `"0.375rem"` is `6`, and one with no px (`"50%"`, `"1.5em"`) is not
  a step at all — it is never read as the number it starts with (`50%` is not a 50px
  radius). Such an entry is named by `dna check` (`⚠ identity value scales.radius.round:
  "50%" (line 41) is not read as px — the entry legalises nothing`, `identityUnreadValues`
  on the result) and on `dna doctor`'s `identity` line (`unreadValues` in `--json`).
  `dna start --force` removes it and names it when it is `from: code`; one recorded with
  another provenance is kept, with the note `# not read as px — legalises nothing; write
  a px or rem length` in place of the adopted-entry note.

  An arbitrary class is matched to a step by magnitude too, against every source the
  identity has (observed, adopted, declared): `-m-[13px]` is a `prefer-token-class`
  warning naming your 13px step (or the adopted entry's name), before and after
  `dna allow spacing 13`. `dna resolve` looks a negative length up on the spacing axis by
  magnitude as well (`dna resolve -13px` answers as `13px` does; type and radius are
  looked up as written). An arbitrary zero (`m-[0px]`) is always a `prefer-token-class`
  warning pointing at the plain zero utility (`m-0`) — zero is never a recorded step. The
  utility named drops a minus sign and keeps the variants (`-m-[0px]` → `m-0`,
  `md:p-[0px]` → `md:p-0`). In
  `mode: "scale"` the negative of a scale step is on the scale (`margin: -8px`, `-mt-2`).

  `dna start` reads the same lengths from the same declarations, style objects and
  classes into `scales.spacingObserved`, by magnitude: `margin: -3px 4px` is usage of the
  3 and 4 steps. A negative step is never written and neither is `0`. An identity written
  by an earlier version may hold one (`spacing--10`, `spacing-0`); `dna check` reads a
  negative entry as its magnitude. The next `dna start --force` **folds** a negative
  entry into its magnitude entry and says so in the diff (`- spacing--10: -10 … — folded
  into spacing-10`): a hand-written note on it is appended to that entry's own note as
  `(from spacing--10) …`, and a hand-written `reason` is carried too (as the entry's
  `reason` when it has none, otherwise as an attributed note). When the magnitude is held
  by an adopted entry instead (`dna allow spacing 10`), the note and reason go to that
  entry's comment, attributed the same way; the adopted entry itself is not altered. A `spacing-0` entry has
  no successor — zero is not a step — so it is removed, and the diff names any
  hand-written note it carried; the same goes for a negative entry whose magnitude
  source no longer uses.

  Two kinds of value are legal whatever the grid or the scale says, in every position
  (single- or multi-value declaration, scale class) and in both modes:

  - **`exceptions`** — default `[0, 1, 2]`: hairlines and the half-step. Only these
    literal px values; `6`, `10`, `14` are still off a 4px grid. They are matched on the
    magnitude, so `-1px` and `-2px` are legal too, and on the px value, so `0.125rem` is
    `2`. Override per project; `[]` restores strict divisibility:
    ```json
    "off-grid-spacing": { "severity": "error", "exceptions": [] }
    ```
    A rule entry that does not mention `exceptions` keeps the default. A value that is
    not a list does nothing (the default applies), and a member that is not a px number
    of 0 or more (`"2"`, `-3`) is left out while the others apply; either is named by
    `dna check` (a `⚠ config rule …` line, `ruleWarnings` on the result) and on
    `dna doctor`'s `rules` line.
  - **a value you adopted** — `dna allow spacing <px> --why "…"`, the step every
    `off-grid-spacing` finding names (in scale mode, a scale class off the scale names it
    too). dna only detects: whether `13px` is a mistake or a decision is yours,
    and the adoption is how you record the decision. The adopted value
    (`scales.spacingScaleAdopted`) is then legal in CSS declarations and scale classes, in
    grid mode as well as scale mode, and for its negative (`dna allow spacing 10` settles
    `margin: -10px`; the command itself takes a positive number).

  <a id="off-grid-spacing-scale-sources"></a>The declared array can come from two places, most specific wins:
  1. an explicit override in the rule config itself:
     ```json
     "off-grid-spacing": { "severity": "error", "mode": "scale", "scale": [4, 8, 12, 16, 24, 32] }
     ```
  2. failing that, `.dna/identity.yaml`'s own `scales.spacingScale` — written
     automatically by `dna start` when a project's own `tailwind.config.*` declares a
     real `theme.spacing`/`extend.spacing` (the project's genuine declared scale, not a
     guess), or hand-authored the same way. Absent from the identity for every project
     that hasn't declared one — no behaviour change for them.

     `dna start --force` keeps that array in step with the theme. When the loaded
     config declares a spacing scale, the array is **re-derived from it on every run**:
     change `theme.extend.spacing`'s `28px` to `36px` and `[12, 28]` becomes `[12, 36]`,
     with `+ scale-36: 36` and `- scale-28: 28` named under `spacing:` in the identity
     diff. `dna check` reads the identity, not the config, so its findings move when
     `--force` rewrites the array, not when the config is edited. Values adopted with
     `dna allow spacing` (the `scales.spacingScaleAdopted` entries) are unioned back in
     and never removed, whether or not the theme also declares them. A value that is
     in the array only because it was typed there is **removed** on such a project (and
     named in the diff) — the theme is the source of the whole array. To keep one, run
     `dna allow spacing <px> --why "…"` (add `--as <name>` to name it): for a value
     already in the array it leaves the array line alone and writes the
     `scales.spacingScaleAdopted` entry, printing `✓ recorded as adopted — … 52px was
     already in scales.spacingScale, but without an adoption …`. The same command keeps a
     value the theme declares today after the theme drops it. Two cases leave the previous
     array exactly as it was: a config that [fails to load](#theme-config-that-fails-to-load)
     (the non-adopted values are carried forward and flagged), and a project where no
     loaded config declares a spacing scale at all — there the array is hand-authored
     and/or adopted, nothing in source declares it, and nothing is removed. The second
     case includes a theme whose whole `spacing` block was deleted: the bare array does
     not record where a value came from, so nothing is removed — but it is **said**. Every
     `--force` that keeps the array this way names each value of it that no
     `scales.spacingScaleAdopted` entry holds, under the diff:

     ```
       ⚠ spacing scale not declared by any loaded theme: scales.spacingScale values 12, 28 — tailwind.config.js loaded and declares no spacing scale (theme.spacing / theme.extend.spacing), so they were kept as the previous identity recorded them, and `dna check` still enforces them. dna cannot tell a value typed into the array from one a since-removed spacing block left behind: keep one with `dna allow spacing <px> --why "<reason>"`, and delete the others from the array by hand.
     ```

     (`no theme config is among the token sources` when there is none.) An adopted value is
     a recorded decision and is not listed; once every value is adopted the line is gone.
     `dna_start_preview` carries the same record as `spacingScaleUndeclared`
     (`{ values, themeConfig }`).

     Each value of `theme.spacing` is read as a length: px, rem, pt or a bare number. A
     value that is not one — `calc(1rem + 2px)`, `50%`, `var(--gap)`, `10vh`, `1.5em` — is
     no scale step, and `dna start` names it, one `unclassified-value` skip per entry:
     `⚠ unclassified-value: theme.spacing.gap — tailwind.config.js declares "var(--gap)",
     which is not a length dna reads as px (px, rem, pt or a bare number) — not a spacing
     scale step`. The same holds for a `theme.fontSize` size. A section written as a
     function is evaluated where dna can give Tailwind's own answer, and named where it
     cannot — see [Theme sections written as functions](#theme-sections-written-as-functions).

     `theme.extend.spacing` is read the way Tailwind reads it — **merged into**
     `theme.spacing`, entry by entry, not in place of it: `spacing: { a: '8px', b: '16px' }`
     with `extend: { spacing: { c: '28px' } }` is `[8, 16, 28]`. The same holds for
     `fontSize` and `colors` (a colour family merges shade by shade).

     **Upgrading from 0.2.19 or earlier**, on a project whose loaded `tailwind.config.*`
     declares a spacing scale — the first `dna start --force` re-derives the array:

     - every edit made to `theme.spacing` / `theme.extend.spacing` since the identity was
       last extracted lands at once, each value named: `+ scale-36: 36`, `- scale-28: 28`;
     - a config with **both** `theme.spacing` and `theme.extend.spacing` used to be read as
       the `extend` block alone. The base block's values are now read too and appear as
       `+ scale-N` lines. The same fix applies to `fontSize` (base steps appear as added
       `scales.type` entries) and to `colors` (base colour names are recognised as tokens
       by `dna check`; theme colours are not identity entries, so nothing is added there);
     - a value that was typed into the array by hand is removed and named (`- scale-52: 52`);
     - `dna check` follows the rewritten array. In `off-grid-spacing`'s `mode: "scale"`,
       once 28 has left the array: a CSS declaration (`padding: 28px`) is a
       `prefer-scale-step` warning; a plain scale class (`p-7`, 28px) is
       `ERROR off-grid-spacing`; an arbitrary class (`p-[28px]`) **stays** a
       `prefer-token-class` warning, because 28 is still listed in
       `scales.spacingObserved` while source uses it. A value that entered the array stops
       being flagged as a CSS declaration and as a plain scale class; as an arbitrary
       class (`m-[36px]`) it is a `prefer-token-class` warning, as it is for every value
       the identity holds — the nudge is to use the scale class. `dna resolve 28px` answers from the new array
       ("not in your identity");
     - to keep a value the theme does not declare, run `dna allow spacing <px> --why "…"`
       **before** that `--force` (or after it — the value is then adopted afresh). It works
       on a value already in the array;
     - a project with no theme spacing scale, or whose config does not load, sees no change.

  If `mode: "scale"` is set but neither source resolves an array, the rule falls back
  to the grid check rather than silently going permissive or over-flagging.

- **`builtin-type-size`** (warn by default; old engine only — the learned engine judges a
  built-in size class as the size it is, or, with this rule turned on, closes the type axis, see
  [`engine`](#engine)) flags a **built-in Tailwind font-size
  utility** — `text-xs`/`text-sm`/`text-base`/`text-lg`/`text-xl`/`text-2xl` … `text-9xl`,
  variant-prefixed forms (`md:text-lg`) included — used in a project whose
  `.dna/identity.yaml` declares a `scales.type`. It's the same bypass `text-[14px]`
  already gets flagged for, in the one form no rule could previously see. The message
  names the class, the px **Tailwind renders that name at by default**, and — when that
  px is on your scale — the identity token that renders the same size:

  ```
  text-sm (Tailwind default 14px) bypasses your type scale — use the "body" type token instead
  ```

  The px is always labelled as Tailwind's *default*, never asserted as what your app
  renders: `dna` deliberately does not read your `tailwind.config.*` `theme.fontSize`, so
  a project that overrode the defaults renders something else and is told the number's
  provenance rather than a claim about its own output.

  Three things make it silent, by design:
  - **No declared type scale** → the rule never speaks. A flat project isn't bypassing
    anything, so there's nothing to report (same flat-project silence as tiers).
  - **The name IS one of your type tokens** (a project whose own scale has a step called
    `sm`) → `text-sm` is a token reference, exactly as before, and `typography-role`
    remains the rule that governs it. `builtin-type-size` never fires on it.
  - **The file is a type primitive** → it shares `typography-role`'s `allowFiles` path
    allowlist, one list of "these files *are* the type layer", not the same paths
    configured twice:
    ```json
    "typography-role": { "severity": "error", "allowFiles": ["src/components/typography"] }
    ```

    `allowFiles` and `inventory.dirs` (below) both answer "where do components live?"
    independently, and can drift — a directory allowlisted here but missing from
    `inventory.dirs` becomes invisible to `dna inventory`/`dna similar` with nothing
    saying so. `dna check` warns on this drift every run (never audit-gated, never
    gating): a directory entry (not a single-file entry) in `allowFiles` that isn't
    covered by `inventory.dirs` (equal to, or nested under, one of its entries) is
    named in the warning. Silent when `inventory.dirs` is unset or the two already
    agree.

  Default severity is **warn**, not error, deliberately: this rule lights up existing
  codebases the moment they upgrade, and a new rule must never start failing a commit
  hook that was green yesterday. Raise it to `error` once you've cleaned up.

### Utility classes: `unknown-utility` and `contradicting-utilities`

Two **warn** rules over the class strings dna already reads — a JSX `className` (with the
`cn()` / `clsx()` / `cva()` calls inside it, [the same strings every rule reads](#which-class-strings-dna-reads-in-jsts)) and `@apply` — that exist only for a project with a
**Tailwind setup**: a `tailwind.config.*` at the project root (or named on its own in
`tokenSources`), or `tailwindcss` / an `@tailwindcss/*` package among the root `package.json`'s
dependencies. A project without one does not have them in its rule table at all and runs
exactly as before. Turn either off like any rule: `"unknown-utility": { "severity": "off" }`.

```
warn   unknown-utility      src/App.tsx:4  text-heding → did you mean text-heading?
warn   contradicting-utilities src/App.tsx:4  p-2 p-4 → both set padding: p-4 applies (Tailwind's stylesheet puts it later, whatever the order written); remove p-2
warn   contradicting-utilities src/App.tsx:5  text-sm text-lg → both set font-size, line-height: cn() keeps the later one, text-lg; remove text-sm
```

**`unknown-utility`** flags a class only when it is sure. All of these must hold:
- its utility (variants such as `hover:`, `md:`, `dark:`, `[&>*]:`, and the `!` and `-`
  prefixes taken off) starts with a token-axis prefix: a colour (`text-`, `bg-`, `border-`,
  `ring-`, `fill-`, `stroke-`, `shadow-`, `from-`, …), spacing (`p-`, `px-`, …, `m-`, …,
  `gap-`, `space-x-`), radius (`rounded-`) or type (`font-`, `leading-`, `tracking-`);
- **your Tailwind does not make it** — dna asks the project's own installed Tailwind, never a
  list of its own: Tailwind 3 through `resolveConfig` + `createContext` on your config (a class
  is real when Tailwind's `generateRules` makes CSS for it; the class list is
  `getClassList()`), Tailwind 4 through `__unstable__loadDesignSystem` on each stylesheet dna
  reads that has `@import "tailwindcss"` (a class is real when `candidatesToCss` makes CSS
  for it). Plugin classes are real classes here;
- it is not an arbitrary value (`p-[13px]`, `bg-(--brand)`), not a name your identity or theme
  holds (`text-body` with a `body` type token), and not a class a stylesheet of the project
  defines — `@layer components` / `@layer utilities`, a plain `.card` selector, Tailwind 4's
  `@utility`, in the stylesheets dna scans, the token sources, and (Tailwind 4) every
  stylesheet Tailwind loads;
- a real class is within an **edit distance of 2**. It is the suggestion (up to three, the
  nearest), written in the class's own form (`hover:bg-primry/50 → did you mean
  hover:bg-primary/50?`) and asked of Tailwind again, so a suggestion is always a real class.
  On MCP `dna_check` (and in `.dna/log.jsonl`) the finding carries them as `suggestions`.

Anything else is left alone — unknown is not a typo. A token that touches an interpolation
(`text-${size}`, `'bg-' + tone`) is not a whole class and is not read; neither is a string
that is compared (`variant === 'primary'`, a `case`), an element-access key, or a string
passed to a function that is not a class helper (`cn`, `clsx`, `classnames`, `cx`,
`twMerge`, `twJoin`, `cva`, `tv`).

**`contradicting-utilities`** flags two utilities of **one static string**, with the **same
variants**, that set the same CSS property: `p-2 p-4`, `text-sm text-lg`. `md:p-2 p-4` is not
one, and the strings of different `cn()` arguments — the branches of a conditional — are never
compared with each other. The conflict model is `check:cn`'s: your `cn()` helper when the
config names one (`"cn": { "module": … }`), else your installed `tailwind-merge` (`twMerge`).
Each pair it names is then decided on **Tailwind's own CSS**. The class that applies is, inside
`cn()` / `twMerge()`, the later one (they drop the earlier); in a plain string or `@apply`, the
one **Tailwind's stylesheet** puts later, whatever the order written. The other class is
reported only when **every** CSS property it sets is set by the one that applies, so it truly has
no effect: `pl-4 px-2`, `border-t-2 border-y`, `mt-2 my-4`, `left-4 inset-x-0` and
`rounded-tl-none rounded-t-lg` in a plain string are not findings (the narrower class applies,
and the broader one still sets the other side), while `cn('pl-4 px-2')` is (cn() drops pl-4 and
px-2 covers it — on Tailwind 4 too, where `px-2` is written as `padding-inline`: a logical
shorthand (`padding-inline` / `-block`, `margin-`, `inset-`, `scroll-padding-`, `scroll-margin-`,
`border-inline` / `-block` and their width, style and colour) covers the physical sides it sets,
so `pl-4` is covered by it; `-inline-start` / `-inline-end` are not mapped to a side, which
depends on the text direction). There the finding names the property each class really
writes — `pl-4 px-2 → pl-4 sets padding-left; px-2 sets padding-inline, which includes it: cn()
keeps the later one, px-2; remove pl-4` — and keeps `both set …` where the class that applies
writes every property named (Tailwind 3's `px-2` writes `padding-left` and `padding-right`).
When the stylesheet order is not known, only two classes setting exactly the
same properties are reported, without naming one. tailwind-merge's guess that a custom size
token and a custom colour token are one group (`text-heading text-primary`, the hazard
`check:cn` guards) is never a finding. An `@property` rule's descriptors (`syntax`, `inherits`,
`initial-value`) are not properties a class sets. **Without Tailwind to ask, the rule does not
run** (its own not-run line): tailwind-merge alone is a guess. On MCP `dna_check` (and in `.dna/log.jsonl`) it carries `pair: { first, second, applies }` (`applies` null when the order is not known).

**When a rule cannot run**, it says so on one line, with the reason, the fix and how many
classes were not checked, and the headline is `⚠`, never `✓`:

```
⚠ unknown-utility did not run (tailwind-not-installed) — no tailwindcss package is installed where Node finds it from the project root; install the project's dependencies (npm install) and re-run; 13 class names not checked against your Tailwind — dna does not guess without it. To turn the rule off: "rules": { "unknown-utility": { "severity": "off" } }
```

Each line ends with how to turn that rule off (`"rules": { "unknown-utility": { "severity":
"off" } }`, and the same for `contradicting-utilities`), for a project that will not install
its dependencies where dna runs.

The reasons: `tailwind-not-installed`, `tailwind-version-unsupported` (a major version other
than 3 or 4), `tailwind-entry-not-found` (Tailwind 4, and no stylesheet dna reads imports it:
add it to `tokenSources`), `stylesheet-import-failed` (Tailwind 4: an `@import` of that
stylesheet could not be read; the line names it, e.g. `@import "tw-animate-css"`),
`module-load-failed` (an `@plugin` / `@config` it names), `tailwind-api-missing`,
`tailwind-load-failed`, `tailwind-timeout` (Tailwind did not answer within 30 s) — each stops
both rules; for `contradicting-utilities` also
`conflict-model-unavailable` (no `cn.module`, no `tailwind-merge`), `cn-load-failed` and
`tailwind-merge-load-failed`. They are on the result and on MCP `dna_check` as `rulesNotRun`
(`[{ rule, reason, detail, unchecked }]`). A rule with nothing to check (no class of its kind in
the lines checked) asks nothing and says nothing.

Tailwind, your theme config, its plugins and your `cn()` run in a child process started in
the project's directory, stopped after 30 s, and killed when dna ends (exit, SIGTERM, SIGINT,
SIGHUP; a watchdog thread in the child ends it within about a second of a dna killed outright); what they print is not shown (dna's own run has
already loaded the theme config once). It starts only when a class needs Tailwind's answer, so
a diff run whose changed lines hold no such class costs nothing. In a diff run only the
changed lines are checked, and an ignore with no reason is counted for these rules only on
the lines checked.

### Font families: the `fonts` block and `font-family-allowlist`

`dna start` records the font families a codebase uses in a top-level `fonts` block of
`.dna/identity.yaml`, and **`font-family-allowlist`** (warn by default) flags a font usage
whose family is not in it:

```yaml
fonts:
  alpha-sans: { value: "Alpha Sans", from: code, at: 2026-10-10 }   # declared · seen 12×
  beta-mono: { value: "Beta Mono", from: code, at: 2026-10-10 }   # seen 3× in usage — REVIEW: keep or drop
```

```
  warn   font-family-allowlist src/app/layout.tsx:2  import { Gamma_Serif } from "next/font/google" → "Gamma Serif" is not one of your font families; to keep it: dna allow font "Gamma Serif" --why "…"
```

One finding per usage, on the file and line where the family name is written. dna only
detects: it never rewrites a stack or removes an import.

- **What a family is.** A name, compared case-insensitively with its quotes stripped and
  its whitespace collapsed (`"Alpha  Sans"`, `'alpha sans'` and `Alpha Sans` are one
  family); the identity keeps the spelling first seen. The generic keywords and system
  aliases — `serif`, `sans-serif`, `monospace`, `cursive`, `fantasy`, `system-ui`,
  `ui-serif`, `ui-sans-serif`, `ui-monospace`, `ui-rounded`, `emoji`, `math`, `fangsong`,
  `-apple-system`, `BlinkMacSystemFont` — and the CSS-wide keywords (`inherit`, `initial`,
  `unset`, `revert`, `revert-layer`) are never families, never recorded and never flagged.
- **Primary family only.** Of a stack, the family that counts is the **first** name that
  is not generic. Every later name is a fallback: not recorded, not flagged. A stack with
  no such name (`system-ui, sans-serif`) contributes nothing.
- **How a stack is read.** Entries are separated by top-level commas. A quoted entry is
  one name, commas and CSS escapes included (`"Alpha, Sans"`, `"\41 lpha"`); an unquoted
  entry is its identifiers joined by single spaces (`Alpha   Sans`). A trailing
  `!important` is not part of the list. In the `font` shorthand the list is what follows
  the size and line-height (`italic 600 12px/1.5 "Alpha Sans", serif`); a system font
  (`font: caption`), `font: inherit`, and a shorthand whose size dna cannot locate (a
  `var()` where the size would be) name no family. A CSS comment is a space, in a list
  and in the shorthand alike (`Alpha/**/Sans` is `Alpha Sans`; `12px/*c*/Other, serif`
  is the size `12px` and the list `Other, serif`).
- **`var(--x)`** is resolved through the custom property's declaration in the
  `tokenSources` — the definition [`tokenScopes.prefer`](#choosing-which-declaration-is-read-tokenscopes)
  chooses, else the last declared — and the family belongs to that **declaration**, where
  it is written: `--font-sans: "Alpha Sans", sans-serif` is recorded (and judged) on its
  own line, and `font-family: var(--font-sans)` is never a finding. A custom property is
  a font stack only when a font usage or the theme actually reaches its primary family
  through it; one that merely looks like a list is not. A `var()` dna cannot resolve
  (declared in no token source, set at run time by `next/font`'s `variable`, a cycle)
  contributes nothing, and neither does anything after it in that stack.

**What is read** — by `dna start` and `dna check` alike, through one reader
(`core/fonts.mjs`), in the files they already scan:

| Source | Form |
|---|---|
| stylesheets (`.css` `.scss` `.less` `.pcss`) | a `font-family` declaration; the `font` shorthand; `font-family` inside `@font-face` (a declared family) |
| custom properties | a property in the `tokenSources` that a font usage or the theme references, at its declaration |
| the Tailwind theme | each key of `theme.fontFamily` / `theme.extend.fontFamily`, when the theme config loads (recorded by `dna start`; a theme config is not linted, so `dna check` does not flag a key added there) |
| JS / TS | `fontFamily: '…'` in an object literal, string literals only; a named import from `next/font/google` (`DM_Mono` → `DM Mono`); an arbitrary class `font-['Alpha_Sans']` or `font-[family-name:…]` |

**What is not read**, and is never guessed: a font `<link>` and any HTML (dna does not
read HTML; see [Style-bearing files dna does not scan](#style-bearing-files-dna-does-not-scan)),
`@import url(…)` of a font stylesheet, a SCSS `$variable` or LESS `@variable` (the
learned engine reads one as a declared font list of its learned system, not of this
block: "SCSS and Less variables" under [`engine`](#engine)), preprocessor interpolation, any function other than `var()` (`theme()`, `env()`),
`next/font/local` (the family is whatever the font file says), a default, namespace or
dynamic import of `next/font/google`, a `fontFamily` value that is not a string literal,
and `font-[…]` without a quote or the `family-name:` hint (that form is also a weight).
A family loaded only one of those ways is not in the block and is not flagged.

A font usage whose **first entry that is not a generic family** is one of those
(`font-family: $brand, Inter, serif`, `font: 12px @brand, serif`, a token that is not a
family name, or a function other than `var()`), directly or at the head of
a custom property it reaches through `var()`, is not judged: which family is primary is
unknown, and judging the second entry as if it were would be a guess. It is not silent
either. While the rule runs, `dna check` names each one as a value-level skip, with the
headline fragment `N value(s) not resolved (N font-primary-unread)` and one line per usage:

```
  ⚠ font-primary-unread: src/a.scss:6 — font-family: $brand, Inter, serif: the first entry that is not a generic family is one dna does not read (a $variable, an @variable, a token that is not a family name, or a function other than var()), so the primary family is unknown and font-family-allowlist did not judge this usage or its fallbacks; write the family itself first (or a var() of a custom property your tokenSources declare) to have it checked
```

It is in `skipped.values` with `reason: "font-primary-unread"` (and `via`, the custom
property whose declaration holds the entry, when there is one). A `var()` dna cannot
resolve keeps its reading above: it contributes nothing.

A `fontFamily` string is read as a CSS value. In a library where that key holds a
design-token name instead (`fontFamily: 'heading'` in theme-ui / styled-system), the
token name is read as a family: `dna start` records it for review, and a new one is a
warning. Ignore it there, or turn the rule off for such a project.

**Declared and observed.** A family is `declared` when a custom property, a theme key or
an `@font-face` names it (annotated `# declared`, with `· seen N×` when it is also used),
and observed otherwise (`# seen N× in usage — REVIEW: keep or drop`). Either way it is in
the list and legal. An observed family is listed by `dna doctor`'s unreviewed-values
(`fonts`) until it is decided — adopted, declared, or every usage under an ignore with a
reason (see [Unreviewed identity values](#unreviewed-identity-values)). A custom property dna reads through as a font stack is no longer
reported by `dna start` as an `unclassified-value` skip; one whose stack starts with a
`var()` dna cannot resolve still is.

**Inert without the block.** The rule runs only when `.dna/identity.yaml` has a `fonts:`
key. An identity written before 0.2.21 has none: every command behaves exactly as it
did, the rule is not listed by `dna doctor` (a config that names it has it listed as
waiting for the block), and a plain `dna start` does not add the
block. **`dna start --force` adds it** (the diff lists each family under `fonts:`), and the
next `dna check` announces the rule once, like any newly running default. The block is
written when a family is found or adopted; once the file has the key it is kept, even
empty — and an empty `fonts:` means every family is outside the list.

**Keeping a family.** `dna allow font "<family>" --why "…"` adopts one into the block
(`--as <name>` picks the entry's key; the default is the name `dna start` would write,
`gamma-serif`). Like every adoption it survives `dna start --force` verbatim. It needs the
block to exist: on an identity without one it writes nothing and says to run
`dna start --force` first — and, for a codebase where that finds no family and so writes
no block, to add a `fonts:` line to `.dna/identity.yaml` yourself, which opens it. To silence one usage instead, use an ignore
(`ds-lint-ignore-next-line font-family-allowlist — <reason>`); to turn the rule off,
`"font-family-allowlist": { "severity": "off" }`; to gate on it, `"severity": "error"`.

It ships at **warn**: a rule gates only once it is proven free of false positives on real
projects.

## Ignoring findings

Every escape hatch requires a documented reason — a missing reason is reported as
undocumented, same as any other trust decision. **An ignore with no reason still suppresses
its finding in 0.2.x, but the run is no longer plain ✓** (since 0.2.25, ADR-0005): the
`dna check` headline turns ⚠ with a count — `⚠ ds-lint clean — 2 file(s), 9 declaration(s) —
audit (whole repo) — 1 ignore has no reason` — and a line names each one by file:line with the
fix. The count is taken over every scanned file, so a diff-mode run says it as an audit does.
The exit code and `status` are unchanged, and `dna_check` carries the list as
`unreasonedIgnores`. `dna doctor` names each one too (its [`decisions`](#decisions-that-drifted)
line). **From dna 0.3.0 an ignore with no reason will stop suppressing** — it is announced
here in advance so a project can add its reasons before then; until 0.3.0 nothing about what
an ignore suppresses changes. Rules are optional: omit them (or
leave just `—`/`--`/`:` and the reason) to suppress ALL rules for that line/block; name
one or more, space- or comma-separated, to scope it. Works in any comment syntax your
files already use (CSS `/* */`, JS/TS `//` and `/* */`, JSX `{/* */}`) — matching is
plain text search, not comment-aware, so the same forms work wherever a comment can go.

- **`ds-lint-ignore-line <rule> — <reason>`** — suppresses on the same line.
- **`ds-lint-ignore-next-line <rule> — <reason>`** — suppresses the line below.
- **`ds-lint-ignore-start <rule> — <reason>` … `ds-lint-ignore-end`** — suppresses every
  matching finding on every line between the two markers, inclusive. One documented
  reason covering several related declarations, instead of repeating a line-level
  ignore on each one:
  ```css
  .card {
    /* ds-lint-ignore-start color-family-allowlist — legacy white-alpha overlay, matches design review #42 */
    background: rgba(255, 255, 255, 0.08);
    border: 1px solid rgba(255, 255, 255, 0.12);
    /* ds-lint-ignore-end */
  }
  ```
  A block's `start` marker doesn't need to be inside a diff — block membership is a
  whole-file fact, so a changed line inside an existing block is still suppressed in
  diff mode even when the `start`/`end` comments themselves weren't touched. Nesting a
  `start` inside an already-open block, a `start` never closed before end of file, and
  a stray `end` with no open block are each reported (`ds-lint-ignore-syntax`, warn
  severity, file:line) and never suppress anything — a typo'd marker is visible, not a
  silent hole.

  **Paired markers can't fully rule out one more failure mode: an unterminated `start`
  (the `end` was forgotten) silently binding to the next UNRELATED `end` anywhere later
  in the file** — to a naive parser that reads as one perfectly well-formed block,
  quietly suppressing everything in between, including files/sections the author never
  intended. Two mitigations:
  - **Name rules on `ds-lint-ignore-end` too**, exactly like `-start`:
    `/* ds-lint-ignore-end color-family-allowlist */`. When BOTH markers explicitly
    name rules, they must match as sets — a mismatch is reported
    (`ds-lint-ignore-syntax`, "end names X but the open block names Y") and that block
    suppresses nothing. An unnamed `end` (or an unnamed `start`) still closes the
    nearest open block unconditionally, so every existing block keeps working — but
    naming both markers is recommended precisely because it's the only way this tool
    can tell two unrelated blocks apart.
  - **Every block that actually suppressed something is summarized in the run output**,
    one line each, so a block that silently swallowed dozens of lines is obvious at a
    glance instead of invisible:
    ```
    ⚠ ignore block src/card.css:3–40 suppressed 3 finding(s) (color-family-allowlist) — "legacy overlay"
    ```
    This line is informational — it never changes the exit code or `status` — and the
    same data is on the result object as `ignoreBlocks: [{ file, start, end,
    suppressed, rules, reason }]` (absent when no block suppressed anything) for a
    library/MCP caller.

Every suppressed finding — line, next-line, or block — is still written to
`.dna/log.jsonl` (`type: "ignored"`) and recorded in `.dna/decisions.jsonl` exactly like
any other trust decision (one entry per rule + file + reason, deduped): the point of
ignoring a finding is documenting *why*, never making it disappear without a trace.
The ledger keeps one line per decision **within a run too** (since 0.2.22): a block over
forty declarations of one file, one rule and one reason is one ledger line, not forty —
the forty findings are each in the log. (Up to 0.2.21 the run that first saw them wrote
one line per finding, which every later run read as one decision.) Lines already in the
ledger are never rewritten or removed, with one exception: `dna start` updates a legacy built-in severity reason in place and names the line (see "What to commit", #472). Two runs at the same moment (a pre-commit hook and
an editor's `dna mcp`) can each append the same new decision, since each read the ledger
before the other wrote; that is left as it is. Every reader takes the ledger by decision,
so a repeated line changes nothing any command reports, the next run appends nothing for
it, and the same repeat arises anyway when two branches record the same decision and are
merged. A lock would add a failure of its own — a stale lock left by a killed run, on the
commit hook's path — to prevent a line that is harmless.

### Decisions that drifted

A decision is written in one of three places: a config allow (`ghost-tokens`' `allow`,
`color-family-allowlist`'s `allowedFamilies`), an inline `ds-lint-ignore` comment, or a line
of the decision ledger. They drift apart as the code changes, and `dna doctor`'s `decisions`
line names each one that no longer does what it says, or has no reason (since 0.2.25):

```
  ⚠ decisions: 5 decisions drifted (1 stale allow, 1 inert allow, 1 ignore that suppresses nothing, 1 ignore with no reason, 1 ledger entry whose ignore is gone)
      1 stale allow — it protects nothing, and would hide the token going unused again; remove it:
          ds-lint.config.json rules["ghost-tokens"].allow "now-used"  --now-used is used at src/a.css:2
      1 inert allow — ghost-tokens never reads it; remove or fix it:
          ds-lint.config.json rules["ghost-tokens"].allow "wired"  tailwind.config.js references --wired, which counts as use
      1 ignore that suppresses nothing — remove the comment:
          src/a.css:3  ds-lint-ignore-next-line color-family-allowlist — "legal value anyway"
      1 ignore with no reason — it still applies; write the reason after the rule:
          src/a.css:5  ds-lint-ignore-next-line color-family-allowlist (no reason) — suppresses 1 finding
      1 ledger entry whose ignore is gone — dna never edits the ledger:
          .dna/decisions.jsonl:9  ignore color-family-allowlist in src/a.css — "gone soon" — the comment is gone
```

- **Stale allow** — a `ghost-tokens` allow for a token that is used now. It protects nothing,
  and while it is there `ghost-tokens` would not say so if the token went unused again. "Used"
  is the rule's own evidence: a usage under the roots of `includePaths`, or another token's
  definition in a token source (the row names where).
- **Inert allow** — one `ghost-tokens` never reads: the theme config references the token
  (`colors: { ring: "hsl(var(--ring))" }` counts as use, so the token is never a ghost while it
  does), or no token source declares a custom property of that name. Keys are bare token names
  (`"ring"` for `--ring`); a key written `"--ring"` matches nothing and is named with the fix.
- **Allow with no ledger decision** — an allow that applies, with no decision in the ledger: a
  `ghost-tokens` allow `dna check --audit` has not recorded yet (it records one when it
  suppresses a finding), or a family `allowedFamilies` lists with no decision —
  `dna allow family <name> --why "…"` records it and writes nothing else.
- **Allow decided only in the old ledger** (#723) — such an allow whose decision is in the
  ledger a config's old `ledgerDir` / `decisionsFile` names (`.ds-lint/decisions.jsonl`), which
  dna no longer reads (#685). `dna ledger copy` copies that ledger's decisions into
  `.dna/decisions.jsonl` (see [Security](#security)).
- **Ignore that suppresses nothing** — an inline or block ignore under which `dna check` raises
  no finding of the rules it names (a value that is legal anyway, a rule that is off, a rule
  name that matches none) and that covers no usage of a value `dna start` recorded from usage.
  An ignore on such a usage is what decides the value (see [Unreviewed identity
  values](#unreviewed-identity-values)), so it is not called idle even though `dna check` has
  nothing to suppress there.
- **Ignore naming an old rule** (learned engine) — one that still applies only because it names
  an old value rule the learned engine does not run (`off-grid-spacing`, `arbitrary-values`, …),
  which it honours as an alias of `off-system-near-miss` / `unusual-value` on that rule's axes (see
  [`engine`](#engine)); write the verdict rule's name in its place.
- **Ignore with no reason** — one that still applies. It suppresses in 0.2.x and decides
  nothing; from 0.3.0 it will not suppress (above).
- **Ledger entry whose ignore is gone** — an `ignore` line of the ledger whose file no longer
  exists, is no longer scanned, or holds no ignore for that rule with that reason. The ledger is
  append-only history and dna never edits it: if the decision is gone on purpose there is
  nothing to do (delete the line by hand if you prune the ledger); if the comment was lost by
  mistake, put it back. The ledger's own identity for a decision is rule + file + reason, so an
  entry stays live while any ignore for that rule with that reason is in that file.

The allows of a rule that is `off` are not judged (the rule does nothing, and the `rules` line
says it is off). What the check could not look at is said on the line, so a short list is never
read as complete: a scanned file it could not read or parse, or that no resolver reads (a
`.vue` file, or `.tsx` without TypeScript) while it holds a `ds-lint-ignore` (its ignores were
not checked), a file of the `ghost-tokens` usage scan it could not read (a token used only there
is not seen as used), an unreadable ledger, ledger lines that are not a decision (`dna check`
names those). When nothing drifted among what was read but something was not read, the line is
`unknown` and says what — never absent, which would read as checked; ledger lines that are not
a decision do not make that line on their own (`dna check` names them, once). A
project whose decisions all apply and have reasons, with every input read, gets no `decisions`
line, and its doctor output is what it was. A ledger reason that an earlier dna stored for a
comment in a CRLF file (with the comment's closing `*/`, or the code after a
`ds-lint-ignore-line` comment) is compared as today's parser reads that comment, so such a line
is not called gone. Doctor reads every file once for this and for the unreviewed values, and
resolves one only when it needs to: the backlog has candidates, its text holds a
`ds-lint-ignore`, or a `ghost-tokens` allow needs the usage evidence. Nothing is written.

## Principles

- **A ✓ is a claim that something was verified.** Three outcomes everywhere: pass (with
  counts) · nothing-to-check (named reason + fix, never green) · fail.
- **Coverage is accounted for, not assumed.** Every file matched by `includePaths` in
  `dna check` (and every file walked by `dna start`) lands in exactly one bucket:
  examined, or skipped with a specific reason — `no-resolver` (unsupported file type,
  e.g. `.vue`/`.svelte`), `resolver-unavailable` (no usable `typescript`: dna
  brings its own TypeScript 5 and works beside any project version, so this is a broken
  install — the reason says what to install; `dna start` lists each such file under one `⚠ N JS/TS files not read (…)`
  line), `parse-error` (a file of a supported type that failed to parse), or
  `unreadable` (permission denied or similar). The headline reconciles the totals on
  every run — `examined N · skipped K (reason breakdown)` (since 0.2.31 also when nothing
  was skipped; before, `N examined · K skipped`, only when a file was) — so a clean or
  passing result never gets misread as full coverage when part of the codebase was
  silently unexamined. The same standard applies one layer up, at scope resolution
  itself: an unresolvable `--base` git ref (e.g. a shallow clone missing the PR's base
  SHA) fails loudly with a specific message instead of silently reporting zero changed
  files, and a nonexistent `includePaths`/`excludePaths` entry is reported as a named
  warning instead of reading as an empty project.

  The same accounting runs one level **below** the file, too. A **value-level skip** is a
  value *inside a file that was examined in full* which dna deliberately does not resolve
  — today that is `relative-color-syntax`, CSS relative colour syntax such as
  `bg-[oklch(from_var(--b)_l_c_h)]`, `color: oklch(from var(--b) l c h)` or
  `border: 1px solid rgb(from #123456 r g b)` (in any position — see
  [Colour forms](#colour-forms)), whose colour
  is computed from another colour and cannot be stated without colour maths this package
  refuses to do — and `font-primary-unread`, a font usage whose first entry that is not a
  generic family is one dna does not read (see [Font families](#font-families-the-fonts-block-and-font-family-allowlist)).
  Each one is reported by `file:line` with its reason, and the headline
  gains `N value(s) not resolved (reason breakdown)`. Because such a value is something
  dna looked at and could not answer for, a run that is otherwise clean prints `⚠`, not
  `✓`. These are counted **separately** from file-level skips, on their own
  `valueCount` / `valuesByReason` / `values` keys of `result.skipped` (forwarded verbatim
  on the `dna_check` payload): the file-level `examined + skipped === matched` invariant
  is never touched by them, since the file really was examined. One consequence worth
  knowing if you consume the payload: `skipped` can be **non-null with `count: 0`** — that
  means "nothing was left unexamined by the file-level accounting, but a value could not
  be resolved or a token source could not be read for alias consumption," not partial
  file coverage.

  `ghost-tokens` (audit only) reads each token-source stylesheet for alias consumption
  (`--a: var(--b)` consumes `--b`). A token source that scan cannot read or parse
  contributes nothing and is named, with the headline fragment `N token source(s) not
  read for alias consumption` and a `⚠ parse-error:` / `⚠ unreadable:` line; a run that is
  otherwise clean prints `⚠`, not `✓`. These ride on the `aliasScanCount` /
  `aliasScan` keys of `result.skipped` (`aliasScan` is `[{ file, reason, detail }]`, with
  `reason` `parse-error` or `unreadable`). A token source may sit outside `includePaths`,
  so they are kept **outside** the `examined + skipped === matched` reconciliation, and a
  file the coverage pass already reported is not listed again.

  <a id="theme-config-that-fails-to-load"></a>**Theme config that fails to load.** dna
  reads a `tailwind.config.*` listed in `tokenSources` by **executing** it (`theme` with
  `theme.extend` merged into it per key: `colors`, `fontSize`, `spacing`; a key written as a
  function is evaluated or named — [Theme sections written as functions](#theme-sections-written-as-functions)). That can fail — a plugin import with
  the project's dependencies not installed, a syntax error, a Node that cannot import the
  file's type — and when it does the theme is *not read*, which is a different fact from
  a theme that *declares nothing*. It lands in its own named bucket, `config-load-error`,
  on every command and MCP tool that builds the token model — the outcome is carried by
  the model itself and one reporter prints it (a source check in the test suite fails on
  a model that is built and not read for it):

  - **`dna check`** — the headline gains `1 theme config not loaded`, a run that is
    otherwise clean prints `⚠`, not `✓`, and a line names the file and the error:
    `⚠ config-load-error: tailwind.config.ts — Cannot find package 'tailwindcss-animate'
    imported from tailwind.config.ts (theme config: its colours, type scale and spacing
    scale were not read, …)`. On the result and the `dna_check` payload it is
    `skipped.configLoadCount` / `skipped.configLoad` (`[{ file, reason, detail }]`) —
    outside the file-coverage reconciliation, like `aliasScan`. Enforcement falls back to
    what `.dna/identity.yaml` already records; a class that relies on a name only the
    theme declares is not recognised as a token for that run.
  - **`dna start`** — the headline is `⚠`, the summary line counts it
    (`1 file(s) skipped (1 config-load-error)`), and the same `⚠ config-load-error:` line
    is printed, ending `its theme (colours, type scale, spacing scale) was not read;
    nothing it declares is in this extraction`. A first `dna start` therefore tells you
    the identity was extracted without the theme.
  - **`dna start --force`** — nothing the theme alone can supply is removed. The
    `scales.type` steps the previous identity recorded that this run could not re-derive,
    and the non-adopted `scales.spacingScale` values, are **carried forward unchanged** and
    are never presented as verified: the summary line says
    `type scale: 14 step(s) (14 carried forward, not re-verified — tailwind.config.ts not
    loaded)`, and a line directly under the diff names each one —
    `⚠ carried forward, not re-verified: 14 scales.type steps (body, display, …) —
    tailwind.config.ts could not be loaded, so these entries, which this run could not
    re-derive from source and which the config may declare, were kept exactly as the
    previous identity recorded them rather than removed. …`
    `dna_start_preview` carries `themeConfigNotLoaded` and `carriedForward`
    (`[{ rule, axis, name, value }]`), and flags each such `typeScale` entry
    `carried: true`. Nothing is removed on a guess: the identity does not record whether
    a `from: code` step came from the theme, a custom property or CSS usage, so **every**
    previous non-adopted step this run could not re-derive is carried — which means a
    step that is simply no longer used is also kept until the config loads again, and the
    `⚠` line says so. (When the previous scale holds only `step-<px>` names, the CSS
    usage scan still runs and adds what it finds; steps it did not reproduce are the
    carried ones. Theme colours are not identity entries, so there is nothing of theirs
    to carry.)
    Two kinds of review note are affected, and neither is left claiming a finding this
    run did not make. A **carried step** that held `# seen once — REVIEW: …` is written
    `# seen once (prior scan) — REVIEW: …`, the mark `# seen 2× (prior scan)` already
    gets — a step is only carried when the scan stopped reproducing it, so that file is
    changing anyway. An **adopted** type or spacing entry the scan did not see keeps its
    line byte-for-byte — with the theme unread, half of what answers "still observed" is
    missing, and a run that changes nothing but the config must leave `identity.yaml`
    identical — so the output says it instead: `⚠ notes not re-evaluated: 2 adopted
    entries this run's scan did not see — scales.type.hero (44px) keeps the note
    "adopted; not seen by the static scan"; scales.spacingScaleAdopted.wide (28px) stays
    without it. Whether each is still declared is partly answered by tailwind.config.ts,
    which could not be loaded, so those are the previous run's finding, left exactly as
    recorded — not this run's.` The same list is `notesNotReevaluated`
    (`[{ rule, axis, name, value, note: 'present' | 'absent' }]`) on the draft, the
    result and `dna_start_preview`.
  - **`dna check --only=cn`** — the cn step pairs the size tokens of the same model, so
    it prints the same named line (`… (theme config: its type scale and colours were not
    read, so a size token only the theme declares was not paired — …)`), its pass line
    is `⚠ check:cn — N pair(s) verified; …`, never `✓`, and the result carries
    `configLoad` (`steps.cn.configLoad` in the `dna_check` payload). A failing cn keeps
    its `✗` and exit code.
  - **`dna check --only=render`** — the line is printed once, at column 0, before the
    step says how it ended (including "nothing to check"); a pass line is `⚠`; the
    result carries `configLoad` and the line is in `notices` (`steps.render.configLoad`
    / `steps.render.notices`).
  - **`dna resolve`** — the answer is followed by the line (`… (theme config: nothing it
    declares was read, so a value only the theme declares does not resolve here — this
    answer covers what .dna/identity.yaml records)`). The answer itself and the exit
    code are what they were; `configLoad` is on the result and the `dna_resolve` payload.
  - **`dna doctor`** — a `⚠ theme-config:` line (see the command table).

  <a id="theme-sections-written-as-functions"></a>**Theme sections written as functions.**
  Tailwind allows any theme key, base or `extend`, to be a function:
  `spacing: ({ theme }) => ({ gutter: theme('width.4') })`. Up to 0.2.21 dna read such a
  section as nothing, and said nothing. The four keys dna reads — `spacing`, `fontSize`,
  `colors`, `fontFamily` — are now **evaluated the way Tailwind 3's `resolveConfig`
  evaluates them**, with a `theme()` lookup (`theme('width.4')`, `theme('width[2.5]')`,
  `theme(['width', '2.5'])`, a default value, a function-valued key it reaches is called,
  an object is returned as a copy) and `extend` merged as Tailwind merges it — wherever
  that answer can be given without Tailwind's default theme, presets or plugins, which dna
  does not load. Everywhere else the section is **named, never guessed**, as
  `theme-section-not-read`:

  - the config lists `presets` (an empty `presets: []` is fine), or a plugin that carries a
    config of its own or takes options: either can add to the theme the function sees;
  - the function looks up a key the config does not declare at its base (`theme.width`
    itself, not only `theme.extend.width`): Tailwind answers that from its default theme.
    With `presets: []` (no default theme) and no `future` flags, that lookup is answered
    as Tailwind answers it, from the config alone;
  - it uses Tailwind's `colors` palette, `negative` or `breakpoints` (destructuring them
    without using them is fine), or looks up a colour with an opacity modifier
    (`theme('colors.red.500 / 50%')`). A missed lookup with a `/` under a key that is not
    a colour (`theme('width.1/2')`) is named as what Tailwind does with it: it looks up
    `theme('width.1')` instead and applies `2` only when that value parses as a colour;
  - it is an `async` function (or an async generator function), or it looks up one: dna
    does not call it. Tailwind would take the Promise it returns as the value, which is not
    an object of named values. The line names the async function and the path to it
    (`theme.spacing is a function — it looks up theme.height, which looks up theme.width,
    which is an async function, …`);
  - it looks itself up (Tailwind overflows its stack too), throws, returns something that
    is not an object of named values (a Promise included), or has not returned after
    2 seconds — it is stopped and named, and the command goes on.

  <a id="where-theme-functions-run"></a>**Where the functions run.** Whenever reading the
  theme would call one of its functions, dna calls them in a **worker thread** that
  imports the config again — natively, or in memory exactly as dna's own thread did (see
  [How a theme config is loaded](#how-a-theme-config-is-loaded)) — and ends that thread as
  soon as the values are back. So code a function **schedules** for later ends with the
  thread instead of running in dna: a function that returns
  `Promise.resolve().then(() => { for (;;) {} })`, or a plain wrapper around an async
  function that loops, no longer hangs a command or wedges `dna mcp` (up to 0.2.22 it did),
  and a timer it starts stops with the thread (up to 0.2.22 it kept firing inside `dna
  mcp`). Under Tailwind's own build that code would run; dna reads only what the functions
  returned, the value Tailwind takes too. Each function call, and each read of what a
  section returned (a getter there is project code too), keeps the 2-second stop. Two
  wall-clock limits bound the worker as a whole, and either one ending it names every
  function section `theme-section-not-read`, saying which: importing the config again
  (30 seconds, or three times as long as dna's own import of it took when that is
  longer), and evaluating (2 seconds per call it may make, plus 2). A section that calls
  `process.exit()` ends the worker, not dna, and is named; so is a config edited between
  the two imports (run the command again). What the functions print goes where it went
  before (stdout from the CLI, stderr from `dna mcp`), all of it and in order, before the
  worker is ended — except what a timer or continuation would have printed later, which
  ends with the worker; the config's top-level code runs
  a second time in the worker, silenced, because its output was printed by the first run.
  The worker costs 8-40 ms per command (measured on Node 18.17 to 26; a `.ts` config,
  whose types Node strips, is the slow end), once per config per process. A config whose
  functions are not called — all its theme keys plain values, or `presets` / a plugin with
  a config — starts no worker and is read exactly as before. Code that cannot run in a
  worker (`process.chdir()` in the config's top level, a loader registered only for the
  main thread), or top-level code that cannot run twice in one process (a server listening
  on a fixed port gets `EADDRINUSE` the second time), makes the worker's import fail, and
  every function section is named with Node's message where 0.2.22 read it. Top-level code
  with a side effect does it twice: a file it appends to gets two lines.

  A section with any part not read contributes **nothing**, its plain part included (half a
  scale must not look like a whole one), and every other section of the config is read.
  `dna check`'s headline gains `1 theme section(s) not read` (and is `⚠`), with `⚠ theme-section-not-read:
  tailwind.config.js theme.spacing — theme.spacing is a function — it reads Tailwind's
  `colors` palette, which dna does not load; nothing it declares is read (theme config: a
  class that relies on a name only this section declares was not recognised as a token)`;
  `dna resolve`, `dna check --only=cn` and the MCP tools name it the same way, `dna doctor`
  warns on its `theme-config` line (`themeSectionsNotRead` in `--json`), and `dna start`
  counts it as a skipped `theme section`. On `dna start --force` the axis it feeds is
  **carried forward** exactly as for a config that does not load, but on that axis only:
  the previous `scales.spacingScale` (for `spacing`), type steps (`fontSize`) or `fonts`
  entries (`fontFamily`) are kept and flagged, and the other axes are re-derived as usual
  (`dna_start_preview`: `themeSectionsNotRead`, `[{ file, section, reason, detail }]`, beside
  `carriedForward`). The `carried forward` and `notes not re-evaluated` lines name only the
  unread sections that feed the axes they carry (up to 0.2.22 they listed every unread
  section, `theme.colors` included, which fed none of them then; since #663 `theme.colors` feeds
  `palette` and `theme.borderRadius` feeds `scales.radius`, and each is carried the same way).

  <a id="theme-key-fails"></a>**A theme key dna does not read, whose function fails.**
  Tailwind calls every theme function when it builds — `boxShadow`, `typography`, any key —
  so one that throws (or looks itself up, or never returns) fails the project's own build.
  dna calls each such function once too, in the same worker, after the sections it reads,
  and names one that fails once, as `theme-key-fails`: `dna start` prints `⚠
  theme-key-fails: tailwind.config.js theme.boxShadow — theme.boxShadow is a function — it
  threw (x): Tailwind's own build fails on it, as Tailwind calls every theme function when
  it builds. dna does not read theme.boxShadow, so nothing dna reads changes`, and `dna
  doctor` warns on its `theme-config` line (`themeKeysFailing` in `--json`, and on the
  `dna start` result and `dna_start_preview`). It is not a skip: what dna reads, `dna
  check`'s output and every exit code are unchanged. A refusal of dna's own (a lookup of
  Tailwind's default theme, an async function, a helper dna does not provide) says nothing
  about the build and is not named; with `presets` or a plugin with a config nothing is
  called, so nothing is named. (Up to 0.2.22 such a key was never called, and said nothing.)

  What this executes beyond what loading the config already does, all of it in the worker:
  the theme functions the config exports — the sections dna reads, any function-valued key
  they look up, and (once each) the other function-valued theme keys — called with dna's
  own lookup, as Tailwind calls them. No plugin or preset is run, and a config whose theme
  keys are all plain values is read exactly as before, with nothing called. Each config is
  evaluated once per process (a `dna mcp` server re-evaluates an edited config, which it
  re-imports; the worker imports everything fresh, so a helper module the config imports is
  read as it is now, where the server's own copy of it is the one it first loaded). Within that evaluation each function-valued key is
  called once and reused, and every lookup of it gets its own deep copy — so a section that
  mutates what it looked up changes only its copy, as under Tailwind, which calls the
  function again for each lookup. A function whose result depends on how often it is
  called (a counter) is therefore read from its first call, which can differ from what
  Tailwind builds.

  <a id="tailwind-3-class-prefix"></a>**Tailwind 3 class prefix.** With `prefix: 'tw-'` in the
  Tailwind config, dna reads `tw-p-[13px]` as `p-[13px]`, and prints and writes it with the
  prefix. This covers `dna start`, `dna check` and its `--fix`, the counts in
  `.dna/usage.json`, `dna similar`, `check:cn`, `unknown-utility` and
  `contradicting-utilities`. The prefix is never guessed from the class names in your files. dna
  takes the first of these that answers:

  1. the loaded `tailwind.config.*`: its `prefix` string, or that of one of its `presets`;
  2. when the config was not loaded (`--no-exec-config`, a load error, or not in `tokenSources`),
     a plain `prefix: 'tw-'` string in its source, which is parsed and never run;
  3. `tailwind.prefix` in the `components.json` at the project root, when it ends in `-`. dna uses
     it when there is no Tailwind config, or when the config cannot tell: a prefix dna cannot read,
     or a source that dna cannot follow, such as one that spreads an import or passes the config to
     a function.

  A config that sets no prefix, or `prefix: ''`, is an answer too: no prefix, whatever
  `components.json` says. A prefix without a hyphen (`prefix: 'tw'`, so
  `twp-4`) counts only from the Tailwind config.

  Variants, `!` and `-` are read as Tailwind 3 reads them: `md:tw-text-[11px]`, `!tw-p-2`,
  `hover:-tw-mt-2`. A class without the prefix (`p-[13px]`) is not a Tailwind class in such a
  project, so no rule judges it.

  If the config sets a prefix dna cannot read (a computed value under `--no-exec-config`, or a
  value that is not a string), every command that reads the config says so:
  a `⚠ class-prefix-not-read` line names the file and what dna did instead. To clear it, write the
  prefix as a plain string. `dna similar` prints the line too (`classPrefixNotRead` in MCP
  `dna_similar`), and loads the config only when its source has the word `prefix` and dna
  cannot tell from the source what it sets.

  Limits:
  - There is one prefix per project root. In a monorepo checked from the top, the prefix of the one
    config dna reads applies to every file. Where packages use different prefixes, run dna inside
    each package.
  - When the config is not run, a prefix that comes from outside the file (an imported object or
    preset, a function of another module) is not seen, and only the `config-load-error` line says
    the config was not read. `dna similar` reads the source first, and does not see one either when
    the file never says `prefix`.
  - Inside `cn()` or `twMerge()`, when the config names no `cn` module, dna does not know whether
    your helper is set up for the prefix. It reports two classes that set the same properties and
    does not say which one applies.
  - `check:rendered` finds elements by their class names and does not read prefixed ones yet.
    `data-ds-size` works as before.

  Tailwind 4 is unchanged: its `tw:p-4` is a variant, and a prefix in `components.json` or a
  JavaScript config is not used when the project is on Tailwind 4. dna takes the version from
  `package.json`, the lockfile or `node_modules`. Without those, a `@tailwindcss/vite`, `postcss` or
  `cli` package or an `@import "tailwindcss"` in a token source means Tailwind 4, and
  `@tailwind base` or `components` means Tailwind 3. If nothing tells, a config's `tw-` is used, and
  a `tw` without a hyphen is not: a `⚠ class-prefix-not-read` line says so, and listing
  `tailwindcss` in `package.json` clears it.

  <a id="more-than-one-theme-config"></a>**More than one theme config.** dna reads **one**
  `tailwind.config.*` per project root, because that is what Tailwind does: it loads
  exactly one config — `tailwind.config.js` in the directory it runs in, else `.cjs`,
  `.mjs`, `.ts`, `.cts`, `.mts`, unless it is given a path — and never merges two.
  Reading a second one would put names in the token model that the build never emits.
  When `tokenSources` matches several, the one read is:

  1. the one matched by the pattern `tokenSources` lists **first** — what the project
     wrote decides, and a config listed on its own is always the one read;
  2. among several matches of one pattern (`tailwind.config.*`, `**/tailwind.config.*`):
     the **shallowest** directory — the config Tailwind picks up when run at the project
     root — then Tailwind's own order within a directory, then the path.

  Every other match is **named**, as `config-not-read`, on the same lines and keys as
  `config-load-error` — through the same reporter, so on every command above:
  `⚠ config-not-read: apps/web/tailwind.config.ts — dna reads one theme config per
  project, as Tailwind itself loads exactly one, and it read tailwind.config.ts; nothing
  this file declares is in the token model. To have this one read instead, list it alone
  (or first) in tokenSources; in a workspace with a config per package, run dna inside
  the package`. `dna check`'s headline says `N theme config(s) not read` and is `⚠`;
  `dna start` counts it as a skipped file (`skipped.files`, reason `config-not-read`);
  the `configLoad` lists carry it with that reason; `dna doctor` adds it to its
  `theme-config` line (`themeConfigsNotRead`). An unread config is never a fallback for
  one that failed to load, and it is not executed at all. (Up to 0.2.19 the first match
  of the directory listing was read — with a `.cjs` and a `.js` side by side, the `.cjs`,
  where Tailwind reads the `.js` — and the others were ignored without a word.)

  **Upgrading from 0.2.19 or earlier**, on a project where `tokenSources` matches more
  than one `tailwind.config.*`: (1) **which config is read can change** — it is now the
  one the rules above pick, not the first in the directory listing — and with it the
  theme `dna check` enforces and `dna start --force` re-derives; the only sign is the
  `⚠ config-not-read:` line naming the config that is no longer (or was never) read, so
  look at which file it says was read. (2) A workspace glob such as
  `**/tailwind.config.*` now shows a `⚠` on every command until `tokenSources` names the
  one config dna should read (or dna is run inside each package). A project with a
  single config is unaffected.

  A config that **loads** is re-derived from: a type step it no longer declares is
  removed, as before, and — new after 0.2.19 — so is a `scales.spacingScale` value its
  spacing scale no longer declares (see
  [`off-grid-spacing`'s scale sources](#off-grid-spacing-scale-sources) for the upgrade
  note). A `.ts` config is imported by Node itself, not through the
  `typescript` package: on a Node that cannot import TypeScript files the reason
  says so (`this Node (v18.17.0) cannot import a .ts file … the config itself was not
  evaluated`). That is still `config-load-error` — it is unrelated to
  `resolver-unavailable`, which is about *source* files when no usable `typescript` is
  found in the project or next to dna.

  <a id="how-a-theme-config-is-loaded"></a>**How a theme config is loaded — and that it
  writes nothing.** dna asks Node to `import()` the config file. When that works — a
  `.mjs` / `.cjs` / `.ts` config, a `.js` config whose syntax matches its package's
  `"type"`, or any `.js` config on a Node that detects module syntax (recent Node 20 and
  22 releases, and everything later) — that is all that happens. One case does not work:
  an **ESM-syntax `.js` config in a package Node treats as CommonJS** (no
  `"type": "module"`), on a Node without syntax detection — which includes this package's
  floor, 18.17 — or under an explicit `"type": "commonjs"`. Up to 0.2.19 dna got past it
  by writing a `.dna-tmp-*.mjs` copy beside the config, importing the copy and deleting
  it: a write outside `.dna/`, an `EACCES` in a read-only checkout, a stray file if the
  process was killed mid-import, an event for every file watcher — and a `dna doctor`
  that, refusing to write, could only answer `unknown`. dna now reads the file's text and
  evaluates it as an ES module **in memory**. No command writes outside `.dna/` (or your
  `ledgerDir`) to load a config; `check`, `start`, `doctor` and the MCP tools all load it
  the same way and so agree; a read-only project directory is fine; nothing can be left
  behind. When the config's theme has functions dna calls, it is loaded a second time, the
  same way, in the worker those functions run in ([Where the functions
  run](#where-theme-functions-run)).

  In that one case the config's imports are still resolved and loaded **by Node itself,
  from the config's real location**: `./tokens.js`, `../shared/colors.mjs`, a package
  (through its `exports`, under the `import` condition — the ESM build of a dual
  package), `node:` built-ins, a JSON import, a dynamic `import()`. `import.meta.url` is
  the config's own URL (under the old copy it was the copy's), top-level `await` works,
  and an error is the one a direct import gives — Node's `Cannot find package '…'
  imported from tailwind.config.js`, V8's own message for a syntax error — with the
  config's own line numbers. What differs from a direct import, all of it only in that
  one case:

  - An imported binding is the value the dependency exported **when the import finished**,
    not a live binding: a dependency that reassigns one of its exports later is not
    followed. (A config reads its imports once, so this does not change a theme.)
  - A name a dependency does not export is reported as `The requested module './x.js'
    does not provide an export named 'y'`, for a CommonJS dependency too, where Node's
    own wording is `Named export 'y' not found. The requested module './x.js' is a
    CommonJS module…`.
  - `import.meta.resolve()` (on a Node that has it) resolves relative and absolute
    specifiers; for a package name **or a bare built-in** (`'fs'`; `'node:fs'` is fine) it
    throws, saying why, rather than resolving from the wrong place. `import.meta.dirname`
    / `filename` are the config's and `import.meta.main` is `false`, on a Node that has
    them. An error that names the config's `import.meta` prints it as `import.meta`, as
    the config wrote it (on Node 18.17, which has no `import.meta.resolve`, a call to it is
    `import.meta.resolve is not a function`); up to 0.2.22 it printed the name dna
    evaluates it under, `__import_meta__`.
  - **A cycle does not work, and says so.** If something the config imports imports the
    config file back, Node loads the *file* for that second import — as CommonJS, which
    it is not. A direct import of a cyclic config works; here it is a
    `config-load-error` that names the file closing the cycle: `tailwind.config.js is
    imported back by src/tokens.mjs (an import cycle), and Node cannot load that second
    copy: the file is ESM syntax in a CommonJS package. Rename it to .mjs, set "type":
    "module" in its package.json, or remove the import of the config from what it
    imports`. It is found by **reading**, before anything is imported: the config's
    static imports, and theirs, are parsed, and one that resolves to the config
    file is the cycle — whether it imports a name, the default, or nothing. Nothing is
    loaded, so the verdict is the same on every step of a command and on every model
    build of a server call. A `dna mcp` server looks again (at most once a second), so
    removing the import from the helper is seen on a later call without touching the
    config (up to 0.2.21 the cycle stood until the config file itself changed). (Up to 0.2.19 a default or side-effect import-back was reported as
    *loaded*, and Node then rejected a promise nobody held: usually invisible in a
    one-shot command, which had finished — though it could end a multi-step `dna check`
    on Node 18 — and fatal to a `dna mcp` server, which answered that call and died.)
    What the reading follows, through `.js` / `.mjs` / `.cjs` files: relative and absolute
    paths, `file:` URLs, and (since 0.2.22) packages — `import 'some-package'` or
    `'@scope/pkg/sub'`, resolved the way Node resolves it for an `import`: the project's
    own package name first, then the nearest `node_modules/<name>`, then its `exports`
    under the `node` / `import` / `default` conditions (subpath patterns included), or its
    `main` / `index` without `exports`. A package is followed one step from the project's
    own files: its relative imports are read, its imports of further packages are not.
    (Up to 0.2.21 only relative specifiers were followed, so a cycle through a package —
    a workspace package that imports the project's config back, say — a `file:` URL or an
    absolute path was reported as loaded, and on Node 18 the one-shot command could then
    end in a stack trace.) A dependency that `require()`s the config is recognised from
    Node's own refusal of it (`… is imported back by one of its own imports (an import
    cycle) …`). Not followed: a `#imports` entry, a TypeScript or JSON file, a package
    whose resolution cannot be known exactly (Node started with `--conditions` or
    `--no-addons`, an `exports` entry with the version-dependent `module-sync`
    condition), and a dynamic `import()` — lazy, so reading it would refuse a config that
    only imports the helper inside a plugin function that never runs here; when it runs,
    its failure is the importing code's to handle. A cycle through one of those behaves
    as before — reported as loaded, then an unhandled rejection, which `dna mcp`
    [reports without dying](#mcp-server). Catching that rejection at run time instead
    would take a process listener and an extra turn of the event loop during every
    in-memory load, and either changes what an *unrelated* unhandled rejection from a
    dependency does to the command (it could no longer end it, or end it at a different
    moment) — so the loader does neither.
  - **One verdict per content, per process.** A load that failed is not attempted again
    in the same one-shot process: every model build of one command (`dna check` builds
    it once per step, `dna start --force` twice) gets the same failure for the same
    bytes, so a run can never name a config unread in one step and use its theme in the
    next. The next command is a new process and tries afresh; a long-lived `dna mcp`
    retries on its own schedule (below).
  - The config's imports are loaded **one at a time, in the order written, before the
    config itself is linked**. Node links a whole module graph before running any of it;
    here an earlier import has already run (its side effects have happened) when a later
    one turns out not to exist.
  - A dependency that **exports a function named `then`** cannot be imported: its
    namespace is a thenable, so Node calls that function instead of handing the namespace
    over — the hazard every `await import()` has. What happens is up to the function. If
    it settles with something else, the config fails, named: `tailwind.config.js imports
    "./helper.mjs", whose namespace has a function named `then`: Node called it instead of
    handing the namespace over, and it settled with something that is not a module …`
    (Node 18 refuses the value itself: `Provided module is not an instance of Module`).
    If it never settles, the one-shot command names it once **nothing is left running
    that could settle it** — the moment Node itself would give up — and carries on:
    `config-load-error: tailwind.config.js — loading tailwind.config.js never finished: its
    import of "./helper.mjs" was still waiting when nothing was left running that could
    finish it. The known cause is a module whose namespace has a function named `then` …`.
    The config's own top-level `await` on a promise nothing can settle is named the same
    way (`… its own top-level code was still waiting …`). There is no time limit: a config
    that waits on a slow build step has that step's timer, socket or child process still
    running, and is waited for however long it takes. (Up to 0.2.21 the command exited
    with status 13 and no output of its own.) **In `dna mcp` this is not caught, by
    decision**: the server's stdio connection keeps the event loop busy for as long as the
    client is attached, so the loop never runs dry, and the only other bound would be a
    time limit, which would cut off a legitimately slow config. Such a call does not
    return, and later calls for the same bytes of the config wait on the same load; the
    client's own request timeout ends each call, and editing the config or restarting the
    server starts afresh. (An export named `then` that is not a function is harmless.)
  - A **comment containing a quote between `from` and the specifier** can stop the config
    being read — `import a from /* it's */ './a.mjs'` does — and is then a
    `config-load-error`: `could not read the import statements of tailwind.config.js
    (Parse error …)`.
  - **One evaluation per content of the file, per process** — see
    [a config edited while `dna mcp` runs](#a-config-edited-while-dna-mcp-runs), which
    now holds for every kind of config.
  - `import source` / `import defer` are refused by name.
  - A **dependency** that is itself ESM syntax in a `.js` file Node treats as CommonJS
    still fails to import, as it did before — only the config file gets this treatment.
    It is reported as `config-load-error` with Node's `Unexpected token 'export'` (the
    old copy produced a less direct `Named export … not found`), and Node adds its own
    `Warning: … set "type": "module" …` line on stderr.
  - The case is recognised by Node's refusal of a module-only construct: an `import` or
    `export` statement, a top-level `await`, or `import.meta` — the constructs Node's own
    syntax detection treats as "this is a module". (Up to 0.2.21 only the statements were
    recognised, so a config whose *first* module-only construct was a top-level `await`
    or `import.meta` was reported as `config-load-error` with Node's message for it.) A
    file that is broken as a module too still fails, with V8's message for the module
    form of the text.

  Naming the file `.mjs`, or setting `"type": "module"`, makes all of it moot: Node then
  imports the file directly.

  <a id="a-config-edited-while-dna-mcp-runs"></a>**A config edited while `dna mcp` runs.**
  Node evaluates an imported file once per process. The one-shot CLI is one process per
  command, so it always reads the file as it is; it imports the config once, by its
  plain path, exactly as it always has, and none of what follows runs there. A `dna mcp`
  server is one process for many calls, and up to 0.2.19 it kept whatever it loaded
  first for every config Node imports directly — a `.mjs`, a `"type": "module"` `.js`, a
  CommonJS `.js` / `.cjs`, a `.ts` on a Node that strips types: change `40px` to `64px`
  and every later call still answered 40. In the server, every kind of config is now
  loaded **once per content**:

  - **Unchanged bytes → nothing is imported.** The file is read and hashed; if the bytes
    are the ones that last loaded, the same evaluation is used. Repeated calls on an
    unchanged file cost no memory, however many there are.
  - **Changed bytes → imported again**, on the next call, with no restart — under a URL
    Node has not seen (`?dna=<n>` on the file URL; a CommonJS config is also dropped
    from `require.cache`, where Node keeps it by file name). Changed and changed back is
    evaluated again. The marker is dna's: it is stripped from an error message that
    quotes the URL, but a config that reads `import.meta.url` itself sees it there
    (`fileURLToPath` and `new URL('./x', import.meta.url)` are unaffected).
  - **A load that fails is tried again**, because what made it fail can change without
    the file changing — `npm install` supplies the missing package — and Node itself
    remembers a failed import for good. While the bytes are the same it is retried at
    most once a second; in between, the same error is reported without importing
    anything. One tool call gets **one verdict**: every model build of that call (one
    per `dna_check` step) sees the config loaded, or the same error, however long the
    call takes — a later call is when a retry can change the answer.
  - **Calls that arrive together share one load.** Two calls that both find the config
    changed (or not yet loaded) evaluate it once, not once each.
  - **Memory.** Node never frees an evaluated module, so each *distinct load* costs one
    for the life of the server: one per edit, and one per retry of a config that keeps
    failing (at most one a second). Nothing is added by calls on a file that loaded and
    has not changed.

  What is **still stale** until the server restarts, because the cache is Node's and is
  keyed by what the config asks for, not by dna:

  - **Everything the config imports** — a helper module, a preset, a plugin, a JSON
    file, a package. Editing only `./tokens.js` is not seen: the config's own bytes are
    unchanged, and even when the config is re-evaluated it gets the `./tokens.js` Node
    loaded first. That includes the config itself when a helper imports it back.
  - **Values the config reads rather than declares** — an environment variable, a file
    it reads with `fs` — are read again only when the config's own bytes change.
  - The project's **`cn()` helper** (`dna_check`'s cn step) is imported by its plain
    path and is not covered by any of this.

  Touching the config file (any byte) re-evaluates it; only a restart re-reads what it
  imports.
- **Information is never invented, either.** The inverse of the law above: a value
  entering `.dna/identity.yaml`, `dna inventory`, or any other artifact is validated as
  well-formed for its type before it's written — a parser's error-recovery output on a
  broken file, or a regex's malformed match on unusual-but-valid input, is not data. A
  file that fails this validation is a parse failure, reported the same way any other
  skip is, never silently harvested and never silently dropped.
- **Information never disappears silently** — see CLAUDE.md for the design law and the
  tests every feature must pass.
- **Extract, don't impose.** Tiers (primitive/semantic) are inferred from the alias
  graph, never required; flat one-tier projects see no mention of tiers anywhere.
  Naming conventions are read as signals, never demanded.
- **Isolation.** Runs in a bare directory: no config, no git, no network, no
  credentials. Owns `.dna/`, and writes outside it only on your say-so — `dna start`'s
  proposed changes on a yes or `--yes` ([what it asks](#what-dna-start-asks-before-writing)),
  `dna agent-block`, `dna hook install`, `dna gen-manifest`. Loading a theme config writes
  nothing ([it is never copied](#how-a-theme-config-is-loaded)). `puppeteer-core` (rendered
  checks) is an optional peer: without it dna degrades cleanly, stating what it skipped. The core
  installs with postcss (plus its `postcss-scss`/`postcss-less` syntaxes) and TypeScript 5 (JS/TS
  files; the project's own copy is used first when dna can use it).
- **Each axis picks the guarantee that fits it — and says so explicitly, not left for
  users to discover by diffing behaviour.** Four axes, four independently-justified
  choices:

  | Axis    | Default guarantee                | Opt-in / escape hatch |
  |---------|-----------------------------------|------------------------|
  | Color   | **Membership** — `families.allowed`/palette | — (color either is or isn't yours; no useful middle ground) |
  | Type    | **Membership** — `scales.type`    | — (a font size either is a real step or it isn't) |
  | Radius  | **Membership** — `scales.radius` **+ idioms** | — (see below: idioms are a categorical exemption, not a config toggle) |
  | Spacing | **Divisibility** — grid multiple of `scale` (default `4`), plus `exceptions` (default `0`, `1`, `2`) and adopted values | `mode: "scale"` → membership, same as the others |

  Color and type are enforced as identity — exact membership — because a color either
  is or isn't yours, and a font size either is a declared step or it isn't; there's no
  useful "close enough" for either. Spacing defaults to hygiene (grid divisibility
  only — `off-grid-spacing`) because "any multiple of the grid" is a real, permissive
  design position many codebases hold on purpose; opt into identity-level strictness
  with `off-grid-spacing`'s `mode: "scale"` (below). Radius (#135) is membership like
  color/type, NOT divisibility like spacing's default — a radius value either matches a
  reviewed scale step or it's flagged, full stop, no permissive "any multiple of 4px"
  fallback — **except** for a first-class **idiom** exemption: pill/circle shapes
  (`999px`, `9999px`, `50%`) are categorically different from "a scale step that
  happens to be large," so they're always legal regardless of scale membership, via
  `.dna/identity.yaml`'s `scales.radiusIdioms` (seeded with the three industry-standard
  values by default; `dna start` also auto-detects likely idioms from your own source —
  any value ≥100px, or any `%`-based value, since a real radius scale never has steps
  that large). This is why radius isn't simply "spacing's `mode: 'scale'` twin": it
  needed its own categorical exemption that spacing's membership opt-in doesn't have a
  parallel for.

  Spacing: if you want spacing enforced as identity too — exact membership in a
  reviewed set of real steps, not just anything grid-divisible — opt in explicitly with
  `off-grid-spacing`'s `mode: "scale"`. `dna start` gives that opt-in something real to
  point at: it extracts a frequency-ranked, review-annotated candidate scale from actual
  usage (CSS `padding`/`margin`/`gap` declarations, merged with Tailwind class usage)
  into `.dna/identity.yaml`'s `scales.spacingObserved`, for you to promote into
  `scales.spacingScale`. Once `mode: "scale"` is active, an on-grid value that isn't in
  that promoted scale gets a `prefer-scale-step` nudge (warn) naming the nearest real
  step, distinct from `off-grid-spacing`'s hard error for values that are off-grid
  outright.

  Radius: `dna start` extracts a frequency-ranked, review-annotated `scales.radius`
  from real `border-radius:`/`border-*-radius:` CSS declarations, merged with Tailwind
  `rounded-[Npx]` class usage — the same extract-then-review shape spacing/type use,
  written directly as the enforced scale (no separate observed→promoted staging step,
  since radius has no curated Tailwind-config source the way spacing does). A CSS
  declaration on the scale (or in `radiusIdioms`) is legal outright; a Tailwind class on
  the scale downgrades to `prefer-token-class` (swap the arbitrary class for the real
  token); neither → `arbitrary-values`. A multi-value `border-radius` (`4px 13px`, and
  the `/` form `4px 8px / 13px`) is checked per value, each px value as that value alone
  would be, and the finding names the declaration and the value:
  `border-radius: 4px 13px (13px)`. `dna start` splits the value the same way. In a
  multi-value declaration a percentage, a keyword, a `var()`, anything inside a function
  and `0` produce no finding. `border-radius: 0` on its own is legal too, in a stylesheet
  and in a style object — zero is no step, as with spacing; the arbitrary class
  `rounded-[0px]` is a `prefer-token-class` warning that names the plain utility
  (`rounded-none`, `md:rounded-t-none`), as `m-[0px]` is — never `arbitrary-values`.

## Layout

`core/` model · resolvers · rules · lint · identity · start · inventory · similar ·
check-cn — `render/` rendered conformance — `figma/` manifests + shape extraction —
`bin/dna.mjs` — `test/` the fixture suite (`npm test`) — `scripts/check-generic.mjs`
keeps this repo project-agnostic (no consumer names in tooling logic, ever).

`npm test` is `scripts/run-checks.mjs`: it runs every `check:*` script of `package.json`,
in the order written there, several at a time: `DNA_CHECK_JOBS` scripts at once (default
`max(1, min(6, CPUs - 1))`). Each script's output is printed as one block when it ends, so
two scripts' lines never interleave. The scripts on the runner's `SERIAL` list (each with
its reason: a shared `node_modules/puppeteer-core` stub, fixed ports, timing-sensitive
asserts) run alone, one by one, after the others. On the first failure no new script
starts; the ones running get a grace period (15 s, `DNA_CHECK_GRACE_MS`) and are then
killed and named as stopped. The end of the run names every failure, every stopped script
and every script not run, and exits with the first failure's code. `DNA_CHECK_JOBS=1` runs
the scripts one at a time, with live output, stopping at the first failure with that
script's exit code. Each script has a time limit (two minutes; `DNA_CHECK_TIMEOUT_MS` changes it) — one that
does not exit is killed and named, and the run exits 124, instead of hanging silently. A
script that exits 0 without printing its final line (`✓ …`, `all …` or `ok`, in column 0, as
the last line of stdout) fails the run too: it may have died quietly. A script that cannot
be started at all — the command too long for the system, the temp file that captures its
output not creatable, the working directory gone — is named (`✗ check:x could not be
started (E2BIG: …)`) and the run exits 1, instead of ending in the runner's own stack
trace. A new test is one `check:<name>` line; there is no second list to add it to.
