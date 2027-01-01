/**
 * dna_inventory — `dna inventory` output (the existing component vocabulary: name,
 * props, one-line "use when", file path) as structured MCP data, so an agent can check
 * what already exists before building something new without shelling out and parsing
 * `dna inventory --json`'s stdout.
 *
 * Library-call, not shell-out — same rationale as check-tools.mjs. Wrapped in
 * `silently()` for the same stdio-transport-corruption reason.
 *
 * Detector only — read-only; never writes anything.
 */
import { z } from 'zod'
import { runInventory } from '../../core/index.mjs'
import { silently } from '../silence.mjs'

/** @type {import('../registry.mjs').MCPToolGroup} */
export const inventoryToolGroup = {
  name: 'inventory',
  register(server, getContext) {
    server.tool(
      'dna_inventory',
      "Return dna's current component inventory (name, props, one-line \"use when\" " +
        'description, file path, and `kind`: "component", or "re-export" with the `source` ' +
        'module it comes from) as structured data — the same data `dna inventory ' +
        '--json` prints. Check this before building a new component: a component that ' +
        'looks missing may already exist under a different name. Read-only — this tool ' +
        'never writes anything.',
      {
        cwd: z.string().optional().describe('Absolute path to the project root to inventory. Defaults to the MCP client workspace root, else the server process cwd.'),
      },
      async ({ cwd }) => {
        const root = cwd || (await getContext()).root // an explicit cwd never asks the client for roots (#287)
        const result = await silently(() => runInventory({ root, json: true }))
        const payload = {
          status: result.status,
          count: result.count,
          components: result.components,
          ...(result.message ? { message: result.message } : {}),
          // #331 — what was not listed (a parse error, a too-deep file, an export that is not
          // a component shape, an unexpanded `export *`) and dirs entries that read nothing:
          // the same `skipped` / `missingDirs` `dna inventory --json` prints, absent when empty
          ...(result.skipped ? { skipped: result.skipped } : {}),
          ...(result.missingDirs ? { missingDirs: result.missingDirs } : {}),
          // #330 — the project's own typescript could not be used and dna's was
          ...(result.typescriptNote ? { typescriptNote: result.typescriptNote } : {}),
        }
        return { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }] }
      }
    )
  },
}
