#!/usr/bin/env node
/**
 * Issue #107 — `dna start` must not crash uncaught when it hits a file it can't read
 * during identity extraction (e.g. permission denied). The same class of gap #105
 * fixed for `dna check`'s scan loop (core/lint.mjs), applied here to `dna start`'s
 * extraction pipeline (core/start.mjs), reusing #105's exact `{ file, reason, detail }`
 * skip shape rather than inventing a new one.
 *
 * Before this fix: an unreadable file anywhere under `includePaths` (or a token-source
 * CSS file) crashed the whole command with an unhandled `EACCES` from a bare
 * `fs.readFileSync` — no partial identity, no explanation, just a stack trace. See
 * `core/start.mjs`'s `safeRead()`/`skippedResult()` for the fix and `core/model.mjs`'s
 * `buildModel(cfg, root, { onUnreadable })` for the one crash site that lives outside
 * start.mjs itself (a shared token-model builder also used by `dna check`).
 *
 * Real on-disk fixtures with a genuine chmod-000 file — not a mock of fs.readFileSync.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runStart } from '../core/index.mjs'

let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }

console.log('\nstart-unreadable-file — dna start skips (never crashes on) a permission-denied file')

async function capture(fn) {
  const orig = console.log
  let out = ''
  console.log = (...a) => { out += a.join(' ') + '\n' }
  let ret, threw = null
  try { ret = await fn() } catch (e) { threw = e } finally { console.log = orig }
  return { out, ret, threw }
}

function mktmp(name) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `dna-start-unreadable-${name}-`))
}

// ── 1. Unreadable-only project: no crash, skip reported, honest no-op (nothing else to extract) ──
{
  const tmp = mktmp('only')
  fs.mkdirSync(path.join(tmp, 'styles'), { recursive: true })
  const denied = path.join(tmp, 'styles', 'secret.css')
  fs.writeFileSync(denied, ':root { --primary: #123456; }\n.x { color: #123456; }\n')
  fs.chmodSync(denied, 0o000)

  let out, ret, threw
  try {
    ({ out, ret, threw } = await capture(() => runStart({ root: tmp })))
    if (threw && threw.code === 'EACCES' && process.getuid && process.getuid() === 0) {
      console.log('  (skipped: process can read despite chmod 000 — likely running as root; unreadable-file behavior not exercised here)')
    } else {
      expect(threw === null, `[only] runStart does not throw (got ${threw?.stack || threw})`)
      expect(ret?.code === 0, `[only] exits 0, not a crash (got ${JSON.stringify(ret)})`)
      expect(/unreadable/.test(out), '[only] output mentions the unreadable skip')
      expect(/secret\.css/.test(out), '[only] output names the specific unreadable file')
      expect(!fs.existsSync(path.join(tmp, '.dna', 'identity.yaml')), '[only] no identity.yaml written — nothing else was extractable')
    }
  } finally {
    fs.chmodSync(denied, 0o644)
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

// ── 2. Mixed: one unreadable file alongside a real readable one → partial identity written, skip named ──
{
  const tmp = mktmp('mixed')
  fs.mkdirSync(path.join(tmp, 'styles'), { recursive: true })
  const denied = path.join(tmp, 'styles', 'secret.css')
  fs.writeFileSync(denied, ':root { --primary: #123456; }\n.x { color: #123456; }\n')
  fs.writeFileSync(path.join(tmp, 'styles', 'app.css'), ':root { --secondary: #654321; }\n.y { color: #654321; font-size: 14px; }\n')
  fs.chmodSync(denied, 0o000)

  let out, ret, threw
  try {
    ({ out, ret, threw } = await capture(() => runStart({ root: tmp })))
    if (threw && threw.code === 'EACCES' && process.getuid && process.getuid() === 0) {
      console.log('  (skipped: process can read despite chmod 000 — likely running as root; unreadable-file behavior not exercised here)')
    } else {
      expect(threw === null, `[mixed] runStart does not throw (got ${threw?.stack || threw})`)
      expect(ret?.code === 0, `[mixed] exits 0 (got ${JSON.stringify(ret)})`)
      expect(ret?.skipped?.count === 1, `[mixed] result.skipped.count === 1, deduplicated across passes (got ${JSON.stringify(ret?.skipped)})`)
      expect(ret?.skipped?.files?.[0]?.reason === 'unreadable', `[mixed] reason is 'unreadable' (got ${ret?.skipped?.files?.[0]?.reason})`)
      expect(ret?.skipped?.files?.[0]?.file === 'styles/secret.css', `[mixed] names the file (got ${ret?.skipped?.files?.[0]?.file})`)
      expect(!!ret?.skipped?.files?.[0]?.detail, `[mixed] carries a detail message (got ${JSON.stringify(ret?.skipped?.files?.[0]?.detail)})`)
      expect(/unreadable/.test(out) && /secret\.css/.test(out), '[mixed] stdout visibly reports the skip')

      const identityPath = path.join(tmp, '.dna', 'identity.yaml')
      expect(fs.existsSync(identityPath), '[mixed] identity.yaml IS written from the remaining readable file')
      const content = fs.existsSync(identityPath) ? fs.readFileSync(identityPath, 'utf8') : ''
      expect(/secondary/.test(content), '[mixed] identity.yaml contains the readable file\'s token (secondary)')
      expect(!/primary/.test(content), '[mixed] identity.yaml does NOT fabricate the unreadable file\'s token (primary)')
    }
  } finally {
    fs.chmodSync(denied, 0o644)
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

// ── 3. Unreadable file in tokenSources (buildModel's own read path, core/model.mjs) → no crash ──
{
  const tmp = mktmp('tokensource')
  fs.mkdirSync(path.join(tmp, 'styles'), { recursive: true })
  const denied = path.join(tmp, 'styles', 'tokens.css')
  fs.writeFileSync(denied, ':root { --brand: #ff0000; }\n')
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({
    includePaths: ['styles'],
    tokenSources: ['styles/tokens.css'],
  }, null, 2))
  fs.chmodSync(denied, 0o000)

  let ret, threw
  try {
    ({ ret, threw } = await capture(() => runStart({ root: tmp })))
    if (threw && threw.code === 'EACCES' && process.getuid && process.getuid() === 0) {
      console.log('  (skipped: process can read despite chmod 000 — likely running as root; unreadable-file behavior not exercised here)')
    } else {
      expect(threw === null, `[tokensource] runStart does not throw via buildModel's own read path (got ${threw?.stack || threw})`)
      expect(ret?.code === 0, `[tokensource] exits 0 (got ${JSON.stringify(ret)})`)
    }
  } finally {
    fs.chmodSync(denied, 0o644)
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

console.log(failures === 0 ? `\n✓ start-unreadable-file: all checks passed\n` : `\n✗ start-unreadable-file: ${failures} failure(s)\n`)
process.exit(failures === 0 ? 0 : 1)
