/**
 * Issue #448 (moved here by #368, so both callers share it) — a child process dna starts to run
 * project code (core/theme-config-process.mjs, core/utility-classes.mjs) must never outlive dna.
 *
 * Parent side: `trackChild(child)` keeps the child in a set until it exits. On the parent's
 * `exit` every child still running is killed (synchronously, as `exit` allows). A SIGTERM,
 * SIGINT or SIGHUP the process has no handler of its own for would end it without `exit`: a
 * one-time handler kills the children, then raises the signal again, so the process still ends
 * by that signal, with the status it always had (review F2 of #448).
 *
 * Child side: `watchParent()` starts a watchdog thread (review round 2 of #448). A parent killed
 * outright (SIGKILL) runs none of its clean-up, and project code that never returns
 * (`for (;;) {}`) blocks the child's own thread, so nothing in it could notice. The watchdog runs
 * beside it: about once a second it asks whether the parent is still this process's parent
 * (POSIX re-parents an orphan) and still running (Windows does not re-parent), and kills this
 * process when it is not. Unref'd: it never keeps the child alive by itself.
 */
import { Worker } from 'node:worker_threads'

const live = new Set() // children not yet ended

/** Kill every child still running. */
export function endChildren() {
  for (const child of live) { try { child.kill('SIGKILL') } catch { /* gone */ } }
  live.clear()
}

let watching = false
function watchExit() {
  if (watching) return
  watching = true
  process.on('exit', endChildren)
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
    if (process.listenerCount(signal) > 0) continue
    process.once(signal, () => { endChildren(); process.kill(process.pid, signal) })
  }
}

/** Keep `child` in the set the exit handlers kill, until it exits. Returns `untrack`. */
export function trackChild(child) {
  watchExit()
  live.add(child)
  const untrack = () => live.delete(child)
  child.once('exit', untrack)
  return untrack
}

const WATCHDOG = `
const { workerData } = require('node:worker_threads')
const parentGone = () => {
  if (process.ppid !== workerData.ppid) return true
  try { process.kill(workerData.ppid, 0); return false } catch (e) { return e.code === 'ESRCH' }
}
setInterval(() => { if (parentGone()) process.kill(workerData.pid, 'SIGKILL') }, 1000)
`
/** In a child: kill this process within about a second of its parent going. */
export function watchParent() {
  try { new Worker(WATCHDOG, { eval: true, workerData: { ppid: process.ppid, pid: process.pid }, stdout: true, stderr: true }).unref() } catch { /* `disconnect` and the parent's own clean-up remain */ }
}
