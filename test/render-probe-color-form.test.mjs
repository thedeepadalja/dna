#!/usr/bin/env node
/**
 * Regression fixture — issue #156: the render probe's colour-form fallback.
 *
 * `pickColorForm` decides which CSS form actually resolves a colour token: the token's
 * own value directly (`var(--x)`, for a full colour like a hex/`rgb()`/`oklch()` token),
 * or wrapped in `hsl()` (`hsl(var(--x))`, for the shadcn-style bare channel triple
 * `H S% L%`). Before this fix, `inspect` only ever tried the `hsl()` form and treated a
 * rejection as detectable from the inline `style.color` reading back `''`. Verified in
 * real Chrome (see the Builder handoff), that premise is wrong: a declaration containing
 * `var()` is ALWAYS syntactically valid and is always echoed back by the inline style —
 * `var()`'s reference is only resolved (and can only fail) at COMPUTED-value time,
 * invisibly. So the old detection always "succeeded" with the `hsl()` form, the
 * assignment silently fell back to the inherited ink for a full-colour token, and that
 * inherited ink got recorded as "expected" — producing a false violation for every
 * element correctly rendering that token.
 *
 * The corrected decision instead asks `CSS.supports('color', <value>)` of the token's
 * OWN resolved value first (true for a full colour, false for a bare channel triple),
 * falling back to asking it of that value wrapped in `hsl(...)` (true for the channel
 * triple). `pickColorForm` is pure and DOM-agnostic (`supports` is injected), so it is
 * exercised here directly, without Chrome — mirroring the four rows the Lead observed
 * in real Chrome (`#e8c766`, `222 47% 11%`, `oklch(0.7 0.1 150)`, undeclared).
 *
 * `inspect` (which actually runs in the browser via `page.evaluate`, calling `CSS.supports`
 * for real) has no decision logic of its own beyond calling `pickColorForm` — the two are
 * stitched into one evaluated function (`inspectInPage`) rather than hand-duplicated, so
 * this test covers the decision that actually ships.
 */
import { pickColorForm } from '../render/rendered.mjs'

let failures = 0
function assert(cond, msg) {
  if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`)
}

/** A `CSS.supports`-shaped stub: true only for the exact `(prop, value)` pairs listed,
 *  mirroring the real API's exact-string matching. Records every call so tests can
 *  assert the own-value form is tried before the wrapped-hsl fallback. */
function fakeSupports(trueFor) {
  const calls = []
  const fn = (prop, value) => { calls.push([prop, value]); return trueFor.has(`${prop}|${value}`) }
  fn.calls = calls
  return fn
}

console.log('\nrender-probe-color-form — colour probe falls back to var(--x) when hsl(var(--x)) is required, and vice versa (#156)')

// ── 1. full-colour token (hex): CSS.supports('color', '#e8c766') is true → var(--x) ───
{
  const supports = fakeSupports(new Set(['color|#e8c766']))
  const form = pickColorForm('score-fair', '#e8c766', supports)
  assert(form === 'var(--score-fair)', `a hex token resolves via var() directly (got ${form})`)
  assert(supports.calls[0][1] === '#e8c766', 'the token\'s own resolved value is tried first, before any hsl() wrapping')
}

// ── 2. channel-form token: CSS.supports('color', '222 47% 11%') is false, ────────────
//      CSS.supports('color', 'hsl(222 47% 11%)') is true → hsl(var(--x))
{
  const supports = fakeSupports(new Set(['color|hsl(222 47% 11%)']))
  const form = pickColorForm('brand', '222 47% 11%', supports)
  assert(form === 'hsl(var(--brand))', `a bare channel-triple token falls back to the hsl() wrapper (got ${form})`)
  assert(supports.calls.some((c) => c[1] === '222 47% 11%'), 'the own-value form is still tried first even though it fails')
  assert(supports.calls.some((c) => c[1] === 'hsl(222 47% 11%)'), 'then the hsl()-wrapped form is tried')
}

// ── 3. oklch() token: CSS.supports('color', 'oklch(0.7 0.1 150)') is true → var(--x) ──
{
  const supports = fakeSupports(new Set(['color|oklch(0.7 0.1 150)']))
  const form = pickColorForm('accent', 'oklch(0.7 0.1 150)', supports)
  assert(form === 'var(--accent)', `an oklch() token resolves via var() directly, same as hex (got ${form})`)
}

// ── 4. undeclared token: resolved value is empty → unverifiable without ever asking ───
{
  const supports = fakeSupports(new Set())
  const form = pickColorForm('ghost', '', supports)
  assert(form === null, `an undeclared/empty token is unverifiable (got ${form})`)
  assert(supports.calls.length === 0, 'an empty resolved value is rejected before any CSS.supports call')
}

// ── 5. declared but neither form is a valid colour: unverifiable, named, not fabricated ─
{
  const supports = fakeSupports(new Set())
  const form = pickColorForm('garbage', 'not-a-colour', supports)
  assert(form === null, `a value neither form can resolve returns null, never a guessed form (got ${form})`)
  assert(supports.calls.length === 2, 'both forms are genuinely tried before giving up (got ' + supports.calls.length + ')')
}

console.log(failures ? `\n${failures} failure(s)` : '\nall render-probe-color-form checks passed')
process.exit(failures ? 1 : 0)
