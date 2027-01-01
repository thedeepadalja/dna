/**
 * Child for test/script-kind.test.mjs (#397): calls the `dna_doctor` MCP tool for the project in
 * `cwd` and prints its `unscanned-styles` check as JSON. Run under fixtures/absent-ts-loader.mjs
 * to see the check as it is while `typescript` cannot be found.
 */
import { doctorToolGroup } from '../../mcp/tools/doctor-tools.mjs'

const root = process.cwd()
const tools = {}
doctorToolGroup.register({ tool: (name, _d, _s, handler) => { tools[name] = handler } }, async () => ({ root }))
const out = JSON.parse((await tools.dna_doctor({ cwd: root })).content[0].text)
console.log(JSON.stringify(out.checks.find((c) => c.id === 'unscanned-styles') ?? null))
process.exit(0)
