#!/usr/bin/env node
// Bump @calibrate-ds/dna's own version and add a CHANGELOG.md entry headed `not published`.
//
// The heading carries no date (issue #355): a version's date is the day it reached npm
// (UTC, from `npm view @calibrate-ds/dna time --json`), and publishing happens after the
// bump. On publish day, replace `not published` in the heading with that date (MAINTAINERS.md,
// "Release dates in the CHANGELOG"); test/changelog-format.test.mjs checks the format.
//
// Touches ONLY package.json and CHANGELOG.md.
//
// It does NOT run `npm publish`. Publishing stays a manual, explicit,
// founder-approved step.
//
// Usage:
//   node scripts/bump-version.mjs <version> [--summary "text"] [--note "bullet"]... [--yes]
//
//   <version>            Target semver, e.g. 0.2.47. Must be a real version bump
//                         (strictly greater than the current one).
//   --summary "text"     One-line summary paragraph for the new CHANGELOG section
//                         (shown under the "## X.Y.Z — not published" heading, matching the
//                         existing entries' format). Optional.
//   --note "bullet"      A single CHANGELOG bullet point. Repeatable. If omitted,
//                         a single TODO placeholder bullet is inserted instead —
//                         fill it in by hand before committing.
//   --yes                Actually write the changes. Without this flag the script
//                         only prints a dry-run preview of both file diffs and
//                         makes no changes on disk.
//
// Examples:
//   node scripts/bump-version.mjs 0.2.47 --note "Fixed X" --note "Added Y"
//   node scripts/bump-version.mjs 0.2.47 --note "Fixed X" --yes

import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = path.resolve(__dirname, "..");
const PKG_JSON_PATH = path.join(PKG_ROOT, "package.json");
const CHANGELOG_PATH = path.join(PKG_ROOT, "CHANGELOG.md");

function usageError(message) {
  console.error(message);
  console.error("");
  console.error(
    'Usage: node scripts/bump-version.mjs <version> [--summary "text"] [--note "bullet"]... [--yes]'
  );
  process.exit(1);
}

function parseArgs(argv) {
  const args = { version: null, summary: null, notes: [], yes: false };
  const rest = [...argv];
  const positional = [];

  while (rest.length > 0) {
    const arg = rest.shift();
    if (arg === "--yes") {
      args.yes = true;
    } else if (arg === "--summary") {
      const value = rest.shift();
      if (value === undefined) usageError("--summary requires a value");
      args.summary = value;
    } else if (arg === "--note") {
      const value = rest.shift();
      if (value === undefined) usageError("--note requires a value");
      args.notes.push(value);
    } else if (arg.startsWith("-")) {
      usageError(`Unrecognized flag: ${arg}`);
    } else {
      positional.push(arg);
    }
  }

  if (positional.length !== 1) {
    usageError("Expected exactly one positional argument: <version>");
  }
  args.version = positional[0];
  return args;
}

// Official semver.org grammar (https://semver.org/#is-there-a-suggested-regular-expression-regex-to-check-a-semver-string),
// used as-is rather than hand-rolled, per issue #68's own suggestion to lean
// on a well-tested pattern instead of inventing prerelease-precedence rules
// from scratch.
const SEMVER_RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;

function parseSemver(version) {
  const match = SEMVER_RE.exec(version);
  if (!match) return null;
  const [, major, minor, patch, prerelease] = match;
  return {
    major: Number(major),
    minor: Number(minor),
    patch: Number(patch),
    // Build metadata is intentionally dropped here — semver precedence rules
    // (https://semver.org/#spec-item-10) say it MUST be ignored when
    // determining version precedence.
    prerelease: prerelease ? prerelease.split(".") : [],
  };
}

// Compares two prerelease identifiers per semver precedence rule 11:
// numeric identifiers compare numerically; alphanumeric identifiers compare
// lexically (ASCII); a numeric identifier always has lower precedence than
// an alphanumeric one.
function comparePrereleaseIdentifier(a, b) {
  const aIsNumeric = /^\d+$/.test(a);
  const bIsNumeric = /^\d+$/.test(b);
  if (aIsNumeric && bIsNumeric) return Number(a) - Number(b);
  if (aIsNumeric) return -1;
  if (bIsNumeric) return 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

// Full semver precedence comparison (spec items 9-11): compare major.minor.patch
// numerically first; a version with a prerelease has lower precedence than the
// same version without one; otherwise compare prerelease identifiers
// left-to-right, with a shorter identifier list being lower precedence than a
// longer one when the shared prefix is equal.
function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) {
    throw new Error(`compareSemver called with an invalid version ('${a}' vs '${b}')`);
  }

  if (pa.major !== pb.major) return pa.major - pb.major;
  if (pa.minor !== pb.minor) return pa.minor - pb.minor;
  if (pa.patch !== pb.patch) return pa.patch - pb.patch;

  const aHasPre = pa.prerelease.length > 0;
  const bHasPre = pb.prerelease.length > 0;
  if (aHasPre && !bHasPre) return -1;
  if (!aHasPre && bHasPre) return 1;
  if (!aHasPre && !bHasPre) return 0;

  const len = Math.min(pa.prerelease.length, pb.prerelease.length);
  for (let i = 0; i < len; i++) {
    const cmp = comparePrereleaseIdentifier(pa.prerelease[i], pb.prerelease[i]);
    if (cmp !== 0) return cmp;
  }
  return pa.prerelease.length - pb.prerelease.length;
}

function main() {
  const args = parseArgs(process.argv.slice(2));

  if (!parseSemver(args.version)) {
    usageError(
      `Version must be valid semver, e.g. X.Y.Z, X.Y.Z-beta.1, or X.Y.Z+build.123 (got '${args.version}')`
    );
  }

  const pkgRaw = readFileSync(PKG_JSON_PATH, "utf8");
  const pkg = JSON.parse(pkgRaw);
  const currentVersion = pkg.version;

  if (pkg.name !== "@calibrate-ds/dna") {
    usageError(
      `Refusing to run: expected package.json to be @calibrate-ds/dna, found '${pkg.name}'.`
    );
  }

  if (compareSemver(args.version, currentVersion) <= 0) {
    usageError(
      `New version (${args.version}) must be strictly greater than the current version (${currentVersion}).`
    );
  }

  // --- Build the new package.json content (only the top-level "version" field changes) ---
  const newPkgRaw = pkgRaw.replace(
    /^(\s*"version":\s*")[0-9]+\.[0-9]+\.[0-9]+(")/m,
    `$1${args.version}$2`
  );
  if (newPkgRaw === pkgRaw) {
    usageError('Could not find a "version" field to replace in package.json.');
  }

  // --- Build the new CHANGELOG.md content ---
  const changelogRaw = readFileSync(CHANGELOG_PATH, "utf8");
  const bullets =
    args.notes.length > 0
      ? args.notes.map((n) => `- ${n}`)
      : ["- TODO: describe this release's changes."];

  const entryLines = [`## ${args.version} — not published`];
  if (args.summary) entryLines.push(args.summary);
  entryLines.push(...bullets);
  const entry = entryLines.join("\n");

  // Insert the new entry right after the "# Changelog" title, before the
  // existing top-most entry — same structure as the existing 0.1.1/0.1.0 entries
  // (title, blank line, entry, blank line, entry, ...).
  // (and the one-line "Dates are npm publish dates" note under the title, when there is one: #355)
  const TITLE_RE = /^# Changelog\n\n(?:Dates are npm publish dates[^\n]*\n\n)?/;
  if (!TITLE_RE.test(changelogRaw)) {
    usageError('CHANGELOG.md does not start with a "# Changelog" heading as expected.');
  }
  const newChangelogRaw = changelogRaw.replace(TITLE_RE, (m) => `${m}${entry}\n\n`);

  // --- Dry run vs write ---
  console.log(`@calibrate-ds/dna version bump: ${currentVersion} -> ${args.version}`);
  console.log("");
  console.log(`package.json:`);
  console.log(`  "version": "${currentVersion}" -> "${args.version}"`);
  console.log("");
  console.log(`CHANGELOG.md — new entry to be inserted:`);
  console.log("---");
  console.log(entry);
  console.log("---");
  console.log("");

  if (!args.yes) {
    console.log(
      "Dry run only — no files were changed. Re-run with --yes to write these changes."
    );
    return;
  }

  writeFileSync(PKG_JSON_PATH, newPkgRaw);
  writeFileSync(CHANGELOG_PATH, newChangelogRaw);

  console.log("Written:");
  console.log(`  ✓ ${path.relative(process.cwd(), PKG_JSON_PATH)}`);
  console.log(`  ✓ ${path.relative(process.cwd(), CHANGELOG_PATH)}`);
  console.log("");
  console.log(
    "Note: `npm publish` is a separate, manual, founder-approved step — not run by this script."
  );
}

main();
