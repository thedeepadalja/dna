# Security

Please report a vulnerability in `@calibrate-ds/dna` privately through this repository's [private vulnerability reporting](../../security/advisories/new), not in a public issue.

Include the dna version, what an attacker controls (for example, a cloned repository's files or config), and what happens. You will get a reply in this repository's advisory.

`dna` runs a project's own code to read its theme (`tailwind.config.*`, the `cn()` helper, the project's `typescript`, and the dev server for the render check). For a repository you do not trust, use a `dna` installed outside it with `--no-exec-config`. See the "Untrusted repositories" section in `README.md` and the full details in `docs/REFERENCE.md`. Code execution through those documented paths without `--no-exec-config` is expected behaviour, not a vulnerability.
