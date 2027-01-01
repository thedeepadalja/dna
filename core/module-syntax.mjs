/**
 * The ONE answer to "did Node refuse this file because it is ES-module syntax and Node
 * read it as CommonJS?" — read from the SyntaxError Node raises.
 *
 * Two places ask it, and they must not disagree (design-law test 4): `importConfig`
 * (core/model.mjs), which on that refusal retries the config in memory (#260), and
 * `refusedAsCommonJs` (core/config-import.mjs), which recognises a dependency that
 * `require()`s the config back (#261). Until #279 each held its own copy, and both knew
 * only the `import` / `export` statement forms.
 *
 * Issue #279 (item 5) — a module-only construct is not always a statement. A config whose
 * FIRST such construct is a top-level `await` or `import.meta` is refused with V8's message
 * for that construct, and was reported as a `config-load-error` instead of being retried:
 *   - `import` / `export` statements: `Cannot use import statement outside a module`,
 *     `Unexpected token 'export'` (the wording has drifted across Node majors, hence the
 *     loose quote);
 *   - top-level `await`: `await is only valid in async functions and the top level bodies
 *     of modules`;
 *   - `import.meta`: `Cannot use 'import.meta' outside a module`.
 * These are exactly the constructs Node's own module-syntax detection (Node 22) treats as
 * "this is a module". A file that is broken as a module too still fails, with V8's message
 * for the module form of the text.
 */
export const MODULE_SYNTAX_RE = /Cannot use import statement outside a module|Unexpected token ['"]?(?:export|import)['"]?|await is only valid in async functions and the top level bodies of modules|Cannot use 'import\.meta' outside a module/

/** True when `err` is Node refusing ES-module syntax in a file it read as CommonJS. */
export function isModuleSyntaxRefusal(err) {
  return err instanceof SyntaxError && MODULE_SYNTAX_RE.test(String(err?.message ?? ''))
}
