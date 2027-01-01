# Public-corpus regression runner

`npm run corpus` checks out pinned public repos, runs dna on each, saves one snapshot per repo and compares two sets of snapshots. It answers "what did this change do on real projects?" before a release. It uses the network and takes a long time, so it is **not** part of `npm test` and does not run in CI. Its own safety and determinism tests (`npm run check:corpus-runner`, in `npm test`) use local fixtures only.

## Usage

```sh
npm run corpus -- --only vercel__chatbot          # one repo, end to end
npm run corpus -- --category tw4-shadcn --jobs 2  # one category, two repos at a time
npm run corpus                                     # every repo
npm run corpus -- --compare 0.2.30-76faf4e 0.2.31-1a2b3c4
npm run corpus -- --replay --jobs 2 --engine learned  # PR replay of the 12 replay repos (#553)
npm run corpus -- --score 0.2.33-1a2b3c4-replay,0.2.33-1a2b3c4-learned-replay
```

| Option | Meaning |
| --- | --- |
| `--only <slug>[,<slug>…]` | Run only these repos. |
| `--category <c>` | Run only one category. |
| `--jobs <n>` | Repos at a time: 1 by default, at most 8. |
| `--cache <dir>` | The cache directory, `~/.cache/dna-corpus/` by default. It may not be inside this repository (anywhere under `git rev-parse --show-toplevel`). |
| `--label <name>` | The name of the snapshot set. The default is the dna version and the git sha of the dna under test (`0.2.31-1a2b3c4`, with `+dirty` when its package has uncommitted changes). |
| `--dna <path>` | The `bin/dna.mjs` to test. The default is this package's. |
| `--timeout <s>` | The time limit of each dna step: 300 by default. |
| `--install-timeout <s>` | The time limit of the clone and of the install: 900 by default. |
| `--keep` | Keep each repo's clone and `node_modules` (tens of GB for the whole corpus). |
| `--corpus <file>` | Read this list instead of `corpus.json`. `corpus.local.json` is then not read. |
| `--local <file>` | Merge this private list in. The default is `corpus.local.json` beside this file, when it exists. |
| `--bun <path>` | The bun a bun repo is installed with (#604). There is no default (#606: bun is never looked up on the PATH). #623: only the pinned, reviewed bun runs, `BUN_PINNED` in `run.mjs` (1.4.4, from Homebrew core, at `/opt/homebrew/bin/bun` on the founder's machine). Before the run makes anything, the runner runs `<path> --version` (from `/`, with only PATH and DO_NOT_TRACK set) and refuses, exit 1, with `[bun-not-found]` (no executable file there), `[bun-version]` (another version, or none printed) or `[bun-upgrade-needed]` (an older one). The runner never downloads, installs or upgrades bun. With no `--bun`, or `--bun none`, a bun repo is `skipped-unsupported` (`bun-missing`). A bun given is run by its real path for a bun install only, never put on a child's PATH; its version is recorded in `versions.bun`. `--bun-unreviewed` (#606's fence) was removed in #623 and is refused. |
| `--no-sandbox` | Allow a run where there is no OS sandbox (any platform but macOS, or `sandbox-exec` missing or not working). Without it such a run is refused. It prints a warning; on macOS with a working sandbox it is ignored. `DNA_CORPUS_TEST_SANDBOX=unavailable` makes the runner behave as if there were no sandbox (the tests use it to rehearse the Linux case on macOS); it can only take the sandbox away, so a run still needs `--no-sandbox`. |
| `--compare <a> <b>` | Print what changed from set `a` to set `b`, and exit: 0 when nothing did, 1 otherwise. |
| `--score <label>` | Print the scorecard of a snapshot set against the graded labels, write `score.json` beside the snapshots, and exit (below). For a replay set, the replay scorecard; several replay sets may be named, comma-separated (one per engine). |
| `--canary-label <label>` | With `--score`: the snapshot set that holds the canary run, when it is not the same set. |
| `--labels <file>` | With `--score`: use this labels file instead of `labels.json`. |
| `--sweep <file>` | After each repo's base steps, run `dna check --audit --json --all-findings` again once per set the file lists, and save each into its own snapshot set `<label>+<name>` (below). |
| `--replay` | Replay mode ([PR replay](#pr-replay-553)): for each repo `replay.json` gives a t0, `dna start` at t0, then `dna check` in diff mode on each of the 30 first-parent commits after it. The default label ends in `-replay`. Cannot be combined with `--sweep`. |
| `--replay-labels <file>` | With `--score` of a replay set: the graded blocks from this file instead of `replay-labels.json`. |
| `--replay-commits <n>` | With `--replay`: how many commits per repo, 1 to 1000 (default 30). |
| `--replay-select <all\|style>` | With `--replay`: `all` (the default) replays every first-parent commit after t0 that changes the subdir; `style` only those that touch styling ([Commit selection, #569](#commit-selection-569)). |
| `--practice` | The practice set ([The practice set, #607](#the-practice-set-607)): the repos of `corpus.json`'s `practice` section instead of its `repos`, and never `corpus.local.json`. With `--replay`, each repo's t0 is the section's own (`practice.replay`); with `--score … --slice`, the grades are `practice-labels.json` and `practice-replay-labels.json` (`--labels` and `--replay-labels` still name others). Refused with `--local`, `--compare`, `--sweep`, or `--score` without `--slice`. |
| `--slice <name>` | With `--score`: the slice scorecard ([The React/TS slice](#the-reactts-slice-585)) of the `corpus.json` repos in that slice (`react-ts` or `other`). `--score` then names normal and replay sets, comma-separated, at most one of each per engine. It writes nothing. |

The run prints one line per repo and ends with the count of each status and every `skipped-unsafe`, `skipped-unsupported` or `install-failed` repo with its reason. It exits 0 when no repo failed. A failure is a `clone-failed` or `timeout` repo, or a dna step that crashed: an exit code other than 0, 1 or 2, a signal, or a `check --json` whose output is not one JSON document. `skipped-unsafe`, `skipped-unsupported` and `install-failed` are not failures. The run also fails if a process it started is still running at the end, or if a clone is left in the cache without `--keep`.

## What runs, per repo

1. **Checkout.** `git clone --filter=blob:none --no-checkout -- <url> <dir>`, then `git checkout --detach <sha>`. The clone is tried twice (the network is flaky); the checkout must end at the pinned sha. A `path` entry (below) is copied instead, `node_modules` left out.
   **Submodules** (#516): when the checkout has a `.gitmodules`, git reads it (`git config --file .gitmodules --no-includes`) and the runner screens it first: every `url` must be a plain `https://` url with no user name or password, or a relative url (`../x.git`, resolved by git against the https origin); a `file://`, `ssh://`, `git@host:`, `git://` url or a local path is refused (`submodule-url`), and so is an `update` other than `checkout` or `none` (`submodule-update`, an `update = !command` for instance); either makes the repo `skipped-unsafe`. Then `git submodule update --init --depth 1` fetches each one at the commit the pinned sha records, under the same git hardening and sandbox profile plus `protocol.file.allow=never`, and `git submodule status` must show every one at that commit (else `clone-failed`). One level deep: a submodule's own submodules are not fetched. The snapshot's `steps.submodules` lists what was fetched; a repo without `.gitmodules` has no such step.
2. **The tree** is checked (below). An unsafe repo stops here.
3. **A committed dna config** is checked (below).
4. **The screen** reads the configs dna would import (below). When it finds only what matters if config code runs, dna runs with `--no-exec-config` instead of not at all (#604, below).
5. **Install** with scripts off, inside the OS sandbox (below). A refused or failed install is recorded and the run goes on: dna runs without the dependencies, as a project without them would. Before it, the runner may change the scratch copy in two named ways, each recorded in `steps.install` (#604): it strips the lifecycle scripts of workspace packages (`strippedScripts`), and it drops the dependencies the corpus entry lists in `dropDependencies` (`droppedDependencies`).
6. **The screen again**, now that workspace packages are linked, so a config that imports one by name is followed into it.
7. **dna**, in the repo's `subdir`, inside the OS sandbox with no network: `dna start --yes`, `dna check --audit --json --all-findings` (`--all-findings` so the document is complete and has no per-run id), `dna doctor`; on the learned engine also `dna doctor --json`, whose `unused-tokens` list is kept (#590, below). With `--sweep`, `check` again once per sweep set ([Sweeps](#sweeps-541)). Each of these gets `--no-exec-config` when step 4 or 6 sent the repo there.
8. **Clean up**: the clone, its `node_modules` and its tmp directory are deleted, unless `--keep`.

## Safety

The lines that hold whatever a repo contains are the deterministic refusals (the tree, the committed config, the install) and the OS sandbox. **The pattern screen is a heuristic, not a sandbox**: it catches the obvious, and code written to slip past it can. No option turns a rule off.

**git.** Every git command runs with `core.hooksPath=/dev/null`, `core.fsmonitor=false`, `core.attributesFile=/dev/null`, only the `https` protocol allowed, no credential helper and `submodule.recurse=false` (submodules are fetched only by the screened step above), under the stripped environment plus `GIT_TERMINAL_PROMPT=0`, `GIT_CONFIG_NOSYSTEM=1`, `GIT_CONFIG_GLOBAL=/dev/null` and `GIT_LFS_SKIP_SMUDGE=1`, with HOME set to `<cache>/git-home`, which no sandboxed step can write. So no global, system or planted git config, attributes file or filter is ever read. git runs inside the OS sandbox too, with the network and with writes limited to the repo's `work/<slug>` and `tmp/<slug>`. The url goes after `--`. A corpus url must be a plain `https://` url with no user name or password, and a sha must be 40 hex characters.

**The tree.** Right after the checkout or copy, the whole tree is walked without following any link (`.git` is not entered). The repo is `skipped-unsafe` when it holds:
- a link that leads out of the repo, by its text or by where it resolves, dangling or not (`link-outside-repo`): `.dna`, `CLAUDE.md` or `ds-lint.config.json` linked elsewhere would make dna read or write there;
- an entry that is not a regular file, a directory or a link: a FIFO, socket or device (`special-file`);
- a committed `node_modules` anywhere (`committed-node-modules`): dna imports the project's `typescript` and `tailwindcss` from it.

Every file the runner itself reads (the lint config, `package.json`, settings files, lockfiles, configs, `identity.yaml`) must be a regular file under a size limit; anything else is not read.

**A committed dna config.** A `ds-lint.config.json` in `subdir` makes the repo `skipped-unsafe` when it sets `ledger.allowOutside` at all (`ledger-allow-outside`), when a `ledgerDir`, `logFile`, `decisionsFile` or `stateFile` resolves outside the run directory, by dna's own rule (`ledger-outside`), or when `cn.module`, joined to the run directory as dna joins it, lands outside it (`cn-module-outside`).

**The stripped environment.** Every child process (git, the install, dna) gets only `PATH`, `HOME`, `TMPDIR=<cache>/tmp/<slug>`, `npm_config_ignore_scripts=true`, `npm_config_cache=<cache>/stores/npm`, `COREPACK_HOME=<cache>/corepack` and `COREPACK_ENABLE_DOWNLOAD_PROMPT=0`. `PATH` is `<cache>/bin` (links to the running node, its npm and corepack; never bun, which a bun install runs by its absolute path) and the system directories: no directory of your own PATH. A yarn install adds `YARN_ENABLE_SCRIPTS=false`, `YARN_IGNORE_PATH=1`, `YARN_ENABLE_TELEMETRY=0`, `YARN_CACHE_FOLDER` and `YARN_GLOBAL_FOLDER` (berry), or `YARN_IGNORE_PATH=1` and `YARN_CACHE_FOLDER` (classic); pnpm gets `--store-dir` and `XDG_RUNTIME_DIR`; bun gets `--cache-dir` and `DO_NOT_TRACK=1`. Nothing else is inherited.

**One HOME per repo.** The install and dna steps of a repo run with `HOME=<cache>/home/<slug>`, created empty before the repo and deleted after it (unless `--keep`). So a `.npmrc`, `.yarnrc`, `.gitconfig` or `bunfig.toml` that one repo's code writes into its HOME never reaches the next repo. The package managers' download stores live outside every HOME, in `<cache>/stores/` (`npm`, `pnpm`, `yarn`, `yarn-global`, `bun`), passed by the variables and flag above: an install writes them, nothing reads configuration from them, and no dna step can write them. As a second line, before the install and before each dna step the runner replaces that HOME with an empty directory, so nothing a step left there is read by the next one; the snapshot names the top-level entries that were there (`homeReset`, per step, listed without following links: `name/` a directory, `name (link)` a link).

**Links a step plants.** A sandboxed step can make links inside its own directories (its clone, tmp dir and HOME), pointing anywhere. The runner, which is not sandboxed, never follows one: it removes those directories with `fs.rmSync`, which unlinks a link where it meets it (also when HOME or the work dir itself has been replaced by a link) and leaves what it pointed at untouched; it lists HOME without following links; it reads `identity.yaml` only when no part of its path, from the work dir down, is a link.

**The install.** The package manager comes from `package.json`'s `packageManager`, else from the lockfile, found in the nearest directory from `subdir` up to the repo root.

| Package manager | Command |
| --- | --- |
| npm | `npm ci --ignore-scripts` (`npm install --ignore-scripts --no-package-lock` with no lockfile) |
| pnpm | `corepack pnpm install --frozen-lockfile --ignore-scripts --ignore-pnpmfile --store-dir=<cache>/stores/pnpm/<slug>`, with `XDG_RUNTIME_DIR=<cache>/tmp/<slug>/xdg-runtime` (mode 0700) |
| yarn classic | `corepack yarn install --frozen-lockfile --ignore-scripts`, the repo's `yarn-path` ignored |
| yarn berry | `corepack yarn install --immutable --mode=skip-build` with `enableScripts=false`, the repo's `yarnPath` ignored |
| bun | `<bun> install --frozen-lockfile --ignore-scripts --no-progress --no-env-file --registry=https://registry.npmjs.org/ --cache-dir=<cache>/stores/bun/<slug>` (a bun install with no `bun.lock`/`bun.lockb` is refused, `bun-no-lockfile`, #623), with every `bunfig.toml` and `.env*` set aside (below) |

**pnpm (#516).** With no `packageManager`, corepack would run its newest pnpm. The runner runs the pnpm major that writes the lockfile's `lockfileVersion` instead, at an exact version (`PNPM_FOR_LOCKFILE` in `run.mjs`): `5.3` → pnpm 6.35.1, `5.4` → 7.33.7, `6.0` → 8.15.9, `9.0` → 10.34.9 (pnpm 9 and every later major write `9.0`; pnpm 10 reads them all). Any other `lockfileVersion` is `install-failed` (`pnpm-lockfile-version`), never a guess. With a `packageManager`, corepack runs the version it names, with one exception below. pnpm 12 takes its store operation locks outside the store, and the sandbox never lets an install write `/tmp` (`Failed to open the store operation lock`):
- pnpm **12.8.2 and later** use `$XDG_RUNTIME_DIR` when it is a directory only the user may write, else `/tmp`. The runner sets `XDG_RUNTIME_DIR` to a directory inside the repo's own tmp dir, mode 0700.
- pnpm **12.0.0 to 12.8.1** (and the prereleases of 12.8.2) always use `/tmp/pnpm-store-operation-locks-<uid>`, whatever `XDG_RUNTIME_DIR` and `TMPDIR` say. When the requested pnpm (from `packageManager`, or the lockfile pick) is in that range, the runner runs pnpm **12.15.0** instead (`PNPM_12_STORE_LOCK_FIX`), with `--pm-on-fail=ignore` so it does not refuse the `packageManager` it is not; it prints a one-line note, and the install step records `pmSubstituted: { requested, used, reason: "pnpm-12-store-lock" }`. `/tmp` is never opened in the sandbox. Every other version (pnpm 11 and earlier, 12.8.2 and later) runs unchanged.

Each repo has its own pnpm store, `<cache>/stores/pnpm/<slug>`, kept between runs.

**bun (#604).** A repo whose install needs bun (a `bun.lock` or `bun.lockb` in the install directory, or a `packageManager` naming bun) is installed with the bun the runner was given (`--bun <path>`, the pinned bun only, #623; never one found on the PATH), under the same refusals as npm, pnpm and yarn (below), with scripts off, in the install's sandbox profile. bun is never linked into `<cache>/bin` and is on no child's PATH (a link an older runner left there is removed); the runner calls it by its real path. With no bun, the repo is `skipped-unsupported` with `[bun-missing]`, a status of its own that never counts against the install target, and dna still runs on it without its dependencies. A `bun.lock` beside a `packageManager` naming another manager is refused (`no-install-command`); the runner does not guess. A repo that needs a newer bun than the pinned one is `skipped-unsupported` with `[bun-upgrade-needed]`: a `packageManager` naming a newer bun, a `bun.lock` whose `lockfileVersion` is missing or not 0, 1 or 2, or a `bun.lockb` whose format version (the 32-bit number after its header) is not 0 to 3 (bun 1.4.4 installs a `bun.lock` of an unknown `lockfileVersion` without a word, #623). The command is `bun install --frozen-lockfile --ignore-scripts --no-progress --no-env-file --registry=https://registry.npmjs.org/ --cache-dir=<cache>/stores/bun/<slug>` (a `packageManager` naming bun with no bun lockfile is refused, `bun-no-lockfile`), with `BUN_INSTALL=<cache>/stores/bun-home/<slug>` and `DO_NOT_TRACK=1` beside the stripped environment; only `install` is ever run, never `bun x`, `run`, `add` or `upgrade`. Three things are bun's own:
- **Its settings are set aside, not screened.** bun reads `bunfig.toml` by itself (its keys can be quoted, dotted or set in a table such as `[install.scopes]`, so no text screen of it is reliable) and loads every `.env` it finds (where `BUN_CONFIG_REGISTRY`, `NPM_CONFIG_REGISTRY` and the proxy variables change where it fetches from). For the length of the install, every `bunfig.toml`, `.env` and `.env.*` in the install directory and each directory above it up to the repo root is moved into the repo's tmp dir, and put back right after (`steps.install.setAside` names them; `setAsideNotRestored` any that could not be put back). bun then reads no `bunfig.toml` or `.env` of the project, and HOME is empty. It does still read the project's `.npmrc` (for registries and scopes): that is screened (below), not set aside, and `--registry` overrides its default registry. The `bunfig.toml` refusal below still applies.
- **A binary `bun.lockb` is read as bytes, then as bun prints it.** It must start with bun's lockfile header (else `bun-lockfile`). Then every `http(s)://` host in it must be `registry.npmjs.org` or `registry.yarnpkg.com` over https (`non-registry-host`), and it may hold no git url or `github:`/`gitlab:`/`bitbucket:` spec (`git-dependency`) and no `file:`/`link:` tarball (`local-tarball`). #623: bun keeps a string of 8 bytes or less inside the record that uses it, so a short GitHub owner/repo pair has no url in the bytes; so, before the install, the pinned bun prints the lockfile as yarn v1 text (`bun ./bun.lockb`, on a copy of the lockfile alone in `<tmp>/bun-lockb-print`, no package.json or settings beside it, under the `bunPrint` sandbox profile: no network, writes in the repo's tmp dir only), and that text is screened like a yarn lockfile. A print that fails, is not a yarn v1 lockfile, or passes the 64 MB output cap (the process runner now reports a cut) is `bun-lockfile`. A text `bun.lock` is read like the other lockfiles: each package's spec, and its registry (the second element of its entry, `""` for npm's).
- **Its settings are screened in every directory, too.** For a bun install the settings files (`.npmrc`, `bunfig.toml`, …) of every directory from the install directory up to the repo root are screened, not only those two; a `bunfig.toml` key `registry`, `scopes`, `preload`, `cafile` or `ca` is refused (`pm-setting`) when written bare, quoted, dotted (`install.registry =`), as a table (`[install.scopes]`, `[install.registry]`) or in an inline table; a commented-out one too. A key spelled with a `\u`/`\U` escape (`"\U00000073copes"` is `scopes`, and bun honours it) cannot be read by a text screen, so any `\u` or `\U` in a `bunfig.toml` refuses it (`pm-setting`). The file is still set aside for the install.

**The bun review (#623).** Done with the real bun 1.4.4 (Homebrew core, bottle checksum verified by Homebrew) on a local fixture with no network dependency, under a sandbox with no network; `test/corpus-bun.test.mjs` repeats it whenever that bun is there (`/opt/homebrew/bin/bun`), and covers every refusal above with a fake bun otherwise:
- **Scripts.** Without `--ignore-scripts` (and without the runner's `npm_config_ignore_scripts=true`), bun runs the `preinstall`, `postinstall` and `prepare` of the project and of a workspace, a `file:` directory dependency's scripts, and the `preinstall`/`install`/`postinstall` of tarball dependencies named in `trustedDependencies` (one named `esbuild`, on bun's default trusted list). With the runner's command none runs, also with `.npmrc` `ignore-scripts=false` and `bunfig.toml` `ignoreScripts = false`. The runner's environment alone (`npm_config_ignore_scripts=true`) stops them as well, a second line.
- **Frozen.** A package.json that the lockfile no longer matches is refused (`error: lockfile had changes, but lockfile is frozen`), and the lockfile is left byte for byte. **Frozen does not mean nothing is fetched first:** bun resolves and downloads a package.json dependency the lockfile lacks before it fails the frozen check (#623 review). So the package.json screen is what keeps a non-registry source out, not the frozen check: every dependency field, `overrides`, `resolutions`, and every catalog (`catalog`, `catalogs`, `workspaces.catalog`, `workspaces.catalogs`, which `"catalog:"` specs read) is screened, and a bun install with no bun lockfile at all is refused (`bun-no-lockfile`). bun also reads the FIRST of two duplicate keys where JSON.parse, and so the screen, keeps the last (npm, pnpm and yarn keep the last too), so for a bun install every package.json the screen reads is refused when any object in it has a duplicate key (`duplicate-key`; keys compared decoded, so `"x"` and `"\u0078"` are one; a text the scan cannot follow is refused too). bun also expands braces, classes and extglobs in workspace patterns, which the runner's expansion does not, so a bun install refuses any such pattern (`workspace-glob`), and, as a second line, every workspace its lockfile lists (bun.lock's `workspaces`, or the `workspace:` resolutions of a bun.lockb's print) must be a package the screen read (`workspace-unscreened`). **The invariant (#623 review, round 5): any package directory bun can read is in the screened set, or the install is refused.** The screened set is the directories `walkPackages` read (the install directory, each workspace, each `file:`/`link:` dependency), by real path, computed in full before anything is judged. Every place a local path comes from is checked against it: package.json `file:`/`link:` specs in dependencies, overrides, resolutions and catalogs; `bun.lock` `workspace:`, `file:` and `link:` entries and the specs in their dependency maps; and a `bun.lockb` print's `workspace:`, `link:` and bare paths. A `\` (bun reads it as a separator, `path.resolve` does not) or a control character in a `file:`/`link:` path is refused. A plain range must start with `[0-9A-Za-z^<>=*]` or with `~` followed by a digit, `v` or a space, because bun reads a spec starting with `.`, `/` or `~/` as a local path; so `..`, `.x`, `.`, `~` and `/abs` are refused (`dependency-spec`).

**The bun path is an allowlist, not a denylist (#623 review, the fourth bypass of one kind: catalogs, duplicate keys, globs, then `owner/repo` shorthand in bun.lock entries, which bun fetches from GitHub even with `--frozen-lockfile`).** Every package.json spec of a bun install must be on the package.json allowlist (`dependency-spec`), every `bun.lock` package entry on the lockfile allowlist (`lockfile-spec`), and every `resolved`/`version` of a `bun.lockb`'s print on the print allowlist (`lockfile-spec`); the ids above give the forms. The older denylist checks still run first, so their ids stay as they were. A dependency spec that is not a string is refused too. The five `ai-builder` repos meet it: each commits a `bun.lockb` older than its package.json (four also commit a `package-lock.json`, which the runner does not pick: a bun lockfile comes first, and nothing is retried), so they are `install-failed` with `[install-error]` and dna runs on them without dependencies.
- **What bun writes.** Nothing in HOME or TMPDIR; its cache is `--cache-dir`, and `BUN_INSTALL` points into the cache in case.
- **A `bun.lockb` keeps the workspaces' scripts.** After the runner strips a workspace's lifecycle scripts (below), a `bun.lockb` no longer matches, and the frozen install fails (`install-error`, named). A text `bun.lock` does not keep them.

**Lifecycle scripts of workspace packages are stripped (#604).** npm 10 runs `prepare` (and with it other lifecycle scripts) of workspace packages and of `file:` directory dependencies even under `--ignore-scripts`. Until #604 such a repo was refused (`workspace-lifecycle-script`). Now the runner removes `preinstall`, `install`, `postinstall`, `prepare`, `preprepare`, `postprepare`, `prepack` and `postpack` from the `scripts` of each of those package.json files in the scratch copy before the install, so no package manager has anything to run. Each file is read and written without following a link (no part of its path from the repo root down may be a link; else it is not touched and the install stays refused); nothing else in it changes but its layout (re-serialised with its own indentation). `steps.install.strippedScripts` lists every file and the scripts removed. The install directory's own package.json is not touched: no package manager runs its scripts with scripts off, and no rule refused it. Nothing is stripped when another reason refuses the install, and the refusal is read again in full after the strip, so a script left in place still refuses it. dna does not read `scripts`.

**Dropped dependencies (#604).** A corpus entry may name dependencies to drop from the scratch copy before an npm install: `"dropDependencies": [{ "name": "xlsx", "why": "…" }]`. The runner removes each from the install directory's package.json and from `package-lock.json` (v2 or v3: the root entry, `node_modules/<name>`, and the v2 `dependencies` mirror), each read and written without following a link, and records `steps.install.droppedDependencies` (`name`, the spec dropped, `why`, the files). It refuses the install (`drop-dependency`), changing nothing, when the install is not npm, the package.json does not declare the dependency, another locked package depends on it, or the lockfile holds another copy of it. Dropping only removes what would be fetched; the full refusal below is read afterwards. It is for a dependency that is not styling and that only a refused source provides: today `papermark__papermark`'s `xlsx` (SheetJS, published only on `cdn.sheetjs.com`). The alternative, letting that one tarball through by its integrity hash, would add a host the runner fetches from; dropping adds nothing.

The install is refused, and the repo marked `install-failed` with every reason, when:
- `packageManager` is anything but a name and an exact version (`pnpm@9.1.0`, `yarn@4.5.0+sha512.…`); a URL or a range is refused before corepack runs;
- a **workspace package** (package.json `workspaces`, `pnpm-workspace.yaml`), or a **`file:`, `link:` or `portal:` directory dependency** (in any of those package.json files, or a `"link": true` entry of `package-lock.json`), still declares `preinstall`, `install`, `postinstall`, `prepare`, `preprepare`, `postprepare`, `prepack` or `postpack` after the strip above (its package.json could not be rewritten without following a link): npm 10 runs `prepare` for those even with `--ignore-scripts` (npm 11 does not; the rule applies to every package manager and version); or such a package lies outside the repo, or has a package.json that is there but that the runner cannot read as plain JSON (`package-unreadable`). A workspace glob matches a link to a directory as npm does (the package is judged by its real path, and never stripped through the link), and a `..`, `.` or absolute part is followed as written, so a package outside the repo is named rather than passed over (#604 review);
- a dependency (`dependencies`, `devDependencies`, `optionalDependencies`, `peerDependencies`, `overrides`, `resolutions`, `pnpm.overrides`) of any of those package.json files is a URL other than the npm registry, a git spec (`git+…`, `git:`, `github:`, `gitlab:`, `bitbucket:`, `owner/repo`, `….git`), a tarball (`file:x.tgz`), an `exec:` package, or a `patch:` of one; with a lockfile too;
- the lockfile has a git dependency (pnpm `type: git` included), a yarn `exec:` package, a local tarball (`resolved: file:x.tgz`), or a package from any host but `https://registry.npmjs.org` and `https://registry.yarnpkg.com` (npm `resolved`, yarn `resolved` and berry `resolution`, scoped names included, pnpm `tarball`, `bun.lock` entries and their registry); a binary `bun.lockb` as read above;
- `.npmrc`, `.yarnrc`, `.yarnrc.yml` or `bunfig.toml` (in the install directory or the repo root) sets a registry other than those two, or a setting that changes what is fetched, from where, or how it is trusted: in `.npmrc` `node-options`, `script-shell`, `onload-script`, `git`, `shell`, `globalconfig`, `userconfig`, `prefix`, `pnpmfile`, `global-pnpmfile`, `init-module`, `proxy`, `https-proxy`, `http-proxy`, `noproxy`, `strict-ssl`, `cafile`, `ca`, `cert`, `key`, `replace-registry-host` (any case); in `.yarnrc` `proxy`, `https-proxy`, `strict-ssl`, `cafile`, `ca`, `cert`, `key`; in `.yarnrc.yml` `plugins`, `unsafeHttpWhitelist`, `httpProxy`, `httpsProxy`, `enableStrictSsl`, `caFilePath`, `httpsCaFilePath`, `httpsCertFilePath`, `httpsKeyFilePath`, `networkSettings`, `enableScripts: true`; in `bunfig.toml` `registry`, `scopes`, `preload`, `cafile`, `ca` (any TOML form; for a bun install, in every directory up to the repo root, #623).

A failed install is never retried, and never retried with scripts on.

**Named reasons (#516).** Every `install-failed` (and `skipped-unsupported`) reason names its causes, `[id]` before each (a refusal reads `refused: [git-dependency] pnpm-lock.yaml has a git dependency; [workspace-lifecycle-script] …`), and the install step carries them as `reasonIds`. The list lives in one place, `INSTALL_FAILURE_IDS` in `run.mjs`; the test fails when an id is missing here.

| Id | Why |
| --- | --- |
| `package-manager-spec` | `packageManager` is not a name and an exact version |
| `custom-registry` | a settings file names a registry other than npm's |
| `pm-setting` | a settings file changes what is fetched, from where or how it is trusted, or runs repo code |
| `settings-unreadable` | a settings file is not a regular file |
| `workspace-lifecycle-script` | a workspace package still declares a lifecycle script after the strip (its package.json could not be rewritten without following a link) |
| `local-dependency-lifecycle-script` | a `file:`/`link:`/`portal:` directory dependency declares a lifecycle script |
| `package-outside-repo` | a workspace package or local dependency lies outside the repo |
| `package-unreadable` | a workspace package or local dependency has a package.json the runner cannot read as plain JSON (a link, not a regular file, over 4 MB, a BOM, not JSON); a package manager may still read it |
| `git-dependency` | a git dependency (a git url, `github:`, `owner/repo`, pnpm `type: git`) |
| `non-registry-host` | a package from a host other than the npm registry (a CDN tarball) |
| `local-tarball` | a local tarball |
| `exec-dependency` | a yarn `exec:` package |
| `patch-dependency` | a `patch:` of a non-registry package |
| `lockfile-unreadable` | the lockfile is not a regular file, or too large |
| `pnpm-lockfile-version` | a `pnpm-lock.yaml` version the runner knows no pnpm for, and no `packageManager` |
| `bun-missing` | the install needs bun, and the runner has none (status `skipped-unsupported`, not `install-failed`) |
| `bun-upgrade-needed` | the repo needs a newer bun than the pinned one (a newer `packageManager`, an unknown `bun.lock` lockfileVersion or `bun.lockb` format); the runner never upgrades bun (status `skipped-unsupported`) |
| `bun-lockfile` | a `bun.lockb` that does not start with bun's lockfile header, that the pinned bun could not print as text, or whose print passed the runner's 64 MB output cap (cut, so not screened whole) |
| `dependency-spec` | a bun install's package.json spec (any dependency kind, `overrides`, `resolutions`, a catalog) is not on the bun allowlist: a plain range or dist-tag, `npm:<name>[@<range>]`, `workspace:<range>`, `catalog:[<name>]`, `file:`/`link:` to a package the screen read (the invariant above) |
| `lockfile-spec` | a bun lockfile entry is not on the allowlist: in `bun.lock`, `<name>@<plain version>` (registry element `""` or npm's), `npm:<name>@<version>`, `workspace:` of a screened workspace, `file:`/`link:` to a directory inside the repo, `root:` (the dependency maps inside entries get the package.json allowlist); in a `bun.lockb`'s print, `resolved`/`version` of npm's registry url, a plain version, `workspace:`, or `link:`/a bare path to an existing directory inside the repo |
| `workspace-glob` | a bun install's workspace pattern has, after an optional leading `!`, a character outside `A-Za-z0-9._@/*?-` (braces, classes, extglobs, backslashes: bun expands them, the runner does not), or `workspaces` is not a list of patterns |
| `workspace-unscreened` | the bun lockfile (`bun.lock`'s workspaces, or a `bun.lockb` as bun prints it) lists a workspace the runner's screen never reached |
| `duplicate-key` | a package.json of a bun install (the install directory's, a workspace's or a local dependency's) has the same key twice in one object: bun reads the first, the screen (JSON.parse) the last |
| `bun-no-lockfile` | `packageManager` names bun, and there is no `bun.lock` or `bun.lockb` to install from |
| `drop-dependency` | a `dropDependencies` entry could not be applied (above); nothing was changed |
| `corepack-missing` | a pnpm or yarn repo, and no corepack with this node (Node 26 drops it; run the corpus on Node 22) |
| `no-install-command` | no install command for the package manager |
| `install-error` | the package manager ran and exited with an error (the last lines of its output follow) |

**The OS sandbox (macOS).** git, the install and every dna step run under `sandbox-exec -p <profile>`. The profile is passed inline and built per repo, so no profile file exists that a step could rewrite for the next one. Files may be read anywhere. Writes are allowed only in that repo's own directories, plus `/dev/null`, `/dev/tty` and the standard streams:

| Step | May write | Network |
| --- | --- | --- |
| git | `work/<slug>`, `tmp/<slug>` | yes (the clone) |
| install | `work/<slug>`, `tmp/<slug>` (pnpm's lock dir is in it), `home/<slug>`, `stores/`, `corepack/` | yes (the registry) |
| dna steps | `work/<slug>`, `tmp/<slug>`, `home/<slug>` | none |

So `<cache>/bin`, `<cache>/snapshots`, `<cache>/git-home`, the runner's own HOME and every other repo's directories are read-only to every step; the stores and corepack's package managers are read-only to dna. The runner checks that the sandbox works before the first repo. On any other platform, or where `sandbox-exec` is missing or does not run, the run is refused unless `--no-sandbox` is given, and then warns.

**The static screen.** dna imports a project's Tailwind config, and Tailwind and PostCSS load what it names. Before dna runs, the runner reads, as text and without importing anything:
- every file under `subdir` named as dna names a theme config (`THEME_CONFIG_FILE_RE` of `core/start-sources.mjs`: a name ending `tailwind.config.js`, `.cjs`, `.mjs`, `.ts`, `.cts` or `.mts`, so `brand.tailwind.config.js` too), and every `postcss.config.*`, `.postcssrc.*` and `vite.config.*` (`node_modules` and `.git` skipped, links to directories not followed); and those in each directory from `subdir` up to the repo root;
- the theme configs a committed `ds-lint.config.json`'s `tokenSources` names (expanded by dna's own `expandGlobs`), and its `cn.module`;
- every file inside the repo that these import or require (a directory through its `package.json` `exports` or `main`, then its index file), recursively; every file a stylesheet under `subdir` names with `@plugin` or `@config`, following `@import` to the stylesheets it names; after the install, also a package imported by name that resolves to a file inside the repo outside `node_modules` (a workspace package).

The screen never reads through a link that leaves the repo (#516). Before it lists a directory, reads a file, or lets Node resolve a package name, the path with every link on the way resolved (`realpath`, which reads link targets, never a file's contents) must stay inside the repo; otherwise that is a `link-outside-repo` finding and nothing behind it is read. This matters for the second screen: the install can add links the tree walk never saw. Node's resolver is called only when the package it will land on is inside the repo (the nearest package scope is in the repo, and the nearest `node_modules/<name>` from the importing file up to the repo root exists, resolves inside the repo, and has `exports` or holds the subpath), since otherwise it searches the directories above the repo and the global folders.

When any of these files matches one of the patterns below, the screen has a finding. Until #604 any finding made the repo `skipped-unsafe`, and dna never ran on it. **Since #604, a repo whose findings are all of the kinds only config code matters for** (every pattern below, and `unresolved-import`, `non-code-import`, `import-outside-repo`, `oversize`: `EXEC_ONLY_SCREEN_IDS` in `run.mjs`) **is run with `--no-exec-config` instead.** With it dna imports no project config (not the Tailwind config, its plugins nor the cn helper, in no thread, worker or child; `core/exec-config.mjs`), names the theme it did not load as `not loaded (exec disabled)`, and reads every other source statically. The snapshot records `execConfig: { enabled: false, flag, phases, reason }` (the findings), the run's line ends `(--no-exec-config)`, `_run.json` carries it, and the slice scorecard names these repos. The install still runs, with scripts off. In a replay the whole repo runs that way (start and every commit's check), and a commit whose own screen finds only such things is checked rather than skipped. Every other finding (below) still makes the repo `skipped-unsafe`, as do the tree and committed-config refusals, which come first. Each runs on the whole text, comments included, so a false positive costs one skipped repo. The list lives in one place, `SCREEN_PATTERNS` in `run.mjs`; the test fails when an id is missing here.

| Id | Matches |
| --- | --- |
| `child-process` | `child_process` |
| `exec-call` | `exec(`, `execSync(`, `execFile(`, `execFileSync(` |
| `spawn-call` | `spawn(`, `spawnSync(`, `fork(` |
| `fetch-call` | `fetch(`, `XMLHttpRequest`, `WebSocket` |
| `network-module` | an import or require of `http`, `https`, `http2`, `net`, `tls`, `dgram`, `dns`, `undici`, `node-fetch`, `axios` |
| `dangerous-module` | an import or require of `vm`, `worker_threads`, `cluster`, `inspector`, `fs/promises` |
| `module-loader` | `createRequire`, `getBuiltinModule`, `module.require`, `require.call`/`apply`/`bind`, `Reflect.apply`/`construct`, `import.meta.resolve` |
| `global-index` | `globalThis[`, `global[`, `process[`, `self[`, `window[` (a global reached by a computed name) |
| `fs-write` | an fs write call: `writeFile`, `appendFile`, `createWriteStream`, `mkdir`, `mkdtemp`, `rm`, `rmdir`, `unlink`, `rename`, `copyFile`, `cp`, `symlink`, `link`, `chmod`, `chown`, `truncate`, `utimes`, `outputFile` (and their `Sync` forms), `openSync`, `writeSync`, `writev` |
| `eval-call` | `eval(` |
| `new-function` | `new Function(`, `Function('…` |
| `dynamic-import` | `require(` or `import(` of anything but a plain string |
| `process-internals` | `process.binding`, `process._linkedBinding`, `process.dlopen`, `process.mainModule`, `module.constructor` |
| `env-read` | `process.env` other than `process.env.NODE_ENV`, `Bun.env`, `Deno.env`, Vite's `loadEnv(` |
| `base64-blob` | 200 or more base64 characters in a row, `atob(`, `'base64'` |
| `hex-blob` | 200 or more hex digits in a row, 16 or more `\x..` or `\u....` escapes in a row, `fromCharCode(` |
| `minified` | a line of 1,500 characters or more |

These are findings too: a screened file that is a symbolic link (`linked-config`), over 512 KB (`oversize`), unreadable (`unreadable`); a relative import the screen cannot resolve (`unresolved-import`), of a file that is neither JS/TS nor JSON (`non-code-import`, a `.node` addon for instance), or that leaves the repo (`import-outside-repo`); a directory or file reached through a link that leaves the repo (`link-outside-repo`); a tree too large to screen (`too-many-files`). After the install, a package dna itself imports from the project (`DNA_PROJECT_PACKAGES`: `typescript` on every run, `tailwindcss` and `tailwind-merge` with config execution on) that resolves to the repo's own code outside every `node_modules` (a workspace package or `file:` dependency of that name) is a finding too (`repo-package`, #604 review): dna would run that code whatever `--no-exec-config` says. `linked-config`, `unreadable`, `link-outside-repo`, `too-many-files` and `repo-package` always make the repo `skipped-unsafe`.

**Not covered.** What none of the above stops:
- `patchedDependencies` (bun and pnpm) let a repo patch the code of an installed package. That code runs only when a config imports it, inside dna's sandbox, so the trust model is unchanged.
- Code written to pass the pattern screen (a string built at run time, an alias of a global the patterns do not name). The OS sandbox then still keeps its writes inside its own repo's directories and its network closed during dna; without the sandbox (`--no-sandbox`), nothing does.
- Within one repo, a dna step can change what that repo's later dna steps see: its own clone and tmp dir are writable, and stay (its HOME is emptied before each step). This changes that repo's snapshot only, never another repo's run or the machine.
- dna itself follows links in the project it checks: a step that makes `.dna` (or another file dna reads) a link to a file elsewhere can get dna to read that file and print it (seen with `dna doctor` printing an `identity.yaml` behind a linked `.dna`). The sandbox allows reads, so that text can reach the snapshot through dna's output; the runner's own reads do not follow links.
- The code of installed third-party packages: they are installed with scripts off and run only when a config imports them, inside the sandbox.
- Reads: the sandbox allows reading any file the user can read. A config that reads a file has no way to send it anywhere during dna (no network, writes only in its own directories), but it can put what it read into the snapshot through dna's output.
- The network of git and the install: they reach the network, so they could reach any host the machine can; nothing of the repo runs during them (scripts off, hooks, filters and global config off).
- The package managers themselves (npm, the pnpm and yarn versions corepack downloads, and the pinned bun given with `--bun <path>`) and git are trusted; they write the stores and corepack's directory. The bun pin is by `--version`, not by a hash of the binary: the founder's `--bun` path is trusted to be the Homebrew core bottle.
- A `bun.lockb` is printed by bun before it is screened (#623): bun reads that untrusted file, alone in a directory, with no network and writes only in the repo's tmp dir.
- `--no-exec-config` (#604) keeps dna from importing the project's configs; it does not stop dna importing the project's `typescript`. An installed third-party one is as above; one that is the repo's own code is refused by the screen (`repo-package`).
- A process that leaves its process group on purpose (`setsid`) is not killed by the group kill.
- With `--no-sandbox`, only the tree, config and install refusals, the per-repo HOME and the heuristic screen remain.

**Processes.** Every child runs in its own process group with stdin closed. On its time limit the whole group gets SIGTERM, then SIGKILL two seconds later. After every step, anything still in the group is killed, and the snapshot records `leftoverProcesses: true`. At the end the runner checks every group it started and kills what is left. On Ctrl-C (SIGINT or SIGTERM) every group is killed and the work and tmp directories of the repos in flight are deleted, unless `--keep`.

## The cache

| Path | Holds |
| --- | --- |
| `<cache>/snapshots/<label>/` | The snapshots, kept until you delete them. |
| `<cache>/work/<slug>/` | A repo's clone during its run; deleted after it unless `--keep`. |
| `<cache>/tmp/<slug>/` | A repo's TMPDIR during its run; always deleted. |
| `<cache>/home/<slug>/` | A repo's HOME during its run, created empty; deleted after it unless `--keep`. |
| `<cache>/stores/` | The package managers' download stores (npm's `_cacache`, pnpm's store per repo, yarn's caches, and bun's cache per repo in `bun/<slug>`, #604), kept between runs so a second run downloads less. 1 GB and more after a full run. To clear them: `rm -rf ~/.cache/dna-corpus/stores` (or `<cache>/stores`). |
| `<cache>/corepack/` | The pnpm and yarn versions corepack downloaded. They contain `node_modules` directories: that is the package managers' own code, not a repo's install, and it is kept. |
| `<cache>/git-home/`, `<cache>/runner-home/` | HOME of git, and of the runner's own version checks; empty, and writable by no sandboxed step. |
| `<cache>/bin/` | The links to node, npm and corepack (never bun); rewritten on every run. There is no profile file: sandbox profiles are passed inline. |

## Snapshots

`<cache>/snapshots/<label>/<slug>.json`, one per repo, plus `_run.json` with every repo's status. Nothing is written inside this repository. Every machine-specific path is replaced: the clone by `<repo>`, a local entry's original directory by `<source>`, the cache by `<cache>`, this package by `<dna>`, the home directory by `<home>`, the system temp directory by `<tmp>`; the run's dates by `<date>`; npm's per-run debug-log name by `<npm-debug-log>`.

| Field | Holds |
| --- | --- |
| `schema`, `slug`, `category`, `stack`, `label`, `source` | What was run: url, sha and subdir (or `<source>` and subdir). |
| `status`, `reason` | `ok`, `skipped-unsafe`, `skipped-unsupported`, `install-failed`, `clone-failed` or `timeout`, and why. |
| `versions`, `sandbox` | dna (version and git sha), node, npm, git, platform, and bun when the runner has one; `sandbox-exec` or `none`. |
| `steps` | `clone` (`ok`), `submodules` (only with a `.gitmodules`: `ok`, `fetched`, or `reason` / `refused`), `install` (status, package manager, directory, lockfile, the pnpm picked from the lockfile, `pmSubstituted` when a pnpm 12.0.0–12.8.1 ran as 12.15.0, `strippedScripts`, `droppedDependencies`, bun's `setAside`, exit, reason, `reasonIds`), and `start`, `check`, `doctor` (`exit`, `signal`, `error`, `leftoverProcesses`; `check` also its stderr). |
| `tree` | The tree's problems, and a committed config's (`config`). |
| `homeReset` | Present only when the repo's HOME was not empty before a step: per step, the top-level entries the runner removed. |
| `screen` | The screen's findings and the files it read. |
| `execConfig` | Only when dna ran with `--no-exec-config` because of the screen (#604): `{ enabled: false, flag, phases, reason }`. |
| `check` | The `dna check --json` document. |
| `coverage` | Lint's `examined` and `skipped` counts, from the document. |
| `identity` | `.dna/identity.yaml` after `dna start`. |
| `usage` | The learned engine's usage totals after `check` (`styleBearingFiles`, `uses`, and the number of `entries` of `.dna/usage.json`); absent when there is no such file (the old engine writes none). |
| `sweep` | In a sweep set only: the set (`name`, `learn`, `nearMatch`, `dna`), and `notRun` or `error` when its check did not run. |
| `start`, `doctor` | Their stdout and stderr. On the learned engine `doctor.unusedTokens` is doctor's `unused-tokens` check from a second run, `dna doctor --json` (#590): `{ status, total, unused }` with every token it lists (the text line names at most 8), `null` when doctor has no such line, `{ error }` when that run printed no JSON or did not finish; its time is `timing.doctorJsonMs`. The old engine runs no such step. |
| `timing` | Milliseconds per step and in total. |

`--compare` prints, per repo: a status change, each step's exit-code change, a new or gone crash, an identity change (lines added and removed), a coverage change, a change in what dna could read or run (#606: the check document's `typescript` version and origin, each step's status and reason, `rulesNotRun`, `skipped` by reason, `unreadStyling` and `unreadClassExpressions` counts, `tokenModes` and the `vendored` counts, each printed as `check.<field>: a → b`), the finding count of each rule that changed, and the new and dropped findings, keyed by file, rule and value (the first 20 of each). Then, per category, the repos that changed and the net change per rule, and a total. Timing, and the text of `start` and `doctor`, are not compared.

## Private projects: `corpus.local.json`

`test/corpus/corpus.local.json` is git-ignored. When it exists, its entries are merged into the run (unless `--corpus` is given). It has the same shape as `corpus.json`, and an entry may name a local directory with `path` instead of `url` and `sha`. A `path` is absolute, `~/…`, or relative to the file. dna runs on a copy of that directory in the cache, never on the original.

```json
{
  "repos": [
    { "slug": "my-app", "path": "~/code/my-app", "subdir": "web", "category": "private" },
    { "slug": "docs-site", "path": "../../../../docs-site", "category": "private" },
    { "slug": "some-org__some-repo", "url": "https://github.com/some-org/some-repo", "sha": "0123456789abcdef0123456789abcdef01234567", "subdir": ".", "category": "private" }
  ]
}
```

Keys: `slug` (letters, digits, `.`, `_`, `-`; unique), `url` + `sha`, or `path`; `subdir` (default `.`, inside the repo), `category` (default `local` for a `path`), `stack` (free text), `slice`, `cssInJs`, `dropDependencies` (`[{ name, why }]`, #604). Any other key is an error, and so is a repo listed twice (same url or path, and subdir).

## The scorecard: `--score`

`npm run corpus -- --score <label>` reads `<cache>/snapshots/<label>/`, scores it against the committed data below, prints the scorecard per category and in total, and writes `score.json` there (`--compare` ignores that file). It never runs dna and never touches a repo. Exit 0, or 1 when the set, the labels file or a label is not valid.

| File | Holds |
| --- | --- |
| `labels.json` | 1,012 findings of the 0.2.30 public-corpus test, graded: `{ slug, file, line, rule, valueKey, verdict, reason, source }`. `verdict` is `real_drift`, `false_positive`, `intentional`, `out_of_scope` or `unclear`; `source` is `ai`, `reviewer` or `founder` (see *Label sources*). `repos` maps each slug to its category. Optional: `unplaceable` (a reason string), `kind: "value-skip"`, `confirmation` ([Confirmed grading](#confirmed-grading-605)). 1,012 AI labels, plus 54 reviewer labels graded under issue #517, plus 76 AI labels (`origin: "570-side-effect"`, PROVISIONAL) graded under #569 for the errors #570 added (below), plus 21 AI labels (`origin: "591-new-finding"`, PROVISIONAL) graded under #591 for the resend__react-email findings #588 moved to `unusual-value` that no label covered. Plus 44 AI labels (`origin: "598-new-finding"`, PROVISIONAL) graded under #598 for the learned-engine `off-system-near-miss` findings #598 added (Tailwind 4 quarter steps and arbitrary px no longer declared) that no label covered. Plus 434 AI labels (`origin: "599-new-finding"`, PROVISIONAL, each keyed by its value, under the old rule that reports the same value there when there is one, so both engines are graded alike) graded under #599 for the learned-engine findings #599 added (SCSS/Less variables read as declared values: BookStack and django) that no label covered. |
| `misses.json` | 1,428 misses from the test's independent sweep: `{ slug, file, line, real_miss, value, reason }` (537 real). `value` is the flagged class or token when it is one short token, else `null`. The sweep's source text is not kept. |
| `replay.json` | Per-repo aggregates of the 0.2.30 history replay (12 repos), kept as history: what happened to the findings at t0, and the 30 PRs replayed (`prs_replayed`, `prs_with_errors`, `prs_with_warnings_only`) with `sample`: of the blocked PRs a grader judged, how many were `justified`, `partly` or `false`. Its `t0_sha` is also where `--replay` starts. |
| `replay-labels.json` | The grades of the blocks of `--replay` runs (#553), per blocking finding: `{ slug, commit, file, line, value, verdict, reason, grader }`, and optionally `confirmation` ([Confirmed grading](#confirmed-grading-605)) ([PR replay](#pr-replay-553)). 230 entries whose reason starts `PROVISIONAL (#604)` (grader `ai`) grade the blocks of `documenso__documenso` and `formbricks__formbricks`, replayed for the first time under #604: 15 read against the commit, 215 given the verdict earlier ai grades gave the same value (183) or a value of the same shape (32); each reason says which. |
| `label-conflicts.json` | Not scored: labels where the test graded one finding twice with two verdicts (the `dubinc__dub.link` copy, renamed). The scorecard prints how many are listed. The Reviewer grades each of the 4 in `labels.json` (a `reviewer` entry with `origin: "dub-conflict"`). |
| `canaries/` | The canary projects, `canaries/canaries.json` (what each plants and expects) and `canaries/corpus.json` (the runner list). |

**What it prints, per category and in total.** *recall*: the `real_drift` labels still reported, over all `real_drift` labels. *fp-gone*: the `false_positive` labels no longer reported, over all `false_positive` labels. *strict* and *lenient* precision, the test's definitions, over the labels still reported: strict = `real_drift / (real_drift + intentional + false_positive)`, lenient = `(real_drift + intentional)` over the same; `out_of_scope` and `unclear` are in neither (`score.json` also has `precisionStrictAll`, which counts them). Then: how many real misses of the independent sweep are now reported; *silent passes*; the canaries; the replay's false-block share; the count of unmatched labels. Findings that no label covers cannot be graded, so they are not in the precision; their count is printed.

**Matching.** A label is *matched* when the snapshot (`check.findings`) holds a finding of the same rule in the same file whose line is within ±3 of the label's. A finding matches at most one label (several labels on one line need several findings); candidate pairs are taken nearest line first, then earlier label, then earlier finding, so the result is deterministic. `valueKey`: the issue keys a label on `{ slug, file, line, rule, valueKey }`, but the graders recorded no value. So `valueKey` is `null` in `labels.json` except for `ghost-tokens`, where it is the first custom-property name the reason mentions (`--color-chart-1`; "Verified: --primary-glow is declared…"; 98 of 147; derived from the text, no verdict touched): such a label also matches a finding with no file or line, by rule and token alone, as `ghost-tokens` findings have none. A label with `valueKey: null` matches on rule, file and line. **The learned engine (#540).** Its one verdict raises `off-system-near-miss` and `unusual-value` for the values the old engine's value rules judged, so a label of `off-grid-spacing`, `prefer-scale-step`, `arbitrary-values`, `color-family-allowlist`, `font-family-allowlist`, `builtin-type-size` or `prefer-token-class` (a value the identity held only as observed usage, which declares nothing on the learned engine) also matches a finding of either verdict rule, by the same file, line and `valueKey` test, when the finding's `kind` is one that old rule judged (spacing; spacing, font size or radius for `arbitrary-values`; colour; font family; font size; any of spacing, font size, radius and colour for `prefer-token-class`); a finding of the label's own rule is taken first. The old engine raises neither verdict rule, so its scores do not change. `ghost-tokens` labels match nothing on the learned engine (the rule moved to `dna doctor`). **Doctor coverage (#590).** A `real_drift` `ghost-tokens` label that check does not report is *covered by doctor* when the snapshot's `doctor.unusedTokens.unused` holds exactly its `valueKey` (no prefix or substring match; a label with no `valueKey`, or a snapshot with no list, is never covered). It stays unmatched (listed with `coveredBy: "doctor unused-tokens"`) and the check-only recall is unchanged; the count is `doctorCovered` and the recall counting it `recallWithDoctor`, printed on their own line (and in the slice recall gate, which reads this doctor-covered recall since #591, founder 2026-11-13, with the check-only recall printed beside it). A founder label may carry a `valueKey` (the value up to dna's ` → advice`, lower-cased); a finding only matches a label with one when its value normalises to it. The misses use the value the same way: a finding in the same file within ±3 lines that holds `value` (case-insensitive) in its value, message or snippet.

**Unmatched.** A label with no finding is `unmatched`, counted and listed in `score.json` (`unmatched`, with `cause`), never dropped:
- `not-reported`: the repo was scored and no finding matches. For a `false_positive` that is a removal; for a `real_drift` it is a lost catch.
- `repo-not-run`, `repo-<status>` (`repo-install-failed`, …), `repo-no-check-output`: the repo has no usable snapshot, so its labels are not in any ratio. One labelled repo, `midday-ai__midday`, is not in the pinned `corpus.json`: the test had no saved run output for it, so it is never run and its labels always show `repo-not-run`. A run with `--only` or `--category` scores only the repos it ran.
- `unlocatable`: a label with no `valueKey` that has no line, or whose rule's findings have no place (`ghost-tokens`: dna reports them with `file` and `line` null, `UNPLACED_RULES` in `score.mjs`). 49 `ghost-tokens` labels are such: nothing can match them. They are listed, not scored. A founder label with a `valueKey` replaces one.

**Silent passes.** A scored repo whose lint step examined 0 files, named no skipped or unread file, and found nothing, plus every canary that is `silent`. ADR-0006 wants 0.

**Canaries.** `canaries/canary-<construct>/` is one small project each, with the same palette in `src/base.css` and one planted value in one file: a CSS declaration, a class (`bg-fuchsia-500`), an arbitrary class, a style object, a template literal, a styled-components template, a JSX colour prop, MUI `sx`, a Chakra prop, a `.vue` template and a `.vue` style, `.svelte`, `.astro`, `.liquid`, `.erb` and `.html`. Each has a committed `.dna/identity.yaml` and `ds-lint.config.json` made from the palette alone, so `dna start --yes` keeps them and the planted value is not adopted into the identity (git ignores `.dna/`; `.gitignore` re-includes the canaries'). Run them like any local-path entries; each is copied:

```sh
npm run corpus -- --corpus test/corpus/canaries/corpus.json --label canaries
npm run corpus -- --score canaries                      # canaries only, when the label holds nothing else
npm run corpus -- --score 0.2.31-1a2b3c4 --canary-label canaries
```

`canaries.json` gives each an expected outcome, `caught` (dna must report the value in that file) or `named-unread` (dna cannot read the file type yet and must say so). The scorer reports `caught` (a finding in the file holds the value), `named-unread` (the file is in lint's `skipped` or `unread` list) or `silent` (neither). `caught` meets either expectation; `named-unread` meets only `named-unread`; `silent` meets none. The expectations are what a colour checker should do, not a record of what it does: with the 0.2.30 dna, five are caught, seven named-unread and four silent (template-literal, styled-components, jsx-colour-prop, chakra-prop), and those four are listed as failing. The canaries are independent of the labels.

**Label sources.** Priority is `founder` > `reviewer` > `ai`. A label of a higher source replaces the one lower-source label it is about, so a founder label beats a reviewer label, which beats an AI label. The scorecard prints how many labels of each source it used, and how many reviewer or founder labels replaced one or were added. Issue #517 delegated the hand-check of 50 sampled findings and the 4 dub conflicts to the Reviewer; that is the only thing the `reviewer` source covers.

**Reviewer labels, and ungraded ones.** `labels.json` ends with 54 entries `{ slug, file, line, rule, valueKey, verdict, reason, source: "reviewer", origin, aiVerdict }`: 50 with `origin: "hand-check"` (the founder's hand-check sample) and 4 with `origin: "dub-conflict"` (the `label-conflicts.json` findings). The Reviewer filled in only `verdict` and `reason` on each, from the code at the pinned sha and the rubric below, and left every other key alone (`aiVerdict` is the AI grade of the finding, kept for reference; the dub-conflict entries have none, as the two AI grades disagree). A label with `verdict: null` is *ungraded*: the scorer skips it, it replaces no AI label, it is in no ratio, and the scorecard counts it on its own line (`ungraded reviewer labels`). Once graded, the entry replaces the AI label with the same slug, file and rule, line within ±3 and a compatible `valueKey`. `verdict: null` is valid only for a `reviewer` label.

**Unplaceable labels.** A label with an `unplaceable` reason string points at a value a real checkout does not contain: the 0.2.30 test injected it (7 labels in `mdn__beginner-html-site-styled`, line 42 of `styles/style.css`; 3 synthetic probe files `src/zz/probe.*` in `t3-oss__create-t3-turbo`). No run of the corpus can report it, so it is not lost recall: it is out of every ratio, out of `unmatched`, and listed in `score.json` under `unplaceable` and counted on the scorecard. A `value-skip` label (`kind: "value-skip"`) is a construct dna skips by design, not a finding (`font-primary-unread`, 1 label): counted and listed apart in the same way (`valueSkips`). The `--base0` `valueKey` of the `remix-run__remix-website` `ghost-tokens` label came from the pattern `--base0x` in the reason, not from a real token name. At the pinned sha `app/styles/public/md.css` declares `--base00` to `--base0F` (light and dark) and reads none of them; dna reports one `ghost-tokens` finding per token, and the reason's verdict covers every one of the family, so the label now keys on the first, `--base00`.

**Grading rubric.** What the 0.2.30 test showed about what dna should and should not flag. A verdict is one of `real_drift`, `false_positive`, `intentional`, `out_of_scope`, `unclear`; `reason` is one line.
- *Tailwind default palette and scale values are not drift.* `bg-red-500`, `p-4`, `rounded-md`, `text-sm` are Tailwind's own palette and scale; reporting one as off-system is `false_positive`.
- *Values in token definition files are not usage.* A colour or length where a token is declared (`:root { --x: … }`, a theme file's definition) is the definition itself; flagging it is `false_positive`. Judge usages, not declarations.
- *Values inside a theme override are not drift.* A value in a dark-mode, `.dark` or other theme scope that overrides a token is the theme working as intended (`false_positive`, or `intentional` when it is a deliberate local choice).
- *A near-miss of a declared value is drift.* `#3b82f5` beside a declared `#3b82f6`, `13px` beside a 12px step, `rounded-[7px]` beside a 6px radius: `real_drift`, since a token existed to use.
- *A one-off arbitrary value is "suspect", not automatically drift.* `w-[437px]`, a one-time hero gradient, an optical nudge: grade `intentional` when it is plainly deliberate, `unclear` when it could be either, and `real_drift` only when a declared value or token fits it.
- *Third-party or vendored CSS is out of scope.* A vendored or minified library stylesheet, a copied font-awesome file, or a generated file: `out_of_scope`.
- *dna's built-in tables are not the project's system.* An `off-grid-spacing` (the old 4px grid), `builtin-type-size` (the built-in type table) or `color-family-allowlist` finding on an axis where the project declares nothing: `false_positive`, even when the value looks deliberate. Keep `intentional` for a deliberate value off a scale the project does declare.
- *Neutral black or white with alpha is not off-palette.* Black or white at an opacity (`rgba(0,0,0,.4)`, `#ffffff80`, `bg-black/50`) as a scrim, shadow or overlay text: `false_positive` for any colour finding, unless a declared neutral token is a near miss (then `real_drift`).
- *A framework's own variables are not ghost tokens.* A `ghost-tokens` finding on a variable the framework's stylesheet reads (names starting `--ifm-`, `--docusaurus-` or `--mantine-`; Tailwind `@theme` companions such as `--text-sm--line-height`): `false_positive`. Vendored, generated or minified files stay `out_of_scope`.
- *Non-DOM render targets are out of scope.* A value in a Remotion composition, a `next/og` image, an email template or canvas/SVG artwork, which the web design system does not govern: `out_of_scope` (replay: `false`).

The last four rules were added by #631 (founder, 2026-11-15); grades given before keep their verdicts.

**#570 side-effect labels (#569).** #570 (TS theme objects as a declared source) added 52 `off-system-near-miss` errors on `remix-run__remix-website` (its `theme.ts` declares spacing 8/16/24px, the grid moved from 2px to 4px, and values within 2px of a declared step stopped being conventions) and turned 32 warnings into errors on `resend__react-email` (values within ΔE 2 of another template's theme colour, since declared values are project-wide). Of those 84 findings, 8 already had a 0.2.30 label; the other 76 got an AI label each, with the finding's `valueKey` and the old rule that reports the same value on the old engine (`off-grid-spacing` on remix, `prefer-token-class` on react-email), so the label matches on both engines and displaces no other label (checked: the unmatched list of `rv570-old` and `rv570-learned` is unchanged). They follow the rubric and the 0.2.30 labels of the same values: remix 10/14/18/22/26px `real_drift` (2px off a declared theme step), 6px `unclear`, one-offs `intentional`; react-email's brand-copy colours and sizes `intentional`. Provisional until the founder reviews them.

**Founder labels.** Add labels with `source: "founder"` to `labels.json`. A founder label replaces the one lower-source label (AI or reviewer) it is about: same slug, file and rule, line within ±3 (both 0 for a label with no place), `valueKey` equal or missing on either side; the nearest, an equal `valueKey` first, once per AI label. One about no AI label is added. The score uses the founder's verdict. None exist yet. Do not edit an AI label to move a number; a label change needs the founder (the Reviewer's grading of the 54 listed items is the one delegated exception).

**What the committed data gives.** With every locatable label counted as still reported (the 0.2.30 case), strict precision of the AI labels is 0.235, lenient 0.532 (the 49 unlocatable, 10 unplaceable and 1 value-skip labels are in neither; with the 54 reviewer labels in place of the AI labels they replace, 0.229 and 0.529); `test/corpus-scorecard.test.mjs` pins them. Until #621 they were 0.277 and 0.579 (0.271 and 0.577), within 2 points of the test's 0.275 and 0.587; the founder's settlements of the #605 disputes changed those verdicts. The labels are 212 `real_drift`, 413 `false_positive`, 266 `intentional`, 45 `out_of_scope`, 76 `unclear` (before #621: 248, 373, 271, 74, 46). The test's own pooled labels were 248, 372 and 281; the file is a later grading, so the other counts differ. The test's `dubinc__dub.link` and `dubinc__dub` were the same repo (same sha and subdir) under swapped slugs; both are now `dubinc__dub`. Of its labels, 9 that matched another on file, rule, line and verdict were dropped; the 4 whose verdict differs are kept as the `dubinc__dub` one in `labels.json` and the other in `label-conflicts.json`. The replay aggregates give 360 commits, 41 blocked (11.4%), and of 32 sampled blocks 1 justified, 6 partly, 25 false: 78.1% false blocks. The per-repo `sample` counts were read from the graders' notes (a block judged "partly justified", "borderline" or with some real errors is `partly`; one judged noise is `false`); they add up to the report's 1/6/25.

**Limits.** `replay.json` is per-repo aggregates of the 0.2.30 test, not per-commit labels, and stays a fixed record: the per-engine replay is `--replay` with `replay-labels.json` ([PR replay](#pr-replay-553)), scored on its own. The real 0.2.30-versus-new check needs a full corpus run (the release run); until then the arithmetic above is what the tests pin. Matching by rule, file and line can pair a label with a different value on a nearby line, since the labels hold no values. The labels hold grader prose, with short quoted fragments (accepted); one longer quoted source line was replaced by `<code omitted>`. A misses `value` is a single class or token, never a code line. `--labels` and `--canary-label` without `--score` are an error, and a file in a snapshot set that is not a snapshot is named on stderr when skipped.

## `corpus.json`

54 public repos, pinned for the 0.2.30 public-corpus test: `slug`, `url`, `sha`, `subdir`, `category` and `stack`. Re-pin at most once a quarter, so that snapshots stay comparable. Its `practice` section (#607) holds the practice set, read only with `--practice` ([The practice set](#the-practice-set-607)).

Since #585 every entry also has a `slice`, `react-ts` or `other`, and a React repo styled with CSS-in-JS has `cssInJs: true`. Both are optional in the format (a `corpus.local.json` entry without a `slice` is in no slice), and an unknown slice or a `cssInJs` that is not a boolean is refused.

### The React/TS slice (#585)

**Who is in it (31 repos).** Every repo of `tw4-shadcn` (6), `tw3-shadcn` (4), `ai-builder` (5), `tw-product` (5) and `monorepo-ds` (2); the 7 repos of `react-other-styling` (all React); `resend__react-email` from `email-misc`; and, since #604, `shuding__nextra` from `content-static`. Not in it: the other `email-misc` repos (MJML, a Vue site), `other-frameworks` (Vue, Svelte, Angular, Solid, Qwik, Remix 3), the rest of `content-static` and `server-rendered`. `test/corpus-scorecard.test.mjs` pins the list.

**React sites outside those categories (#604).** They are cut by the held-out rule's checks (ADR-0006, step 4: a React app package with `react`, `react-dom` and a framework, at least 20 `.tsx` files under the subdir, styling present), so the corpus slice and the held-out set are cut alike. `shuding__nextra` (`docs`: Next.js, React 19, 21 `.tsx` files, Tailwind 4, a TypeScript repo) passes and is in. `gatsbyjs__gatsby-starter-blog` does not (1 `.tsx` file and 10 `.js`; GitHub reads it as a JavaScript repo) and stays `other`. `pnpm__pnpm.io` (Docusaurus) was not part of #604's list and is not re-cut here; it stays `other`.

**CSS-in-JS (`cssInJs: true`, 7 repos):** MUI with Emotion (`codedthemes__berry-free-react-admin-template`), Chakra (`agustinusnathaniel__nextarter-chakra`), Mantine (`diced__zipline`), styled-components (`styled-components__styled-components-website`), vanilla-extract (`seek-oss__braid-design-system`), Panda (`chakra-ui__park-ui`) and Linaria (`twentyhq__twenty`). They are in the slice. Their CSS-in-JS styling is reported as not read yet, never judged (founder, 2026-11-12). CSS Modules (`umami-software__umami`) is not CSS-in-JS.

**The slice scorecard.**

```sh
npm run corpus -- --score rv570-old,rv570-learned,m4b-old-replay,m4b-learned-replay --slice react-ts
```

It prints one column per engine (the engine each set's snapshots record), one row per gate, and PASS or MISS in each cell, with the n and the repo count behind it. A gate it cannot measure is a MISS. Each engine's line and the rows under the gate table give the coverage, as n of the slice (repos scored `ok`, repos dna ran on, repos replayed): a PASS speaks only for those repos, never for the whole slice. The gates are in ADR-0006, "React/TS slice and held-out protocol":

| Row | What it counts | PASS when |
| --- | --- | --- |
| crashes, silent passes | Crashes: a dna step that crashed or timed out, in any slice snapshot (normal or replay). Silent passes and "unread unnamed", over the slice repos dna ran on (whatever the install did), below. | all three are 0 |
| recall | `real_drift` labels still reported, over the slice repos that ran `ok`, counting a `ghost-tokens` label doctor's `unused-tokens` names by its exact token (#590; founder, 2026-11-13). The check-only recall is printed beside it, marked "check only". | ≥ 0.95 (with doctor coverage) |
| lenient precision | (`real_drift` + `intentional`) / (`real_drift` + `intentional` + `false_positive`), over the labels still reported in those repos; strict is printed beside it | ≥ 0.90 |
| replay false blocks | false / graded blocked commits of the slice repos in the replay set, with the 95% Wilson interval | upper bound < 20%, on at least 30 graded blocked commits from at least 5 repos, and no ungraded block |
| grades | the labels recall and precision use, and the replay labels of the blocked commits, per source (ai / reviewer / founder) | no `ai` grade |

**Silent pass, in the slice.** A slice repo dna ran on (its snapshot has a `check` document) is a *silent pass* when dna reported no finding and named nothing unread (lint's `unread` list is empty), and either lint examined no file and named none it skipped (the corpus-wide definition above), or the repo is `cssInJs`: its styling is something dna does not read yet, so a clean pass says nothing about it. A `cssInJs` repo where dna did report findings but named nothing unread is counted as *unread unnamed*. Until dna names unread CSS-in-JS (#587), every `cssInJs` repo dna runs on is one or the other: the scorecard detects them from the `cssInJs` mark, not from dna's output.

**The readiness bar (#591; founder, 2026-11-13).** Printed under the gate table, PASS or MISS per engine with its n, and a last `bar: all` row. The held-out 100-repo test (ADR-0006) is not run until every row passes on the corpus slice and on a separate practice set (0.2.38).

| Row | PASS when |
| --- | --- |
| repos scored | ≥ 80% of the slice repos ran `ok` |
| crashes, silent passes | 0 crashes, silent passes and unread unnamed (the gate's row) |
| recall (with doctor) | ≥ 0.95, the gate's reading |
| lenient precision | ≥ 0.90 |
| replay false blocks | Wilson upper bound < 15%, on at least 30 graded blocked commits from at least 5 repos, no ungraded block |
| AI-drift benchmark | blocks most agent-written drift. Not in the corpus: always printed as not measurable (a MISS) here |
| grades confirmed (#605) | every label of a slice repo and every replay grade the engine's replay set uses is confirmed ([Confirmed grading](#confirmed-grading-605)); prints confirmed/total and the disputed count. Not measurable (a MISS) without a replay set |

Recall and precision are summed per repo, so each count says how many repos it rests on. The slice scorecard writes no `score.json`: a set's `score.json` stays the full scorecard's.

### Confirmed grading (#605)

Founder decisions (2026-11-12, 2026-11-14): every grade the slice relies on is given by **two independent graders**, blind to each other and to the existing verdict; the founder settles their disagreements; a third grader re-grades a 10% sample of the agreed ones, drawn with a recorded seed. Agents never settle a disagreement.

**What must be confirmed** (the readiness row "grades confirmed", `score.mjs` `sliceLabelTargets` and `replayGradesUsed`): every label of a slice repo that the scorecard uses (a higher-source label in place of the one it replaces, in any slice repo, whether it ran `ok` or not), and every replay grade of a blocking finding of a blocked commit of a slice repo in the engine's replay set. So the row is per engine: the old engine's replay set uses about 6,600 grades, the learned one's about 230. A `reviewer` label is one grader's grade and still needs the two; a `founder` label or replay grade is confirmed as it is.

**The `confirmation` field.** Optional on every `labels.json` label and `replay-labels.json` grade (an entry without one is unconfirmed; every reader and the scorecard accept both):

```json
{ "status": "confirmed", "a": { "verdict": "real_drift", "reason": "…" }, "b": { "verdict": "real_drift", "reason": "…" },
  "agreed": "…", "adoptedFrom": "…", "audit": { "verdict": "…", "reason": "…", "seed": "605-1" }, "note": "…" }
```

- `confirmed`: A and B gave the same verdict, and it is the entry's `verdict`. If the verdict is later changed by hand, the entry is no longer confirmed until the next merge.
- `disputed`: A and B differ, or agree on another verdict than the entry's (then `agreed` holds theirs). The verdict is **never flipped silently**: `grade-merge.mjs --adopt <id>` changes it deliberately and keeps the old one in `adoptedFrom`.
- `founder`: the founder settled it; the entry's `verdict` is the founder's (`a` and `b` stay as a record; `adoptedFrom` holds the old verdict when it changed; `note` says which decision). Written by `grade-merge.mjs --settle`.
- `audit`: the third grader's verdict and the seed; it never changes the status. Verdicts are of the entry's kind (labels: `real_drift` … `unclear`; replay: `justified`, `partly`, `false`).

**Packets** (`grade-packets.mjs`): blind JSONL items, one file per batch of 60-80, one kind per batch, grouped by repo, plus `manifest.json` (counts, batches, and every item whose source could not be read). An item has an `id` (from the label's key, or the replay grade's), `kind`, the place (`slug`, `repo`, pinned `sha` or replay `commit` and `parent`, `subdir`, `file`, `line`), `rule` or `rules`, `value` (a label with no `valueKey` gets `flagged`: the values the named normal sets report there, without dna's advice), a ±8-line `snippet` read with git at that commit, the commit's diff `hunk` for a replay item (a hunk over 80 lines is cut to 79 lines centred on the flagged line, its header kept and the lines left out counted; #607 review: before, its first 80 lines, which could leave the line out), and the `criteria` of its kind (the rubric above; replay-labels.json `criteria`). No verdict, reason, source, grader or origin. Labels sharing one key (several findings of one rule on one line) are one item with `places: n`. The sources come from bare blobless clones under `<cache>/grade-src` (https only, no hooks, no checkout; a path inside a submodule is read from the submodule's commit); `--no-fetch` never uses the network. The packets must go outside the repository and are never committed.

```sh
# grading packets: the slice labels, the 598-new-finding labels, and the grades the learned replay set uses
node test/corpus/grade-packets.mjs --out <dir> --replay-sets <learned-replay-set> --normal-sets <old-set>,<learned-set>
# the 10% audit, once A and B are merged: deterministic for a seed
node test/corpus/grade-packets.mjs --out <dir> --replay-sets <learned-replay-set> --sample 10 --seed <n>
```

A grader answers each item with one line `{ "id": "…", "verdict": "…", "reason": "one line" }`.

**Merge** (`grade-merge.mjs`): refuses (exit 1, nothing written) an unknown id, a verdict not of the id's kind, an id graded twice in one file, any other key, and a reason that is not one line of 1-300 characters. It writes `confirmation` into both files (each in its own format), and prints the agreement rate (overall and per kind), the founder table (file:line, the current verdict, both verdicts and reasons, an empty recommendation column) for disagreements and for agreement on another verdict, and with `--c` the audit's disagreement rate. `--dry-run` writes nothing; `--report <file>` saves the Markdown.

**Settle** (`--settle <file>`, #621): the founder's decisions. JSONL, one `{ "id": "…", "verdict": "…", "note": "one line" }` per line. Every entry of the id becomes `founder`: its verdict is set (any verdict of its kind, also one neither grader gave), A and B are kept, the old verdict goes to `adoptedFrom` when it changes (and the reason becomes the reason of the grader who gave the new verdict, prefixed `Settled by the founder:`), and `note` is stored. Refused (exit 1, nothing written): an unknown id, a verdict not of its kind, an id twice, another key, a note that is not one line of 1-300 characters, an id A and B did not both grade, a superseded id, an id also given to `--adopt`, and an entry the founder already holds with another verdict. Settling again with the same verdict changes nothing. The report lists the settled ids instead of putting them in the founder tables. Agents never write a settlement file of their own: it holds the founder's decision.

```sh
node test/corpus/grade-merge.mjs --a A.jsonl --b B.jsonl --report merge.md
node test/corpus/grade-merge.mjs --a A.jsonl --b B.jsonl --c C.jsonl --seed <n> --report audit.md
node test/corpus/grade-merge.mjs --a A.jsonl --b B.jsonl --adopt <id>,<id>      # a deliberate verdict change
node test/corpus/grade-merge.mjs --a A.jsonl --b B.jsonl --settle S.jsonl       # the founder's verdicts
```

An id stands for the labels of its key that the scorecard uses: a lower-source label a higher one replaces (an `ai` label under a `reviewer` one) gets no `confirmation`, so the packets, the audit sample and the merge count the same entries.

**The #605 pass (2026-11-14).** Two blind model graders, A and B, graded 906 items: 705 label items and 201 replay items (the 27 founder replay grades need none). They agreed on 769 of 906 (84.9%): labels 584 of 705 (82.8%), replay 185 of 201 (92.0%). Written: 544 entries `confirmed`, 380 `disputed`. Of the disputed, 138 entries (137 items) are disagreements, and 242 entries (236 items) are agreement on another verdict; none was adopted. The audit used seed `605` (`--sample 10`): grader C re-graded 54 confirmed items (45 label, 9 replay) and differs from A=B on 5 (9.3%; labels 11.1%, replay 0%). On the React/TS slice (`rv606r-learned` + `rv599r-learned-replay`), the learned engine has 568 of 923 grades confirmed (labels 457/695, replay 111/228) and 355 disputed, so the "grades confirmed" row is a MISS until the founder settles them.

**The #621 settlement (2026-11-14).** The founder accepted the Lead's recommendation for every disputed item: the A=B verdict for the 236 agreed-other items, and for the 137 disagreements the 2-of-3 majority of the current verdict, A and B (`unclear` for a label, `partly` for a replay grade, where all three differ: 30 labels). Applied with `--settle`, note `founder accepted Lead rec 2026-11-14 (#621)`: 381 entries of 373 ids are `founder` now, 272 with a changed verdict. No entry is disputed. The 5 audit disagreements (C ≠ A=B) were not part of the decision and stay `confirmed`. React/TS slice, learned engine: 923 of 923 grades confirmed (labels 695/695, replay 228/228), the row PASSES; recall with doctor 0.932 → 0.936 (73/78), lenient precision 0.899 → 0.856 (n=222), replay false blocks 6/51 → 11/51 (Wilson upper 23.4% → 34.6%). Old engine: 859 of 7,311 confirmed (its replay set uses about 6,600 grades nobody graded twice). Other slice: 28 of 1,069 (learned), 0 disputed.

### The practice set (#607)

Founder decision (2026-11-13): the held-out 100-repo test is not run until the readiness bar passes on the corpus slice **and** on a practice set of about 40 more public React/TS repos, drawn by the same rule as the held-out set with a different seed and disjoint from both. Unlike the held-out set, it may be tuned against freely.

**Where it is.** `corpus.json`'s `practice` section: `repos` (40 entries in the corpus format, `category: "practice"`, `slice: "react-ts"`, `cssInJs` by the held-out rule's list), `refused` (the accepted candidates the runner refused, with its status and reason), `replay` (the t0 rule and the pinned t0s) and `draw` (the record below). The corpus runner and scorer read `repos` only, so every corpus result is unchanged; `--practice` reads the practice section instead.

**The draw** (`draw.mjs`, ADR-0006 "Held-out protocol" steps 1 to 5, seed `dna-practice-607-1`, day 2026-11-14):

```sh
node test/corpus/draw.mjs pool  --day 2026-11-14 --out <dir>                                    # step 1
node test/corpus/draw.mjs check --pool <dir>/pool.json --seed dna-practice-607-1 --accept 60 --out <dir>   # steps 2-4 (60: spares for refused repos)
```

1. *The pool*: GitHub search with the protocol's query, one `created:` window per calendar year from 2008, each window split in halves until it has at most 1,000 results, de-duplicated by id. GitHub keeps one `created:` qualifier per query, so the window is clipped to D − 180 days instead of adding a second one. Pages are read `sort=stars&order=desc`. The pool list stays local and is not committed; `draw` records its size and the sha256 of its sorted `full_name` list (`poolHash`). The practice draw's pool is kept at `~/.cache/dna-corpus/draws/dna-practice-607-1/pool.json` (`practice.draw.poolFile`; its names hash to `poolHash`, checked when it was copied there). It is the only record that no lower-keyed candidate was skipped and what the exclusion counts are checked against, so keep it.
2. *Exclusions*: the protocol's API fields, licences and name pattern, and every repo `drawExclusions` returns: `corpus.json`'s repos, its practice section (drawn and refused), `corpus.local.json` and `heldout.json` (none exists yet).
3. *The order*: `sha256(seed + "\n" + full_name.toLowerCase())`, ascending.
4. *The checks*, read from the git tree and the `package.json` files at the default branch's head (GitHub's REST API, nothing cloned): the app package, at least 20 `.tsx` files, styling present, `cssInJs`. A tree GitHub truncates is rejected (`tree-truncated`). Every candidate examined is listed in `draw.examined` with its key, outcome, sha and subdir.
5. *Accept until 40 run*: the accepted candidates, in order, are run by the unchanged runner; one it refuses (`skipped-unsafe`, `clone-failed`) is listed in `refused` with its reason and replaced by the next.

**Disjointness.** From the corpus: step 2 excludes every corpus repo, and `test/corpus-practice.test.mjs` checks that no practice repo is a corpus repo. From the held-out set: the held-out rule (step 2) excludes every repo of `corpus.json`, and the practice section is part of `corpus.json`, so `drawExclusions` (which the held-out draw is to use) holds every practice repo; the test checks it, and checks that a held-out-seed draw on a fixture pool takes none of a practice draw's repos. The held-out set is not drawn yet; nothing about it is known or used here.

**Reproducing it.** The test checks, from the committed record alone, that each examined candidate's key is `sha256(seed \n name)`, that they were examined in ascending key order, that the accepted ones are exactly the practice repos and the refused ones, and that each repo is pinned at the sha and subdir its check read. With the kept `pool.json` (`draw.mjs check --pool ~/.cache/dna-corpus/draws/dna-practice-607-1/pool.json …`; a file whose names do not hash to `poolHash` is refused), `draw.mjs check` gives the same list. The test also pins a sha256 of the sorted practice and refused names, so editing or moving the list fails it.

**Runs.**

```sh
npm run corpus -- --practice --label pr607-old --jobs 2
npm run corpus -- --practice --label pr607-learned --engine learned --jobs 2
npm run corpus -- --practice --replay --replay-select style --replay-commits 100 --engine learned --label pr607-learned-replay --jobs 2
npm run corpus -- --practice --replay --replay-select style --replay-commits 100 --label pr607-old-replay --jobs 2
npm run corpus -- --score pr607-old,pr607-learned,pr607-old-replay,pr607-learned-replay --slice react-ts --practice
```

The replay t0 is the held-out protocol's (step 7): the newest first-parent commit of the pinned history before D − 180 days (`practice.replay.t0Before`, `2026-05-18T00:00:00Z`). A t0 written `before:<time>` is resolved by the runner in the clone (`git rev-list --first-parent -1 --before=<time> <pinned sha>`); the t0s the first replay resolved are pinned in `practice.replay.repos`.

**Grades** (`practice-labels.json`, `practice-replay-labels.json`). The practice set has no earlier grades, so its labels come from step 7's sample:
- *labels*: per repo that ran `ok`, the first 10 findings of each engine by `sha256(seed \n slug \n file \n line \n rule \n value)`; a place and value both engines report is one label, keyed by its value, with the old engine's value rule when the old engine reports it (such a label also matches the learned verdict finding there);
- *replay*: every blocking finding of every blocked commit of the learned replay set (at most 300 blocked commits, by `sha256(seed \n slug \n commit)`).

```sh
node test/corpus/draw.mjs stubs --seed dna-practice-607-1 --normal-sets pr607-old,pr607-learned     # practice-labels.json
node test/corpus/draw.mjs stubs --seed dna-practice-607-1 --replay-sets pr607-learned-replay          # practice-replay-labels.json (labels untouched)
node test/corpus/grade-packets.mjs --practice --out <dir> --replay-sets pr607-learned-replay --normal-sets pr607-old,pr607-learned
# two blind graders, A and B, grade the packets
node test/corpus/draw.mjs provisional --a A.jsonl
node test/corpus/grade-merge.mjs --a A.jsonl --b B.jsonl --labels test/corpus/practice-labels.json --replay-labels test/corpus/practice-replay-labels.json --report merge.md
```

`stubs` writes each entry with a placeholder verdict and a `PENDING` reason (`source`/`grader` `ai`, labels `origin: "607-practice"`). `provisional` gives each pending entry grader A's verdict, its reason prefixed `PROVISIONAL (#607, grader A):`. The merge then marks it `confirmed` when B agrees and `disputed` when B does not; the founder settles the disputes (`--settle`). So there is no third "existing" verdict here: A's grade is the provisional one, and only A and B together confirm it.

**Result (2026-11-14/15, dna 0.2.37 code of this branch, which changes no dna source; `pr607-old`, `pr607-learned`, `pr607-old-replay`, `pr607-learned-replay`, `--jobs 3`/`4`, bun 1.4.4).**
- **The draw.** Pool 32,161 repos in 52 windows (every window read in full, none `incomplete_results`), sha256 `2a54b949…`. After exclusions 23,574 candidates (licence 6,694, size 783, template 737, name 345, corpus 28). The first 170 in the seed's order were examined: 113 have no app package, 16 too few `.tsx` files, 1 no styling, 40 accepted. All 40 reached dna (34 `ok`, 6 `install-failed`), so none was refused or replaced; 6 are `cssInJs`.
- **Replay.** 38 t0s resolved and pinned; 2 repos have no first-parent commit before the t0 time and 2 have no subdir at t0 (`clone-failed`, named). 21 repos replayed at least one commit, 738 commits per engine; the old engine blocked 294, the learned 146.
- **Grades.** 543 label items, 906 replay items (the learned replay's blocks). A and B agree on 1,057 of 1,449 (72.9%; labels 69.2%, replay 75.2%): 1,057 entries `confirmed`, 392 `disputed`, for the founder. The audit (`--sample 10 --seed 607`, grader C) re-graded 107 confirmed items and differs on 21 (19.6%; labels 13.2%, replay 23.2%). The old replay blocks on 4,405 distinct findings in 294 commits; 656 of them are also learned-replay findings and have grades, and 285 of its blocked commits keep at least one ungraded finding (the corpus's old replay is not double-graded either), so its replay row is not measurable.

| Readiness row | Old | Learned |
|---|---|---|
| Repos scored | 34/40 (85%) PASS | 34/40 (85%) PASS |
| Crashes, silent passes | 0 · 0 · 0 (40 repos) PASS | 0 · 0 · 0 (40 repos) PASS |
| Recall with doctor (check only) | 0.865, 90/104, 19 repos (0.865) MISS | 0.942, 98/104, 19 repos (0.913) MISS |
| Lenient precision (strict) | 0.572 (0.244; n=369, 32 repos) MISS | 0.885 (0.321; n=296, 34 repos) MISS |
| Replay false blocks | 4/9 graded, 285 ungraded — not measurable, MISS | 35/146, 24.0%, Wilson 17.8%–31.5%, 12 repos MISS |
| AI-drift benchmark | not measurable MISS | not measurable MISS |
| Grades confirmed | 927/1,199, 272 disputed MISS | 1,057/1,449, 392 disputed MISS |
| **Bar: all** | **MISS** | **MISS** |

**The table above was provisional; the #631 settlement below replaces it.** It rested on grader A's verdict where B disputes it, and A is the lenient grader: of the label disputes, A `intentional` with B `false_positive` happened 62 times, the reverse 4 times. Under B's verdicts the learned engine's lenient precision is 0.701 instead of 0.885 (old 0.453 instead of 0.572), and its replay share 40/146 instead of 35/146. The replay disputes are mostly `justified` vs `partly` (160 of 225); only 65 have a `false` on either side, and only those can move the false-block share. The corpus slice's numbers are unchanged by this work: with `pr607`'s code, the corpus scorecards (`--slice react-ts`, `--slice other`, the full scorecard and `score.json` of `rv617-old` and `rv617-learned`, the replay scorecard, `--compare`) are byte-identical to dev `492cd115`.

**The #631 settlement (2026-11-15).** The founder accepted the Lead's rule. The rubric was sharpened first (the "Grading rubric" above and both replay files' `criteria`). A third blind grader, C, graded under it the disputes that are not `justified` vs `partly` (167 labels, 65 replay) and the audit's 21 disagreements, from packets regenerated with the centred hunk window. Applied with `grade-merge.mjs --settle --labels test/corpus/practice-labels.json --replay-labels test/corpus/practice-replay-labels.json`; every settled entry is `founder` with the note "founder accepted Lead rec 2026-11-15 (#631); A and B graded under the pre-#631 rubric, C under the sharpened one":
- the 1,036 A=B items outside the audit stay `confirmed`;
- the 160 `justified`/`partly` replay disputes: `partly`, by rule (they gate nothing);
- the other 232 disputes: the 2-of-3 majority of A, B and C (190), else `unclear` (label) or `partly` (replay) (42); the Lead overrode 4 LibreTracks `font-size: 10px` majorities (`false`, as a convention, but every use is in one file) to `partly`, the strict rubric reading (#636 review);
- the 21 audit items: the verdict at least 3 of 4 votes give (A, B, the #607 audit grader, C), else `unclear`/`partly`: 10 kept, 11 changed (o8 `fontSize: 10.25` is `partly` by a Lead override to the strict reading: 10.5 is used but never declared, so the vote is 2–2).

413 ids settled, 212 verdicts changed (labels 142, replay 70); the overridden lines carry "; Lead override to the strict rubric reading (#636 review)" in their note. A no-majority verdict's reason now says "neither A nor B gave it" (the earlier grade is A's own here, so "all differ" would be wrong).

| Readiness row | Old | Learned |
|---|---|---|
| Repos scored | 34/40 (85%) PASS | 34/40 (85%) PASS |
| Crashes, silent passes | 0 · 0 · 0 (40 repos) PASS | 0 · 0 · 0 (40 repos) PASS |
| Recall with doctor (check only) | 0.917, 88/96, 18 repos (0.917) MISS | 0.938, 90/96, 18 repos (0.917) MISS |
| Lenient precision (strict) | 0.447 (0.233; n=378, 31 repos) MISS | 0.716 (0.304; n=289, 34 repos) MISS |
| Replay false blocks | 4/9 graded, 285 ungraded — not measurable, MISS | 38/146, 26.0%, Wilson 19.6%–33.7%, 12 repos MISS |
| AI-drift benchmark | not measurable MISS | not measurable MISS |
| Grades confirmed | 1,199/1,199, 0 disputed PASS | 1,449/1,449, 0 disputed PASS |
| **Bar: all** | **MISS** | **MISS** |

The corpus react-ts slice scorecard (`rv623-old`, `rv623-learned`, `rv604-old-replay`, `rv623-learned-replay`) is byte-identical before and after. The founder's earlier grades of email templates stand as exceptions to the render-target rule: the 21 react-email `9e9ee49b` replay grades that are not `false` (among them `newsletter.tsx:184` `rounded-[2px]` `justified`) and 27 founder-settled labels in `labels.json` (24 on email templates, 3 on dub's `next/og` avatar route).

## Sweeps (#541)

`--sweep <file>` calibrates thresholds without paying for a clone and an install per value. The file is

```json
{ "sets": [
  { "name": "control" },
  { "name": "n4m2", "learn": { "conventionMinUses": 4, "conventionMinFiles": 2 } },
  { "name": "len1", "nearMatch": { "lengthPx": 1 } },
  { "name": "variant", "dna": "../other-dna/bin/dna.mjs" }
] }
```

For each repo that reaches the dna steps, after `start`, `check` and `doctor` (the base snapshot, unchanged), the runner runs `check` once more per set: with the set's `learn` and `nearMatch` merged over the `ds-lint.config.json` that `dna start` wrote, and with the set's own `dna` when it names one (a path relative to the file). The config is written without following a link (every part of its path is checked, and the text goes to a new file renamed over it) and put back after the last set. A repo where `start` wrote no config keeps the base check in every set (`sweep.notRun`). Each set is saved as a snapshot set `<label>+<name>`, the base snapshot with that set's check, so `--score` and `--compare` read it like any other; a repo that never reached the sweep (unsafe, not cloned) is the base snapshot in every set. Order effects are checked by a `control` set with no keys: it must compare as no differences with the base set. `name` holds letters, digits and `. _ -`; any other key is refused.

`smallRepoFiles` (*K*) and `smallRepoUses` (*U*) only decide whether a repo has a convention tier at all (its usage totals against them), so a sweep can run the *N*×*M* sets with `"smallRepoFiles": 0, "smallRepoUses": 0` plus one set with no convention tier, and compose any (*N*, *M*, *K*, *U*) offline from the base snapshot's `usage` totals.

## PR replay (#553)

`--replay` measures the M4 gate, *PR-replay false blocks under 20%*, per engine. It runs the repos of `replay.json` (12 since #553, 42 since #569) (filtered by `--only` and `--category` as usual), one engine per run (`--engine`), into a snapshot set whose default label ends in `-replay`.

**Which commits.** The 0.2.30 test recorded only its aggregates, not which 30 PRs it replayed. The runner replays the **30 first-parent commits right after `t0_sha` that change the repo's `subdir`**, on the history of the repo's pinned `corpus.json` sha, oldest first (`git rev-list --first-parent <pinned>`, and for a `subdir` other than `.` only those `git rev-list --first-parent <pinned> -- <subdir>` also lists): a commit that touches only another package of a monorepo is not a change to the project dna checks (in a first pass without this filter, `resend__react-email`'s `apps/demo` saw one change in its 30 commits). Each is checked against its own first parent. Most of these repos squash-merge, so a first-parent commit is one merged PR; a merge commit is replayed as one commit against its first parent, and the commits of its side branch are not replayed on their own. A t0 that is not on that first-parent history is a named failure (`clone-failed`, `replay: t0 … is not on the first-parent history`). Fewer than 30 such commits after t0: all of them, and `commitsAvailable` says how many there were.

### Commit selection (#569)

The #553 pick (the first 30 commits that change the subdir) left 239 of 278 commits with nothing to check, and the learned engine blocked 3: too few to judge the gate (the founder's minimum is 30 graded blocked commits from at least 5 repos). #569 replays more commits, and only commits that touch styling, by a rule fixed before any run and computed from git alone, so neither engine shapes which commits are replayed.

**Which repos.** The 12 repos of #553, with their t0 unchanged, plus every other repo of `corpus.json` whose normal corpus run reaches the dna steps (any status but `skipped-unsafe` or `clone-failed` in the last normal run, `rv570-*`) and that has at least one first-parent commit changing its subdir after its t0: 30 more, marked `"added": "#569"` in `replay.json` (a t0 and nothing else; they have no 0.2.30 aggregates, so the history line leaves them out). A repo that is now unsafe at t0 or at a commit is still refused by the same checks as every other repo; no safety rule changes.

**Which t0, for an added repo.** The newest first-parent commit of the pinned history committed before 2026-01-29 (`git rev-list --first-parent -1 --before=2026-01-29T00:00:00Z <pinned sha>`). That is the t0 date of most #553 repos (2026-01-27/28), so every repo adopts dna at about the same time and is judged on what came after.

**Which commits: `--replay-select style --replay-commits 100`.** Of the first-parent commits after t0 that change the subdir (as before), oldest first, the first 100 that touch styling. A commit touches styling when, inside the subdir:
- it changes a stylesheet or theme file by name, any case: `*.css`, `*.scss`, `*.sass`, `*.less`, `*.styl`, `*.pcss`, `*tailwind.config.*`, `*theme*.*` (`STYLE_FILE_GLOBS`); or
- in a markup or script file (`*.tsx`, `*.jsx`, `*.ts`, `*.js`, `*.mjs`, `*.vue`, `*.svelte`, `*.astro`, `*.html`, `*.erb`, `*.liquid`, `*.mdx`, `*.php`, `*.njk`), it adds or removes a line that matches `STYLE_LINE_RE` (`git diff -G`): a `class`, `className`, `style` or `sx` attribute or key; a call of `cn`, `clsx`, `cva`, `twMerge`, `classnames`, `tw`, `css` or `styled`; or a CSS-in-JS property of padding, margin, gap, colour, background, border, font, radius or shadow.

Both tests are git's own (pathspec globs and `-G`), never dna's, and are run before `dna start`, while git still has the network: a `git diff -G` fetches the blobs it reads, and a failed one stops the repo, named, so a missing blob never reads as "no style line". With `style`, `commitsAvailable` is the number of style commits found (the scan stops at the 100th), `styleTested` how many commits were tested, and `subdirCommitsAvailable` how many commits after t0 change the subdir; `replay.select` records the pick. A repo with fewer style commits replays all of them.

**If the learned engine blocks fewer than 30 commits** at 100 per repo, the number per repo is raised (same rule, same t0s, the next commits in order) and both engines are run again; the repos and t0s do not change.

**What this pick does not do.** It does not look at what either engine reports, at the identity, or at which commits blocked in an earlier run. It favours commits with style changes, which is the population the gate is about; commits that touch no styling cannot block on either engine and only dilute the blocked share, not the false-block share. The regex is a heuristic: a commit it misses is just not replayed, and one it takes for no reason is `nothing-checked`.

**Result (2026-11-07, dna 0.2.35 code of dev `a56d2e6e`, after #575, #576 and #570; #569 changed no dna source; runner of branch commit `99467153`, `m4b-old-replay` and `m4b-learned-replay`, `--jobs 2`).** 42 repos; 35 replayed at least one commit (documenso and formbricks are `skipped-unsafe` at t0; 5 added repos have no style commit after t0), 1,410 commits per engine, 657 (old) and 658 (learned) of them `nothing-checked`.

| Engine | Blocked | Graded J / P / F | False-block share | n (repos) | 95% interval (Wilson) |
|---|---|---|---|---|---|
| old | 332 | 2 / 119 / 211 | **63.6%** | 332 (23) | 58.2%–68.5% |
| learned | 80 | 1 / 65 / 14 | **17.5%** | 80 (14) | 10.7%–27.3% |

**How the new blocks were graded (PROVISIONAL, `grader: "ai"`).** Every blocking finding without a label got one, keyed on repo, commit, file, line and value. A first pass applies written rules, each a grading call made once: a Tailwind default scale step or palette class is `false` (framework default); a value in a vendored shadcn `components/ui` file of a product repo, a vendored or minified library, or a theme/token definition file is `false`; a line that exists unchanged in the parent is `false` (moved); a value the file already used twice or more before the commit is `false` (local convention); an arbitrary value equal to a named Tailwind step is `justified` (the founder's `rounded-[2px]` ruling); remix-website's Tailwind-to-CSS-in-JS conversion commit (`643048b3`) is `false`; remix spacing 2px off a `theme.ts` step (10/14/18/22/26px) is `justified`; any other new raw or arbitrary value is `partly` (a deliberate one-off, as the criteria say). Every learned-engine block was then read by the grader against its diff. The share rests on the `partly` call: graded `false` instead, the ~980 one-off findings would move the learned share to 88.8% (80.0%–94.0%). So the founder's review of the one-off grades decides the gate more than anything else.

**What runs, per repo.** The checkout is made at the pinned sha as in a normal run, then moved to t0 (an abbreviated `t0_sha` is resolved by git and must name one commit). At t0, every step of a normal run up to dna: submodules, the tree, the committed config, the screen, the install, the screen again; then `dna start --yes` (with `--engine`), once. The identity is never refreshed: the project adopted dna at t0. Then, per commit:
1. `git checkout --detach --force <commit>`: tracked files are exactly the commit's (what `dna start` changed in a tracked file, such as `.gitignore`, is put back); the install, `.dna/` and the untracked files `dna start` wrote stay.
2. `git diff --numstat <parent> <commit>`, with no network: it only checks that the blobs are here (see *No network for git after repo code* below); a missing one makes the commit `checkout-failed`, named.
3. The tree again (not entering `node_modules`, which the install made; a committed `node_modules` is found from `git ls-tree` instead), the committed config, and the screen after the install. A commit that fails any of them is `skipped-unsafe` with the reason, and dna never runs on it; the next commit goes on.
4. HOME reset, then `dna check --base=<parent> --json --all-findings` in the sandbox (no network), as the hook or CI would run it on that PR.

**No network for git after repo code.** `dna start` imports the project's configs, code that only the static screen vetted, and dna's sandbox may write the work directory, `.git` included; code that wrote a filter driver or a `commondir` there would be run by the next git command. So before anything from the repo runs, the runner fetches every blob the replay needs (`git diff --numstat` from t0, and from its parent, to each replayed commit; a partial clone fetches both sides of a diff), and from `dna start` on every git command runs under a sandbox profile with no network, as dna's own steps do. Without the OS sandbox (`--no-sandbox`) there is no such line, as for every other step.

Submodules are fetched at t0 only. The ledger (`.dna/log.jsonl`, `decisions.jsonl`, `state.json`) grows over the commits, as in a project that runs dna on every PR.

**What this replay is not (trade-offs).**
- **The identity is made once, at t0, and never refreshed.** That is the M4 question: a project adopts dna at t0 and every later PR is judged against that identity. A project that re-ran `dna start` (or accepted values with `dna allow`) along the way would see fewer blocks, so this is the stricter reading.
- **The install is made once, at t0.** A commit that changes `package.json` or a lockfile is checked against t0's `node_modules`. A repo whose install was refused or failed at t0 (`install-failed`: calcom, elk, papermark, shadcn and astro.build in the first baseline) is replayed without its dependencies, exactly as its normal corpus run is.
- **Untracked files stay.** What `dna start` and the earlier checks wrote (`.dna/`, agent files) stays, and `dna check` in diff mode reads untracked files as changed; none of them is a style file. A repo that commits its own `ds-lint.config.json` would get it back at every checkout (none of the 12 does).
- **A merge commit is one PR**, checked against its first parent (above).

**Per commit**, the snapshot's `replay.commits` holds `sha`, `parent`, `status`, `exit`, the error and warning counts, and for a block each blocking finding's `rule`, `file`, `line`, `kind` and `value` (the text before dna's ` → advice`; never the snippet, so no source line). The statuses: `blocked` (exit 1 with error findings), `warnings-only`, `passed`, `nothing-checked` (a `no-op` document: no changed line dna reads; or exit 2), `no-identity`, `failed` (exit 1 with no error finding, named), `crashed` (another exit, a signal or no JSON; a run failure, as for a normal run), `timeout`, `skipped-unsafe`, `checkout-failed`. `replay.summary` counts them. `--compare` of two replay sets prints, per commit, a status change and the blocking findings that changed; a normal snapshot has no `replay` key, so its comparison is as before.

**Grades: `replay-labels.json`.** One label per blocking finding: `{ slug, commit, file, line, value, verdict, reason, grader }`. The key is repo, commit (40 hex), file, line and value (compared as the scorecard compares values: the text before dna's advice, lower-cased); the rule is not part of it, so one value at one place in one commit is graded once whichever engine or rule blocked on it. `verdict` is `justified`, `partly` or `false`; `reason` is one line of at most 200 characters and never quotes a source line; `grader` is `ai`, `reviewer` or `founder`, and a higher grader's label replaces a lower one's on the same key (two of one grader on one key are an error). The criteria are written in the file (`criteria`):
- **justified**: a real off-system value the commit introduced — new in the commit (not moved, re-indented or touched in passing), with a declared value or token within near-miss distance; without one it is at most `partly`;
- **partly**: off-system and new, but a reasonable maintainer could keep it (a deliberate one-off, a value a token fits only roughly, a value used at the parent commit only 1–2 times or only in one file);
- **false**: noise — a value the commit did not introduce (pre-existing, moved, renamed, re-indented; the flagged line is always an added line, so the removed lines are checked for the same value), a token definition or theme override, a framework default, a convention (at least 3 uses in at least 2 files at the parent commit; uses inside the commit do not count), a non-DOM render target (Remotion, `next/og`, email, canvas/SVG art), or third-party code.

#631 (founder, 2026-11-15) sharpened `justified` (a near miss is required), the convention count, the move check and the render-target rule, in both files' `criteria`; grades given before keep their verdicts.

A blocked commit is **justified** when every blocking finding is, **false** when every one is, **partly** otherwise (the 0.2.30 graders' "partly justified"), and **ungraded** while any of its findings has no label. Ungraded blocks are counted and named on the scorecard (repo, commit, the findings without a label), never guessed, and are in no ratio.

**The grades in the file are PROVISIONAL.** The first grading pass (the old and learned engines of 0.2.33 on the 12 repos) was done by an AI grader (`grader: "ai"`), reading each commit's diff at the replayed sha. Those grades count for the M4 gate only after the founder has reviewed them; a founder label replaces an AI label on the same key.

**The scorecard.** `npm run corpus -- --score <replay label>[,<replay label>…]` prints, per set (one engine), per category and in total: commits, how many dna ran on, blocked, warnings only, nothing checked, not run (unsafe, checkout failed, crashed, timeout), the blocks graded justified / partly / false, the ungraded ones, and the **false-block share = false / graded blocked commits**, with the number of graded blocked commits and of repos it rests on and its 95% Wilson interval; then the label count per grader (with the provisional note when any is `ai`), the ungraded blocks by name, a per-engine total when several sets are named, and the 0.2.30 aggregates of `replay.json` as history. Each set's `score.json` gets the same, with every block and its verdict.

**First baseline (0.2.33, provisional grades).** 10 repos replayed (documenso and formbricks are `skipped-unsafe` at t0 by the screen, as in a normal run), 278 commits each engine (react-email's `apps/demo` has only 9 changing commits after t0, t3's `apps/nextjs` 29). Most commits are `nothing-checked` (no changed line dna reads): 239 of 278, and all 30 in four repos (lobsters, elk, astro.build, nextarter-chakra), so the blocks come from five repos at most.

| Engine | Commits | Blocked | Graded J / P / F | False-block share | n (repos) | 95% interval (Wilson) |
|---|---|---|---|---|---|---|
| old | 278 | 17 | 0 / 3 / 14 | **82.4%** | 17 (5) | 59.0%–93.8% |
| learned | 278 | 7 | 0 / 1 / 6 | **85.7%** | 7 (3) | 48.7%–97.4% |

**Sample size.** These shares rest on 17 and 7 blocked commits, clustered in a few repos (papermark alone gives 7 of the old engine's 17). The interval treats the commits as independent, so the real uncertainty is wider still. What the sample does show: both engines are far above the 20% gate (even the interval's low end). What it does not show: any difference between the engines. The scorecard prints the n, the repo count and the interval beside every share. Recommended before the gate is read as met (a founder decision, not built): a minimum of 30 graded blocked commits from at least 5 repos, reached with more replay repos (Tailwind and CSS projects whose commits touch style files) or more commits per repo.

The false blocks are what §4 of ADR-0006 targets: on the old engine, Tailwind's own half steps (`gap-1.5`) and token definitions; on the learned engine, values the commit did not introduce (an RTL copy of an existing component, a class rewrite, a re-added line), a vendored shadcn component and a template's own `theme.ts` definitions.

**Review of the grades (#553).** The Reviewer re-read the diffs of 12 of the 18 blocked commits (15 of the 24 blocks of the two engines, among them all four `partly` calls and the vendored component); the other old-engine blocks hold only Tailwind half steps, checked as a group (papermark, which has five of them, uses half steps 190 times at t0). Every commit verdict agreed. Three finding labels were replaced by `reviewer` labels: two raw `#E8E8E8` backgrounds in react-email's new `tech` template are a near miss of the template's own `#E8E9E9` token (`justified`, was `partly`), and one shadcn finding kept `false` with the right reason (a pre-existing value on an edited line, not an RTL copy). No commit verdict changed. One call is left for the founder: chatbot's weather-card gradient (`from-sky-400`, `via-purple-900`, `to-slate-900`, new in the commit, families the card had not used before) is graded `false` as Tailwind palette; a stricter reading makes it `partly`.
