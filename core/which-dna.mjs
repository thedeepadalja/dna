/**
 * Issue #723 — every `dna` a developer of this project could run, found without running any of them.
 *
 * Under `npm run`, `npx`, `pnpm run`/`dlx`, `yarn run`/`dlx` and `bun run`/`bunx`, the package
 * manager puts directories on PATH for that one run: each `node_modules/.bin` from the project up
 * to `/`, its own `_npx`/`dlx`/`bunx-…` cache, yarn's `yarn--…`/`xfs-…` shim folder, bun's
 * `bun-node-…`, npm's and pnpm's `node-gyp-bin`. "The `dna` on PATH" was then the project's own
 * `node_modules/.bin/dna`, and doctor compared the local install with itself: a global 0.2.18 (which
 * has the code-execution hole 0.2.43 closed) went unreported under `npm run doctor`, the setup the
 * README recommends.
 *
 * What a developer runs outside such a run is PATH without those entries — a terminal, an editor's
 * task, and the pre-commit hook (git runs it with the user's PATH; the hook runs
 * ./node_modules/.bin/dna first and `dna` on PATH only when there is none). So the other installs
 * are:
 *   - every `dna` in a PATH directory that is not a one-run directory (`isRunnerPathEntry`), in PATH
 *     order; the first is the one a shell resolves;
 *   - the global bin directory a package manager names in the environment, when it is not on PATH:
 *     npm's `npm_config_global_prefix` / `npm_config_prefix` / `NPM_CONFIG_PREFIX` (`<prefix>/bin`,
 *     the prefix itself on Windows), pnpm's `PNPM_HOME`, bun's `BUN_INSTALL` (`<dir>/bin`). These
 *     are read from the environment only, never from a config file of the scanned repository.
 * Each one is named once (by its real path), with its version.
 *
 * Nothing found is ever run. A version is read from the `package.json` of the `@calibrate-ds/dna`
 * package the binary belongs to: the one above its real path (a symlink install: npm, yarn, bun), or
 * the one a text shim names (pnpm's and Windows' shims are scripts, not links) — the shim is read as
 * text, at most `MAX_SHIM_BYTES`, and a path it names is used only when a `package.json` whose
 * `name` is `@calibrate-ds/dna` is there. Every file is read through `readRegularText` (a regular
 * file within a size cap: never a FIFO or a device). A path or version found is the machine's text,
 * not dna's: every one is printed through `escapeName`, and a version is compared only when it is a
 * plain `major.minor.patch` (core/doctor.mjs `compareVersions`).
 * A relative PATH entry (`.`, `bin`) is not a fixed place — a shell resolves it against whatever
 * directory it is in — and is not looked in (as `dnaOnPath`, core/init.mjs).
 */
import fs from 'node:fs'
import path from 'node:path'
import { readRegularText, escapeName, MAX_PACKAGE_JSON } from './safe-read.mjs'

/** The most bytes of a text shim read to find the package it starts. */
export const MAX_SHIM_BYTES = 64 * 1024
const PKG = '@calibrate-ds/dna'

/** One part of a PATH directory that a package manager adds for one run only. */
const RUNNER_PART = (p) => p === 'node_modules' || p === '_npx' || p === 'dlx' || /^dlx-\d+$/.test(p) || p.startsWith('bunx-') || p.startsWith('xfs-') || p.startsWith('yarn--') || p.startsWith('bun-node-') || p === 'node-gyp-bin'
/** #687 / #723 — a PATH directory a package manager adds for one run (npm/pnpm/yarn/bun `run`, npx,
 *  pnpm dlx, yarn dlx, bunx): any `node_modules` directory (each `node_modules/.bin` up to `/`), the
 *  `_npx` / `dlx` / `bunx-…` caches, yarn's `yarn--…` (classic) and `xfs-…` (berry) shim folders,
 *  bun's `bun-node-…`, and the `node-gyp-bin` npm and pnpm add. Gone when git runs the hook. */
export const isRunnerPathEntry = (dir) => String(dir).split(/[\\/]/).some(RUNNER_PART)

/** The `dna` file in `dir` a PATH lookup runs, or null: on POSIX an executable regular file (links
 *  followed); on Windows `dna` with each PATHEXT extension, existence being what the shell checks. */
export function dnaInDir(dir, { platform = process.platform, pathext = '.COM;.EXE;.BAT;.CMD' } = {}) {
  const isWin = platform === 'win32'
  const exts = isWin ? String(pathext || '.COM;.EXE;.BAT;.CMD').split(';').map((e) => e.trim()).filter(Boolean) : ['']
  for (const ext of exts) {
    const candidate = path.join(dir, `dna${ext}`)
    let st
    try { st = fs.statSync(candidate) } catch { continue }
    if (!st.isFile()) continue
    if (isWin) return candidate
    try { fs.accessSync(candidate, fs.constants.X_OK) } catch { continue }
    return candidate
  }
  return null
}

const realOf = (p) => { try { return fs.realpathSync(p) } catch { return null } }
function dnaPackageAt(dir) {
  let pkg
  try { pkg = JSON.parse(readRegularText(path.join(dir, 'package.json'), MAX_PACKAGE_JSON)) } catch { return null }
  return pkg?.name === PKG ? { dir, version: typeof pkg.version === 'string' ? pkg.version : null } : null
}

/** The `@calibrate-ds/dna` package `bin` (a path found on PATH or in a global bin directory) belongs
 *  to, read and never run: `{ version, pkgDir, via }` (`via`: 'link' or 'shim'), or
 *  `{ version: null }` when none can be found (a wrapper script, a version manager's shim). */
export function dnaPackageOf(bin) {
  const real = realOf(bin)
  if (real) {
    // a link install: <pkg>/bin/dna.mjs, or a chain through node_modules/.bin into it
    let dir = path.dirname(real)
    for (let i = 0; i < 4; i++, dir = path.dirname(dir)) {
      const found = dnaPackageAt(dir)
      if (found) return { ...found, via: 'link' }
      if (path.dirname(dir) === dir) break
    }
  }
  // a text shim (pnpm's global bin, npm's and pnpm's Windows .cmd / .ps1): the path it starts
  let text
  try { text = readRegularText(real ?? bin, MAX_SHIM_BYTES) } catch { return { version: null } }
  if (text.includes('\0')) return { version: null } // a binary, not a script
  const base = path.dirname(bin)
  const seen = new Set()
  const re = /([^\s"'`;|&<>()]*node_modules[\\/]@calibrate-ds[\\/]dna)(?=[\\/])/g
  for (let m; (m = re.exec(text));) {
    const raw = m[1]
      .replace(/^(?:\$basedir|\$\{basedir\}|%~dp0|%dp0%|\$PSScriptRoot)[\\/]?/i, `${base}${path.sep}`)
      .replace(/^(?:\$NODE_PATH|%NODE_PATH%)/i, '') // an unknown variable leaves no usable path
    if (!raw || seen.has(raw)) continue
    seen.add(raw)
    const dir = path.isAbsolute(raw) ? raw : path.resolve(base, raw)
    const found = dnaPackageAt(dir)
    if (found) return { ...found, via: 'shim' }
  }
  return { version: null }
}

/** The global bin directories a package manager names in `env` (see the header), each with where
 *  the name came from. Never a config file read; nothing that is not an absolute path. */
export function globalBinDirs(env = process.env, platform = process.platform) {
  const out = []
  const add = (dir, from) => { if (typeof dir === 'string' && dir && path.isAbsolute(dir)) out.push({ dir: path.normalize(dir), from }) }
  const npmBin = (prefix) => (platform === 'win32' ? prefix : path.join(prefix, 'bin'))
  for (const k of ['npm_config_global_prefix', 'npm_config_prefix', 'NPM_CONFIG_PREFIX']) if (env?.[k]) add(npmBin(env[k]), `npm's global prefix (${k})`)
  if (env?.PNPM_HOME) add(env.PNPM_HOME, "pnpm's global bin (PNPM_HOME)")
  if (env?.BUN_INSTALL) add(path.join(env.BUN_INSTALL, 'bin'), "bun's global bin (BUN_INSTALL)")
  return out
}

/**
 * #723 — every `dna` a developer of the project could run outside a package manager's run:
 * `[{ path, real, version, where, first? }]`, each real file once, in the order a shell finds them
 * (PATH without its one-run directories), then the global bin directories `globalBinDirs` names that
 * PATH does not hold. `first: true` marks the one a shell (and the pre-commit hook, when the
 * project has no ./node_modules/.bin/dna) runs. `runnerEntries`: the PATH entries left out, for
 * the report. Reads only; runs nothing.
 */
export function otherDnaInstalls({ env = process.env, platform = process.platform } = {}) {
  const pathext = env?.PATHEXT
  const entries = String(env?.PATH ?? '').split(path.delimiter).map((d) => d.trim()).filter(Boolean)
  const runnerEntries = entries.filter((d) => path.isAbsolute(d) && isRunnerPathEntry(d))
  const shellDirs = entries.filter((d) => path.isAbsolute(d) && !isRunnerPathEntry(d))
  const seen = new Set(), seenDirs = new Set()
  const installs = []
  const take = (dir, where) => {
    const key = path.resolve(dir)
    if (seenDirs.has(key)) return
    seenDirs.add(key)
    const bin = dnaInDir(dir, { platform, pathext })
    if (!bin) return
    const real = realOf(bin) ?? path.resolve(bin)
    if (seen.has(real)) return
    seen.add(real)
    const pkg = dnaPackageOf(bin)
    installs.push({ path: bin, real, version: pkg.version ?? null, where })
  }
  for (const d of shellDirs) take(d, 'on PATH')
  for (const g of globalBinDirs(env, platform)) {
    if (isRunnerPathEntry(g.dir)) continue
    take(g.dir, g.from)
  }
  const firstOnPath = installs.find((i) => i.where === 'on PATH')
  if (firstOnPath) firstOnPath.first = true
  return { installs, runnerEntries }
}

/** The package manager that installed `inst` (for the update command), from where it is. */
export function managerOf(inst, env = process.env) {
  const p = `${inst.real}${path.sep}${inst.path}`
  const under = (dir) => typeof dir === 'string' && dir && (inst.path.startsWith(dir) || inst.real.startsWith(dir))
  if (under(env?.PNPM_HOME) || /[\\/]pnpm[\\/]/.test(p)) return 'pnpm'
  if (under(env?.BUN_INSTALL) || /[\\/]\.bun[\\/]/.test(p)) return 'bun'
  if (/[\\/](?:\.yarn|yarn)[\\/]/.test(p)) return 'yarn'
  return 'npm'
}
/** The command that updates a global dna installed by `pm` to `version` (or the latest). */
export function globalUpdateCommand(pm, version) {
  const at = version ? `@${version}` : ''
  if (pm === 'pnpm') return `pnpm add -g ${PKG}${at}`
  if (pm === 'bun') return `bun add -g ${PKG}${at}`
  if (pm === 'yarn') return `yarn global add ${PKG}${at}`
  return `npm install -g ${PKG}${at}`
}
/** The command that removes it instead. */
export function globalRemoveCommand(pm) {
  if (pm === 'pnpm') return `pnpm remove -g ${PKG}`
  if (pm === 'bun') return `bun remove -g ${PKG}`
  if (pm === 'yarn') return `yarn global remove ${PKG}`
  return `npm uninstall -g ${PKG}`
}

/** One install as a line prints it (path escaped, version or "version not read"). */
export const installText = (i) => `${escapeName(i.path)} (${i.version != null ? escapeName(i.version) : 'version not read'}${i.where !== 'on PATH' ? `; ${i.where}` : ''})`
