#!/usr/bin/env node
/**
 * Issue #722 — since #690, `dna similar --audit` reported composition as rebuilds: a component told
 * to "use B instead" while it renders <B>, a library primitive told to use one of its own consumers
 * (circular), a same-file pair one of which renders the other, and two components with different
 * roles made of the same library primitives at "100% match".
 *
 *   [repro]       Button + ActionsBar (built from two <Button>s): no finding either way;
 *   [renders]     a component that renders the target, directly or through another component
 *                 (ChipSlot → Chip, ChipCell → ChipSlot → Chip): not reported, and named once;
 *   [same-file]   two components of one file, one rendering the other: not reported;
 *   [primitives]  a form and a success message, two route guards — each made of Card/Button/Spinner
 *                 with different content of its own: not near-identical;
 *   [screen]      a screen subtree that renders <Panel> (or a same-file helper that does) is not a
 *                 rebuild of Panel;
 *   [rebuild]     still reported: a hand-built copy of Badge in the library, a copy of MetricCard that
 *                 renders the same <Badge> as MetricCard does, a screen's hand-built Panel;
 *   [clones]      a shape repeated across screens with no component is still a clone cluster;
 *   [measure]     `bagOf` places a library child at its place: its root is an edge, the usage's
 *                 classes and the children passed into it count.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runSimilar } from '../core/index.mjs'
import { withOutputSink } from '../core/output.mjs'
import { parse, findJsx, bagOf } from '../core/similar.mjs'
import { withProjectTypescript } from '../core/ts-capability.mjs'

let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`); if (detail) console.log(`      ${String(detail).split('\n').join('\n      ')}`) } else console.log(`  ✓ ${msg}`) }
const tmps = []
const w = (root, f, c) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) }
const similar = async (root, opts = {}) => { const lines = []; const result = await withOutputSink((a) => { lines.push(a.map(String).join(' ')) }, () => runSimilar({ root, ...opts })); return { result, out: lines.join('\n') } }

function project(files) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dna-722-'))); tmps.push(root)
  w(root, '.dna/identity.yaml', 'palette:\n  brand: { value: "#0055aa", from: code }\nscales:\n  spacing: 4\n')
  w(root, 'app/index.css', ':root { --brand: #0055aa; }\n')
  w(root, 'ds-lint.config.json', JSON.stringify({ includePaths: ['app'], tokenSources: ['app/index.css'], inventory: { dirs: ['app/components'] }, vendored: false }))
  w(root, 'app/lib/utils.ts', 'export const cn = (...a: unknown[]) => a.filter(Boolean).join(" ")\n')
  for (const [f, c] of Object.entries(files)) w(root, f, c)
  return root
}

// ── the library ────────────────────────────────────────────────────────────────
const BUTTON = `import { cn } from '../lib/utils'
export function Button({ className, ...rest }: any) {
  return <button className={cn('inline-flex items-center gap-2 rounded-full font-semibold', className)} {...rest} />
}
`
// the issue's reduced repro, as written there
const ACTIONS_BAR = `import { Button } from './Button'
export function ActionsBar() {
  return (<>
    <Button variant="outline" className="px-4 py-2 text-body-sm">Back</Button>
    <Button className="px-5 py-2 text-body-sm">Download</Button>
  </>)
}
`
const CHIP = `export function Chip({ children }: any) {
  return <span className="inline-flex items-center rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">{children}</span>
}
`
// renders the target directly, and through a component that renders it: each has Chip's shape
const CHIP_SLOT = `import { Chip } from './Chip'
export function ChipSlot({ label }: any) {
  return <><Chip>{label}</Chip></>
}
`
const CHIP_CELL = `import { ChipSlot } from './ChipSlot'
export function ChipCell({ label }: any) {
  return <><ChipSlot label={label} /></>
}
`
// two components of one file, one rendering the other
const STAT = `export function StatValue({ children }: any) {
  return <span className="text-2xl font-semibold tabular-nums tracking-tight text-foreground">{children}</span>
}
export function StatFigure({ value }: any) {
  return <><StatValue>{value}</StatValue></>
}
`
// primitives the size real ones are (a shadcn Card, a spinner): most of the features of whatever is made of them
const CARD = `import { cn } from '../lib/utils'
export function Card({ className, children }: any) {
  return <div className={cn('flex flex-col gap-6 rounded-2xl border border-border bg-background px-8 py-6 text-foreground shadow-md ring-1 ring-black/5 backdrop-blur-sm', className)}>{children}</div>
}
`
const SPINNER = `export function Spinner() {
  return <svg className="h-6 w-6 shrink-0 animate-spin fill-current stroke-2 text-primary opacity-90" viewBox="0 0 24 24"><circle className="opacity-25 stroke-current" cx="12" cy="12" r="10" /></svg>
}
`
const INPUT = `export function Input(props: any) {
  return <input className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm" {...props} />
}
`
// different roles, the same primitives
const LOGIN_FORM = `import { Card } from './Card'
import { Input } from './Input'
import { Button } from './Button'
export function LoginForm() {
  return (
    <div className="mx-auto w-full max-w-sm">
      <Card>
        <form className="space-y-4">
          <Input name="email" />
          <Input name="password" type="password" />
          <Button type="submit">Sign in</Button>
        </form>
      </Card>
    </div>
  )
}
`
const SUCCESS = `import { Card } from './Card'
import { Button } from './Button'
export function SuccessMessage() {
  return (
    <div className="mx-auto w-full max-w-sm">
      <Card>
        <h2 className="text-center text-lg font-semibold">All set</h2>
        <p className="text-center text-sm text-muted-foreground">Your account is ready.</p>
        <Button>Continue</Button>
      </Card>
    </div>
  )
}
`
const REQUIRE_AUTH = `import { Card } from './Card'
import { Spinner } from './Spinner'
export function RequireAuth({ loading, user, children }: any) {
  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <Card><Spinner /><p className="text-sm text-muted-foreground">Signing you in…</p></Card>
      </div>
    )
  }
  return user ? <>{children}</> : null
}
`
const REQUIRE_ADMIN = `import { Card } from './Card'
import { Spinner } from './Spinner'
export function RequireAdmin({ loading, admin, children }: any) {
  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <Card><Spinner /><h2 className="text-lg font-semibold tracking-tight">Admins only</h2></Card>
      </div>
    )
  }
  return admin ? <>{children}</> : null
}
`
const BADGE = `export function Badge({ children }: any) {
  return <span className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium whitespace-nowrap">{children}</span>
}
`
// a true rebuild: Badge's span and classes, written by hand
const TAG = `export function Tag({ children }: any) {
  return <span className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium whitespace-nowrap">{children}</span>
}
`
// a true copy that renders the same primitive as the original: the shared <Badge> must not hide it
const METRIC_CARD = `import { Badge } from './Badge'
export function MetricCard({ label, value, delta }: any) {
  return (
    <div className="rounded-xl border bg-card p-4 shadow-sm">
      <p className="text-sm text-muted-foreground">{label}</p>
      <p className="text-2xl font-semibold tracking-tight">{value}</p>
      <Badge>{delta}</Badge>
    </div>
  )
}
`
const KPI_CARD = `import { Badge } from './Badge'
export function KpiCard({ title, amount, change }: any) {
  return (
    <div className="rounded-xl border bg-card p-4 shadow-sm">
      <p className="text-sm text-muted-foreground">{title}</p>
      <p className="text-2xl font-semibold tracking-tight">{amount}</p>
      <Badge>{change}</Badge>
    </div>
  )
}
`
const PANEL = `export function Panel({ title, children }: any) {
  return (
    <section className="rounded-xl border bg-card p-6 shadow-sm">
      <h2 className="text-lg font-semibold">{title}</h2>
      {children}
    </section>
  )
}
`
// ── the screens ────────────────────────────────────────────────────────────────
// renders <Panel> inside a Panel-looking wrapper: composition
const SCREEN_RENDERS = `import { Panel } from '../components/Panel'
export function Metrics() {
  return (
    <div className="rounded-xl border bg-card p-6 shadow-sm">
      <h2 className="text-lg font-semibold">Metrics</h2>
      <Panel title="Revenue" />
    </div>
  )
}
`
// renders <Panel> through a helper its own file declares
const SCREEN_LOCAL = `import { Panel } from '../components/Panel'
function Revenue() { return <Panel title="Revenue" /> }
export function Overview() {
  return (
    <div className="rounded-xl border bg-card p-6 shadow-sm">
      <h2 className="text-lg font-semibold">Overview</h2>
      <Revenue />
    </div>
  )
}
`
// a hand-built Panel: a true rebuild
const SCREEN_REBUILD = `export function Billing() {
  return (
    <section className="rounded-xl border bg-card p-6 shadow-sm">
      <h2 className="text-lg font-semibold">Billing</h2>
      <p className="text-sm">Next invoice on the 1st.</p>
    </section>
  )
}
`
// the same net-new shape in two screens, with no component behind it: a clone cluster
const ROW = (name) => `export function ${name}({ items }: any) {
  return (
    <ul className="divide-y divide-border">
      {items.map((it: any) => (
        <li key={it.id} className="flex items-center justify-between py-3">
          <span className="text-sm font-medium text-foreground">{it.name}</span>
          <span className="text-xs text-muted-foreground">{it.when}</span>
        </li>
      ))}
    </ul>
  )
}
`

const lib = {
  'app/components/Button.tsx': BUTTON,
  'app/components/ActionsBar.tsx': ACTIONS_BAR,
  'app/components/Chip.tsx': CHIP,
  'app/components/ChipSlot.tsx': CHIP_SLOT,
  'app/components/ChipCell.tsx': CHIP_CELL,
  'app/components/Stat.tsx': STAT,
  'app/components/Card.tsx': CARD,
  'app/components/Spinner.tsx': SPINNER,
  'app/components/Input.tsx': INPUT,
  'app/components/LoginForm.tsx': LOGIN_FORM,
  'app/components/SuccessMessage.tsx': SUCCESS,
  'app/components/RequireAuth.tsx': REQUIRE_AUTH,
  'app/components/RequireAdmin.tsx': REQUIRE_ADMIN,
  'app/components/Badge.tsx': BADGE,
  'app/components/Tag.tsx': TAG,
  'app/components/MetricCard.tsx': METRIC_CARD,
  'app/components/KpiCard.tsx': KPI_CARD,
  'app/components/Panel.tsx': PANEL,
}
const screens = {
  'app/screens/Metrics.tsx': SCREEN_RENDERS,
  'app/screens/Overview.tsx': SCREEN_LOCAL,
  'app/screens/Billing.tsx': SCREEN_REBUILD,
  'app/screens/Activity.tsx': ROW('Activity'),
  'app/screens/Audit.tsx': ROW('AuditLog'),
}

async function main() {
  // [repro] the issue's two files alone
  {
    console.log('[repro] Button + ActionsBar')
    const root = project({ 'app/components/Button.tsx': BUTTON, 'app/components/ActionsBar.tsx': ACTIONS_BAR })
    const { result, out } = await similar(root, { audit: true })
    expect(!(result.findings ?? []).length, 'no rebuild: ActionsBar is built from <Button>, Button is not a copy of it', out)
    expect(!/100% match to <ActionsBar>/.test(out), 'the issue\'s line "Button.tsx: 100% match to <ActionsBar>" is gone', out)
  }

  const root = project({ ...lib, ...screens })
  const { result, out } = await similar(root, { audit: true })
  const findings = result.findings ?? []
  const pair = (a, b) => findings.some((f) => (f.component === a && f.name === b) || (f.component === b && f.name === a))
  const screenHit = (file, name) => findings.some((f) => f.file === file && f.name === name)

  console.log('[renders] a component that renders the other, directly or through one that does')
  expect(!pair('Chip', 'ChipSlot'), 'Chip ~ ChipSlot (ChipSlot renders <Chip>): not reported', out)
  expect(!pair('Chip', 'ChipCell'), 'Chip ~ ChipCell (ChipCell renders <ChipSlot>, which renders <Chip>): not reported', out)
  expect(!pair('ChipSlot', 'ChipCell'), 'ChipSlot ~ ChipCell: not reported', out)
  expect(!pair('Button', 'ActionsBar'), 'Button ~ ActionsBar: not reported', out)
  const dropped = result.droppedComposition?.matches ?? []
  expect(dropped.some((d) => [d.component, d.name].includes('Chip') && [d.component, d.name].includes('ChipCell')), 'the composition pairs a rule matched are named on the result (droppedComposition)', JSON.stringify(result.droppedComposition))
  expect(/match\(es\) not reported — composition, not a rebuild/.test(out), 'and said on one ℹ line', out)

  console.log('[same-file] two components of one file, one rendering the other')
  expect(!pair('StatValue', 'StatFigure'), 'StatValue ~ StatFigure (same file, StatFigure renders <StatValue>): not reported', out)

  console.log('[primitives] different roles made of the same library components')
  expect(!pair('LoginForm', 'SuccessMessage'), 'a form and a success message, both <Card>s with a <Button>: not reported', out)
  // the guards' own markup is one wrapper and one line of different text; everything else is Card and
  // Spinner, which both REUSE: scored with those as one reference each, they are not near-identical
  expect(!pair('RequireAuth', 'RequireAdmin'), 'two route guards whose loading placeholders share only <Card><Spinner/>: not reported', out)

  console.log('[screen] a screen subtree that renders the target')
  expect(!screenHit('app/screens/Metrics.tsx', 'Panel'), 'a subtree that renders <Panel>: not a rebuild of Panel', out)
  expect(!screenHit('app/screens/Overview.tsx', 'Panel'), 'a subtree that renders <Panel> through a helper of its own file: not a rebuild of Panel', out)

  console.log('[rebuild] true rebuilds are still reported')
  expect(pair('Tag', 'Badge'), 'Tag, a hand-built copy of Badge: reported', out)
  expect(pair('KpiCard', 'MetricCard'), 'KpiCard, a copy of MetricCard rendering the same <Badge>: reported', out)
  expect(screenHit('app/screens/Billing.tsx', 'Panel'), 'a screen\'s hand-built Panel: reported', out)

  console.log('[clones] a shape repeated across screens with no component')
  const clones = result.cloneFindings ?? []
  expect(clones.some((c) => c.occurrences.some((o) => o.file === 'app/screens/Activity.tsx') && c.occurrences.some((o) => o.file === 'app/screens/Audit.tsx')), 'the repeated list in Activity and Audit is still a clone cluster', out)

  // [review] a name clash is not composition: Panel's private Header is not the screen's Header,
  // which is a hand-built Panel
  {
    console.log('[name clash] a screen component named like a private helper of the library component')
    const r = project({
      'app/components/Panel.tsx': `function Header() {
  return <span>x</span>
}
export function Panel({ title, children }: any) {
  return (
    <section className="flex flex-col gap-4 rounded-xl border border-border bg-card p-6 shadow-sm">
      <h2 className="text-lg font-semibold tracking-tight text-foreground">{title}</h2>
      <div className="text-sm text-muted-foreground leading-relaxed">{children}</div>
      <Header />
    </section>
  )
}
`,
      'app/screens/Dashboard.tsx': `export function Header() {
  return (
    <section className="flex flex-col gap-4 rounded-xl border border-border bg-card p-6 shadow-sm">
      <h2 className="text-lg font-semibold tracking-tight text-foreground">Welcome</h2>
      <div className="text-sm text-muted-foreground leading-relaxed">Hello there</div>
      <Spark />
    </section>
  )
}
`,
    })
    const { result: rr, out: o } = await similar(r, { audit: true })
    expect((rr.findings ?? []).some((f) => f.file === 'app/screens/Dashboard.tsx' && f.name === 'Panel'), 'the screen\'s hand-built Panel is still reported', o)
  }
  // [review] a composite does not swallow a rebuild of one of its parts: a form whose only likeness to
  // LoginForm is a hand-built <input> with Input's classes rebuilds Input, not LoginForm
  {
    const FORM_LIB = {
      'app/components/Button.tsx': `import { cn } from '../lib/utils'
export function Button({ className, ...rest }: any) {
  return <button className={cn('inline-flex items-center justify-center gap-2 rounded-md bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground shadow-sm hover:bg-primary/90 focus-visible:ring-2 disabled:opacity-50', className)} {...rest} />
}
`,
      'app/components/Card.tsx': `import { cn } from '../lib/utils'
export function Card({ className, children }: any) {
  return <div className={cn('flex flex-col gap-6 rounded-2xl border border-border bg-background px-8 py-6 text-foreground shadow-md', className)}>{children}</div>
}
`,
      'app/components/Input.tsx': INPUT,
      'app/components/LoginForm.tsx': `import { Card } from './Card'
import { Input } from './Input'
import { Button } from './Button'
export function LoginForm() {
  return (
    <div className="mx-auto w-full max-w-sm">
      <Card>
        <form className="space-y-4">
          <label className="text-sm font-medium">Email</label>
          <Input name="email" />
          <label className="text-sm font-medium">Password</label>
          <Input name="password" type="password" />
          <Button type="submit" className="w-full">Sign in</Button>
        </form>
      </Card>
    </div>
  )
}
`,
    }
    const profile = (label, form) => `export function Profile() {
  return (
    <section className="space-y-6">
      <form className="${form}">
        <label className="${label}">Display name</label>
        <input className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm" />
        <label className="${label}">Bio</label>
        <textarea className="flex min-h-20 w-full rounded-md border border-input bg-background px-3 py-2 text-sm" />
        <button className="w-full">Save</button>
      </form>
    </section>
  )
}
`
    console.log('[parts] a hand-built part inside a different form')
    for (const [label, form, what] of [['text-sm font-medium', 'space-y-4', 'with LoginForm\'s label classes'], ['block text-xs uppercase text-muted-foreground', 'grid gap-3', 'with labels of its own']]) {
      const r = project({ ...FORM_LIB, 'app/screens/Profile.tsx': profile(label, form) })
      const { result: rr, out: o } = await similar(r, { audit: true })
      const f = rr.findings ?? []
      expect(f.some((x) => x.file === 'app/screens/Profile.tsx' && x.name === 'Input' && x.line === 6), `${what}: the hand-built <input> is reported as a rebuild of Input`, o)
      expect(!f.some((x) => x.name === 'LoginForm'), `${what}: the form is not a rebuild of LoginForm`, o)
    }
  }

  console.log('[measure] a library child in a bag')
  await withProjectTypescript(root, async () => {
    const sf = parse('x.tsx', `const X = <div className="wrap-x"><Card className="mt-4"><p className="lead-x">hi</p></Card></div>`)
    const card = new Map([['root:C', 1], ['cls:rounded-xl', 1]])
    const bag = bagOf(findJsx(sf), (t) => (t === 'Card' ? card : null))
    const keys = [...bag.keys()]
    expect(keys.filter((k) => k.startsWith('root:')).join() === 'root:C' && bag.has('edge:C>C'), 'the child\'s root is an edge from its parent, not a second root', keys.join(' '))
    expect(bag.has('cls:mt-4'), 'the classes given at the usage count', keys.join(' '))
    expect(bag.has('cls:lead-x') && bag.has('edge:C>L'), 'the children passed into the child count', keys.join(' '))
  })
}

try { await main() } finally { for (const t of tmps) fs.rmSync(t, { recursive: true, force: true }) }
console.log(failures ? `\n${failures} check(s) failed` : '\nall similar composition (#722) checks passed')
process.exit(failures ? 1 : 0)
