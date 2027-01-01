/**
 * Issue #538 (M3, ADR-0006 §2) — the learned engine's usage counts, read from the project.
 * `collectUsage` counts the project's usage the way `dna check`'s coverage pass reads it (the
 * same files, readers and reader settings, the same token-definition exemption), so `dna start`
 * and `dna check --audit` write the same counts for the same tree. The file itself is
 * core/usage-file.mjs's. Nothing here runs on the old engine.
 */
import path from 'node:path'
import { createLearner } from './learn.mjs'
import { scanFiles } from './scope.mjs'
import { testFileKind, readTestFilesConfig } from './test-files.mjs'
import { bundledKind, readBundledConfig } from './generated.mjs'
import { resolverFor, readerOpts } from './resolvers.mjs'
import { cachedRead } from './parse-cache.mjs'
import { readProjectText } from './safe-read.mjs'

export { writeUsage, readUsage, USAGE_PATH } from './usage-file.mjs'

/** A JS/TS token source is all definitions and never read as usage; a stylesheet token source is
 *  (its custom-property definitions are not facts). The exemption `dna check` makes. */
export const usageExempt = (model, file) => model.tokenSourceFiles.has(file) && !/\.(css|scss|less|pcss)$/.test(file)

/** The project's usage counts (core/learn.mjs), read from every file `dna check` scans. A file
 *  that cannot be read or parsed is named in `notRead`, never skipped silently. */
export function collectUsage(ROOT, cfg, model) {
  const learner = createLearner()
  const testCfg = readTestFilesConfig(cfg)
  const bundledCfg = readBundledConfig(cfg)
  for (const f of scanFiles(ROOT, cfg)) {
    if (usageExempt(model, f)) continue
    const r = resolverFor(f, cfg)
    if (!r) continue // a type no reader handles: named by the coverage account of the command
    if (testFileKind(f, testCfg)?.kind === 'test') continue // #641: a test file is not usage (named by `dna check`'s closing line); a story's facts count
    let src
    try { src = readProjectText(path.join(ROOT, f)) } catch { learner.notRead(f, 'unreadable'); continue }
    if (bundledKind(f, src, bundledCfg)) continue // #694: a bundled file is not usage (named by `dna check`'s closing line)
    let res
    try { res = cachedRead(r, f, src, readerOpts(model)) } catch { learner.notRead(f, 'parse-error'); continue }
    learner.addFile(f, res.facts)
  }
  return learner.result()
}
