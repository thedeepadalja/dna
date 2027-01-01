#!/usr/bin/env node
/**
 * Issue #543 — small fixes:
 *   (q) a bad `.dna/identity.yaml` link gets its own fix hint, not the `.dna` one; doctor's
 *       identity-tracked line names the link problem
 *   (r) `dna mcp --cwd=<unresolvable>` names the path and exits 1
 *   (s) `dna figma diff` after a link refusal says it was a link refusal, not a schema failure
 *   (t) a ledger path that is a loop is named as a loop
 *   (l) the render check's bare-class test is `splitVariants`' (arbitrary values, `!` markers)
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync, execFileSync } from 'node:child_process'
import { splitVariants } from '../core/class-names.mjs'
import { inspectInPage, splitBareClass } from '../render/rendered.mjs'

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '../bin/dna.mjs')
let failures = 0
const expect = (cond, msg, detail) => {
  if (!cond) { failures++; console.log(`  ✗ ${msg}`); if (detail) console.log(String(detail).split('\n').map((l) => `      ${l}`).join('\n')) } else console.log(`  ✓ ${msg}`)
}
console.log('\nsmall-fixes (issue #543)')

const tmps = []
const mk = (prefix) => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `dna-543-${prefix}-`))); tmps.push(d); return d }
const dna = (cwd, args) => { const r = spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: 'utf8', timeout: 60000 }); return { code: r.status, out: r.stdout, err: r.stderr } }
const project = (prefix) => {
  const root = mk(prefix)
  execFileSync('git', ['init', '-q'], { cwd: root })
  fs.mkdirSync(path.join(root, 'src'))
  fs.writeFileSync(path.join(root, 'src/a.css'), ':root { --ink: #14141a; }\n.a { color: var(--ink); }\n') // generic-ok: test fixture path
  return root
}

try {
  if (process.platform !== 'win32') {
    // ── (q) ────────────────────────────────────────────────────────────────────────────────
    {
      const away = mk('q-away')
      fs.writeFileSync(path.join(away, 'identity.yaml'), 'palette:\n  ink: "#14141a"\n')
      const root = project('q-file-')
      fs.mkdirSync(path.join(root, '.dna'))
      fs.symlinkSync(path.join(away, 'identity.yaml'), path.join(root, '.dna/identity.yaml'))
      const r = dna(root, ['check'])
      const text = r.out + r.err
      expect(r.code === 1 && /\.dna\/identity\.yaml is a link to .*outside the project/.test(text), `(q) a bad identity link is named (got ${r.code}: ${text})`)
      expect(!text.includes('make .dna a real directory') && text.includes('replace .dna/identity.yaml with a regular file'), `(q) its fix hint is about the file, not the .dna directory\n${text}`)
      const checks = JSON.parse(dna(root, ['doctor', '--json']).out).checks
      const id = checks.find((c) => c.id === 'identity'), tr = checks.find((c) => c.id === 'identity-tracked')
      expect(id.fix.includes('replace .dna/identity.yaml') && !id.fix.includes('real directory'), `(q) doctor's identity fix is the file one (${id.fix})`)
      expect(tr.status === 'unknown' && /\.dna\/identity\.yaml is a link to .*outside the project/.test(tr.detail) && !/no \.dna\/identity\.yaml to track/.test(tr.detail), `(q) identity-tracked names the link problem (${tr.status}: ${tr.detail})`)
      // the directory case keeps its own hint
      const root2 = project('q-dir-')
      fs.symlinkSync(away, path.join(root2, '.dna'))
      const r2 = dna(root2, ['check'])
      expect(r2.code === 1 && (r2.out + r2.err).includes('make .dna a real directory'), `(q) a bad .dna link keeps the directory hint (got ${r2.code}: ${r2.out}${r2.err})`)
    }

    // ── (r) ────────────────────────────────────────────────────────────────────────────────
    {
      const root = project('r-')
      const bad = path.join(root, 'no-such-dir')
      const r = dna(root, ['mcp', `--cwd=${bad}`])
      expect(r.code === 1 && r.err.includes(JSON.stringify(bad)) && /no such directory/.test(r.err) && !/no-identity/.test(r.out + r.err), `(r) dna mcp --cwd=<missing> names the path and exits 1 (got ${r.code}: ${r.out}${r.err})`)
      const file = path.join(root, 'src/a.css') // generic-ok: test fixture path
      const rf = dna(root, ['mcp', `--cwd=${file}`])
      expect(rf.code === 1 && rf.err.includes('not a directory'), `(r) a file as --cwd is named too (got ${rf.code}: ${rf.err})`)
    }

    // ── (s) ────────────────────────────────────────────────────────────────────────────────
    {
      const away = mk('s-away')
      fs.mkdirSync(path.join(away, 'figma'))
      const dump = JSON.stringify([{ name: 'Sec-Hero', y: 0 }])
      fs.writeFileSync(path.join(away, 'figma/home.figma.json'), dump)
      const root = project('s-')
      fs.symlinkSync(away, path.join(root, '.dna'))
      fs.mkdirSync(path.join(root, 'fresh')); fs.writeFileSync(path.join(root, 'fresh/home.figma.json'), dump)
      fs.writeFileSync(path.join(root, 'manifest.config.json'), JSON.stringify({ screens: { home: { figma: 'x', page: 'pages/home.tsx' } } }))
      const r = dna(root, ['figma', 'diff', '--fresh=fresh'])
      expect(r.code === 1 && /link/.test(r.err) && /refused for a link problem/.test(r.err) && !/failed schema validation/.test(r.err), `(s) the closing line says a link refusal, not a schema failure (got ${r.code}: ${r.err})`)
    }

    // ── (t) ────────────────────────────────────────────────────────────────────────────────
    {
      const root = project('t-')
      fs.symlinkSync('b', path.join(root, 'a')); fs.symlinkSync('a', path.join(root, 'b'))
      // #685 — a config's ledger keys are ignored, so the loop is a ledger file of .dna/ that is a link into it
      fs.mkdirSync(path.join(root, '.dna'), { recursive: true })
      fs.writeFileSync(path.join(root, '.dna/identity.yaml'), 'palette:\n  ink: "#14141a"\n')
      fs.writeFileSync(path.join(root, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['src'] }))
      for (const name of ['log.jsonl', 'decisions.jsonl', 'state.json']) {
        const file = path.join(root, '.dna', name)
        fs.mkdirSync(path.dirname(file), { recursive: true })
        fs.rmSync(file, { force: true })
        fs.symlinkSync('../a/x.jsonl', file)
        const r = dna(root, ['check'])
        const text = r.out + r.err
        expect(r.code === 1 && text.includes(`.dna/${name} is a chain of more than 32 links, or a loop`) && !/resolves to/.test(text), `(t) .dna/${name} through a loop is named as a loop (got ${r.code}: ${text})`)
        if (name !== 'state.json') fs.rmSync(file)
      }
      // review of #543 — doctor's fix for a loop is not "set allowOutside" (that does not mend a loop)
      const rules = JSON.parse(dna(root, ['doctor', '--json']).out).checks.find((c) => c.id === 'rules')
      expect(rules.status === 'unknown' && /is a chain of more than 32 links, or a loop/.test(rules.detail) && /replace that link/.test(rules.fix) && !/allowOutside/.test(rules.fix), `(t) doctor's rules line names the loop and its fix is the link, not allowOutside (${rules.fix})`)
      fs.rmSync(path.join(root, '.dna', 'state.json'))
      // a config's ledger key through the loop is not used at all (#685): named as ignored, the run goes on
      fs.writeFileSync(path.join(root, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['src'], logFile: 'a/x.jsonl' }))
      const ig = dna(root, ['check']), it = ig.out + ig.err
      expect(/"logFile": "a\/x\.jsonl" in ds-lint\.config\.json is ignored/.test(it) && !/chain of more than 32 links/.test(it), `(t) a config's logFile through a loop is ignored and named, not followed (got ${ig.code}: ${it})`)
    }
  }

  // ── (l) ──────────────────────────────────────────────────────────────────────────────────
  {
    const CORPUS = ['text-xs', '!text-xs', 'text-xs!', 'text-[color:red]', '!text-[color:red]', 'md:text-xs', 'md:!text-xs', 'hover:text-[color:red]', 'text-[length:var(--x)]', 'data-[state=open]:text-xs', "[&[data-x='a:b']]:p-2", 'has-(--x):p-2', 'bg-[url(a:b)]', 'bg-[image:url(a:b)]', '@md:text-xs', 'text-ink/50']
    // review of #543 — more arbitrary-value and `!` forms, and malformed ones
    CORPUS.push('!text-[14px]', 'text-[14px]!', 'md:!text-[color:red]', 'md:text-[color:red]!', '!md:text-xs', 'text-[color:var(--a,b)]', '[color:red]', 'hover:[color:red]', '[--x:1]', 'text-["a:b"]', "bg-[url('a:b')]", 'text-[a\\:b]', 'supports-[display:grid]:grid', 'group-hover/item:text-xs', 'text-(--x:y)', 'text-[color:red', ']:p-2', 'a:b:', ':p-2', '!', '')
    for (const c of CORPUS) {
      const a = splitVariants(c), b = splitBareClass(c)
      expect(a.variants === b.variants && a.rest === b.rest, `(l) splitBareClass agrees with splitVariants on ${JSON.stringify(c)} (${JSON.stringify(b)} vs ${JSON.stringify(a)})`)
    }
    // and on 20 000 random tokens over the characters that matter (a fixed seed: the same run every time)
    let seed = 543
    const rnd = (n) => { seed = (seed * 48271) % 2147483647; return seed % n } // MINSTD: exact in a double
    const ALPHA = ['[', ']', '(', ')', ':', '!', '"', "'", '\\', 'text-', 'xs', 'md', '-', '/']
    let disagree = null
    for (let i = 0; i < 20000 && !disagree; i++) {
      let c = ''
      for (let k = rnd(9); k >= 0; k--) c += ALPHA[rnd(ALPHA.length)]
      const a = splitVariants(c), b = splitBareClass(c)
      if (a.variants !== b.variants || a.rest !== b.rest) disagree = { c, a, b }
    }
    expect(!disagree, `(l) splitBareClass agrees with splitVariants on 20 000 random tokens${disagree ? ` — not on ${JSON.stringify(disagree.c)}: ${JSON.stringify(disagree.b)} vs ${JSON.stringify(disagree.a)}` : ''}`)
    const SIZES = { xs: 12 }, RGB = { ink: 'rgb(16, 16, 16)' }
    const run = (classes, computed) => {
      const el = { tagName: 'P', id: '', textContent: 'x', classList: classes, getAttribute: () => null, computed: { fontSize: '16px', color: 'rgb(0, 0, 0)', backgroundColor: 'rgba(0, 0, 0, 0)', ...computed } }
      const root = { isRoot: true, appendChild() {}, querySelectorAll: (sel) => (sel === '[data-ds-size]' ? [] : [el]) }
      const probe = { isProbe: true, style: { color: '' }, remove() {} }
      const saved = { document: globalThis.document, getComputedStyle: globalThis.getComputedStyle, CSS: globalThis.CSS }
      Object.assign(globalThis, {
        document: { querySelector: () => root, body: root, createElement: () => probe },
        getComputedStyle: (e) => {
          if (e.isRoot) return { getPropertyValue: (p) => (Object.hasOwn(RGB, p.slice(2)) ? '#101010' : '') }
          if (e.isProbe) { const n = /^var\(--(.+)\)$/.exec(e.style.color)?.[1]; return { color: n && Object.hasOwn(RGB, n) ? RGB[n] : 'rgba(0, 0, 0, 0)' } }
          return e.computed
        },
        CSS: { supports: () => true },
      })
      try { return inspectInPage({ fontMap: SIZES, colorNames: Object.keys(RGB), rootSelector: 'body' }) } finally {
        for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete globalThis[k]; else globalThis[k] = v }
      }
    }
    let r = run(['!text-xs'])
    expect(r.checked === 1 && r.violations.length === 1 && r.violations[0].cls === '!text-xs', `(l) a bare !text-xs is checked (checked ${r.checked}, ${JSON.stringify(r.violations)})`)
    r = run(['text-xs!'])
    expect(r.checked === 1 && r.violations.length === 1, `(l) a bare text-xs! is checked (checked ${r.checked})`)
    r = run(['text-xs', 'text-[color:red]'], { fontSize: '16px' })
    expect(r.checked === 1 && r.violations.length === 1 && r.violations[0].cls === 'text-xs', `(l) text-[color:red] is a bare class, not a variant: it hides nothing from text-xs (checked ${r.checked})`)
    // review of #543 — the case the old `!c.includes(':')` got wrong: a bare arbitrary value with a type
    // hint read as a variant, hiding the check of the bare token class beside it (as `text-[#f00]` never did)
    r = run(['text-ink', 'text-[color:red]'])
    expect(r.checked === 1 && r.violations[0]?.cls === 'text-ink', `(l) a bare text-[color:red] does not hide the colour check of text-ink (checked ${r.checked})`)
    r = run(['text-xs', 'text-[length:14px]'])
    expect(r.checked === 1 && r.violations[0]?.cls === 'text-xs', `(l) a bare text-[length:14px] does not hide the size check of text-xs (checked ${r.checked})`)
    r = run(['text-ink!'])
    expect(r.checked === 1 && r.violations.length === 1 && r.violations[0].prop === 'color', `(l) a bare text-ink! has its colour checked (checked ${r.checked}, ${JSON.stringify(r.violations)})`)
    r = run(['!bg-ink'])
    expect(r.checked === 1 && r.violations.length === 1 && r.violations[0].prop === 'background', `(l) a bare !bg-ink has its background checked (checked ${r.checked}, ${JSON.stringify(r.violations)})`)
    r = run(['text-ink', 'md:text-[color:red]'])
    expect(r.checked === 0, `(l) control: a variant arbitrary colour (md:text-[color:red]) still hides the colour check (checked ${r.checked})`)
    r = run(['text-ink', 'md:!text-[length:14px]'])
    expect(r.checked === 1 && r.violations[0]?.prop === 'color', `(l) a variant arbitrary length behind \`!\` hides the size check only (checked ${r.checked})`)
    r = run(['text-xs', 'md:text-lg'], { fontSize: '16px' })
    expect(r.checked === 0, `(l) control: a real size variant still hides the size check (checked ${r.checked})`)
  }
} finally {
  for (const d of tmps) fs.rmSync(d, { recursive: true, force: true })
}
if (failures) { console.log(`\n✗ small-fixes: ${failures} failed\n`); process.exit(1) }
console.log('\n✓ small-fixes: all checks passed\n')
