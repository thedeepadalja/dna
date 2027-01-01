/**
 * Node ESM loader hook: redirects the bare specifier `typescript` to
 * fake-ts-module.mjs, so a child process can be made to see a `typescript` install
 * that is present but API-incompatible (TypeScript 7's shape) WITHOUT touching the
 * real node_modules/typescript used by the rest of the test suite. Registered directly
 * via `node --experimental-loader ./fixtures/fake-ts-loader.mjs` (NOT `--import` +
 * `module.register()` — that flag needs Node 18.19.0/20.6.0+, newer than this
 * package's declared floor of 18.17.0; `--experimental-loader` works there).
 */
export async function resolve(specifier, context, nextResolve) {
  // #611: dna imports its own typescript by the file URL it checked, so that URL is shadowed too
  if (specifier === 'typescript' || /\/node_modules\/typescript\/lib\/typescript\.js$/.test(specifier)) {
    return { url: new URL('./fake-ts-module.mjs', import.meta.url).href, shortCircuit: true }
  }
  return nextResolve(specifier, context)
}
