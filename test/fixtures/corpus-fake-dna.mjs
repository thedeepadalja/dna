// Issue #495 — a stand-in for bin/dna.mjs that test/corpus-runner.test.mjs passes to the corpus
// runner with --dna. It reads `fake-mode` in its working directory: `<mode> <token>`, where
//   hang   — starts a grandchild that sleeps, then never exits itself
//   orphan — starts a grandchild that sleeps, then exits at once
// The grandchild's command line carries <token>, so the test finds it in the process list
// (every directory the step may write is deleted after the run). It stays in the runner's
// process group: the runner must kill it.
import fs from 'node:fs'
import { spawn } from 'node:child_process'

const [mode = 'orphan', token = 'no-token'] = (fs.existsSync('fake-mode') ? fs.readFileSync('fake-mode', 'utf8') : '').trim().split(/\s+/)
const child = spawn(process.execPath, ['-e', `setTimeout(() => {}, 120000) // ${token}`], { stdio: 'ignore' })
child.unref()
fs.writeSync(1, `SPAWNED ${child.pid}\n`) // synchronous: in the step's captured stdout even when it is killed
if (mode === 'hang') setInterval(() => {}, 1000)
else process.exit(0)
