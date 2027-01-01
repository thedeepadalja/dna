#!/usr/bin/env node
/**
 * Issue #679 — a printed `dna allow family <name>` command states that it allows every shade.
 *   [unit]    allowScope / allowCommand; [check] the finding line; [resolve] the text and the MCP entry
 */
import { allowCommand, allowScope } from '../core/near-match.mjs'
import { withAllow, formatResolve } from '../core/resolve.mjs'
import { runnable } from '../core/invocation.mjs'

let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`); if (detail) console.log(`      ${detail}`) } else console.log(`  ✓ ${msg}`) }

console.log('\n[unit] the scope')
expect(allowScope('family', 'red') === 'allows every red-* shade', 'family red → allows every red-* shade')
expect(allowScope('color', '#fff') === null && allowScope('spacing', 7) === null, 'a one-value axis has no scope')
expect(allowScope('family', 'Red-600') === null, 'no safe command, no scope')
expect(allowCommand('family', 'red') === 'dna allow family red --why "<reason>"', 'the command itself stays shell-safe and unchanged')

console.log('\n[resolve] the entry and the text')
const entries = withAllow([['family', 'red'], ['spacing', 7]]).allow
expect(entries[0].scope === 'allows every red-* shade' && !('scope' in entries[1]), 'the MCP entry for a family has `scope`; others do not', JSON.stringify(entries))
expect(formatResolve({ status: 'not-a-token', value: 'x', allow: entries }).split('\n').includes('    dna allow family red --why "<reason>" — allows every red-* shade'), 'the resolve text prints the scope after the command')
expect(runnable('(or dna allow family red --why "<reason>" — allows every red-* shade)', '/p', '/p/node_modules/@calibrate-ds/dna') === '(or npx --no @calibrate-ds/dna allow family red --why "<reason>" — allows every red-* shade)', 'npx prefixing still works with the scope text')

console.log(failures ? `\n✗ family-scope-679 — ${failures} failure(s)` : '\n✓ family-scope-679')
process.exit(failures ? 1 : 0)
