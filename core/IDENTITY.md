# `.dna/identity.yaml` — spec + status

**Status:** IMPLEMENTED both ways. `dna start` generates this file (extraction + per-rule
provenance + seed inheritance + starter config), and `loadConfig()` READS it: palette/
scales/families feed the lint model (union with config-derived tokens for now; the
identity can introduce tokens the config lacks). An identity file alone — no JSON
config — is a valid identity. Token definitions are exempt by CONTENT (custom-property
decls), never by whole file; CSS literals validate against the identity (grid + scale).

## Shape

```yaml
palette:
  primary:
    value: "hsl(134 58% 26%)"
    from: figma            # ← provenance: where this value's authority came from
    at: 2026-07-31         # ← and when
    reason: "reconciled to the committed frames"
  foreground:
    value: "#101013"
    from: code
    at: 2026-08-02
    reason: "code became the more current representation; frames trail"
scales:
  type:
    body: { value: 14, from: figma, at: 2026-07-31 }
    display-xl: { value: 34, from: figma, at: 2026-07-31 }
  spacing: { value: 4, from: code, at: 2026-07-28 }
families:
  allowed: []              # palette families permitted beyond tokens
fonts:                     # font families — optional; see "The `fonts` block" below
  alpha-sans: { value: "Alpha Sans", from: code, at: 2026-10-10 }
forbidden:
  - pattern: raw-hex
  - pattern: off-grid-spacing
intent:                    # recorded, NEVER enforced — no rule reads this block
  - "density: comfortable, not compact — the 16px collapse taught us to verify before judging"
```

## The `fonts` block

A top-level, optional key: one named entry per font family, `{ value, from, at, reason? }`
like a palette entry, where `value` is the family name in the spelling first seen.
`font-family-allowlist` (warn by default) flags a font usage whose PRIMARY family — the
first name of its stack that is not a generic keyword — is not the `value` of an entry;
names are compared case-insensitively, quotes stripped and whitespace collapsed.

- **Absent key** (`fonts` parses to `null`): the rule is inert and is not part of the
  project's rule table. Every identity written before 0.2.21 is in this state, and no
  command behaves differently for it. **Present, with no entry**: every family is outside
  the list.
- `dna start` writes the block when it finds a family (or one is adopted), on a first run
  or with `--force`, never over an existing identity without `--force`; once the key is
  in the file a `--force` keeps it. Entries are extracted `from: code` and annotated
  `# declared` (a custom property, a theme `fontFamily` key or an `@font-face` names the
  family; `· seen N×` when it is also used) or `# seen N× in usage — REVIEW: keep or
  drop`. The entry key is the family lowercased with spaces as `-`.
- `dna allow font "<family>" --why "…"` adopts one (`from: "dna allow"`); an entry with
  any provenance other than `code` survives `--force` verbatim, as on every axis.
- `dna resolve "<family>"` answers from this block; `dna doctor` raises a `font-families`
  health note above `identityHealth.maxFontFamilies` (default 3) entries.

Which source forms are read, and which are not, is in the README ("Font families: the
`fonts` block and `font-family-allowlist`"); the reader is `core/fonts.mjs`, shared by
`dna start` and `dna check`.

## The `pairs` block

A top-level, optional key, written by hand: the text/background pairs the identity says
are meant to be read together. dna never infers a pair from token names and never writes
one; `dna doctor` is the only reader.

```yaml
pairs:
  - { fg: ink, bg: paper, use: text }
  - { fg: muted, bg: paper, use: text, min: 3.5, reason: "captions, 18px and up" }
```

- `fg` and `bg` are names in `palette`, spelled as the palette spells them. `use` is
  `text` (needs 4.5:1), `large-text` (3:1) or `ui` (3:1): WCAG 2.x AA. `min` replaces the
  threshold; a `min` below the standard needs a `reason`, or doctor names it.
- The `contrast` check of `dna doctor` measures each pair (WCAG 2.x relative luminance,
  two decimals): `warn` while a pair is below its threshold or cannot be measured, `ok`
  when every pair passes, absent without the block. A translucent foreground is
  composited over the background first. A pair is **not checked**, with the reason named,
  when a name is not in the palette, a value is not a colour, a colour is in a form dna
  does not convert (`color-mix()`, `light-dark()`, `var()`, relative colours, a `none`
  channel, a `color()` space other than srgb and display-p3), the background is
  translucent, or the foreground is translucent and a side is out of sRGB gamut. Hex,
  `rgb()`/`rgba()`, `hsl()`/`hsla()`, `hwb()` and `color(srgb …)` are computed as sRGB;
  `oklch()`, `oklab()`, `lch()`, `lab()` and `color(display-p3 …)` from CIE XYZ (D65),
  for comparison only (the value stays as written). A malformed entry (not a mapping, no `fg`/`bg`/`use`, unknown `use`, a `min`
  that is not a number) is a named problem, never a crash.
- `dna start --force` writes the block back exactly as typed (key line, comments, blank
  lines, order), after `intent:` — or after `history:` when it was below it. An identity
  without the block is written as before. Detect-only: no command edits your code or the
  pairs. See the README, "Contrast pairs".

## Provenance is per-rule, not per-file

Every value carries `{ value, from, at, reason? }`. `from` is the side that held
authority when the value was set (`figma` | `code` | `hand`), `at` is when.

**Why:** authority flips. In one week this project cooled the code to match 40 committed
frames (design won), then the code became the more current representation and the frames
went stale (code won) — and nothing recorded either transition. With provenance,
"which side is stale" is a lookup instead of an argument. And it is what makes a future
re-extraction diff *meaningful*: a re-extract that disagrees with a value is only noise
if you can't see that the value's authority is newer than the frame being re-extracted.

## Rides the decision ledger

Provenance changes are trust decisions. When a value's `from`/`value` changes, the same
machinery that records severity changes and hand-allows appends to `decisions.jsonl`:

```json
{ "type": "authority-flip", "rule": "palette.foreground", "scope": "figma→code", "reason": "frames trail the reconciled tokens" }
```

Same properties as the existing ledger: append-only, deduped, reason required (a
reason-less flip is surfaced loudly). The `intent` block rides the same machinery —
recorded with reasons, never gating.

## Loader contract

- `loadConfig()` prefers `.dna/identity.yaml` when present, else falls back to the JSON
  config, else returns null (no identity — never renders as success).
- The YAML maps onto the SAME cfg shape consumers already use; no consumer changes.
- `dna start` seeds it by extracting from the codebase (tokenSources), stamping every
  value `from: code, at: <today>` — plus, when the project carries a provenance seed
  (see this repo's `docs/token-provenance.jsonl`), inheriting the recorded history
  instead of pretending day-one authority.
- A custom property declared under more than one selector / at-rule has ONE value in
  this file. By default it is the last one declared outside the project's declared
  dark-mode variant (the selector its Tailwind `darkMode` names, and
  `@media (prefers-color-scheme: dark)`; ADR-0004) when another definition exists, and
  the last one declared when every definition is in it. The config key `tokenScopes:
  { "prefer": [":root", ".app"] }` (ds-lint.config.json, opt-in) names the contexts
  whose declaration is recorded instead: an entry is a context as `dna start` prints it
  (`:root`, `@media (prefers-color-scheme: dark) › :root`), matched exactly per segment
  with `@layer` wrappers skipped; a later entry overrides an earlier one; a property no
  entry matches is read by the default rule. The choice is made in one function
  (`chooseDefinition`, core/token-scopes.mjs) inside `dna start`, and reaches this file
  only on `dna start` / `dna start --force` — `dna check`, `dna resolve` and the MCP
  tools read values from here, so they cannot disagree with it. The format of this file
  does not change, and the other contexts' values are not recorded in it. Entries not
  `from: code` keep their recorded value either way. See the README, "Choosing which
  declaration is read (`tokenScopes`)".
- Generated configs must not emit `includePaths: ["."]` — it is the whole project root
  (everything but `node_modules`, see core/scope.mjs); emit named directories.
```
