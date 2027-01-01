/**
 * Test helper (#665) — the MCP `dna_check` result is paged; a test that wants the whole document
 * (every finding, every field) reads every page with `include: ["*"]` and puts the pages back
 * together. Not a test: it has no `.test.` in its name and is not in package.json's scripts.
 */
export const MAX_PER_FILE = 100000

/** The tool call `call(args)` as the document `dna check --json` prints (key order aside):
 *  a result that is an error, or has no findings list, is returned as it is. */
export async function fullDocument(call, args) {
  let offset = 0, first = null
  const findings = []
  for (let i = 0; i < 10000; i++) {
    const res = await call({ ...args, include: ['*'], perFile: MAX_PER_FILE, maxChars: 60000, offset })
    const doc = JSON.parse(res.content[0].text)
    if (!doc.page) return doc
    first ??= doc
    findings.push(...doc.findings)
    if (doc.page.next === null) break
    offset = doc.page.next
  }
  const { page, counts, omittedFields, ...rest } = first
  return { ...rest, findings }
}

/** `fullDocument` in the shape of a tool call's result, so a test written for the unpaged result
 *  keeps reading `.content[0].text`. */
export const fullCall = (call) => async (args) => ({ content: [{ type: 'text', text: JSON.stringify(await fullDocument(call, args)) }] })

/** JSON text with every object's keys sorted, to compare two documents whatever their key order. */
export const canonical = (value) => JSON.stringify(value, (_k, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]])) : v))
