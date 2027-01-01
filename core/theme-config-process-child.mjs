/**
 * Issue #448 — the child process core/theme-config-process.mjs starts, in the project's
 * directory, to load a theme config the way the one-shot CLI loads it there. See that module
 * for why.
 *
 * It takes one message, `{ files, root }`, runs `loadTokenConfig(files, root)`
 * (core/model.mjs) and posts the answer back (`result`). The theme and the `darkMode`
 * setting are project values: they cross as `encodeValue` tables (core/theme-isolate.mjs),
 * everything else in the answer is dna's own data. Everything this process writes to stdout
 * or stderr is posted as an `out` / `err` message on the same channel, before the result, so
 * the parent writes all of it, in order, where it would have gone from its own thread. A call
 * of `process.exit()` is posted too (`exit-called`), so the parent can name it.
 */
import { watchParent } from './child-reaper.mjs'
import { encodeValue, workerLimits } from './theme-isolate.mjs'

const firstLine = (e) => String(e?.message ?? e).split('\n').map((l) => l.trim()).find(Boolean) || String(e)
const send = (m) => { try { process.send(m) } catch { /* the parent is gone */ } }

const done = (encoding, callback) => { (typeof encoding === 'function' ? encoding : callback)?.(); return true }
for (const [stream, type] of [[process.stdout, 'out'], [process.stderr, 'err']]) {
  stream.write = function posted(chunk, encoding, callback) {
    send({ type, chunk: typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8') })
    return done(encoding, callback)
  }
}

const ownExit = process.exit
process.exit = function exit(code) {
  send({ type: 'exit-called', code: code ?? process.exitCode ?? 0 })
  return ownExit.call(process, code)
}

// Review round 2 of #448 — a watchdog thread ends this process within about a second of its
// parent going, whatever the config left running (core/child-reaper.mjs, shared with #368).
watchParent()

// The channel stays open (a listener stays on it) until the parent, holding the answer, ends this
// process — so the answer can never race this process's own exit. A parent that goes away
// ends it too, whatever the config left running.
process.on('disconnect', () => ownExit.call(process, 0))
let asked = false
process.on('message', async ({ files, root, themeOwn }) => {
  if (asked) return
  asked = true
  try {
    const { loadTokenConfig } = await import('./source-tailwind-config.mjs') // #520: the Tailwind source's own loader
    // #448 round 2 — the import is the first phase of the parent's limit; what follows is
    // bounded by the worker's own limits, which depend on how long the import took
    const tc = await loadTokenConfig(files, root, { announce: false, ...(themeOwn ? { themeOwn } : {}), onImported: (plan, importMs) => send({ type: 'imported', importMs, ...workerLimits(null, importMs, plan ?? null) }) })
    if (!tc?.loaded) return send({ type: 'result', tc })
    const { theme, darkMode, ...rest } = tc
    send({ type: 'result', tc: rest, theme: encodeValue(theme), darkMode: encodeValue(darkMode) })
  } catch (e) {
    send({ type: 'failed', message: firstLine(e) })
  }
})
