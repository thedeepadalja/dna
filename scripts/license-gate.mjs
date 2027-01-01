// STOP SIGN — not an oversight. License and copyright are not yet assigned; a
// permissive license is irreversible once published. See MAINTAINERS.md "Handoff
// status" for the three-part unlock (license field + LICENSE file + remove private).
import fs from 'node:fs'
const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
if (pkg.license === 'UNLICENSED' || pkg.private) {
  console.error('\nSTOP: license/copyright not yet assigned by the author — publishing is blocked on purpose.')
  console.error('See MAINTAINERS.md "Handoff status". Do not remove this gate without the author\'s decision.\n')
  process.exit(1)
}
