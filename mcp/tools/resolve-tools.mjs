/**
 * dna_resolve — the value→token reverse-lookup as structured MCP data, the proactive
 * counterpart to `dna_check` (issue #147).
 *
 * Where `dna_check` is reactive ("you wrote this literal, here's the token you should
 * have used"), `dna_resolve` is proactive: given a raw value pulled from a design frame,
 * it returns the identity's token for it BEFORE the literal is written, so an authoring
 * agent can write in the token vocabulary first pass.
 *
 * Library-call, not shell-out — same rationale as check-tools.mjs/similar-tools.mjs: this
 * calls the exact same `runResolve` the `dna resolve` CLI command calls
 * (packages/dna/core/resolve.mjs), which reuses the model's existing reverse-lookup maps
 * (no second normalizer). No console-scraping is needed here: `runResolve` already returns
 * fully structured data.
 *
 * Detector only — this tool (and everything it calls) never writes anything; it returns a
 * token name for the calling agent to author with, using its own edit tools.
 */
import { z } from 'zod'
import { withExecConfig, EXEC_CONFIG_DESCRIPTION } from '../../core/exec-config.mjs'
import { withEngine, engineProblem, ENGINE_DESCRIPTION } from '../../core/engine.mjs'
import { runResolve } from '../../core/index.mjs'

/** @type {import('../registry.mjs').MCPToolGroup} */
export const resolveToolGroup = {
  name: 'resolve',
  register(server, getContext) {
    server.tool(
      'dna_resolve',
      "Reverse-lookup a raw design value to this project's identity token(s). Given a " +
        'colour (hex like #2E7D32, or rgb()/rgba()/hsl()/hwb()/oklch()/oklab()/lch()/lab()/' +
        'color()) or a length (e.g. 16px, 1rem), returns ' +
        'the matching identity token name(s), labeled by axis — a value that is on multiple ' +
        'scales (e.g. both a spacing step and a radius step) reports ALL of them, never ' +
        'silently one; a size held by several type, radius or spacing tokens (or a font family held by several `fonts` entries) reports EVERY holder, one match each, sorted by name; a colour held by several palette entries (e.g. `card` and `popover`, stored as hex, an opaque 8-digit hex, hsl(), or rgb() with commas or spaces) reports EVERY name, sorted; a translucent value (rgba(…, 0.5), #rrggbb80) is not the opaque colour. Call this BEFORE writing a raw literal pulled from a design/frame, so ' +
        "you author with the project's token instead of a hardcoded value. Tri-state and " +
        'honest: `resolved` (with matches), `not-a-token` (a well-formed value that simply ' +
        "isn't in the identity), `no-identity` (run " +
        '`dna start` first), or `invalid` (not a recognizable colour/length). When the ' +
        'identity has a `fonts` block, a font family name ("Alpha Sans", quoted or not) ' +
        'resolves too, on the `font` axis, to the entry that holds it. The proactive ' +
        'counterpart to dna_check. A length is also looked up in the CSS custom properties of the token ' +
        'sources: each one holding it is a match with its real name as "token" ("--space-2"), "value" as ' +
        'the stylesheet writes it, "context" (the selector it is declared in) and, when another ' +
        'definition gives it another value, "otherValues" ([{ value, context }]); its "axis" is null ' +
        'when its name does not say what the length is for. A length only seen in usage carries ' +
        '"seenInUsage" (the axes) and has no token name: its matches, if any, have "token": null, and a ' +
        'label dna generated for it is never returned. That length, and one that is `not-a-token`, carries "checkFlags": "yes" when dna_check reports that literal as ' +
        'spacing, a type size and a radius alike, "no" when as none of them, "depends" when it turns on ' +
        'the property, the way it is written or the file. May carry "configLoad" ([{ file, reason, detail }], ' +
        'reason "config-load-error" or "config-not-read") when a tailwind.config.* among ' +
        'the token sources was not read: the answer then covers only what ' +
        '.dna/identity.yaml records, and a value only that config declares comes back ' +
        '`not-a-token`. A colour or length answered `not-a-token` carries "near": what it ' +
        'is close to, as a hint (never a match). "near.color": the palette tokens within ' +
        'CIEDE2000 ΔE of nearMatch.colorDeltaE (ds-lint config, default 2) — at most 3, ' +
        'nearest first then by name, { token, value, deltaE (one decimal), roles } where ' +
        'roles come ONLY from the identity\'s declared pairs: ({ as: fg | bg, fg, bg, use, ' +
        'ratio, status, text }, e.g. "declared as text on paper, 4.52:1"), never from a ' +
        'token\'s name; "matches": [] means no token is within the threshold (no nearest-' +
        'anyway guess) — of the "comparedCount" tokens compared; "notCompared" lists palette entries that were not compared (has ' +
        'alpha, or a form dna does not compare: a "none" channel, color-mix(), light-dark(), a ' +
        'color() space other than srgb and display-p3); opaque hex, rgb(), hsl(), hwb(), ' +
        'oklch(), oklab(), lch(), lab(), color(srgb …) and color(display-p3 …) are compared, ' +
        'converted to CIE Lab D65 by the CSS Color 4 formulas FOR COMPARISON ONLY (the value ' +
        'returned is the token\'s own string, never a hex; an out-of-sRGB-gamut colour is ' +
        'measured unclipped); { compared: false, reason } when the ' +
        'value itself is not compared (e.g. "has alpha"). "near.spacing" / "near.type": the ' +
        'scale steps within nearMatch.lengthPx (default 2) px, { px, tokens, distance } (distance in px, rounded as the px are printed). ' +
        '"closest" (#666), on a not-a-token value with no token within the threshold: the closest tokens ' +
        'anyway (colours only within ΔE 10; none when the identity has nothing close), marked as not near — "closest.color": { matches: [{ token, value, deltaE, roles }], more }; ' +
        '"closest.spacing" / "closest.type": { steps: [{ px, tokens, distance }], more } — prefer the ' +
        'nearest token when it fits, and never swap a semantic colour (error, success) for an unrelated one to ' +
        'pass. "allow" (#666): [{ axis, command, scope? }] — "scope" (#679) says what a command covers beyond its one value (a family allows every shade); the exact `dna allow <axis> <value> [--as "<name>"] --why "<reason>"` ' +
        'command (the value quoted for a shell) that records the value as a deliberate exception; run it only when the ' +
        'spec value is deliberate, and say so in the commit. '+
        '"nearMatchProblems" names a nearMatch config value that is not used (the default ' +
        'is). Detector only: never edits source, config, or anything ' +
        'outside .dna/ — use the returned token name to author with your own tools.',
      {
        value: z.string().describe('The raw value to resolve: a colour (hex, rgb()/rgba(), hsl()/hsla(), hwb(), oklch(), oklab(), lch(), lab(), color()), a length (Npx/Nrem), or one font family name. Note: an exact match does no colour-space conversion — an oklch() value and its hex twin are different values; only the near-match hint ("near") converts, for comparison only: hex, rgb(), hsl(), hwb(), oklch(), oklab(), lch(), lab(), color(srgb …) and color(display-p3 …).'),
        execConfig: z.boolean().optional().describe(EXEC_CONFIG_DESCRIPTION),
        engine: z.string().optional().describe(ENGINE_DESCRIPTION),
        cwd: z.string().optional().describe('Absolute path to the project root to resolve against. Defaults to the MCP client workspace root, else the server process cwd.'),
      },
      async ({ value, cwd, execConfig, engine }) => withExecConfig(execConfig, async () => {
        const engineError = engine === undefined ? null : engineProblem(engine) // #544
        if (engineError) return { content: [{ type: 'text', text: JSON.stringify({ status: 'error', message: `${engineError} — nothing was run` }, null, 2) }] }
      return withEngine(engine, async () => {
        const root = cwd || (await getContext()).root // an explicit cwd never asks the client for roots (#287)
        const result = await runResolve({ root, value })
        const payload = {
          status: result.status,
          value: result.value,
          ...(result.normalized != null ? { normalized: result.normalized } : {}),
          matches: result.matches,
          ...(result.message != null ? { message: result.message } : {}),
          ...(result.seenInUsage ? { seenInUsage: result.seenInUsage } : {}), // #756
          ...(result.checkFlags ? { checkFlags: result.checkFlags } : {}), // #756
          // Issue #261 — present only when a theme config among the token sources was
          // not read: `[{ file, reason: 'config-load-error' | 'config-not-read', detail }]`.
          ...(result.configLoad?.length ? { configLoad: result.configLoad } : {}),
          // Issue #367 — on a `not-a-token` colour or length only: what it is near
          // (core/near-match.mjs), and a `nearMatch` config value that is not used.
          ...(result.near ? { near: result.near } : {}),
          ...(result.closest ? { closest: result.closest } : {}), // #666
          ...(result.allow ? { allow: result.allow } : {}), // #666
          ...(result.nearMatchProblems?.length ? { nearMatchProblems: result.nearMatchProblems } : {}),
        }
        return { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }] }
      })
      })
    )
  },
}
