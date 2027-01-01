#!/usr/bin/env node
/**
 * Issue #662 — rebuilt components are gated. Fixtures are minimal copies of the team-scenario
 * baseline's real cases (a Tag that is Badge's span with Badge's classes; a hand-rolled
 * label/span/input next to Input; Table and Avatar, whose first JSX is an early return).
 *
 *   [library]  every exported component is matched or named: Table and Avatar (early returns) are
 *              matched by what they render last; a component made by a call, or rendering no JSX,
 *              is named with why
 *   [scorer]   the near-identical rule: the same root and almost the same feature set is a rebuild
 *              even below minEvidence; an unrelated small span is not; a wrapper is reuse
 *   [hook]     `dna hook install`'s hook runs similar on the staged change, through a real `git
 *              commit`: Tag beside Badge and the label/input beside Input are warnings naming the
 *              component and its path; `similar.block: true` blocks a new one, and keeps one the
 *              file already had a warning
 *   [merge]    a merge git commits itself runs dna's pre-merge-commit hook, which runs the same check
 *   [forms]    the 0.2.31–0.2.40 hook forms are dna's and outdated; `--json --only=similar` is refused
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { runSimilar } from '../core/index.mjs'
import { withOutputSink } from '../core/output.mjs'
import { hookContent, hookLine, hookLineGuarded, dnaLineOf, isDnaContent, isCurrentContent, PREVIOUS_STEPS, MERGE_HOOK_CONTENT } from '../core/hook.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const BIN = path.join(__dirname, '../bin/dna.mjs')
let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`); if (detail) console.log(`      ${String(typeof detail === 'function' ? detail() : detail).split('\n').join('\n      ')}`) } else console.log(`  ✓ ${msg}`) }
const tmps = []
const emptyGlobal = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dna-662-gitcfg-')), 'gitconfig'); tmps.push(path.dirname(emptyGlobal))
fs.writeFileSync(emptyGlobal, '')
const ENV = { ...process.env, GIT_CONFIG_GLOBAL: emptyGlobal, GIT_CONFIG_NOSYSTEM: '1' }
delete ENV.DNA_HOOK
const w = (root, f, c) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) }
const git = (root, ...args) => spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8', env: ENV })
const dna = (root, ...args) => { const r = spawnSync(process.execPath, [BIN, ...args], { cwd: root, encoding: 'utf8', env: ENV }); return { code: r.status, out: `${r.stdout}${r.stderr}` } }
const similar = async (root, opts = {}) => { const lines = []; const result = await withOutputSink((a) => { lines.push(a.map(String).join(' ')) }, () => runSimilar({ root, ...opts })); return { result, out: lines.join('\n') } }

// ── the library (minimal copies of the starter's components) ──────────────────────────────────
const BADGE = `import type { ReactNode } from 'react';
const toneClasses = { neutral: 'bg-gray-100 text-gray-700', primary: 'bg-primary-50 text-primary-700' };
/** Small status label. */
export function Badge({ tone = 'neutral', children }: { tone?: 'neutral' | 'primary'; children: ReactNode }) {
  return (
    <span className={\`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium \${toneClasses[tone]}\`}>
      {children}
    </span>
  );
}
`
const TAG = `const planClasses = { Free: 'bg-gray-100 text-gray-700', Pro: 'bg-primary-50 text-primary-700' };
/** Pill showing a billing plan tier. */
export function Tag({ plan }: { plan: 'Free' | 'Pro' }) {
  return (
    <span className={\`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium \${planClasses[plan]}\`}>
      {plan}
    </span>
  );
}
`
const INPUT = `export function Input({ label, hint, error, id }: { label: string; hint?: string; error?: string; id?: string }) {
  const inputId = id ?? label;
  return (
    <label htmlFor={inputId} className="flex flex-col gap-1">
      <span className="text-sm font-medium text-gray-700">{label}</span>
      <input id={inputId} className={\`h-10 rounded-md border bg-surface px-3 text-sm text-gray-900 outline-none focus:border-primary-500 \${error ? 'border-danger-600' : 'border-border'}\`} />
      {error ? <span className="text-xs text-danger-600">{error}</span> : hint && <span className="text-xs text-gray-500">{hint}</span>}
    </label>
  );
}
`
const TABLE = `export function Table({ rows, empty }: { rows: string[]; empty?: string }) {
  if (rows.length === 0 && empty) return <>{empty}</>;
  return (
    <div className="overflow-hidden rounded-lg border border-border">
      <table className="w-full border-collapse text-sm">
        <thead className="bg-gray-50"><tr><th className="px-4 py-3 text-xs font-semibold uppercase text-gray-500">Name</th></tr></thead>
        <tbody className="bg-surface">{rows.map((r) => <tr key={r} className="border-t border-border"><td className="px-4 py-3 text-gray-700">{r}</td></tr>)}</tbody>
      </table>
    </div>
  );
}
`
const MODAL = `export function Modal({ open, title, children }: { open: boolean; title: string; children: string }) {
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div role="dialog" className="w-full max-w-md rounded-xl bg-surface p-6 shadow-card">
        <h2 className="mb-4 text-lg font-semibold text-gray-900">{title}</h2>
        <div className="text-sm text-gray-700">{children}</div>
      </div>
    </div>
  );
}
`
const AVATAR = `export function Avatar({ name, src }: { name: string; src?: string }) {
  if (src) return <img src={src} alt={name} className="rounded-full object-cover" />;
  return <span aria-label={name} className="inline-flex items-center justify-center rounded-full bg-primary-100 font-medium text-primary-700">{name}</span>;
}
`
const ICONS = `function base(d: string) { return function Icon() { return <svg viewBox="0 0 24 24"><path d={d} /></svg>; }; }
export const BellIcon = base('M6 8a6 6 0 0 1 12 0');
`
const PORTAL = `import { createPortal } from 'react-dom';
export function PageActions({ children, slot }: { children: string; slot: HTMLElement | null }) {
  return slot ? createPortal(children, slot) : null;
}
`
const PRIMARY = `import { Badge } from './Badge';
export function PrimaryBadge({ children }: { children: string }) {
  return <Badge tone="primary">{children}</Badge>;
}
`
// the onboarding page's hand-rolled field (app/pages/OnboardingPage.tsx:69 in the baseline). #675: the
// baseline's was a <select>, which is not a rebuild of Input (an <input>): the field here is an <input>
const ONBOARDING = `export function OnboardingPage({ size, setSize }: { size: string; setSize: (s: string) => void }) {
  return (
    <main className="mx-auto max-w-3xl p-8">
      <label className="flex flex-col gap-1">
        <span className="text-sm font-medium text-gray-700">Team size</span>
        <input value={size} onChange={(e) => setSize(e.target.value)} className="h-10 rounded-md border border-border bg-surface px-3 text-sm text-gray-900 outline-none focus:border-primary-500" />
      </label>
    </main>
  );
}
`
const IDENTITY = 'palette:\n  brand: { value: "#0055aa", from: code }\nscales:\n  spacing: 4\n'
const LIB = { 'app/components/Badge.tsx': BADGE, 'app/components/Input.tsx': INPUT, 'app/components/Table.tsx': TABLE, 'app/components/Modal.tsx': MODAL, 'app/components/Avatar.tsx': AVATAR, 'app/components/icons.tsx': ICONS, 'app/components/PageActions.tsx': PORTAL }
function project(prefix, files = {}, similarCfg = undefined) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `dna-662-${prefix}-`))); tmps.push(root)
  w(root, '.dna/identity.yaml', IDENTITY)
  w(root, 'app/index.css', ':root { --brand: #0055aa; }\n')
  w(root, 'ds-lint.config.json', JSON.stringify({ engine: 'old', includePaths: ['app'], tokenSources: ['app/index.css'], inventory: { dirs: ['app/components'] }, rules: { 'color-family-allowlist': { severity: 'off' } }, ...(similarCfg ? { similar: similarCfg } : {}) }))
  for (const [f, c] of Object.entries({ ...LIB, ...files })) w(root, f, c)
  return root
}
const FINDING = (file, name, comp) => new RegExp(`^ {2}${file.replace(/[.]/g, '\\.')}:\\d+ {2}\\d+% match to <${name}> \\(${comp.replace(/[.]/g, '\\.')}\\); use it instead of rebuilding it$`, 'm')

try {
  // ── [library] ───────────────────────────────────────────────────────────────────────────────
  console.log('\n[library] every exported component is matched or named (#662)')
  {
    const root = project('lib', {
      'app/pages/Rebuilds.tsx': `export function Rebuilds({ rows }: { rows: string[] }) {
  return (
    <section>
      <div className="overflow-hidden rounded-lg border border-border">
        <table className="w-full border-collapse text-sm">
          <thead className="bg-gray-50"><tr><th className="px-4 py-3 text-xs font-semibold uppercase text-gray-500">Name</th></tr></thead>
          <tbody className="bg-surface">{rows.map((r) => <tr key={r} className="border-t border-border"><td className="px-4 py-3 text-gray-700">{r}</td></tr>)}</tbody>
        </table>
      </div>
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
        <div className="w-full max-w-md rounded-xl bg-surface p-6 shadow-card">
          <h2 className="mb-4 text-lg font-semibold text-gray-900">Delete?</h2>
          <div className="text-sm text-gray-700">Sure?</div>
        </div>
      </div>
      <span className="inline-flex items-center justify-center rounded-full bg-primary-100 font-medium text-primary-700">AB</span>
    </section>
  );
}
`,
    })
    const { result, out } = await similar(root, { audit: true })
    expect(FINDING('app/pages/Rebuilds.tsx', 'Table', 'app/components/Table.tsx').test(out), '[library] Table (first JSX an early `return <>{empty}</>`) is in the library: its rebuild is caught', out)
    expect(FINDING('app/pages/Rebuilds.tsx', 'Modal', 'app/components/Modal.tsx').test(out), '[library] Modal (an early `return null`) is in the library: its rebuild is caught', out)
    expect(FINDING('app/pages/Rebuilds.tsx', 'Avatar', 'app/components/Avatar.tsx').test(out), '[library] Avatar (an early `return <img …/>`) is matched by the span it renders last', out)
    const names = result.unmatchedComponents?.components.map((u) => `${u.name}:${u.reason}`) ?? []
    expect(JSON.stringify(names) === JSON.stringify(['BellIcon:no-function-body', 'PageActions:no-jsx']), `[library] what is still not matched is named, with why (${JSON.stringify(names)})`, out)
    expect(/ℹ 5 of 7 library component\(s\) can be matched; a rebuild of these cannot be detected: BellIcon \(made by calling base\(…\), which dna does not follow\), PageActions \(renders no JSX dna can see\)/.test(out), '[library] …on one ℹ line with the count', out)
  }

  // ── [scorer] ────────────────────────────────────────────────────────────────────────────────
  console.log('\n[scorer] the near-identical rule (#662)')
  {
    const root = project('scorer', {
      'app/components/Tag.tsx': TAG,
      'app/components/PrimaryBadge.tsx': PRIMARY,
      'app/pages/Plan.tsx': `export function Plan() {
  return (
    <div>
      <span className="inline-flex items-center rounded-full px-2 py-0.5 text-xs">Pro</span>
      <span className="block truncate text-sm text-gray-500 underline mt-2">unrelated</span>
    </div>
  );
}
`,
    })
    const { result, out } = await similar(root, { audit: true })
    const pill = result.findings?.find((f) => f.file === 'app/pages/Plan.tsx')
    expect(pill?.name === 'Badge' && pill.via === 'near-identical', `[scorer] a span with Badge's root and all but one of its classes (a 7-feature bag, under minEvidence 8) is a rebuild of Badge (${JSON.stringify(pill)})`, out)
    expect(result.findings?.filter((f) => f.file === 'app/pages/Plan.tsx').length === 1, '[scorer] the unrelated span with the same number of classes is not flagged', out)
    expect(FINDING('app/components/Tag.tsx', 'Badge', 'app/components/Badge.tsx').test(out) && /library component Tag is nearly identical to Badge/.test(out), '[scorer] --audit: Tag in the library is reported as a copy of Badge, once', out)
    expect(!result.findings?.some((f) => f.file === 'app/components/Badge.tsx'), '[scorer] …and Badge is not reported as a copy of Tag', out)
    expect(!result.findings?.some((f) => f.file === 'app/components/PrimaryBadge.tsx'), '[scorer] a component whose root is a library component (a wrapper) is reuse, not a copy', out)
    expect(result.code === 0, '[scorer] without similar.block: exit 0')
  }

  // ── [hook] ──────────────────────────────────────────────────────────────────────────────────
  console.log('\n[hook] the installed hook runs similar on the staged change (#662)')
  const hooked = (prefix, cfg) => {
    const root = project(prefix, {}, cfg)
    w(root, 'node_modules/.bin/dna', `#!/bin/sh\nexec "${process.execPath}" "${BIN}" "$@"\n`); fs.chmodSync(path.join(root, 'node_modules/.bin/dna'), 0o755)
    w(root, '.gitignore', 'node_modules\n')
    git(root, 'init', '-q', '-b', 'main'); git(root, 'add', '-A'); git(root, 'commit', '-qm', 'init')
    const inst = dna(root, 'hook', 'install')
    return { root, inst }
  }
  const head = (root) => git(root, 'rev-parse', 'HEAD').stdout.trim()
  const commit = (root, msg = 'c') => { const b = head(root); const r = git(root, 'commit', '-q', '-m', msg); return { code: r.status, landed: head(root) !== b, out: `${r.stdout}${r.stderr}` } }
  {
    const { root, inst } = hooked('hook')
    expect(inst.code === 0 && fs.readFileSync(path.join(root, '.git/hooks/pre-commit'), 'utf8').includes('DNA_HOOK=1 DNA_HOOK_SIMILAR=1 "$DNA" check --only=lint,cn ||'), '[hook] dna hook install writes a hook whose check runs similar (asked with DNA_HOOK_SIMILAR=1)', inst.out)
    w(root, 'app/components/Tag.tsx', TAG); git(root, 'add', '-A')
    const c1 = commit(root)
    expect(c1.code === 0 && c1.landed && FINDING('app/components/Tag.tsx', 'Badge', 'app/components/Badge.tsx').test(c1.out) && /^⚠ similar — /m.test(c1.out), '[hook] Tag next to Badge: a warning naming Badge and its path; the commit lands', c1.out)
    w(root, 'app/pages/OnboardingPage.tsx', ONBOARDING); git(root, 'add', '-A')
    const c2 = commit(root)
    expect(c2.code === 0 && c2.landed && FINDING('app/pages/OnboardingPage.tsx', 'Input', 'app/components/Input.tsx').test(c2.out), '[hook] the hand-rolled label/input next to Input: a warning naming Input and its path', c2.out)
    w(root, 'app/pages/Other.tsx', 'export const Other = () => <p className="text-sm">hi</p>\n'); git(root, 'add', '-A')
    const c3 = commit(root)
    expect(c3.code === 0 && c3.landed && !/match to </.test(c3.out), '[hook] a change with no rebuild: no similar finding', c3.out)
    // the staged blob is judged, not the working tree (as lint since #557)
    w(root, 'app/pages/Staged.tsx', ONBOARDING.replace('OnboardingPage', 'Staged')); git(root, 'add', '-A'); w(root, 'app/pages/Staged.tsx', 'export const Staged = () => <p className="text-sm">clean</p>\n')
    const c4 = commit(root)
    expect(c4.code === 0 && FINDING('app/pages/Staged.tsx', 'Input', 'app/components/Input.tsx').test(c4.out), '[hook] the staged rebuild is found though the working tree no longer has it', c4.out)
    git(root, 'add', '-A'); commit(root)
    w(root, 'app/pages/Unstaged.tsx', 'export const Unstaged = () => <p className="text-sm">clean</p>\n'); git(root, 'add', '-A'); w(root, 'app/pages/Unstaged.tsx', ONBOARDING.replace('OnboardingPage', 'Unstaged'))
    const c5 = commit(root)
    expect(c5.code === 0 && c5.landed && !/match to </.test(c5.out), '[hook] a rebuild only in the working tree (not staged) is not reported', c5.out)
  }
  {
    const { root } = hooked('block', { block: true })
    w(root, 'app/components/Tag.tsx', TAG); git(root, 'add', '-A')
    const c1 = commit(root)
    expect(c1.code !== 0 && !c1.landed && /^✗ similar — 1 subtree\(s\) look like a rebuild .* similar\.block: true, 1 of them blocks:$/m.test(c1.out) && FINDING('app/components/Tag.tsx', 'Badge', 'app/components/Badge.tsx').test(c1.out), '[hook] similar.block: true — a new Tag beside Badge blocks the commit, naming Badge', c1.out)
    git(root, 'reset', '-q'); fs.rmSync(path.join(root, 'app/components/Tag.tsx'))
    // a rebuild the file already had: committed past the hook, then the file edited elsewhere
    w(root, 'app/pages/OnboardingPage.tsx', ONBOARDING); git(root, 'add', '-A'); git(root, 'commit', '-qm', 'pre-existing', '--no-verify')
    w(root, 'app/pages/OnboardingPage.tsx', ONBOARDING.replace('max-w-3xl p-8', 'max-w-3xl p-6')); git(root, 'add', '-A')
    const c2 = commit(root)
    expect(c2.code === 0 && c2.landed && FINDING('app/pages/OnboardingPage.tsx', 'Input', 'app/components/Input.tsx').test(c2.out) && /already in this file before the change — a warning, not blocking/.test(c2.out), '[hook] similar.block: true — a rebuild the file already had stays a warning; the commit lands', c2.out)
    w(root, 'app/pages/OnboardingPage.tsx', ONBOARDING.replace('</main>', `<label className="flex flex-col gap-1"><span className="text-sm font-medium text-gray-700">Role</span><input className="h-10 rounded-md border border-border bg-surface px-3 text-sm text-gray-900 outline-none focus:border-primary-500" /></label>\n    </main>`)); git(root, 'add', '-A')
    const c3 = commit(root)
    expect(c3.code !== 0 && !c3.landed && /^✗ similar — 2 subtree\(s\).*2 of them block:$/m.test(c3.out) && !/ERROR /.test(c3.out), '[hook] similar.block: true — a second rebuild of Input in that file (the count rose) blocks', c3.out)
  }

  // ── [merge] ─────────────────────────────────────────────────────────────────────────────────
  console.log('\n[merge] a merge commit is checked like any other change (#662)')
  for (const block of [false, true]) {
    const { root, inst } = hooked(`merge-${block}`, block ? { block: true } : undefined)
    const mh = path.join(root, '.git/hooks/pre-merge-commit')
    expect(fs.existsSync(mh) && fs.readFileSync(mh, 'utf8') === MERGE_HOOK_CONTENT && (fs.statSync(mh).mode & 0o111) !== 0 && /✓ pre-merge-commit hook installed → \.git\/hooks\/pre-merge-commit/.test(inst.out), `[merge] dna hook install writes an executable pre-merge-commit (block ${block})`, inst.out)
    git(root, 'checkout', '-q', '-b', 'feature')
    w(root, 'app/components/Tag.tsx', TAG); git(root, 'add', '-A'); git(root, 'commit', '-qm', 'tag', '--no-verify')
    git(root, 'checkout', '-q', 'main')
    w(root, 'app/other.css', '.a { color: var(--brand); }\n'); git(root, 'add', '-A'); git(root, 'commit', '-qm', 'main side')
    const before = head(root)
    const m = git(root, 'merge', '--no-ff', '-m', 'merge feature', 'feature')
    const out = `${m.stdout}${m.stderr}`
    const merged = head(root) !== before
    if (!block) expect(m.status === 0 && merged && FINDING('app/components/Tag.tsx', 'Badge', 'app/components/Badge.tsx').test(out), '[merge] git merge (no conflict): the merge is checked, Tag named as a copy of Badge; the merge lands', out)
    else expect(m.status !== 0 && !merged && FINDING('app/components/Tag.tsx', 'Badge', 'app/components/Badge.tsx').test(out), '[merge] similar.block: true — the merge that brings Tag in is refused', out)
    const re = dna(root, 'hook', 'install')
    expect(re.code === 0 && !/pre-merge-commit hook (installed|updated)/.test(re.out), `[merge] a re-install leaves dna's pre-merge-commit as it is (block ${block})`, re.out)
  }
  {
    const root = project('merge-foreign')
    git(root, 'init', '-q', '-b', 'main')
    w(root, '.git/hooks/pre-merge-commit', '#!/bin/sh\necho mine\n')
    const r = dna(root, 'hook', 'install')
    expect(r.code === 0 && fs.readFileSync(path.join(root, '.git/hooks/pre-merge-commit'), 'utf8') === '#!/bin/sh\necho mine\n' && /pre-merge-commit already exists and wasn't installed by dna: a merge git commits itself runs that file/.test(r.out) && r.out.includes('"$(dirname "$0")/pre-commit" || exit 1'), '[merge] a pre-merge-commit dna did not write is kept byte for byte, and the line to add is printed', r.out)
  }

  {
    // a directory of generated stubs (husky v9 layout): the stub dir is not written; the file to add is named
    const root = project('merge-stubs')
    git(root, 'init', '-q', '-b', 'main')
    const gen = path.join(root, '.husky/_')
    w(root, '.husky/_/h', '#!/usr/bin/env sh\nn=$(basename "$0")\ns=$(dirname "$(dirname "$0")")/$n\n\n[ ! -f "$s" ] && exit 0\n\nsh -e "$s" "$@"\n')
    w(root, '.husky/_/pre-commit', '#!/usr/bin/env sh\n. "$(dirname "$0")/h"')
    w(root, '.husky/_/pre-merge-commit', '#!/usr/bin/env sh\n. "$(dirname "$0")/h"')
    w(root, '.husky/pre-commit', 'echo user-hook\n')
    git(root, 'config', 'core.hooksPath', '.husky/_')
    const r = dna(root, 'hook', 'install', '--force')
    expect(r.code === 0 && fs.readFileSync(path.join(gen, 'pre-merge-commit'), 'utf8') === '#!/usr/bin/env sh\n. "$(dirname "$0")/h"' && !fs.existsSync(path.join(root, '.husky/pre-merge-commit')) && /Create \.husky\/pre-merge-commit with this line to run the same check: "\$\(dirname "\$0"\)\/pre-commit" \|\| exit 1/.test(r.out), '[merge] generated stubs (husky): nothing written beside them; the file to create and its line are named', r.out)
  }

  // ── [compat] an older dna runs the new hook ─────────────────────────────────────────────────
  console.log('\n[compat] a hook written by this dna, run by an older one, never fails a commit for it (#662 review)')
  {
    const root = project('compat', { 'app/a.css': '.a { padding: 8px; }\n' })
    w(root, '.dna/identity.yaml', 'palette:\n  brand: { value: "#0055aa", from: code }\nscales:\n  spacing: 8\n  type:\n    body: { value: "14", from: code }\nfamilies:\n  allowed: []\n')
    w(root, 'app/tokens.css', ':root { --brand: #0055aa; --spacing-1: 8px; --spacing-2: 16px; --spacing-3: 24px; }\n')
    w(root, 'ds-lint.config.json', JSON.stringify({ engine: 'old', includePaths: ['app'], tokenSources: ['app/tokens.css'], inventory: { dirs: ['app/components'] }, rules: { 'color-family-allowlist': { severity: 'off' } } }))
    // a dna of 0.2.39's kind: `--only` naming similar is a step it does not have (exit 1, nothing run);
    // DNA_HOOK_SIMILAR means nothing to it; anything else runs as this dna does
    const pkg = path.join(root, 'node_modules/@calibrate-ds/dna')
    w(pkg, 'package.json', JSON.stringify({ name: '@calibrate-ds/dna', version: '0.2.39' }))
    w(pkg, 'bin/dna.mjs', `#!${process.execPath}
import { spawnSync } from 'node:child_process'
const args = process.argv.slice(2)
if (args.some((a) => a.startsWith('--only=') && a.slice(7).split(',').includes('similar'))) { console.error('dna check: --only names a step dna does not have: "similar". The steps are lint, cn, render, manifest; nothing was run'); process.exit(1) }
const env = { ...process.env }; delete env['DNA_HOOK_' + 'SIMILAR']
process.exit(spawnSync(process.execPath, [${JSON.stringify(BIN)}, ...args], { stdio: 'inherit', env }).status ?? 1)
`)
    fs.chmodSync(path.join(pkg, 'bin/dna.mjs'), 0o755)
    fs.mkdirSync(path.join(root, 'node_modules/.bin'), { recursive: true })
    fs.symlinkSync('../@calibrate-ds/dna/bin/dna.mjs', path.join(root, 'node_modules/.bin/dna'))
    w(root, '.gitignore', 'node_modules\n')
    git(root, 'init', '-q', '-b', 'main'); git(root, 'add', '-A'); git(root, 'commit', '-qm', 'init')
    const inst = dna(root, 'hook', 'install')
    const body = fs.readFileSync(path.join(root, '.git/hooks/pre-commit'), 'utf8')
    expect(inst.code === 0 && body === hookContent() && /ℹ the dna this hook runs \(\.\/node_modules\/\.bin\/dna, 0\.2\.39\) has no similar step: commits are checked by lint and cn until it is upgraded/.test(inst.out), '[compat] install with an older local dna: the hook it writes is safe for it, and one line says similar will not run', inst.out)
    w(root, 'app/components/Tag.tsx', TAG); git(root, 'add', '-A')
    const c1 = commit(root)
    expect(c1.code === 0 && c1.landed && !/names a step dna does not have/.test(c1.out), '[compat] a commit through the new hook, run by the older dna, lands (no step refused)', c1.out)
    w(root, 'app/a.css', '.a { padding: 8px; }\n.c { padding: 17px; }\n'); git(root, 'add', '-A')
    const c2 = commit(root)
    expect(c2.code !== 0 && !c2.landed && /ERROR /.test(c2.out), '[compat] …and lint still gates it: off-grid drift blocks', c2.out)
  }

  // ── [vendored] ──────────────────────────────────────────────────────────────────────────────
  console.log('\n[vendored] vendored shadcn primitives never block (#662 review)')
  {
    const DIALOG = (p) => `import * as React from 'react'
import { cn } from '../../lib/utils'
const ${p}Header = ({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
  <div className={cn('flex flex-col space-y-2 text-center sm:text-left', className)} {...props} />
)
const ${p}Footer = ({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) => (
  <div className={cn('flex flex-col-reverse sm:flex-row sm:justify-end sm:space-x-2', className)} {...props} />
)
export { ${p}Header, ${p}Footer }
`
    const { root } = hooked('vendored', { block: true })
    w(root, 'components.json', JSON.stringify({ aliases: { components: './app/components', ui: './app/components/ui' }, tailwind: {} }))
    w(root, 'app/components/ui/dialog.tsx', DIALOG('Dialog')); git(root, 'add', '-A'); git(root, 'commit', '-qm', 'dialog', '--no-verify')
    w(root, 'app/components/ui/alert-dialog.tsx', DIALOG('AlertDialog')); git(root, 'add', '-A')
    const c = commit(root)
    expect(c.code === 0 && c.landed && !/match to </.test(c.out) && /ℹ 2 vendored library component\(s\) not compared with the rest of the library \(their primitives share shapes by design\): AlertDialogHeader, AlertDialogFooter/.test(c.out), '[vendored] similar.block: true — adding alert-dialog next to dialog (identical header/footer) neither blocks nor warns; the skip is named', c.out)
    const a = await similar(root, { audit: true })
    expect(!a.result.findings?.length && a.result.code === 0, '[vendored] --audit: no finding and exit 0 for the vendored pair', a.out)
  }

  // ── [forms] ─────────────────────────────────────────────────────────────────────────────────
  console.log('\n[forms] the hook forms of 0.2.31 to 0.2.40 (#662)')
  {
    for (const cp of [undefined, 'x.json']) {
      expect(isDnaContent(hookContent(cp, false, PREVIOUS_STEPS), cp) && !isCurrentContent(hookContent(cp, false, PREVIOUS_STEPS), cp) && isCurrentContent(hookContent(cp, false), cp), `[forms] the 0.2.40 hook body is dna's and outdated; today's is current (config ${cp ?? 'none'})`)
      const l = dnaLineOf(hookLine(cp, false, PREVIOUS_STEPS))
      expect(l && l.current === false && !l.guarded, `[forms] the 0.2.40 line is dna's and outdated (config ${cp ?? 'none'})`)
      const g = dnaLineOf(hookLineGuarded(cp, PREVIOUS_STEPS))
      expect(g && g.guarded && g.current === false && g.stale === 'no-similar', `[forms] the 0.2.40 guarded line is dna's, outdated: it runs no similar step (config ${cp ?? 'none'})`)
    }
    const root = project('forms')
    const j = dna(root, 'check', '--json', '--only=similar')
    expect(j.code === 1 && /similar runs in the human `dna check --only=…,similar` and in `dna similar`, not in --json/.test(j.out), '[forms] `dna check --json --only=similar` is refused, saying where similar runs', j.out)
    const bad = project('badblock', {}, { block: 'yes' })
    const b = await similar(bad, { audit: true })
    expect(b.result.configWarnings?.some((x) => /similar\.block must be true or false — got "yes"/.test(x)), '[forms] a similar.block that is not a boolean is a named warning (advisory kept)', b.out)
  }
} finally {
  for (const t of tmps) fs.rmSync(t, { recursive: true, force: true })
}
console.log(failures ? `\n✗ similar-rebuild-gate — ${failures} failure(s)` : '\n✓ similar-rebuild-gate — rebuilds gated, library complete, merges checked')
process.exit(failures ? 1 : 0)
