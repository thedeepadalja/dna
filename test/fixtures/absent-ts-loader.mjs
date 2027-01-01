/**
 * Companion to fake-ts-loader.mjs: simulates `typescript` being ABSENT (rather than
 * present-but-incompatible) by making the specifier resolve to a module that throws on
 * evaluation, so `loadTypescript()`'s try/catch takes its existing absent-peer branch.
 * Used as the regression guard for the "typescript absent → CSS-only mode" acceptance
 * criterion (already-correct behavior, confirmed unaffected by the ts-capability.mjs
 * refactor).
 */
export async function resolve(specifier, context, nextResolve) {
  // #611: dna imports its own typescript by the file URL it checked, so that URL is shadowed too
  if (specifier === 'typescript' || /\/node_modules\/typescript\/lib\/typescript\.js$/.test(specifier)) {
    return { url: new URL('./absent-ts-module.mjs', import.meta.url).href, shortCircuit: true }
  }
  return nextResolve(specifier, context)
}
