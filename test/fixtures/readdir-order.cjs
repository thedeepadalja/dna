// Preloaded with `node --require` by test/glob-read-order.test.mjs (issue #385), or required
// in-process. Makes `fs.readdirSync` list every directory in the order DNA_TEST_READDIR_ORDER
// names, so a test can show that what dna reads and prints does not depend on the order a
// file system lists a directory in (APFS, ext4, NTFS and network file systems differ):
//   sorted    by entry name, code unit order
//   reversed  the sorted order backwards
//   shuffled  a fixed pseudo-random order per directory (DNA_TEST_READDIR_SEED, default 1)
//   (unset)   the file system's own order
// `setReaddirOrder(order)` changes it in-process.
const fs = require('node:fs')
const path = require('node:path')

const orig = fs.readdirSync
let order = process.env.DNA_TEST_READDIR_ORDER || ''
const nameOf = (e) => (typeof e === 'string' ? e : Buffer.isBuffer(e) ? e.toString('latin1') : e.name)
const byName = (a, b) => (nameOf(a) < nameOf(b) ? -1 : nameOf(a) > nameOf(b) ? 1 : 0)
// a small deterministic generator (mulberry32), seeded per directory so each one is shuffled differently
function rng(s) {
  return () => {
    s = (s + 0x6d2b79f5) | 0
    let t = Math.imul(s ^ (s >>> 15), 1 | s)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
const hash = (text) => { let h = Number(process.env.DNA_TEST_READDIR_SEED || 1) | 0; for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619); return h }

fs.readdirSync = function readdirSync(dir, ...rest) {
  const entries = orig.call(this, dir, ...rest)
  if (!order) return entries
  const sorted = [...entries].sort(byName)
  if (order === 'sorted') return sorted
  if (order === 'reversed') return sorted.reverse()
  if (order === 'shuffled') {
    const next = rng(hash(path.resolve(String(dir))))
    for (let i = sorted.length - 1; i > 0; i--) { const j = Math.floor(next() * (i + 1)); [sorted[i], sorted[j]] = [sorted[j], sorted[i]] }
    return sorted
  }
  throw new Error(`DNA_TEST_READDIR_ORDER=${order}: expected sorted, reversed or shuffled`)
}
module.exports = { setReaddirOrder: (o) => { order = o || '' } }
