/**
 * Issue #330 — runs the MCP tool handlers of a dna COPY (argv[2]: its package directory)
 * against a project (argv[3]) and prints their payloads as one JSON object. Started by
 * test/ts-project-resolution.test.mjs as a child process, so the copy's modules — and the
 * typescript each lookup finds from them — are the only ones in the process. The process
 * cwd is NOT the project: the tools are given it as `cwd`, as an MCP client's root would be.
 */
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const [dnaDir, project] = process.argv.slice(2)
const load = (rel) => import(pathToFileURL(path.join(dnaDir, rel)).href)

const tools = {}
const fakeServer = { tool: (name, _d, _s, handler) => { tools[name] = handler } }
for (const [file, group] of [
  ['mcp/tools/check-tools.mjs', 'checkToolGroup'], ['mcp/tools/inventory-tools.mjs', 'inventoryToolGroup'],
  ['mcp/tools/similar-tools.mjs', 'similarToolGroup'], ['mcp/tools/doctor-tools.mjs', 'doctorToolGroup'],
  ['mcp/tools/start-tools.mjs', 'startToolGroup'],
]) (await load(file))[group].register(fakeServer, async () => ({ root: project }))

const payload = async (name, args) => JSON.parse((await tools[name]({ cwd: project, ...args })).content[0].text)
const out = {}
try {
  out.check = await payload('dna_check', { audit: true, only: ['lint'] })
  out.checkAgain = await payload('dna_check', { audit: true, only: ['lint'] })
  out.inventory = await payload('dna_inventory', {})
  out.similar = await payload('dna_similar', { audit: true })
  out.doctor = await payload('dna_doctor', {})
  out.preview = await payload('dna_start_preview', { force: true })
  // the lookup is kept per root: the same answer object, not a second import
  const tsc = await load('core/ts-capability.mjs')
  out.sameState = (await tsc.getTypescript(project)) === (await tsc.getTypescript(project))
} catch (e) {
  out.threw = String(e?.stack ?? e)
}
process.stdout.write(JSON.stringify(out))
