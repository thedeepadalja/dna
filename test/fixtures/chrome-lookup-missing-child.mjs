/**
 * Child process for test/rendered-chrome-lookup.test.mjs (issue #353): runs the
 * "puppeteer-core is not installed" cases in a process that has never imported (or failed
 * to import) puppeteer-core before the test planted a stub. Node 18 caches a FAILED import
 * for the life of the process, so the parent cannot probe for the package and plant a stub
 * afterwards. Usage: node chrome-lookup-missing-child.mjs <project root>. Prints one JSON
 * object on stdout.
 */
import { runRendered } from '../../render/rendered.mjs'
import { checkToolGroup } from '../../mcp/tools/check-tools.mjs'

const root = process.argv[2]

async function capture(fn) {
  const orig = console.log
  let output = ''
  console.log = (...a) => { output += a.join(' ') + '\n' }
  let ret
  try { ret = await fn() } finally { console.log = orig }
  return { ret, output }
}

const out = {}
out.asked = await capture(() => runRendered({ root, audit: true, chromeCandidates: [], requested: true }))
out.plain = await capture(() => runRendered({ root, audit: true, chromeCandidates: [] }))
const tools = {}
checkToolGroup.register({ tool: (name, _d, _s, handler) => { tools[name] = handler } }, async () => ({ root }))
const mcp = async (extra) => JSON.parse((await tools.dna_check({ audit: true, cwd: root, ...extra })).content[0].text)
out.viaOnly = await mcp({ only: ['render'] })
out.viaLint = await mcp({ only: ['lint', 'render'] })
out.viaAll = await mcp({})
process.stdout.write(JSON.stringify(out))
