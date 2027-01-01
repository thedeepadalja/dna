/**
 * Runs inside a child process started with the fake-ts-loader.mjs registered (see
 * ts-capability.test.mjs), so every `import('typescript')` anywhere in the process sees
 * fake-ts-module.mjs: present, truthy, but missing `ScriptTarget`/`createSourceFile`
 * (TypeScript 7's shape per issue #89). Exercises all three affected entry points and
 * reports back over stdout as JSON — never throws past this boundary; a thrown error is
 * caught and reported as `ok:false` for the parent to fail the assertion on.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// The functions under test print their own tri-state message via console.log; silence
// it here so this process's stdout carries ONLY the final JSON result for the parent.
const realLog = console.log
console.log = () => {}

const results = {}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-incompatible-ts-'))

try {
  const { resolverFor, RESOLVERS } = await import('../../core/resolvers.mjs')
  // #330 — the registry is the running command's: outside a command it is the default,
  // looked up here for the temp project (no typescript of its own, so dna's — the stub).
  const { loadDefaultTypescript } = await import('../../core/ts-capability.mjs')
  await loadDefaultTypescript(tmp)
  // Present-but-incompatible ts must behave exactly like ts absent: no jsts resolver
  // registered, so a .tsx file resolves to no resolver (CSS-only degrade), not a throw.
  results.resolvers = {
    jstsRegistered: 'jsts' in RESOLVERS,
    resolverFound: !!resolverFor('Button.tsx', { resolvers: 'auto' }),
  }
} catch (err) {
  results.resolvers = { threw: true, message: err.message }
}

fs.mkdirSync(path.join(tmp, 'components'), { recursive: true })
fs.writeFileSync(
  path.join(tmp, 'components', 'Button.tsx'),
  '/** A clickable button. */\nexport function Button({ label }) { return <button>{label}</button> }\n',
)
fs.writeFileSync(
  path.join(tmp, 'ds-lint.config.json'),
  JSON.stringify({ includePaths: ['components'], inventory: { dirs: ['components'] } }, null, 2),
)

try {
  const { runInventory } = await import('../../core/inventory.mjs')
  results.inventory = await runInventory({ root: tmp, json: true })
} catch (err) {
  results.inventory = { threw: true, message: err.message }
}

try {
  const { runSimilar } = await import('../../core/similar.mjs')
  results.similar = await runSimilar({ root: tmp })
} catch (err) {
  results.similar = { threw: true, message: err.message }
}

console.log = realLog
process.stdout.write(JSON.stringify(results))
