/**
 * dna_doctor — the `dna doctor` integration-status report as structured MCP data.
 *
 * Library-call, not shell-out: calls the same `runDoctor` the `dna doctor` CLI command
 * calls (packages/dna/core/doctor.mjs) — same pattern as check-tools.mjs/resolve-tools.mjs.
 * Read-only, advisory: never writes anything outside `.dna/` (in fact writes nothing at
 * all), and never fails the call — every check reports ok/missing/unknown, never throws.
 */
import { z } from 'zod'
import { withExecConfig, EXEC_CONFIG_DESCRIPTION } from '../../core/exec-config.mjs'
import { withEngine, engineProblem, ENGINE_DESCRIPTION } from '../../core/engine.mjs'
import { runDoctor } from '../../core/index.mjs'

/** @type {import('../registry.mjs').MCPToolGroup} */
export const doctorToolGroup = {
  name: 'doctor',
  register(server, getContext) {
    server.tool(
      'dna_doctor',
      "One-screen integration status: whether dna's harness is actually wired into this " +
        'project, not just installed. Returns `checks`, one entry per integration point ' +
        '({ id, status, detail, fix }) — status is "ok" (present and right, nothing to do), ' +
        '"warn" (present but not right — action recommended, e.g. a stale identity, an ' +
        'outdated pre-commit hook body, or a local/PATH version mismatch), "missing", or ' +
        '"unknown" (e.g. "unknown — not a git repository" when there is no git to check ' +
        'against; below the top of a repository, "unknown — <dir> is inside the git repository at ' +
        '<top>, not at its top — run dna from <top>"; for a dna project of its own there (a package of a monorepo), the `hook` check ' +
        'judges that package\'s own marked block (`# >>> dna hook install (<package>) >>>` … `<<<`, holding `(cd \'<package>\' && unset GIT_DIR GIT_WORK_TREE && PATH="<each directory above it>/node_modules/.bin:$PATH" && <dna\'s check line>) || exit 1`) in the pre-commit file git runs at the top: ' +
        '"ok" when present, current and run by git, "warn" when outdated or git would not run it, "missing" with `dna hook install --force` run in the package as the fix (for a file other repositories run too — `.git/hooks` linked to a shared directory, a link outside the project, an outside core.hooksPath — the fix gives no line to add there, only `git config --local core.hooksPath .githooks` and an install per repository) — and at the top, with packages\' blocks in .git/hooks/pre-commit, the top\'s own `(.)` block (`# >>> dna hook install (.) >>>`; a package\'s install turns dna\'s whole-file hook at the top into it, so an older dna refuses the file instead of replacing it); ' +
        'there identity staleness and `.dna/identity.yaml` tracking are asked of git from the package, as at the top), never a guessed state. `ok` never carries a `fix` — a status never reads ' +
        'as fine when it isn\'t. `fix` names the one command/edit that resolves a warn/' +
        'missing line, or is null when there is nothing to fix. The eight checks: identity present + whether it is out of date, by ' +
        'the one test dna_check makes and in its words (#723: `freshness` "out-of-date" — a declared value changed or not recorded, "warn" with ' +
        'the refresh; "current" — commits since, values match, "ok"; "not-compared" — nothing comparable, "unknown"; "stale" — values not compared, ' +
        'the commit count decides, "warn") + age/' +
        'staleness — the commits since the identity\'s commit that touch the ds-lint config\'s includePaths minus excludePaths (the scope dna_check counts over, `config` included) ' +
        'or a file the identity is read from: a tokenSources file (stylesheet, token file, theme config) or the loaded ds-lint config itself, each commit once; ' +
        'a tokenSources pattern that cannot be counted (outside the project, empty, not a string, not a pattern dna reads — an absolute one among them) makes the line "warn" and is listed in `stalenessNotCounted` — [{ pattern, reason }]; ' +
        'so does an includePaths or tokenSources entry that matches only because the file system ignores case — [{ key?: "includePaths", pattern, reason, write }], `write` its spelling on disk; ' +
        '"unknown", staleness not checked with git\'s reason and the fix, when a git call fails, times out or prints more than its output limit (no repository stays silent); ' +
        '"unknown" when that config cannot be read; "at least N" in a shallow clone — + duplicate keys (the identity check is "warn" and carries ' +
        '`duplicateKeys` — [{ block, key, rule, used: { line, value }, occurrences }] — when a ' +
        'key is written more than once in one block; the first occurrence is the one in effect; ' +
        '`unreadValues` — [{ rule, value, line }] — when a scales value has no px, such as "50%"; ' +
        'and `unreadText` — [{ line, rule?, kind, text }] — when the file holds text the ' +
        'identity parser does not read: a line under no block it reads, a field it does not ' +
        'carry, text after an entry\'s closing brace; it affects nothing and `dna start --force` ' +
        'does not write it back), ' +
        '.dna/identity.yaml tracked in git, agent-instruction block present in ' +
        'CLAUDE.md/AGENTS.md, pre-commit hook present/dna-marked/current body — in the hooks ' +
        'directory git runs (`core.hooksPath` honoured: the detail names that directory, says a ' +
        '.git/hooks hook is not run, and names the pre-commit file dna\'s line must be in; an empty ' +
        'or unusable core.hooksPath is "missing": git runs no hooks; a .git/hooks/pre-commit that ' +
        'is a symlink to a file outside the project or one git ignores is named with its target ' +
        '(followed as the system does: in `lnk/../pc` the link `lnk` first), and the fix is to ' +
        'replace the link, never --force; a link or core.hooksPath that cannot be followed to a ' +
        'file — a `..` under a missing directory — is "missing", named), `dna mcp` ' +
        'registered in a project-level .mcp.json (per-user client configs are not checked), ' +
        'a CI step invoking `dna check` (heuristic — "not detected" is not "absent"), ' +
        'which `dna` binary would run (local ./node_modules/.bin/dna vs. every other dna a developer can run — PATH without the ' +
        'directories npm/npx/pnpm/yarn/bun add for one run, and the global bin they name — each in `installs` [{ path, version, where, first? }], ' +
        'flagged when versions differ or one is older; nothing found is run, #723), and the rule table (`rules`) — which ds-lint config was read ' +
        '(this tool\'s `config` input, mirroring `dna doctor --config`), and which rules are ' +
        'active/off and why (a rule the config names whose identity block does not exist ' +
        'yet — `font-family-allowlist` without `fonts:` — is counted as waiting, not active; so is ' +
        'unknown-utility / contradicting-utilities named in a project with no Tailwind setup). A ninth check, `theme-config`, is appended ONLY when a ' +
        '`tailwind.config.*` among the token sources could not be loaded: status "warn", ' +
        'naming the file and the error, with `themeConfig` ({ file, reason: ' +
        '"config-load-error", detail }) — its theme is then not read by `dna check` or ' +
        '`dna start` — and/or when a further `tailwind.config.*` matched and was not ' +
        'executed, because dna reads one theme config per project: `themeConfigsNotRead` ' +
        '([{ file, reason: "config-not-read", detail }]). It is absent when the one config ' +
        'loads or there is none, so its absence ' +
        'is not a claim that a config was checked. A `token-scopes` check is appended when the ' +
        'ds-lint config does NOT set `tokenScopes` and a custom property in the token sources is ' +
        'declared with more than one value: "warn", `detail` with the count and the first names ' +
        '(`dna start` records the last one declared, outside the declared dark-mode variant — ' +
        'the line then names that variant, and `darkModeVariant` is present), `fix` with the exact `"tokenScopes": { ' +
        '"prefer": [...] }` member that records the other value and `dna start --force`, ' +
        '`redefinedTokens` (every record, the shape `dna_start_preview` gives, values as declared) ' +
        'and `tokenScopesHint` (the same suggestions and `lines` as `dna_start_preview`); absent ' +
        'when no property has two values; with `tokenScopesStale` too when the identity records ' +
        'a dark-mode value that rule no longer chooses (written by dna 0.2.24 or earlier), with ' +
        '`dna start --force` as the fix. It is also appended ' +
        'when the ds-lint config sets `tokenScopes` (which declaration of a redefined custom ' +
        'property `dna start` records): "ok" with each `prefer` entry and how many ' +
        'declarations it matches, or "warn" with `tokenScopesUnmatched` (entries that match ' +
        'no declaration), `tokenScopesProblems` (parts of the key that are malformed ' +
        'and do nothing) and/or `tokenScopesStale` ([{ name, recorded, recordedContext, now, ' +
        'context, file, line }] — palette entries whose recorded value is one declaration\'s ' +
        'while the key now chooses another: the identity predates the key or a change to it, ' +
        'and `dna start --force` re-reads them; read from the token sources only, and ' +
        'entries of a provenance other than `from: code` are not compared here — the `pinned-values` check compares those). An `unreviewed-values` check is appended ONLY when the identity ' +
        'holds values `dna start` recorded from usage that were never adopted or declared and ' +
        'that dna questions — exactly the entries whose identity note says REVIEW (one rule for ' +
        'both): observed spacing the off-grid-spacing rule would not accept; an observed radius ' +
        'off the spacing base that is not a radius idiom; a type size seen once; every observed ' +
        'colour; every observed Tailwind colour family the config\'s allowedFamilies does not ' +
        'list; every observed font family. Always "warn", with `unreviewedValues` ({ total, ' +
        'counts: { spacing?, radius?, type?, palette?, families?, fonts? }, ignored, values: ' +
        '[{ axis, value, entry, count, why, keep, sites, ignored, unreasoned?, bare, files, ' +
        'firstUse }] } — `value` is a px number on spacing/radius/type and the recorded text ' +
        'on palette/families/fonts; `count` is the usage count recorded in the identity; ' +
        '`sites` is the usages found now, `ignored` of them under a ds-lint-ignore ' +
        '(`unreasoned` of those with no reason, present only when there is one) and `bare` ' +
        'not, in `files` files, `firstUse` ({ file, line }) the first one no reasoned ignore ' +
        'covers (`sites: 0` — the entry is stale); `keep` is the command that keeps it (`dna ' +
        'allow …`; for a family `dna allow family <name> --why "…"`, which adds it to the ' +
        'config\'s allowedFamilies — asked in a terminal, `--yes` to accept — and writes the ' +
        'identity line); the top-level `ignored` is how ' +
        'many values are left out because every usage carries a ds-lint-ignore WITH a reason ' +
        'for the rule that flags it — an ignore with no reason decides nothing. An axis whose ' +
        'rule is "off" (off-grid-spacing for spacing, arbitrary-values for radius and type, ' +
        'color-family-allowlist for palette and families, font-family-allowlist for fonts) ' +
        'contributes nothing). ' +
        'The other way to clear one is to remove its usage and re-run `dna start --force`; ' +
        'dna never edits or deletes these entries. `dna_check` reports the same total as ' +
        '`unreviewedValues`. An `unread-class-expressions` check is appended ONLY when a className / class ' +
        'expression passes a class string to a function that is not a class helper, a cva / tv call is not ' +
        'imported from its package, an imported one has variants written by reference, a class is joined to a ${…} or a +, or a ' +
        'class\'s variants cannot be parsed (an @apply too), or an object is passed to a class prop: "warn", with `unreadClassExpressions` ({ total, counts, summary, sites: ' +
        '[{ file, line, kind, name, label }] }); `dna_check` reports the same count. An `unread-styling` check is appended ONLY when ' +
        'a JS/TS file holds CSS-in-JS styling dna does not read yet (styled-components, Emotion, MUI sx / styled, Chakra and Mantine ' +
        'style props, vanilla-extract, Panda, Linaria): "warn", with `unreadStyling` ({ total, counts, libraries, files, summary }); ' +
        '`dna_check` reports the same count. A `vendored` check (learned engine) is appended ONLY when a components.json ' +
        'names an "aliases.ui" directory, an alias does not resolve, or the config sets "vendored": "ok" (or "warn" with an ' +
        'unresolved alias, a wrong config value or an unreadable fingerprint), with `vendored` ({ dirs, unresolved, problems, ' +
        'registry: { commit, date }, matched: [{ file, component, share }], own: [{ file, reason }] }) — which vendored files ' +
        'match the bundled shadcn registry fingerprint and which are judged as the project\'s own code, and why. A `review-notes` check is appended ONLY when the identity\'s own `# … REVIEW` ' +
        'notes disagree with that rule (an identity written by an older dna keeps its notes until ' +
        '`dna start --force`): "warn", with `reviewNotesStale` ({ total, extra, missing } — `extra` ' +
        'the entries { rule, name } that carry REVIEW the rule would not give, `missing` those that lack ' +
        'the REVIEW it would give); these are the entries on which the next `dna start --force` reports a REVIEW ' +
        'change (`REVIEW note added` / `removed`, or `REVIEW → decided` when a ds-lint-ignore with a reason ' +
        'decides the value), except entries of `from` other than `code` in the spacingObserved and ' +
        'fontSizeObserved blocks, which are not compared; `fix` is `dna start --force`. A `decisions` check is appended ONLY when a recorded decision drifted: ' +
        '"warn" with `decisions` ({ total, counts, items, ledger, notChecked }); each item is { kind, where, ' +
        'what, brief, fix, … } — `where` is the file:line of an ignore comment, the config key of an allow ' +
        '(`ds-lint.config.json rules["ghost-tokens"].allow "x"`) or the ledger line (`.dna/decisions.jsonl:9`). ' +
        'Kinds: "stale-allow" (a ghost-tokens allow for a token that is used now — `usedAt` { file, line, by? } — ' +
        'so it protects nothing and would hide the token going unused again; the usage evidence is ' +
        'ghost-tokens\' own), "inert-allow" (one ghost-tokens never reads: `why` "theme-config" — the theme ' +
        'config `referencedBy` references the token, e.g. `hsl(var(--x))`, which counts as use — or ' +
        '"not-declared" — no token source declares it; keys are bare names, `bareName` set when the key ' +
        'was written `--x`), "unrecorded-allow" (an allow that applies with no decision in the ledger: a ' +
        'ghost-tokens allow `dna check --audit` records, or an allowedFamilies family `dna allow family ' +
        '<name> --why` records), "old-ledger-allow" (#723: such an allow whose decision is in the ledger a ' +
        'config\'s old `ledgerDir` / `decisionsFile` names, which dna no longer reads — `oldLedger` the file; ' +
        '`dna ledger copy` copies it), "idle-ignore" (a ds-lint-ignore comment that suppresses nothing — no ' +
        'finding dna_check raises and no usage of a value `dna start` recorded from usage; `unknownRules` ' +
        'when it names no rule), "alias-ignore" (learned engine: one that still applies through an old value ' +
        'rule\'s name — `oldRules` — which the engine honours as an alias of off-system-near-miss / ' +
        'unusual-value on that rule\'s axes; the fix is the verdict rule\'s name in its place), "unreasoned-ignore" (one with no reason that still applies: `suppressed` ' +
        'findings now, `decides` usages of observed values; from 0.3.0 it will no longer suppress), ' +
        '"unreasoned-allow" (a ghost-tokens allow with no reason), "orphaned-ignore" (a ledger ignore entry, ' +
        '`ledgerLine`, whose comment is gone: `why` "file-gone", "not-scanned" or "comment-gone"). The ' +
        'allows of a rule that is "off" are not judged. `notChecked` names what could not be looked at ' +
        '(`files` whose ignores were not checked — unreadable, unparseable, or of a type no resolver reads, ' +
        'e.g. .vue, while holding a ds-lint-ignore — `usageFiles` of the ghost-tokens usage scan not read, an ' +
        'unreadable `ledger`, `malformedLedgerLines` left out — dna_check names those — and `allowsNotDecided`, ' +
        'ghost-tokens allows `[{ key, token, where, classes, stem }]` whose token appears only in classes ' +
        'with a size-like Tailwind 4 theme stem (bg-lg for --color-lg): doctor does not ask Tailwind whether it ' +
        'makes them from the colour, dna_check with audit does). Read-only: dna never ' +
        'edits the ledger, the config or the code for these. "unknown" (with `decisions`, total 0) when ' +
        'nothing drifted among what was read but something in `notChecked` other than malformedLedgerLines ' +
        'was not read; absent when nothing drifted and everything was read. ' +
        'An `allow-scope-pairs` check ("ok", information) is appended ONLY when a value a scoped `dna allow` holds is also ' +
        'recorded from usage for every file: `allowScopePairs` ([{ rule, value, in, alsoHeldBy }]). ' +
        'An `unused-tokens` check is appended ONLY on the learned engine (where `dna_check` no longer reports ' +
        'ghost-tokens): "ok" (information, no fix) with `unusedTokens` ({ total, unused: ["--x"], stemOnly?, notRead?, themeConfigNotRead? }) — ' +
        'the custom properties the token sources declare that nothing dna reads uses (Tailwind is not asked: ' +
        '`stemOnly` are used only in classes read through a size-like theme stem; `themeConfigNotRead`: a token only the unread theme config uses is listed), or "unknown" when the list could not be made. ' +
        'A `pinned-values` check is appended ONLY when an identity entry whose `from` is not `code` and ' +
        'that no seed rule governs (`dna allow`, `figma`, `design`, any hand-recorded value — `dna start ' +
        '--force` keeps it as recorded; a seed-governed entry is re-derived and never listed) holds a value ' +
        'the code does not declare: "warn" with `pinnedValues` ({ pinned: [{ rule, name, axis, pinned, ' +
        'from, at, declared, source, file, context?, line?, resolves?, pinnedMatches? }], notCompared }) — ' +
        'the axes the --force shadow line compares: palette (a custom property — `declared` the ' +
        'definition `dna start` reads, tokenScopes then the last one outside the dark-mode variant, at ' +
        'file:line, `pinnedMatches` the other declaration the pinned value is — or a DTCG colour token), ' +
        'type (a theme fontSize key, a DTCG type token or a --font-size-* custom property, by px) and ' +
        'radius (a DTCG radius token); the fix ' +
        'is `from: code` plus `dna start --force` to record the code\'s value, or a new pinned value, or a ' +
        'change to the declaration. "unknown" when a declaration read holds a preprocessor interpolation ' +
        '(`notCompared`) or the model could not be built. `dna_check` carries the same `pinnedValues`. ' +
        'An `identity-health` check is appended ONLY when the recorded ' +
        'identity has a health note or the ds-lint config sets `identityHealth`: advisory ' +
        'notes about the shape of the identity, read from the identity alone — "warn" with ' +
        '`identityHealth` ({ configured, thresholds: { typeStepGap, maxTypeSteps, minTextSize, ' +
        'maxAlphaLevels, alphaGap, maxFontFamilies }, overridden: [{ key, value, default }], notes, acknowledged: [{ id, ' +
        'kind, reason }], problems, alphaSkipped }), "ok" when every note is acknowledged ' +
        'with a reason in the config. A note is { id, kind: "type-scale", stepCount, tooMany, ' +
        'steps: [{ px, origin: "adopted" | "declared" | "observed", names, count, prior? }] ' +
        '(`prior: true` when the count was carried from a prior scan), clusters ' +
        '(runs of sizes within typeStepGap px of the next), suggestion: { scale, folds: ' +
        '[{ into, from }], stillTooMany } | null (null when nothing is folded: no run, or ' +
        'no run with a usage count to choose by; a size at or above minTextSize is kept ' +
        'before one below it) }, { id, kind: "small-text", minTextSize, ' +
        'steps } or { id, kind: "alpha-cluster", color, tooMany, near, levels: [{ alpha, names }], ' +
        'notCounted } (one colour with more than maxAlphaLevels translucent levels — `tooMany` ' +
        '— or with levels within alphaGap of each other — `near`, the runs (an 8-digit hex ' +
        'is compared by its alpha as written, and named by two decimals); alpha 1 and 0 are ' +
        'not levels and sit in `notCounted`), or { id, kind: "font-families", ' +
        'maxFontFamilies, families: [{ family, names }] } (the identity\'s `fonts` block ' +
        'holds more than maxFontFamilies families). A ' +
        'suggestion is text for a human: dna never applies it, and nothing here is a ' +
        'finding. To stop a note repeating, add { id, reason } to ' +
        '`identityHealth.acknowledge`; `problems` names every part of that key that does ' +
        'nothing (no reason, an id matching no current note, a malformed threshold). ' +
        'With no identity yet the check appears only when the `identityHealth` key itself ' +
        'is malformed ("warn", the problems in `detail`, no `identityHealth` field). ' +
        'A `contrast` check is appended ONLY when the identity has a hand-written `pairs` ' +
        'block (text/background pairs of palette names): "warn" while a pair is below its WCAG ' +
        '2.x AA threshold, is not checked (a name not in the palette, a colour dna does not ' +
        'convert — color-mix(), light-dark(), a "none" channel, a color() space other than srgb ' +
        'and display-p3 —, a translucent background, or a translucent foreground with a side ' +
        'out of sRGB gamut) or the block is malformed (oklch(), oklab(), lch(), lab(), hwb() ' +
        'and color(srgb|display-p3 …) are measured from CIE XYZ, for comparison only), "ok" when every ' +
        'pair passes; with `contrast` ({ pairs: [{ fg, bg, use, min, standard, reason, fgValue, ' +
        'bgValue, ratio, composited, status: "pass" | "fail" | "not-checked", why, outOfGamut? }], problems, ' +
        'counts: { total, pass, fail, "not-checked" } }; `outOfGamut` (["fg"], ["bg"] or both) is present ONLY on ' +
        'a measured pair with a colour outside sRGB — the ratio is from XYZ Y, unchanged, and a screen may show a ' +
        'clipped colour; the `fix` of a pair not checked for one of the newer reasons names the forms dna compares). Advisory — dna never edits anything. ' +
        'An `unscanned-styles` check is appended ONLY when a style-bearing file is neither ' +
        'checked nor a source for the identity, or the ds-lint config sets `unscannedStyles`: ' +
        'files `dna check` does not lint AND `dna start` does not read for the identity ' +
        '(outside includePaths, under excludePaths, or of a type with no resolver, e.g. ' +
        '.html), and — with no usable typescript — JS/TS files in scope, listed with the ' +
        'reason "the resolver for <ext> is unavailable" (<ext> is the file\'s own extension, e.g. .tsx or .js; their style values are read by ' +
        'neither tool; `dna start` still reads their `var()` references, except a .mjs/.cjs/.mts/.cts file under a dist, build or dot directory; the `fix` names ' +
        'what to install) — "warn" with `unscannedStyles` ({ configured, source: ' +
        '"git" | "walk" (where the file list came from), gitError, unreadableDirs, ' +
        'projectFiles, candidates, examined, notExamined, limits: { maxFiles, maxFileBytes }, ' +
        'nestedRepos (nested repositories and submodules git names without listing their files — not looked at), ' +
        'files: [{ path, kind: "markup" | "stylesheet" | "script", counts, reasons, group }] ' +
        '(every file; `group` is the directory it is summarised under in the text, or null), ' +
        'groups: [{ path, files, counts, reasons, also: [{ reason, files }], fallback }] (one ' +
        'per directory with no includePaths entry in, at or above it, or under an excludePaths entry, holding two or more stylesheet/script files), ' +
        'notRead: [{ path, kind, why, reasons }], acknowledged: [{ path, by, reason }], ' +
        'problems }), "ok" when every file is acknowledged with a reason. `counts` are text-' +
        'pattern counts (styleBlocks, styleAttrs, declarations, pxLiterals, colorLiterals, ' +
        'stylesheetLinks, fontLinks, fontImports, fontFaces), not parsed values; `reasons` ' +
        'says why the file is not checked. A file whose only style signal is a <link> is ' +
        'not listed. No style value from these files enters the identity or is ' +
        'checked (the unavailable-resolver JS/TS files above are the one case where `dna start` ' +
        'still reads `var()` references, and not all of those), and `dna_check` says nothing about them. To stop a file repeating, add ' +
        '{ path, reason } (a file or a glob) to `unscannedStyles.acknowledge`. ' +
        'With no identity yet the check appears only when the `unscannedStyles` key itself ' +
        'is malformed ("warn", the problems in `detail`, no `unscannedStyles` field). ' +
        'A `scan-paths` check is appended ONLY when an includePaths or excludePaths entry ' +
        'cannot work: always "warn", with `scanPathProblems` (one sentence per entry that ' +
        'is ignored — empty or not a string —, resolves outside the project root, is an include entry under an exclude entry, is an exclude entry that is the project root, or does not exist — entries are literal paths, a glob is not expanded — or per include ' +
        'entry inside node_modules, which is never a source), and ONLY when a tokenSources entry dna cannot read ' +
        '(not a string, a NUL character, an unclosed "[", an absolute path — whose sentence ends with the entry to write instead) — one sentence each, `tokenSources <entry> is not a string — not read` or ' +
        '`tokenSources "<entry>" is not a pattern dna reads (<why>) — not read`; such an entry matches nothing and the other entries are read. ' +
        'It also names an includePaths, excludePaths or tokenSources entry that matches only because the file system ignores case (macOS): ' +
        'named with its spelling on disk (`… matches <on disk> only because this file system ignores case — … write it as <on disk>`), as git compares names with their case (an include or tokenSources entry is still read; an exclude entry excludes no file spelled as on disk). ' +
        'And a tokenSources entry the config lists that matches no file (`tokenSources "<entry>" matches no file — no token is read through it`; `tailwind.config.*` is never named, and the built-in `src/**/*.css` only when a config file lists it itself). ' + // generic-ok: names the built-in defaults
        'A `provenance-seed` check is appended ONLY when the configured provenanceSeed cannot be used: ' +
        '"warn" when that file does not exist (no seed rule is applied), "missing" when it is a ' +
        'directory, cannot be read, runs through a file, or the key holds something that is no path ' +
        '(a number, an object, …); `provenanceSeed` ({ path, problem: "missing" | "not-a-file" | ' +
        '"unreadable" | "blocked" | "not-a-path", detail?, outside? }) carries it — `outside` (the real path, symlinks ' +
        'followed) when a missing seed file is outside the project, which `dna allow` will not create. ' +
        'Also returns `summary` ({ ok, warn, missing, unknown } counts). ' +
        'Read-only and advisory: this never fixes anything or writes anything — use the ' +
        '`fix` field to make the actual change with your own tools.',
      {
        cwd: z.string().optional().describe('Absolute path to the project root to inspect. Defaults to the MCP client workspace root, else the server process cwd.'),
        execConfig: z.boolean().optional().describe(EXEC_CONFIG_DESCRIPTION),
        engine: z.string().optional().describe(ENGINE_DESCRIPTION),
        config: z.string().optional().describe('ds-lint config path (relative to the project root) to read the `rules` line from, exactly as `dna_check`\'s `config` does. Omitted reads the default ds-lint.config.json (missing is fine — built-in defaults). Passed explicitly and not found: the `rules` check reports status "missing" naming the path, never a silent fallback to defaults.'),
      },
      async ({ cwd, config, execConfig, engine }) => withExecConfig(execConfig, async () => {
        const engineError = engine === undefined ? null : engineProblem(engine) // #544
        if (engineError) return { content: [{ type: 'text', text: JSON.stringify({ status: 'error', message: `${engineError} — nothing was run` }, null, 2) }] }
      return withEngine(engine, async () => {
        const root = cwd || (await getContext()).root // an explicit cwd never asks the client for roots (#287)
        const result = await runDoctor({ root, configPath: config })
        return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] }
      })
      })
    )
  },
}
