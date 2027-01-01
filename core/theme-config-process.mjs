/**
 * Issue #448 — `dna mcp` loads a theme config in the project's directory, as the CLI does.
 *
 * A theme config is project code, and project code that reads a file by a relative path
 * (`fs.readFileSync('theme.json')`) reads it from the PROCESS's directory. The CLI runs in
 * the project's directory (`cd p && dna check`, or `dna check --cwd=p`, which moves there
 * first — #374). `dna mcp` answers for the root a call names (its `cwd` argument, the
 * client's roots, `--cwd`), which need not be the directory the server was started in, and
 * it may never change its own directory to suit one call: calls overlap. So when the server's
 * directory is not the call's root, the config is loaded in a child process started in that
 * root (core/theme-config-process-child.mjs), which runs the same `loadTokenConfig` the CLI
 * runs, there, and sends the answer back. A server started in the project's directory loads
 * the config in its own thread, exactly as before, and the CLI never comes here.
 *
 * Kept, as the in-thread path keeps a loaded config (core/config-import.mjs
 * `importFileFresh`): an answer is reused while the config's bytes are unchanged; a config
 * that did not load is loaded again at most once per `FAILED_RETRY_MS`; two loads of the same
 * bytes that arrive together share one child; and inside one tool call
 * (`withOneConfigVerdict`) the first answer is the answer for the rest of the call. Each
 * caller gets an answer object of its own, with the theme rebuilt from the child's encoding
 * (`decodeValue`), because `buildModel` writes to the answer when reading the theme fails.
 *
 * Never left running. The load has two limits, like the worker's (core/theme-isolate.mjs): the
 * config's import, bounded by the backstop the worker's import gets, `IMPORT_LIMIT_FLOOR_MS`; then,
 * from the child's `imported` message on, the rest — the worker importing the config again and
 * evaluating its functions — bounded by the worker's own two limits (`workerLimits`) plus
 * `EVALUATE_SLACK_MS`. So a top level slower than the floor on its own is named, and a slow top
 * level is never counted twice. Either limit is a named `config-load-error` and the child is
 * killed. Every child still running when the server ends — it exits, or is ended by SIGTERM,
 * SIGINT or SIGHUP — is killed first (`endChildren`); the server's own exit status is kept (a
 * signal is raised again once its children are gone). A server killed outright (SIGKILL) runs
 * none of that: the child's own watchdog thread (core/theme-config-process-child.mjs) ends the
 * child within about a second of its parent going.
 *
 * Cost (measured, Node 18.17 and 22, a config with one section function, the child's watchdog
 * thread included): 75-100 ms for the first load of given bytes on an idle machine (up to 140 ms
 * under load), nothing for a reused one.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fork } from 'node:child_process'
import { decodeValue, fileHash, IMPORT_LIMIT_FLOOR_MS, EVALUATE_SLACK_MS } from './theme-isolate.mjs'
import { callVerdictStore, FAILED_RETRY_MS } from './config-import.mjs'
import { trackChild } from './child-reaper.mjs'

const CHILD = new URL('./theme-config-process-child.mjs', import.meta.url)
const firstLine = (e) => String(e?.message ?? e).split('\n').map((l) => l.trim()).find(Boolean) || String(e)

const kept = new Map() // key → { hash, answer, at }
// the children still running are killed when the server ends: core/child-reaper.mjs (#448, shared with #368)
const loading = new Map() // key → { hash, promise }

/** The answer `loadTokenConfig(files, root)` gives when run in `root`, loaded in a child
 *  process started there. `failed(detail)` is the answer for a config the child could not
 *  load at all (it could not start, or ended without answering). */
export async function loadTokenConfigInDir(givenFiles, givenRoot, { twPath, failed, limitMs = IMPORT_LIMIT_FLOOR_MS, themeOwn = false }) {
  // Review F1 of #448 — a relative root (`dna mcp --cwd=web`, a relative `cwd` argument) and
  // the files listed under it are relative to THIS process's directory; the child starts in
  // the root, so it is handed them resolved.
  const root = path.resolve(givenRoot)
  const files = givenFiles.map((f) => path.resolve(f))
  const key = `${root}\0${files.join('\0')}${themeOwn ? '\0themeOwn' : ''}` // #537: the answer with the config's own theme keys is another answer
  const hash = fileHash(twPath)
  const pinned = callVerdictStore()
  const pinKey = `theme-config-process\0${key}`
  const own = pinned?.get(pinKey)
  if (own?.hash === hash) return materialize(own.answer, failed, twPath)
  const answer = await answerFor(key, hash, files, root, limitMs, themeOwn)
  pinned?.set(pinKey, { hash, answer })
  return materialize(answer, failed, twPath)
}

function answerFor(key, hash, files, root, limitMs, themeOwn) {
  const previous = kept.get(key)
  if (previous?.hash === hash && (previous.answer.loaded || Date.now() - previous.at < FAILED_RETRY_MS)) return Promise.resolve(previous.answer)
  const running = loading.get(key)
  if (running?.hash === hash) return running.promise
  const promise = runChild(files, root, limitMs, themeOwn).then((answer) => {
    kept.set(key, { hash, answer, at: Date.now() })
    return answer
  })
  loading.set(key, { hash, promise })
  const done = () => { if (loading.get(key)?.promise === promise) loading.delete(key) }
  promise.then(done, done)
  return promise
}

/** `{ loaded: true, tc, theme, darkMode }` (the last two encoded), `{ loaded: false, tc }`
 *  (the config's own load error, as the CLI names it) or `{ loaded: false, detail }`. */
async function runChild(files, root, limitMs, themeOwn) {
  let child, untrack
  let outcome
  let timer
  try {
    child = fork(CHILD, [], { cwd: root, serialization: 'advanced', stdio: ['ignore', 'pipe', 'pipe', 'ipc'] })
    untrack = trackChild(child)
    // only what bypasses the child's own `write` arrives here (nothing in practice)
    child.stdout.on('data', (chunk) => process.stdout.write(chunk))
    child.stderr.on('data', (chunk) => process.stderr.write(chunk))
    let exitCalled = null
    outcome = await new Promise((resolve) => {
      // Review round 2 — two phases, as the worker has (core/theme-isolate.mjs): the config's
      // import, bounded by `limitMs`; then the rest (the worker importing it again and
      // evaluating its functions), bounded by the worker's own two limits plus slack — so a slow
      // top level is not counted twice.
      timer = setTimeout(() => resolve({ type: 'timeout', phase: 'import', ms: limitMs }), limitMs)
      child.on('message', (m) => {
        if (m?.type === 'imported') {
          clearTimeout(timer)
          const ms = m.importLimit + m.evaluateLimit + EVALUATE_SLACK_MS
          timer = setTimeout(() => resolve({ type: 'timeout', phase: 'evaluate', ms }), ms)
          return
        }
        if (m?.type === 'out') return void process.stdout.write(m.chunk)
        if (m?.type === 'err') return void process.stderr.write(m.chunk)
        if (m?.type === 'exit-called') { exitCalled = m.code; return }
        resolve(m)
      })
      child.once('error', (e) => resolve({ type: 'error', message: firstLine(e) }))
      child.once('exit', (code, signal) => resolve({ type: 'exit', code, signal, exitCalled }))
      child.send({ files, root, ...(themeOwn ? { themeOwn } : {}) })
    })
  } catch (e) {
    outcome = { type: 'error', message: firstLine(e) }
  } finally {
    clearTimeout(timer)
    if (child) {
      untrack?.()
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    }
  }
  if (outcome?.type === 'result') {
    return outcome.tc?.loaded ? { loaded: true, tc: outcome.tc, theme: outcome.theme, darkMode: outcome.darkMode } : { loaded: false, tc: outcome.tc }
  }
  const where = `the process dna loads the theme config in (started in ${root}, so that a relative path in it is read from there)`
  const seconds = (ms) => `${Math.round(ms / 100) / 10} s`
  const detail = outcome?.type === 'timeout' && outcome.phase === 'import' ? `the theme config did not finish loading within ${seconds(outcome.ms)} in ${where}; that process was stopped`
    : outcome?.type === 'timeout' ? `the theme config loaded, and evaluating its theme did not finish within ${seconds(outcome.ms)} in ${where}; that process was stopped`
    : outcome?.type === 'exit' && outcome.exitCalled != null ? `project code called process.exit(${outcome.exitCalled}), which ended ${where} before the config loaded`
    : outcome?.type === 'exit' ? `${where} ended (${outcome.signal ? `signal ${outcome.signal}` : `exit code ${outcome.code}`}) before the config loaded`
      : outcome?.type === 'failed' ? `${where} failed (${outcome.message})`
        : `${where} could not be started (${outcome?.message ?? 'no answer'})`
  return { loaded: false, detail }
}

/** A caller's own copy of `answer`. `path` is the config's path as the caller gave it (as the
 *  in-thread load returns it), not the resolved one the child was handed. */
function materialize(answer, failed, twPath) {
  if (answer.tc === null) return null
  if (!answer.tc) return failed(answer.detail)
  const tc = { ...answer.tc, path: twPath, notRead: [...(answer.tc.notRead ?? [])] }
  if (!answer.loaded) return tc
  return { ...tc, sectionsNotRead: [...tc.sectionsNotRead], keysFailing: [...tc.keysFailing], theme: decodeValue(answer.theme), darkMode: decodeValue(answer.darkMode) }
}

/** True when `a` and `b` are the same directory (through symlinks). */
export function sameDirectory(a, b) {
  const real = (d) => { try { return fs.realpathSync(d) } catch { return path.resolve(d) } }
  return real(a) === real(b)
}
