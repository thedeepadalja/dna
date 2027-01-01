#!/usr/bin/env node
/**
 * Issue #357 — a regression fixture shaped like the commonest modern setup: shadcn on Tailwind 3,
 * light and dark themes in one stylesheet, a scoped app area, token sources wider than
 * `includePaths` (test/fixtures/field-shadcn-scoped.mjs, which also prints its capture for a
 * release-run old-vs-new comparison). Every pinned behaviour is its own named assertion, so a
 * failure says which behaviour moved:
 *
 *   [scope]     a scoped override read after the global theme wins for the tokens it redefines;
 *               its own tokens are recorded or named
 *   [dark]      #358 (ADR-0004): `.dark` is the variant `darkMode: ['class']` declares, so the
 *               `:root` value is the recorded default for every token both declare; the header
 *               and each row say so, and the `.dark` value is still listed as the other value
 *   [seed]      exact and glob rules apply; a slash-joined `value` is passed over; a rule with a
 *               slash in its name is a dead seed rule
 *   [force]     `dna start --force` reproduces the identity exactly
 *   [ledger]    the committed ledger is kept; reasoned ignores are recorded with their reasons;
 *               an ignore with no reason is recorded and named
 *   [check]     `color-family-allowlist` on raw `rgba()` in CSS and in a `style` object;
 *               `prefer-token-class` on any opaque spelling of a token's colour; off-grid spacing;
 *               a raw hex recorded as an observed entry for review; ghost-tokens allows
 *   [#348]      hooks under `core.hooksPath`        [#349] the `tokenScopes` snippet, doctor's line
 *   [#350]      a token-source commit is staleness  [#351] `dna allow` names the seed append
 *   [#352]      `--base <ref>`, an unknown `--only`, the `--force` headline
 *   [#353]      a `chromePath` that does not exist  [#354] `ledgerDir` in .gitignore / rules-merge
 *   [#356]      a BOM config reads the same     [#385] a commit reached only through a glob counts
 *   [#361]      the reason-less ignore: headline count, its line, doctor's `decisions` (and the inert `ring` allow)
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { capture, LEDGER_ROWS, SEED_ROWS, SRC } from './fixtures/field-shadcn-scoped.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const BIN = path.join(__dirname, '../bin/dna.mjs')
let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nfield-shadcn-scoped (issue #357) — a shadcn + Tailwind project with a scoped app area, every pinned behaviour named')

const started = Date.now()
const c = capture(BIN)
const has = (text, needle) => String(text ?? '').includes(needle)
// the first `name: { value: "…"` line in the identity text (palette comes before scales)
const valueOf = (identity, name) => (String(identity).split('\n').find((l) => l.trimStart().startsWith(`${name}: {`)) ?? '').match(/value: "([^"]*)"/)?.[1]
const entryLine = (identity, name) => String(identity).split('\n').find((l) => l.trimStart().startsWith(`${name}: {`)) ?? ''
const ledger = String(c.ledger).trimEnd().split('\n').map((l) => JSON.parse(l))
const ledgerHas = (row) => ledger.filter((r) => r.type === row.type && r.rule === row.rule && r.scope === row.scope && (row.value === undefined || r.value === row.value) && r.reason === row.reason).length
const doctor = JSON.parse(c.doctor)
const doctorLine = (id) => doctor.find((x) => x.id === id)

// ── today's behaviour ─────────────────────────────────────────────────────────────────────
expect(valueOf(c.identity, 'primary') === 'hsl(262 83% 58%)', '[scope] .app\'s --primary wins: it is read after the global stylesheet\'s :root and .dark (palette.primary = hsl(262 83% 58%))')
expect(valueOf(c.identity, 'radius') === '0.75rem', '[scope] .app\'s --radius wins (declaredScale.radius = 0.75rem, not :root\'s 0.5rem)')
expect(valueOf(c.identity, 'app-highlight') === '#fde68a' && has(c.start, '⚠ unclassified-value: --app-sidebar — not a recognized color form or length: "220 14% 96%"'),
  '[scope] .app\'s own tokens: --app-highlight recorded, --app-sidebar (bare HSL channels no theme colour wraps) named unclassified-value, not dropped')

// #358 (ADR-0004): `darkMode: ['class']` declares `.dark` as the dark-mode variant, so for every
// token `:root` and `.dark` both declare the `:root` value is recorded (until 0.2.24 the `.dark`
// one was, the last declared). The `.dark` value is still reported, as the other value.
const LIGHT = { background: 'hsl(0 0% 100%)', foreground: 'hsl(240 10% 4%)', card: 'hsl(0 0% 100%)', 'card-foreground': 'hsl(240 10% 4%)', 'primary-foreground': 'hsl(210 40% 98%)', secondary: 'hsl(210 40% 96%)', 'secondary-foreground': 'hsl(222 47% 11%)', muted: 'hsl(60 5% 95%)', 'muted-foreground': 'hsl(60 3% 45%)', accent: 'hsl(210 40% 90%)', destructive: 'hsl(0 84% 60%)', border: 'hsl(214 32% 91%)', ring: 'hsl(221 83% 53%)' }
const DARK = { background: 'hsl(240 10% 4%)', foreground: 'hsl(0 0% 98%)', card: 'hsl(60 4% 12%)', 'card-foreground': 'hsl(0 0% 98%)', 'primary-foreground': 'hsl(222 47% 11%)', secondary: 'hsl(240 4% 16%)', 'secondary-foreground': 'hsl(0 0% 98%)', muted: 'hsl(60 4% 18%)', 'muted-foreground': 'hsl(60 3% 65%)', accent: 'hsl(240 4% 20%)', destructive: 'hsl(0 63% 31%)', border: 'hsl(240 4% 16%)', ring: 'hsl(217 91% 60%)' }
const notLight = Object.entries(LIGHT).filter(([n, v]) => valueOf(c.identity, n) !== v).map(([n]) => n)
expect(!notLight.length, `[dark] the 13 tokens :root and .dark both declare record the :root value, not the dark-mode one (card = hsl(0 0% 100%))${notLight.length ? ` — differs: ${notLight.join(', ')}` : ''}`)
expect(has(c.start, '15 custom properties are declared with more than one value — dna reads the last one declared outside the dark-mode variant ".dark" (tailwind.config.js darkMode: [\'class\']) or @media (prefers-color-scheme: dark)')
  && has(c.start, ' · 15 custom properties declared with more than one value (the last outside the dark-mode variant is read) — see warnings'),
  '[dark] the redefined-property header and the summary line state the rule and where the variant is declared (tailwind.config.js darkMode)')
expect(has(c.start, `      --card: reads "${LIGHT.card}" in @layer base › :root (src/index.css:9) (passed over @layer base › .dark, the Tailwind darkMode variant) — 1 other value: "${DARK.card}" in @layer base › .dark (src/index.css:27)`),
  '[dark] the --card row names the value read, why, and the .dark value it passed over')
const primaryRow = (doctorLine('token-scopes')?.redefinedTokens ?? []).find((r) => r.name === 'primary')
expect(primaryRow?.context === '.app' && primaryRow.reason === 'last-declared' && !primaryRow.passed, '[dark] --primary (:root, .dark, then .app) is still read from .app, with no dark-mode reason: the scoped override is not the variant')
const redefinedRows = doctorLine('token-scopes')?.redefinedTokens ?? []
expect(redefinedRows.filter((r) => r.reason === 'last-declared-outside-dark-mode').length === 13 && redefinedRows.find((r) => r.name === 'card')?.passed?.[0]?.context === '@layer base › .dark' && redefinedRows.find((r) => r.name === 'primary')?.reason === 'last-declared',
  '[dark] doctor --json: 13 records with reason last-declared-outside-dark-mode, each naming the .dark definition passed; --primary is last-declared')

expect(/from: design, at: [^,]+, reason: "brand primary, from the design review"/.test(entryLine(c.identity, 'primary')) && /from: design, at: [^,]+, reason: "surface token from the kit"/.test(entryLine(c.identity, 'card')),
  '[seed] exact rules apply: palette.primary and palette.card carry from: design and the seed reason')
// #362 — a first `dna start` meets muted and muted-foreground as new tokens: the glob stamps its
// `from` with the run's date and no reason (never its own date or reason), and start names each
expect(['muted', 'muted-foreground'].every((n) => /from: design, at: [^,}]+ \}/.test(entryLine(c.identity, n)) && !/the muted family/.test(entryLine(c.identity, n))) &&
  has(c.start, '2 tokens newly matched by a glob seed rule') && ['muted', 'muted-foreground'].every((n) => has(c.start, `palette.${n}: glob "palette.muted*" (docs/token-provenance.jsonl line 3) → from: design`)),
  `[seed] the glob rule palette.muted* applies its from to muted and muted-foreground, with the run's date and no reason, and start names both (got ${entryLine(c.identity, 'muted')} / ${entryLine(c.identity, 'muted-foreground')}; ${String(c.start).split('\n').filter((l) => /glob/.test(l)).join(' | ')})`)
expect(valueOf(c.identity, 'border') === LIGHT.border && /from: design, at: [^,]+, reason: "light \/ dark border"/.test(entryLine(c.identity, 'border')) && !has(entryLine(c.identity, 'border'), '214 32% 91% /'),
  '[seed] a seed line whose value is a slash join is passed over: palette.border keeps its value from source, the rule\'s provenance still applies')
const dead = '⚠ dead seed rule (line 5): "palette.background/foreground" — not rule syntax: one entry per line, or a `*` glob'
expect(has(c.start, dead) && has(c.force, dead), '[seed] the rule with a slash in its name is a dead seed rule, named with its line in start and --force')
expect(has(c.start, 'provenance seed: 5 inherited entries') && has(c.identity, `- ${JSON.stringify(SEED_ROWS[4]).replace(/\d{4}-\d{2}-\d{2}/, '<DATE>')}`), '[seed] every seed line, dead or live, is in the history block')

expect(c.identityAfterForce === c.identity && has(c.force, 'identity unchanged — this re-extraction reproduced the previous identity.yaml exactly'), '[force] dna start --force reproduces the identity byte for byte and says "identity unchanged"')

expect(LEDGER_ROWS.every((row) => ledgerHas(row) === 1), '[ledger] the committed ledger lines (severity, allow, ignore) are kept, each once: a clone does not write them again')
expect(ledgerHas({ type: 'ignore', rule: 'color-family-allowlist', scope: `${SRC}/app/app.css`, value: 'outline-color: rgba(59, 130, 246, 0.5)', reason: 'focus glow from the brand guide' }) === 1,
  '[ledger] a reasoned inline ignore is recorded in the ledger with its reason')
expect(ledgerHas({ type: 'ignore', rule: 'color-family-allowlist', scope: `${SRC}/app/app.css`, value: 'border-color: rgba(255, 255, 255, 0.1)', reason: null }) === 1
  && has(c.check, '⚠ 1 decision(s) with NO reason:\n     ignore · color-family-allowlist · src/app/app.css'),
  '[ledger] the ignore with no reason is recorded with reason null and named under "decision(s) with NO reason"')
expect(has(c.start, 'its one site carries a ds-lint-ignore (ignored at src/app/app.css:22: (no reason recorded)) — nothing to adopt'), '[ledger] dna start names the ignore with no reason as "(no reason recorded)"')
expect(ledgerHas({ type: 'allow', rule: 'ghost-tokens', scope: '--app-sidebar', reason: 'set on the sidebar shell from data' }) === 1 && !has(c.check, 'ghost-tokens         --app-sidebar') && has(c.check, 'warn   ghost-tokens         --app-highlight'),
  '[check] a ghost-tokens allow with a reason silences --app-sidebar and is in the ledger; --app-highlight (no allow) is warned')

// #368 — the fixture installs no node_modules: the two utility-class rules say they did not run
expect(/^exit 1\n\n✗ ds-lint — 3 error\(s\), 3 warning\(s\) — audit \(whole repo\) — examined 5 · skipped 0 · unknown-utility not run · contradicting-utilities not run · 1 ignore has no reason\n/.test(c.check), '[check] dna check --audit: exit 1, 3 errors and 3 warnings, the utility-class rules named as not run (no Tailwind installed), and (#361) the count of ignores with no reason that still suppress')
// #361 / ADR-0005 — the fixture's ignore with no reason still suppresses (no finding at :22), is
// named by file:line with the fix, and doctor's `decisions` line names it and the inert `ring`
// allow (the theme config wires --ring as hsl(var(--ring)), which counts as use: S8)
expect(has(c.check, `⚠ 1 ignore with no reason still suppresses findings: ${SRC}/app/app.css:21 (next-line, color-family-allowlist) — write the reason after the rule`), '[#361] check names the ignore with no reason by file:line, with the fix')
{
  const dec = doctorLine('decisions')
  const byKind = (k) => (dec?.decisions?.items ?? []).filter((i) => i.kind === k)
  expect(dec?.status === 'warn' && dec.decisions.total === 2 && byKind('inert-allow')[0]?.token === '--ring' && byKind('inert-allow')[0]?.referencedBy === 'tailwind.config.js' // generic-ok: the fixture's own theme config
    && byKind('unreasoned-ignore')[0]?.where === `${SRC}/app/app.css:21` && byKind('unreasoned-ignore')[0]?.suppressed === 1,
  '[#361] doctor: a `decisions` line naming the inert --ring allow and the ignore with no reason (the reasoned ignores and the recorded --app-sidebar allow are not listed)')
}
expect(!/src\/app\/app\.css:(13|15|20|22)\b/.test(c.check), '[check] the values under an inline ignore (reasoned or not) raise no finding')
expect(has(c.check, 'ERROR  color-family-allowlist src/app/app.css:26  background: rgba(15, 23, 42, 0.9)'), '[check] color-family-allowlist flags a raw rgba() in CSS')
expect(has(c.check, 'ERROR  color-family-allowlist src/features/billing/InvoiceCard.tsx:7  backgroundColor: rgba(0, 0, 0, 0.04)'), '[check] color-family-allowlist flags a raw rgba() in a style object')
expect(has(c.check, 'warn   prefer-token-class   src/features/billing/InvoiceCard.tsx:8  bg-[#FDE68A] → use your "app-highlight" palette token'), '[check] prefer-token-class matches an upper-case hex spelling of a token\'s colour')
expect(has(c.check, 'warn   prefer-token-class   src/features/billing/StatusPill.tsx:5  border-[rgb(253,230,138)] → use your "app-highlight" palette token'), '[check] prefer-token-class matches an rgb() spelling of a token\'s colour')
expect(has(c.check, 'ERROR  off-grid-spacing     src/features/billing/billing.css:2  padding: 13px 16px (13px) → not a multiple of 4; to keep it: dna allow spacing 13 --why "…"'), '[check] the off-grid spacing value is an error with the dna allow command that keeps it')
expect(/blue-dark: \{ value: "#1e3a8a", from: code, at: [^}]+\}\s+# seen 1× in usage, declared nowhere — REVIEW: token or delete/.test(c.identity), '[check] the raw hex in a component is recorded as an observed palette entry marked REVIEW')

// ── #359: one review rule — the identity's REVIEW notes are exactly what doctor lists ─────────
{
  const reviewed = c.identity.split('\n').filter((l) => / — REVIEW: /.test(l)).map((l) => /^\s*([\w-]+):/.exec(l)?.[1]).sort()
  const listed = JSON.parse(c.doctor).find((x) => x.id === 'unreviewed-values')?.unreviewedValues
  expect(JSON.stringify(reviewed) === JSON.stringify(['blue-dark', 'spacing-13']) && JSON.stringify(listed?.values.map((v) => v.entry.slice(v.entry.lastIndexOf('.') + 1)).sort()) === JSON.stringify(reviewed),
    `[#359] the REVIEW notes and doctor's unreviewed-values name the same values, the colour included (got ${JSON.stringify(reviewed)} / ${JSON.stringify(listed?.values.map((v) => v.entry))})`)
  // #692 (E6): a hex seen only under an ignore is not recorded at all (it was a decided entry before)
  expect(!/#7c3aed/.test(c.identity) && listed?.ignored === 0,
    '[#359, #692] the hex under a reasoned ignore is not recorded, and doctor has nothing to leave out')
  expect(/spacing-12: \{[^}]+\}\s+# seen once$/m.test(c.identity), '[#359] an on-grid step seen once carries its count and no REVIEW')
  expect(has(c.check, 'ℹ 2 identity values are unreviewed (spacing 1, palette 1) — run `dna doctor` to see them') && listed?.total === 2, '[#359] dna check\'s closing count is doctor\'s total')
}

// ── the 0.2.24 fixes ──────────────────────────────────────────────────────────────────────
const snippetLead = 'to record another value, add one of these to ds-lint.config.json, then run `dna start --force`'
// #358 — the :root values are read now, so the snippet that reads another value is the .dark one
// (13 dark-mode values, and .dark's --primary over .app's); :root reads --primary and --radius
const darkSnippet = '"tokenScopes": { "prefer": [".dark"] } — reads 14 properties from @layer base › .dark instead: --accent, --background'
const rootSnippet = '"tokenScopes": { "prefer": [":root"] } — reads 2 properties from @layer base › :root instead: --primary, --radius'
expect(has(c.start, snippetLead) && has(c.start, darkSnippet), '[#349] dna start\'s redefined-property warning ends with the tokenScopes snippet for .dark and "then run `dna start --force`"')
expect(has(c.start, rootSnippet), '[#349] one snippet per other context, each with its count (:root: 2 properties, --primary and --radius)')
expect(has(c.start, 'to keep the values read now and record that choice: add "tokenScopes": { "prefer": [".app"] }'), '[#349] the keep-as-is snippet names .app, the scope whose --primary is read now')
expect(has(c.force, snippetLead) && has(c.force, rootSnippet) && has(c.force, darkSnippet), '[#349] dna start --force prints the same snippets')
const ts = doctorLine('token-scopes')
expect(ts?.status === 'warn' && has(ts.detail, '15 custom properties are declared with more than one value and the ds-lint config sets no "tokenScopes" key — `dna start` records the last one declared outside the dark-mode variant ".dark"')
  && has(ts.fix, '"tokenScopes": { "prefer": [".dark"] } (14 from @layer base › .dark)') && has(ts.fix, 'then run `dna start --force`') && !ts.tokenScopesStale,
  '[#349] dna doctor has a token-scopes warn line with the count, the dark-mode rule, the snippet and `dna start --force`; the identity it just wrote is not stale')

const stale = JSON.parse(c.staleDoctor)
// #664 — that commit changed a declared value (--accent), so `dna check` prints the one specific
// notice, the out-of-date line with the refresh, in place of the commit-count paragraph
const outOfDate = '⚠ identity is out of date: 1 declared value changed (palette.accent '
// #723 — and dna doctor makes the same test and says the same line (it used to give the commit count only)
expect(stale?.status === 'warn' && has(stale.detail, `present, but ${outOfDate.slice(2)}`), '[#350, #723] a commit to src/index.css (a token source outside includePaths) makes dna doctor\'s identity line warn, with dna check\'s out-of-date line', stale?.detail)
const refresh = 'run `dna start --force` to refresh, read the "would make legal" list it prints, then commit .dna/identity.yaml'
expect(has(c.staleCheck, outOfDate) && has(c.staleCheck, refresh) && !has(c.staleCheck, 'identity last extracted'), '[#350, #664] dna check names the changed token value and the refresh, one notice', c.staleCheck)
expect(doctorLine('identity')?.status === 'ok', '[#350] before that commit the identity is not stale (the identity\'s own commit is not counted)')
const staleGlob = JSON.parse(c.staleDoctorGlob)
expect(staleGlob?.status === 'warn' && has(staleGlob.detail, `present, but ${outOfDate.slice(2)}`) && has(c.staleCheckGlob, outOfDate) && !has(c.staleCheckGlob, 'identity last extracted'),
  '[#385, #723] after a commit to tailwind.config.js too, dna check and dna doctor still name the changed value, in the same words (#664)')

expect(/^exit 0\n/.test(c.allow) && has(c.allow, '  decision recorded → .ds-lint/decisions.jsonl\n  seed line appended → docs/token-provenance.jsonl'), '[#351] dna allow names the seed line it appends, under the decision line')
const seedRows = String(c.seedAfterAllow).trimEnd().split('\n')
expect(seedRows.length === SEED_ROWS.length + 1 && JSON.parse(seedRows.at(-1)).rule === 'palette.invoice-ink' && JSON.parse(seedRows.at(-1)).from === 'dna allow', '[#351] and that one line is what was appended to the seed')
expect(!has(c.allow, 'independent of whether `provenanceSeed` is configured') && has(c.allow, 'does not depend on the seed line just appended to docs/token-provenance.jsonl'), '[#351] the survives-`--force` note no longer claims to be independent of provenanceSeed')

expect(has(c.start, '.gitignore updated — .gitignore (.ds-lint/log.jsonl, .ds-lint/state.json ignored') && c.gitignore?.split('\n').includes('.ds-lint/log.jsonl') && c.gitignore.split('\n').includes('.ds-lint/state.json') && !has(c.gitignore, '.dna/log.jsonl'),
  '[#354] the .gitignore proposal names .ds-lint/log.jsonl and .ds-lint/state.json (ledgerDir), not .dna/')
expect(has(c.force, '.gitignore already up to date — .gitignore (.ds-lint/log.jsonl and .ds-lint/state.json already ignored; not written)'), '[#354] dna start --force finds that .gitignore already up to date')
expect(has(c.check, 'the record is a "rules-merge" line in .ds-lint/decisions.jsonl'), '[#354] the rules-merge notice names .ds-lint/decisions.jsonl')

expect(c.checkBom === c.checkNoBom && /✗ ds-lint — 3 error\(s\)/.test(c.checkBom), '[#356] a ds-lint.config.json with a UTF-8 BOM: dna check --audit output is identical to the same file without it')
expect(c.forceBom === c.forceNoBom && /^exit 0\n/.test(c.forceBom) && c.configBomKept === true, '[#356] and dna start --force output is identical, with the BOM left in the file')

expect(/^exit 1\n/.test(c.hookInstall) && has(c.hookInstall, '✗ .husky/pre-commit is not dna\'s file — nothing written.') && has(c.hookInstall, 'git runs hooks from .husky (core.hooksPath), not .git/hooks')
  && has(c.hookInstall, 'dna check --only=lint,cn || exit 1') && c.huskyHookAfter === '#!/bin/sh\nnpx lint-staged\n',
  '[#348] dna hook install under core.hooksPath: nothing written, exit 1, the directory git runs and the line to add are named')
const hook = JSON.parse(c.hookDoctor)
expect(hook?.status === 'missing' && has(hook.detail, '.husky/pre-commit has no dna line — git runs hooks from .husky (core.hooksPath), not .git/hooks'), '[#348] dna doctor\'s hook line names .husky and says .git/hooks would not run')

const finding = 'ERROR  off-grid-spacing     src/features/billing/refund.css:1  margin: 10px'
expect(c.baseSpace === c.baseEquals && has(c.baseSpace, '— diff vs HEAD~1 (changed lines)') && has(c.baseSpace, finding), '[#352] --base HEAD~1 (space form) is read as --base=HEAD~1: the same output, with the finding of that commit')
expect(/^exit 1\n/.test(c.onlyUnknown) && has(c.onlyUnknown, 'dna check: --only names a step dna does not have: "lnit"') && has(c.onlyUnknown, 'nothing was run'), '[#352] an unknown --only step exits 1 and names it')
expect(/^exit 0\n⚠ identity re-extracted — \.dna\/identity\.yaml/.test(c.force) && /^exit 0\n⚠ identity created — \.dna\/identity\.yaml/.test(c.start), '[#352] dna start --force over an existing identity says "re-extracted"; the first run says "created"')

expect(/^⚠ check:rendered — browser path \/nope\/chrome \(set in "chromePath" in check-rendered\.config\.json\) does not exist; (using <CHROME> instead|no other Chrome was found)$/m.test(c.renderChromePath),
  '[#353] a chromePath that does not exist is named with where it was set (no route, so no browser is started)')

const seconds = (Date.now() - started) / 1000
console.log(`  (the capture took ${seconds.toFixed(1)} s)`)
console.log(failures ? `\n✗ field-shadcn-scoped: ${failures} failure(s)\n` : '\n✓ field-shadcn-scoped: all checks passed\n')
process.exit(failures ? 1 : 0)
