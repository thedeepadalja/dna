// Issue #454 — the minimal lint step of `npm test` (`check:lint`). Only rules that find real
// mistakes (a name that is not defined, code that cannot run, a key written twice); no style
// rules. Run by scripts/check-lint.mjs and test/lint.test.mjs.
//
// ESLint is pinned to 8.57.1 (exact) on purpose: this package supports Node >=18.17, and
// ESLint 9 needs Node ^18.18 and ESLint 10 needs Node ^20.19, so neither can run the step on
// the oldest supported Node. 8.57 reads this flat config.

// Node globals, written out so the config needs no `globals` package.
const nodeGlobals = Object.fromEntries([
  'process', 'console', 'Buffer', 'global', 'globalThis', 'setTimeout', 'clearTimeout',
  'setInterval', 'clearInterval', 'setImmediate', 'clearImmediate', 'queueMicrotask',
  'structuredClone', 'URL', 'URLSearchParams', 'TextEncoder', 'TextDecoder', 'AbortController',
  'AbortSignal', 'Event', 'EventTarget', 'fetch', 'performance', 'atob', 'btoa',
].map((name) => [name, 'readonly']))
const commonjsGlobals = Object.fromEntries(['require', 'module', 'exports', '__dirname', '__filename'].map((name) => [name, 'readonly']))

const rules = {
  'no-undef': 'error',
  'no-unused-vars': ['error', { args: 'after-used', argsIgnorePattern: '^_', caughtErrors: 'all', caughtErrorsIgnorePattern: '^_', ignoreRestSiblings: true }],
  'no-unreachable': 'error',
  'no-dupe-keys': 'error',
  'no-dupe-args': 'error',
  'no-func-assign': 'error',
  'no-import-assign': 'error',
  'no-self-assign': 'error',
  'no-unsafe-finally': 'error',
  'valid-typeof': 'error',
}

export default [
  // test/fixtures/lint holds the deliberately broken files test/lint.test.mjs lints on purpose.
  // figma/extract-sections.js is pasted into a Figma eval context as the body of an async
  // function (top-level `return`/`await`), so it does not parse as a module on its own.
  { ignores: ['node_modules/**', 'test/fixtures/lint/**', 'figma/extract-sections.js'] },
  {
    // The functions handed to page.evaluate() run in the browser, where these exist.
    files: ['render/rendered.mjs'],
    languageOptions: { ecmaVersion: 2023, sourceType: 'module', globals: { ...nodeGlobals, document: 'readonly', getComputedStyle: 'readonly', CSS: 'readonly' } },
    rules,
  },
  {
    files: ['**/*.mjs', '**/*.js'],
    languageOptions: { ecmaVersion: 2023, sourceType: 'module', globals: nodeGlobals },
    rules,
  },
  {
    files: ['**/*.cjs'],
    languageOptions: { ecmaVersion: 2023, sourceType: 'commonjs', globals: { ...nodeGlobals, ...commonjsGlobals } },
    rules,
  },
]
