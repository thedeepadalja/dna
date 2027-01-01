#!/usr/bin/env node
/**
 * similar-conditional-children (issue #163) — JSX behind a conditional expression is JSX
 * the component renders, and must reach the feature bag.
 *
 * Before this fix `jsxChildren` kept only literal element/fragment children (plus a
 * text-regex `.map(` case), so:
 *   1. a large component built from `{cond && <section>…}` sections had a bag barely
 *      bigger than its root container — small enough that a hand-rolled 6-line row
 *      cleared the `0.5 * bagSize` size-comparability guard and scored as a "rebuild"
 *      of the whole component (the reported 82% false positive); and
 *   2. a component whose ONLY content is conditional had a bag under `minEvidence`, so it
 *      was invisible to the library entirely — a real hand-rolled copy of it matched nothing.
 *
 * Both directions are locked in here, across `&&`, a parenthesized ternary (BOTH branches),
 * and `||` / `??`. Runs on temp projects; generic.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runSimilar } from '../core/index.mjs'
import { parse, findJsx, bagOf, bagSize } from '../core/similar.mjs'
import { loadDefaultTypescript } from '../core/ts-capability.mjs'
// #330 — `parse`/`findJsx`/`bagOf` are called directly below (outside a command): they use the typescript found from here
await loadDefaultTypescript()

let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }

async function project(files) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-similar-cond-'))
  const w = (f, c) => { fs.mkdirSync(path.dirname(path.join(tmp, f)), { recursive: true }); fs.writeFileSync(path.join(tmp, f), c) }
  w('ds-lint.config.json', JSON.stringify({
    includePaths: ['app'],
    tokenSources: ['app/tokens.css'],
    inventory: { dirs: ['app/components'] },
    rules: {},
  }))
  w('app/tokens.css', ':root { --ink: 0 0% 0%; }\n')
  for (const [f, c] of Object.entries(files)) w(f, c)
  let out = ''
  const orig = console.log
  console.log = (...a) => { out += a.join(' ') + '\n' }
  const ret = await runSimilar({ root: tmp, audit: true })
  console.log = orig
  fs.rmSync(tmp, { recursive: true, force: true })
  return { out, ret }
}

console.log('\nsimilar-conditional-children (issue #163)')

// ── 1. the reported false positive ───────────────────────────────────────────
// A big menu component: an always-rendered header row plus four conditional sections.
// The hand-rolled row in the screen is a legitimate small shape, NOT a rebuild of the menu.
const MENU = `
export function AccountMenu({ showProfile, showBilling, showTeam, showHelp, user }: any) {
  return (
    <div className="absolute right-0 mt-2 w-80 rounded-xl border-gray-200 bg-white shadow-lg">
      <div className="flex items-center gap-3 rounded-lg px-3 py-2 hover:bg-gray-50">
        <img className="h-8 w-8 rounded-full object-cover" src={user.avatar} />
        <div className="flex flex-col gap-0.5">
          <span className="text-sm font-semibold text-gray-900">{user.name}</span>
          <span className="text-xs text-gray-500">{user.email}</span>
        </div>
      </div>
      {showProfile && (
        <section className="border-b border-gray-100 p-4">
          <div className="mt-2 flex items-center justify-between px-3 py-2">
            <span className="text-xs uppercase tracking-wide text-gray-400">Plan</span>
            <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-xs font-medium text-indigo-700">Pro</span>
          </div>
          <div className="mt-3 grid grid-cols-2 gap-2 px-3">
            <button className="rounded-md border-gray-200 px-2 py-1 text-xs text-gray-700">Settings</button>
            <button className="rounded-md border-gray-200 px-2 py-1 text-xs text-gray-700">Activity</button>
          </div>
        </section>
      )}
      {showBilling && (
        <section className="border-b border-gray-100 p-4">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wide text-gray-500">Billing</span>
            <a className="text-xs font-medium text-indigo-600 underline" href="/billing">Manage</a>
          </div>
          <div className="flex flex-col gap-1 rounded-lg bg-gray-50 p-3">
            <span className="text-sm font-medium text-gray-900">Next invoice</span>
            <span className="text-xs text-gray-500">Mar 1, 2026</span>
            <span className="text-lg font-bold text-gray-900">$248.00</span>
          </div>
        </section>
      )}
      {showTeam && (
        <section className="border-b border-gray-100 p-4">
          <span className="text-xs font-semibold uppercase tracking-wide text-gray-500">Team</span>
          <ul className="mt-2 flex flex-col gap-2">
            <li className="flex items-center gap-2 text-sm text-gray-700">
              <span className="h-2 w-2 rounded-full bg-green-500" />
              <span className="truncate">alice@acme.dev</span>
            </li>
            <li className="flex items-center gap-2 text-sm text-gray-700">
              <span className="h-2 w-2 rounded-full bg-gray-300" />
              <span className="truncate">bob@acme.dev</span>
            </li>
          </ul>
          <button className="mt-3 w-full rounded-md border-gray-200 px-3 py-1.5 text-xs font-medium text-gray-700">Invite</button>
        </section>
      )}
      {showHelp && (
        <section className="p-4">
          <div className="flex flex-col gap-2">
            <a className="flex items-center gap-2 rounded-md px-3 py-2 text-sm text-gray-700 hover:bg-gray-50" href="/docs">Documentation</a>
            <a className="flex items-center gap-2 rounded-md px-3 py-2 text-sm text-gray-700 hover:bg-gray-50" href="/support">Contact support</a>
            <button className="mt-1 w-full rounded-md bg-gray-900 px-3 py-2 text-sm font-semibold text-white">Sign out</button>
          </div>
        </section>
      )}
    </div>
  )
}
`
const ROW = `
export function LenderRow({ lender }: any) {
  return (
    <div className="flex items-center gap-3 rounded-lg px-3 py-2 hover:bg-gray-50">
      <img className="h-8 w-8 rounded-full object-cover" src={lender.logo} />
      <div className="flex flex-col gap-0.5">
        <span className="text-sm font-semibold text-gray-900">{lender.name}</span>
        <span className="text-xs text-gray-500">{lender.rate}</span>
      </div>
    </div>
  )
}
`
{
  const { out, ret } = await project({ 'app/components/AccountMenu.tsx': MENU, 'app/pages/Lender.tsx': ROW })
  expect(!/match to <AccountMenu>/.test(out), '[false positive] a small hand-rolled row is NOT a rebuild of a conditional-section mega-component')
  expect((ret.findings ?? []).length === 0, '[false positive] no rebuild findings at all')
  expect((ret.code ?? ret) === 0, '[false positive] EXIT 0 (advisory)')
}

// ── 2. a component whose ONLY content is conditional is now matchable ─────────
// Previously its bag was root-only (under minEvidence) and it never entered the library.
const ONLY_COND = `
export function AlertPanel({ open }: any) {
  return (
    <div>
      {open && (
        <section className="rounded-xl border-amber-300 bg-amber-50 p-4 shadow-sm">
          <div className="flex items-start gap-3">
            <svg className="h-5 w-5 text-amber-600" viewBox="0 0 20 20" />
            <div className="flex flex-col gap-1">
              <span className="text-sm font-semibold text-amber-900">Payment overdue</span>
              <span className="text-xs leading-5 text-amber-700">Update your card to keep the service active.</span>
            </div>
          </div>
          <button className="mt-3 rounded-md bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white">Update card</button>
        </section>
      )}
    </div>
  )
}
`
const ONLY_COND_REBUILD = `
export function BillingScreen() {
  return (
    <div>
      <section className="rounded-xl border-amber-300 bg-amber-50 p-4 shadow-sm">
        <div className="flex items-start gap-3">
          <svg className="h-5 w-5 text-amber-600" viewBox="0 0 20 20" />
          <div className="flex flex-col gap-1">
            <span className="text-sm font-semibold text-amber-900">Card expired</span>
            <span className="text-xs leading-5 text-amber-700">Update your card to keep the service active.</span>
          </div>
        </div>
        <button className="mt-3 rounded-md bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white">Update card</button>
      </section>
    </div>
  )
}
`
{
  const { out, ret } = await project({ 'app/components/AlertPanel.tsx': ONLY_COND, 'app/pages/Billing.tsx': ONLY_COND_REBUILD })
  expect(/match to <AlertPanel>/.test(out), '[conditional-only] a component whose ONLY content is conditional has a non-trivial bag and is matchable')
  expect((ret.findings ?? []).some((f) => f.name === 'AlertPanel'), '[conditional-only] structured finding names <AlertPanel>')
  expect((ret.code ?? ret) === 0, '[conditional-only] EXIT 0 (advisory)')
}

// ── 3. ternary (BOTH branches, through parentheses) and ||/?? right-hand sides ─
const TERNARY = `
export function StatusCard({ ok, value }: any) {
  return (
    <div className="rounded-lg bg-white p-4">
      {ok ? (
        <div className="flex flex-col gap-1 border-emerald-200 px-3 py-2">
          <span className="text-xs uppercase tracking-wide text-emerald-600">Healthy</span>
          <span className="text-2xl font-bold text-emerald-900">{value}</span>
        </div>
      ) : (
        <div className="flex flex-col gap-1 border-rose-200 px-3 py-2">
          <span className="text-xs uppercase tracking-wide text-rose-600">Degraded</span>
          <span className="text-2xl font-bold text-rose-900">{value}</span>
        </div>
      )}
      {value || <span className="text-xs italic text-slate-400">no reading</span>}
      {value ?? <span className="text-xs italic text-slate-500">unknown</span>}
    </div>
  )
}
`
const TERNARY_REBUILD = `
export function OpsScreen() {
  return (
    <div className="rounded-lg bg-white p-4">
      <div className="flex flex-col gap-1 border-emerald-200 px-3 py-2">
        <span className="text-xs uppercase tracking-wide text-emerald-600">Healthy</span>
        <span className="text-2xl font-bold text-emerald-900">99.9%</span>
      </div>
      <div className="flex flex-col gap-1 border-rose-200 px-3 py-2">
        <span className="text-xs uppercase tracking-wide text-rose-600">Degraded</span>
        <span className="text-2xl font-bold text-rose-900">12%</span>
      </div>
      <span className="text-xs italic text-slate-400">no reading</span>
      <span className="text-xs italic text-slate-500">unknown</span>
    </div>
  )
}
`
{
  const { out, ret } = await project({ 'app/components/StatusCard.tsx': TERNARY, 'app/pages/Ops.tsx': TERNARY_REBUILD })
  expect(/match to <StatusCard>/.test(out), '[ternary/||/??] both parenthesized ternary branches and the ||/?? right-hand sides reach the bag')
  expect((ret.findings ?? []).some((f) => f.name === 'StatusCard'), '[ternary/||/??] structured finding names <StatusCard>')
  expect((ret.code ?? ret) === 0, '[ternary/||/??] EXIT 0 (advisory)')
}

// ── 4. the traversal itself, asserted on the BAG, not on a CLI string ────────
// A containment score can stay above `threshold` while the traversal is wrong (both
// mutations below leave the cases above green if the screen copies every branch), so these
// assert the feature bag directly: exactly what `jsxChildren`/`collectJsxFromExpression`
// produced, nothing absorbed by scoring.
const bagOfSource = (src) => bagOf(findJsx(parse('fixture.tsx', src)))

// 4a. BOTH ternary branches — the whenFalse branch is a distinct visual shape, not a
// near-copy of whenTrue, so dropping it is invisible to any screen that copies whenTrue.
const EMPTY_OR_LIST = `
export function EmptyOrList({ items }: any) {
  return (
    <div className="ol-root px-2">
      {items.length ? (
        <ul className="ol-list flex flex-col gap-1">
          <li className="ol-item text-sm text-slate-700">a</li>
          <li className="ol-item text-sm text-slate-700">b</li>
        </ul>
      ) : (
        <div className="ol-empty flex flex-col items-center gap-3 rounded-xl border-dashed p-8 text-center">
          <svg className="ol-empty-icon h-10 w-10 text-slate-300" viewBox="0 0 24 24" />
          <span className="ol-empty-title text-base font-semibold text-slate-800">Nothing here yet</span>
          <span className="ol-empty-body text-sm leading-6 text-slate-500">Add your first record to see it listed here.</span>
          <button className="ol-empty-cta rounded-md bg-slate-900 px-4 py-2 text-sm font-semibold text-white">Add record</button>
        </div>
      )}
    </div>
  )
}
`
{
  const bag = bagOfSource(EMPTY_OR_LIST)
  expect(bag.has('cls:ol-list'), '[bag: ternary] the whenTrue branch reaches the bag')
  expect(bag.has('cls:ol-empty') && bag.has('cls:ol-empty-cta'), '[bag: ternary] the whenFalse branch reaches the bag')
}
// …and the whole point of carrying whenFalse: a screen that rebuilds ONLY the else branch
// is a real rebuild and must be reported.
const ELSE_BRANCH_REBUILD = `
export function RecordsScreen() {
  return (
    <div className="ol-empty flex flex-col items-center gap-3 rounded-xl border-dashed p-8 text-center">
      <svg className="ol-empty-icon h-10 w-10 text-slate-300" viewBox="0 0 24 24" />
      <span className="ol-empty-title text-base font-semibold text-slate-800">No records</span>
      <span className="ol-empty-body text-sm leading-6 text-slate-500">Add your first record to see it listed here.</span>
      <button className="ol-empty-cta rounded-md bg-slate-900 px-4 py-2 text-sm font-semibold text-white">Add record</button>
    </div>
  )
}
`
{
  const { out, ret } = await project({ 'app/components/EmptyOrList.tsx': EMPTY_OR_LIST, 'app/pages/Records.tsx': ELSE_BRANCH_REBUILD })
  expect(/match to <EmptyOrList>/.test(out), '[else-branch] a screen rebuilding ONLY the whenFalse branch is reported as a rebuild')
  expect((ret.findings ?? []).some((f) => f.name === 'EmptyOrList'), '[else-branch] structured finding names <EmptyOrList>')
}

// 4b. NEVER INVENT: a bare call is not a child. Its JSX argument may be stored, measured,
// or thrown away — nothing here knows it is rendered at this position, and inventing that
// structure is the fabrication the package's design law forbids. Note a JSX-FREE
// `{renderSection()}` cannot lock this: there is no JSX inside it to collect either way,
// so the call must actually carry JSX for the assertion to discriminate.
const CALL_ARG = `
export function SidebarPanel() {
  return (
    <div className="sp-root flex flex-col gap-2 rounded-lg border-slate-200 bg-white p-4 shadow-sm">
      {renderSection(
        <aside className="sp-arg flex flex-col gap-3 rounded-md bg-slate-50 p-3">
          <span className="sp-arg-title text-sm font-semibold text-slate-900">Shortcuts</span>
          <a className="sp-arg-link text-xs text-indigo-600 underline" href="/a">Alpha</a>
          <a className="sp-arg-link text-xs text-indigo-600 underline" href="/b">Beta</a>
          <button className="sp-arg-cta rounded-md bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white">More</button>
        </aside>
      )}
    </div>
  )
}
`
const CALL_ARG_HANDROLL = `
export function ShortcutsScreen() {
  return (
    <aside className="sp-arg flex flex-col gap-3 rounded-md bg-slate-50 p-3">
      <span className="sp-arg-title text-sm font-semibold text-slate-900">Shortcuts</span>
      <a className="sp-arg-link text-xs text-indigo-600 underline" href="/a">Alpha</a>
      <a className="sp-arg-link text-xs text-indigo-600 underline" href="/b">Beta</a>
      <button className="sp-arg-cta rounded-md bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white">More</button>
    </aside>
  )
}
`
{
  const bag = bagOfSource(CALL_ARG)
  expect(bag.has('cls:sp-root'), '[bag: bare call] the real root container still reaches the bag')
  expect(!bag.has('cls:sp-arg') && !bag.has('cls:sp-arg-cta'), '[bag: bare call] a bare call\'s JSX argument is NOT invented as a child')
  const { out, ret } = await project({ 'app/components/SidebarPanel.tsx': CALL_ARG, 'app/pages/Shortcuts.tsx': CALL_ARG_HANDROLL })
  expect(!/match to <SidebarPanel>/.test(out), '[bare call] no rebuild fabricated from a bare call\'s JSX argument')
  expect((ret.findings ?? []).length === 0, '[bare call] no rebuild findings at all')
}

// 4c. `.map` is recognised on the AST, not by text. The decoy is a STRING LITERAL reading
// `rows.map(` inside a bare call that also carries JSX: a text regex over the expression's
// source matches it and harvests the decoy JSX; the AST sees a call to `renderLegend`, not
// a `.map` member call, and collects nothing. The real `rows.map(...)` beside it must still
// contribute its one representative child.
const MAP_DECOY = `
export function RowList({ rows }: any) {
  return (
    <div className="rl-root flex flex-col gap-1 rounded-lg border-slate-200 p-2">
      {renderLegend(<div className="rl-decoy flex items-center gap-2 rounded-md bg-rose-50 p-2 text-xs text-rose-700">legend</div>, "rows.map(")}
      {rows.map((r: any) => (
        <li className="rl-row flex items-center gap-2 text-sm text-slate-700">{r.name}</li>
      ))}
    </div>
  )
}
`
{
  const bag = bagOfSource(MAP_DECOY)
  expect(bag.has('cls:rl-row'), '[bag: map] a real .map(...) still contributes one representative child')
  expect(!bag.has('cls:rl-decoy'), '[bag: map] a "rows.map(" string literal does NOT drag unrelated JSX into the bag')
  expect(bagSize(bag) > 0 && !bag.has('cls:bg-rose-50'), '[bag: map] no decoy class token leaked into the bag')
}

console.log(failures ? `\n✗ similar-conditional-children — ${failures} failure(s)` : '\n✓ similar-conditional-children: conditional JSX reaches the bag; the size guard stops the false rebuild.')
process.exit(failures ? 1 : 0)
