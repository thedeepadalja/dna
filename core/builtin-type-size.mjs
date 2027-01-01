/**
 * Issue #540 — `builtin-type-size` (#164), the OLD engine's rule, moved out of core/rules.mjs
 * unchanged: its message names a framework's default size, which the framework-free core may not
 * (test/generality-guard.test.mjs), and ADR-0006 §3 removes the rule from the learned engine — a
 * built-in size class is judged there as the value it is (declared, convention, near miss or
 * unusual: core/judge.mjs). core/judge.mjs runs it after the old engine's rules, where it always
 * ran (it was the last check of `checkDecl`); it is deleted with the old engine.
 *
 * A BUILT-IN Tailwind size utility (`text-sm`, `md:text-lg`, …) used in a project whose identity
 * declares a type scale: the same drift `text-[14px]` is already flagged for, in the one form that
 * was invisible to every rule. Gated on `cfg.hasTypeScale` for flat-project silence — with no
 * declared scale there is nothing being bypassed, so the rule must not speak at all. Shares
 * `typography-role`'s `allowFiles` allowlist: both rules answer "is this file one of the type
 * PRIMITIVES?". The px is Tailwind's DEFAULT for that name (core/dialect-tailwind.mjs), never a measurement
 * of this project, so the message says so; a consumer who overrode `theme.fontSize` renders
 * something else and must not be told otherwise. Review of #537 — not a size the system declares
 * by name (`L.declared`, the learned engine's model).
 */
import { BOUND } from './fact.mjs'
import { namedFinding, holderList } from './rules.mjs'

/** One bound declaration → its `builtin-type-size` finding, or none (`[]`). */
export function builtinTypeSize(d, cfg) {
  const L = d[BOUND]
  if (!(d.kind === 'fontSize' && d.isBuiltin && cfg.hasTypeScale && !L.declared
      && !cfg.typographyAllow.some((p) => d.file === p || d.file.startsWith(p + '/')))) return []
  const names = L.typeNames // #408 — every type token at the size
  return [namedFinding('builtin-type-size', (n) => `${d.raw} (Tailwind default ${d.px}px) bypasses your type scale — use ${names.length > 1 ? `one of your type tokens (${holderList(n, names)})` : names.length ? `the "${n(names[0])}" type token` : 'a type token from your scale'} instead`)]
}
