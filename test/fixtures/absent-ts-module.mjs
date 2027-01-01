// Throws on evaluation, so `import('typescript')` rejects — simulating the module
// being genuinely absent (the case the original try/catch already handled correctly).
throw new Error('simulated: typescript not installed')
