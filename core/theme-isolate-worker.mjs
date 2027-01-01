/**
 * Issue #324 (item 5) — the worker thread core/theme-isolate.mjs starts to evaluate a theme
 * config's section functions where dna can stop them. See that module for why and how.
 *
 * Steps, each reported to the parent by a message:
 *   1. the config's bytes are hashed and compared with the bytes dna's own thread loaded
 *      (`changed` when they differ: the file was edited in between);
 *   2. the config is imported the way dna's own thread imported it — natively, or (an
 *      ESM-syntax `.js` file Node resolves as CommonJS) evaluated in memory by
 *      `importEsmFile`, so no native attempt prints Node's warning a second time —
 *      with this thread's output silenced: its top-level code already ran, and printed, in
 *      dna's own thread (`imported`, or `import-failed`);
 *   3. the sections are evaluated and what they returned is encoded (core/theme-isolate.mjs
 *      `encodeValue`), all in ONE synchronous run, and posted (`result`, or
 *      `evaluate-failed`). Nothing a section scheduled for later — a Promise continuation, a
 *      timer — runs before the result is posted, and the parent ends this thread as soon as
 *      it arrives.
 *
 * Review F1 of #324 — from the end of the import on, everything this thread writes to stdout
 * or stderr is posted as an `out` / `err` message on the same port as the result, so the
 * parent writes all of it, in order, before it takes the result and ends the thread. (The
 * thread's own streams reach the parent asynchronously, and what was still in flight when the
 * thread was ended was lost: a section printing 20 000 lines gave one.) A call of
 * `process.exit()` is posted too (`exit-called`), so the parent names it only when it happened.
 */
import { parentPort, workerData } from 'node:worker_threads'
import fs from 'node:fs'
import crypto from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { resolveThemeSections, themeFunctionPlan, withinSectionTimeout, isSectionTimeout, SECTION_TIMEOUT_MS } from './theme-sections.mjs'
import { encodeValue } from './theme-isolate.mjs'

const { file, via, hash } = workerData
const firstLine = (e) => String(e?.message ?? e).split('\n').map((l) => l.trim()).find(Boolean) || String(e)

const streams = [[process.stdout, 'out'], [process.stderr, 'err']]
const ownWrites = streams.map(([s]) => s.write)
const done = (encoding, callback) => { (typeof encoding === 'function' ? encoding : callback)?.(); return true }
/** Writes to stdout / stderr: dropped (`silent`), or posted to the parent in order. */
function routeOutput(silent) {
  for (const [s, type] of streams) {
    s.write = silent
      ? function silenced(chunk, encoding, callback) { return done(encoding, callback) }
      : function posted(chunk, encoding, callback) {
        const text = typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8')
        parentPort.postMessage({ type, chunk: text })
        return done(encoding, callback)
      }
  }
}

const ownExit = process.exit
process.exit = function exit(code) {
  parentPort.postMessage({ type: 'exit-called', code: code ?? process.exitCode ?? 0 })
  return ownExit.call(process, code)
}

async function main() {
  let bytes
  try { bytes = fs.readFileSync(file) } catch (e) { return parentPort.postMessage({ type: 'import-failed', message: firstLine(e) }) }
  if (crypto.createHash('sha256').update(bytes).digest('hex') !== hash) return parentPort.postMessage({ type: 'changed' })
  routeOutput(true)
  let namespace
  try {
    namespace = via === 'memory'
      ? await (await import('./config-import.mjs')).importEsmFile(file)
      : await import(pathToFileURL(file).href)
    // what the import queued (a warning Node prints on the next tick) is printed silenced too
    await new Promise((resolve) => setImmediate(resolve))
  } catch (e) {
    return parentPort.postMessage({ type: 'import-failed', message: firstLine(e) })
  } finally { routeOutput(false) }
  parentPort.postMessage({ type: 'imported' })

  // From here to the last postMessage: one synchronous run. A failure here is the
  // evaluation's, never the import's (review F3).
  try {
    const config = namespace.default
    const plan = themeFunctionPlan(config)
    const { theme, unread, failing } = resolveThemeSections(config, (t) => ({ ...t }))
    const sections = []
    for (const key of plan?.readKeys ?? []) {
      if (unread.some((u) => u.section === `theme.${key}`)) continue
      if (!Object.prototype.hasOwnProperty.call(theme, key)) { sections.push({ key, state: 'absent' }); continue }
      try { sections.push({ key, state: 'value', value: withinSectionTimeout(() => encodeValue(theme[key])) }) }
      catch (e) { sections.push({ key, state: 'unreadable', why: isSectionTimeout(e) ? `reading what it returned (a getter in it is project code too) did not finish within ${SECTION_TIMEOUT_MS / 1000} s and was stopped` : `what it returned could not be read (${firstLine(e)})` }) }
    }
    parentPort.postMessage({ type: 'result', readKeys: plan?.readKeys ?? [], sections, unread, failing })
  } catch (e) {
    parentPort.postMessage({ type: 'evaluate-failed', message: firstLine(e) })
  }
}

main().catch((e) => {
  for (const [[s], w] of streams.map((x, i) => [x, ownWrites[i]])) s.write = w
  parentPort.postMessage({ type: 'evaluate-failed', message: firstLine(e) })
})
