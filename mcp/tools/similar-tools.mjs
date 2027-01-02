/**
 * dna_similar — `dna similar`'s rebuild-detection findings ("you just built something
 * that already exists structurally") as structured MCP data, the same way `dna_check`/
 * `dna_inventory` already expose their commands.
 *
 * Library-call, not shell-out — same rationale as check-tools.mjs/inventory-tools.mjs:
 * this calls the exact same `runSimilar` the `dna` CLI's `similar` command calls
 * (packages/dna/core/similar.mjs), not a subprocess.
 *
 * One deliberate difference from check-tools.mjs/inventory-tools.mjs: `runSimilar`'s
 * return value is thin — `{ code, status }`, with `status: 'findings'` but no findings
 * array (per-finding detail is only ever printed, one line per match). This
 * issue's scope explicitly forbids changing `core/similar.mjs` itself (a pure exposure
 * of already-existing, already-read-only functionality), so instead of the shared
 * `silently()` helper — which discards output entirely — this tool captures each
 * line runSimilar prints during the call (`dnaLog`, core/output.mjs) (still never letting anything reach real stdout,
 * the same stdio-transport-safety guarantee `silently()` provides) and parses the
 * finding lines back into structured objects. This mirrors what
 * `test/similar.test.mjs` already does to assert on `runSimilar`'s findings, so it's
 * not a new pattern this tool invents. The line shape parsed here is the exact one
 * `core/similar.mjs` prints today:
 *   `  ${file}:${line}  ${Math.round(score * 100)}% match to <${name}> (${path}); use it instead of rebuilding it`
 *
 * Detector only — this tool (and everything it calls) never writes outside `.dna/`;
 * it returns findings for the calling agent to act on with its own edit tools.
 */
import { z } from 'zod'
import { runSimilar, loadConfig, ConfigNotFoundError, ConfigInvalidError } from '../../core/index.mjs'
import { withOutputSink } from '../../core/output.mjs'

/** #752 — the most `unscoredPairs` one payload lists. */
const MAX_UNSCORED_PAIRS = 50

const FINDING_RE = /^ {2}(.+):(\d+) {2}(\d+)% match to <(.+)> \((.+)\); use it instead of rebuilding it$/

/**
 * Runs `fn` with dna's own printed lines captured (as string lines) instead of reaching
 * real stdout, and returns both the function's result and the captured lines.
 * Issue #326 — per call, through `withOutputSink` (core/output.mjs): `console.log` is never
 * replaced, so a call overlapping this one cannot add lines to it or take lines from it,
 * and the project's own `console.log` is never captured.
 * Async since #330 (`runSimilar` looks the project's typescript up first); the lines are
 * read only once the call has settled.
 * @template T
 * @param {() => T | Promise<T>} fn
 * @returns {Promise<{ result: T, lines: string[] }>}
 */
async function captureLog(fn) {
  const lines = []
  const result = await withOutputSink((args) => { lines.push(args.map(String).join(' ')) }, fn)
  return { result, lines }
}

/** @type {import('../registry.mjs').MCPToolGroup} */
export const similarToolGroup = {
  name: 'similar',
  register(server, getContext) {
    server.tool(
      'dna_similar',
      "Run dna's structural duplication check and return the findings as structured " +
        'data, each tagged with `kind`: "rebuild" (a hand-rebuild of an existing ' +
        'component — file, line, matched component name/path, score, and `via`, the rule that matched), "clone" (a ' +
        'net-new shape repeated across files with no backing component — size and the ' +
        'list of occurrences to extract) or "wrapper" (a component the change adds whose ' +
        'whole render is one library component — file, line, component, the wrapped name/' +
        'path and the props it sets: use that component directly, or list the wrapper in ' +
        'similar.exclude) or "merge-duplicate" (on a merge: two components the two sides each ' +
        'added that duplicate each other — `components` names both with file, line and side, ' +
        '`keep` the one to keep: the existing library component, else the one already on the ' +
        'branch merged into). A match needs shared visual evidence (DOM, and classes in ' +
        'common); structure-only matches are counted in `droppedNoEvidence`, not reported. ' +
        'Composition is never a rebuild: a pair where one component renders the other (directly ' +
        'or through another component) is not reported, and the matches a rule made there are ' +
        'listed in `droppedComposition` ({ count, matches: [{ file, line, component?, name, path, why }] }). ' +
        'Two library components made of the same library components, with too little of their own to ' +
        'compare, are reported only when one is an exact copy of the other (the same file with only its ' +
        'own names changed; `via: "exact-copy"`); any other such pair is ' +
        'listed in `unscoredPairs` ({ count, pairs: [{ file, line, component, name, ' +
        'path }], truncated? }: the first ' + MAX_UNSCORED_PAIRS + ', `truncated: true` when `count` is more). ' +
        'The same findings `dna similar`/`dna similar ' +
        '--audit` prints. Call this (alongside dna_inventory) before writing new ' +
        'component code: it catches reinvention that slips past a name-only inventory ' +
        'check, and net-new shapes being cloned across files. Both classes are advisory ' +
        '(a rebuild is an error only when the project sets similar.block: true). ' +
        'Detector only: this never edits source, config, or anything outside .dna/ — use ' +
        'the returned findings to reuse or extract a component instead, with your own tools.',
      {
        audit: z
          .boolean()
          .optional()
          .describe('Whole-repo scan (true, the default) vs. only changed/untracked files since `base` (false). A project below the top of its git repository (a package of a monorepo) gets its own changed files; a changed file outside the project is never checked, and is named in `outsideProject` (paths from the top of the repository, present only then).'),
        base: z.string().optional().describe('Git ref to diff against when audit is false. Defaults to HEAD.'),
        cwd: z.string().optional().describe('Absolute path to the project root to check. Defaults to the MCP client workspace root, else the server process cwd.'),
      },
      async ({ audit, base, cwd }) => {
        const root = cwd || (await getContext()).root // an explicit cwd never asks the client for roots (#287)
        let cfg
        try {
          cfg = loadConfig(root)
        } catch (e) {
          if (e instanceof ConfigInvalidError) { // #356 — a structured error naming the file, never a crash
            const payload = { status: 'error', message: `${e.message} — nothing was checked`, findings: [] }
            return { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }] }
          }
          if (e instanceof ConfigNotFoundError) { // #399 — a directory at ds-lint.config.json, named, never a crash
            const payload = { status: 'error', message: `${e.message} — nothing was checked`, findings: [] }
            return { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }] }
          }
          throw e
        }
        if (!cfg) {
          const payload = {
            status: 'no-identity',
            message: 'No identity found — nothing to check. Run `dna start` in this project first.',
            findings: [],
          }
          return { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }] }
        }

        const { result, lines } = await captureLog(() => runSimilar({ root, audit: audit ?? true, base: base ?? 'HEAD' }))

        // Two finding classes, discriminated by `kind`: 'rebuild' (a hand-rebuild of an
        // existing component, scraped from the printed match lines as before) and 'clone' (a
        // net-new shape repeated across files with no backing component — issue #143). Clone
        // findings are read straight off runSimilar's structured return value (result.
        // cloneFindings), not scraped, since they carry a list of occurrences, not one line.
        const findings = []
        // (#334 — also on a run whose state.json write failed: its status is 'error', and the
        // findings it reported are still findings)
        if (result.status === 'findings' || result.findings?.length) {
          for (const line of lines) {
            const m = FINDING_RE.exec(line)
            if (!m) continue
            const via = result.findings?.find((f) => f.file === m[1] && f.line === Number(m[2]) && f.name === m[4])?.via // #752
            findings.push({ kind: 'rebuild', file: m[1], line: Number(m[2]), score: Number(m[3]) / 100, name: m[4], path: m[5], ...(via ? { via } : {}) })
          }
        }
        if (Array.isArray(result.cloneFindings)) {
          for (const c of result.cloneFindings) findings.push({ kind: 'clone', size: c.size, evidence: c.evidence, occurrences: c.occurrences })
        }
        // #690 — new components that only wrap a library component, read off the structured result
        if (Array.isArray(result.wrapperFindings)) {
          for (const x of result.wrapperFindings) findings.push({ kind: 'wrapper', file: x.file, line: x.line, component: x.component, name: x.name, path: x.path, props: x.props })
        }
        // #691 — duplicates the sides of a merge each added (a diff whose head is a merge commit)
        if (Array.isArray(result.mergeFindings)) {
          for (const x of result.mergeFindings) findings.push({ kind: 'merge-duplicate', via: x.via, ...(x.score !== undefined ? { score: x.score } : {}), keep: x.keep, components: x.components, ...(x.blocking !== undefined ? { blocking: x.blocking } : {}) })
        }

        const payload = {
          status: result.status,
          mode: (audit ?? true) ? 'audit' : `diff vs ${base ?? 'HEAD'}`,
          count: findings.length,
          findings,
        }
        // Last full audit (issue #157) — same blindness and same fix as `dna_check`:
        // `audit` defaults to true, so this only arises when a client passes
        // `audit: false` and that diff-mode run had nothing in scope. Same
        // conditional-inclusion convention as `dna_check`'s `staleness`/`skipped`/
        // `lastAudit`: present only when a prior `--audit` run recorded a summary in
        // `.dna/state.json`, absent entirely (never null) otherwise. Shape is
        // `{ at, rebuilds, cloneClusters, filesScanned, subtreesChecked, scope }`.
        if (result.lastAudit) payload.lastAudit = result.lastAudit
        // Issue #216 — rebuild matches dropped by `similar.minCoverage` (below the knob,
        // still a real ≥threshold match) are counted, never silently absorbed into a clean
        // result — same conditional-inclusion convention as `lastAudit` above: present only
        // when at least one match was actually dropped.
        if (result.droppedForCoverage) payload.droppedForCoverage = result.droppedForCoverage
        if (result.configWarnings) payload.configWarnings = result.configWarnings
        // #416 — changed files a diff named outside this project; absent otherwise
        if (result.outsideProject) payload.outsideProject = result.outsideProject
        // #331 — inventory re-exports whose hand-rebuild cannot be detected (`{ count, names }`)
        // and `inventory.dirs` entries that read nothing (`[{ dir, problem }]`); absent when none
        if (result.reexportsWithoutShape) payload.reexportsWithoutShape = result.reexportsWithoutShape
        if (result.missingDirs) payload.missingDirs = result.missingDirs
        // #690 — matches dropped for no shared visual evidence, and new files in a vendored folder
        // compared as the project's own; absent when none
        if (result.droppedNoEvidence) payload.droppedNoEvidence = result.droppedNoEvidence
        // #722 — matches not reported because one side renders the other; absent when none
        if (result.droppedComposition) payload.droppedComposition = result.droppedComposition
        // #752 — library pairs with too few features of their own to score; absent when none. The first
        // MAX_UNSCORED_PAIRS, with the full count and `truncated` when the list was cut (a large library
        // of thin wrappers can have thousands)
        if (result.unscoredPairs) {
          const { count, pairs } = result.unscoredPairs
          payload.unscoredPairs = { count, pairs: pairs.slice(0, MAX_UNSCORED_PAIRS), ...(pairs.length > MAX_UNSCORED_PAIRS ? { truncated: true } : {}) }
        }
        if (result.vendoredNew) payload.vendoredNew = result.vendoredNew
        // #691 — on a merge: the merge base, each side and the components it added (or the problem)
        if (result.merge) payload.merge = result.merge
        // #330 — the project's own typescript could not be used and dna's was
        if (result.typescriptNote) payload.typescriptNote = result.typescriptNote
        // #2: the Tailwind config sets a class prefix dna could not read: `{ file, section, reason, detail }`; absent otherwise
        if (result.classPrefixNotRead) payload.classPrefixNotRead = result.classPrefixNotRead
        // #400 — `.dna/state.json` exists but could not be used (the run went on from an empty state); absent otherwise
        if (result.stateWarning) payload.stateWarning = result.stateWarning
        // Issue #334 — an `--audit` run whose summary could not be written to state.json:
        // `status: 'error'`, the named line, and `[{ file, what: 'state', detail }]`.
        if (result.writeFailures) { payload.error = result.error; payload.writeFailures = result.writeFailures }
        return { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }] }
      }
    )
  },
}
