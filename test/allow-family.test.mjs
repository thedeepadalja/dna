#!/usr/bin/env node
/**
 * Issue #360 / ADR-0005 — `dna allow family <name> --why "<reason>"` keeps a Tailwind colour
 * family the documented way. It adds the family to the ds-lint config's
 * `rules["color-family-allowlist"].allowedFamilies` through ADR-0002's consent flow, and with
 * that change writes the identity's `families.allowed` line (its REVIEW note replaced by the
 * reason), the decision ledger line and, when `provenanceSeed` is configured, the seed line.
 *
 *   [repro]     the issue's reproduction: exit 0, every file named, black keeps REVIEW, doctor
 *               lists black only with `dna allow family black`, `dna start --force` is a fixed point.
 *   [no-tty]    the CLI with no terminal and no --yes: nothing written, the change and its
 *               apply command printed; the apply command works; `-y` works.
 *   [ask]       an injected prompt: no and end of input write nothing; yes writes.
 *   [name]      a name dna does not know is refused by name; hints for case and shade; --as refused.
 *   [already]   the config lists it and the ledger holds its decision: "already allowed", nothing
 *               written; a stale identity named (with no decision, see [records]).
 *   [cfg-*]     the config's own shape: no `rules`, the rule `{ severity: "off" }`, the rule
 *               written as "off", an existing `allowedFamilies` (one-line and multi-line), tabs,
 *               BOM + CRLF, a config with comments, no config file at all.
 *   [identity-*] `allowed: []` (the config's list is the enforced one), the inline form, CRLF.
 *   [reason]    a reason with a quote, a newline and ` · ` survives `dna start --force`.
 *   [seed]      the seed line is appended and named, and `dna start --force` does not call it dead.
 *   [records]   #361: a family the config lists with no ledger decision (listed by hand, a lost
 *               ledger line, an identity edited during the question) gets its decision recorded,
 *               with the identity line's reason when it holds one; the edited-identity failure
 *               prints the --why back with the command that records it.
 *   [ledger-fails] the ledger append fails after the config and identity were written: the
 *               message says a re-run records the decision (replaces #360's `rerunRecords:false`,
 *               which said nothing because the re-run then recorded nothing), and the re-run does.
 *   [human-note] a hand-written note on the family line is kept; `dna start --force` keeps it.
 *   [dup-keys]  a config writing `allowedFamilies` twice: the list JSON reads (the last) is the
 *               one read and edited, the first left as written.
 *   [pty]       a real terminal (`script`): the change, one question, "n" writes nothing, "y" writes.
 *   [help]      `dna allow --help` documents the family axis.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { runAllow, runStart, runDoctor } from '../core/index.mjs'
import { readIdentity } from '../core/identity.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '../bin/dna.mjs')
let failures = 0
const expect = (cond, msg, got) => { if (!cond) { failures++; console.log(`  ✗ ${msg}${got ? `\n      got: ${got()}` : ''}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nallow-family (issue #360) — dna allow family keeps a Tailwind colour family the documented way')

const J = JSON.stringify
const scratch = []
const SRC = 'export const X = () => <div className="text-white bg-black/40" />\n'
const TWO = '{\n  "includePaths": ["ui"],\n  "rules": {\n    "color-family-allowlist": {\n      "severity": "error",\n      "allowedFamilies": []\n    }\n  }\n}\n'
async function quiet(fn) { const log = console.log; console.log = () => {}; try { return await fn() } finally { console.log = log } }
// `configText: null` — no config file; `dna start` is then run without --yes, so it does not create one
async function project(tag, configText = TWO, { src = SRC } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `dna-allow-family-${tag}-`))
  scratch.push(root)
  fs.mkdirSync(path.join(root, 'ui'))
  fs.writeFileSync(path.join(root, 'ui/x.tsx'), src)
  if (configText != null) fs.writeFileSync(path.join(root, 'ds-lint.config.json'), configText)
  await quiet(() => runStart({ root, yes: configText != null }))
  return root
}
const familyItems = (root) => { const t = read(root, '.dna/identity.yaml'); return t.slice(t.indexOf('\nfamilies:')).split('\n').filter((l) => /^ {4}- /.test(l)) }
const read = (root, f) => fs.readFileSync(path.join(root, f), 'utf8')
const sha = (root, f) => (fs.existsSync(path.join(root, f)) ? crypto.createHash('sha1').update(fs.readFileSync(path.join(root, f))).digest('hex') : 'absent')
const stamp = (root, files) => J(files.map((f) => [f, sha(root, f), fs.existsSync(path.join(root, f)) ? fs.statSync(path.join(root, f)).mtimeMs : '-']))
const FILES = ['ds-lint.config.json', '.dna/identity.yaml', '.dna/decisions.jsonl']
const famLine = (root, f) => read(root, '.dna/identity.yaml').split(/\r?\n/).find((l) => new RegExp(`^ {4}- ${f}(\\s|$)`).test(l)) ?? null
const allow = (root, name, why, extra = {}) => runAllow({ root, axis: 'family', valueArg: name, why, ...extra })
const cli = (root, args, input = '') => {
  const r = spawnSync(process.execPath, [BIN, ...args], { cwd: root, encoding: 'utf8', input, timeout: 60_000 })
  return { code: r.status, out: r.stdout, err: r.stderr }
}
const ledgerLines = (root) => (fs.existsSync(path.join(root, '.dna/decisions.jsonl')) ? read(root, '.dna/decisions.jsonl').trim().split('\n').map((l) => JSON.parse(l)) : [])
const forceStart = (root) => quiet(() => runStart({ root, force: true, yes: true }))
const bodyOf = (text) => text.split('\n').slice(1).join('\n') // the header's "generated on" date aside

// ── [repro] ────────────────────────────────────────────────────────────────────────────
{
  const root = await project('repro')
  expect(/# seen 1× in usage — REVIEW: keep or drop$/.test(famLine(root, 'white')), '[repro] before: white carries REVIEW')
  const r = await allow(root, 'white', 'text on dark surfaces', { yes: true })
  expect(r.code === 0 && r.status === 'pass', '[repro] dna allow family white --why … --yes exits 0', () => r.message)
  expect(r.message.includes('ds-lint.config.json — "white" added to rules["color-family-allowlist"].allowedFamilies') && r.message.includes('.dna/identity.yaml — families.allowed: white, its REVIEW note replaced by the reason') && r.message.includes('decision recorded → .dna/decisions.jsonl'),
    '[repro] the output names each file it wrote: the config, the identity and the ledger', () => r.message)
  expect(r.message.split('\n').at(-1) === '  every white-* shade is now legal', '[679] the output ends with the scope line: every white-* shade is now legal', () => r.message)
  expect(read(root, 'ds-lint.config.json') === TWO.replace('"allowedFamilies": []', '"allowedFamilies": ["white"]'), '[repro] the config is byte-identical except the added entry', () => read(root, 'ds-lint.config.json'))
  expect(famLine(root, 'white') === '    - white   # dna allow: "text on dark surfaces"', '[repro] the identity line carries the reason, no count and no REVIEW', () => famLine(root, 'white'))
  expect(/REVIEW: keep or drop$/.test(famLine(root, 'black')), '[repro] black still carries REVIEW')
  const l = ledgerLines(root).at(-1) ?? {}
  expect(l.type === 'allow' && l.rule === 'families.allowed.white' && l.scope === 'white' && l.reason === 'text on dark surfaces', '[repro] the ledger holds the allow decision with its reason', () => J(l))
  const doc = (await runDoctor({ root })).checks.find((c) => c.id === 'unreviewed-values')
  const values = doc?.unreviewedValues?.values ?? []
  expect(J(values.map((v) => v.value)) === J(['black']) && values[0].keep === 'dna allow family black --why "…"',
    '[repro] doctor lists only black, with `dna allow family black --why "…"` as the keep command', () => J(values.map((v) => [v.value, v.keep])))
  expect(/`dna allow family <name>`/.test(doc?.fix ?? ''), '[repro] doctor\'s fix names `dna allow family`', () => doc?.fix)
  const before = read(root, '.dna/identity.yaml')
  await forceStart(root)
  expect(bodyOf(read(root, '.dna/identity.yaml')) === bodyOf(before), '[repro] the next `dna start --force` reproduces the identity (white kept with the reason and no REVIEW; black REVIEW)', () => read(root, '.dna/identity.yaml'))
  // check sees it at once: the identity's list is the enforced one and holds white
  expect(readIdentity(root).families.includes('white'), '[repro] the identity\'s enforced families list holds white')
}

// ── [no-tty] the CLI with no terminal ──────────────────────────────────────────────────
{
  const root = await project('no-tty')
  const st = stamp(root, FILES)
  const r = cli(root, ['allow', 'family', 'white', '--why', 'x'])
  expect(r.code === 1 && stamp(root, FILES) === st, '[no-tty] no terminal, no --yes: exit 1 (#500: asked to allow, did not), and the config, the identity and the ledger are untouched', () => `${r.code} ${r.out}`)
  expect(/^not changed — "white" is not allowed: not an interactive terminal/.test(r.out) && r.out.includes('-       "allowedFamilies": []') && r.out.includes('+       "allowedFamilies": ["white"]') && r.out.includes('apply: dna allow family white --why "x" --yes'),
    '[no-tty] it prints the change, line by line, and the command that applies it', () => r.out)
  expect(!/✓/.test(r.out), '[no-tty] no green tick on a run that wrote nothing', () => r.out)
  const a = cli(root, ['allow', 'family', 'white', '--why', 'x', '--yes'])
  expect(a.code === 0 && /^✓ allowed/.test(a.out) && /"allowedFamilies": \["white"\]/.test(read(root, 'ds-lint.config.json')), '[no-tty] the printed apply command makes the change', () => a.out)
  const b = cli(root, ['allow', 'family', 'black', '--why', 'y', '-y'])
  expect(b.code === 0 && /"allowedFamilies": \["white", "black"\]/.test(read(root, 'ds-lint.config.json')), '[no-tty] -y accepts too', () => b.out + read(root, 'ds-lint.config.json'))
  const t = cli(root, ['allow', 'type', '13', '--why', 'z', '--yes', '--everywhere'])
  expect(t.code === 0 && /--yes is read only by `dna allow family`/.test(t.err), '[no-tty] --yes on another axis is named as ignored', () => t.err)
}

// ── [ask] an injected prompt ───────────────────────────────────────────────────────────
for (const [answer, word, written] of [['n', 'you answered no', false], [null, 'input closed', false], ['y', null, true]]) {
  const root = await project(`ask-${word ?? 'yes'}`.replace(/ /g, '-'))
  const st = stamp(root, FILES)
  const asked = [], logged = []
  const r = await allow(root, 'white', 'x', { ask: async (q) => { asked.push(q); return answer }, log: (l) => logged.push(l) })
  expect(asked.length === 1 && /Add "white" to rules\["color-family-allowlist"\]\.allowedFamilies in ds-lint\.config\.json\? \[y\/N\] $/.test(asked[0]) && logged.some((l) => l.includes('+       "allowedFamilies": ["white"]')),
    `[ask] ${J(answer)}: one question, default No, after the change was shown`, () => J({ asked, logged }))
  if (written) expect(r.code === 0 && /^✓ allowed/.test(r.message) && famLine(root, 'white').endsWith('# dna allow: "x"'), '[ask] "y": written', () => r.message)
  else expect(r.code === 0 && r.status === 'no-op' && stamp(root, FILES) === st && r.message.includes(`(${word})`) && r.message.includes('apply it later: dna allow family white --why "x" --yes'), `[ask] ${J(answer)}: nothing written, said (${word}), with the command`, () => r.message)
}

{
  // the identity edited while the question is open: the config change is made (the yes was
  // for it), the identity is not overwritten, and the run says so and what to run
  const root = await project('ask-identity-edited')
  const r = await allow(root, 'white', 'x', { ask: async () => { fs.appendFileSync(path.join(root, '.dna/identity.yaml'), '# typed meanwhile\n'); return 'y' }, log: () => {} })
  expect(r.code === 1 && read(root, '.dna/identity.yaml').endsWith('# typed meanwhile\n') && /\.dna\/identity\.yaml changed on disk after dna read it, so it was not written/.test(r.message) && /"allowedFamilies": \["white"\]/.test(read(root, 'ds-lint.config.json')) && !ledgerLines(root).some((d) => d.rule === 'families.allowed.white'),
    '[ask] an identity edited while the question was open is not overwritten, and that is said', () => r.message)
}

// ── [name] validation ──────────────────────────────────────────────────────────────────
{
  const root = await project('name')
  const st = stamp(root, FILES)
  const r = await allow(root, 'notacolour', 'x', { yes: true })
  expect(r.code === 1 && r.message.includes('"notacolour" is not a colour family dna knows') && r.message.includes('slate') && r.message.includes('white, black'), '[name] an unknown family is a usage error naming the value and the families', () => r.message)
  const c = await allow(root, 'White', 'x', { yes: true })
  expect(c.code === 1 && c.message.includes('family names are lowercase: white'), '[name] wrong case: named, with the lowercase name', () => c.message)
  const s = await allow(root, 'blue-500', 'x', { yes: true })
  expect(s.code === 1 && s.message.includes('a family is named without its shade: blue'), '[name] a shade: named, with the family', () => s.message)
  const as = await allow(root, 'white', 'x', { yes: true, as: 'w' })
  expect(as.code === 1 && /--as does not apply to a family/.test(as.message), '[name] --as is refused', () => as.message)
  const ph = await allow(root, 'white', '…', { yes: true })
  expect(ph.code === 1 && /placeholder/.test(ph.message), '[name] the placeholder reason is refused, as on every axis', () => ph.message)
  expect(stamp(root, FILES) === st, '[name] none of these wrote anything')
  const u = await runAllow({ root, axis: 'colour', valueArg: 'white', why: 'x' })
  expect(u.code === 1 && u.message.includes('dna allow <type|radius|color|spacing|font|family>'), '[name] the unknown-axis usage lists family', () => u.message)
}

// ── [already] ──────────────────────────────────────────────────────────────────────────
{
  const root = await project('already')
  await allow(root, 'white', 'x', { yes: true })
  const st = stamp(root, FILES)
  const r = await allow(root, 'white', 'again', { yes: true })
  expect(r.code === 0 && r.status === 'no-op' && /^✓ "white" is already allowed — ds-lint\.config\.json lists it in rules\["color-family-allowlist"\]\.allowedFamilies\. Nothing written\.$/.test(r.message) && stamp(root, FILES) === st,
    '[already] a family the config lists: "already allowed", nothing written', () => r.message)
  // listed by hand in the config, identity not re-extracted: the REVIEW still on the line is named
  const hand = await project('already-hand')
  fs.writeFileSync(path.join(hand, 'ds-lint.config.json'), TWO.replace('"allowedFamilies": []', '"allowedFamilies": ["black"]'))
  const h = await allow(hand, 'black', 'x', { yes: true })
  expect(h.code === 0 && /still says REVIEW; the next `dna start --force` writes it without/.test(h.message), '[already] a hand-listed family whose identity line still says REVIEW: named', () => h.message)
  const gone = await project('already-missing')
  fs.writeFileSync(path.join(gone, 'ds-lint.config.json'), TWO.replace('"allowedFamilies": []', '"allowedFamilies": ["rose"]'))
  const g = await allow(gone, 'rose', 'x', { yes: true })
  expect(g.code === 0 && /families\.allowed does not list it, and `dna check` enforces that list/.test(g.message), '[already] a family the config lists but the enforced identity list lacks: named, with the fix', () => g.message)
}

// ── [cfg-*] the config's own shape ─────────────────────────────────────────────────────
{
  const noRules = '{\r\n    "includePaths": ["ui"]\r\n}\r\n'
  const root = await project('cfg-no-rules', noRules)
  const r = await allow(root, 'white', 'x', { yes: true })
  const want = '{\r\n    "includePaths": ["ui"],\r\n    "rules": {\r\n        "color-family-allowlist": {\r\n            "allowedFamilies": [\r\n                "white"\r\n            ]\r\n        }\r\n    }\r\n}\r\n'
  expect(r.code === 0 && read(root, 'ds-lint.config.json') === want, '[cfg-no-rules] a config with no `rules`: the key is added in the file\'s 4-space, CRLF form, nothing else moves', () => J(read(root, 'ds-lint.config.json')))
  const merged = (await runDoctor({ root })).checks.find((c) => c.id === 'rules')
  expect(merged != null, '[cfg-no-rules] doctor still reads the config')
}
{
  const off = '{"includePaths":["ui"],"rules":{"color-family-allowlist":{"severity":"off"}}}'
  const root = await project('cfg-off-object', off)
  const r = await allow(root, 'white', 'x', { yes: true })
  expect(r.code === 0 && read(root, 'ds-lint.config.json') === '{"includePaths":["ui"],"rules":{"color-family-allowlist":{"severity":"off","allowedFamilies":["white"]}}}',
    '[cfg-off-object] the rule `{ "severity": "off" }`: written, on one line as the file is', () => read(root, 'ds-lint.config.json'))
  expect(/`color-family-allowlist` is off in ds-lint\.config\.json, so `dna check` does not check colour families until it is switched on/.test(r.message) && !/immediate effect/.test(r.message), '[cfg-off-object] the output says the rule is off, not "immediate effect"', () => r.message)
}
{
  const offString = '{\n  "includePaths": ["ui"],\n  "rules": { "color-family-allowlist": "off" }\n}\n'
  const root = await project('cfg-off-string', offString)
  const st = stamp(root, FILES)
  const r = await allow(root, 'white', 'x', { yes: true })
  expect(r.code === 1 && stamp(root, FILES) === st && r.message.includes('its "color-family-allowlist" rule entry is "off", not an object') && r.message.includes('"color-family-allowlist": { "severity": "off", "allowedFamilies": ["white"] }'),
    '[cfg-off-string] the rule written as "off": nothing written, exit 1, the entry to write by hand', () => r.message)
  // #502 — a string rule entry is the short form of a severity: "error" is { "severity": "error" }, not off
  const errString = await project('cfg-error-string', '{\n  "includePaths": ["ui"],\n  "rules": { "color-family-allowlist": "error" }\n}\n')
  const ste = stamp(errString, FILES)
  const re = await allow(errString, 'white', 'x', { yes: true })
  expect(re.code === 1 && stamp(errString, FILES) === ste && re.message.includes('rule entry is "error", not an object') && re.message.includes('short form of { "severity": "error" }') && re.message.includes('"color-family-allowlist": { "severity": "error", "allowedFamilies": ["white"] }') && !/"severity": "off"|stays off|reads? .* as off/.test(re.message),
    '[cfg-error-string] the rule written as "error": the snippet keeps "severity": "error" and nothing says it is off', () => re.message)
  const notList = await project('cfg-not-list', '{"includePaths":["ui"],"rules":{"color-family-allowlist":{"allowedFamilies":"white"}}}')
  const n = await allow(notList, 'white', 'x', { yes: true })
  expect(n.code === 1 && /not a list/.test(n.message), '[cfg-not-list] allowedFamilies that is not a list: named, nothing written (not mistaken for "already allowed")', () => n.message)
}
{
  const one = '{ "includePaths": ["ui"], "rules": { "color-family-allowlist": { "allowedFamilies": ["slate"] } } }\n'
  const root = await project('cfg-existing-one', one, { src: 'export const X = () => <div className="text-white bg-slate-500 text-rose-500" />\n' })
  const r = await allow(root, 'white', 'x', { yes: true })
  expect(r.code === 0 && read(root, 'ds-lint.config.json') === one.replace('["slate"]', '["slate", "white"]'), '[cfg-existing-one] an existing one-line allowedFamilies: appended', () => read(root, 'ds-lint.config.json'))
  const fam = familyItems(root)
  expect(fam[0] === '    - slate' && fam[1] === '    - white   # dna allow: "x"' && /^ {4}- rose /.test(fam[2]), '[cfg-existing-one] the identity line moves to where `dna start` writes it: after the config\'s slate, before the observed rose', () => J(fam))
  const before = read(root, '.dna/identity.yaml')
  await forceStart(root)
  expect(bodyOf(read(root, '.dna/identity.yaml')) === bodyOf(before), '[cfg-existing-one] `dna start --force` reproduces it', () => read(root, '.dna/identity.yaml'))
  const multi = '{\n\t"includePaths": ["ui"],\n\t"rules": {\n\t\t"color-family-allowlist": {\n\t\t\t"allowedFamilies": [\n\t\t\t\t"slate"\n\t\t\t]\n\t\t}\n\t}\n}'
  const m = await project('cfg-existing-multi', multi)
  await allow(m, 'white', 'x', { yes: true })
  expect(read(m, 'ds-lint.config.json') === multi.replace('\t\t\t\t"slate"\n', '\t\t\t\t"slate",\n\t\t\t\t"white"\n'), '[cfg-existing-multi] a multi-line, tab-indented list with no final newline: appended on its own line', () => J(read(m, 'ds-lint.config.json')))
}
{
  const bom = '﻿{\r\n  "includePaths": ["ui"],\r\n  "rules": {\r\n    "typography-role": { "severity": "off" }\r\n  }\r\n}\r\n'
  const root = await project('cfg-bom-crlf', bom)
  await allow(root, 'white', 'x', { yes: true })
  const want = '﻿{\r\n  "includePaths": ["ui"],\r\n  "rules": {\r\n    "typography-role": { "severity": "off" },\r\n    "color-family-allowlist": {\r\n      "allowedFamilies": [\r\n        "white"\r\n      ]\r\n    }\r\n  }\r\n}\r\n'
  expect(read(root, 'ds-lint.config.json') === want, '[cfg-bom-crlf] the BOM and CRLF are kept; the rule is added inside `rules`', () => J(read(root, 'ds-lint.config.json')))
}
{
  const commented = '{\n  // where the code is\n  "includePaths": ["ui"]\n}\n'
  const root = await project('cfg-comments')
  fs.writeFileSync(path.join(root, 'ds-lint.config.json'), commented)
  const st = stamp(root, FILES)
  const r = await allow(root, 'white', 'x', { yes: true })
  expect(r.code === 1 && /nothing was changed/.test(r.message) && stamp(root, FILES) === st, '[cfg-comments] a config with comments (not JSON): the named config error, nothing written', () => r.message)
}
{
  // no config file: the starter config `dna start` proposes, with the family in it
  const root = await project('cfg-none', null)
  expect(!fs.existsSync(path.join(root, 'ds-lint.config.json')), '[cfg-none] fixture: no config file (dna start was not given one)')
  const st = stamp(root, FILES)
  const r = cli(root, ['allow', 'family', 'white', '--why', 'x'])
  expect(r.code === 1 && stamp(root, FILES) === st && r.out.includes('ds-lint.config.json (create) — the starter config `dna start` proposes (includePaths: [ui]') && r.out.includes('+   "includePaths": ['),
    '[cfg-none] not interactive: nothing written; the starter config to create is printed in full', () => r.out)
  const y = await allow(root, 'white', 'x', { yes: true })
  const created = JSON.parse(read(root, 'ds-lint.config.json'))
  expect(y.code === 0 && J(created.includePaths) === J(['ui']) && J(created.rules['color-family-allowlist'].allowedFamilies) === J(['white']) && y.message.includes('ds-lint.config.json — created: the starter config `dna start` proposes'),
    '[cfg-none] --yes: the starter config is created with the family in it, and named', () => y.message + read(root, 'ds-lint.config.json'))
  const afterAllow = read(root, '.dna/identity.yaml')
  await forceStart(root)
  expect(bodyOf(read(root, '.dna/identity.yaml')) === bodyOf(afterAllow), '[cfg-none] `dna start --force` with the created config reads the same sources and reproduces the identity', () => read(root, '.dna/identity.yaml'))
}

// ── [identity-*] the identity's own forms ──────────────────────────────────────────────
{
  // `allowed: []` while the config lists slate: the config's list was the enforced one
  const root = await project('identity-empty', TWO.replace('"allowedFamilies": []', '"allowedFamilies": ["slate"]'), { src: 'export const X = () => <div className="p-2" />\n' })
  const id = read(root, '.dna/identity.yaml')
  const emptied = id.replace(/^ {2}allowed:\n {4}- slate\n/m, '  allowed: []\n')
  fs.writeFileSync(path.join(root, '.dna/identity.yaml'), emptied)
  expect(J(readIdentity(root).families) === '[]', '[identity-empty] fixture: the identity list is empty')
  const r = await allow(root, 'white', 'x', { yes: true })
  expect(J(readIdentity(root).families) === J(['slate', 'white']) && r.message.includes("(the list was empty, so `dna check` read the config's; it now holds the config's slate as well)"),
    '[identity-empty] the config\'s slate is written too (it was enforced through the config), and that is said', () => r.message + J(readIdentity(root).families))
  const inline = read(root, '.dna/identity.yaml').replace(/^ {2}allowed:\n {4}- slate\n {4}- white .*\n/m, '  allowed: [slate]   # mine\n')
  fs.writeFileSync(path.join(root, '.dna/identity.yaml'), inline)
  fs.writeFileSync(path.join(root, 'ds-lint.config.json'), TWO.replace('"allowedFamilies": []', '"allowedFamilies": ["slate"]'))
  await allow(root, 'rose', 'y', { yes: true })
  const lines = read(root, '.dna/identity.yaml').split('\n')
  const at = lines.indexOf('  allowed:   # mine')
  expect(at !== -1 && lines[at + 1] === '    - slate' && lines[at + 2] === '    - rose   # dna allow: "y"', '[identity-inline] `allowed: [slate]   # mine`: written as the block, its comment kept', () => J(lines.slice(at - 1, at + 4)))
}
{
  const root = await project('identity-crlf')
  fs.writeFileSync(path.join(root, '.dna/identity.yaml'), read(root, '.dna/identity.yaml').replace(/\n/g, '\r\n'))
  await allow(root, 'white', 'x', { yes: true })
  const t = read(root, '.dna/identity.yaml')
  expect(!/[^\r]\n/.test(t) && t.includes('    - white   # dna allow: "x"\r\n'), '[identity-crlf] a CRLF identity stays CRLF', () => J(t.slice(t.indexOf('families'))))
}

// ── [sep] / [inline-*] issue #411 (was #412): the formats `dna allow family` keeps ─────
{
  const SRC3 = 'export const A = () => <div className="bg-slate-100 text-white bg-blue-200 p-2" />\n'
  const cfgOf = (list, extra = '') => `{\n  "includePaths": ["ui"],${extra}\n  "rules": {\n    "color-family-allowlist": {\n      "severity": "error",\n      "allowedFamilies": ${list}\n    }\n  }\n}\n`
  // a one-item list takes the separator another one-line list in the file uses; else ", "
  const sepCase = async (tag, list, extra) => {
    const root = await project(tag, cfgOf(list, extra), { src: SRC3 })
    await allow(root, 'white', 'brand', { yes: true })
    return read(root, 'ds-lint.config.json').match(/"allowedFamilies": (\[.*\])/)?.[1]
  }
  expect(await sepCase('sep-compact', '["slate"]', '\n  "tokenSources": ["a.css","b.css"],') === '["slate","white"]', '[sep] a one-item list takes the compact separator another one-line list in the file uses')
  expect(await sepCase('sep-spaced', '["slate"]', '\n  "tokenSources": ["a.css",   "b.css"],') === '["slate",   "white"]', '[sep] ...and a spaced one the same way, as written')
  expect(await sepCase('sep-none', '["slate"]') === '["slate", "white"]', '[sep] with no other one-line list with two items, ", " as before')
  expect(await sepCase('sep-two', '["slate","blue"]', '\n  "tokenSources": ["a.css", "b.css"],') === '["slate","blue","white"]', '[sep] a list of two or more items keeps its own separator, whatever another list uses')
  expect(await sepCase('sep-block', '["slate"]', '\n  "tokenSources": [\n    "a.css",\n    "b.css"\n  ],') === '["slate", "white"]', '[sep] a multi-line list is not "an inline list": ", "')

  // an inline identity list: rewritten as the block, in its own order, and the run says so
  const inlineProject = async (tag, line = '  allowed: [blue, slate, white]\n') => {
    const root = await project(tag, cfgOf('["slate", "white"]'), { src: SRC3 })
    fs.writeFileSync(path.join(root, '.dna/identity.yaml'), read(root, '.dna/identity.yaml').replace(/families:\n {2}allowed:\n( {4}- .*\n)+/, `families:\n${line}`))
    return root
  }
  const SAY = '.dna/identity.yaml — families.allowed rewritten from an inline list to one item per line, to hold the note'
  const root = await inlineProject('inline-order')
  const r = await allow(root, 'blue', 'brand2', { yes: true })
  const fam = read(root, '.dna/identity.yaml').split('\n')
  const at = fam.indexOf('  allowed:')
  expect(r.code === 0 && J(fam.slice(at, at + 4)) === J(['  allowed:', '    - blue   # dna allow: "brand2"', '    - slate', '    - white']), '[inline-order] the inline list is rewritten as the block in ITS order (blue, slate, white), the family in place with its note', () => J(fam.slice(at, at + 5)))
  expect(r.message.split('\n').filter((l) => l === `  ${SAY}`).length === 1, '[inline-order] the rewrite is named in one line', () => r.message)
  expect(J(readIdentity(root).families) === J(['blue', 'slate', 'white']), '[inline-order] the enforced list is the same three families in the same order')
  // a second `dna allow family` on the block form changes only its own line
  const before = read(root, '.dna/identity.yaml').split('\n')
  const r2 = await allow(root, 'rose', 'text', { yes: true })
  const after = read(root, '.dna/identity.yaml').split('\n')
  const added = after.filter((l) => !before.includes(l))
  expect(r2.code === 0 && after.length === before.length + 1 && J(added) === J(['    - rose   # dna allow: "text"']) && J(after.filter((l) => l !== added[0])) === J(before) && !r2.message.includes('rewritten from an inline list'), '[inline-order] a second `dna allow family` on the block form changes only its own line, and says nothing of a rewrite', () => J(added) + r2.message)
  // a family the inline list does not hold goes where `dna start` writes it, the others in order
  const rootNew = await inlineProject('inline-new', '  allowed: [white, slate]   # mine\n')
  const rn = await allow(rootNew, 'blue', 'brand2', { yes: true })
  const famN = read(rootNew, '.dna/identity.yaml').split('\n')
  const atN = famN.indexOf('  allowed:   # mine')
  expect(rn.code === 0 && J(famN.slice(atN + 1, atN + 4)) === J(['    - white', '    - slate', '    - blue   # dna allow: "brand2"']) && rn.message.includes(SAY), '[inline-new] a family not in the inline list is added after the last one the config lists; the order and the key comment are kept', () => J(famN.slice(atN, atN + 5)))
  // a hand-quoted inline list: the items are YAML scalars, so one blue, unquoted, with the note
  const rootQ = await inlineProject('inline-quoted', `  allowed: ["blue", 'slate', white]\n`)
  const rq = await allow(rootQ, 'blue', 'x', { yes: true })
  const famQ = read(rootQ, '.dna/identity.yaml').split('\n')
  const atQ = famQ.indexOf('  allowed:')
  expect(rq.code === 0 && J(famQ.slice(atQ, atQ + 5)) === J(['  allowed:', '    - blue   # dna allow: "x"', '    - slate', '    - white', 'forbidden:']) && rq.message.includes(SAY), '[inline-quoted] `["blue", \'slate\', white]`: one blue with the note, the quoting normalised, the rewrite said', () => J(famQ.slice(atQ, atQ + 6)) + rq.message)
  expect(J(readIdentity(rootQ).families) === J(['blue', 'slate', 'white']), '[inline-quoted] the enforced list is blue, slate, white')
  // the next --force puts the list back in the config's order, and says it re-ordered a line
  const f1 = cli(root, ['start', '--force', '--yes']).out
  expect(/re-ordered/.test(f1) && J(readIdentity(root).families) === J(['slate', 'white', 'blue', 'rose']), '[inline-order] the next `--force` writes the config\'s order and says a line was re-ordered', () => f1 + J(readIdentity(root).families))
  expect(/identity unchanged/.test(cli(root, ['start', '--force', '--yes']).out), '[inline-order] ...and the one after is a fixed point')
  // block-form identities: no rewrite line
  const rootBlock = await project('inline-block', cfgOf('["slate"]'), { src: SRC3 })
  const rb = await allow(rootBlock, 'blue', 'x', { yes: true })
  expect(rb.code === 0 && !rb.message.includes('rewritten'), '[inline-block] a block-form identity: no rewrite is mentioned')
}

// ── [reason] text that needs quoting ───────────────────────────────────────────────────
{
  const root = await project('reason')
  const why = 'on "dark" · hero\nsecond line # not a comment'
  const r = await allow(root, 'white', why, { yes: true })
  expect(r.code === 0 && famLine(root, 'white') === '    - white   # dna allow: "on \\"dark\\" - hero\\nsecond line # not a comment"', '[reason] the note is the JSON-quoted reason on one line, its ` · ` written as ` - `', () => famLine(root, 'white'))
  expect(ledgerLines(root).at(-1)?.reason === why, '[reason] the ledger keeps the reason exactly as given')
  const before = read(root, '.dna/identity.yaml')
  await forceStart(root)
  expect(bodyOf(read(root, '.dna/identity.yaml')) === bodyOf(before), '[reason] `dna start --force` keeps the note', () => famLine(root, 'white'))
  const apply = cli(root, ['allow', 'family', 'black', '--why', "it's $HOME"])
  expect(apply.out.includes('apply: dna allow family black --why "it\'s \\$HOME" --yes'), '[reason] the printed command quotes the reason for a shell', () => apply.out)
}

// ── [seed] provenanceSeed configured ───────────────────────────────────────────────────
{
  const root = await project('seed', TWO.replace('"includePaths": ["ui"],', '"includePaths": ["ui"],\n  "provenanceSeed": "seed.jsonl",'))
  fs.writeFileSync(path.join(root, 'seed.jsonl'), '')
  const r = await allow(root, 'white', 'x', { yes: true })
  const seed = read(root, 'seed.jsonl').split('\n').filter(Boolean).map((l) => JSON.parse(l))
  expect(r.code === 0 && r.message.includes('seed line appended → seed.jsonl') && seed.length === 1 && seed[0].rule === 'families.allowed.white' && seed[0].reason === 'x', '[seed] the seed line is appended and named', () => r.message + J(seed))
  const out = []
  const log = console.log
  console.log = (...a) => out.push(a.join(' '))
  try { await runStart({ root, force: true, yes: true }) } finally { console.log = log }
  expect(!out.some((l) => /families\.allowed\.white/.test(l) && /matches no identity entry|dead/i.test(l)) && out.some((l) => l.includes('⚠ adopted-only seed rule (line 1): "families.allowed.white" — matches only a colour family the config\'s allowedFamilies lists')),
    '[seed] `dna start --force` names the family\'s seed rule as adopted-only (the config keeps it), not dead', () => out.filter((l) => /seed|families/.test(l)).join('\n'))
  const st = stamp(root, [...FILES, 'seed.jsonl'])
  const n = cli(root, ['allow', 'family', 'black', '--why', 'y'])
  expect(stamp(root, [...FILES, 'seed.jsonl']) === st && n.out.includes('.dna/identity.yaml, the decision ledger and the provenance seed are written only together with the config change'), '[seed] not interactive: the seed is not written either, and that is said', () => n.out)
}

// ── [records] #361: a family the config lists with no decision in the ledger ───────────
{
  // listed by hand: the decision is recorded, nothing else is written
  const root = await project('records-hand')
  fs.writeFileSync(path.join(root, 'ds-lint.config.json'), TWO.replace('"allowedFamilies": []', '"allowedFamilies": ["black"]'))
  const st = stamp(root, ['ds-lint.config.json', '.dna/identity.yaml'])
  const r = await allow(root, 'black', 'overlays', { yes: true })
  const l = ledgerLines(root).filter((d) => d.rule === 'families.allowed.black')
  expect(r.code === 0 && r.status === 'pass' && r.message.includes('.dna/decisions.jsonl held no decision for it (it was listed by hand, or an earlier `dna allow family` could not record one): the decision is recorded now → .dna/decisions.jsonl') && /still says REVIEW/.test(r.message),
    '[records] a hand-listed family: the missing decision is recorded and said, and the REVIEW still on its line is named', () => r.message)
  expect(l.length === 1 && l[0].type === 'allow' && l[0].scope === 'black' && l[0].reason === 'overlays' && stamp(root, ['ds-lint.config.json', '.dna/identity.yaml']) === st, '[records] one ledger line with the reason; the config and the identity are untouched', () => J(l))
  const again = await allow(root, 'black', 'other', { yes: true })
  expect(again.status === 'no-op' && /Nothing written\./.test(again.message) && ledgerLines(root).filter((d) => d.rule === 'families.allowed.black').length === 1, '[records] the next run, with any --why, records nothing more', () => again.message)
}
{
  // the identity line holds an earlier `dna allow family` reason and the ledger line is gone: that reason is recorded
  const root = await project('records-lost')
  await allow(root, 'white', 'text on dark surfaces', { yes: true })
  const kept = read(root, '.dna/decisions.jsonl').split('\n').filter((x) => !x.includes('families.allowed.white')).join('\n')
  fs.writeFileSync(path.join(root, '.dna/decisions.jsonl'), kept)
  const r = await allow(root, 'white', 'something else', { yes: true })
  const l = ledgerLines(root).filter((d) => d.rule === 'families.allowed.white')
  expect(r.code === 0 && l.length === 1 && l[0].reason === 'text on dark surfaces' && r.message.includes('It is recorded with the reason .dna/identity.yaml holds on its line ("text on dark surfaces"); the --why given here was not used.'),
    '[records] a lost decision is recorded with the reason the identity line holds, and the unused --why is said', () => r.message + J(l))
}
{
  // the identity edited while the question was open: the reason is printed back, and the printed command records it
  const root = await project('records-edited')
  const r = await allow(root, 'white', 'on "dark"', { ask: async () => { fs.appendFileSync(path.join(root, '.dna/identity.yaml'), '# typed meanwhile\n'); return 'y' }, log: () => {} })
  expect(r.code === 1 && r.message.includes('your reason, "on \\"dark\\"", is not written anywhere yet') && r.message.includes(`dna allow family white --why 'on "dark"' — with the config listing "white", it records only the decision`),
    '[records] identity edited during the question: the --why is printed back with the command that records it', () => r.message)
  const c = cli(root, ['allow', 'family', 'white', '--why', 'on "dark"'])
  const l = ledgerLines(root).filter((d) => d.rule === 'families.allowed.white')
  expect(c.code === 0 && l.length === 1 && l[0].reason === 'on "dark"', '[records] …and running it records the decision', () => c.out + J(l))
}

// ── [ledger-fails] the append fails after the config and identity were written ─────────
{
  const root = await project('ledger-fails')
  const ledger = path.join(root, '.dna/decisions.jsonl')
  const origOpen = fs.openSync
  fs.openSync = (p, flags, ...rest) => { if (p === ledger && (flags === 'a' || (typeof flags === 'number' && (flags & fs.constants.O_APPEND)))) throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' }); return origOpen(p, flags, ...rest) }
  let r
  try { r = await allow(root, 'white', 'text on dark surfaces', { yes: true }) } finally { fs.openSync = origOpen }
  expect(r.code === 1 && r.message.startsWith('✗ dna allow: "white" was added to rules["color-family-allowlist"].allowedFamilies in ds-lint.config.json and .dna/identity.yaml was written, but the decision could not be recorded')
    && r.message.includes('Or run the same `dna allow` again once the ledger can be written: it finds the adoption with no decision and records it.'),
    '[ledger-fails] the failure says what was written, and that the re-run records the decision (it is true for a family now)', () => r.message)
  const again = await allow(root, 'white', 'other words', { yes: true })
  const l = ledgerLines(root).filter((d) => d.rule === 'families.allowed.white')
  expect(again.code === 0 && l.length === 1 && l[0].reason === 'text on dark surfaces', '[ledger-fails] the re-run records it, with the reason written on the identity line', () => again.message + J(l))
}

// ── [human-note] a hand-written note on the family line ────────────────────────────────
{
  const root = await project('human-note')
  const id = read(root, '.dna/identity.yaml')
  fs.writeFileSync(path.join(root, '.dna/identity.yaml'), id.replace(/^( {4}- white {3}# )(seen 1× in usage — REVIEW: keep or drop)$/m, '$1used on the hero · $2'))
  expect(/# used on the hero · seen 1× in usage — REVIEW: keep or drop$/.test(famLine(root, 'white')), '[human-note] fixture: a human note before the generated one', () => famLine(root, 'white'))
  const r = await allow(root, 'white', 'x', { yes: true })
  expect(r.code === 0 && famLine(root, 'white') === '    - white   # used on the hero · dna allow: "x"', '[human-note] the human note is kept; REVIEW gives way to the reason', () => famLine(root, 'white'))
  const before = read(root, '.dna/identity.yaml')
  await forceStart(root)
  expect(bodyOf(read(root, '.dna/identity.yaml')) === bodyOf(before), '[human-note] `dna start --force` keeps both', () => famLine(root, 'white'))
}

// ── [dup-keys] a config that writes a key twice ────────────────────────────────────────
{
  // JSON reads the LAST of two keys: dna reads, and edits, that one; the first is left as written
  const DUP = '{\n  "includePaths": ["ui"],\n  "rules": {\n    "color-family-allowlist": {\n      "severity": "error",\n      "allowedFamilies": ["slate"],\n      "allowedFamilies": []\n    }\n  }\n}\n'
  const root = await project('dup-keys', DUP)
  const r = await allow(root, 'white', 'x', { yes: true })
  const text = read(root, 'ds-lint.config.json')
  expect(r.code === 0 && text === DUP.replace('"allowedFamilies": []', '"allowedFamilies": ["white"]') && J(JSON.parse(text).rules['color-family-allowlist'].allowedFamilies) === J(['white']),
    '[dup-keys] the family is added to the list JSON reads (the last), the first left as written', () => `${r.message}\n${text}`)
  const s = await allow(root, 'slate', 'y', { yes: true })
  expect(s.status === 'pass' && J(JSON.parse(read(root, 'ds-lint.config.json')).rules['color-family-allowlist'].allowedFamilies) === J(['white', 'slate']), '[dup-keys] a family only the first, unread list names is not "already allowed": it is added', () => s.message)
  const DUP2 = DUP.replace('"allowedFamilies": ["slate"],\n      "allowedFamilies": []', '"allowedFamilies": [],\n      "allowedFamilies": ["slate"]')
  const root2 = await project('dup-keys-last', DUP2)
  const a = await allow(root2, 'slate', 'z', { yes: true })
  expect(read(root2, 'ds-lint.config.json') === DUP2 && /is already allowed/.test(a.message), '[dup-keys] a family the read (last) list names is already allowed; the config is untouched', () => a.message)
}

// ── [pty] a real terminal ──────────────────────────────────────────────────────────────
{
  // as test/start-consent.test.mjs [G]: macOS / BSD `script -q /dev/null cmd…`, util-linux
  // `script -q -e -c "cmd…" /dev/null`, the keyboard fed through `cat` (a real pipe)
  const { spawn } = await import('node:child_process')
  const which = spawnSync('sh', ['-c', 'command -v script'], { encoding: 'utf8' })
  const q = (s) => `'${s.replace(/'/g, `'\\''`)}'`
  const bsd = process.platform === 'darwin' || process.platform.endsWith('bsd')
  const inTerminal = (inner) => { const cmd = `${inner}; echo __DNA_DONE__`; return bsd ? `cat | script -q /dev/null sh -c ${q(cmd)}` : `cat | script -q -e -c ${q(cmd)} /dev/null` }
  const pty = (d, inner, keys) => new Promise((resolve) => {
    const c = spawn('sh', ['-c', inTerminal(inner)], { cwd: d, stdio: ['pipe', 'pipe', 'pipe'], detached: true })
    let out = '', sent = 0, timedOut = false, ended = false
    const end = () => { if (!ended) { ended = true; c.stdin.end() } }
    c.stdout.on('data', (b) => {
      out += b
      const asked = (out.match(/\[y\/N\]/g) || []).length
      while (sent < asked) c.stdin.write(sent < keys.length ? keys[sent++] : (sent++, '\u0003'))
      if (out.includes('__DNA_DONE__')) end()
    })
    c.stderr.on('data', (b) => (out += b))
    const t = setTimeout(() => { timedOut = true; try { process.kill(-c.pid, 'SIGKILL') } catch { c.kill('SIGKILL') } }, 60_000)
    c.on('close', () => { clearTimeout(t); resolve({ out: out.replace(/\x1b\[[0-9;]*[A-Za-z]/g, ''), timedOut }) })
  })
  const dnaCmd = (...args) => [process.execPath, BIN, ...args].map(q).join(' ')
  if (process.platform === 'win32' || which.status !== 0) console.log(`  • NOT EXERCISED: [pty] a real terminal (${process.platform === 'win32' ? 'win32' : 'no `script` on this system'})`)
  else {
    const no = await project('pty-no')
    const st = stamp(no, FILES)
    const n = await pty(no, dnaCmd('allow', 'family', 'white', '--why', 'x'), ['n\r'])
    if (/tcgetattr|not supported|usage: script/i.test(n.out) && !/\[y\/N\]/.test(n.out)) console.log(`  • NOT EXERCISED: [pty] (\`script\` would not start here: ${J(n.out.trim().split('\n')[0])})`)
    else {
      expect(!n.timedOut && (n.out.match(/\[y\/N\]/g) || []).length === 1 && n.out.includes('Add "white" to rules["color-family-allowlist"].allowedFamilies in ds-lint.config.json? [y/N]') && n.out.includes('+       "allowedFamilies": ["white"]'),
        '[pty] in a terminal: the change is shown, then one question, default No', () => n.out.slice(-1200))
      expect(stamp(no, FILES) === st && /not changed — ds-lint\.config\.json \(you answered no\)/.test(n.out), '[pty] "n": nothing written, and said', () => n.out.slice(-600))
      const yes = await project('pty-yes')
      const y = await pty(yes, dnaCmd('allow', 'family', 'white', '--why', 'text on dark surfaces'), ['y\r'])
      expect(!y.timedOut && /✓ allowed — colour family "white"/.test(y.out) && /"allowedFamilies": \["white"\]/.test(read(yes, 'ds-lint.config.json')) && famLine(yes, 'white') === '    - white   # dna allow: "text on dark surfaces"' && ledgerLines(yes).some((d) => d.rule === 'families.allowed.white'),
        '[pty] "y": the config, the identity line and the ledger are written', () => y.out.slice(-800))
    }
  }
}

// ── [help] ─────────────────────────────────────────────────────────────────────────────
{
  const h = cli(os.tmpdir(), ['allow', '--help'])
  expect(h.code === 0 && h.out.includes('dna allow family <name> --why "<reason>" [--yes]') && h.out.includes('rules["color-family-allowlist"].allowedFamilies'), '[help] `dna allow --help` documents the family axis', () => h.out)
}

for (const d of scratch) fs.rmSync(d, { recursive: true, force: true })
console.log(failures ? `\n✗ allow-family: ${failures} failure(s).` : '\n✓ allow-family: all checks passed')
process.exit(failures ? 1 : 0)
