/**
 * A stand-in `puppeteer-core` for the rendered-check tests (issue #280, item 2).
 *
 * `puppeteer-core` is an optional peer, not installed here, and `runRendered` stops at a
 * guard when it cannot import it. The tests that need the run to get PAST that guard plant
 * a stub whose `launch()` throws, so a test that wrongly reaches Chrome fails loudly. The
 * stub has to sit in `node_modules/puppeteer-core` (that is where `import('puppeteer-core')`
 * looks), which means it shadows the real package for anything else importing from there.
 * So it must not outlive the process that planted it, as far as that can be helped:
 *
 *   - removed on a normal exit, a throw, `process.exit`, and a SIGINT / SIGTERM delivered to
 *     the test itself;
 *   - NOT removed when the test is SIGKILLed, which cannot be handled. That includes the
 *     watchdog's kill and Ctrl-C on `npm test` (the runner passes it on as SIGKILL). A stub left
 *     that way is recognised by its version the next time any planting test runs, replaced, and
 *     removed in turn: it is never mistaken for "the real package is already here";
 *   - a real `puppeteer-core` is never touched: no planting over it, no removal of it.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const STUB_VERSION = '0.0.0-stub'
const DNA_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

const isOurStub = (dir) => {
  try { return JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).version === STUB_VERSION } catch { return false }
}

/**
 * Plants the stub and arranges its removal. Returns `remove()` for an early, explicit
 * cleanup (a `finally`); it is idempotent. `root` is only for the helper's own test.
 */
export function plantPuppeteerStub(message, { root = DNA_ROOT } = {}) {
  const dir = path.join(root, 'node_modules', 'puppeteer-core')
  const real = fs.existsSync(dir) && !isOurStub(dir) // a real package: leave it exactly as it is
  let planted = false
  const remove = () => {
    if (!planted) return
    planted = false
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* nothing more to do */ }
  }
  if (!real) {
    fs.rmSync(dir, { recursive: true, force: true }) // a stub an earlier, killed run left behind
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'puppeteer-core', version: STUB_VERSION, type: 'module', main: 'index.js' }))
    fs.writeFileSync(path.join(dir, 'index.js'), `export default { launch: async () => { throw new Error(${JSON.stringify(`stub puppeteer-core: ${message}`)}) } }\n`)
    planted = true
    process.on('exit', remove)
    for (const sig of ['SIGINT', 'SIGTERM']) process.once(sig, () => { remove(); process.exit(130) })
  }
  return remove
}
