/**
 * Runs inside a child process with `fake-ts-loader.mjs` registered (typescript present
 * but API-incompatible — same technique as skipped-resolver-report.test.mjs), so the
 * real `dna_check` MCP handler goes through a genuine skipped-file run instead of a
 * mocked flag. Builds a small on-disk project with only a .tsx file in scope (no CSS,
 * matching skipped-resolver-report.test.mjs's 'tsx-only' mode), calls the MCP tool
 * exactly as an MCP client would, and reports the parsed JSON payload back to the
 * parent process (which has the REAL typescript loaded) as JSON on stdout.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-mcp-skipped-'))
fs.mkdirSync(path.join(tmp, 'components'), { recursive: true })
fs.writeFileSync(
  path.join(tmp, 'components', 'Button.tsx'),
  '/** A clickable button. */\nexport function Button({ label }) { return <button className="p-4">{label}</button> }\n',
)
fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['components'] }, null, 2))

function fakeServer() {
  const tools = {}
  return { tools, tool: (name, _description, _schema, handler) => { tools[name] = handler } }
}

const results = {}
try {
  const { checkToolGroup } = await import('../../mcp/tools/check-tools.mjs')
  const server = fakeServer()
  checkToolGroup.register(server, async () => ({ root: tmp }))
  const res = await server.tools.dna_check({ audit: true, cwd: tmp })
  results.payload = JSON.parse(res.content[0].text)
} catch (err) {
  results.threw = true
  results.message = err.message
} finally {
  fs.rmSync(tmp, { recursive: true, force: true })
}

process.stdout.write(JSON.stringify(results))
