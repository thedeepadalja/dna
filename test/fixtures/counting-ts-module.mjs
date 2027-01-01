/**
 * The real `typescript` with `createSourceFile` counted per file name (issue #521). The counts
 * are written to stderr as one `PARSECOUNTS {"<file>": n}` line when the process exits. Used by
 * counting-ts-loader.mjs. A script may also read them in-process: `globalThis.__dnaParseCounts`.
 */
import { createRequire } from 'node:module'
const real = createRequire(import.meta.url)('typescript')
const counts = (globalThis.__dnaParseCounts = new Map())
const proxy = new Proxy(real, {
  get(target, key) {
    if (key === 'createSourceFile') return function (file, ...rest) { counts.set(file, (counts.get(file) ?? 0) + 1); return target.createSourceFile(file, ...rest) }
    return Reflect.get(target, key)
  },
})
process.on('exit', () => { process.stderr.write(`PARSECOUNTS ${JSON.stringify(Object.fromEntries(counts))}\n`) })
export default proxy
