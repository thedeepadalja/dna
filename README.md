# dna

Issues and feedback for [`@calibrate-ds/dna`](https://www.npmjs.com/package/@calibrate-ds/dna), a pre-commit check that keeps AI-written UI on your design system.

dna reads your own code (CSS custom properties, design token files, your Tailwind theme and the values your code already uses), records it as `.dna/identity.yaml`, and checks each change against it on your machine. It is not an AI model and makes no model calls.

```
npm i -D @calibrate-ds/dna
npx --no @calibrate-ds/dna init
```

The full documentation is the package README on npm.

## Report a block you think is wrong

This is the feedback that helps most. [Open a "false block" issue](../../issues/new?template=false-block.md) with:

- the dna version (`npx --no dna --version`),
- the finding line dna printed,
- the line of code it flagged, and why you think it is right.

You do not need to share your project. A few lines of the file and your theme's relevant tokens are enough.

## Other bugs

[Open a bug report](../../issues/new?template=bug.md). Please include `npx --no dna doctor` output.

## Security

Do not open a public issue for a security problem. Use [private vulnerability reporting](../../security/advisories/new). See [SECURITY.md](SECURITY.md).

## Licence

The package is source-available under FSL-1.1-MIT (the `LICENSE` file ships in the npm package). You can use it in your own projects, commercial ones included. It doesn't allow using dna's code to build a competing product. Each version becomes MIT two years after its release.
