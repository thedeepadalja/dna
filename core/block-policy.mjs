/**
 * Issue #658 (ADR-0006 "Block policy (0.2.40)") — learned engine only: which findings block.
 *
 * 1. Narrow block policy. An `off-system-near-miss` finding stays an error only when dna is
 *    confident it is drift:
 *      - a Tailwind arbitrary-value class, on any axis (`p-[13px]`, `text-[#3b82f5]`,
 *        `rounded-[7px]`, `text-[15px]`, `font-[…]`), or
 *      - a `font-size` declaration in a stylesheet.
 *    Every other near miss (a style object's `padding: 13`, a stylesheet's `margin: 13px`, a
 *    `color: #3b82f5` declaration, a framework colour class) is a warning, with its reason on the
 *    line. Config: `"rules": { "off-system-near-miss": { "block": "confident" | "all" | "none" } }`,
 *    default "confident"; "all" is the behaviour before 0.2.40 (rule 2 below is off too), "none" makes every near miss a
 *    warning. A value that is not one of the three is named once and the default is used.
 *    The judge (core/judge.mjs) marks the finding (`BLOCK_POLICY`); core/lint.mjs turns a marked
 *    error into a warning (`blockPolicy: "not-confident"` in `--json`).
 * 2. Present at the base. In a diff, hook or `--base` run (core/count-rose.mjs counts the base of
 *    each changed file from git blobs), a finding that would still block whose key (rule and
 *    normalised value; the property is not part of it) is already among the file's findings at the base is a warning: "already in
 *    this file before the change" (`blockPolicy: "present-at-base"`). The base counts are the
 *    base blob's only, so the change's own additions never count, and a new file has no base.
 *
 * 3. Issue #643 (ADR-0006 §2) — used often. A confident near miss with a declared value within the
 *    near-miss distance (#702: whether or not it is the closest target; when a convention is
 *    nearer, the "did you mean" still names the convention) that the RECORDED usage (`.dna/usage.json`) shows at least 7 times in at least 3 files
 *    (core/learn-tiers.mjs `FREQUENT_NEAR_MISS`) is a house value next to a declared one: a warning
 *    that names the counts and the declared value ("used 46× in 17 files; near the declared 12px —
 *    consider the token", `blockPolicy: "frequent"`). It is still a near miss, never legal and never
 *    a target; "all" blocks it again. The counts are the recorded ones, never the run's own, so a
 *    change cannot make its own value frequent (core/judge.mjs marks the finding, `FREQUENT_USE`).
 *
 * Pure: no file read, no git; the one regular expression is the stylesheet readers' own (anchored).
 */
import { STYLESHEET_RE } from './style-syntax.mjs'
import { FREQUENT_NEAR_MISS } from './learn-tiers.mjs'

/** On a finding the learned judge raised: the block policy that keeps it from blocking (a string). */
export const BLOCK_POLICY = Symbol('blockPolicy')

export const BLOCK_VALUES = Object.freeze(['confident', 'all', 'none'])
export const BLOCK_DEFAULT = 'confident'
export const NOT_CONFIDENT = 'not-confident'
export const PRESENT_AT_BASE = 'present-at-base'
export const FREQUENT = 'frequent'
/** #643 — on a near miss the learned judge raised: `{ uses, files, near }`, the recorded counts of a
 *  value used often next to the declared value `near` (core/judge.mjs `frequentUse`). */
export const FREQUENT_USE = Symbol('frequentUse')

const NEAR_MISS = 'off-system-near-miss'

const shown = (v) => { try { const s = JSON.stringify(v); return s === undefined ? String(v) : s.length > 60 ? `${s.slice(0, 60)}…` : s } catch { return String(v) } }

/** The rule table's `off-system-near-miss.block` → `{ block, problem? }`: the value, or the default
 *  with a sentence naming the value that is not one of `BLOCK_VALUES`. */
export function readBlockPolicy(rules) {
  const entry = rules?.[NEAR_MISS]
  if (entry === null || typeof entry !== 'object' || Array.isArray(entry) || !Object.hasOwn(entry, 'block')) return { block: BLOCK_DEFAULT }
  const v = entry.block
  if (typeof v === 'string' && BLOCK_VALUES.includes(v)) return { block: v }
  return { block: BLOCK_DEFAULT, problem: `config "rules"."${NEAR_MISS}"."block" is ${shown(v)}, not one of ${BLOCK_VALUES.map((b) => `"${b}"`).join(', ')} — "${BLOCK_DEFAULT}" is used` }
}

/** Whether a near miss on bound fact `d` (with its reader fact `fact`, core/fact.mjs `FACT`) is a
 *  confident block: a Tailwind arbitrary-value class, or a `font-size` declaration in a stylesheet. */
export function confidentNearMiss(d, fact) {
  if (!d || !fact) return false
  if (fact.source === 'class') {
    // core/dialect-tailwind.mjs: an arbitrary value is a literal (`isLiteral`) that is not a
    // framework colour family (`bg-red-500`, also a literal); a font family class is only read in
    // its arbitrary form (`font-[…]`)
    if (d.kind === 'fontFamily') return true
    return d.isLiteral === true && !d.family
  }
  if (fact.source === 'css') return d.kind === 'fontSize' && String(fact.prop).toLowerCase() === 'font-size' && typeof d.file === 'string' && STYLESHEET_RE.test(d.file)
  return false
}

/** The policy's verdict on a near miss: `NOT_CONFIDENT` when it is not a confident block, `FREQUENT`
 *  when it is one the recorded usage shows often (`frequent`, #643), else null (it blocks). */
export function nearMissPolicy(d, fact, block, frequent = null) {
  if (block === 'all') return null
  if (block === 'none') return NOT_CONFIDENT
  if (!confidentNearMiss(d, fact)) return NOT_CONFIDENT
  return frequent ? FREQUENT : null
}

/** A finding key (core/count-rose.mjs `findingKey`: rule, kind, prop, normalised value) without its
 *  property: the rule, the axis and the value, which is what "the same value" means here (a base
 *  `p-[13px]` holds the value of a new `m-[13px]`). */
export function valueKeyOf(key) {
  const parts = String(key).split('\u0000')
  return parts.length < 4 ? null : [parts[0], parts[1], parts.slice(3).join('\u0000')].join('\u0000')
}

/** The value keys (`valueKeyOf`) of a file's finding counts (`Map<key, count>`) with a count above 0. */
export function valueKeys(counts) {
  const out = new Set()
  for (const [k, n] of counts ?? []) if (n > 0) { const v = valueKeyOf(k); if (v != null) out.add(v) }
  return out
}

/** The note on a finding's printed line (`frequent`: the finding's `FREQUENT_USE`, for `FREQUENT`). */
export function blockNote(why, block, frequent = null) {
  if (why === PRESENT_AT_BASE) return 'warning: already in this file before the change'
  if (why === FREQUENT && frequent) return `warning: used ${frequent.uses}× in ${frequent.files} files; near the declared ${frequent.near} — consider the token`
  return block === 'none' ? 'warning: near misses do not block ("block": "none")' : 'warning: not a confident block'
}

/** The ℹ line: how many findings the policy kept from blocking, and why. */
export function blockPolicyLine({ block, notConfident, presentAtBase, frequent }) {
  const parts = []
  if (notConfident) parts.push(`${notConfident} near miss(es) at warn, ${block === 'none' ? 'near misses do not block ("block": "none")' : 'not a confident block (only an arbitrary class or a stylesheet font-size blocks; "off-system-near-miss": { "block": "all" } blocks every near miss)'}`)
  if (frequent) parts.push(`${frequent} near miss(es) at warn, used often (at least ${FREQUENT_NEAR_MISS.uses} uses in ${FREQUENT_NEAR_MISS.files} files in the recorded .dna/usage.json) next to a declared value: a house value, not a confident block (#643)`)
  if (presentAtBase) parts.push(`${presentAtBase} finding(s) at warn, already in their file before the change`)
  return `block policy (#658): ${parts.join('; ')}`
}
