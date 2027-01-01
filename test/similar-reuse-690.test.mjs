#!/usr/bin/env node
/**
 * Issue #690 — thin wrappers, small components and new files in a vendored folder used to pass
 * `dna similar`, and the hook said "no JSX files changed" when the only changed `.tsx` was in the
 * library. And the other side of it: a match needs shared visual evidence, so the structure-only
 * claims a field test found false (classless trees, provider trees, email templates, rows that
 * share only layout classes) are not made.
 *
 *   [look]      a one-element component whose classes live in a cva (a shadcn-style Badge) is
 *               matched by its look: a hand-built copy on a screen, in the library, in a new file
 *               of the vendored ui folder (staged, as the hook reads it);
 *   [vendored]  a new file in the vendored folder is compared and named; an existing one, edited,
 *               and a new copy of the registry component, are not;
 *   [wrapper]   a new component that renders only a library component is reported (advisory,
 *               never blocking), an old one is not, `similar.exclude` records why, and a component
 *               with JSX of its own is not a wrapper;
 *   [headline]  a change of library files only never says "no JSX files changed";
 *   [evidence]  --audit over structure-only twins makes no claim, and names the dropped matches;
 *   [units]     `classEvidence` splits base and variant classes; `sameLook` refuses layout-only.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { runSimilar } from '../core/index.mjs'
import { withOutputSink } from '../core/output.mjs'
import { parse } from '../core/similar.mjs'
import { classEvidence, sameLook, wrapperOf, elementsOf } from '../core/similar-evidence.mjs'
import { withProjectTypescript } from '../core/ts-capability.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`); if (detail) console.log(`      ${String(detail).split('\n').join('\n      ')}`) } else console.log(`  ✓ ${msg}`) }
const tmps = []
const gitCfg = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dna-690-gitcfg-')), 'gitconfig'); tmps.push(path.dirname(gitCfg)); fs.writeFileSync(gitCfg, '')
const ENV = { ...process.env, GIT_CONFIG_GLOBAL: gitCfg, GIT_CONFIG_NOSYSTEM: '1' }
const git = (root, ...a) => spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...a], { cwd: root, encoding: 'utf8', env: ENV })
const w = (root, f, c) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) }
const similar = async (root, opts = {}) => { const lines = []; const result = await withOutputSink((a) => { lines.push(a.map(String).join(' ')) }, () => runSimilar({ root, ...opts })); return { result, out: lines.join('\n') } }

// a shadcn-style Badge: one <span>, every class in a cva — a one-feature bag before #690
const BADGE = `import * as React from 'react'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from '../../lib/utils'

const badgeVariants = cva(
  'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium whitespace-nowrap transition-colors',
  {
    variants: {
      variant: {
        default: 'border-transparent bg-primary text-primary-foreground',
        success: 'border-transparent bg-success/15 text-success',
        destructive: 'border-transparent bg-destructive/15 text-destructive',
      },
    },
    defaultVariants: { variant: 'default' },
  },
)

export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement>, VariantProps<typeof badgeVariants> {}

export function Badge({ className, variant, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ variant }), className)} {...props} />
}
`
// a hand-built copy, as an agent writes it (c's repro): the base classes inline, the tones in a ternary
const CLONE = `import type React from 'react'
export function StatusChip({ tone, children }: { tone: 'ok' | 'bad'; children: React.ReactNode }) {
  return <span className={\`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium whitespace-nowrap \${tone === 'ok' ? 'border-transparent bg-success/15 text-success' : 'border-transparent bg-destructive/15 text-destructive'}\`}>{children}</span>
}
`
function project(files, extra = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dna-690-'))); tmps.push(root)
  w(root, '.dna/identity.yaml', 'palette:\n  brand: { value: "#0055aa", from: code }\nscales:\n  spacing: 4\n')
  w(root, 'app/index.css', ':root { --brand: #0055aa; }\n')
  w(root, 'ds-lint.config.json', JSON.stringify({ includePaths: ['app'], tokenSources: ['app/index.css'], inventory: { dirs: ['app/components'] }, rules: { 'color-family-allowlist': { severity: 'off' } }, ...extra }))
  w(root, 'components.json', JSON.stringify({ aliases: { components: './app/components', ui: './app/components/ui' }, tailwind: {} }))
  w(root, 'app/lib/utils.ts', 'export const cn = (...a: unknown[]) => a.filter(Boolean).join(" ")\n')
  w(root, '.gitignore', '.dna/log.jsonl\n.dna/state.json\n')
  for (const [f, c] of Object.entries(files)) w(root, f, c)
  git(root, 'init', '-q', '-b', 'main'); git(root, 'add', '-A'); git(root, 'commit', '-qm', 'init')
  return root
}
const onFile = (result, file) => (result.findings ?? []).filter((f) => f.file === file)

try {
  console.log('\n[look] a hand-built copy of a cva Badge is found wherever it is added (c\'s repro, staged as the hook reads it)')
  for (const where of ['app/components/ui/status-chip.tsx', 'app/components/status-chip.tsx', 'app/pages/status-chip.tsx']) {
    const root = project({ 'app/components/ui/badge.tsx': BADGE })
    w(root, where, CLONE); git(root, 'add', '-A')
    const { result, out } = await similar(root, { staged: true })
    const f = onFile(result, where)
    expect(f.length === 1 && f[0].name === 'Badge' && f[0].via === 'same-look', `[look] ${where}: a rebuild of Badge (${JSON.stringify(f)})`, out)
    expect(!/no JSX files changed|too few to compare/.test(out), `[look] ${where}: no "no JSX files changed", and Badge is not "too few to compare"`, out)
  }
  {
    // the same copy as a screen of the audit, and a usage of Badge next to it is reuse
    const root = project({ 'app/components/ui/badge.tsx': BADGE, 'app/pages/Plan.tsx': `import { Badge } from '../components/ui/badge'\nexport function Plan() {\n  return <div><Badge variant="success">Paid</Badge><span className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium whitespace-nowrap">Draft</span></div>\n}\n` })
    const { result, out } = await similar(root, { audit: true })
    const f = onFile(result, 'app/pages/Plan.tsx')
    expect(f.length === 1 && f[0].line === 3 && f[0].name === 'Badge', `[look] --audit: the inline span is a rebuild, the <Badge> usage is not (${JSON.stringify(f)})`, out)
    expect(/the same look: an element with the base classes of Badge/.test(out), '[look] the finding says why (the look)', out)
  }
  {
    // layout-only twins are never a look: a Stack shares only flex/gap/padding with a screen's div
    const STACK = `export function Stack({ children }: { children: React.ReactNode }) {\n  return <div className="flex flex-col gap-2 p-4 w-full">{children}</div>\n}\n`
    const root = project({ 'app/components/Stack.tsx': STACK, 'app/pages/Home.tsx': `export function Home() {\n  return <section><div className="flex flex-col gap-2 p-4 w-full">a</div></section>\n}\n` })
    const { result, out } = await similar(root, { audit: true })
    expect(!onFile(result, 'app/pages/Home.tsx').some((x) => x.via === 'same-look'), '[look] a div sharing only layout classes with a one-element Stack is not its look', out)
  }

  console.log('\n[vendored] a NEW file in the vendored ui folder is compared; an existing one edited, and a new registry copy, are not')
  {
    const root = project({ 'app/components/ui/badge.tsx': BADGE })
    w(root, 'app/components/ui/status-chip.tsx', CLONE); git(root, 'add', '-A')
    const { result, out } = await similar(root, { staged: true })
    expect(result.vendoredNew?.count === 1 && result.vendoredNew.files[0].reason === 'new in this change' && /1 file\(s\) in a vendored directory compared as the project's own code .*app\/components\/ui\/status-chip\.tsx \(new in this change\)/.test(out), '[vendored] the new file is named as compared, with why', out)
    // now committed: an edit to it is an edit to a vendored file, not compared
    git(root, 'commit', '-qm', 'chip', '--no-verify')
    w(root, 'app/components/ui/status-chip.tsx', CLONE.replace('text-xs', 'text-sm')); git(root, 'add', '-A')
    const e = await similar(root, { staged: true })
    expect(!onFile(e.result, 'app/components/ui/status-chip.tsx').length && /vendored library component\(s\) not compared/.test(e.out) && !e.result.vendoredNew, '[vendored] an edit to a file already in the vendored folder is not compared (vendored, named)', e.out)
    const a = await similar(root, { audit: true })
    expect(!onFile(a.result, 'app/components/ui/status-chip.tsx').length, '[vendored] --audit: the folder decides (no base)', a.out)
  }
  {
    // a copy of the registry component of its name, added now (`npx shadcn add badge`): still vendored
    const registryBadge = fs.readFileSync(path.join(HERE, 'fixtures/shadcn-registry/badge.tsx'), 'utf8').replaceAll('@/lib/utils', '../../lib/utils')
    const root = project({ 'app/components/Pill.tsx': `export function Pill({ children }: { children: React.ReactNode }) {\n  return <span className="inline-flex items-center rounded-md border px-2.5 py-0.5 text-xs font-semibold transition-colors">{children}</span>\n}\n` })
    w(root, 'app/components/ui/badge.tsx', registryBadge); git(root, 'add', '-A')
    const { result, out } = await similar(root, { staged: true })
    expect(!onFile(result, 'app/components/ui/badge.tsx').length && !result.vendoredNew && /vendored library component\(s\) not compared[^\n]*Badge/.test(out), '[vendored] a new copy of the registry component stays vendored (the CLI that adds it is never flagged)', out)
  }

  console.log('\n[wrapper] a new component that renders only a library component')
  const MONO_BADGE = `import type { ReactNode } from 'react'
export type BadgeTone = 'neutral' | 'ok' | 'bad'
const tones: Record<BadgeTone, string> = { neutral: 'bg-gray-100 text-gray-700', ok: 'bg-green-50 text-green-700', bad: 'bg-red-50 text-red-700' }
export function Badge({ tone = 'neutral', children }: { tone?: BadgeTone; children: ReactNode }) {
  return <span className={\`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium \${tones[tone]}\`}>{children}</span>
}
`
  const PILL = `import { Badge, type BadgeTone } from './Badge'
export type Priority = 'low' | 'high'
const priorities: Record<Priority, { tone: BadgeTone; label: string }> = { low: { tone: 'neutral', label: 'Low' }, high: { tone: 'bad', label: 'High' } }
export function StatusPill({ priority }: { priority: Priority }) {
  const { tone, label } = priorities[priority]
  return <Badge tone={tone}>{label}</Badge>
}
`
  {
    const root = project({ 'app/components/Badge.tsx': MONO_BADGE }, { similar: { block: true } })
    w(root, 'app/components/StatusPill.tsx', PILL)
    w(root, 'app/components/Urgent.tsx', `import { Badge } from './Badge'\nexport const Urgent = (p: { children: string }) => <Badge tone="bad" {...p} />\n`)
    w(root, 'app/components/Labelled.tsx', `import { Badge } from './Badge'\nexport function Labelled({ text }: { text: string }) {\n  return <Badge tone="ok"><strong>{text}</strong> now</Badge>\n}\n`)
    git(root, 'add', '-A')
    const { result, out } = await similar(root, { staged: true })
    const ws = result.wrapperFindings ?? []
    const pill = ws.find((x) => x.component === 'StatusPill'), urgent = ws.find((x) => x.component === 'Urgent')
    expect(pill?.name === 'Badge' && pill.path === 'app/components/Badge.tsx' && /StatusPill renders only <Badge tone=\{…\}> \(app\/components\/Badge\.tsx\); use <Badge tone=\{…\}> directly, or record why it exists: add "StatusPill" to similar\.exclude/.test(out), '[wrapper] StatusPill (renders only <Badge>) is reported, naming Badge and how to record why', out)
    expect(urgent && urgent.props.includes('tone="bad"') && /Urgent renders only <Badge tone="bad">/.test(out), '[wrapper] a fixed prop is shown as written (`tone="bad"`)', out)
    expect(!ws.some((x) => x.component === 'Labelled'), '[wrapper] a component that renders JSX of its own inside Badge is not a wrapper', out)
    expect(result.code === 0 && result.status === 'findings' && !result.blocking, '[wrapper] advisory: exit 0 even with similar.block: true', JSON.stringify({ code: result.code, status: result.status, blocking: result.blocking }))
    git(root, 'commit', '-qm', 'pill', '--no-verify')
    w(root, 'app/components/StatusPill.tsx', PILL.replace("label: 'Low'", "label: 'Lowest'")); git(root, 'add', '-A')
    const e = await similar(root, { staged: true })
    expect(!(e.result.wrapperFindings ?? []).length, '[wrapper] an edit to a wrapper the project already has is not reported', e.out)
    const a = await similar(root, { audit: true })
    expect(!(a.result.wrapperFindings ?? []).length, '[wrapper] --audit does not list the wrappers a project already has', a.out)
  }
  {
    const root = project({ 'app/components/Badge.tsx': MONO_BADGE }, { similar: { exclude: ['StatusPill'] } })
    w(root, 'app/components/StatusPill.tsx', PILL); git(root, 'add', '-A')
    const { result, out } = await similar(root, { staged: true })
    expect(!(result.wrapperFindings ?? []).length, '[wrapper] listed in similar.exclude: not reported', out)
  }

  console.log('\n[headline] a change of library files only is never "no JSX files changed"')
  {
    const root = project({ 'app/components/ui/badge.tsx': BADGE, 'app/components/ui/card.tsx': `export function Card({ children }: { children: React.ReactNode }) {\n  return <div className="rounded-xl border bg-white p-6 shadow-sm">{children}</div>\n}\n` })
    w(root, 'app/components/ui/card.tsx', `export function Card({ children }: { children: React.ReactNode }) {\n  return <div className="rounded-xl border bg-white p-4 shadow-sm">{children}</div>\n}\n`); git(root, 'add', '-A')
    const v = await similar(root, { staged: true })
    expect(!/no JSX files changed/.test(v.out) && /similar — 1 changed JSX file\(s\) vs HEAD, all in the library \(inventory\.dirs\): vendored copies, not compared \(above\)/.test(v.out), '[headline] an edited vendored file: says it changed and was not compared', v.out)
    w(root, 'app/components/Note.tsx', `export function Note({ children }: { children: React.ReactNode }) {\n  return <p className="text-sm text-gray-500 italic">{children}</p>\n}\n`); git(root, 'add', '-A')
    const n = await similar(root, { staged: true })
    expect(!/no JSX files changed/.test(n.out) && /similar — 2 changed JSX file\(s\) vs HEAD, all in the library \(inventory\.dirs\); 1 library component\(s\) compared whole/.test(n.out), '[headline] a new library component: the count of changed files, and what was compared', n.out)
  }

  console.log('\n[evidence] --audit over structure-only twins (the field test\'s false claims) makes no claim, and names the drops')
  {
    // a provider tree and a hover card that share only structure; an email template and a dialog;
    // styled-components rows; and rows that share only layout classes
    const root = project({
      'app/components/Providers.tsx': `export function Providers({ children }: { children: React.ReactNode }) {\n  return (\n    <Store>\n      <Router>\n        <Theme>\n          <Intl>\n            <Query>\n              <Motion>\n                <Toasts />\n                <Dialogs />\n                <Presence />\n                <Slot />\n              </Motion>\n            </Query>\n          </Intl>\n        </Theme>\n      </Router>\n    </Store>\n  )\n}\n`,
      'app/components/ArchiveDialog.tsx': `export function ArchiveDialog({ text }: { text: string }) {\n  return (\n    <Confirm title="Archive">\n      <Stack>\n        <div>{text}</div>\n        <p>{text}</p>\n        <div>{text}</div>\n        <Field name="reason" />\n        <Field name="note" />\n        <Field name="when" />\n        <Field name="who" />\n      </Stack>\n    </Confirm>\n  )\n}\n`,
      'app/components/Row.tsx': `export function Row({ a, b }: { a: string; b: string }) {\n  return (\n    <Wrapper>\n      <Inner>\n        <Left>{a}</Left>\n        <Right>{b}</Right>\n        <Meta>{a}</Meta>\n      </Inner>\n      <Inner>\n        <Left>{b}</Left>\n        <Right>{a}</Right>\n        <Meta>{b}</Meta>\n      </Inner>\n    </Wrapper>\n  )\n}\n`,
      'app/components/UserRow.tsx': `export function UserRow({ name, mail }: { name: string; mail: string }) {\n  return (\n    <div className="flex items-center gap-2">\n      <div className="flex flex-col gap-1">\n        <span className="w-full">{name}</span>\n        <span className="w-full">{mail}</span>\n      </div>\n      <div className="flex items-center gap-2">\n        <i />\n        <i />\n      </div>\n    </div>\n  )\n}\n`,
      'app/index.tsx': `export function App() {\n  return (\n    <Store>\n      <Router>\n        <Theme>\n          <Intl>\n            <Query>\n              <Motion>\n                <Toasts />\n                <Dialogs />\n                <Presence />\n                <Routes />\n              </Motion>\n            </Query>\n          </Intl>\n        </Theme>\n      </Router>\n    </Store>\n  )\n}\n`,
      'app/emails/InviteEmail.tsx': `export function InviteEmail({ to }: { to: string }) {\n  return (\n    <EmailTemplate preview="Invite">\n      <Body>\n        <div>{to}</div>\n        <p>{to}</p>\n        <div>{to}</div>\n        <Button href="/a" />\n        <Button href="/b" />\n        <Button href="/c" />\n        <Button href="/d" />\n      </Body>\n    </EmailTemplate>\n  )\n}\n`,
      'app/pages/Styled.tsx': `export function Styled() {\n  return (\n    <section>\n      <ItemWrapper>\n        <Group>\n          <Name>x</Name>\n          <Mail>y</Mail>\n          <Tag>a</Tag>\n        </Group>\n        <Group>\n          <Name>z</Name>\n          <Mail>w</Mail>\n          <Tag>b</Tag>\n        </Group>\n      </ItemWrapper>\n    </section>\n  )\n}\n`,
      'app/pages/List.tsx': `export function List() {\n  return (\n    <section>\n      <div className="flex items-center gap-2">\n        <div className="flex flex-col gap-1">\n          <span className="w-full">Ada</span>\n          <span className="w-full">ada@x</span>\n        </div>\n        <div className="flex items-center gap-2">\n          <b />\n          <b />\n        </div>\n      </div>\n    </section>\n  )\n}\n`,
    })
    const { result, out } = await similar(root, { audit: true })
    expect(!(result.findings ?? []).length, `[evidence] no rebuild claim for a provider tree, an email template, styled rows or layout-only rows (${JSON.stringify((result.findings ?? []).map((f) => [f.file, f.name]))})`, out)
    const drops = result.droppedNoEvidence?.matches ?? []
    expect(drops.some((d) => d.file === 'app/index.tsx' && d.name === 'Providers' && /not DOM/.test(d.why)) && drops.some((d) => d.file === 'app/emails/InviteEmail.tsx' && d.name === 'ArchiveDialog'), `[evidence] the dropped matches are on the result, with why (${JSON.stringify(drops)})`, out)
    expect(drops.some((d) => d.file === 'app/pages/List.tsx' && d.name === 'UserRow' && /visual/.test(d.why)), '[evidence] a row sharing only layout classes is dropped as such', JSON.stringify(drops))
    expect(drops.some((d) => d.file === 'app/pages/Styled.tsx' && d.name === 'Row' && /not DOM|class/.test(d.why)), '[evidence] styled-components rows (no class anywhere) are dropped', JSON.stringify(drops))
    expect(new RegExp(`ℹ ${drops.length} structural match\\(es\\) not reported — no shared visual evidence`).test(out), '[evidence] …and named on one ℹ line', out)
  }
  {
    // the control: a real Tailwind copy of a multi-element component is still a rebuild
    const TILE = `export function Tile({ label, value }: { label: string; value: string }) {\n  return (\n    <div className="flex flex-col gap-1 rounded-lg border bg-white p-4">\n      <span className="text-xs font-semibold uppercase tracking-wide text-gray-500">{label}</span>\n      <span className="text-lg font-bold text-gray-900">{value}</span>\n    </div>\n  )\n}\n`
    const root = project({ 'app/components/Tile.tsx': TILE, 'app/pages/Stats.tsx': `export function Stats() {\n  return (\n    <main>\n      <div className="flex flex-col gap-1 rounded-lg border bg-white p-4">\n        <div className="text-xs font-semibold uppercase tracking-wide text-gray-500">Revenue</div>\n        <div className="text-lg font-bold text-gray-900">$12k</div>\n      </div>\n    </main>\n  )\n}\n` })
    const { result, out } = await similar(root, { audit: true })
    expect(onFile(result, 'app/pages/Stats.tsx').some((f) => f.name === 'Tile'), '[evidence] control: a classed copy of Tile is still a rebuild', out)
  }

  console.log('\n[units] what the evidence reads')
  await withProjectTypescript(process.cwd(), async () => {
    const sf = parse('Badge.tsx', BADGE)
    const span = elementsOf(sf).find((e) => e.kind !== undefined)
    const ev = classEvidence(span, sf)
    expect(ev.base.has('rounded-full') && ev.base.has('text-xs') && !ev.base.has('bg-success/15') && ev.variant.has('bg-success/15') && ev.variant.has('text-destructive'), `[units] a cva's first argument is base, its variants are variant (${[...ev.base].join(' ')} | ${[...ev.variant].join(' ')})`)
    const sf2 = parse('Clone.tsx', CLONE)
    const ev2 = classEvidence(elementsOf(sf2)[0], sf2)
    expect(ev2.base.has('whitespace-nowrap') && !ev2.base.has('text-success') && ev2.variant.has('text-success'), '[units] a template\'s static text is base, a ternary branch is variant')
    expect(sameLook({ tag: 'span', base: ev2.base }, { tag: 'span', base: ev.base }) >= 0.8, '[units] sameLook: the copy has Badge\'s look')
    expect(sameLook({ tag: 'button', base: ev2.base }, { tag: 'a', base: ev.base }) === 0, '[units] sameLook: two different semantic roots never match')
    const lay = new Set(['flex', 'flex-col', 'gap-2', 'p-4', 'w-full'])
    expect(sameLook({ tag: 'div', base: lay }, { tag: 'div', base: lay }) === 0, '[units] sameLook: layout-only classes are never a look')
    const sf3 = parse('W.tsx', 'export const W = (p: any) => <Badge variant="ok" {...p} />\n')
    const w3 = wrapperOf(elementsOf(sf3)[0], new Set(['Badge']), 'W')
    expect(w3?.name === 'Badge' && w3.props.join(' ') === 'variant="ok"', `[units] wrapperOf: the wrapped component and its fixed props, the spread left out (${JSON.stringify(w3)})`)
  })
} finally {
  for (const t of tmps) fs.rmSync(t, { recursive: true, force: true })
}
console.log(failures ? `\n✗ similar-reuse-690 — ${failures} failure(s)` : '\n✓ similar-reuse-690 — small components, wrappers and new vendored files are compared; structure alone is not a match')
process.exit(failures ? 1 : 0)
