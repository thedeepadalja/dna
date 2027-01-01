/**
 * Node ESM loader hook (issue #521): redirects the bare specifier `typescript` to
 * counting-ts-module.mjs, which is the real typescript with `createSourceFile` counted per file,
 * so a child process can say how many times each source file was parsed. Registered with
 * `node --experimental-loader` like fake-ts-loader.mjs (works on this package's Node floor).
 */
export async function resolve(specifier, context, nextResolve) {
  // #611: dna imports its own typescript by the file URL it checked, so that URL is redirected too
  // (the counting module loads the real one with require, which this hook does not see)
  if (specifier === 'typescript' || /\/node_modules\/typescript\/lib\/typescript\.js$/.test(specifier)) {
    return { url: new URL('./counting-ts-module.mjs', import.meta.url).href, shortCircuit: true }
  }
  return nextResolve(specifier, context)
}
