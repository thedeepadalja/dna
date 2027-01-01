/**
 * A real `dna mcp` server on a real stdio transport, for the tests that are about the
 * PROCESS (issue #261): does it re-read a file edited while it runs, and is it still alive
 * after a call. The other MCP tests call the tool handlers in-process, which cannot see
 * either — Node's module cache and an unhandled rejection both belong to the process.
 *
 * Newline-delimited JSON-RPC, as the MCP stdio transport defines it. No SDK client: the
 * test must be able to see the child exit, and to tell "no answer" from "an error answer".
 */
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const DNA_BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'bin', 'dna.mjs')

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** Start `dna mcp --cwd=<cwd>` and complete the MCP handshake.
 *
 *  Issue #287 — the client side of the handshake is configurable: `explicitCwd: false`
 *  starts the server WITHOUT `--cwd` (its working directory is then `processCwd`, default
 *  `cwd`); `capabilities` is what `initialize` declares; `onServerRequest(message)` answers
 *  a request the SERVER sends (`roots/list`) — return the `result`, `{ error }` for a
 *  JSON-RPC error, or nothing to stay silent as a client that never replies. Every such
 *  request is recorded in `session.serverRequests`. */
export async function startSession(cwd, { nodeArgs = [], env = {}, explicitCwd = true, processCwd = cwd, capabilities = {}, onServerRequest, serverArgs = [] } = {}) {
  // #710 — `serverArgs`: more `dna mcp` flags (`--no-exec-config`)
  const argv = [...nodeArgs, DNA_BIN, 'mcp', ...(explicitCwd ? [`--cwd=${cwd}`] : []), ...serverArgs]
  const child = spawn(process.execPath, argv, { cwd: processCwd, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, ...env } })
  let buffered = '', stderr = '', exited = null, nextId = 0
  const serverRequests = []
  const stray = [] // issue #278 — stdout lines that are not JSON-RPC messages
  const waiting = new Map()
  /** Answer a request the server sent — now, or later (a client that answers late). */
  const reply = (message, answer) => {
    const body = answer && answer.error ? { error: answer.error } : { result: answer }
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, ...body }) + '\n')
  }
  // utf8 decoding across chunks: a multibyte character split between two chunks must not become U+FFFD
  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  child.stdout.on('data', (chunk) => {
    buffered += chunk
    for (let nl = buffered.indexOf('\n'); nl >= 0; nl = buffered.indexOf('\n')) {
      const line = buffered.slice(0, nl)
      buffered = buffered.slice(nl + 1)
      if (!line.trim()) continue
      let message
      try { message = JSON.parse(line) } catch { stray.push(line); continue }
      if (message.method && message.id != null) {
        serverRequests.push(message)
        const answer = onServerRequest?.(message)
        if (answer !== undefined) reply(message, answer)
        continue
      }
      const resolve = message.id != null && waiting.get(message.id)
      if (resolve) { waiting.delete(message.id); resolve(message) }
    }
  })
  child.stderr.on('data', (chunk) => { stderr += chunk })
  child.stdin.on('error', () => {})
  child.on('exit', (code, signal) => {
    exited = { code, signal }
    for (const resolve of waiting.values()) resolve({ exited })
    waiting.clear()
  })
  const request = (method, params, timeoutMs = 60000) => new Promise((resolve) => {
    if (exited) return resolve({ exited })
    const id = ++nextId
    const timer = setTimeout(() => { waiting.delete(id); resolve({ timeout: true }) }, timeoutMs)
    waiting.set(id, (message) => { clearTimeout(timer); resolve(message) })
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
  })
  const session = {
    /** `{ code, signal }` once the server process has exited, else `null`. */
    exited: () => exited,
    stderr: () => stderr,
    /** Every line on the server's stdout that did not parse as JSON (issue #278). */
    strayStdout: () => stray,
    /** Every request the server sent the client (issue #287), in order. */
    serverRequests,
    /** Answer one of `serverRequests` later: a `result`, or `{ error }`. */
    reply,
    /** Send a notification to the server (issue #287: `notifications/roots/list_changed`). */
    notify: (method, params = {}) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n'),
    /** Call a tool. Returns `{ payload }` (the tool's JSON), `{ error }` (a JSON-RPC or
     *  tool error), `{ exited }` (the server died before answering) or `{ timeout }`. */
    async call(name, args, timeoutMs) {
      const r = await request('tools/call', { name, arguments: args }, timeoutMs)
      if (r.exited || r.timeout) return r
      if (r.error) return { error: r.error }
      const text = r.result?.content?.[0]?.text
      if (r.result?.isError) return { error: text }
      // `notices`: any text item after the first — what a tool adds beside its JSON (issue #287)
      const notices = (r.result?.content ?? []).slice(1).map((c) => c.text)
      try { return { payload: JSON.parse(text), notices } } catch { return { error: `unparseable tool result: ${text}` } }
    },
    /** Send any request and get the raw JSON-RPC answer (#710: `tools/list`). */
    request,
    /** The server's process id (issue #448). */
    pid: child.pid,
    /** Send the server `signal` and wait for it to go (issue #448): `{ code, signal }`. */
    signal: (signal) => new Promise((resolve) => {
      if (exited) return resolve(exited)
      child.once('exit', (code, sig) => resolve({ code, signal: sig }))
      child.kill(signal)
    }),
    /** Kill the server and wait for it to go. */
    close: () => new Promise((resolve) => {
      if (exited) return resolve()
      child.once('exit', () => resolve())
      child.kill('SIGKILL')
    }),
  }
  const init = await request('initialize', { protocolVersion: '2024-11-05', capabilities, clientInfo: { name: 'dna-test', version: '0' } })
  if (!init.result) { await session.close(); throw new Error(`dna mcp did not initialize: ${JSON.stringify(init)}\n${stderr}`) }
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }) + '\n')
  return session
}
