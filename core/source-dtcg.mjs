/**
 * Issue #520 (M2-3, ADR-0006 §1) — W3C design token (DTCG) files as a SYSTEM SOURCE (#328): the
 * JSON / `.tokens` token files among the token sources (core/system-sources.mjs has the contract
 * and the registry). The reader itself is `readDtcgSources` (core/dtcg.mjs), unchanged; this is
 * the one module that calls it — `buildModel`, `dna start`'s starter discovery (token modes) and
 * `dna doctor` reach it through here.
 */
import { readDtcgSources, DTCG_FILE_RE } from './dtcg.mjs'

/** Issue #520 — the DTCG system source (contract: core/system-sources.mjs). `opts.files`: the
 *  token sources, absolute; the JSON token files among them are read (`DTCG_FILE_RE`), in the
 *  order `cfg.tokenSources` (`opts.cfg`) decides. `opts.cfg` is the config (`tokenAxes`,
 *  `tokenSources`). Synchronous. → `{ declared, modes, notes, outcome }`:
 *    - `declared`: every token read (`readDtcgSources(…).tokens`, the same records: `{ name,
 *      path, file, type, axis, … }`), file order then document order;
 *    - `modes`: files that are two modes of one token set (`.modes`);
 *    - `notes`: every file not read and every token not recorded (`.skips`, the same array:
 *      `buildModel` adds the conflicts with CSS custom properties and the theme to it);
 *    - `outcome`: the reader's whole record (`{ tokens, skips, alsoDeclared, modes, files,
 *      tokenAxes }`) — the model's `dtcg`. */
export const DTCG = Object.freeze({
  id: 'dtcg',
  detect: (root, { files = [] } = {}) => files.some((f) => DTCG_FILE_RE.test(f)),
  load(root, { files = [], cfg = {} } = {}) {
    const d = readDtcgSources(files.filter((f) => DTCG_FILE_RE.test(f)), root, cfg)
    return { declared: d.tokens, modes: d.modes, notes: d.skips, outcome: d }
  },
})
