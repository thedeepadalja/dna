/**
 * Decisions that drifted (#361) — `dna doctor`'s `decisions` line and `dna_doctor`'s
 * `decisions` field. A decision is written in one of three places: a config allow (the
 * `ghost-tokens` rule's `allow`, the `color-family-allowlist` rule's `allowedFamilies`), an
 * inline `ds-lint-ignore` comment, or a line of the decision ledger (`decisions.jsonl`, which
 * `dna check` appends to). They drift apart, and nothing else says so:
 *
 *   stale allow        a `ghost-tokens` allow for a token that is used now: it protects nothing,
 *                      and would hide the token going unused again. "Used" is the rule's own
 *                      evidence (`ghostAliasConsumption`, `ghostUsageFiles`, core/lint.mjs). A token
 *                      that appears only in classes with a size-like Tailwind 4 theme stem (`bg-lg` for
 *                      `--color-lg`) is not judged: `dna check` asks Tailwind whether it makes them
 *                      from the colour, doctor does not, so the allow is named in `notChecked`
 *                      (`allowsNotDecided`) — neither stale nor unrecorded (#480 review).
 *   inert allow        a `ghost-tokens` allow the rule never consults: the theme config
 *                      references the token (`colors: { x: 'hsl(var(--x))' }` counts as use,
 *                      #153, so the token is never a ghost while it does), or no custom property
 *                      of that name is declared — keys are bare names, `"x"` for `--x`.
 *   unrecorded allow   an allow that applies with no decision in the ledger: a `ghost-tokens`
 *                      allow `dna check --audit` has not recorded yet (it records one only when
 *                      it suppresses a finding), or a family `allowedFamilies` lists with no
 *                      `dna allow family` decision (`dna allow family <name> --why` records it).
 *   idle ignore        a `ds-lint-ignore` comment that suppresses nothing — no finding `dna
 *                      check` raises, and no usage of a value `dna start` recorded from usage
 *                      (where a reasoned ignore is the decision, core/backlog.mjs).
 *   no reason          an ignore (or a `ghost-tokens` allow) with no reason that still applies:
 *                      it suppresses in 0.2.x, decides nothing, and from 0.3.0 an ignore with no
 *                      reason will not suppress (ADR-0005).
 *   orphaned entry     a ledger `ignore` line whose comment is gone: its file no longer exists,
 *                      is no longer scanned, or holds no ignore for that rule with that reason.
 *
 * Which ignore suppresses which finding is asked of the checker's own pieces
 * (`makeIgnoreAccount`, core/lint.mjs), never a second reading of comments. Read-only: the
 * ledger is append-only and human-owned, and nothing here writes anything.
 *
 * Cost: one walk, shared with the unreviewed-values backlog (`walkDecisions` feeds it). A file
 * is read once; it is resolved only when the backlog has candidates, when its text holds a
 * `ds-lint-ignore`, or when a `ghost-tokens` allow needs the usage evidence — so a project with
 * none of these resolves nothing it did not resolve before.
 */
import { escapeName, readProjectText } from './safe-read.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { makeIgnoreAccount, prepareRuleConfig, ghostAliasConsumption, ghostUsageFiles, noteTokenUsage, ghostConfigRefs, readJsonlTolerant, resolveLedgerPath, ledgerLabel, parseIgnore, IGNORE_WHERE, IGNORE_KEYWORD, UNREASONED_FUTURE, DEFAULT_CONFIG, defaultRulesFor } from './lint.mjs'
import { currentEngine } from './engine.mjs' // #540
import { oldLedgerOf } from './old-ledger.mjs' // #723
import { readClosedAxes } from './closed-axes.mjs' // #721
import { jsonForDisplay } from './identity.mjs' // #704: an ignore's reason as JSON, its format (bidi) characters escaped too
import { OLD_RULE_AXES, NEAR_MISS, UNUSUAL } from './judge.mjs' // #558
import { resolverFor } from './resolvers.mjs'
import { scanFiles, scanScope } from './scope.mjs'
import { configuredFamilies, familyKeep } from './backlog.mjs'
import { fontStackProps, fontPropItem } from './fonts.mjs'

const STYLESHEET_EXT = /\.(css|scss|less|pcss)$/
const GHOST = 'ghost-tokens'
const FAMILY_RULE = 'color-family-allowlist'
// #448 — a directory, symbolic links followed (a link to one is listed by the scan as a file)
const isDirectory = (p) => { try { return fs.statSync(p).isDirectory() } catch { return false } }
export const DRIFT_KINDS = ['stale-allow', 'inert-allow', 'unrecorded-allow', 'old-ledger-allow', 'idle-ignore', 'alias-ignore', 'unreasoned-ignore', 'unreasoned-allow', 'orphaned-ignore']

/** The `ghost-tokens` allow entries as the rule reads them (core/lint.mjs): a list's members
 *  (no reason), or an object's own keys with their values. `[]` while the rule is off — its
 *  allow does nothing then, and the rules line says the rule is off. */
export function ghostAllows(cfg) {
  if ((cfg.rules?.[GHOST]?.severity ?? 'off') === 'off' || (currentEngine(cfg) === 'learned' && !readClosedAxes(cfg).ghostTokens)) return [] // #540: no ghost-tokens on the learned engine — #721: unless the config turns it on
  const allow = cfg.rules[GHOST]?.allow
  if (Array.isArray(allow)) return allow.filter((k) => typeof k === 'string').map((key) => ({ key, reason: null }))
  if (allow === null || typeof allow !== 'object') return []
  return Object.keys(allow).map((key) => ({ key, reason: allow[key] ?? null }))
}

/**
 * The one walk over the scanned files for `dna doctor`: feeds `backlog` (core/backlog.mjs:
 * the files `dna check` scans, in path order, through the same resolvers) and collects what the decisions check needs. → `walk.drift()` the drift (below).
 * `contexts` are the backlog's `{ cfg, model }` pairs (`backlog.contexts`).
 */
export function walkDecisions(root, cfg, model, backlog) {
  const allows = ghostAllows(cfg)
  const scope = scanScope(cfg, root)
  const lintFiles = new Set(scanFiles(root, cfg))
  const usageFiles = allows.length ? new Set(ghostUsageFiles(root, scope)) : new Set()
  // what `dna check` checks with first, then the backlog's "as without the observations"
  const contexts = [{ cfg: prepareRuleConfig({ ...cfg }), model }, ...backlog.contexts.slice(1)]
  const account = makeIgnoreAccount(contexts)
  const aliasSkips = []
  const used = allows.length ? ghostAliasConsumption(root, cfg, (file, reason) => aliasSkips.push({ file, reason })) : new Map()
  // #480 review — the tokens that appear only in classes with a size-like theme stem (`bg-lg` for
  // --color-lg): whether Tailwind makes such a class from the colour is asked by `dna check`, not here
  const stemNotAsked = new Map()
  const notRead = [] // scanned files whose ignores could not be checked
  const usageNotRead = []
  const skipped = [] // scanned files not resolved here — read again only for the font stacks
  const fontItems = []
  const markerFiles = new Set()
  const linted = (f) => lintFiles.has(f) && !(model.tokenSourceFiles.has(f) && !STYLESHEET_EXT.test(f))
  for (const f of [...new Set([...lintFiles, ...usageFiles])].sort()) {
    const r = resolverFor(f, cfg)
    if (!r) {
      // #361 review — a scanned file no resolver reads (`.vue`, `.tsx` without TypeScript):
      // `dna check` does not examine it, so an ignore in it is not checked either — said
      // #448 — a symbolic link to a directory (`ui/shared → ../shared`) is listed by the scan as
      // a file and not followed; `dna check` names it as a file no resolver reads. It holds no
      // text, so no ignore: it is left out here rather than named as a file that could not be read.
      if (linted(f) && !isDirectory(path.join(root, f))) { try { if (readProjectText(path.join(root, f)).includes('ds-lint-ignore')) notRead.push(f) } catch { notRead.push(f) } }
      continue
    }
    const inLint = linted(f)
    const forUsage = usageFiles.has(f)
    let src
    try { src = readProjectText(path.join(root, f)) } catch {
      if (inLint) notRead.push(f)
      if (forUsage) usageNotRead.push(f)
      continue
    }
    const hasIgnore = inLint && src.includes('ds-lint-ignore')
    if (!(inLint && backlog.candidates) && !hasIgnore && !forUsage) { if (inLint) skipped.push(f); continue }
    let items
    try { items = r.resolve(f, src, model) } catch {
      if (hasIgnore) notRead.push(f)
      if (forUsage) usageNotRead.push(f)
      continue
    }
    if (inLint) {
      backlog.add(f, src, items)
      if (hasIgnore) { account.add(f, src, items); markerFiles.add(f) }
      for (const it of items) if (it.kind === 'fontFamily') fontItems.push(it)
    }
    if (forUsage) noteTokenUsage(used, f, items, null, stemNotAsked)
  }
  return { drift: () => drift({ root, cfg, model, allows, used, stemNotAsked, aliasSkips, usageNotRead, account, notRead, lintFiles: new Set([...lintFiles].filter(linted)), markerFiles, fontItems, skipped }) }
}

// The font-stack declarations `dna check` judges at the end of its scan (core/lint.mjs): only
// when one sits in a file with an ignore. Their families need every font usage of the scan, so
// the files the walk did not resolve are resolved now — in that case only.
function feedFontStacks({ root, cfg, model, account, markerFiles, fontItems, skipped }) {
  if (!model.readFonts || ![...model.fontProps.values()].some((def) => markerFiles.has(def.file))) return
  for (const f of skipped) {
    try { for (const it of resolverFor(f, cfg).resolve(f, readProjectText(path.join(root, f)), model)) if (it.kind === 'fontFamily') fontItems.push(it) } catch { /* `dna check` names it */ }
  }
  const byFile = new Map()
  for (const [name, family] of fontStackProps(fontItems, model.themeFontStacks, model.fontProps).families) {
    const def = model.fontProps.get(name)
    byFile.set(def.file, [...(byFile.get(def.file) ?? []), fontPropItem(name, family, def)])
  }
  for (const [file, items] of byFile) account.add(file, null, items)
}

const keyOf = (d) => [d.type, d.rule, d.scope, d.reason].join('|')
// #361 review — a ledger reason as today's parser reads the comment (#359): every dna before
// it stored a CRLF block comment's reason with its ` */`, and a CRLF `ds-lint-ignore-line`
// reason with the code after the comment. Compared that way, an old line is not "gone".
const asRead = (r) => (r == null ? null : String(r).replace(/\*\/[\s\S]*$/, '').trim() || null)
const rulesText = (rules) => (rules === 'ALL' ? 'all rules' : rules.join(', '))
const usedText = (u) => (u.by ? `consumed by ${u.by} in ${u.file}${u.line ? `:${u.line}` : ''}` : `${u.file}${u.line ? `:${u.line}` : ''}`)
const commentText = (c) => `${IGNORE_KEYWORD[c.via]} ${c.rules === 'ALL' ? '' : `${c.rules.join(' ')} `}${c.reason ? `— ${jsonForDisplay(c.reason)}` : '(no reason)'}`.replace(/ {2,}/g, ' ')

function drift(w) {
  const { root, cfg, model, allows, used, account } = w
  const allowsNotDecided = [] // #480 review — allows doctor cannot judge without Tailwind's answer
  feedFontStacks(w)
  const items = []
  const configLabel = cfg.configFile?.path ?? 'ds-lint.config.json'
  const ledgerPath = resolveLedgerPath(root, cfg.decisionsFile || `${cfg.ledgerDir || '.dna'}/decisions.jsonl`)
  const ledgerShown = (() => { const l = ledgerLabel(root, cfg, ledgerPath); return path.isAbsolute(l) ? l : l.split(path.sep).join('/') })()
  let ledger = { entries: [], malformed: [], lines: [] }, ledgerError = null
  try { ledger = readJsonlTolerant(ledgerPath, { withLines: true }) } catch (e) { ledgerError = e.message }
  const ledgerKeys = new Set(ledger.entries.map(keyOf))
  // #723 — the ledger a config's ignored `ledgerDir` / `decisionsFile` still names (read under #685's
  // rules, core/old-ledger.mjs): an allow whose decision is there is explained, not "no ledger decision"
  let old = null
  try { old = oldLedgerOf(root, cfg) } catch { /* named by the ledger-paths line */ }
  const oldEntries = old && !old.problem ? old.entries : []
  const inOld = (pred) => oldEntries.some(pred)
  const oldAllow = (o) => ({ kind: 'old-ledger-allow', oldLedger: old.file,
    what: `its decision is in ${old.file}, the ledger "${old.key}" in ${configLabel} named — dna no longer reads a ledger there (it reads ${ledgerShown}), so the decision is not seen`,
    brief: `decided in ${old.file}, which dna no longer reads — \`dna ledger copy\` copies it into ${ledgerShown}`,
    fix: '`dna ledger copy`', ...o })

  // ── ghost-tokens allows ──
  const configRefs = allows.length ? ghostConfigRefs(root, cfg) : new Map()
  for (const { key, reason } of allows) {
    const token = `--${key}`
    const where = `${configLabel} rules["${GHOST}"].allow ${JSON.stringify(key)}`
    const base = { rule: GHOST, key, token, reason, where }
    if (!model.varDefs.has(key)) {
      const bare = key.startsWith('--') && model.varDefs.has(key.slice(2)) ? key.slice(2) : null
      items.push({ kind: 'inert-allow', why: 'not-declared', ...base, ...(bare ? { bareName: bare } : {}),
        what: bare ? `keys are bare token names, so this one matches no token (--${bare} is written ${JSON.stringify(bare)})` : `no token source declares ${token}, so the allow never applies`,
        brief: bare ? `matches no token: keys are bare names — write ${JSON.stringify(bare)}` : `no token source declares ${token}`,
        fix: bare ? `write the key as ${JSON.stringify(bare)}` : 'remove it from the allow (or fix its name: keys are bare names, "x" for --x)' })
    } else if (used.has(key)) {
      const u = used.get(key)
      items.push({ kind: 'stale-allow', ...base, usedAt: u,
        what: `${token} is used now (${usedText(u)}), so the allow protects nothing and would hide ${token} going unused again`,
        brief: u.by ? `${token} is ${usedText(u)}` : `${token} is used at ${usedText(u)}`,
        fix: 'remove it from the allow' })
    } else if (configRefs.has(key)) {
      items.push({ kind: 'inert-allow', why: 'theme-config', ...base, referencedBy: configRefs.get(key),
        what: `${configRefs.get(key)} references ${token}, which ghost-tokens counts as use, so it never reads this allow`,
        brief: `${configRefs.get(key)} references ${token}, which counts as use`,
        fix: 'remove it from the allow' })
    } else if (w.stemNotAsked?.has(key)) {
      // #480 review — `dna check --audit` asks Tailwind whether `bg-lg` is made from --color-lg; if it
      // is, the token is used and the allow never applies. Doctor does not ask: neither stale nor
      // unrecorded, it is named as not decided here
      const classes = [...w.stemNotAsked.get(key).keys()]
      const stem = w.stemNotAsked.get(key).get(classes[0]).stem
      allowsNotDecided.push({ key, token, where, classes, stem })
    } else if (!reason) {
      items.push({ kind: 'unreasoned-allow', ...base, what: `${token} is kept unused with no reason`, brief: `${token} is kept unused with no reason`, fix: `give it one: "allow": { ${JSON.stringify(key)}: "<why it is kept>" }` })
    } else if (!ledgerError && !ledgerKeys.has(keyOf({ type: 'allow', rule: GHOST, scope: token, reason }))) {
      if (inOld((d) => keyOf(d) === keyOf({ type: 'allow', rule: GHOST, scope: token, reason }))) { items.push(oldAllow({ ...base })); continue }
      items.push({ kind: 'unrecorded-allow', ...base, what: `it applies (${token} is unused), but ${ledgerShown} holds no decision for it with this reason`, brief: `${token} is unused — \`dna check --audit\` records the allow`, fix: '`dna check --audit` records it' })
    }
  }

  // ── allowedFamilies with no decision ──
  const familiesOn = (cfg.rules?.[FAMILY_RULE]?.severity ?? 'off') !== 'off'
  const families = familiesOn && Array.isArray(configuredFamilies(cfg)) ? [...new Set(configuredFamilies(cfg).filter((f) => typeof f === 'string'))] : []
  if (!ledgerError) {
    for (const family of families) {
      const rule = `families.allowed.${family}`
      if (ledger.entries.some((d) => d.type === 'allow' && d.rule === rule)) continue
      if (inOld((d) => d.type === 'allow' && d.rule === rule)) { items.push(oldAllow({ rule: FAMILY_RULE, family, where: `${configLabel} rules["${FAMILY_RULE}"].allowedFamilies ${JSON.stringify(family)}` })); continue }
      items.push({ kind: 'unrecorded-allow', rule: FAMILY_RULE, family, where: `${configLabel} rules["${FAMILY_RULE}"].allowedFamilies ${JSON.stringify(family)}`,
        what: `listed with no decision in ${ledgerShown}, so nothing records why`, brief: `\`${familyKeep(family)}\` records why`, fix: `${familyKeep(family)} records it` })
    }
  }

  // ── ignore comments ──
  for (const c of account.result()) {
    const where = IGNORE_WHERE(c)
    const base = { file: c.file, line: c.line, ...(c.end ? { end: c.end } : {}), via: c.via, rules: c.rules, reason: c.reason, where, comment: commentText(c) }
    if (!c.suppressed && !c.decides) {
      // #540 — a rule of either engine is a rule; one the engine in use does not run is said so
      const table = defaultRulesFor(currentEngine(cfg))
      const known = (r) => Object.hasOwn(DEFAULT_CONFIG.rules, r) || Object.hasOwn(table, r)
      const unknown = c.rules === 'ALL' ? [] : c.rules.filter((r) => !known(r) && r !== 'ds-lint-ignore-syntax')
      const notRun = c.rules === 'ALL' ? [] : c.rules.filter((r) => known(r) && !Object.hasOwn(table, r))
      const off = c.rules === 'ALL' ? [] : c.rules.filter((r) => Object.hasOwn(table, r) && (cfg.rules?.[r]?.severity ?? 'off') === 'off')
      const why = unknown.length ? ` (${unknown.join(', ')}: no such rule)` : notRun.length ? ` (${notRun.join(', ')}: not run by the ${currentEngine(cfg)} engine${currentEngine(cfg) === 'learned' && notRun.some((r) => Object.hasOwn(OLD_RULE_AXES, r)) ? '; honoured as an alias of the verdict rules on its axis, but none is raised there' : ''})` : off.length ? ` (${off.join(', ')} ${off.length === 1 ? 'is' : 'are'} off)` : ''
      items.push({ kind: 'idle-ignore', ...base, ...(unknown.length ? { unknownRules: unknown } : {}),
        what: `suppresses nothing — no finding of ${rulesText(c.rules)} ${c.via === 'block' ? 'inside the block' : c.via === 'next-line' ? 'on the line below' : 'on its line'}${why}`,
        brief: `${commentText(c)}${why}`,
        fix: 'remove the comment' })
    } else if (!c.reason) {
      items.push({ kind: 'unreasoned-ignore', ...base, suppressed: c.suppressed, decides: c.decides,
        what: c.suppressed ? `has no reason — it still suppresses ${c.suppressed} finding${c.suppressed === 1 ? '' : 's'}; ${UNREASONED_FUTURE}` : 'has no reason — it covers a value `dna start` recorded from usage, which an ignore decides only with a reason',
        brief: `${commentText(c)} — ${c.suppressed ? `suppresses ${c.suppressed} finding${c.suppressed === 1 ? '' : 's'}` : 'covers a value recorded from usage, and decides it only with a reason'}`,
        fix: `write the reason after the rule (\`${IGNORE_KEYWORD[c.via]} <rule> — <reason>\`)` })
    }
    // Review of #558 — an ignore that still applies on the learned engine only through an old value
    // rule's name (an alias of the verdict rules on its axis, core/judge.mjs `OLD_RULE_AXES`) is listed
    // too, as before #558 (when it suppressed nothing): the name is of a rule the engine does not run
    const olds = c.rules === 'ALL' ? [] : c.rules.filter((r) => Object.hasOwn(OLD_RULE_AXES, r))
    if ((c.suppressed || c.decides) && olds.length && currentEngine(cfg) === 'learned') {
      const axes = [...new Set(olds.flatMap((r) => OLD_RULE_AXES[r]))].join(', ')
      items.push({ kind: 'alias-ignore', ...base, oldRules: olds, suppressed: c.suppressed, decides: c.decides,
        what: `names ${olds.join(', ')}, which the learned engine does not run — honoured as an alias of ${NEAR_MISS} / ${UNUSUAL} on ${axes}`,
        brief: `${commentText(c)} — ${olds.join(', ')}: an alias of ${NEAR_MISS} / ${UNUSUAL} on ${axes}`,
        fix: `write ${NEAR_MISS} / ${UNUSUAL} in place of ${olds.join(', ')}` })
    }
  }

  // ── ledger ignore entries whose comment is gone ──
  const texts = new Map()
  const unreadLedgerFiles = new Set()
  const seen = new Set()
  ledger.entries.forEach((d, i) => {
    if (d.type !== 'ignore' || typeof d.scope !== 'string') return
    const k = keyOf(d)
    if (seen.has(k)) return
    seen.add(k)
    const file = d.scope
    const base = { ledgerLine: ledger.lines[i], rule: d.rule ?? null, file, value: d.value ?? null, reason: d.reason ?? null, where: `${ledgerShown}:${ledger.lines[i]}` }
    const said = `ignore ${d.rule ?? '(no rule)'} in ${file}${d.reason ? ` — ${JSON.stringify(d.reason)}` : ' (no reason)'}`
    const prune = 'the ledger is append-only and dna never edits it: if the decision is gone on purpose, nothing is needed (delete the line by hand if you prune the ledger); if the comment was lost by mistake, put it back'
    if (!fs.existsSync(path.join(root, file))) { items.push({ kind: 'orphaned-ignore', why: 'file-gone', ...base, what: `${said}: ${file} no longer exists`, brief: `${said} — the file no longer exists`, fix: prune }); return }
    if (!w.lintFiles.has(file)) { items.push({ kind: 'orphaned-ignore', why: 'not-scanned', ...base, what: `${said}: ${file} is not among the files \`dna check\` scans, so no ignore there suppresses anything`, brief: `${said} — \`dna check\` no longer scans the file`, fix: `${prune}; or put ${file} back in includePaths` }); return }
    if (!texts.has(file)) { try { texts.set(file, readProjectText(path.join(root, file)).split('\n')) } catch { texts.set(file, null) } }
    const lines = texts.get(file)
    if (!lines) { unreadLedgerFiles.add(file); return }
    const there = lines.some((text) => ['ds-lint-ignore-next-line', 'ds-lint-ignore-line', 'ds-lint-ignore-start'].some((kw) => {
      const ig = parseIgnore(text, kw)
      return ig && (ig.rules === 'ALL' || ig.rules.has(d.rule)) && (ig.reason ?? null) === asRead(d.reason)
    }))
    if (!there) items.push({ kind: 'orphaned-ignore', why: 'comment-gone', ...base, what: `${said}: ${file} holds no ignore for ${d.rule} with ${d.reason ? 'that reason' : 'no reason'} any more`, brief: `${said} — the comment is gone`, fix: prune })
  })

  items.sort((a, b) => DRIFT_KINDS.indexOf(a.kind) - DRIFT_KINDS.indexOf(b.kind))
  const counts = {}
  for (const it of items) counts[it.kind] = (counts[it.kind] || 0) + 1
  // what this check could not look at: said, so a short list is never read as complete
  const notChecked = {
    ...(w.notRead.length || unreadLedgerFiles.size ? { files: [...new Set([...w.notRead, ...unreadLedgerFiles])].sort() } : {}),
    ...(w.usageNotRead.length || w.aliasSkips.length ? { usageFiles: [...new Set([...w.usageNotRead, ...w.aliasSkips.map((s) => s.file)])].sort() } : {}),
    ...(ledgerError ? { ledger: ledgerError } : {}),
    ...(allowsNotDecided.length ? { allowsNotDecided } : {}),
    ...(ledger.malformed.length ? { malformedLedgerLines: ledger.malformed.length } : {}),
  }
  return { total: items.length, counts, items, ledger: ledgerShown, notChecked }
}

const KIND_TEXT = {
  'stale-allow': ['stale allow', 'stale allows'],
  'inert-allow': ['inert allow', 'inert allows'],
  'unrecorded-allow': ['allow with no ledger decision', 'allows with no ledger decision'],
  'old-ledger-allow': ['allow decided only in the old ledger', 'allows decided only in the old ledger'],
  'idle-ignore': ['ignore that suppresses nothing', 'ignores that suppress nothing'],
  'alias-ignore': ['ignore naming an old rule', 'ignores naming an old rule'],
  'unreasoned-ignore': ['ignore with no reason', 'ignores with no reason'],
  'unreasoned-allow': ['allow with no reason', 'allows with no reason'],
  'orphaned-ignore': ['ledger entry whose ignore is gone', 'ledger entries whose ignore is gone'],
}
export const driftKindText = (kind, n) => KIND_TEXT[kind][n === 1 ? 0 : 1]

/** "5 decisions drifted (1 stale allow, …)" — the one sentence the doctor line opens with. */
export function driftSummary(d) {
  return `${d.total} decision${d.total === 1 ? '' : 's'} drifted (${DRIFT_KINDS.filter((k) => d.counts[k]).map((k) => `${d.counts[k]} ${driftKindText(k, d.counts[k])}`).join(', ')})`
}

/** What the result could not look at, as sentences. */
export function driftNotCheckedText(n) {
  const out = []
  if (n.files?.length) out.push(`${n.files.length} scanned file${n.files.length === 1 ? '' : 's'} could not be read or parsed, so the ignores in ${n.files.length === 1 ? 'it' : 'them'} were not checked (${n.files.slice(0, 8).map(escapeName).join(', ')}${n.files.length > 8 ? ', …' : ''}; \`dna check\` names why)`)
  if (n.usageFiles?.length) out.push(`${n.usageFiles.length} file${n.usageFiles.length === 1 ? '' : 's'} of the ghost-tokens usage scan could not be read or parsed, so a token used only there is not seen as used (${n.usageFiles.slice(0, 8).map(escapeName).join(', ')}${n.usageFiles.length > 8 ? ', …' : ''})`)
  for (const a of n.allowsNotDecided ?? []) {
    const shown = `${a.classes.slice(0, 3).join(', ')}${a.classes.length > 3 ? ` and ${a.classes.length - 3} more` : ''}`
    out.push(`${a.where}: ${a.token} appears only in ${shown}, whose stem ${JSON.stringify(a.stem)} other Tailwind utilities also take; dna doctor does not ask Tailwind, so it cannot tell whether this allow is stale — \`dna check --audit\` asks Tailwind and decides`)
  }
  if (n.ledger) out.push(`the decision ledger could not be read (${escapeName(n.ledger)}), so allows were not compared with it and its ignore entries were not checked`)
  if (n.malformedLedgerLines) out.push(`${n.malformedLedgerLines} ledger line${n.malformedLedgerLines === 1 ? ' is' : 's are'} not a decision dna can read and ${n.malformedLedgerLines === 1 ? 'was' : 'were'} left out (\`dna check\` names ${n.malformedLedgerLines === 1 ? 'it' : 'them'})`)
  return out
}

/** The fixes, one per kind present, in kind order. */
export function driftFixes(d) {
  const has = (k) => d.counts[k] > 0
  const fixes = []
  if (has('stale-allow') || (d.items.some((i) => i.kind === 'inert-allow' && i.why === 'theme-config'))) fixes.push('remove each stale or inert allow from "ghost-tokens"."allow" in the ds-lint config')
  if (d.items.some((i) => i.kind === 'inert-allow' && i.why === 'not-declared')) fixes.push('a ghost-tokens allow key is the bare token name ("ink" for --ink): fix it, or remove one that names no token')
  if (d.items.some((i) => i.kind === 'unrecorded-allow' && i.rule === GHOST)) fixes.push('run `dna check --audit`: it records each ghost-tokens allow that applies')
  if (d.items.some((i) => i.kind === 'unrecorded-allow' && i.rule === FAMILY_RULE)) fixes.push('record each listed family\'s reason with `dna allow family <name> --why "…"` (nothing else is written while the config already lists it)')
  if (has('old-ledger-allow')) fixes.push(`run \`dna ledger copy\`: it copies the decisions of ${d.items.find((i) => i.kind === 'old-ledger-allow').oldLedger} (the ledger the config's old ledger location names, which dna no longer reads) into ${d.ledger}`)
  if (has('idle-ignore')) fixes.push('remove each ignore that suppresses nothing')
  if (has('alias-ignore')) fixes.push(`in each ignore naming an old rule, write ${NEAR_MISS} / ${UNUSUAL} in its place: the learned engine honours the old name as an alias, but does not run that rule`)
  if (has('unreasoned-ignore')) fixes.push(`write the reason after the rule (\`ds-lint-ignore-next-line <rule> — <reason>\`): an ignore with no reason decides nothing, and ${UNREASONED_FUTURE}`)
  if (has('unreasoned-allow')) fixes.push('give each ghost-tokens allow its reason: "allow": { "<name>": "<why it is kept>" }')
  if (has('orphaned-ignore')) fixes.push('a ledger entry whose ignore is gone needs nothing from you if the decision is gone on purpose: the ledger is append-only and dna never edits it (delete the line by hand if you prune it); put the comment back if it was lost by mistake')
  return fixes
}
