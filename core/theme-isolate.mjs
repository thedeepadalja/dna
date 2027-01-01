/**
 * Issue #324 (item 5) — theme section functions run where dna can stop them.
 *
 * Until #324 dna called a config's section functions in its own thread (core/theme-
 * sections.mjs), with a `node:vm` timeout that stops only the function's own synchronous
 * run. What such a function SCHEDULES ran later on that same thread, where nothing could
 * stop it: `spacing: () => Promise.resolve().then(() => { for (;;) {} })`, or a plain
 * wrapper around an async function, hung every CLI command and wedged `dna mcp`; a timer a
 * section started kept firing inside `dna mcp` for the life of the server.
 *
 * Now, whenever evaluating the theme would call project code (`themeFunctionPlan(...).calls`),
 * the evaluation runs in a `worker_threads` Worker (core/theme-isolate-worker.mjs) that
 * imports the config again — the way dna's own thread imported it — evaluates the sections
 * with the same code and the same 2 s stop per function, and posts the result back. The
 * parent ends the worker as soon as the result arrives, so nothing a section scheduled
 * outlives the evaluation: a continuation, a timer, a socket all end with the thread. Two
 * wall-clock limits bound the worker as a whole, and either one ending it is reported per
 * section as `theme-section-not-read`, never waited out:
 *   - `importLimitMs`: importing the config again. The config already loaded once in dna's
 *     own thread, so this is a backstop: `IMPORT_LIMIT_FLOOR_MS`, or three times as long as
 *     that first import took if that is longer (a config is allowed a slow top level —
 *     #279 — and gets the same allowance again);
 *   - `evaluateLimitMs`: evaluating, from the end of the import to the result. Every function
 *     call and every read of what a section returned is already stopped after
 *     `SECTION_TIMEOUT_MS`, and the whole step is one synchronous run (nothing scheduled runs
 *     inside it), so this is a backstop too: two stops per read section, one per other
 *     function key, plus `EVALUATE_SLACK_MS`.
 * Scheduled work is therefore never WAITED for: it is ended with the worker. Under
 * Tailwind's build it would run (and a loop there would hang the build); dna reads only what
 * the functions returned, which is the value Tailwind takes too.
 *
 * Nothing changes for a theme whose read sections are plain values and which has no other
 * function key, nor for one whose functions dna does not call (`presets`, a plugin with a
 * config): no worker is started, and the in-thread code calls nothing.
 *
 * What crosses back is data. A section's value is encoded (`encodeValue`) into a form the
 * structured clone carries, and rebuilt (`decodeValue`) with the same observable shape for
 * every reader in dna: plain and null-prototype objects, arrays (holes kept), primitives,
 * shared and cyclic references; a function becomes a function whose `toString()` is the
 * original's source and which throws if called (nothing in dna calls a value); an object
 * that is not a plain one keeps its own entries and its `String()` text; a property whose
 * getter threw becomes a getter that throws the same message. Reads in the worker happen
 * under the same 2 s stop. The encoding is a flat table, built and rebuilt without
 * recursion, so a value nested thousands of levels deep crosses as it is (review F3).
 *
 * Cost (measured, a config with one section function, Node 18.17 to 26): starting the worker
 * and importing the config again takes 8-40 ms, the most for a `.ts` config Node strips the
 * types from. Paid once per config object per process: `dna check`'s several model builds
 * share it, and `dna mcp` pays it again only for an edited config (a new object).
 */
import fs from 'node:fs'
import crypto from 'node:crypto'
import { Worker } from 'node:worker_threads'
import { resolveThemeSections, themeFunctionPlan, sectionDetail, READ_SECTIONS, SECTION_TIMEOUT_MS } from './theme-sections.mjs'

export const IMPORT_LIMIT_FLOOR_MS = 30_000
export const EVALUATE_SLACK_MS = 2_000

/** sha256 of a file's bytes, or null when it cannot be read. */
export function fileHash(file) {
  try { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') } catch { return null }
}

const firstLine = (e) => String(e?.message ?? e).split('\n').map((l) => l.trim()).find(Boolean) || String(e)

// ── the value codec ──────────────────────────────────────────────────────────────
const isPlainObject = (value) => {
  if (Object.prototype.toString.call(value) !== '[object Object]') return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === null || Object.getPrototypeOf(prototype) === null
}
const fnText = (fn) => { try { return Function.prototype.toString.call(fn) } catch { return 'function () { [code] }' } }

/** `value` as a FLAT table the structured clone carries: `{ root, nodes }`. `root` and every
 *  entry are a leaf tag — `['p', primitive]`, `['y', description]` (a symbol), `['f',
 *  source]` (a function), `['x', message]` (a read that threw), `['h']` (an array hole) — or
 *  `['r', id]`, a reference to `nodes[id]`: `['a', items]` (an array), `['o', kind, entries,
 *  text]` (an object) or `['k', message]` (an object whose keys cannot be listed).
 *  Review F3 of #324 — flat and iterative, never recursive: a value nested thousands of
 *  levels deep (which dna's own readers walk) overflowed the stack here and, as a nested
 *  message, the structured clone, so it was named unread where 0.2.22 read it.
 *  Runs project code (getters, `toString`, Proxy traps): call it under the 2 s stop. */
export function encodeValue(value) {
  const ids = new Map()
  const nodes = []
  const queue = []
  const leaf = (v) => {
    if (typeof v === 'symbol') return ['y', v.description]
    if (typeof v === 'function') return ['f', fnText(v)]
    if (v === null || typeof v !== 'object') return ['p', v]
    if (!ids.has(v)) { ids.set(v, nodes.length); nodes.push(null); queue.push(v) }
    return ['r', ids.get(v)]
  }
  const root = leaf(value)
  for (let q = 0; q < queue.length; q++) {
    const v = queue[q]
    const read = (key) => { try { return leaf(v[key]) } catch (e) { return ['x', firstLine(e)] } }
    let node
    if (Array.isArray(v)) {
      const items = []
      for (let i = 0; i < v.length; i++) items.push(i in v ? read(i) : ['h'])
      node = ['a', items]
    } else {
      let keys = null
      try { keys = Object.keys(v) } catch (e) { node = ['k', firstLine(e)] }
      if (keys) {
        const kind = isPlainObject(v) ? (Object.getPrototypeOf(v) === null ? 'null' : 'plain') : 'other'
        let text = null
        if (kind === 'other') { try { text = ['ok', String(v)] } catch (e) { text = ['x', firstLine(e)] } }
        node = ['o', kind, keys.map((k) => [k, read(k)]), text]
      }
    }
    nodes[ids.get(v)] = node
  }
  return { root, nodes }
}

const thrower = (message) => () => { throw new Error(message) }

/** The inverse of `encodeValue`: every container made first, then filled — no recursion. */
export function decodeValue({ root, nodes }) {
  const refs = nodes.map((n) => {
    if (n[0] === 'a') return new Array(n[1].length)
    if (n[0] === 'k') return new Proxy({}, { ownKeys: thrower(n[1]) })
    const [, kind, , text] = n
    return Object.create(kind === 'null' ? null : kind === 'plain' ? Object.prototype
      : Object.create(Object.prototype, { toString: { value: text[0] === 'ok' ? () => text[1] : thrower(text[1]) } }))
  })
  const value = (tag) => {
    switch (tag[0]) {
      case 'p': return tag[1]
      case 'y': return Symbol(tag[1])
      case 'r': return refs[tag[1]]
      case 'f': {
        const text = tag[1]
        const fn = function themeFunctionValue() { throw new Error('a function a theme section returned is not called by dna') }
        Object.defineProperty(fn, 'toString', { value: () => text })
        return fn
      }
      default: throw new Error(`unknown value tag ${JSON.stringify(tag[0])}`)
    }
  }
  const define = (target, key, tag) => {
    const descriptor = tag[0] === 'x' ? { get: thrower(tag[1]) } : { value: value(tag), writable: true }
    Object.defineProperty(target, key, { ...descriptor, enumerable: true, configurable: true })
  }
  nodes.forEach((n, id) => {
    if (n[0] === 'a') n[1].forEach((item, i) => { if (item[0] !== 'h') define(refs[id], i, item) })
    else if (n[0] === 'o') for (const [k, item] of n[2]) define(refs[id], k, item)
  })
  return root[0] === 'x' ? undefined : value(root)
}

// ── the worker ───────────────────────────────────────────────────────────────────
/** `{}` — the worker inherits this thread's Node options — except when the process was
 *  started with code on the command line (`-e` / `-p`, `--input-type`): an inherited
 *  `--input-type` makes Node refuse the worker's own file. Then the options are passed
 *  explicitly without those, keeping only the ones Node accepts in a worker (a V8 or process
 *  option such as `--max-old-space-size` is refused there, and applies to the whole process
 *  anyway). Worked out once per process. */
const SCRIPT_FLAGS = new Set(['-e', '--eval', '-p', '--print', '--input-type'])
let execArgvOption = null
function workerExecArgv() {
  if (execArgvOption) return execArgvOption
  const argv = process.execArgv
  if (!argv.some((a) => SCRIPT_FLAGS.has(a.split('=')[0]))) return (execArgvOption = {})
  const kept = []
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (SCRIPT_FLAGS.has(a.split('=')[0])) { if (!a.includes('=')) i++; continue }
    // a flag and its separate value (`--conditions x`) are kept or dropped together
    const pair = !a.includes('=') && argv[i + 1] !== undefined && !argv[i + 1].startsWith('-') ? [a, argv[++i]] : [a]
    try { const probe = new Worker('', { eval: true, execArgv: pair, stdout: true, stderr: true }); probe.terminate(); kept.push(...pair) } catch { /* refused in a worker */ }
  }
  return (execArgvOption = { execArgv: kept })
}

const isolated = new WeakMap() // config object -> Promise of the result (shared by overlapping calls)

/** `resolveThemeSections(config, merge)`'s answer — `{ theme, unread, failing }` — with every
 *  call of project code made in a worker. `file` is the config's absolute path; `namespace`
 *  the module namespace dna's own thread loaded it as (`config` is its `default`); `importMs`
 *  how long that load took; `hash` (`fileHash`) the bytes that load read, taken just before
 *  it (read now when not given). The limits are parameters for the tests only. */
export function evaluateThemeSections(config, merge, { file, namespace, importMs = 0, hash, importLimitMs, evaluateLimitMs, onPlan } = {}) {
  const plan = themeFunctionPlan(config)
  onPlan?.(plan) // #448 — the plan, for core/theme-config-process-child.mjs (no second read of `theme`)
  if (!plan?.calls) return Promise.resolve(resolveThemeSections(config, merge)) // calls nothing
  if (isolated.has(config)) return isolated.get(config)
  const promise = runIsolated(config, merge, plan, { file, namespace, importMs, hash: hash === undefined ? fileHash(file) : hash, importLimitMs, evaluateLimitMs })
  isolated.set(config, promise)
  return promise
}

/** The two wall-clock limits of the worker for a config whose first import took `importMs`
 *  (module comment). Issue #448 — also the bound core/theme-config-process.mjs gives the part
 *  of a theme config's load that follows its import. `0` when evaluating calls nothing (no
 *  worker is started). `plan` is `themeFunctionPlan(config)` when the caller has it already:
 *  computing it reads the config's `theme` (a getter is project code), so it is read once. */
export function workerLimits(config, importMs, plan = themeFunctionPlan(config)) {
  if (!plan?.calls) return { importLimit: 0, evaluateLimit: 0 }
  return { importLimit: Math.max(IMPORT_LIMIT_FLOOR_MS, 3 * importMs), evaluateLimit: SECTION_TIMEOUT_MS * (2 * plan.readKeys.length + plan.otherKeys.length) + EVALUATE_SLACK_MS }
}

async function runIsolated(config, merge, plan, { file, namespace, importMs, hash, importLimitMs, evaluateLimitMs }) {
  const limits = workerLimits(config, importMs, plan) // review round 3 — the plan already read, never a second read
  const importLimit = importLimitMs ?? limits.importLimit
  const evaluateLimit = evaluateLimitMs ?? limits.evaluateLimit
  const { evaluatedInMemory } = await import('./config-import.mjs')
  const via = evaluatedInMemory(namespace) ? 'memory' : 'native'

  let worker
  let outcome
  try {
    // Review F2 of #324 — the worker inherits this thread's Node options (`--conditions`,
    // `--import`, type stripping) rather than being handed them: Node refuses a V8 or process
    // option (`--max-old-space-size`, `--stack-size`) passed explicitly, so no worker started
    // at all under one (`workerExecArgv`).
    worker = new Worker(new URL('./theme-isolate-worker.mjs', import.meta.url), { workerData: { file, via, hash }, ...workerExecArgv(), stdout: true, stderr: true })
    // What the sections print goes where it would have gone from dna's own thread (in `dna
    // mcp`, stdout is redirected to stderr: reserveStdoutForProtocol, mcp/server.mjs).
    // Review F1 — it arrives as messages on the result's own port, so all of it is written,
    // in order, before the result is taken and the worker ended. The streams carry only
    // what bypasses the worker's `write` (nothing in practice), forwarded as it comes.
    worker.stdout.on('data', (chunk) => process.stdout.write(chunk))
    worker.stderr.on('data', (chunk) => process.stderr.write(chunk))
    let exitCalled = null
    outcome = await new Promise((resolve) => {
      let timer = setTimeout(() => resolve({ type: 'timeout', phase: 'import', ms: importLimit }), importLimit)
      const settle = (value) => { clearTimeout(timer); resolve(value) }
      worker.on('message', (m) => {
        if (m?.type === 'out') return void process.stdout.write(m.chunk)
        if (m?.type === 'err') return void process.stderr.write(m.chunk)
        if (m?.type === 'exit-called') { exitCalled = m.code; return }
        if (m?.type !== 'imported') return settle(m)
        clearTimeout(timer)
        timer = setTimeout(() => resolve({ type: 'timeout', phase: 'evaluate', ms: evaluateLimit }), evaluateLimit)
      })
      // Review F3 — a message that cannot be read back is named as that, not as an exit
      worker.on('messageerror', (e) => settle({ type: 'messageerror', message: firstLine(e) }))
      worker.once('error', (e) => settle({ type: 'error', message: firstLine(e) }))
      worker.once('exit', (code) => settle({ type: 'exit', code, exitCalled }))
    })
  } catch (e) {
    outcome = { type: 'error', message: firstLine(e) }
  } finally {
    if (worker) await worker.terminate()
  }
  return assemble(config, merge, plan, outcome)
}

const seconds = (ms) => `${Math.round(ms / 100) / 10} s`
function assemble(config, merge, plan, outcome) {
  const out = merge(config.theme)
  if (outcome?.type !== 'result') {
    const why = outcome?.type === 'timeout'
      ? (outcome.phase === 'import'
        ? `dna evaluates theme functions in a worker that imports the config again, and that import did not finish within ${seconds(outcome.ms)}; the worker was stopped`
        : `evaluating the theme's functions did not finish within ${seconds(outcome.ms)}, and the worker dna ran them in was stopped`)
      : outcome?.type === 'changed' ? 'the config file changed while dna was reading it; run the command again'
      : outcome?.type === 'import-failed' ? `dna evaluates theme functions in a worker that imports the config again, and that import failed there (${outcome.message})`
      : outcome?.type === 'exit' && outcome.exitCalled != null ? `project code called process.exit(${outcome.exitCalled}), which ended the worker dna evaluates theme functions in before they returned`
      : outcome?.type === 'exit' ? `the worker dna evaluates theme functions in ended (exit code ${outcome.code}) without sending their values back`
      : outcome?.type === 'messageerror' ? `what the worker dna evaluates theme functions in sent back could not be read (${outcome.message})`
      : outcome?.type === 'evaluate-failed' ? `reading what the theme's functions returned failed in the worker dna evaluates them in (${outcome.message})`
      : `the worker dna evaluates theme functions in failed (${outcome?.message ?? 'no answer'})`
    const unread = plan.readKeys.map((k) => { delete out[k]; return { section: `theme.${k}`, detail: sectionDetail(config, k, why) } })
    const failing = plan.otherKeys.map((k) => ({ section: `theme.${k}`, detail: sectionDetail(config, k, `dna could not call it to see whether it fails, because ${why}`, 'failing') }))
    return { theme: out, unread, failing }
  }
  const unread = [...outcome.unread]
  for (const k of plan.readKeys) {
    if (unread.some((u) => u.section === `theme.${k}`)) { delete out[k]; continue }
    const s = outcome.sections.find((x) => x.key === k)
    if (!s) { delete out[k]; unread.push({ section: `theme.${k}`, detail: sectionDetail(config, k, 'imported again to be evaluated, the config did not declare it as a function any more (its value differs from one import to the next)') }); continue }
    if (s.state === 'absent') delete out[k]
    else if (s.state === 'unreadable') { delete out[k]; unread.push({ section: `theme.${k}`, detail: sectionDetail(config, k, s.why) }) }
    else out[k] = decodeValue(s.value)
  }
  unread.sort((a, b) => READ_SECTIONS.indexOf(a.section.slice(6)) - READ_SECTIONS.indexOf(b.section.slice(6)))
  return { theme: out, unread, failing: outcome.failing }
}
