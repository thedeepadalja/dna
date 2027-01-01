// Preloaded with `node --require` by test/theme-config-load-failure.test.mjs (issue #253).
// Reports every fs call that creates, changes or removes a file, on stderr, one line each:
// `FS-WRITE <fn> <path>`. A transient file (created, then removed) leaves nothing on disk
// to find afterwards, so "this command wrote nothing" can only be asserted at the call.
const fs = require('node:fs')
for (const fn of ['copyFileSync', 'writeFileSync', 'appendFileSync', 'mkdirSync', 'rmSync', 'unlinkSync', 'renameSync', 'cpSync', 'symlinkSync', 'linkSync', 'mkdtempSync', 'rmdirSync', 'truncateSync']) {
  const orig = fs[fn]
  if (typeof orig !== 'function') continue
  fs[fn] = function (...args) {
    process.stderr.write(`FS-WRITE ${fn} ${String(fn === 'copyFileSync' || fn === 'renameSync' || fn === 'cpSync' ? args[1] : args[0])}\n`)
    return orig.apply(this, args)
  }
}
