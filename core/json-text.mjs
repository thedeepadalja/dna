import { escapeInvisible } from './identity.mjs'

/**
 * Issue #356 — reading JSON config text the way every dna config reader must.
 *
 * Some Windows editors write a UTF-8 byte-order mark (U+FEFF) at the start of a file;
 * `fs.readFileSync(p, 'utf8')` keeps it and `JSON.parse` rejects it. `.dna/identity.yaml`
 * already accepts one. One BOM is stripped here, before any parse of a config, so a BOM
 * file reads exactly like the same file without it.
 */

/** `text` without one leading U+FEFF. */
export function stripBom(text) {
  return typeof text === 'string' && text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
}

/** `JSON.parse` of `text`, a leading BOM ignored. Throws the parser's own `SyntaxError`. */
export function parseJsonText(text) {
  return JSON.parse(stripBom(text))
}

/** The offset of the first character that makes `text` invalid strict JSON (the text's
 *  length when it ends too soon), or `null` when `text` is valid. Used only to place an
 *  error whose message carries no position: Node 20+ words some of them as
 *  `Unexpected token '}', "{ "a": }" is not valid JSON`, a snippet and no offset. */
function firstJsonErrorOffset(text) {
  let i = 0
  const n = text.length
  const digit = (c) => c >= '0' && c <= '9'
  const ws = () => { while (i < n && (text[i] === ' ' || text[i] === '\t' || text[i] === '\n' || text[i] === '\r')) i++ }
  const fail = () => { throw i }
  const lit = (word) => { for (const ch of word) { if (text[i] !== ch) fail(); i++ } }
  const str = () => {
    i++ // the opening quote
    while (i < n && text[i] !== '"') {
      const c = text[i]
      if (c < ' ') fail()
      if (c === '\\') {
        i++
        if ('"\\/bfnrt'.includes(text[i] ?? '#')) i++
        else if (text[i] === 'u') { // up to 4 hex digits; V8 stops at the first character that is not one (or the end)
          i++
          for (let k = 0; k < 4; k++) { if (/[0-9a-fA-F]/.test(text[i] ?? '')) i++; else fail() }
        } else fail()
      } else i++
    }
    if (i >= n) fail()
    i++
  }
  const num = () => {
    if (text[i] === '-') i++
    if (text[i] === '0') i++
    else if (text[i] >= '1' && text[i] <= '9') while (digit(text[i] ?? '')) i++
    else fail()
    if (text[i] === '.') { i++; if (!digit(text[i] ?? '')) fail(); while (digit(text[i] ?? '')) i++ }
    if (text[i] === 'e' || text[i] === 'E') { i++; if (text[i] === '+' || text[i] === '-') i++; if (!digit(text[i] ?? '')) fail(); while (digit(text[i] ?? '')) i++ }
  }
  const value = () => {
    ws()
    const c = text[i]
    if (c === '{') {
      i++; ws()
      if (text[i] === '}') { i++; return }
      for (;;) {
        ws(); if (text[i] !== '"') fail()
        str(); ws()
        if (text[i] !== ':') fail()
        i++; value(); ws()
        if (text[i] === ',') { i++; continue }
        if (text[i] === '}') { i++; return }
        fail()
      }
    } else if (c === '[') {
      i++; ws()
      if (text[i] === ']') { i++; return }
      for (;;) {
        value(); ws()
        if (text[i] === ',') { i++; continue }
        if (text[i] === ']') { i++; return }
        fail()
      }
    } else if (c === '"') str()
    else if (c === 't') lit('true')
    else if (c === 'f') lit('false')
    else if (c === 'n') lit('null')
    else num()
  }
  try { value(); ws(); if (i < n) fail() } catch (at) { if (typeof at === 'number') return at; throw at }
  return null
}

/**
 * Where and why a JSON parse failed: `{ reason, line, column }` from a `SyntaxError`.
 * The position is the parser's own ("… at position 27": every Node 18 message and most
 * later ones); when the message carries none (`Unexpected token '}', "…" is not valid
 * JSON`, or Node 18's "Unexpected end of JSON input") it is found by a strict scan of
 * `text`, so every Node version gives the same position. `line`/`column` are 1-based over
 * `text` with a BOM stripped, as parsed; `null` only for an empty or whitespace-only text,
 * which has no position. `reason` is the message without the position, the "in JSON"
 * tail and the quoted snippet, with a single bad character always quoted (`Unexpected
 * token '}'`) and any invisible or control character shown escaped (`\ufeff`, `\u0000`,
 * the #322 convention), so it reads the same on every Node version.
 */
export function describeJsonError(err, text) {
  const message = String(err?.message ?? err)
  const body = stripBom(text)
  const at = /\bat position (\d+)/.exec(message)
  const reason = message
    .replace(/ ?\(line \d+ column \d+\)[ \t\r\n]*$/, "")
    .replace(/ (?:in JSON )?at position \d+[ \t\r\n]*$/, "")
    .replace(/^(Unexpected token '.'),\s+(?:\.\.\.)?".*"(?:\.\.\.)? is not valid JSON$/su, '$1')
    .replace(/^JSON\.parse:\s*/, '')
    .replace(/^Unexpected token (.)$/su, "Unexpected token '$1'") // Node 18 prints the token bare: quote it BEFORE trimming, it may itself be whitespace
    .replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, '') // ASCII whitespace only: trim() would eat a bad U+FEFF, U+00A0 or U+3000 token
  const shown = escapeInvisible(reason).replace(/\p{Cc}|(?! )\p{Zs}/gu, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))
  const pos = at ? Number(at[1]) : /^[ \t\n\r]*$/.test(body) ? null : firstJsonErrorOffset(body)
  if (pos == null) return { reason: shown, line: null, column: null }
  const upTo = body.slice(0, pos)
  return { reason: shown, line: upTo.split('\n').length, column: pos - (upTo.lastIndexOf('\n') + 1) + 1 }
}
