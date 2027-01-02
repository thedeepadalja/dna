/**
 * check:cn — permanent guard for the tailwind-merge custom-class-group hazard.
 *
 * tailwind-merge only merges classes it can CLASSIFY. A custom size token it doesn't
 * recognise gets lumped with a custom colour token into one "text" group, and one is
 * silently dropped — the whole type scale can go dead while source and types stay green.
 * A scoped `cn` must register the scale so size and colour stay separate groups.
 *
 * The pairs are DERIVED from the identity (the lint model), not hardcoded: every size
 * token × a sample of colour tokens — a new scale step is guarded automatically.
 *
 * Config: `cn: { module: "<path to the project's cn helper>", colorSample: 6 }` in the
 * lint config. No cn module configured → skipped cleanly (nothing to guard).
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { execConfigEnabled, announceConfigExecution } from './exec-config.mjs'
import { buildModel, themeConfigSkips, themeConfigLine, CONFIG_LOAD_ERROR, CONFIG_NOT_READ, THEME_SECTION_NOT_READ } from './model.mjs'
import { loadConfig, ConfigNotFoundError, ConfigInvalidError, NO_IDENTITY_MSG } from './lint.mjs'
import { dnaLog } from './output.mjs'

/** Classifies an error thrown/rejected while loading the project's cn() helper into a
 *  stable `reason` + human `detail` message. Exported so the classification itself is
 *  unit-testable without spinning up real missing-dependency/syntax-error fixtures for
 *  every case. Never called for a genuine assertion failure INSIDE a successfully-loaded
 *  helper's run — that stays on the existing `fail` path below, with its own output. */
export function classifyCnLoadError(e) {
  if (e?.code === 'ERR_MODULE_NOT_FOUND' || e?.code === 'MODULE_NOT_FOUND') {
    const msg = e.message ?? ''
    // Node's own message shape tells npm-dependency (bare specifier) apart from a broken
    // import INSIDE the helper's own source (a path-like specifier) — same error code,
    // opposite fix. "Cannot find package 'x'" → an npm dependency; "Cannot find module
    // '/abs/or/relative/path'" (or a quoted specifier containing a path separator or
    // starting with '.') → a bug in the helper's own import, which `npm install` cannot
    // fix. Anything that doesn't match either shape falls through to the generic case
    // below, verbatim, rather than guessing.
    if (/^Cannot find package /.test(msg)) {
      return { reason: 'cn-deps-missing', detail: `${msg}. Install the project's dependencies (npm install) and re-run.` }
    }
    // ESM's "Cannot find module '<specifier>'" (unlike "Cannot find package") is used for
    // BOTH a path-like specifier that resolves relative to the helper (a bug in the
    // helper's own import) and, under CJS require()'s wording, a bare package name too —
    // the code alone can't distinguish them, only the specifier's shape can. But "contains
    // a slash" is NOT that test: a scoped package (`@scope/pkg`) or a subpath import
    // (`tailwind-merge/lite`) both contain '/' and are still legitimate npm specifiers —
    // under CJS's wording Node reports the FULL specifier (unlike ESM, which truncates a
    // subpath import to just the package name), so this is a live case, not theoretical.
    // A specifier only ever resolves as a relative/absolute FILE, never through npm, when
    // it starts with '.', '/', or a Windows drive letter ('C:\' / 'C:/') — that leading
    // anchor is the only reliable signal.
    const m = /^Cannot find module ['"]([^'"]+)['"]/.exec(msg)
    if (m) {
      const pathLike = m[1].startsWith('.') || m[1].startsWith('/') || /^[A-Za-z]:[\\/]/.test(m[1])
      if (pathLike) {
        return { reason: 'cn-import-not-found', detail: `it imports '${m[1]}', which does not exist — fix the import inside the helper.` }
      }
      return { reason: 'cn-deps-missing', detail: `${msg}. Install the project's dependencies (npm install) and re-run.` }
    }
    return { reason: 'cn-load-failed', detail: msg }
  }
  if (e instanceof SyntaxError) {
    return { reason: 'cn-syntax-error', detail: `syntax error in the helper: ${e.message}` }
  }
  return { reason: 'cn-load-failed', detail: e?.message ?? String(e) }
}

/** Issue #261 — what an unread theme config means for THIS step, by `themeConfigSkips`
 *  reason: the size tokens paired below come from the model, and a theme that was not
 *  read contributes none. */
const CN_THEME_CONFIG_CONSEQUENCE = {
  [CONFIG_LOAD_ERROR]: 'theme config: its type scale and colours were not read, so a size token only the theme declares was not paired — this step saw only what .dna/identity.yaml and the CSS token sources declare',
  [CONFIG_NOT_READ]: 'theme config: a size token only this file declares was not paired',
  [THEME_SECTION_NOT_READ]: 'theme config: a size token only this section declares was not paired',
}

export async function runCheckCn({ root = process.cwd(), configPath } = {}) {
  const ROOT = root
  let cfg
  try {
    cfg = loadConfig(ROOT, configPath)
  } catch (e) {
    // #215 — an explicit `--config` path that doesn't exist must fail loudly here too,
    // exactly like `runLint` already does (#214): never a silent fallback to built-in
    // defaults, never an uncaught throw out of this function.
    if (e instanceof ConfigNotFoundError) {
      const msg = e.message // #399: the default path's directory has its own wording
      console.error(`✗ ${msg}`)
      return { code: 1, status: 'error', error: msg }
    }
    if (e instanceof ConfigInvalidError) { // #356
      const msg = `${e.message} — nothing was checked`
      console.error(`✗ ${msg}`)
      return { code: 1, status: 'error', error: msg }
    }
    throw e
  }
  if (!cfg) { dnaLog(NO_IDENTITY_MSG); return { code: 0, status: 'no-identity' } }
  const cnCfg = cfg.cn
  // #500 — a configured module whose file is not there is said as that, never as "not configured"
  if (cnCfg?.module && !fs.existsSync(path.join(ROOT, cnCfg.module))) {
    dnaLog(`check:cn — nothing to check (cn.module is configured as ${JSON.stringify(cnCfg.module)}, and that file is missing: ${path.join(ROOT, cnCfg.module)} — fix the path in the lint config, or create the file)`)
    return { code: 0, status: 'no-op', reason: 'cn-module-missing' }
  }
  if (!cnCfg?.module) {
    dnaLog('check:cn — nothing to check (no cn.module configured in lint config)')
    // #215 — `cn-not-configured`: the stable reason the MCP `dna_check` tool's
    // `steps.cn` reports for this exact case (issue #173's convention: a no-op always
    // says WHY, never just "nothing happened").
    return { code: 0, status: 'no-op', reason: 'cn-not-configured' }
  }
  const modulePath = path.join(ROOT, cnCfg.module)
  // Issue #502 — importing the helper runs that file's code, as a Tailwind config does: with
  // config execution off it is not imported, and the step says it did not run (a named no-op;
  // the exit contract makes it exit 2 only when `--only` asked for it and nothing else checked)
  if (!execConfigEnabled()) {
    dnaLog(`check:cn — did not run (exec disabled): it imports your cn() helper (${path.relative(ROOT, modulePath) || cnCfg.module}), which runs that file's code, and dna was run with --no-exec-config (or execConfig: false). Run without it to check cn()`)
    return { code: 0, status: 'no-op', reason: 'exec-disabled' }
  }
  announceConfigExecution(modulePath, ROOT)
  let cn
  try {
    const mod = await import(pathToFileURL(modulePath).href)
    cn = mod.cn
  } catch (e) {
    // Both a synchronous throw (module evaluation fails before the promise even settles,
    // e.g. certain syntax errors) and a rejected promise (the common case — a missing
    // dependency import) land here; dynamic import() can produce either depending on the
    // failure, so both must be caught the same way. This step must NEVER crash the
    // process — a configured cn check that cannot run is a `fail`, never a silent no-op
    // (design law, packages/dna/CLAUDE.md test 1) and never an uncaught exception either.
    const { reason, detail } = classifyCnLoadError(e)
    dnaLog(`✗ check:cn — could not load your cn() helper (${modulePath}): ${detail}`)
    return { code: 1, status: 'fail', reason }
  }
  if (typeof cn !== 'function') {
    dnaLog(`✗ check:cn — could not load your cn() helper (${modulePath}): module loaded but exports no cn() function.`)
    return { code: 1, status: 'fail', reason: 'cn-no-export' }
  }
  const model = await buildModel(cfg, ROOT)
  // Issue #261 — this step built the model without the config-error callback, so a theme
  // config that never loaded was not mentioned: `dna check --only=cn` printed `✓ … cn
  // preserves all N scale steps` over a scale half of which was never read. Named on
  // every outcome below, carried on the result object (`configLoad`), and the tick is `⚠`.
  const configLoad = themeConfigSkips(model)
  const logConfigLoad = () => { for (const s of configLoad) dnaLog(`  ${themeConfigLine(s, CN_THEME_CONFIG_CONSEQUENCE[s.reason])}`) }
  const withConfigLoad = (result) => (configLoad.length ? { ...result, configLoad } : result)

  // #2: the classes as the project writes them: with its Tailwind 3 class prefix, when it has one
  const text = `${model.classPrefix ?? ''}text-`
  const sizes = [...model.fontTokens.keys()].map((n) => text + n)
  const colors = [...model.colorTokens].filter((n) => model.varDefs.has(n)).map((n) => text + n)
  const sample = colors.slice(0, cnCfg.colorSample || 6)
  // empty identity → nothing was verified; that must never render as a pass.
  if (!sizes.length || !sample.length) {
    dnaLog(`check:cn — nothing to check (identity has ${sizes.length} size token(s), ${sample.length} colour token(s))`)
    logConfigLoad()
    return withConfigLoad({ code: 0, status: 'no-op', reason: 'cn-empty-identity' })
  }

  let failures = 0
  let pairsChecked = 0
  const failingPairs = []
  const has = (out, cls) => out.split(/\s+/).includes(cls)
  const check = (name, fn) => {
    pairsChecked++
    try { fn() } catch (e) {
      failures++
      const message = e.message.split('\n')[0]
      failingPairs.push({ pair: name, message })
      dnaLog(`  ✗ ${name}\n      ${message}`)
    }
  }

  dnaLog(`\ncheck:cn — every size token survives cn() beside a colour token (${sizes.length} sizes × ${sample.length} colours)`)
  // every size token × a sample of colour tokens — a NEW scale step is covered automatically.
  for (const size of sizes) for (const color of sample) check(`${size} + ${color}`, () => {
    const out = cn(size, color)
    assert.ok(has(out, size), `${size} dropped from "${out}"`)
    assert.ok(has(out, color), `${color} dropped from "${out}"`)
  })
  // and the merge must still WORK — two different sizes collapse to the last (proves they're
  // classified as one font-size group, not just "keep everything").
  if (sizes.length >= 2) check('two sizes collapse to the last (real merge, not passthrough)', () => {
    const [a, b] = [sizes[0], sizes[sizes.length - 1]]
    const out = cn(a, b)
    assert.ok(has(out, b), `expected ${b} to win, got "${out}"`)
    assert.ok(!has(out, a), `${a} should have merged out of "${out}"`)
  })

  dnaLog(failures ? `\n✗ check:cn — ${failures} failure(s): cn is dropping custom tokens.` : `\n${configLoad.length ? '⚠' : '✓'} check:cn — ${sizes.length * sample.length} pair(s) verified; cn preserves all ${sizes.length} scale steps.`)
  logConfigLoad()
  // #215 — `pairs` (the count this run actually checked) and, on failure, `failingPairs`
  // (which ones, and why) travel on the result object itself so a caller (the MCP
  // `dna_check` tool's `steps.cn`) can report them as structured data instead of
  // re-parsing the console.log lines above — same "the result object is the contract"
  // convention `stepFrom`/`renderStep` already use for render/manifest (issue #173).
  // #261 — `configLoad` (`[{ file, reason, detail }]`), present only when a theme config
  // was not read: the same records `runLint` returns as `skipped.configLoad`.
  return withConfigLoad(failures
    ? { code: 1, status: 'fail', pairs: pairsChecked, failingPairs }
    : { code: 0, status: 'pass', pairs: pairsChecked })
}
