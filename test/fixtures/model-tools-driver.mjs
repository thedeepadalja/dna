// Run by test/config-import-no-write.test.mjs (issue #260) in a child process, so the
// fs-write spy can be preloaded: calls every MCP tool that builds the token model (or
// loads the theme config) against the project in argv[2], plus `buildModel` itself, and
// prints one JSON object on stdout. Everything the tools log goes to stderr.
import { buildModel, loadConfig } from '../../core/index.mjs'
import { checkToolGroup } from '../../mcp/tools/check-tools.mjs'
import { startToolGroup } from '../../mcp/tools/start-tools.mjs'
import { doctorToolGroup } from '../../mcp/tools/doctor-tools.mjs'
import { resolveToolGroup } from '../../mcp/tools/resolve-tools.mjs'

const root = process.argv[2]
const print = console.log
console.log = (...a) => console.error(...a)

const tools = {}
const server = { tool: (name, _d, _s, handler) => { tools[name] = handler } }
for (const g of [checkToolGroup, startToolGroup, doctorToolGroup, resolveToolGroup]) g.register(server, async () => ({ root }))
const payload = async (name, args) => JSON.parse((await tools[name]({ cwd: root, ...args })).content[0].text)

const out = {}
out.check = await payload('dna_check', { audit: true, only: ['lint'] })
out.preview = await payload('dna_start_preview', { force: true })
out.doctor = await payload('dna_doctor', {})
out.resolve = await payload('dna_resolve', { value: '20px' })
const model = await buildModel(loadConfig(root), root)
out.model = {
  tokenConfig: model.tokenConfig,
  fontTokens: Object.fromEntries(model.fontTokens),
  spacingScale: model.spacingScale ? [...model.spacingScale].sort((a, b) => a - b) : null,
  colorTokens: [...model.colorTokens].sort(),
}
print(JSON.stringify(out))
