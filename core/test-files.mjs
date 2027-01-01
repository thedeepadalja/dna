/**
 * Issue #641 (ADR-0006 "Test files and stories (#641)") — learned engine only. Test files hold
 * style-shaped data that ships to no user (a saved reader setting `fontSize: 22`, a ThemeProvider
 * fixture `borderRadius: 8`), so:
 *   - a TEST file is not judged and its facts do not count as usage (`kind: 'test'`);
 *   - a STORY file is judged at warn only (`kind: 'story'`): a story of a design system is real
 *     documentation of it, so what it holds is seen, but it is not shipped UI. Its facts count.
 *
 * Which files (path segments of the root-relative path, compared in lower case; no regular
 * expression, no file read, linear in the path):
 *   - test, by name: `*.test.*`, `*.spec.*`;
 *   - test, by folder: a `__tests__` folder anywhere, or a `tests` / `test` folder anywhere UNLESS
 *     an `app` or `pages` folder lies above it (the routing folders of Next.js, Remix and the like:
 *     `app/test/page.tsx` and `pages/tests/index.tsx` are pages that ship; `__tests__` is never
 *     a route, and the name patterns still apply there);
 *   - story: `*.stories.*`, `*.story.*` (a name that is both a test and a story is a test).
 *
 * The override is the config key `testFiles` (NOT `includePaths`: `dna start` writes every top-level
 * folder that holds source into `includePaths`, `tests/` and `test/` among them, so an entry there says
 * nothing about intent; an entry that switched the rule off would switch it off in every starter config):
 *   - `"testFiles": false`            test files and stories are judged and counted as any file;
 *   - `"testFiles": { "include": ["tests/e2e", "app/Foo.test.tsx"] }`   the test files at or under
 *                                     these paths (a file or a folder, from the project root) are judged.
 * `excludePaths` already takes a path out of the run, so it is never named here.
 */

/** Folders that hold tests, and the routing folders that make a `test` / `tests` folder a route. */
const TEST_DIRS = new Set(['test', 'tests'])
const PRIVATE_TEST_DIR = '__tests__'
const ROUTING_DIRS = new Set(['app', 'pages'])

/** The dot-separated parts of a base name between its first and last: `a.test.tsx` → ['test'];
 *  `a.test.module.css` → ['test', 'module']; `test.tsx` → []. */
const middleParts = (base) => { const p = base.toLowerCase().split('.'); return p.length >= 3 ? p.slice(1, -1) : [] }

/** `{ kind: 'test', why }`, `{ kind: 'story', why }` or null for root-relative `file` (slashes),
 *  by the patterns above alone: `why` is the pattern, as the closing line prints it. */
export function testFilePattern(file) {
  const segs = String(file).split('/')
  const base = segs[segs.length - 1] ?? ''
  const mid = middleParts(base)
  if (mid.includes('test')) return { kind: 'test', why: '*.test.*' }
  if (mid.includes('spec')) return { kind: 'test', why: '*.spec.*' }
  let routing = false
  for (let i = 0; i < segs.length - 1; i++) {
    const s = segs[i].toLowerCase()
    if (s === PRIVATE_TEST_DIR) return { kind: 'test', why: '__tests__/' }
    if (ROUTING_DIRS.has(s)) routing = true
    else if (TEST_DIRS.has(s) && !routing) return { kind: 'test', why: `${s}/` }
  }
  if (mid.includes('stories')) return { kind: 'story', why: '*.stories.*' }
  if (mid.includes('story')) return { kind: 'story', why: '*.story.*' }
  return null
}

// an entry that cannot name a file inside the project: absolute, a drive path, or a `..` segment
const outside = (n) => {
  if (n.startsWith('/')) return true
  const c = n.charCodeAt(0)
  if (n.length > 1 && n[1] === ':' && ((c >= 65 && c <= 90) || (c >= 97 && c <= 122))) return true // a drive: one letter and a colon
  return n.split('/').includes('..')
}
const shown = (v) => { try { return JSON.stringify(v) ?? String(v) } catch { return String(v) } }
const normalise = (p) => {
  let t = p.split('\\').join('/')
  let a = 0, b = t.length
  while (t.startsWith('./', a)) a += 2
  while (b > a && t[b - 1] === '/') b--
  return t.slice(a, b)
}

/** The `testFiles` config key: `{ on, include, problems }`. Absent or `true`: on, nothing included;
 *  `false`: off; an object: `{ include?: [path] }`. Anything else is named in `problems` and the default
 *  (on) is used. */
export const readTestFilesConfig = (cfg) => readSwitchConfig(cfg, 'testFiles', { example: 'tests/e2e', otherwise: 'test files are skipped as by default' })

/** #694 — a config key that switches a path rule (`testFiles`, `bundledFiles`): `{ on, include,
 *  problems }`. Absent or `true`: on, nothing included; `false`: off; an object: `{ include?: [path] }`
 *  (paths inside the project, relative to its root). Anything else is named in `problems`, and the
 *  default (on) is used: `example` is a path shown in the message, `otherwise` says what happens. */
export function readSwitchConfig(cfg, key, { example, otherwise }) {
  const v = cfg?.[key]
  const out = { on: true, include: [], problems: [] }
  if (v === undefined || v === true) return out
  if (v === false) return { ...out, on: false }
  if (v === null || typeof v !== 'object' || Array.isArray(v)) {
    out.problems.push(`config "${key}" is ${shown(v)}, not false or an object like {"include": ["${example}"]} — ${otherwise}`)
    return out
  }
  if (Object.hasOwn(v, 'include')) {
    if (!Array.isArray(v.include)) out.problems.push(`config "${key}.include" is ${shown(v.include)}, not a list of paths — it is ignored`)
    else for (const e of v.include) {
      const n = typeof e === 'string' ? normalise(e) : ''
      if (n !== '' && n !== '.' && !outside(n)) out.include.push(n)
      else out.problems.push(`config "${key}.include" holds ${shown(e)}, not a path inside the project (relative to the project root, no "..") — that entry is ignored`)
    }
  }
  const unknown = Object.keys(v).filter((k) => k !== 'include')
  if (unknown.length) out.problems.push(`config "${key}" has ${unknown.length === 1 ? 'a key' : 'keys'} nothing reads: ${unknown.map((k) => JSON.stringify(k)).join(', ')} — the key is "include"`)
  return out
}

/** Whether the `testFiles.include` entries name `file`: the file itself, or a folder above it. */
export const included = (file, include = []) => include.some((e) => file === e || file.startsWith(`${e}/`))

/** The verdict for `file` under the `testFiles` config (`readTestFilesConfig`'s result): `{ kind, why }`
 *  for a test or a story, or null (neither, or switched off, or included by the config). */
export function testFileKind(file, tf = { on: true, include: [] }) {
  if (!tf.on) return null
  const p = testFilePattern(file)
  if (!p) return null
  if (p.kind === 'test' && included(file, tf.include)) return null
  return p
}

const listed = (items, n = 8) => `${items.slice(0, n).join(', ')}${items.length > n ? `, … and ${items.length - n} more` : ''}`

/** The ℹ line naming the test files not judged (with the patterns, and which of them this run's
 *  change touches) and the story files judged at warn only. `tests`: `[{ file, why }]`; `changed`:
 *  the `file`s of those in this run's change; `stories`: `{ files, warned, downgraded }`. */
export function testFilesLine({ tests, changed, stories, renamedOut = [], audit = true }) {
  const parts = []
  if (tests.length) {
    const by = new Map()
    for (const t of tests) by.set(t.why, (by.get(t.why) ?? 0) + 1)
    const why = [...by].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([w, n]) => `${n} by ${w}`).join(', ')
    let s = `test files (#641): ${tests.length} file(s) not judged, and not counted as usage (${why})`
    if (changed.length) s += `; ${changed.length} of them in this change: ${listed(changed)}`
    s += ' — "testFiles": { "include": ["<path>"] } judges a path, "testFiles": false all'
    parts.push(s)
  }
  if (renamedOut.length) parts.push(`${renamedOut.length} file(s) renamed out of a test path judged as new files: ${listed(renamedOut.map((r) => `${r.from} → ${r.to}`))}`)
  // a diff or hook run names the stories only when one is in the change or a finding was held at warn
  if (stories.files.length && (audit || stories.changed?.length || stories.warned)) {
    parts.push(`story files (#641): ${stories.files.length} file(s) judged at warn only (${stories.warned} finding(s)${stories.downgraded ? `, ${stories.downgraded} of them an error otherwise` : ''}); their values still count as usage`)
  }
  return parts.join('; ')
}
