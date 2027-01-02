/**
 * dna_check — the `dna check` findings (rule, severity, file, line, value — the same
 * shape already printed to stdout / logged to `.dna/log.jsonl`) as structured MCP data.
 *
 * Library-call, not shell-out. Issue #494 — the payload is the document
 * `buildCheckDocument` (core/check-document.mjs) builds, the very function `dna check --json`
 * calls, so this tool and the CLI return the same objects for the same inputs. It runs the
 * same step functions `dna check` runs and reads their result objects only: the render and
 * manifest findings come from `runRendered` / `runCheckManifest`'s own `findings` lists, no
 * longer parsed back from the lines they print. Wrapped in `silently()` because the steps'
 * printed lines would otherwise corrupt the MCP stdio transport.
 *
 * Detector only — this tool (and everything it calls) writes no tracked file (#665: not the decision
 * ledger either; `.dna/log.jsonl` is the one file it appends to, and it is gitignored) and never outside `.dna/`;
 * it returns findings for the calling agent to act on with its own edit tools.
 */
import { z } from 'zod'
import { withExecConfig, EXEC_CONFIG_DESCRIPTION } from '../../core/exec-config.mjs'
import { withEngine, engineProblem, ENGINE_DESCRIPTION } from '../../core/engine.mjs'
import { FINDINGS_DISPLAY_CAP } from '../../core/index.mjs'
import { CHECK_STEPS, onlyProblem } from '../../core/check-steps.mjs'
import { buildCheckDocument } from '../../core/check-document.mjs'
import { silently } from '../silence.mjs'
import { pageCheckDocument, pageProblem, DEFAULT_BUDGET, MIN_BUDGET, MAX_BUDGET, PER_FILE, MAX_PER_FILE } from '../check-page.mjs'

// the step-value builders live beside the document builder; re-exported for their callers
export { stepFrom, stepsNotRun, stepUnavailable, renderStep, manifestStep, cnStep } from '../../core/check-document.mjs'

/** @type {import('../registry.mjs').MCPToolGroup} */
export const checkToolGroup = {
  name: 'check',
  register(server, getContext) {
    server.tool(
      'dna_check',
      'THE RESULT IS PAGED (#665) to about ' + DEFAULT_BUDGET + ' characters (maxChars sets it, ' + MIN_BUDGET + ' to ' + MAX_BUDGET + '), so a client never cuts it: ' +
        'first "status", "exitCode", "summary" (the blocking counts of every finding) and "identityOutOfDate" (its "changed" list cut to a few, "count" whole), ' +
        'then "counts" (by rule, by file), "page" and "findings": errors first, then warnings, and in the overview (no "file") the first ' + PER_FILE + ' of each file. ' +
        '"page.next" is the "offset" to pass for the next page (call again with the same inputs); "page.hint" names the files with more findings: ' +
        'pass "file" (a path from "counts" or "findings") to list all of one file, paged by "offset" too. A field too large for the budget is named in "omittedFields" ' +
        'with its size: pass its name in "include" to get it whole. "dna check --json" on the command line is not paged. ' +
        'This tool never writes a tracked file: decisions it did not record are counted in "decisionsNotRecorded" (record them with `dna check --audit --record` on the command line). ' +
        "Run dna's design-system conformance check and return the findings as structured " +
        'data (rule, severity, file, line, value, and an optional "what would satisfy ' +
        'this" hint, and an optional "nearMatch": the tokens or scale steps a ' +
        'color-family-allowlist, off-grid-spacing or spacing/type arbitrary-values finding\'s ' +
        'value is near, e.g. "nearest token: border-info, ΔE 0.9" — CIEDE2000 within the ' +
        'config\'s nearMatch.colorDeltaE, default 2; px within nearMatch.lengthPx, default 2; ' +
        'a spacing hint can end with the nearest value of the rule\'s grid or scale, e.g. "nearest spacing step: 6px; nearest on-grid: 8px" ("on-scale" in scale mode); ' +
        'a hint only, it never changes the rule or severity; an unknown-utility finding — a class your Tailwind ' +
        'does not make with a real one within an edit distance of 2, e.g. "text-heding → did you mean text-heading?" — ' +
        'carries "suggestions" (each asked of your Tailwind), and a contradicting-utilities finding — two classes of ' +
        'one string with the same variants that set the same CSS property, e.g. "p-2 p-4" — carries "pair" ' +
        '({ first, second, applies }: "applies" is the one that takes effect, the later one inside cn()/twMerge(), ' +
        'else the one Tailwind\'s stylesheet orders later, null when that is not known); both rules are warn and ' +
        'exist only for a project with a Tailwind setup) — the same findings `dna check` prints to stdout and logs to ' +
        '.dna/log.jsonl. The payload is the document `dna check --json` prints (one builder, so the two ' +
        'never differ for the same inputs): "schema" (1, the version of this shape), "exitCode" (the code ' +
        '`dna check` exits with for these inputs: 0 checked and clean, 1 an error finding or a failed step, 2 dna was ' +
        'expected to read something and could not — no step checked anything, and lint examined 0 files or 0 declarations ' +
        '(audit), or a step "only" names was a no-op or a render step that verified 0 elements; a diff (audit false) is never ' +
        '2 for what changed: changed files that hold nothing dna reads, changed files dna is meant to read and could not (no ' +
        'TypeScript, a parse error, a .vue no reader reads: listed in nothingChecked with each file\'s reason) and a render ' +
        'step with no render code changed are all 0, and so is a run in which another step checked; 1 outranks 2, 2 outranks 0; the ' +
        '"allowEmpty" input makes 2 a 0; no identity is 0), ' +
        '"nothingChecked" (present only when a step checked nothing: [{ step, reason, requested, examined?, skipped?, unexamined?: [{ file, reason }] }], ' +
        'reason no-files-examined, no-declarations, changed-files-unexamined or nothing-changed for lint, else the step\'s ' +
        'own no-op reason, or no-elements-verified), and ' +
        '"stepResults" ([{ id, status, reason?, examined, skipped, unread }], one per step in the order ' +
        'lint, cn, render, manifest: status is pass, no-op, fail or skipped — skipped with reason ' +
        'not-requested, module-unavailable, no-identity, config-not-found, config-invalid or invalid-only; ' +
        'a cn helper that could not be loaded, or a render/manifest module "only" asked for that is not ' +
        'installed, is fail; "examined" is how many files the step read — lint: files examined, manifest: ' +
        'manifests read — null for cn and render, which read no files, 0 for a step that did not run; ' +
        '"skipped" is [{ file, reason, detail? }] sorted by file; "unread" is [{ file, line, construct, reason, library }], ' +
        'the CSS-in-JS styling dna found and does not read yet (construct style-template, style-call or style-prop; ' +
        'reason e.g. "styled-components template — not read yet"; library styled-components, Emotion, MUI, Chakra, ' +
        'Mantine, vanilla-extract, Panda or Linaria), empty without any). Every finding also carries "kind" (what it is about: color, spacing, ' +
        'fontSize, radius, fontFamily, ref, token, class or ignore-comment for lint; element, route or step ' +
        'for render; section or screen for manifest) and "message" (the text the CLI line prints, e.g. the ' +
        'value with its near-match note). Render findings (source "render", file the route) are rendered-<property>, ' +
        'rendered-route-failed, rendered-route-not-verified and, for a step that failed with no route finding, ' +
        'rendered-step-failed with the reason; manifest findings (source "manifest", file the screen) are ' +
        'manifest-section-missing, manifest-section-order, manifest-extra-section, manifest-no-screen, ' +
        'manifest-page-not-found and manifest-page-parse-error, so "summary" matches the CLI\'s count. ' +
        'Also returns "steps": one entry per step ' +
        '("lint", "cn", "render", "manifest") reporting what it actually verified — status is ' +
        '"pass", "no-op" (nothing to check; "reason" says which, e.g. no-config, ' +
        'no-changes, no-puppeteer-core, no-chrome, no-routes, every-route-redirected, ' +
        'no-token-classed-elements, cn-not-configured, cn-module-missing (cn.module names a file that is not there), cn-empty-identity, exec-disabled (execConfig: false: your cn() helper was not imported, or render did not start your dev server)), "fail", ' +
        '"unavailable" (render/manifest: the module isn\'t installed; cn: the project\'s ' +
        'cn() helper could not be loaded at all — "reason" is one of cn-deps-missing, ' +
        'cn-import-not-found, cn-syntax-error, cn-no-export, cn-load-failed, and no ' +
        'stack trace is ever included, only the human message) or "not-run" (excluded ' +
        'via the "only" input; also every step of a call that stopped on its config: "status" ' +
        'is "error" and "reason" is config-not-found or config-invalid, which names the file, ' +
        'the position and the parser\'s reason in "message"; and every step when there is no identity and ' +
        'the call runs lint: "status" is "no-identity", reason no-identity — a call whose "only" leaves lint ' +
        'out runs its steps as `dna check --only=…` does, also with a ds-lint config it cannot read: cn and render ' +
        'then report no-op with reason no-identity, a step after them is not-run with reason no-identity, and cn ' +
        'fails on a config it cannot read). A render step that ran also carries "routes" ' +
        '({configured, passed, failed, notVerified}), "checked" (elements verified) and ' +
        'any "notices" (including one per configured browser path that does not exist). When "only" names "render" and no Chrome or puppeteer-core is available, the render step is "fail" with reason no-chrome / no-puppeteer-core and a "message" saying where it looked, not a no-op. A render or manifest config that cannot be used (check-rendered.config.json or manifest.config.json: not valid JSON, or not an object; for render also a scopePaths that is not a list) is that step "fail" with reason config-invalid (or invalid-scope-paths) and a "message" naming the file, the line and column and the reason, and that the step did not run; the other steps still ran. A generated manifests/<screen>.json that cannot be checked (not valid JSON, no "page", "sections" not a list of strings; or a *.json that is a directory, a link to one, a named pipe or an unreadable file) is not read: the manifest step is "fail" with reason manifest-invalid, a "message" naming each, and "checked", "notRead", "errors" and "warnings" counts; the other screens are still checked. A manifest with no usable "screen" name is checked under its file name and gives a warn finding with rule manifest-no-screen (file: the manifest path), counted in summary.warnings. A cn step that ran carries "pairs" (how many size×colour pairs ' +
        'it checked — matches the CLI\'s summary line) and, on "fail", "failingPairs" ' +
        '({pair, message}[]) naming exactly which pairs cn is dropping. Zero findings ' +
        'from a step is NOT evidence it passed — read its ' +
        'status. Detector only: this never edits source, config, or anything ' +
        'outside .dna/ (or the ledger directory the user named with DNA_LEDGER_DIR or `dna mcp --ledger-dir`; ' +
        'a repository\'s own config can never send these writes outside the repository) — use the returned findings to make your own edits with your ' +
        'own tools. A finding with exactly one exact token answer — the rewrite `dna check --fix` ' +
        'makes: an arbitrary colour class one palette token holds, e.g. bg-[#2f79da] → bg-border-info ' +
        '(only when the project\'s Tailwind makes that class), or, with prefer-token on, a CSS colour ' +
        'value one custom property holds, e.g. #2f79da → var(--border-info) — carries "fix": ' +
        '{ file, line, column, from, to }: replace the text "from", which starts at that 1-based line ' +
        'and column (numbered as the file\'s findings are; in a className written over several lines, the ' +
        'token\'s own line; a BOM is not a column), with "to". Only when the project\'s Tailwind makes that ' +
        'exact class, its variants and opacity modifier included, and its CSS sets the same properties as the arbitrary class from this token (not shadow-sm for a colour named sm), and never in a file reached through a link. No "fix" means no exact rewrite (several tokens hold the value, it is ' +
        'only near one, it is in a style object, an interpolated or escaped string, or ignored; for a var() rewrite, ' +
        'the custom property is defined only under another selector or only in a dark theme, so it is not defined where the ' +
        'declaration is, it is registered with inherits: false (@property, CSS.registerProperty), or a file in scope that is not a stylesheet names it outside a var() reference — a write or a read, which dna cannot tell apart — or a computed name could be it, …): ' +
        'decide it yourself. A Tailwind 4 theme colour (--color-brand in @theme, or the chain ' +
        '--brand + @theme inline { --color-brand: var(--brand) }, one token) is written with its class stem: ' +
        'bg-[#2f79da] → bg-brand; a prefer-token-class finding whose one holder is such a colour carries ' +
        '"tokenClass" (e.g. "bg-brand", without variants) when the project\'s Tailwind makes that class and its CSS is this colour. ' +
        '"findings" holds at most ' + FINDINGS_DISPLAY_CAP + ' lint findings of ' +
        'each severity: when there are more, "findingsTruncated" is present ' +
        '({ limitPerSeverity, omitted: { errors, warnings }, log, runId, message }), ' +
        '"summary" still counts every finding, and all of them are in the log file it ' +
        'names under that runId. Absent means "findings" is complete. ' +
        'May also carry "identityOutOfDate" (placed before "steps": the identity is out of date — values it ' +
        'recorded from a declaration, `from: code`, that the code now declares otherwise, e.g. after a rebrand or a ' +
        'token or theme edit: { count, changed: [{ rule, axis, name, recorded, declared, file, line?, key?, path? }], ' +
        'notCompared?, refresh, message }, message being the one line `dna check` prints; never affects status. When ' +
        'it is present, run `dna start --force` (dna_start_preview shows the change first), read the "would make ' +
        'legal" list it prints (values the check flagged as off-system that the refresh would accept: fix each mistake, ' +
        'or record a deliberate one with `dna allow`) and commit .dna/identity.yaml with your change, so the new ' +
        'values are the tokens; dna never refreshes it during a check), ' +
        '"agentBlockWarning" (the agent-instruction block is ' +
        'missing from CLAUDE.md/AGENTS.md — fix with `dna agent-block`), ' +
        '"identityTrackingWarning" (.dna/identity.yaml is untracked or git-ignored), ' +
        '"stalenessNotChecked" (git could not count the commits since the identity was ' +
        'recorded — it timed out, printed too much or failed — so staleness is unknown, ' +
        'never "fresh"; the value is git\'s reason), ' +
        '"stalenessNotCheckedFix" (beside it: what to do about it, the fix `dna doctor` gives), ' +
        '"stalenessNotCounted" ([{ key?, pattern, reason, write? }] — each distinct ' +
        'tokenSources or includePaths entry whose commits do not count toward staleness, ' +
        'with why and, for an entry matching only by case, how to write it), ' +
        '"skipped.configLoad" ([{ file, reason, detail }] — a tailwind.config.* among ' +
        'the token sources was not read: reason "config-load-error" means it could not ' +
        'be loaded, so its theme colours, type scale and spacing scale were NOT read ' +
        'this run; reason "config-not-read" means it is a further config that matched ' +
        'and was not executed, because dna reads one theme config per project. A "pass" ' +
        'that carries either did not check anything only that file declares. The cn and ' +
        'render steps build the same token model and carry the same records as ' +
        '"steps.cn.configLoad" / "steps.render.configLoad", so a call that excludes lint ' +
        'still reports them), ' +
        '"skipped.unsupportedNames" ([{ prop, reason: "unsupported-token-name", detail, ' +
        'declarations: [{ file, line, value }] }], audit mode only — custom properties ' +
        'declared in a token source under a name dna does not carry, e.g. one written with ' +
        'a CSS escape: they are not ghost-tokens candidates and a var() reference to one ' +
        'is not counted, so the token totals do not cover them), ' +
        '"skipped.values" ([{ file, line, reason, value, consumesToken?, via? }], with "valueCount" and ' +
        '"valuesByReason" — a value dna looked at and did not resolve: reason "relative-color-syntax" ' +
        'is a colour computed from another colour; reason "font-primary-unread" is a font usage whose ' +
        'first entry that is not a generic family is one dna does not read (a $variable, an @variable, ' +
        'a token that is not a family name, or a function other than var(); ' +
        '"via" the custom property whose declaration holds it), so font-family-allowlist judged ' +
        'neither it nor its fallbacks), ' +
        '"tokenModes" ([{ base, other, shared, differing, baseOnly, otherOnly }] — two W3C ' +
        'design token files that are two modes of one token set: the shared tokens are read ' +
        'from "base", the first in tokenSources; not a skip, and absent when there is none), ' +
        '"identityDuplicateKeys" (a key written more than once in one block of ' +
        '.dna/identity.yaml — each { block, key, rule, used: { line, value }, ' +
        'occurrences: [{ line, value, comment }] }; the FIRST occurrence is the one in ' +
        'effect, later lines are ignored until the file is fixed), ' +
        '"identityUnreadValues" (a scales value in .dna/identity.yaml with no px, such as ' +
        '"50%" or "1.5em" — each { rule, value, line }; the entry is not a step and ' +
        'legalises nothing), ' +
        '"pinnedValues" ({ pinned: [{ rule, name, axis, pinned, from, at, declared, source, file, ' +
        'context?, line?, resolves?, pinnedMatches? }], notCompared, error? } — identity entries whose ' +
        '`from` is not `code` and that no seed rule governs (so `dna start --force` keeps their value ' +
        'as recorded) that the code declares with another value, on the axes the --force shadow line ' +
        'compares: palette (a custom property — the definition `dna start` reads: tokenScopes, then the ' +
        'last one outside the dark-mode variant, at file:line, `resolves` the end of a differing var() ' +
        'chain, `pinnedMatches` another declaration the pinned value is — or a DTCG colour token), type ' +
        '(a theme fontSize key, a DTCG type token or a --font-size-* custom property, by px) and radius ' +
        '(a DTCG radius token); `source` is { kind: css | theme | dtcg, … }; `notCompared` names pins ' +
        'whose declaration holds a preprocessor interpolation; never affects status; `dna_doctor` ' +
        'gives the fix), ' +
        '"identityUnreadText" (text in .dna/identity.yaml the parser does not read — each ' +
        '{ line, rule?, kind, text }, kind one of unread-line, unknown-field, ' +
        'duplicate-field, after-brace, before-brace, not-a-field, inline-value, ' +
        'array-item; it affects nothing and dna start --force does not write it back), ' +
        '"inventoryDriftWarning" (a typography-role.allowFiles directory not covered by ' +
        'inventory.dirs, so its components are invisible to dna_inventory/dna_similar), ' +
        '"deadLedgerPathsWarning" (decisions.jsonl "ignore" entries whose file no ' +
        'longer exists, audit mode only), "stateWarning" (.dna/state.json exists but could not be read — empty, not JSON, ' +
        'not an object; the run went on from an empty state, so the recorded severities and ' +
        'last-audit summaries were not used), "malformedLedgerLines" (decisions.jsonl ' +
        'line(s) that are not valid JSON, e.g. an unresolved git merge conflict marker ' +
        '— the ledger is never crashed on or rewritten; the line stays as-is), ' +
        '"rulesUpgradeNotice" (one-time: the config\'s "rules" key now MERGES with the ' +
        'built-in defaults per rule instead of replacing them, and these named default ' +
        'rules just became active — set "severity": "off" on one to opt out), ' +
        '"ruleWarnings" (config "rules" key(s) matching no known rule, which do nothing), ' +
        '"rulesNotRun" ([{ rule, reason, detail, unchecked }] — unknown-utility or contradicting-utilities had ' +
        'classes to check and could not run: reason tailwind-not-installed, tailwind-version-unsupported, ' +
        'tailwind-entry-not-found (Tailwind 4 and no stylesheet dna reads imports it), stylesheet-import-failed ' +
        '(an @import of that stylesheet could not be read; "detail" names it), module-load-failed (an @plugin / ' +
        '@config), tailwind-api-missing, ' +
        'tailwind-load-failed, tailwind-timeout, conflict-model-unavailable (no cn.module and no tailwind-merge), ' +
        'cn-load-failed or tailwind-merge-load-failed; any Tailwind reason stops both rules — contradicting-utilities ' +
        'decides every pair on Tailwind\'s own CSS and does not run on tailwind-merge alone; the CLI line ends with ' +
        'how to turn the rule off, "rules": { "<rule>": { "severity": "off" } }; "unchecked" counts the class names or class groups not ' +
        'checked; the CLI headline is ⚠ while there is one), ' +
        '"unreviewedValues" ({ total, counts: { spacing?, radius?, type?, palette?, families?, fonts? }, summary } — ' +
        'identity values `dna start` recorded from usage and marked REVIEW (never adopted or ' +
        'declared, questioned by dna, not decided by a reasoned ignore); a pointer, never a ' +
        'finding: call dna_doctor for the list), ' +
        '"unreadClassExpressions" ({ total, counts: { "<label>": n }, summary } — className / class ' +
        'expressions holding a class string passed to a function that is not a class helper (add it to ' +
        'the config\'s "classHelpers"), cva / tv calls not imported from their package, and imported cva / tv ' +
        'calls with variants written by reference (a variable, spread, shorthand or non-helper call), a class joined to a ' +
        '${…} or a + (`bg-${tone}`, \'bg-\' + tone), and a class whose variants dna cannot parse (an unbalanced bracket, an ' +
        'empty segment; an @apply too), and a class whose ! or /[…] modifier dna cannot parse (a second !, an unbalanced ' +
        'bracket, an empty /[]), and an object passed to a class prop (classes={{ … }}); present only ' +
        'when there is one; a pointer, never a finding: dna_doctor lists each file:line), ' +
        '"unreadStyling" ({ total, counts: { "<label>": n }, libraries, files: { "<file>": n }, summary } — the ' +
        'CSS-in-JS style blocks dna found, by import source, and does not read yet, counted per kind and per file; ' +
        'present only when there is one; reported, never judged and never a finding; the CLI headline is then ⚠, ' +
        'names them, and does not say clean when they are at least as many as the style values read), ' +
        '"offGridTopValues" ({ findings, covered, values: [{ px, count }], summary } — the ' +
        '(up to) three values that `covered` of this run\'s `findings` off-grid-spacing ' +
        'findings are about, present only when there are at least 10 such findings and ' +
        'those values account for at least half of them; `dna allow spacing <px>` keeps one), ' +
        'and/or ' +
        '"ignoreBlocks" (one entry per ' +
        '`ds-lint-ignore-start`…`-end` block that actually suppressed >=1 finding — ' +
        '{file, start, end, suppressed, rules, reason} — so a block that silently ' +
        'swallowed many lines is visible), ' +
        '"existing" and "countRose" (learned engine, audit false only — #554: a finding on a changed line ' +
        'blocks only when the count of its (rule, kind, prop, value) rose in its file since the merge base of `base` ' +
        'and HEAD; "existing" lists the others, in the shape of "findings", never blocking and not in "summary"; ' +
        '"countRose" is { base (the commit compared with, null when no finding needed one), new, existing, notCompared?, moved?, renamed?, movedIn?, declarations? }; #555: rises are netted ' +
        'across the changed files and a renamed file is compared with its old path, so a moved use is existing — ' +
        '"moved" [{file, count, from}], "renamed" [{from, to}]; #642: a file moved in from outside the checked folder (a monorepo package) is ' +
        'compared with its source at the base when that is an ordinary source file, and judged in full against this folder\'s system: a finding whose count ' +
        'did not rise against the source, or a use of it moved on into another file and netted against it, is held at warn (never blocking, never existing) with "movedInFrom" on the finding and counted in "movedInHeld" (not in "new"), while what the move added or edited still blocks — ' +
        '"movedIn" { compared: [{from, to}], asNew: [{from, to, reason}], held, heldErrors, problem? }, "from" named from the top of the repository; ' +
        '#618: every value is also judged by the BASE\'s declarations (SCSS/Less variables, TS/JS theme objects, token-source custom properties and @theme, ' +
        'DTCG, the Tailwind config read statically, .dna/identity.yaml): a value legal only through a declaration the change adds is a warning (never an ' +
        'error, never silently legal) with "declaredInChange" {at: [{file, line?}], values} on the finding; a value the change\'s removed declarations ' +
        'would let off is judged as the base judged it, with "judgedAgainstBase" {removed: [{value, at?}]}; "declarations" { added: [{axis, value, at}], ' +
        'removed: [{axis, value, at}], held, judgedAgainstBase, notKnownAtBase?: ' +
        '{held, steps} (Tailwind config steps dna sees only by running the config — imported, computed — are not known at the base, so a use legal only ' +
        'through one is held at warn with "declaredInChange.notKnownAtBase"), notCompared?: [{file, reason}], problem? }, present only when there is ' +
        'something to say), ' +
        '"vendored" (learned engine — #589: the directories a components.json names as "aliases.ui" (or config ' +
        '"vendored.dirs"). A file there that matches a component of the bundled shadcn registry fingerprint (60% of its lines) ' +
        'is a registry copy, and a finding of a class written on one of that component\'s own lines is a library value: { dirs: [{dir, from}], ' +
        'unresolved?, registry: {commit, date} (the fingerprint\'s snapshot), libraryCount, library: [{file, line, rule, value, ' +
        'severity}] — library values, never blocking and not in "summary" —, matched: [{file, component, share}], own: [{file, ' +
        'reason}] (files read this run that are the project\'s own code, and why), problem? }; an edited or added line in a copy, ' +
        'and any file not matched, is judged as usual; present only when a components.json was found), ' +
        '"generated" (learned engine — #640: a file whose first 5 lines or first comment block hold @generated, auto-generated, ' +
        '"do not edit" or "This file was generated" is library code; in a diff or hook run only when the base version had the marker too: ' +
        '{ files: [{file, marker}], libraryCount, library: [{file, line, rule, value, severity}] — never blocking, not in "summary" —, ' +
        'own: [{file, marker, reason}] (a marker the base did not have: judged as the project\'s code, and why) }; present only when a marker was found), ' +
        '"renderTargets" (learned engine — #639: a file that imports remotion or @remotion/*, imports ImageResponse from next/og or @vercel/og, is a Next.js metadata image route (opengraph-image, twitter-image, icon, apple-icon under app/) or is named by the config "renderTargets" globs renders video or images, not the web UI; its findings are library-like values, never blocking, not in "summary", and its uses still count: ' +
        '{ files: [{file, why, findings}], findings, library: [{file, line, rule, value, severity}], becameInChange: [{file, why, reason}] (existing files the diff, hook or --base change turned into a render target: judged normally until committed; a file the change adds is decided by its import or route name, a config glob must be in the base config), problems? (a wrong "renderTargets" config) }; present only when one was found), ' +
        '"testFiles" (learned engine — #641: { skipped: { count, files: [{file, why}], changed? }, stories: { count, files: [{file, why}], warned, downgraded } } — ' +
        'a test file (*.test.*, *.spec.*, a __tests__ folder, a tests/ or test/ folder not under app/ or pages/) is not judged and its values are not counted as usage (config "testFiles": false, or {"include": [paths]}, judges them), ' +
        '"changed" being the ones in this diff or hook run; a story file (*.stories.*, *.story.*) is judged at warn only and still counts; problems? (a wrong "testFiles" config); present only when one was found), ' +
        '"bundledFiles" (both engines — #694: { count, files: [{file, why}], judged?, problems? } — a CSS/JS file that is minified (most of its text in long dense lines of code), named *.min.*, or ends with a sourceMappingURL comment is not linted and its values are not counted as usage; in a diff or hook run only when its base version was bundled too, else it is judged and listed in judged: [{file, why, reason}]; config "bundledFiles": false, or {"include": [paths]}; present only when one was found or the config is wrong), ' +
        '"blockPolicy" (learned engine — #658: { block ("confident" by default, "all" (the pre-0.2.40 behaviour, every rule below off) or "none" from config rules."off-system-near-miss".block), notConfident, presentAtBase, frequent, opticalNudge?, selfCanceling?, problem? (a wrong "block" value: the default is used) }; ' +
        'an off-system-near-miss finding is an error only when it is a Tailwind arbitrary-value class or a stylesheet font-size declaration, any other is a warning ' +
        'with "blockPolicy": "not-confident" on the finding; in a diff, hook or `base` run a finding that would block whose rule, axis and value are already among the same file\'s ' +
        'findings at the base (git blobs; the change\'s own additions never count, a new file has no base) is a warning with "blockPolicy": "present-at-base"; ' +
        '#643: a confident near miss with a declared value within the near-miss distance (#702: the declared value need not be the closest target; a near miss with only a convention in range is not held) that the RECORDED usage (.dna/usage.json, never the run\'s own counts) shows at least 7 times in at least 3 files is a warning with "blockPolicy": "frequent" and "frequentUse": { uses, files, near } (near: the declared value); #4: a spacing near miss under 1px or of 1.5px is a warning with "blockPolicy": "optical-nudge", and a negative margin and a padding of the same length, side and variants in one class string are warnings with "blockPolicy": "self-canceling"; present only when one was held or the value is wrong), ' +
        '"notReadUnsafe" (#613: [{ file, why }] — files dna did not read because each is a FIFO, a device, over 64 MiB, or a link (or a directory reached through one) leading out of the repository; the files among them that were in scope are also counted in "skipped" under reason "unsafe"; present only when one was met), ' +
        '"unreasonedIgnores" ([{ file, line, end?, via: "next-line" | "line" | "block", rules, suppressed }] — ' +
        'each ds-lint-ignore with NO reason that suppresses a finding, counted over every scanned file in either ' +
        'mode; it still suppresses in 0.2.x, decides nothing, and from 0.3.0 will no longer suppress — the CLI ' +
        'headline is ⚠ while there is one; dna_doctor\'s `decisions` check lists it with the fix) — all informational, present only when ' +
        'applicable, never affecting "status". One field that DOES affect it: ' +
        '"writeFailures" ([{ file, what: "log" | "ledger" | "ledger-read" | "state", detail }]) ' +
        '— a write of .dna/log.jsonl, decisions.jsonl or state.json failed (a full disk, a ' +
        'read-only directory, a link whose real path leaves the repository), or decisions.jsonl could not be read; "status" is then ' +
        '"error", whatever the findings say.',
      {
        audit: z
          .boolean()
          .optional()
          .describe('Whole-repo scan (true, the default) vs. only changed lines since `base` (false). A project below the top of its git repository (a package of a monorepo) gets its own changed lines; a changed file outside the project is never checked, and is named in `outsideProject` (a list of paths from the top of the repository, present only then).'),
        base: z.string().optional().describe('Git ref to diff against when audit is false. Defaults to HEAD.'),
        cwd: z.string().optional().describe('Absolute path to the project root to check. Defaults to the MCP client workspace root, else the server process cwd.'),
        config: z.string().optional().describe("ds-lint config path (relative to the project root), mirroring `dna_doctor`'s `config` input and the CLI's `dna check --config`. Omitted reads the default ds-lint.config.json (missing is fine — built-in defaults). Passed explicitly and not found: `loadConfig` reports no identity for this path, never a silent fallback to defaults."),
        only: z
          .array(z.enum(CHECK_STEPS))
          .optional()
          .describe('Restrict which steps run, exactly matching the CLI\'s `dna check --only=...` — including `lint`: excluding it here excludes it there too, never a half-mirror where the CLI and this tool disagree on the same input. Omitted runs every step (lint plus whichever of cn/render/manifest is configured/installed). A step excluded here reports `steps.<step>.status === "not-run"`. "findings" and "summary" hold the findings of the steps that ran: with `only: ["manifest"]` they are the manifest step\'s (a manifest-no-screen warning included), with `only: ["cn"]` an empty list and zero counts when cn passed or failed (cn reports through steps.cn, never as findings). A step ran when its status is "pass" or "fail": when no step ran (EVERY step excluded, or only steps that were "no-op"/"unavailable", such as `only: ["manifest"]` with no manifest config), "findings"/"summary" are absent, never an empty list standing in for a check that did not happen. If EVERY step is excluded, "status" is "no-op", never "pass" — nothing ran, so nothing passed. A name that is not one of lint/cn/render/manifest is an error ("status": "error", the unknown names and the valid steps in "message", nothing run), as `dna check --only=…` fails it.'),
        execConfig: z.boolean().optional().describe(EXEC_CONFIG_DESCRIPTION),
        engine: z.string().optional().describe(ENGINE_DESCRIPTION),
        offset: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional().describe('Where the page of "findings" starts: the "page.next" of the previous page (whole number, 0 or more). Default 0.'),
        file: z.string().min(1).max(4096).optional().describe('List every finding of this one file (a path as "findings" or "counts.byFile" gives it), paged by offset. Must be a file with findings in this result. Omitted: the overview, the first ' + PER_FILE + ' findings of each file.'),
        maxChars: z.number().int().min(MIN_BUDGET).max(MAX_BUDGET).optional().describe('The size the result keeps to, in characters. Default ' + DEFAULT_BUDGET + '.'),
        perFile: z.number().int().min(0).max(MAX_PER_FILE).optional().describe('How many findings of each file the overview lists (default ' + PER_FILE + '; minimum 0: counts only, no findings listed, "counts.byFile" still has every file\'s total). Raise it with maxChars to read more in one call.'),
        include: z.array(z.string().min(1).max(80)).max(20).optional().describe('Names of fields of the result that are left out for size ("omittedFields") and are wanted whole, e.g. ["skipped"]; "*" for all of them. Not "findings".'),
        allowEmpty: z.boolean().optional().describe('`dna check --allow-empty`: a call that checked nothing gets "exitCode" 0 instead of 2 ("nothingChecked" still says which step and why). Default false.'),
      },
      async ({ audit, base, cwd, config, only, allowEmpty, execConfig, engine, offset, file, maxChars, include, perFile }) => withExecConfig(execConfig, async () => {
        const engineError = engine === undefined ? null : engineProblem(engine) // #544
        if (engineError) return { content: [{ type: 'text', text: JSON.stringify({ status: 'error', message: `${engineError} — nothing was run` }, null, 2) }] }
      return withEngine(engine, async () => {
        // An `only` that names no step is answered before the client is asked for its roots,
        // and an explicit cwd never asks the client for roots (#287).
        const root = onlyProblem(only, 'only') ? undefined : cwd || (await getContext()).root
        const payload = await silently(() => buildCheckDocument({ root, audit: audit ?? true, base: base ?? 'HEAD', configPath: config, only, onlyLabel: 'only', allowEmpty: allowEmpty === true }))
        // #665 — the result fits a budget; offset / file / include fetch the rest. A parameter that
        // cannot be used is an error result (never echoed raw), before anything is returned.
        const problem = pageProblem(payload, { offset, file, include, budget: maxChars, perFile })
        if (problem) return { content: [{ type: 'text', text: JSON.stringify({ status: 'error', message: `${problem} — nothing was returned` }) }] }
        return { content: [{ type: 'text', text: JSON.stringify(pageCheckDocument(payload, { offset, file, include, budget: maxChars, perFile })) }] }
      })
      })
    )
  },
}
