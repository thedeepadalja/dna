/**
 * Issue #586 — the `next/font` dialect (#284): `import { Alpha_Sans } from 'next/font/google'` →
 * one font usage per NAMED import, the family it loads (`DM_Mono` → `DM Mono`). A default or
 * namespace import, a type-only import, `next/font/local` (its family is whatever the font file
 * says) and a dynamic `import()` name no family. Read only when the reader is asked for fonts
 * (`opts.fonts`). Moved here unchanged from core/readers.mjs.
 *
 * As a dialect (core/dialects.mjs): it reads `import` material (today the JS/TS file reader finds it) —
 * `{ module, named: [{ name, at }] }`, the value (not type-only) named imports of one import
 * declaration, each `name` the imported name and `at` its own `{ file, line }`.
 */
import { fontStack, nextFontFamily } from './fonts.mjs'
import { factOf } from './fact.mjs'
import { fontItem } from './css-values.mjs'

const NEXT_FONT_GOOGLE = 'next/font/google'

export const NEXT_FONT = Object.freeze({
  id: 'next-font',
  reads: Object.freeze(['import']),
  read(_kind, { module, named }, _at, opts) {
    if (!opts.fonts || module !== NEXT_FONT_GOOGLE) return null
    const facts = []
    for (const { name: imported, at } of named) {
      const stack = fontStack(nextFontFamily(imported))
      if (stack) facts.push(factOf(fontItem({ file: at.file, line: at.line, origin: 'decl' }, 'next/font', stack, `import { ${imported} } from "next/font/google"`), 'font-family', 'inline'))
    }
    return facts
  },
})
