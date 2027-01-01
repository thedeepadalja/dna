/**
 * Issue #329 — add ONE top-level key to a JSON config file without reformatting it.
 *
 * `dna start`'s `inventory.dirs` backfill used to rewrite the user's whole
 * `ds-lint.config.json` with `JSON.stringify(config, null, 2)`: 4-space or tab
 * indentation, CRLF line endings and the user's key spacing were all replaced so that
 * one key could be added. This inserts the key's text after the object's last member
 * and leaves every other byte where it was:
 *
 *   - the indentation is the file's own (the whitespace before its first key), the line
 *     ending is the file's own (CRLF when the file has one, else LF), and the space
 *     around `:` follows the file's first key;
 *   - a single-line object stays single-line;
 *   - whatever follows the closing `}` (a final newline, or none) is kept.
 *
 * The file is valid JSON (the caller parsed it), so its root object's closing brace is
 * its last non-whitespace character — found by position, never by a pattern over the
 * text. The result is parsed back and compared with the intended object; anything that
 * does not round-trip (a key that is already there, a root that is not an object) gives
 * `null`, and the caller prints the snippet for the human to add by hand instead of
 * writing.
 */

import { parseJsonText } from './json-text.mjs'

/** The text of `value` on one line, with `colon` after keys and `comma` between members. */
function inline(value, colon, comma) {
  if (Array.isArray(value)) return `[${value.map((v) => inline(v, colon, comma)).join(comma)}]`
  if (value && typeof value === 'object') return `{${Object.entries(value).map(([k, v]) => `${JSON.stringify(k)}${colon}${inline(v, colon, comma)}`).join(comma)}}`
  return JSON.stringify(value)
}

/**
 * `text` with `"key": value` added as the root object's last member, or `null` when
 * that cannot be done without touching anything else.
 */
export function insertTopLevelKey(text, key, value) {
  let parsed
  try { parsed = parseJsonText(text) } catch { return null }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  if (Object.prototype.hasOwnProperty.call(parsed, key)) return null

  const open = text.length - text.trimStart().length
  const close = text.trimEnd().length - 1
  if (text[open] !== '{' || text[close] !== '}') return null
  const nl = text.includes('\r\n') ? '\r\n' : '\n'
  const inner = text.slice(open + 1, close)
  const multiline = inner.includes('\n')
  const empty = Object.keys(parsed).length === 0

  // The file's own spacing: the indentation of its first key's line, and the space
  // either side of that key's colon (first key only; a nested key is not read).
  const lead = inner.slice(0, inner.length - inner.trimStart().length) // between `{` and the first key
  const indent = multiline ? (lead.includes('\n') ? lead.slice(lead.lastIndexOf('\n') + 1) : '') || '  ' : ''
  const firstKey = inner.match(/^\s*"(?:[^"\\]|\\.)*"([ \t]*):([ \t]*)/)
  const colon = firstKey ? `${firstKey[1]}:${firstKey[2]}` : ': '
  const comma = !multiline && /,\s/.test(inner) ? ', ' : multiline || colon.endsWith(' ') ? ', ' : ','

  const valueText = multiline
    // nested levels repeat the file's indentation unit; each line after the first is
    // shifted by the member's own indentation, and every line ends the file's way
    ? JSON.stringify(value, null, indent).split('\n').join(nl + indent)
    : inline(value, colon, comma)
  const member = `${JSON.stringify(key)}${colon}${valueText}`

  let next
  if (empty) {
    next = multiline
      ? text.slice(0, open + 1) + nl + indent + member + nl + text.slice(close)
      : text.slice(0, open + 1) + member + text.slice(close)
  } else {
    const lastEnd = open + 1 + inner.trimEnd().length // just after the last member's value
    const sep = multiline ? ',' + nl + indent : comma
    next = text.slice(0, lastEnd) + sep + member + text.slice(lastEnd)
  }

  try {
    if (JSON.stringify(parseJsonText(next)) !== JSON.stringify({ ...parsed, [key]: value })) return null
  } catch { return null }
  return next
}

/**
 * Issue #360 — where each value of a strict JSON text sits: `{ type, start, end }` (`end`
 * exclusive), objects with `members: [{ key, keyStart, keyEnd, value }]` and arrays with
 * `items`. A real tokenizer over text the caller has already parsed, never a pattern: a key
 * inside a string value is a string, not a key. A leading BOM is skipped.
 */
function spans(text) {
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0
  const ws = () => { while (i < text.length && ' \t\r\n'.includes(text[i])) i++ }
  const str = () => {
    const start = i++
    while (text[i] !== '"') i += text[i] === '\\' ? 2 : 1
    i++
    return { type: 'string', start, end: i }
  }
  const value = () => {
    ws()
    const start = i
    if (text[i] === '{') {
      i++; ws()
      const members = []
      if (text[i] === '}') { i++; return { type: 'object', start, end: i, members } }
      for (;;) {
        ws()
        const k = str()
        ws(); i++ // the colon
        const v = value()
        members.push({ key: JSON.parse(text.slice(k.start, k.end)), keyStart: k.start, keyEnd: k.end, value: v })
        ws()
        if (text[i++] === '}') return { type: 'object', start, end: i, members }
      }
    }
    if (text[i] === '[') {
      i++; ws()
      const items = []
      if (text[i] === ']') { i++; return { type: 'array', start, end: i, items } }
      for (;;) {
        items.push(value())
        ws()
        if (text[i++] === ']') return { type: 'array', start, end: i, items }
      }
    }
    if (text[i] === '"') return str()
    while (i < text.length && !' \t\r\n,]}'.includes(text[i])) i++
    return { type: 'scalar', start, end: i }
  }
  return value()
}

/** The spaces and tabs that start the line `pos` is on. */
function lineIndent(text, pos) {
  const from = text.lastIndexOf('\n', pos - 1) + 1
  return text.slice(from).match(/^[ \t]*/)[0]
}

/** The indentation of the line `pos` is on when only whitespace comes before `pos` on it, else null. */
function ownLineIndent(text, pos) {
  const from = text.lastIndexOf('\n', pos - 1) + 1
  const before = text.slice(from, pos)
  return from > 0 && /^[ \t]*$/.test(before) ? before : null
}

/** The text edits that add a member to an object of `text` (`spans(text)` is `root`), in the
 *  file's own layout: shared by `appendToNestedArray` and `addNestedMember` (#683). */
function memberEditor(text, root) {
  const nl = text.includes('\r\n') ? '\r\n' : '\n'
  // the file's indentation unit: the indentation of the root's first member, on its own line
  const unit = (root.members.length && ownLineIndent(text, root.members[0].keyStart)) || '  '
  const colonOf = (obj) => {
    const m = obj?.members?.[0]
    const between = m ? text.slice(m.keyEnd, m.value.start) : null
    const parts = between && between.match(/^([ \t]*):([ \t]*)$/)
    return parts ? `${parts[1]}:${parts[2]}` : null
  }
  const rootColon = colonOf(root) ?? ': '

  const insertMember = (obj, key, value) => {
    const inner = text.slice(obj.start + 1, obj.end - 1)
    const multiline = inner.includes('\n')
    const colon = colonOf(obj) ?? rootColon
    const base = lineIndent(text, obj.start)
    if (!obj.members.length) {
      if (!multiline) return { at: obj.start + 1, to: obj.end - 1, with: `${inner}${JSON.stringify(key)}${colon}${inlineValue(value, colon)}${inner}` }
      const indent = base + unit
      return { at: obj.start + 1, to: obj.end - 1, with: `${nl}${indent}${JSON.stringify(key)}${colon}${blockValue(value, indent)}${nl}${base}` }
    }
    const last = obj.members.at(-1)
    if (!multiline) {
      const sep = obj.members.length > 1 ? text.slice(obj.members[0].value.end, obj.members[1].keyStart) : colon.endsWith(' ') ? ', ' : ','
      return { at: last.value.end, to: last.value.end, with: `${sep}${JSON.stringify(key)}${colon}${inlineValue(value, colon)}` }
    }
    const indent = ownLineIndent(text, obj.members[0].keyStart) ?? base + unit
    return { at: last.value.end, to: last.value.end, with: `,${nl}${indent}${JSON.stringify(key)}${colon}${blockValue(value, indent)}` }
  }
  const inlineValue = (value, colon) => inline(value, colon, colon.endsWith(' ') ? ', ' : ',')
  const blockValue = (value, indent) => JSON.stringify(value, null, unit).split('\n').join(nl + indent)
  return { nl, unit, insertMember, inlineValue, blockValue }
}

/**
 * Issue #360 — `text` with `item` appended to the array at `keys` (`['rules',
 * 'color-family-allowlist', 'allowedFamilies']`), creating the objects and the array that are
 * missing, every other byte where it was: the file's own indentation, line endings, key
 * spacing and one-line or multi-line layout (as `insertTopLevelKey`). A key written twice is
 * the copy `JSON.parse` reads, the last one.
 *
 * → `{ text }`, or `{ problem }` when it cannot be done without rewriting something the human
 * wrote: `{ kind: 'not-object', keys }` (a value on the path is not an object — a rule written
 * as `"off"`), `{ kind: 'not-array', keys }`, or `{ kind: 'unsafe' }` (the edited text does not
 * read back as exactly the intended change). `text` must be valid JSON whose root is an object.
 */
export function appendToNestedArray(text, keys, item) {
  let parsed
  try { parsed = parseJsonText(text) } catch { return { problem: { kind: 'unsafe' } } }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { problem: { kind: 'not-object', keys: [] } }
  const root = spans(text)
  const { nl, unit, insertMember } = memberEditor(text, root)
  // the separator the first one-line list of two or more items in the file (other than `skip`) uses, in file order
  const otherInlineSeparator = (skip) => {
    const walk = (n) => {
      if (n.type === 'array') {
        if (n !== skip && n.items.length > 1 && !text.slice(n.start, n.end).includes('\n')) return text.slice(n.items[0].end, n.items[1].start)
        for (const it of n.items) { const s = walk(it); if (s != null) return s }
      } else if (n.type === 'object') {
        for (const m of n.members) { const s = walk(m.value); if (s != null) return s }
      }
      return null
    }
    return walk(root)
  }
  const appendItem = (arr) => {
    const inner = text.slice(arr.start + 1, arr.end - 1)
    const itemText = JSON.stringify(item)
    if (!arr.items.length) {
      if (!inner.includes('\n')) return { at: arr.start + 1, to: arr.end - 1, with: `${inner}${itemText}${inner}` }
      const base = lineIndent(text, arr.start)
      return { at: arr.start + 1, to: arr.end - 1, with: `${nl}${base}${unit}${itemText}${nl}${base}` }
    }
    const last = arr.items.at(-1)
    if (!inner.includes('\n')) {
      // Issue #411 — a one-item list has no separator of its own to copy: it takes the one
      // another one-line list in the file uses (the first with two or more items), else `, `
      const sep = arr.items.length > 1 ? text.slice(arr.items[0].end, arr.items[1].start) : otherInlineSeparator(arr) ?? ', '
      return { at: last.end, to: last.end, with: `${sep}${itemText}` }
    }
    const indent = ownLineIndent(text, arr.items[0].start) ?? lineIndent(text, arr.start) + unit
    return { at: last.end, to: last.end, with: `,${nl}${indent}${itemText}` }
  }

  let node = root
  let edit = null
  for (let d = 0; d < keys.length; d++) {
    const k = keys[d]
    const member = node.members.findLast((m) => m.key === k)
    const leaf = d === keys.length - 1
    if (!member) {
      // the rest of the path, built as one value: `{ "b": { "c": [item] } }` from here down
      let value = [item]
      for (const key of keys.slice(d + 1).reverse()) value = { [key]: value }
      edit = insertMember(node, k, value)
      break
    }
    if (leaf) {
      if (member.value.type !== 'array') return { problem: { kind: 'not-array', keys: keys.slice(0, d + 1) } }
      edit = appendItem(member.value)
      break
    }
    if (member.value.type !== 'object') return { problem: { kind: 'not-object', keys: keys.slice(0, d + 1) } }
    node = member.value
  }
  const next = text.slice(0, edit.at) + edit.with + text.slice(edit.to)
  // the intended result, for the read-back check (every value on the path is known by now to
  // be an object, and the last one a list, or missing)
  const expected = structuredClone(parsed)
  let cursor = expected
  for (const k of keys.slice(0, -1)) cursor = (cursor[k] ??= {})
  ;(cursor[keys.at(-1)] ??= []).push(item)
  try {
    if (JSON.stringify(parseJsonText(next)) !== JSON.stringify(expected)) return { problem: { kind: 'unsafe' } }
  } catch { return { problem: { kind: 'unsafe' } } }
  return { text: next }
}

/**
 * #683 — `text` with `value` set at `keys` (`['mcpServers', 'dna']`) when nothing is there,
 * creating the objects on the way that are missing, every other byte where it was (the file's
 * own indentation, line endings, key spacing and layout, as `appendToNestedArray`).
 * → `{ text }`, or `{ problem }`: `{ kind: 'exists', keys }` (the key is already there — never
 * replaced), `{ kind: 'not-object', keys }` (a value on the path is not an object), or
 * `{ kind: 'unsafe' }` (the edit does not read back as exactly the intended change, or `text` is
 * not JSON whose root is an object).
 */
export function addNestedMember(text, keys, value) {
  let parsed
  try { parsed = parseJsonText(text) } catch { return { problem: { kind: 'unsafe' } } }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { problem: { kind: 'not-object', keys: [] } }
  const root = spans(text)
  const { insertMember } = memberEditor(text, root)
  let node = root
  let edit = null
  for (let d = 0; d < keys.length; d++) {
    const member = node.members.findLast((m) => m.key === keys[d])
    if (!member) {
      let v = value
      for (const key of keys.slice(d + 1).reverse()) v = { [key]: v }
      edit = insertMember(node, keys[d], v)
      break
    }
    if (d === keys.length - 1) return { problem: { kind: 'exists', keys } }
    if (member.value.type !== 'object') return { problem: { kind: 'not-object', keys: keys.slice(0, d + 1) } }
    node = member.value
  }
  const next = text.slice(0, edit.at) + edit.with + text.slice(edit.to)
  const expected = structuredClone(parsed)
  let cursor = expected
  for (const k of keys.slice(0, -1)) cursor = (cursor[k] ??= {})
  cursor[keys.at(-1)] = value
  try {
    if (JSON.stringify(parseJsonText(next)) !== JSON.stringify(expected)) return { problem: { kind: 'unsafe' } }
  } catch { return { problem: { kind: 'unsafe' } } }
  return { text: next }
}
