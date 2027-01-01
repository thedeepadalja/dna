/**
 * dna's OWN printed output — the progress and finding lines `dna check` / `dna inventory` /
 * `dna similar` / `check:cn` / `check:rendered` / `check:manifest` print — goes through
 * `dnaLog`, never `console.log` directly.
 *
 * Without a sink, `dnaLog(...args)` IS `console.log(...args)` (looked up at call time, so a
 * test that replaces `console.log` still sees every line): the CLI's output is unchanged.
 *
 * Issue #326 — the MCP tools call the same functions and must not print to stdout, the
 * protocol stream. Until #326 each tool replaced the global `console.log` for the length of
 * a call and put it back after. That also swallowed or captured the PROJECT's `console.log`
 * (a theme config, a cn() helper, a timer either starts) and, with calls overlapping, could
 * put one call's lines in another's result or leave `console.log` replaced for good. Now a
 * tool runs the function under `withOutputSink(sink, fn)`: every `dnaLog` line of THAT call
 * goes to its sink (keyed on the async context, so overlapping calls each get their own),
 * and `console.log` itself is never touched — project output goes where it always would
 * (in `dna mcp`, stderr: see `reserveStdoutForProtocol`).
 *
 * The async context also reaches a timer project code starts during the call, but project
 * code calls `console.log`, not `dnaLog`, so it is never captured.
 *
 * The one way to lose a line: a `dnaLog` call from a timer (or other callback) that dna
 * code starts INSIDE a captured call and that fires AFTER the call has ended goes to that
 * call's sink, which nobody reads any more — the line is lost. No dna code does this today;
 * do not start one (print before the function returns, or carry the text in its result).
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import { StringDecoder } from 'node:string_decoder'
import { escapeOutput } from './safe-read.mjs'

export { escapeOutput }

const sinks = new AsyncLocalStorage()

/** Print a line of dna's own output: to the current call's sink, else `console.log`. #704: a
 *  string argument is escaped first (`escapeOutput`), so a name from the repository — a file name
 *  with ESC[2K or U+202E — reaches neither the terminal nor an MCP result raw. */
export function dnaLog(...args) {
  const shown = args.map((a) => (typeof a === 'string' ? escapeOutput(a) : a))
  const sink = sinks.getStore()
  if (sink) sink(shown)
  else console.log(...shown)
}

/** #704 — the most code points a value echoed in a line keeps: a longer run with no space in it
 *  (a 20,000-digit `padding:`) is cut there and ends `…`. */
export const ECHO_CAP = 80
/** `text` with every run of more than `ECHO_CAP` non-space characters cut to its first `ECHO_CAP` and `…`. */
export const capEcho = (text) => String(text).replace(new RegExp(`\\S{${ECHO_CAP + 1},}`, 'gu'), (run) => `${Array.from(run).slice(0, ECHO_CAP).join('')}…`)

const UTF8 = new Set([undefined, null, 'utf8', 'utf-8', 'UTF8', 'UTF-8'])
const ownWrites = new WeakMap()

/**
 * #704 — escape at the sink. Every write to `stdout` and `stderr` (so every `console.*`, `dnaLog`,
 * doctor line, hook line, --json document and MCP message) goes out through `escapeOutput`: no C0 or
 * C1 control but a line break and a tab, no format (bidi) character and no U+2028/U+2029 reaches the
 * terminal raw, whichever call site printed a repository's file name. JSON text stays JSON (see
 * `escapeOutput`). A Buffer is decoded as UTF-8 (a character split between two writes is kept whole).
 * Text written in another encoding (`'hex'`, `'base64'`) is left as it is: no dna code writes one.
 * dna prints no escape sequence of its own (no colour); the one writer that needs them, the
 * readline prompt of `ttyAsker` (core/consent.mjs), writes through `unguarded(stdout)`.
 * Run once, by bin/dna.mjs, before anything is printed; a second call does nothing.
 */
export function guardOutputStreams(streams = [process.stdout, process.stderr]) {
  for (const stream of streams) {
    if (!stream || ownWrites.has(stream)) continue
    const own = stream.write
    ownWrites.set(stream, own)
    const decoder = new StringDecoder('utf8')
    stream.write = function escapedWrite(chunk, encoding, callback) {
      if (typeof encoding === 'function') { callback = encoding; encoding = undefined }
      if (typeof chunk === 'string' && UTF8.has(encoding)) return own.call(this, escapeOutput(chunk), 'utf8', callback)
      if (chunk instanceof Uint8Array) return own.call(this, escapeOutput(decoder.write(Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength))), 'utf8', callback)
      return own.call(this, chunk, encoding, callback)
    }
  }
}

/** `stream` with the write it had before `guardOutputStreams` (itself when it was never guarded):
 *  for readline's prompt, whose cursor and line-editing sequences are its own, not a repository's. */
export function unguarded(stream) {
  const own = ownWrites.get(stream)
  if (!own) return stream
  return new Proxy(stream, {
    get(target, prop) {
      if (prop === 'write') return own.bind(target)
      const value = Reflect.get(target, prop)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}

/**
 * Run `fn` with every `dnaLog` call made in its async context handed to `sink(args)` (the
 * arguments as given) instead of printed.
 * @template T
 * @param {(args: unknown[]) => void} sink
 * @param {() => T} fn
 * @returns {T}
 */
export function withOutputSink(sink, fn) {
  return sinks.run(sink, fn)
}

/**
 * Reserve stdout for one writer. For as long as it is reserved, `stdout.write` (and so
 * `console.log`, and `dnaLog` with no sink) writes to stderr instead; the returned `protocol`
 * is `stdout` with its own, real `write`. `restore()` puts `stdout.write` back.
 *
 * Used by `dna mcp` (stdout is the JSON-RPC stream: `reserveStdoutForProtocol`,
 * mcp/server.mjs) and, issue #494, by `dna check --json` (stdout holds the JSON document
 * alone: dna's own human lines, and anything a project's theme config or cn() helper
 * prints, go to stderr). Not covered: writes that bypass `process.stdout.write`
 * (`fs.writeSync(1, …)`, a child process with stdio `'inherit'`).
 */
export function reserveStdout({ stdout = process.stdout, stderr = process.stderr } = {}) {
  const ownWrite = stdout.write
  const protocolWrite = ownWrite.bind(stdout)
  const protocol = new Proxy(stdout, {
    get(target, prop) {
      if (prop === 'write') return protocolWrite
      const value = Reflect.get(target, prop)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  stdout.write = function redirectedToStderr(chunk, encoding, callback) { return stderr.write(chunk, encoding, callback) }
  return { protocol, restore: () => { stdout.write = ownWrite } }
}
