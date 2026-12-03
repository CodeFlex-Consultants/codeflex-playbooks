# Developer Git Hooks (optional)

This repository provides optional local Git hooks: a `pre-commit` hook that
auto-fixes ESLint issues in staged CLI TypeScript sources, and a `pre-push` hook
that runs the full CLI test suite. Both are POSIX `sh` scripts and run on
Windows, macOS, and Linux.

Like the SmashHub convention these mirror, the hooks are **disabled by
default** — you opt in locally with a single Git config command, and they never
replace CI.

## What's included

- `.githooks/pre-commit` — runs `eslint --fix` on staged files under
  `cli/src/**` and `cli/tests/**` (the same scope as `npm run lint`), then
  re-stages the modified files so the fixes land in your commit.
- `.githooks/pre-push` — runs the full CLI test suite (`npm test`) from `cli/` on
  every push. Unconditional (no path scoping), like SmashHub's tests-on-push hook.

The `pre-commit` hook **writes** to your files (it applies safe autofixes);
uncorrectable problems block the commit. The `pre-push` hook is check-only and
never modifies files; a test failure blocks the push.

## Enable hooks locally

From the repository root:

```sh
git config core.hooksPath .githooks
```

To opt out again:

```sh
git config --unset core.hooksPath
```

## The lint-fix command

The hook delegates to ESLint directly so it can target only the staged files.
The equivalent repo-wide command is available as an npm script (run from `cli/`):

```bash
npm run lint:fix        # eslint src/ tests/ --fix
```

`npm run lint` (no `--fix`) and `npm run lint:fix` are both used by CI and
local work; keep the hook scoped to staged files so it never reformats files
you didn't touch.

### Staged-path triggers (pre-commit)

The hook inspects `git diff --cached --name-only --diff-filter=ACMR` and acts on
paths matching `^cli/(src|tests)/.*\.ts$`. If nothing matches, it prints a skip
message and exits 0. If `npm` is not on PATH it prints a warning and exits 0
(CI remains the backstop).

### pre-push behavior

The `pre-push` hook always runs the full CLI test suite (`npm test --silent` from
`cli/`) — it is not scoped by changed paths, mirroring SmashHub's tests-on-push
pattern. It skips with a warning if `npm` or `cli/package.json` is unavailable;
otherwise a failing test blocks the push. Typecheck, build, and audit stay in CI.

## Emergency escape hatches

Git-native only; no custom environment variables:

```sh
git commit --no-verify                       # skip hooks for one commit
git push --no-verify                          # skip hooks for one push
git -c core.hooksPath=/dev/null commit -m "…" # skip without changing config
git config --unset core.hooksPath             # disable for this clone
```

## Cross-platform notes

- The hooks are extensionless POSIX `sh` scripts (`#!/bin/sh`). Git resolves
  hooks by exact name; the extensionless form is portable across OSes.
- **Windows:** Git for Windows bundles the `sh` interpreter used to run hooks;
  no PowerShell execution-policy configuration is needed.
- **Executable bit:** `.githooks/pre-commit` and `.githooks/pre-push` are
  committed with mode `100755`. If you recreate them locally, run
  `chmod +x .githooks/pre-commit .githooks/pre-push`.
- **Line endings:** `.gitattributes` forces `eol=lf` for `.githooks/**`; a CRLF
  shebang would break `sh` execution.

## Notes

- These hooks run on your machine only; CI still enforces lint, typecheck, build,
  tests, and audit on every pull request.
- The `pre-push` hook runs the test suite; typecheck and build remain in CI to
  keep local pushes fast.
