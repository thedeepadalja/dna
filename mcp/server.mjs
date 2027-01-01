/**
 * Standalone MCP server for @calibrate-ds/dna using @modelcontextprotocol/sdk
 * over stdio transport. Tool groups register onto the McpServer at startup.
 *
 * Detector only: nothing in this server (or anything it calls) writes outside
 * `.dna/`. Tools return structured findings for a calling agent to act on;
 * dna never edits source files from MCP calls.
 */
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { AsyncLocalStorage } from 'node:async_hooks'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { RootsListChangedNotificationSchema, ErrorCode } from '@modelcontextprotocol/sdk/types.js'
import { DEFAULT_REQUEST_TIMEOUT_MSEC } from '@modelcontextprotocol/sdk/shared/protocol.js'
import { withOneConfigVerdict } from '../core/config-import.mjs'
import { reserveStdout, escapeOutput } from '../core/output.mjs'
import { runnable } from '../core/invocation.mjs'
import { execConfigCeiling, EXEC_CONFIG_CEILING_NOTICE } from '../core/exec-config.mjs'

/** @type {string | null} */
let explicitRoot = null
/** The kept answer. `cause` is null when `root` is the client's (or `--cwd`'s, or the server's
 *  because no `roots` were declared); otherwise `root` is the fallback and `cause` says why
 *  the client's root was not used (see `RootsCause`).
 *  @typedef {{ kind: 'no-answer', ms: number } | { kind: 'error', code: unknown, message: string } | { kind: 'empty' } | { kind: 'unusable', uri: unknown } | { kind: 'not-a-directory', uri: string, path: string } | { kind: 'invalid' }} RootsCause
 *  @type {{ root: string, cause: RootsCause | null } | null} */
let resolved = null
/** Bumped when the client's roots change; an answer to an older generation is stale. */
let generation = 0
/** The outstanding `roots/list` request of the current generation, if any.
 *  @type {{ gen: number, promise: Promise<{ root: string } | { cause: RootsCause }> } | null} */
let inflight = null
/** @type {import('@modelcontextprotocol/sdk/server/mcp.js').McpServer | null} */
let mcpServerRef = null

/** A local path for a root's `uri`, or `null` when it is not one: `file:` with no host (or
 *  `localhost`), or a bare absolute path. Anything else (`https:`, a file URI naming another
 *  host) is not a directory this process can read.
 *
 *  A bare absolute path is not a URI, and the protocol says a root's `uri` is a `file://`
 *  one. Up to 0.2.20 such a root fell back to the server's working directory (the SDK's
 *  `listRoots` schema refused it); since #287 it is used. Decided in #278: it stays used —
 *  it can only mean that directory, and refusing it would run the call somewhere the client
 *  did not name. The README says so. */
function uriToPath(uri) {
  if (typeof uri !== 'string') return null
  if (/^[A-Za-z]:[\\/]|^\//.test(uri)) return uri
  try {
    const url = new URL(uri)
    if (url.protocol !== 'file:' || (url.hostname && url.hostname !== 'localhost')) return null
    return fileURLToPath(url)
  } catch { return null }
}

/**
 * Issue #287 — how long to wait for the client's `roots/list` answer. The SDK's default is
 * 60 s; a client that declares `roots` and then never answers (or answers very late) must
 * not stall a tool call for that long. A real client answers from memory in milliseconds,
 * so a few seconds only ever cuts off a client that is not going to.
 */
export const ROOTS_TIMEOUT_MS = 3000

/** Ask the client for its roots; settles with `{ root }` or `{ cause }` — why there is none:
 *  an error answer, no roots, a first root that is not a local path, or the SDK's own upper
 *  bound (its default request timeout) passed. Never rejects.
 *
 *  The request is NOT cancelled when `ROOTS_TIMEOUT_MS` passes (see `resolveRoot`): a client
 *  that answers late still has told us where its project is, and a fallback that outlived
 *  that answer would let `dna_check` report "pass" on the wrong directory with nothing to say
 *  so. A late answer replaces the fallback — and its cause, if it is itself no root, so the
 *  notice never describes an earlier failure — unless the roots changed since it was asked
 *  (`generation`), in which case it describes a workspace that is gone. */
function askClient(gen) {
  // `request` with a loose schema, not `listRoots`: the SDK's own schema refuses a root whose
  // uri is not `file://…` outright, which would leave nothing to say about WHICH root it was.
  const promise = mcpServerRef.server.request({ method: 'roots/list' }, z.looseObject({ roots: z.unknown() })).then(
    (result) => {
      if (!Array.isArray(result.roots)) return { cause: { kind: 'invalid' } }
      if (result.roots.length === 0) return { cause: { kind: 'empty' } }
      const uri = result.roots[0]?.uri
      const root = uriToPath(uri)
      if (!root) return { cause: { kind: 'unusable', uri } }
      // #278 — a root naming a directory that is not there (or a file) was used as given,
      // and every tool then said "no identity" without naming the directory it looked in.
      if (!isDirectory(root)) return { cause: { kind: 'not-a-directory', uri, path: root } }
      return { root }
    },
    (error) => {
      if (error?.code === ErrorCode.RequestTimeout) return { cause: { kind: 'no-answer', ms: DEFAULT_REQUEST_TIMEOUT_MSEC } }
      // Any other rejection that is not a JSON-RPC error answer: the SDK's own check of the
      // result failed. (A reply that is not JSON-RPC at all — `"error": "text"`, a result
      // that is not an object — never reaches here: the SDK drops it as an unknown message,
      // and the request is then answered by the timeout, as no answer. Checked in #278.)
      if (typeof error?.code !== 'number') return { cause: { kind: 'invalid' } }
      return { cause: { kind: 'error', code: error.code, message: String(error.message).replace(/^MCP error -?\d+: /, '') } }
    },
  ).then((outcome) => {
    if (inflight?.promise === promise) inflight = null
    if (gen === generation) {
      if (outcome.root) resolved = { root: outcome.root, cause: null }
      else if (resolved?.cause) resolved = { root: process.cwd(), cause: outcome.cause }
    }
    return outcome
  })
  inflight = { gen, promise }
  return promise
}

function isDirectory(dir) {
  try { return fs.statSync(dir).isDirectory() } catch { return false }
}

async function resolveRoot() {
  if (explicitRoot) return { root: explicitRoot, cause: null }
  if (resolved) return resolved
  // A client that did not declare the capability is never asked — it would have to be
  // waited out.
  if (!mcpServerRef?.server.getClientCapabilities()?.roots) return (resolved = { root: process.cwd(), cause: null })
  const gen = generation
  // One request at a time per generation: a call that arrives while it is outstanding shares it.
  const request = inflight && inflight.gen === gen ? inflight.promise : askClient(gen)
  let timer
  const timedOut = Symbol('timed out')
  const answer = await Promise.race([request, new Promise((resolve) => { timer = setTimeout(resolve, ROOTS_TIMEOUT_MS, timedOut); timer.unref?.() })])
  clearTimeout(timer)
  if (gen !== generation) return resolveRoot() // the roots changed while waiting: ask again
  if (resolved) return resolved // another call, or the late answer, got there first
  if (answer === timedOut) return (resolved = { root: process.cwd(), cause: { kind: 'no-answer', ms: ROOTS_TIMEOUT_MS } })
  return (resolved = answer.root ? { root: answer.root, cause: null } : { root: process.cwd(), cause: answer.cause })
}

/** Resolve the project root to run check/inventory against: explicit --cwd wins,
 *  then the MCP client's workspace roots (official protocol way, not every client
 *  supports it), then process.cwd().
 *
 *  Resolved once per session, not per call: the answer — including the fallback — is
 *  kept, so one silent client is waited for once, not on every tool. It is dropped when
 *  the client says its roots changed (see `startMCPServer`), so a later valid answer is
 *  not hidden by an earlier fallback. A tool given its own `cwd` argument never calls
 *  this, so it never causes a `roots/list` request. */
export async function resolveCwd() {
  return (await resolveRoot()).root
}

const fallbackNotice = new AsyncLocalStorage()

/** @returns {Promise<{root: string}>} */
async function buildContext() {
  const { root, cause } = await resolveRoot()
  if (cause) {
    const call = fallbackNotice.getStore()
    if (call) Object.assign(call, { root, cause })
  }
  return { root }
}

/**
 * Issue #261 — the last resort: an error nothing caught must not end the server, and a
 * client that has gone must.
 *
 * A tool handler that throws is already answered by the SDK as an `isError` result. What
 * the SDK does not cover (it installs no process-level handler) is an error OUTSIDE the
 * handler's own promise: a promise rejected with nobody holding it, or a throw from a
 * timer or an event callback, in the project code dna executes — a theme config, a cn()
 * helper — or in dna itself. Node's default for either is to print the error and exit,
 * and for a stdio MCP server that means every later call fails with a closed transport
 * and no reason (one case: a theme config whose import cycle slipped past the loader).
 *
 * THE RULE — which errors end the server, and which are reported while it keeps serving:
 *
 *   FATAL (one line on stderr if it can still be written, then exit 1):
 *     - the protocol streams themselves — an `'error'` event on process.stdout (one line
 *       on stderr, naming it) or process.stderr (no line: there is nowhere left to write
 *       it), or an uncaught error / rejection whose `code` is EPIPE, ERR_STREAM_DESTROYED
 *       or ERR_STREAM_WRITE_AFTER_END, or whose `syscall` is `write`, WHILE one of those
 *       two streams is destroyed, errored or ended. The client is gone; there is nobody
 *       to serve and nowhere to report. (Treating this as "report and continue" is a
 *       loop: the report is itself a write to a dead stream, which fails, which is
 *       reported… at 100% CPU, for ever.)
 *     - a stack overflow (`RangeError: Maximum call stack size exceeded`) and an
 *       out-of-memory error: the process is no longer in a state worth trusting.
 *   NOT FATAL (reported on stderr, by kind, with the stack; the server keeps serving):
 *     - every other uncaught exception and unhandled rejection — including a failed write
 *       of the project's OWN (#278: a config hitting ENOSPC on its own file, an EPIPE
 *       from a pipe it opened) while both protocol streams are alive. Until #278 any
 *       error with `syscall: 'write'` ended the server. A read-only detector holds no
 *       state a half-finished call could corrupt: every call re-reads the project.
 *
 * Reports are rate-limited, twice over. Per error: the first `REPORT_FIRST` occurrences of
 * one error (same kind, same type, same stack FRAMES — the message is not part of it,
 * #278: `throw new Error('x' + n++)` is one error thrown again, not a new one each time)
 * are printed in full; after that they are counted, and the count is printed at most once
 * per `REPEAT_SUMMARY_MS`. And in all: at most `REPORT_CEILING` lines per
 * `REPEAT_SUMMARY_MS` window, whatever the errors are; the lines over it are counted, and
 * one line at the end of the window says how many were not printed (#278 — errors with a
 * different stack each time, e.g. from `eval`, are otherwise each "new"). A config that
 * throws from a `setInterval(…, 5)` must not write megabytes. The report can never
 * re-enter the guard: the write is wrapped, and a write that fails asynchronously arrives
 * as a stream `'error'`, which is fatal.
 *
 * `report` / `exit` / `streams` / `windowMs` (the `REPEAT_SUMMARY_MS` window) are injectable
 * for tests. Returns a function that removes
 * everything this installed.
 */
export const REPORT_FIRST = 3
export const REPEAT_SUMMARY_MS = 10_000
export const REPORT_CEILING = 10
const MAX_TRACKED_ERRORS = 100
const DEAD_STREAM_CODES = new Set(['EPIPE', 'ERR_STREAM_DESTROYED', 'ERR_STREAM_WRITE_AFTER_END'])

/** A protocol stream that can no longer be written: the client end is gone. */
const isDead = (stream) => !!(stream && (stream.destroyed || stream.errored || stream.writableEnded))

/** Why `error` must end the server, or `null` when it is to be reported and survived.
 *  `streams` are the protocol streams (stdout, stderr): a failed write is fatal only while
 *  one of them is dead — otherwise it was a write of the project's own (#278). */
export function fatalReason(error, streams = [process.stdout, process.stderr]) {
  if (error && typeof error === 'object') {
    if ((DEAD_STREAM_CODES.has(error.code) || error.syscall === 'write') && streams.some(isDead)) return 'the client end of the stdio streams is gone'
    const message = String(error.message ?? '')
    if (error instanceof RangeError && /Maximum call stack size exceeded/.test(message)) return 'stack overflow'
    if (error.code === 'ERR_WORKER_OUT_OF_MEMORY' || error.code === 'ERR_MEMORY_ALLOCATION_FAILED' || /out of memory|allocation failed/i.test(message)) return 'out of memory'
  }
  return null
}

export function installLastResortGuard({
  report = (line) => process.stderr.write(line + '\n'),
  exit = (code) => process.exit(code),
  streams = [process.stdout, process.stderr],
  windowMs = REPEAT_SUMMARY_MS,
} = {}) {
  const describe = (e) => (e && typeof e === 'object' && e.stack ? String(e.stack) : String(e))
  let reporting = false
  const say = (line) => {
    if (reporting) return // a report that throws synchronously must not report itself
    reporting = true
    try { report(line) } catch { /* nowhere to say it */ } finally { reporting = false }
  }
  // #278 — the ceiling over every non-fatal line: `REPORT_CEILING` per window, the rest
  // counted and summed up in one line when the window closes.
  let windowLines = 0, overCeiling = 0, windowTimer = null
  const closeWindow = () => {
    windowTimer = null
    const dropped = overCeiling
    windowLines = 0
    overCeiling = 0
    if (dropped) say(`dna mcp: ${dropped} more error report line(s) were not printed in the last ${windowMs / 1000} s — at most ${REPORT_CEILING} are printed per ${windowMs / 1000} s, whatever the errors`)
  }
  const sayCapped = (line) => {
    if (!windowTimer) { windowTimer = setTimeout(closeWindow, windowMs); windowTimer.unref?.() }
    if (windowLines >= REPORT_CEILING) { overCeiling++; return }
    windowLines++
    say(line)
  }
  const tracked = new Map() // kind + type + stack frames → { seen, pending, timer, first }
  const summarize = (key) => {
    const t = tracked.get(key)
    if (!t) return
    t.timer = null
    if (t.pending) sayCapped(`dna mcp: the same ${t.kind} occurred ${t.pending} more time(s) — not printed each time; ${t.seen} in all so far: ${t.first}`)
    t.pending = 0
  }
  /** What makes two errors "the same one": kind, type and the stack's frames — not the
   *  message (#278). A value with no frames (a rejected string) is keyed by its text. */
  const keyOf = (kind, error, text) => {
    const lines = text.split('\n')
    const firstFrame = lines.findIndex((l) => /^\s+at /.test(l))
    if (firstFrame < 0) return `${kind}\n${text}`
    return `${kind}\n${error?.constructor?.name ?? ''}\n${lines.slice(firstFrame).join('\n')}`
  }
  const handle = (kind, error) => {
    const why = fatalReason(error, streams)
    if (why) {
      say(`dna mcp: ${kind} — fatal (${why}); the server is exiting:\n${describe(error)}`)
      return exit(1)
    }
    const text = describe(error)
    const key = keyOf(kind, error, text)
    let t = tracked.get(key)
    if (!t) {
      if (tracked.size >= MAX_TRACKED_ERRORS) { const oldest = tracked.keys().next().value; clearTimeout(tracked.get(oldest).timer); tracked.delete(oldest) }
      t = { kind, seen: 0, pending: 0, timer: null, first: text.split('\n')[0] }
      tracked.set(key, t)
    }
    t.seen++
    if (t.seen <= REPORT_FIRST) return sayCapped(`dna mcp: ${kind} — reported, not fatal; the server is still running:\n${text}`)
    if (t.seen === REPORT_FIRST + 1) sayCapped(`dna mcp: the same ${kind} keeps occurring — from here it is counted, and the count printed at most every ${windowMs / 1000} s: ${t.first}`)
    t.pending++
    if (!t.timer) { t.timer = setTimeout(() => summarize(key), windowMs); t.timer.unref?.() }
  }
  const onRejection = (reason) => handle('unhandled promise rejection', reason)
  const onException = (error) => handle('uncaught exception', error)
  // With a listener, a failed write to these is an event here rather than an uncaught
  // exception — and it means the same thing either way: the client is gone. #278 — when it
  // is stdout that failed, stderr may still take one line saying so; when it is stderr,
  // there is nowhere left to say anything.
  const onStreamError = (stream) => (error) => {
    if (stream === streams[0]) say(`dna mcp: the protocol stream (stdout) failed${error?.code ? ` (${error.code})` : ''} — the client has stopped reading; the server is exiting`)
    exit(1)
  }
  const streamListeners = streams.map((stream) => [stream, onStreamError(stream)])
  process.on('unhandledRejection', onRejection)
  process.on('uncaughtException', onException)
  for (const [stream, listener] of streamListeners) stream.on('error', listener)
  return () => {
    process.off('unhandledRejection', onRejection)
    process.off('uncaughtException', onException)
    for (const [stream, listener] of streamListeners) stream.off('error', listener)
    for (const t of tracked.values()) clearTimeout(t.timer)
    tracked.clear()
    clearTimeout(windowTimer)
  }
}

/**
 * Issue #261 — exit when the client has gone. The SDK's stdio transport listens for
 * `data` and `error` on stdin and does nothing when stdin ENDS, which is how a client
 * that exits (or is killed) shows up. Until the guard above existed the process then
 * simply ran out of work, or died on the first write to the closed pipe; a server that
 * survives errors has to decide this for itself, or project code that keeps a timer
 * alive keeps an orphaned server alive with it.
 *
 * Not immediately: `printf '<requests>' | dna mcp` ends stdin straight after the
 * requests and is still owed the answers. So the server exits once stdin has ended AND
 * no tool call is in flight, after what it has written to stdout has been handed over.
 * (If the reader is gone as well, that write fails, and the stream error is fatal.)
 *
 * Issue #326 — a last line with no newline after it is not a request the transport ever
 * sees (it only reads whole lines). `unterminated()` (see `trackUnterminatedLine`) says
 * whether stdin ended in the middle of one; if so, the server names it on stderr in one
 * line and exits 1 instead of 0, once the calls before it are answered. It is NOT
 * processed: it may be a request cut off by a client that died mid-write, and answering
 * a guess at it would be worse than saying it was not answered.
 *
 * `server` is wrapped so every tool handler is counted in and out; returns the wrapper to
 * register tool groups on.
 */
export function exitWhenClientGone(server, { stdin = process.stdin, stdout = process.stdout, stderr = process.stderr, exit = (code) => process.exit(code), unterminated = () => null } = {}) {
  let inFlight = 0, gone = false
  const leaveIfIdle = () => {
    if (!gone || inFlight > 0) return
    // one turn: the SDK writes a call's answer after the handler's promise settles
    setImmediate(() => {
      if (inFlight > 0) return
      const tail = unterminated()
      const leave = () => {
        if (!tail) return exit(0)
        try { stderr.write(unterminatedLine(tail) + '\n', () => exit(1)) } catch { exit(1) }
      }
      try { stdout.write('', leave) } catch { leave() }
    })
  }
  const onGone = () => { gone = true; leaveIfIdle() }
  stdin.once('end', onGone)
  stdin.once('close', onGone)
  return new Proxy(server, {
    get(target, prop) {
      if (prop !== 'tool') { const value = Reflect.get(target, prop); return typeof value === 'function' ? value.bind(target) : value }
      return (...args) => {
        const handler = args.pop()
        return target.tool(...args, async (...callArgs) => {
          inFlight++
          try { return await handler(...callArgs) } finally { inFlight--; leaveIfIdle() }
        })
      }
    },
  })
}

/**
 * Issue #326 — watch stdin for a last line that never got its newline. Returns a function
 * that, once stdin has ended, gives `{ bytes, start }` for the text after the last newline
 * when that text is more than whitespace (`start`: its first characters, for the stderr
 * line), else `null`. Only the tail is tracked: its length, and at most `START_CHARS` of
 * it, never the whole line.
 */
const START_CHARS = 60
export function trackUnterminatedLine(stdin = process.stdin) {
  let bytes = 0, start = Buffer.alloc(0), content = false
  stdin.on('data', (chunk) => {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
    const nl = buf.lastIndexOf(0x0a)
    const rest = nl < 0 ? buf : buf.subarray(nl + 1)
    if (nl >= 0) { bytes = 0; start = Buffer.alloc(0); content = false }
    bytes += rest.length
    if (start.length < START_CHARS * 4) start = Buffer.concat([start, rest.subarray(0, START_CHARS * 4 - start.length)])
    if (!content) for (const b of rest) if (b !== 0x20 && b !== 0x09 && b !== 0x0d) { content = true; break }
  })
  return () => {
    if (!content) return null
    const text = start.toString('utf8').replace(/\uFFFD+$/, '')
    return { bytes, start: [...text].slice(0, START_CHARS).join('') }
  }
}

/** The one stderr line for a last line stdin ended without a newline after. */
export function unterminatedLine({ bytes, start }) {
  return `dna mcp: stdin ended in the middle of a line — ${bytes} byte(s) after the last newline (starting ${JSON.stringify(start)}) were not processed: every request must end with a newline; the server is exiting`
}

/**
 * Issue #278 (item 3) — stdout is the protocol stream. Project code the server executes (a
 * theme config's top level, a theme section function (#277), a timer either starts) called
 * `console.*` / `process.stdout.write` whenever it liked, and each line landed on the
 * JSON-RPC stream as a line that is not JSON. So for the life of the server
 * `process.stdout.write` is replaced with a write to stderr (`console.log` goes through it),
 * and the transport alone gets the real write, through the returned stream.
 *
 * Issue #326 — the tool groups no longer replace `console.log` to keep dna's own output
 * off stdout: that output goes through `dnaLog` to a per-call sink (core/output.mjs), so
 * project `console.*` reaches stderr here during a call as well, with calls overlapping.
 *
 * What this does NOT cover (README, "MCP server"):
 *   - writes that bypass `process.stdout.write`: `fs.writeSync(1, …)`,
 *     `process.stdout._write`, a child process with stdio `'inherit'`;
 *   - with stderr closed by the client, a redirected write fails, which is a stderr
 *     `'error'` and ends the server with exit 1 and no line.
 *
 * Returns `{ protocol, restore }`: `protocol` is `stdout` with its own `write`, for the
 * transport and for the flush on exit; `restore()` undoes the redirect (tests).
 */
export function reserveStdoutForProtocol({ stdout = process.stdout, stderr = process.stderr } = {}) {
  // #494 — the one implementation, in core/output.mjs: `dna check --json` reserves stdout for its document the same way
  return reserveStdout({ stdout, stderr })
}

/**
 * Issue #278 (item 10) — the SDK's stdio transport (>= 1.30.0) holds at most 10 MB of one
 * unfinished line. Past that it reports the error (`onerror`) and closes itself (`onclose`):
 * it stops reading stdin and pauses it. Nothing else then holds the event loop, so the
 * server used to exit 0 with nothing on stderr, while the client's stdin was still open —
 * and the request, and every one after it, went unanswered with no reason given.
 *
 * Through the SDK's own hooks, without patching it: `Protocol` forwards the transport's
 * `onerror` and `onclose` to `server.onerror` / `server.onclose`. The transport closes
 * itself in only one place — reading a chunk failed — and calls `onerror` with the reason
 * immediately before `close()`, in the same synchronous run. So an `onclose` that arrives
 * while that error is still the latest (it is cleared on the next turn) is that failure;
 * an `onclose` with none is a close nobody here asked for either. Both end the server with
 * one line on stderr and exit 1. Every other transport error (a line that is not JSON, a
 * message that is not JSON-RPC) is answered or dropped by the SDK as before and is not
 * fatal. `stderr` / `exit` are injectable for tests.
 */
export function exitWhenTransportCloses(protocolServer, { stderr = process.stderr, exit = (code) => process.exit(code) } = {}) {
  let lastError = null
  const previousError = protocolServer.onerror
  const previousClose = protocolServer.onclose
  protocolServer.onerror = (error) => {
    previousError?.(error)
    lastError = error
    setImmediate(() => { if (lastError === error) lastError = null })
  }
  protocolServer.onclose = () => {
    previousClose?.()
    const reason = lastError ? String(lastError.message ?? lastError) : null
    const line = reason && /exceeded maximum size/i.test(reason)
      ? `dna mcp: a request exceeded the stdio transport's limit (${reason}) — the transport has stopped reading, so neither that request nor any after it can be answered; the server is exiting`
      : `dna mcp: the stdio transport closed${reason ? ` after an error reading a request (${reason})` : ''} — nothing more can be answered; the server is exiting`
    let done = false
    const leave = () => { if (!done) { done = true; exit(1) } }
    try { stderr.write(line + '\n', leave) } catch { leave() }
    setTimeout(leave, 1000).unref?.()
  }
}

/** What the notice says happened — one sentence per cause, each true of that cause only. */
export function rootsNotice(dir, cause) {
  const why = {
    'no-answer': () => `the client declared workspace roots but did not answer the roots request within ${cause.ms / 1000} s`,
    error: () => `the client answered the roots request with an error (${cause.code}: ${cause.message})`,
    empty: () => 'the client reported no workspace roots',
    invalid: () => 'the client replied to the roots request with something that is not a list of roots',
    unusable: () => cause.uri === undefined ? "the client's first workspace root has no uri"
      : typeof cause.uri !== 'string' ? `the client's first workspace root has a uri that is not a string (${JSON.stringify(cause.uri) ?? String(cause.uri)})`
        : `the client's first workspace root (${cause.uri}) is not a local file path`,
    'not-a-directory': () => `the client's first workspace root (${cause.uri}) names ${cause.path}, which is not a directory on this machine`,
  }[cause.kind]()
  return `dna mcp: this ran on ${dir}, the server's working directory, because ${why}. That may not be the project meant. Pass \`cwd\` or start the server with --cwd to name it.`
}

/**
 * Issue #287 — a tool that ran on the server's working directory because a client that
 * declared `roots` had not sent them says so, in one extra text item, in this one place.
 * Without it the result looks like any other and may be a pass for the wrong project. Only
 * a call that actually used the unanswered fallback gets it (never `--cwd`, a `cwd`
 * argument, a root from the client, or a client that never declared `roots`).
 */
export function noteUnansweredRoots(server) {
  return new Proxy(server, {
    get(target, prop) {
      if (prop !== 'tool') { const value = Reflect.get(target, prop); return typeof value === 'function' ? value.bind(target) : value }
      return (...args) => {
        const handler = args.pop()
        return target.tool(...args, async (...callArgs) => {
          const call = { root: null, cause: null }
          const result = await fallbackNotice.run(call, () => handler(...callArgs))
          if (call.root && Array.isArray(result?.content)) result.content.push({ type: 'text', text: rootsNotice(call.root, call.cause) })
          return result
        })
      }
    },
  })
}

/**
 * Issue #278 (item 6) — every tool call gets one verdict per theme config: the model builds
 * of one call (one per `dna_check` step) all see the config loaded, or all see the same
 * load error, however long the call takes (`withOneConfigVerdict`, core/config-import.mjs).
 */
export function oneConfigVerdictPerCall(server) {
  return new Proxy(server, {
    get(target, prop) {
      if (prop !== 'tool') { const value = Reflect.get(target, prop); return typeof value === 'function' ? value.bind(target) : value }
      return (...args) => {
        const handler = args.pop()
        return target.tool(...args, (...callArgs) => withOneConfigVerdict(() => handler(...callArgs)))
      }
    },
  })
}

/**
 * Issue #710 — `dna mcp --no-exec-config` is a ceiling. The execution itself is refused in one
 * place below every tool (core/exec-config.mjs `execConfigEnabled`: a call's `true` reads as
 * `false` under the flag), so the call still runs, with execution off, and loses no work. This
 * says so: a call whose arguments ask for `execConfig: true` on such a server gets one extra text
 * item, `EXEC_CONFIG_CEILING_NOTICE`. Like the roots notice, it is pushed inside the handler that
 * `runnableResults` wraps, so it goes through the same command rewrite and escape as every other
 * text item. Every tool registered on the server is wrapped, so a new tool that takes
 * `execConfig` gets both without code of its own.
 */
export function noteExecConfigCeiling(server, ceiling = execConfigCeiling) {
  return new Proxy(server, {
    get(target, prop) {
      if (prop !== 'tool') { const value = Reflect.get(target, prop); return typeof value === 'function' ? value.bind(target) : value }
      return (...args) => {
        const handler = args.pop()
        return target.tool(...args, async (...callArgs) => {
          const result = await handler(...callArgs)
          if (callArgs[0]?.execConfig === true && !ceiling() && Array.isArray(result?.content)) result.content.push({ type: 'text', text: EXEC_CONFIG_CEILING_NOTICE })
          return result
        })
      }
    },
  })
}

/** #675 — a printed command is written as it runs in the project (`npx --no @calibrate-ds/dna …` when dna is a local install, #686).
 *  #704 — and every text result is escaped (`escapeOutput`: no control but a line break and a tab, no
 *  bidi or other format character, raw): the client reads a repository's file name as `\u202e`, as
 *  `dna check --json` writes it, never as the character. A JSON text stays the same JSON. */
export function runnableResults(server, rootOf = () => process.cwd()) {
  return new Proxy(server, {
    get(target, prop) {
      if (prop !== 'tool') { const value = Reflect.get(target, prop); return typeof value === 'function' ? value.bind(target) : value }
      return (...args) => {
        const handler = args.pop()
        return target.tool(...args, async (...callArgs) => {
          const result = await handler(...callArgs)
          const root = rootOf()
          if (!result || !Array.isArray(result.content)) return result
          return { ...result, content: result.content.map((c) => (c && c.type === 'text' && typeof c.text === 'string' ? { ...c, text: escapeOutput(runnable(c.text, root)) } : c)) }
        })
      }
    },
  })
}

/**
 * @param {import('./registry.mjs').MCPToolGroup[]} toolGroups
 * @param {string} version
 * @param {string} [explicitCwd]
 */
export async function startMCPServer(toolGroups, version, explicitCwd) {
  // Explicit cwd wins — set before any tool call can trigger resolveCwd().
  explicitRoot = explicitCwd || null
  resolved = null
  inflight = null

  const server = new McpServer({ name: 'dna', version })
  mcpServerRef = server
  // The client's workspace changed: forget the answer, ask again on the next call.
  server.server.setNotificationHandler(RootsListChangedNotificationSchema, () => { generation++; resolved = null })

  // #278 — stdout belongs to the transport from here on; `process.stdout.write` goes to
  // stderr (see `reserveStdoutForProtocol` for what that does not cover).
  const { protocol } = reserveStdoutForProtocol()
  let unterminated = () => null // #326 — set once the transport is reading stdin, below
  const counted = exitWhenClientGone(noteUnansweredRoots(noteExecConfigCeiling(runnableResults(oneConfigVerdictPerCall(server), () => explicitRoot || resolved?.root || process.cwd()))), { stdout: protocol, unterminated: () => unterminated() })
  for (const group of toolGroups) {
    group.register(counted, buildContext)
  }

  installLastResortGuard()
  const transport = new StdioServerTransport(process.stdin, protocol)
  await server.connect(transport)
  // After `connect`: a 'data' listener added before the transport's own would start stdin
  // flowing before the transport listens. Nothing is read from stdin until a later turn.
  unterminated = trackUnterminatedLine(process.stdin)
  exitWhenTransportCloses(server.server)
}
