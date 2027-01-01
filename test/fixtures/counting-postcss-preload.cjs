/**
 * `node --require` preload (CommonJS, so it runs on every Node this package supports) (issue #521): counts `postcss.parse` calls per stylesheet text, so a
 * child process can say how many times each stylesheet was parsed. One
 * `CSSCOUNTS {"<first 40 chars of the text>#<length>": n}` line on stderr at exit.
 * (`postcss-scss` / `postcss-less` are not counted: the fixture stylesheets are plain CSS.)
 */
const postcss = require('postcss')
const counts = new Map()
const parse = postcss.parse
postcss.parse = function (src, ...rest) {
  const key = `${String(src).slice(0, 40).replace(/\s+/g, ' ')}#${String(src).length}`
  counts.set(key, (counts.get(key) ?? 0) + 1)
  return parse.call(this, src, ...rest)
}
process.on('exit', () => { process.stderr.write(`CSSCOUNTS ${JSON.stringify(Object.fromEntries(counts))}\n`) })
