// Issue #502 — the packed package.json must not carry a script that points at a file the package
// does not ship (`test` -> `scripts/run-checks.mjs`; `files` ships no `scripts/` or `test/`), or a
// consumer who runs `npm test` (or any script) inside the installed package hits a missing file.
// Every such script goes: `test`, all `check:*`, `corpus`. The three lifecycle hooks (`prepack`,
// `postpack`, `prepublishOnly`) STAY in the packed manifest: npm never runs them for someone who
// installs the tarball, and after a pack that fails between the two steps they are what stops the
// next `npm pack` (`prepack` refuses) and `npm publish` (`prepublishOnly` runs `check` first)
// from going on with a stripped manifest.
//
// In the repository `test` stays exactly as it is (`npm test` runs every check). The packed copy
// is made by two lifecycle steps, wired in package.json:
//   prepack   node scripts/pack-manifest.mjs strip     saves package.json, writes it without those scripts
//   postpack  node scripts/pack-manifest.mjs restore   puts the saved bytes back
// npm reads the manifest for the tarball after `prepack`, so the tarball holds the stripped one.
// `prepublishOnly` (license gate, deps gate, `npm test`) runs BEFORE `prepack`, so the publish
// gate still runs the whole suite. The saved copy is `package.json.pack-backup` (not in `files`,
// so never shipped). If a run died between the two steps it is still there, and the next `strip`
// REFUSES (exit 1, naming both files): putting it back by itself could throw away a change made
// to package.json since (a version bump), and saving over it would lose the original. Someone
// compares the two files and deletes or restores the backup. It is left untracked on purpose.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const manifest = path.join(root, 'package.json')
const backup = path.join(root, 'package.json.pack-backup')

/** Whether `file` (a path written in a script) is inside what `files` ships. */
function shipped(file, files) {
  const f = file.replace(/^\.\//, '')
  return files.some((e) => { const d = e.replace(/^\.\//, '').replace(/\/$/, ''); return f === d || f.startsWith(`${d}/`) })
}

/** The paths a script command names: any word with a `/` in it, or a `.mjs` / `.cjs` / `.js` file. */
function pathsIn(command) {
  return command.split(/\s+/).filter((w) => /\/|\.(?:mjs|cjs|js)$/.test(w) && !w.startsWith('-') && !/^[a-z]+:\/\//.test(w))
}

/** The scripts of `pkg` that go into the packed manifest: a script is dropped when it names a
 *  path `files` does not ship (`test`, every `check:*` and `corpus` point into `scripts/` or
 *  `test/`), or when it runs `npm test` / `npm run <name>` for a script that was dropped. The
 *  lifecycle hooks are kept whatever they name. */
export const LIFECYCLE_SCRIPTS = ['prepack', 'postpack', 'prepublishOnly']
export function keptScripts(pkg) {
  const files = pkg.files ?? []
  const scripts = { ...(pkg.scripts ?? {}) }
  const lifecycle = Object.fromEntries(LIFECYCLE_SCRIPTS.filter((n) => n in scripts).map((n) => [n, scripts[n]]))
  for (const n of LIFECYCLE_SCRIPTS) delete scripts[n]
  let changed = true
  while (changed) {
    changed = false
    for (const [name, command] of Object.entries(scripts)) {
      const calls = [...command.matchAll(/\bnpm\s+(?:run(?:-script)?\s+(\S+)|(test))/g)].map((m) => m[1] ?? m[2])
      if (pathsIn(command).some((w) => !shipped(w, files)) || calls.some((c) => !(c in scripts))) { delete scripts[name]; changed = true }
    }
  }
  return { ...scripts, ...lifecycle }
}

/** The manifest text as packed: the scripts that work installed (none here) and the lifecycle hooks. Same formatting (2 spaces). */
export function strippedManifest(text) {
  const pkg = JSON.parse(text)
  const kept = keptScripts(pkg)
  if (Object.keys(kept).length) pkg.scripts = kept
  else delete pkg.scripts
  return JSON.stringify(pkg, null, 2) + '\n'
}

/** Exit 1, naming both files, when a backup from an earlier pack that did not finish is there. */
function refuseStaleBackup() {
  if (!fs.existsSync(backup)) return
  console.error(`pack-manifest: ${backup} was left by an earlier pack that did not finish, so nothing was packed or published and nothing was changed.\n  Compare it with ${manifest} (the backup is the full manifest, the other may be the stripped one, or may carry a change made since, such as a version bump).\n  Then either restore it (cp package.json.pack-backup package.json, after copying across anything newer) or delete it, and pack again.`)
  process.exit(1)
}

function restore() {
  if (!fs.existsSync(backup)) return false
  fs.writeFileSync(manifest, fs.readFileSync(backup))
  fs.rmSync(backup)
  return true
}

const mode = process.argv[2]
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (mode === 'strip') {
    refuseStaleBackup()
    fs.writeFileSync(backup, fs.readFileSync(manifest))
    fs.writeFileSync(manifest, strippedManifest(fs.readFileSync(manifest, 'utf8')))
  } else if (mode === 'check') {
    refuseStaleBackup() // `prepublishOnly` runs this first
  } else if (mode === 'restore') {
    if (!restore()) console.error('pack-manifest: no package.json.pack-backup to restore — package.json left as it is')
  } else {
    console.error('usage: node scripts/pack-manifest.mjs strip|restore|check')
    process.exit(1)
  }
}
