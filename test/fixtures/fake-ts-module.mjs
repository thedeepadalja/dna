/**
 * Simulates TypeScript 7's module shape as described in issue #89: the import
 * resolves to something TRUTHY (a real object, a real default export) but WITHOUT the
 * classic namespace API surface (`ScriptTarget`, `createSourceFile`, ...) every call
 * site in this package depends on. Used by fake-ts-loader.mjs to shadow the real
 * `typescript` specifier for the incompatible-but-present fixture.
 */
export default { version: '7.0.0-fake' }
