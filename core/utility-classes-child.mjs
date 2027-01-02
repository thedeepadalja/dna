/**
 * Issue #368 — the child process core/utility-classes.mjs starts, in the project's directory,
 * to ask the PROJECT's own Tailwind and tailwind-merge about class names. It runs project code
 * (Tailwind, the theme config and its plugins, the cn() helper), so it runs here, with a time
 * limit the parent enforces, never in dna's own thread.
 *
 * It takes one message (the job, see `runUtilityChecks`) and posts one answer back
 * (`{ type: 'result', … }` or `{ type: 'failed', message }`):
 *   - `tailwind`: `{ ok: true, version, how }` or `{ ok: false, reason, detail }` — how the
 *     class list was known: Tailwind 3 through `resolveConfig` + `createContext` (the class
 *     list `getClassList()`, a class valid when `generateRules` makes CSS for it), Tailwind 4
 *     through `__unstable__loadDesignSystem` on each stylesheet that imports it (the class list
 *     `getClassList()`, a class valid when `candidatesToCss` makes CSS for it);
 *   - `candidates`: per candidate, `{ valid: true }` or `{ valid: false, suggestions }` — each
 *     suggestion asked of Tailwind again in the candidate's own form (variants, `!`, `-`,
 *     modifier), so a suggestion is never a name Tailwind does not make;
 *   - `classes` (#469): per exact class asked, `{ valid, css }` — whether Tailwind makes it and
 *     the CSS it makes (Tailwind 3: `generateRules`; Tailwind 4: `candidatesToCss`);
 *   - `cssClasses`: the class names the stylesheets Tailwind 4 loaded define (`@layer
 *     components`, plain selectors), which are never typos;
 *   - `merge`: `{ ok: true, via }` or `{ ok: false, reason, detail }`, and `groups`: per group,
 *     the pairs whose earlier class the conflict model drops, with the CSS properties each sets
 *     (`propsI`, `propsJ`, from Tailwind's CSS, `@property` descriptors left out) and which one
 *     Tailwind's stylesheet orders later (`cssLater`); asked only when Tailwind loaded.
 * Whatever the project code prints is not forwarded: dna's own thread already loaded the
 * theme config once and printed what it printed.
 */
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import postcss from 'postcss'
import { cssClassNamesOf, nearestNames, propsOfRoot, stripClassPrefix } from './class-names.mjs'
import { watchParent } from './child-reaper.mjs'

const firstLine = (e) => String(e?.message ?? e).split('\n').map((l) => l.trim()).find(Boolean) || String(e)
const send = (m) => { try { process.send(m) } catch { /* the parent is gone */ } }
// project code must not write to the channel's neighbours; the parent ignores this output
for (const stream of [process.stdout, process.stderr]) stream.write = (chunk, encoding, cb) => { (typeof encoding === 'function' ? encoding : cb)?.(); return true }
process.on('disconnect', () => process.exit(0))
// #368 review — project code that never returns blocks this thread; the watchdog thread ends this
// process within about a second of dna going (core/child-reaper.mjs, as #448's child does)
if (process.send) watchParent()

/** Node resolution of `id` from directory `base`, as `require` would. */
const requireFrom = (base) => createRequire(path.join(base, '__dna__.js'))

/** The directory of package `pkg` as Node's lookup finds it from `base`: the first
 *  `node_modules/<pkg>/package.json` walking up from `base` (a workspace package linked into
 *  `node_modules` included). Read from disk, never through `require.resolve('<pkg>/package.json')`,
 *  which a package whose `exports` map does not list `./package.json` refuses (#368 review). */
function packageDir(pkg, base) {
  for (let dir = path.resolve(base); ; dir = path.dirname(dir)) {
    const candidate = path.join(dir, 'node_modules', ...pkg.split('/'))
    if (fs.existsSync(path.join(candidate, 'package.json'))) return candidate
    if (path.dirname(dir) === dir) break
  }
  throw new Error(`package "${pkg}" is not installed in any node_modules from ${base} up`)
}

/** The stylesheet target of one `exports` entry: a string; else its `style` condition; else its
 *  `default` when that is a `.css` file — each condition may itself be nested. */
function styleTarget(e) {
  if (typeof e === 'string') return e
  if (Array.isArray(e)) { for (const x of e) { const t = styleTarget(x); if (t) return t } return null }
  if (!e || typeof e !== 'object') return null
  const style = styleTarget(e.style)
  if (style) return style
  const d = styleTarget(e.default)
  return d && /\.css$/i.test(d) ? d : null
}

/** Where `@import "<id>"` of a stylesheet in `base` lands, as Tailwind 4's own loader finds it:
 *  a relative or absolute path as it is; a package (`tailwindcss`, `tailwindcss/theme`,
 *  `tw-animate-css`, `@scope/pkg/x.css`) found on disk (`packageDir`), then its `exports` map
 *  (the `style` condition, then a `.css` `default`), its `style` field, its `main`, else the
 *  file under the package directory. */
function resolveStylesheet(id, base) {
  if (id.startsWith('.') || path.isAbsolute(id)) return path.resolve(base, id)
  const parts = id.split('/')
  const pkg = id.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]
  const sub = id.slice(pkg.length)
  const dir = packageDir(pkg, base)
  const meta = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'))
  const ex = meta.exports
  const subpathMap = ex && typeof ex === 'object' && !Array.isArray(ex) && Object.keys(ex).some((k) => k.startsWith('.'))
  const target = styleTarget(subpathMap ? ex[`.${sub}`] : sub ? undefined : ex)
  if (target) return path.join(dir, target)
  if (!sub) {
    if (typeof meta.style === 'string') return path.join(dir, meta.style)
    if (typeof meta.main === 'string') return path.join(dir, meta.main)
    return path.join(dir, 'index.css')
  }
  const file = path.join(dir, sub.slice(1))
  return fs.existsSync(file) ? file : `${file}.css`
}


async function loadTailwind3(tw) {
  const req = requireFrom(tw.dir)
  const from = (sub) => req(path.join(tw.dir, sub))
  const resolveConfig = from('resolveConfig.js')
  const { createContext } = from('lib/lib/setupContextUtils.js')
  const { generateRules } = from('lib/lib/generateRules.js')
  let config = {}
  if (tw.configPath) {
    let loadConfig = null
    try { loadConfig = from('lib/lib/load-config.js').loadConfig } catch { /* before 3.3 */ }
    if (loadConfig) config = loadConfig(tw.configPath)
    else if (/\.c?js$/.test(tw.configPath)) config = req(tw.configPath)
    else { const ns = await import(pathToFileURL(tw.configPath).href); config = ns.default ?? ns }
  }
  const ctx = createContext(resolveConfig(config))
  if (typeof ctx.getClassList !== 'function') throw Object.assign(new Error(`tailwindcss ${tw.version} has no getClassList()`), { reason: 'tailwind-api-missing' })
  const names = new Set(ctx.getClassList().map((e) => (Array.isArray(e) ? e[0] : e)).filter((n) => typeof n === 'string'))
  const rulesOf = (c) => { try { return generateRules(new Set([c]), ctx) } catch { return [] } }
  return {
    how: `tailwindcss ${tw.version}: resolveConfig + createContext of ${tw.configPath ? path.basename(tw.configPath) : 'its default config'}; class list getClassList(), a class valid when generateRules makes CSS for it`,
    names,
    valid: (c) => rulesOf(c).length > 0,
    css: (c) => { const rules = rulesOf(c); return rules.length ? rules.map(([, node]) => String(node)).join('\n') : null },
    props: (c) => {
      const out = new Set()
      for (const [, node] of rulesOf(c)) { const r = postcss.parse(String(node)); for (const p of propsOfRoot(r)) out.add(p) }
      return out
    },
    later: (a, b) => {
      if (typeof ctx.getClassOrder !== 'function') return null
      const order = new Map(ctx.getClassOrder([a, b]))
      const x = order.get(a), y = order.get(b)
      return x == null || y == null || x === y ? null : x > y ? a : b
    },
    cssClasses: [],
  }
}

async function loadTailwind4(tw) {
  const req = requireFrom(tw.dir)
  const lib = req(path.join(tw.dir, req(path.join(tw.dir, 'package.json')).main ?? 'dist/lib.js'))
  const load = lib.__unstable__loadDesignSystem
  if (typeof load !== 'function') throw Object.assign(new Error(`tailwindcss ${tw.version} has no __unstable__loadDesignSystem()`), { reason: 'tailwind-api-missing' })
  const cssClasses = { names: new Set(), prefixes: new Set() }
  const systems = []
  for (const entry of tw.entries) {
    const css = fs.readFileSync(entry, 'utf8')
    systems.push(await load(css, {
      base: path.dirname(entry),
      loadStylesheet: async (id, base) => {
        let p, content
        try { p = resolveStylesheet(id, base); content = fs.readFileSync(p, 'utf8') }
        catch (e) { throw Object.assign(new Error(`the stylesheet @import "${id}" (from ${path.relative(tw.root, base) || '.'}) could not be read: ${firstLine(e)}`), { reason: 'stylesheet-import-failed' }) }
        try { cssClassNamesOf(postcss.parse(content), cssClasses) } catch { /* Tailwind reads it; its classes are only not known here */ }
        return { path: p, base: path.dirname(p), content }
      },
      loadModule: async (id, base, hint) => {
        try {
          const p = id.startsWith('.') || path.isAbsolute(id) ? path.resolve(base, id) : requireFrom(base).resolve(id)
          const ns = await import(pathToFileURL(p).href)
          return { path: p, base: path.dirname(p), module: ns.default ?? ns }
        } catch (e) { throw Object.assign(new Error(`the @${hint === 'config' ? 'config' : 'plugin'} "${id}" (from ${path.relative(tw.root, base) || '.'}) could not be loaded: ${firstLine(e)}`), { reason: 'module-load-failed' }) }
      },
    }))
  }
  const names = new Set()
  for (const ds of systems) for (const e of ds.getClassList()) { const n = Array.isArray(e) ? e[0] : e; if (typeof n === 'string') names.add(n) }
  const cssOf = (c) => { for (const ds of systems) { const [out] = ds.candidatesToCss([c]); if (out != null) return out } return null }
  return {
    how: `tailwindcss ${tw.version}: __unstable__loadDesignSystem of ${tw.entries.map((e) => path.basename(e)).join(', ')}; class list getClassList(), a class valid when candidatesToCss makes CSS for it`,
    names,
    valid: (c) => cssOf(c) != null,
    css: (c) => cssOf(c),
    props: (c) => { const css = cssOf(c); return css == null ? new Set() : propsOfRoot(postcss.parse(css)) },
    later: (a, b) => {
      for (const ds of systems) {
        if (typeof ds.getClassOrder !== 'function') continue
        const order = new Map(ds.getClassOrder([a, b]))
        const x = order.get(a), y = order.get(b)
        if (x != null && y != null && x !== y) return x > y ? a : b
      }
      return null
    },
    cssClasses: [...cssClasses.names, ...[...cssClasses.prefixes].map((p) => `${p}*`)],
  }
}

async function loadMerge(m) {
  if (m.kind === 'cn') {
    const ns = await import(pathToFileURL(m.path).href)
    if (typeof ns.cn !== 'function') throw new Error('it exports no cn() function')
    return (s) => String(ns.cn(s))
  }
  const mod = requireFrom(path.dirname(m.path))(m.path)
  const fn = mod.twMerge ?? mod.default?.twMerge
  if (typeof fn !== 'function') throw new Error(`tailwind-merge ${m.version ?? ''} exports no twMerge()`.replace('  ', ' '))
  return (s) => String(fn(s))
}

process.on('message', async (job) => {
  try {
    const answer = { type: 'result', tailwind: null, candidates: {}, classes: {}, cssClasses: [], merge: null, groups: [] }
    let tw = null
    if (job.tailwind) {
      try {
        tw = job.tailwind.major === 3 ? await loadTailwind3(job.tailwind) : await loadTailwind4(job.tailwind)
        answer.tailwind = { ok: true, version: job.tailwind.version, how: tw.how }
        answer.cssClasses = tw.cssClasses
      } catch (e) {
        answer.tailwind = { ok: false, reason: e.reason ?? e.cause?.reason ?? 'tailwind-load-failed', detail: firstLine(e) }
        tw = null
      }
    }
    if (tw) {
      // #469 — exact classes asked for their CSS (`dna check --fix`, the prefer-token-class hint):
      // whether Tailwind makes each, and the CSS it makes, which the parent compares
      for (const c of job.classes ?? []) { const css = tw.css(c); answer.classes[c] = { valid: css != null, css } }
      // #2: `job.prefix`, the project's Tailwind 3 class prefix: a candidate's `base` and `stem` come
      // without it (its `lead` holds it), and Tailwind's own list names its classes with it
      const prefix = job.prefix ?? ''
      const names = prefix && job.candidates.length ? new Set([...tw.names].map((n) => stripClassPrefix(n, prefix)).filter(Boolean)) : tw.names
      for (const c of job.candidates) {
        const stemValid = c.stem !== c.base && tw.valid(prefix + c.stem)
        if (tw.valid(c.raw) || tw.valid(prefix + c.base) || stemValid) { answer.candidates[c.raw] = { valid: true }; continue }
        const suggestions = nearestNames(c.stem, names).map((s) => `${c.lead}${s}${c.modifier}${c.trail}`).filter((s) => tw.valid(s))
        answer.candidates[c.raw] = { valid: false, suggestions }
      }
    }
    // #368 review (Lead) — the pairs are decided on Tailwind's CSS: without Tailwind, not run
    if (tw && job.merge && job.groups.length) {
      let merge = null
      try { merge = await loadMerge(job.merge); answer.merge = { ok: true, via: job.merge.kind } }
      catch (e) { answer.merge = { ok: false, reason: job.merge.kind === 'cn' ? 'cn-load-failed' : 'tailwind-merge-load-failed', detail: firstLine(e) } }
      if (merge) {
        const has = (out, c) => out.split(/\s+/).includes(c)
        for (const g of job.groups) {
          const pairs = []
          // #2: the installed tailwind-merge does not know the prefix: it is asked about the same
          // classes without it. The project's own cn() is asked about them as written
          const asked = job.merge.kind === 'tailwind-merge' && g.bare ? g.bare : g.tokens
          const kept = merge(asked.join(' '))
          asked.forEach((a, i) => {
            if (has(kept, a)) return
            let j = -1
            for (let k = asked.length - 1; k > i; k--) {
              const b = asked[k]
              if (b === a) continue
              const out = merge(`${a} ${b}`)
              if (!has(out, a) && has(out, b)) { j = k; break }
            }
            if (j < 0) return
            // the properties each sets and which one the stylesheet puts later: the parent decides
            // from these whether the class that loses is fully covered (#368 review)
            const later = tw.later(g.tokens[i], g.tokens[j])
            pairs.push({ i, j, propsI: [...tw.props(g.bases[i])].sort(), propsJ: [...tw.props(g.bases[j])].sort(), cssLater: later == null ? null : later === g.tokens[i] ? 'i' : 'j' })
          })
          answer.groups.push(pairs)
        }
      }
    }
    send(answer)
  } catch (e) {
    send({ type: 'failed', message: firstLine(e) })
  }
})
