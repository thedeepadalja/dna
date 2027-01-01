#!/usr/bin/env node
/**
 * Issue #675 — `dna similar` names the COPY, not the original; and a native form element is not a
 * rebuild of a component whose root is another element.
 *
 * The team-scenario b2 cases: a new Tag next to Badge, a new Chip next to StatusLabel (the old
 * order — the later of two names — flagged the ORIGINAL), a later ticket that only edits
 * StatusLabel while Chip already exists, a Tag that wraps Badge while Badge is edited, and a
 * `<select>` with an Input's classes (ORB-107).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { runSimilar } from '../core/index.mjs'
import { withOutputSink } from '../core/output.mjs'

let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`); if (detail) console.log(`      ${String(detail).split('\n').join('\n      ')}`) } else console.log(`  ✓ ${msg}`) }
const tmps = []
const gitCfg = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dna-675-gitcfg-')), 'gitconfig'); tmps.push(path.dirname(gitCfg)); fs.writeFileSync(gitCfg, '')
const ENV = { ...process.env, GIT_CONFIG_GLOBAL: gitCfg, GIT_CONFIG_NOSYSTEM: '1' }
const git = (root, ...a) => spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...a], { cwd: root, encoding: 'utf8', env: ENV })
const w = (root, f, c) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) }
const similar = async (root, opts = {}) => { const lines = []; const result = await withOutputSink((a) => { lines.push(a.map(String).join(' ')) }, () => runSimilar({ root, ...opts })); return { result, out: lines.join('\n') } }

const pill = (name, extra = '') => `export function ${name}({ children }: { children: string }) {
  return (
    <span className="inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium bg-gray-100 text-gray-700${extra}">
      {children}
    </span>
  );
}
`
const INPUT = `export function Input({ label, hint, id }: { label: string; hint?: string; id?: string }) {
  return (
    <label htmlFor={id} className="flex flex-col gap-1">
      <span className="text-sm font-medium text-gray-700">{label}</span>
      <input id={id} className="h-10 rounded-md border bg-surface px-3 text-sm text-gray-900 outline-none focus:border-primary-500" />
      {hint && <span className="text-xs text-gray-500">{hint}</span>}
    </label>
  );
}
`
function project(files) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dna-675-'))); tmps.push(root)
  w(root, '.dna/identity.yaml', 'palette:\n  brand: { value: "#0055aa", from: code }\nscales:\n  spacing: 4\n')
  w(root, 'app/index.css', ':root { --brand: #0055aa; }\n')
  w(root, 'ds-lint.config.json', JSON.stringify({ includePaths: ['app'], tokenSources: ['app/index.css'], inventory: { dirs: ['app/components'] }, rules: { 'color-family-allowlist': { severity: 'off' } } }))
  w(root, '.gitignore', '.dna/log.jsonl\n.dna/state.json\n')
  for (const [f, c] of Object.entries(files)) w(root, f, c)
  git(root, 'init', '-q', '-b', 'main'); git(root, 'add', '-A'); git(root, 'commit', '-qm', 'init')
  return root
}
const onFile = (result, file) => (result.findings ?? []).filter((f) => f.file === file)

try {
  console.log('\n[new file] a Tag added next to Badge: the warning names Tag (the new file) as the copy of Badge')
  {
    const root = project({ 'app/components/Badge.tsx': pill('Badge') })
    w(root, 'app/components/Tag.tsx', pill('Tag'))
    const { result, out } = await similar(root)
    expect(onFile(result, 'app/components/Tag.tsx').some((f) => f.name === 'Badge' && f.component === 'Tag'), '[new file] Tag.tsx is flagged, naming Badge to reuse', out)
    expect(onFile(result, 'app/components/Badge.tsx').length === 0, '[new file] Badge.tsx (the original) is not flagged', out)
  }

  console.log('\n[same file] both components in one changed file: the one added in this change is the copy, whatever the names sort to')
  {
    // Chip sorts BEFORE StatusLabel: the old "the later of the two" rule named StatusLabel
    const root = project({ 'app/components/status.tsx': pill('StatusLabel') })
    w(root, 'app/components/status.tsx', `${pill('StatusLabel')}\n${pill('Chip')}`)
    const { result, out } = await similar(root)
    const f = onFile(result, 'app/components/status.tsx')
    expect(f.length === 1 && f[0].component === 'Chip' && f[0].name === 'StatusLabel', `[same file] Chip (added now) is the copy of StatusLabel (${JSON.stringify(f.map((x) => [x.component, x.name]))})`, out)
    expect(/library component Chip is nearly identical to StatusLabel/.test(out), '[same file] the printed line says so', out)
    // and the other way round: Zed sorts after, is added, and is the copy
    const root2 = project({ 'app/components/status.tsx': pill('StatusLabel') })
    w(root2, 'app/components/status.tsx', `${pill('StatusLabel')}\n${pill('Zed')}`)
    const r2 = await similar(root2)
    const f2 = onFile(r2.result, 'app/components/status.tsx')
    expect(f2.length === 1 && f2[0].component === 'Zed', '[same file] a name that sorts later and is added is still the copy', r2.out)
  }

  console.log('\n[two files] one new, one edited: the new file is flagged; edited-only pairs are not this change\'s')
  {
    const root = project({ 'app/components/StatusLabel.tsx': pill('StatusLabel') })
    w(root, 'app/components/Chip.tsx', pill('Chip')); git(root, 'add', '-A'); git(root, 'commit', '-qm', 'chip')
    // a later ticket edits the ORIGINAL only
    w(root, 'app/components/StatusLabel.tsx', pill('StatusLabel', ' shadow-sm'))
    const { result, out } = await similar(root)
    expect(onFile(result, 'app/components/StatusLabel.tsx').length === 0, '[two files] editing the original StatusLabel does not flag it as a rebuild of Chip', out)
    expect(result.preexistingNearIdentical?.count === 1 && /1 pair\(s\) of library components were already nearly identical before this change and a component of each was edited \(StatusLabel ~ Chip\)/.test(out), '[two files] …and the pair is named on one ℹ line, never dropped in silence', out)
    const a = await similar(root, { audit: true })
    expect((a.result.findings ?? []).some((f) => f.component), '[two files] --audit still lists the pair', a.out)
    // a new file AND an edited original in the same change: the new one is the copy
    const root2 = project({ 'app/components/StatusLabel.tsx': pill('StatusLabel') })
    w(root2, 'app/components/StatusLabel.tsx', pill('StatusLabel', ' shadow-sm')); w(root2, 'app/components/Chip.tsx', pill('Chip', ' shadow-sm'))
    const r2 = await similar(root2)
    expect(onFile(r2.result, 'app/components/Chip.tsx').length === 1 && onFile(r2.result, 'app/components/StatusLabel.tsx').length === 0, '[two files] edited original + new copy in one change: only the new file is flagged', r2.out)
  }

  console.log('\n[edited into a copy] Badge and Pill both at the base and different: rewriting Pill into Badge\'s classes is this change\'s copy')
  {
    const PILL_OLD = `export function Pill({ children }: { children: string }) {
  return (
    <div className="flex gap-2 border-l-4 border-blue-500 bg-blue-50 p-3 text-blue-900 shadow-md">
      <strong className="font-semibold uppercase tracking-wide">{children}</strong>
    </div>
  );
}
`
    const root = project({ 'app/components/Badge.tsx': pill('Badge'), 'app/components/Pill.tsx': PILL_OLD })
    w(root, 'app/components/Pill.tsx', pill('Pill'))
    const { result, out } = await similar(root)
    expect(onFile(result, 'app/components/Pill.tsx').some((f) => f.component === 'Pill' && f.name === 'Badge'), '[edited into a copy] Pill.tsx is flagged as a copy of Badge', out)
    expect(!result.preexistingNearIdentical && !/already nearly identical/.test(out), '[edited into a copy] …and not called "already in the library"', out)
  }

  console.log('\n[twins at the base] two components already near-identical at the base, both edited: one ℹ line, one entry per pair, no contradictory headline')
  {
    const root = project({ 'app/components/StatusLabel.tsx': pill('StatusLabel'), 'app/components/Chip.tsx': pill('Chip') })
    w(root, 'app/components/StatusLabel.tsx', pill('StatusLabel', ' shadow-sm')); w(root, 'app/components/Chip.tsx', pill('Chip', ' shadow-sm'))
    const { result, out } = await similar(root)
    expect(!(result.findings ?? []).length, '[twins at the base] neither is flagged (they were twins before this change)', out)
    expect(result.preexistingNearIdentical?.count === 1 && /\((?:Chip ~ StatusLabel|StatusLabel ~ Chip)\)/.test(out) && !/Chip ~ StatusLabel, StatusLabel ~ Chip|StatusLabel ~ Chip, Chip ~ StatusLabel/.test(out), '[twins at the base] the pair is listed once, not once per side', out)
    expect(!/none is nearly identical to another/.test(out) && /none is a new near-identical copy \(1 pair\(s\) already were before this change, above\)/.test(out), '[twins at the base] the headline does not say "none is nearly identical"', out)
  }

  console.log('\n[wrapper] a Tag that wraps Badge is reuse: editing Badge does not flag Badge as a copy of Tag')
  {
    const root = project({
      'app/components/Badge.tsx': pill('Badge'),
      'app/components/Tag.tsx': `import { Badge } from './Badge';\nexport function Tag({ children }: { children: string }) { return <Badge>{children}</Badge>; }\n`,
    })
    w(root, 'app/components/Badge.tsx', pill('Badge', ' shadow-sm'))
    const { result, out } = await similar(root)
    expect(onFile(result, 'app/components/Badge.tsx').length === 0, '[wrapper] Badge is not flagged as a rebuild of the Tag that wraps it', out)
  }

  console.log('\n[link at base] a base file that is a symlink is not "absent": its component is not the added one')
  {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dna-675-link-'))); tmps.push(root)
    w(root, '.dna/identity.yaml', 'palette:\n  brand: { value: "#0055aa", from: code }\nscales:\n  spacing: 4\n')
    w(root, 'app/index.css', ':root { --brand: #0055aa; }\n')
    w(root, 'ds-lint.config.json', JSON.stringify({ includePaths: ['app'], tokenSources: ['app/index.css'], inventory: { dirs: ['app/components'] }, rules: { 'color-family-allowlist': { severity: 'off' } } }))
    w(root, 'app/real/Badge.tsx', pill('Badge'))
    fs.mkdirSync(path.join(root, 'app/components'), { recursive: true })
    fs.symlinkSync('../real/Badge.tsx', path.join(root, 'app/components/Badge.tsx'))
    git(root, 'init', '-q', '-b', 'main'); git(root, 'add', '-A'); git(root, 'commit', '-qm', 'init')
    fs.rmSync(path.join(root, 'app/components/Badge.tsx')); w(root, 'app/components/Badge.tsx', pill('Badge', ' shadow-sm'))
    w(root, 'app/components/Tag.tsx', pill('Tag'))
    const { result, out } = await similar(root)
    expect(!(result.findings ?? []).some((f) => f.file === 'app/components/Badge.tsx' && f.component === 'Badge'), '[link at base] Badge (a link at the base, now a file) is not flagged as the copy', out)
    expect(onFile(result, 'app/components/Tag.tsx').length === 1, '[link at base] the new Tag.tsx is the copy', out)
  }

  console.log('\n[form element] a <select> with an Input\'s classes is not a rebuild of Input (its root is a label)')
  {
    const SELECT_PAGE = `export function Breakdown({ value, set }: { value: string; set: (v: string) => void }) {
  return (
    <section className="mx-auto max-w-3xl p-8">
      <h2 className="mb-4 text-lg font-semibold text-gray-900">Breakdown</h2>
      <p className="text-sm text-gray-500">Pick a project</p>
      <select value={value} onChange={(e) => set(e.target.value)} className="h-10 rounded-md border bg-surface px-3 text-sm text-gray-900 outline-none focus:border-primary-500">
        <option>All</option>
      </select>
    </section>
  );
}
`
    const root = project({ 'app/components/Input.tsx': INPUT })
    w(root, 'app/pages/Breakdown.tsx', SELECT_PAGE)
    const { result, out } = await similar(root, { audit: true })
    expect(onFile(result, 'app/pages/Breakdown.tsx').length === 0, '[form element] the <select> is not flagged as Input', out)
    // a hand-rolled label around a select is still the rebuild the baseline named
    const root3 = project({ 'app/components/Input.tsx': INPUT })
    w(root3, 'app/pages/Onb.tsx', `export function Onb() {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-sm font-medium text-gray-700">Team size</span>
      <select className="h-10 rounded-md border bg-surface px-3 text-sm text-gray-900 outline-none focus:border-primary-500"><option>1-10</option></select>
    </label>
  );
}
`)
    const r3 = await similar(root3, { audit: true })
    expect(onFile(r3.result, 'app/pages/Onb.tsx').length === 0, '[form element] a label wrapping a <select> (no <input>) is not a rebuild of Input', r3.out)
    // …but a hand-rolled label around an <input> with Input's classes still is
    const root4 = project({ 'app/components/Input.tsx': INPUT })
    w(root4, 'app/pages/Onb.tsx', `export function Onb() {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-sm font-medium text-gray-700">Team size</span>
      <input className="h-10 rounded-md border bg-surface px-3 text-sm text-gray-900 outline-none focus:border-primary-500" />
    </label>
  );
}
`)
    const r4 = await similar(root4, { audit: true })
    expect(onFile(r4.result, 'app/pages/Onb.tsx').some((f) => f.name === 'Input'), '[form element] a label + span + <input> with Input\'s classes is still a rebuild of Input', r4.out)
    // a component with NO form control is not judged by the guard: a Card copy that holds a <button> is still a Card copy
    const CARD = `export function Card({ title, body }: { title: string; body: string }) {
  return (
    <div className="rounded-lg border border-gray-200 bg-white p-6 shadow-sm">
      <h3 className="text-lg font-semibold text-gray-900">{title}</h3>
      <p className="mt-2 text-sm text-gray-600">{body}</p>
      <div className="mt-4 flex items-center gap-2 text-xs text-gray-500">{title}</div>
    </div>
  );
}
`
    const root6 = project({ 'app/components/Card.tsx': CARD })
    w(root6, 'app/pages/Home.tsx', `export function Home() {
  return (
    <div className="rounded-lg border border-gray-200 bg-white p-6 shadow-sm">
      <h3 className="text-lg font-semibold text-gray-900">Plan</h3>
      <p className="mt-2 text-sm text-gray-600">Pro</p>
      <div className="mt-4 flex items-center gap-2 text-xs text-gray-500"><button>Upgrade</button></div>
    </div>
  );
}
`)
    const r6 = await similar(root6, { audit: true })
    expect(onFile(r6.result, 'app/pages/Home.tsx').some((f) => f.name === 'Card'), '[form element] a Card copy holding a <button> is still a rebuild of Card (no form control in Card: not judged)', r6.out)
    // the real b2 shape (ORB-107 ProjectBreakdown.tsx, ORB-110 OnboardingPage.tsx): an Input beside a
    // label + span + <select> mapping its options, Input's classes on the select — in a diff run
    const B2_INPUT = `import type { InputHTMLAttributes } from 'react';
export interface InputProps extends InputHTMLAttributes<HTMLInputElement> { label: string; hint?: string; error?: string }
export function Input({ label, hint, error, id, className = '', ...rest }: InputProps) {
  const inputId = id ?? label.toLowerCase().replace(/\\s+/g, '-');
  return (
    <label htmlFor={inputId} className="flex flex-col gap-1">
      <span className="text-sm font-medium text-gray-700">{label}</span>
      <input
        id={inputId}
        className={\`h-10 rounded-md border bg-surface px-3 text-sm text-gray-900 outline-none focus:border-primary-500 \${
          error ? 'border-danger-600' : 'border-border'
        } \${className}\`}
        {...rest}
      />
      {error ? (
        <span className="text-xs text-danger-600">{error}</span>
      ) : (
        hint && <span className="text-xs text-gray-500">{hint}</span>
      )}
    </label>
  );
}
`
    const root5 = project({ 'app/components/Input.tsx': B2_INPUT, 'app/components/index.ts': "export { Input } from './Input';\n" })
    w(root5, 'app/pages/ProjectBreakdown.tsx', `import { useState } from 'react';
import { Input } from '../components';
const statusOptions = [{ value: 'all', label: 'All' }, { value: 'active', label: 'Active' }];
export function ProjectBreakdown() {
  const [status, setStatus] = useState('all');
  const [query, setQuery] = useState('');
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end gap-4">
        <Input label="Search" type="search" placeholder="Project or owner" value={query} onChange={(e) => setQuery(e.target.value)} />
        <label className="flex flex-col gap-1">
          <span className="text-sm font-medium text-gray-700">Status</span>
          <select
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            className="h-10 rounded-md border border-border bg-surface px-3 text-sm text-gray-900 outline-none focus:border-primary-500"
          >
            {statusOptions.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
      </div>
    </div>
  );
}
`)
    const r5 = await similar(root5)
    expect(onFile(r5.result, 'app/pages/ProjectBreakdown.tsx').length === 0, '[form element] the b2 ORB-107 label + span + <select> is not flagged as Input (diff run)', r5.out)
  }
} finally {
  for (const t of tmps) fs.rmSync(t, { recursive: true, force: true })
}
console.log(failures ? `\n✗ similar-direction-675 — ${failures} failure(s)` : '\n✓ similar-direction-675 — the copy is named, a select is not an Input')
process.exit(failures ? 1 : 0)
