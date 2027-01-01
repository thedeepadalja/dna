/**
 * Runs inside a child process started with either fake-ts-loader.mjs (typescript
 * present but API-incompatible, TS7 shape) or absent-ts-loader.mjs (typescript
 * genuinely absent) registered — see ts-capability.test.mjs for the loader mechanism.
 * Builds a small on-disk project per the `mode` argument and runs `runLint({ audit:
 * true })` against it, reporting stdout + the returned result as JSON so the parent
 * process (which has the REAL typescript loaded) can assert on the skipped-file
 * report without itself needing the loader hook.
 *
 * Modes:
 *   - 'tsx-only'        — only .tsx files in scope, no CSS. Skip report expected;
 *                          overall result otherwise clean (no other-resolver errors).
 *   - 'tsx-plus-css-err' — .tsx files in scope AND a CSS file with a real
 *                          color-family-allowlist violation. Skip report expected
 *                          ALONGSIDE the real error — neither swallows the other.
 *   - 'css-only'        — no .tsx/.jsx/.ts files at all, just CSS. No skip report
 *                          expected (presence-of-skipped-files-gated).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const mode = process.argv[2]

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `dna-skipped-resolver-${mode}-`))
fs.mkdirSync(path.join(tmp, 'components'), { recursive: true })
fs.mkdirSync(path.join(tmp, 'styles'), { recursive: true })

const includePaths = []
if (mode === 'tsx-only' || mode === 'tsx-plus-css-err') {
  fs.writeFileSync(
    path.join(tmp, 'components', 'Button.tsx'),
    '/** A clickable button. */\nexport function Button({ label }) { return <button className="p-4">{label}</button> }\n',
  )
  includePaths.push('components')
}
if (mode === 'tsx-plus-css-err' || mode === 'css-only') {
  fs.writeFileSync(path.join(tmp, 'styles', 'app.css'), '.btn { color: #ff0000; }\n')
  includePaths.push('styles')
}
fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({ includePaths }, null, 2))

const realLog = console.log
let out = ''
console.log = (...a) => { out += a.join(' ') + '\n' }

const results = { mode }
try {
  const { runLint } = await import('../../core/index.mjs')
  ;(await import('../../core/engine.mjs')).setEngine('old') // #694: the report's checks read the old engine's findings; learned is the default
  results.ret = await runLint({ root: tmp, audit: true })
  results.out = out
} catch (err) {
  results.threw = true
  results.message = err.message
} finally {
  console.log = realLog
}

fs.rmSync(tmp, { recursive: true, force: true })
process.stdout.write(JSON.stringify(results))
