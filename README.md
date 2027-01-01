<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/banner-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset=".github/assets/banner-light.svg" />
    <img src=".github/assets/banner-light.svg" alt="pnpm11-ci-guard" width="100%" />
  </picture>
</p>

<p align="center">
  <a href="#quick-start"><picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/btn-1-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset=".github/assets/btn-1-light.svg" />
    <img src=".github/assets/btn-1-light.svg" alt="Quick Start" height="34" />
  </picture></a>&nbsp;&nbsp;<a href="https://github.com/Booyaka101/pnpm11-ci-guard/releases/tag/v1.8.0"><picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/btn-2-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset=".github/assets/btn-2-light.svg" />
    <img src=".github/assets/btn-2-light.svg" alt="Release v1.8.0" height="34" />
  </picture></a>&nbsp;&nbsp;<a href="https://www.npmjs.com/package/pnpm11-ci-guard"><picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/btn-3-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset=".github/assets/btn-3-light.svg" />
    <img src=".github/assets/btn-3-light.svg" alt="npm Package" height="34" />
  </picture></a>
</p>

<p align="center">
  <a href="https://github.com/Booyaka101/pnpm11-ci-guard/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/Booyaka101/pnpm11-ci-guard/ci.yml?branch=main&style=flat-square&label=ci&labelColor=181816&color=1f6f4a" alt="CI status" /></a>
  <a href="https://www.npmjs.com/package/pnpm11-ci-guard"><img src="https://img.shields.io/npm/v/pnpm11-ci-guard?style=flat-square&label=npm&labelColor=181816&color=c24d2c" alt="npm version" /></a>
  <a href="https://github.com/Booyaka101/pnpm11-ci-guard/releases/tag/v1.8.0"><img src="https://img.shields.io/github/v/release/Booyaka101/pnpm11-ci-guard?style=flat-square&label=release&labelColor=181816&color=c24d2c" alt="Latest release" /></a>
  <img src="https://img.shields.io/badge/node-%3E%3D18.17-5c5a54?style=flat-square&labelColor=181816" alt="Node.js >= 18.17" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-5c5a54?style=flat-square&labelColor=181816" alt="MIT License" /></a>
</p>

<p align="center">
  <a href="#quick-start">Quick Start</a>&nbsp;&middot;&nbsp;<a href="#pipeline">Pipeline</a>&nbsp;&middot;&nbsp;<a href="#rules">Rules</a>&nbsp;&middot;&nbsp;<a href="#telemetry">Telemetry</a>&nbsp;&middot;&nbsp;<a href="#reference">Reference</a>
</p>

**pnpm's codemod migrates your config files. Nothing migrates your Dockerfile or your CI workflow, and pnpm's own guide says to do those by hand.**

`pnpm11-ci-guard` is a GitHub Action and an `npx` CLI that finds and fixes the parts of a pnpm v10 -> v11 migration that land in Dockerfiles and GitHub Actions workflows, where the official `pnpm-v10-to-v11` codemod never looks. None of these throw: `pnpm install` exits 0, the image builds, the workflow goes green, and your configuration is silently ignored. It also checks the [v11 -> v12 hop](#the-v11--v12-hop) (including CLI syntax changes in pnpm 12 that stop a build outright) and [v12.28+ to v13 readiness](#the-v1228-to-v13-hop) (deprecated workspace keys, `lockfile.format: v9`, `$`-prefixed overrides, removed `pnpm env` and CLI flags, unscoped `.npmrc`/`auth.ini` auth keys, and discontinued `@pnpm/exe` references), with `--sarif` output for GitHub Code Scanning and opt-in `--verify-with <pnpm-version>` live binary checks.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/demo-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset=".github/assets/demo-light.svg" />
    <img src=".github/assets/demo-light.svg" alt="pnpm11-ci-guard terminal replay" width="100%" />
  </picture>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/divider-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset=".github/assets/divider-light.svg" />
  <img src=".github/assets/divider-light.svg" alt="" width="100%" />
</picture>

## Quick Start

Node.js >= 18.17. One runtime dependency (`js-yaml`).

```bash
npx pnpm11-ci-guard                       # no install
npm install --save-dev pnpm11-ci-guard
pnpm add -D pnpm11-ci-guard
```

Preview and apply verified multi-hop autofixes, or run against the bundled example projects:

```bash
npx pnpm11-ci-guard --fix-dry-run    # show every edit, write nothing
npx pnpm11-ci-guard --fix            # apply verified edits, then report what's left

npx pnpm11-ci-guard --dir examples/broken-project   # 3 fail, 7 warn -> exit 1
npx pnpm11-ci-guard --dir examples/clean-project    # clean          -> exit 0
npx pnpm11-ci-guard --dir examples/v12-project      # 3 fail, 1 warn -> exit 1
npx pnpm11-ci-guard --dir examples/v13-project      # 4 fail, 0 warn -> exit 1
```

### GitHub Action

```yaml
jobs:
  pnpm-v11-guard:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: Booyaka101/pnpm11-ci-guard@v1
        with:
          root-dir: '.'                    # optional
          mode: fail                       # optional
          ignore: docker-missing-ci-env    # optional
          sarif-file: results.sarif        # optional, written before exit 1
          verify-with: ''                  # optional, e.g. 12.31.0 or local
```

Findings become inline file+line annotations on the PR diff, plus a job-summary table. Outputs: `fail-count`, `warn-count`, `ok`, `json`, `sarif`. When `sarif-file` is set, the SARIF 2.1.0 report is written (creating parent directories as needed) before setting the exit code so `if: always()` `upload-sarif` steps still find it on failure. It runs on `node24` from a committed, self-contained `dist/action.js` with no install step and no network at runtime. The Action never writes to your files other than an explicit `sarif-file`; use the CLI for `--fix`.

Local composite actions are scanned automatically, including manifests under `.github/actions/` and other project directories. Their `runs.steps` use the same environment and pnpm command checks as workflow steps. Reusable workflows under `.github/workflows/` are also scanned; no remote action or workflow is downloaded.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/divider-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset=".github/assets/divider-light.svg" />
  <img src=".github/assets/divider-light.svg" alt="" width="100%" />
</picture>

## Pipeline

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/pipeline-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset=".github/assets/pipeline-light.svg" />
    <img src=".github/assets/pipeline-light.svg" alt="pnpm11-ci-guard architecture pipeline" width="100%" />
  </picture>
</p>

### Why this exists

pnpm ships an official codemod for the v11 migration, and **you should run it**:

```bash
pnpx codemod run pnpm-v10-to-v11
```

It rewrites `package.json`, `.npmrc` and `pnpm-workspace.yaml`. It does not open a single Dockerfile or workflow file. From its own stated limitations, it "will **NOT** do automatically" the `npm_config_*` -> `pnpm_config_*` rename, while pnpm's [migration guide](https://pnpm.io/migration) tells you to do exactly that:

> "`npm_config_*` environment variables are no longer read. Rename them to `pnpm_config_*` **wherever they are set (CI configs, shell profiles, Docker images)**."

Worse, running the codemod *creates* a gap: it writes a `pnpm-workspace.yaml` where you had none, and pnpm v11 requires that file, so a Dockerfile that only ever copied `package.json` and `pnpm-lock.yaml` now installs with the wrong config, silently.

| Change | Source | Codemod covers it? |
| --- | --- | --- |
| `npm_config_*` env vars no longer read | [v11.0 notes](https://pnpm.io/blog/releases/11.0) | Excluded |
| Dockerfile must `COPY pnpm-workspace.yaml` | [migration pitfalls](https://dev.classmethod.jp/en/articles/pnpm-v10-to-v11-migration-docker-ci/) | Not mentioned |
| `pnpm <name>` now runs your script, not the built-in | [migration guide](https://pnpm.io/migration) | Manual follow-up |
| `pnpm install -g` (no args) removed | [migration guide](https://pnpm.io/migration) | Manual follow-up |
| `pnpm` field in `package.json` ignored | [v11.0 notes](https://pnpm.io/blog/releases/11.0) | Covered (this tool verifies it happened) |

### What `--fix` changes

`--fix` runs verified, span-preserving codemods across Dockerfiles, workflow/composite YAML, and `pnpm-workspace.yaml`. It rewrites only the target tokens (never values, quoting, indentation, layout, or URL-scoped auth), preserves comments and CRLF endings, re-scans every candidate edit in memory before writing, rejects unverified edits under `COULD NOT FIX`, and is idempotent.

```diff
--- a/.github/workflows/ci.yml
+++ b/.github/workflows/ci.yml
-  npm_config_prefer_offline: 'true'
+  pnpm_config_prefer_offline: 'true'
-  npm_config_registry: https://registry.npmjs.org/
+  pnpm_config_registry: https://registry.npmjs.org/
-  npm_config_fund: 'false'
+  pnpm_config_fund: 'false'

--- a/Dockerfile
+++ b/Dockerfile
-ENV npm_config_prefer_offline=true
+ENV pnpm_config_prefer_offline=true
-ENV npm_config_registry=https://registry.npmjs.org/
+ENV pnpm_config_registry=https://registry.npmjs.org/
-ARG npm_config_network_concurrency=8
+ARG pnpm_config_network_concurrency=8
+COPY pnpm-workspace.yaml .
```

Semantic edits (`--resolution-only`, `peerDependencyRules`, `namedRegistries`, `package.json` edits, missing `ENV CI=true`, and shadowed scripts) stay under `=== NEEDS A HUMAN ===` with exact guidance. Run `--fix` on a clean working tree and read `git diff`.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/divider-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset=".github/assets/divider-light.svg" />
  <img src=".github/assets/divider-light.svg" alt="" width="100%" />
</picture>

## Rules

All 21 rules are stable across releases and can be suppressed with `--ignore <rule-id>`.

### v10 to v11 and always-on rules

| Rule id | Sev | What it catches |
| --- | --- | --- |
| `package-json-pnpm-field` | FAIL | A `pnpm` field the codemod should have moved. Checked in the root **and** every workspace manifest. |
| `docker-missing-workspace-copy` | FAIL | Installs pnpm deps but never copies `pnpm-workspace.yaml`. Only when that file exists. **Autofixable.** |
| `shadowed-builtin-call` | FAIL | A Dockerfile or workflow runs `pnpm rebuild`/`clean`/`setup`/`deploy` **and** a script of that name exists. |
| `unsupported-global-install` | FAIL | Bare `pnpm install -g`, removed in v11. |
| `docker-npm-config-env` | WARN | `ENV`/`ARG npm_config_*`, no longer read. **Autofixable.** |
| `workflow-npm-config-env` | WARN | `env.npm_config_*` at workflow, job or step level. **Autofixable.** |
| `docker-missing-ci-env` | WARN | Project gates build scripts but the image never sets `ENV CI=true`, so v11 prompts and hangs. |
| `unreadable-input` | WARN | Malformed YAML/JSON or unreadable file. Reported, never fatal. |
| `live-verify-diff` | WARN | Differential finding from opt-in `--verify-with <ver>` live `pnpm config list --json` probe. |

### v11 to v12 rules

| Rule id | Sev | What it catches |
| --- | --- | --- |
| `pnpm12-resolution-only` | FAIL | `pnpm install --resolution-only` in a Dockerfile `RUN`, workflow/action `run:` block, or `package.json#scripts`. pnpm 12 rejects the flag. |
| `pnpm12-frozen-lockfile-value` | FAIL | `pnpm install --frozen-lockfile false\|true` or `=false\|=true` in Dockerfiles, workflows/actions, or `package.json#scripts`. **Autofixable.** |
| `pnpm12-unknown-workspace-setting` | FAIL / WARN | A top-level key in `pnpm-workspace.yaml` that is not a pnpm setting. FAIL when package.json pins pnpm (near-miss typos autofixable). |
| `pnpm12-ssh-git-dependency` | WARN | A dependency reached over `git+ssh://` on GitHub, GitLab or Bitbucket. pnpm 12 resolves it over HTTPS. |

### v12.28+ to v13 rules

| Rule id | Sev | What it catches |
| --- | --- | --- |
| `pnpm13-deprecated-workspace-setting` | FAIL / WARN | One of the 16 workspace keys deprecated in pnpm 12.28 and removed in pnpm 13 (plus v10/v12 keys removed on `>=13` pins). FAIL when pinned to `>=13`, WARN otherwise. **Deterministic keys autofixable.** |
| `pnpm13-discontinued-exe` | FAIL / WARN | Discontinued `@pnpm/exe` in `packageManager`, `devEngines`, dependencies, `package.json#scripts`, Dockerfiles, or CI workflows. FAIL on `>=13`, WARN otherwise. **Autofixable.** |
| `pnpm13-lockfile-v9` | FAIL / WARN | `lockfile.format: v9` in `pnpm-workspace.yaml`, which fails in pnpm 13. FAIL on `>=13`, WARN otherwise. **Autofixable.** |
| `pnpm13-override-version-ref` | FAIL / WARN | `overrides` value starting with `$` (flat or structured `overrides.rules`) fails in pnpm 13 with `ERR_PNPM_OVERRIDE_VERSION_REFERENCE`. FAIL on `>=13`, WARN otherwise. |
| `pnpm13-removed-env-command` | FAIL / WARN | `pnpm env` in Dockerfiles, workflows, composite actions, or `package.json#scripts` fails in pnpm 13 with `ERR_PNPM_ENV_REMOVED`. FAIL on `>=13`, WARN otherwise. **Global use/add/list autofixable.** |
| `pnpm13-removed-cli-flag` | FAIL / WARN | `--node-experimental-package-map` or `--side-effects-cache-readonly` in Dockerfiles, workflows, composite actions, or `package.json#scripts`. FAIL on `>=13`, WARN otherwise. |
| `pnpm13-unscoped-npmrc-auth` | FAIL / WARN | Unscoped `_authToken`, `_auth`, `username`, `_password`, `tokenHelper`, `cert`, or `key` in `.npmrc` or `auth.ini` (`ERR_PNPM_UNSCOPED_AUTH`). FAIL on `>=13`, WARN otherwise. |
| `pnpm13-docker-global-virtual-store` | FAIL / WARN | Multi-stage Dockerfile `COPY --from=<stage>` copies `node_modules` from a pnpm stage where pnpm 13 defaults `virtualStoreType` to `global`, leaving broken symlinks in the runtime image. FAIL on `>=13`, WARN otherwise. |

**`shadowed-builtin-call`** requires reading `package.json` and the Dockerfile together: a single-file linter cannot catch `RUN pnpm rebuild` silently invoking your `rebuild` script instead of the built-in command. Declaring such a script is not reported on its own (measured across 15 repositories producing 40 findings, 33 of them a `clean` script in one monorepo). Only the call site is flagged.

**Never flagged: URL-scoped registry auth.** Shapes like `npm_config_//registry.npmjs.org/:_authToken: ${{ secrets.NPM_TOKEN }}` were deliberately re-added in pnpm **11.6**, so they are exempt everywhere and `--fix` never touches them.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/divider-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset=".github/assets/divider-light.svg" />
  <img src=".github/assets/divider-light.svg" alt="" width="100%" />
</picture>

## Telemetry

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/assets/metrics-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset=".github/assets/metrics-light.svg" />
    <img src=".github/assets/metrics-light.svg" alt="pnpm11-ci-guard measured validation telemetry" width="100%" />
  </picture>
</p>

No rule ships without being measured on real public repositories:

- **v10 to v11 corpus (15 repos):** 38 Dockerfiles, 55 workflow files, 127 `package.json` manifests produced **9 FAIL + 12 WARN, every finding manually confirmed against the source, zero false positives.** Real bugs caught included a `publish` step setting `NPM_CONFIG_REGISTRY`, `ENV npm_config_build_from_source=true` above `RUN pnpm install` with native `better-sqlite3`, three projects missing `COPY pnpm-workspace.yaml`, and eight projects gating build scripts without `ENV CI=true`.
- **Corpus-driven rule design:** treating `COPY . .` as satisfying the workspace requirement only when it precedes the install avoided 3 false positives while preserving 2 true positives; case-insensitive filename and key matching caught `dockerfile.prod` and `NPM_CONFIG_REGISTRY`; requiring build-script gating before warning about `ENV CI=true` cut that rule from 14/14 Dockerfiles to 9 genuine cases. Two candidate rules were cut or narrowed for noise (see [CHANGELOG.md](CHANGELOG.md)).
- **v11 to v12 corpus (20 pnpm repos):** vite, vue core, nuxt, astro, SvelteKit, vitest, unocss, vueuse, element-plus, slidev, prisma, TanStack query, storybook, shadcn/ui, pnpm itself, nitro, n8n, directus, immich, and nocodb (26 Dockerfiles, 377 workflows, 588 manifests). **Zero false alarms.** All 64 distinct workspace keys across 19 `pnpm-workspace.yaml` files are recognized by `src/pnpm-settings.js`, 18 of 20 repos pin pnpm through `packageManager`, and the one `git+ssh://git@github.com:...` URL (nocodb's `repository.url`) is correctly ignored.
- **Targeted code-search checks:** `--resolution-only` caught `paperclipai/paperclip` `docker/daytona-runner/Dockerfile:32` inside a five-line `RUN ... \` chain. Across 97 real `package.json` manifests containing `git+ssh://git@github.com`, all 3 with dependency-map entries (7 dependencies) were flagged and none of the 94 `repository.url`/`bugs` occurrences produced a false positive.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/divider-dark.svg" />
  <source media="(prefers-color-scheme: light)" srcset=".github/assets/divider-light.svg" />
  <img src=".github/assets/divider-light.svg" alt="" width="100%" />
</picture>

## Reference

<details><summary><strong>CLI Reference &amp; Exit Codes</strong></summary>

| Option | Default | Description |
| --- | --- | --- |
| `--dir <path>` | `.` | Project root. A bare positional path works too. |
| `--mode <fail\|warn>` | `fail` | `warn` reports everything and always exits 0. |
| `--fix` | off | Apply verified span-preserving fixes, then report the remainder. |
| `--fix-dry-run` | off | Show what `--fix` would do, without writing. |
| `--verify-with <ver>` | off | Opt-in read-only differential check via `pnpm config list --json` (`confirmed`, `liveOnly`, `staticOnly`), surfacing `live-verify-diff` findings. Uses local `pnpm`, `corepack pnpm@<ver>`, or explicit binary path (`shell: false`). Degrades gracefully if unavailable or timed out. |
| `--ignore <rules>` | none | Comma-separated rule ids to suppress. |
| `--json` | off | `{ fail: [...], warn: [...] }` plus context. Cannot be combined with `--sarif`. |
| `--sarif` | off | SARIF 2.1.0 JSON for GitHub Code Scanning. Cannot be combined with `--json`. |
| `--no-color` / `--color` | auto | `NO_COLOR` honoured. |
| `-h`/`--help`, `-v`/`--version` | | Print usage or version. |

Exit codes: **0** clean (or `--mode warn`), **1** a FAIL exists, **2** bad usage or an unreadable directory.

</details>

<details><summary><strong>The v11 -&gt; v12 hop</strong></summary>

<a id="the-v11--v12-hop"></a>

pnpm 12 is a rewrite in Rust and keeps the commands, flags, settings and lockfile format of pnpm 11. Four differences are visible in a Dockerfile, workflow, composite action or manifest:

- **`pnpm install --resolution-only` is gone:** pnpm 12 rejects the flag (`error: unexpected argument '--resolution-only' found`). Replace with `pnpm peers check`, which reads peer dependency issues from the lockfile without re-resolving or installing.
- **Explicit boolean values on `--frozen-lockfile`:** pnpm 12 drops separate boolean values (`--frozen-lockfile false` / `true`), and 12.0 through 12.3 also rejected `=false` / `=true` before 12.4 added inline `=` rewriting. Use `pnpm install --no-frozen-lockfile` for `false` and bare `pnpm install --frozen-lockfile` for `true`.
- **Unrecognized `pnpm-workspace.yaml` setting:** pnpm 11 ignored unknown keys silently (for example `minimumReleasAge: 1440`). pnpm 12 reports them: **FAIL** (`ERR_PNPM_UNRECOGNIZED_WORKSPACE_SETTINGS`) when `package.json` pins pnpm through `packageManager` or `devEngines.packageManager` and the key is within edit distance 2 of a real setting, and **WARN** otherwise (including keys nowhere near a known setting, so future pnpm keys do not hard-fail a green pipeline). Kebab-case spellings (`node-linker`) are recognized, keys with no value are skipped, and `$schema` is exempt.
- **`git+ssh://` dependency resolves over HTTPS:** for GitHub, GitLab and Bitbucket, pnpm 12 resolves over HTTPS and never records SSH in the lockfile. Runners holding only an SSH deploy key need:

  ```bash
  git config --global url."git@github.com:".insteadOf https://github.com/
  ```

  Unknown hosts and URLs carrying embedded credentials keep their exact URL and are not flagged.

`--fix` intentionally does not rewrite `--resolution-only` or insert `git config` lines because both change pipeline behavior. They are reported under **NEEDS A HUMAN** with exact replacement guidance. Deterministic syntax edits (`--frozen-lockfile` boolean values and near-miss workspace setting typos) are autofixed with in-memory re-scan verification since 1.7.0.

</details>

<details><summary><strong>The v12.28+ to v13 hop</strong></summary>

<a id="the-v1228-to-v13-hop"></a>

pnpm 12.28.0 (2026-12-07) started warning on 16 top-level settings in `pnpm-workspace.yaml` that pnpm 13 (13.0.0-alpha.0, 2026-12-11) stops reading and rejects with `ERR_PNPM_UNRECOGNIZED_WORKSPACE_SETTINGS`, alongside discontinuing `@pnpm/exe`.

| Deprecated key | pnpm 13 replacement |
| --- | --- |
| `enableGlobalVirtualStore` | `virtualStoreType` (`global` or `project`) |
| `catalogPrune`, `cleanupUnusedCatalogs` | `catalog.unused: prune` with packages under `catalog.entries` |
| `warnUnusedOverrides` | `overrides.unused` with selectors under `overrides.rules` |
| `namedRegistries` | `prefix` inside `registries` |
| `auditLevel` | `audit.level` |
| `auditConfig` | `audit` (move `ignoreGhsas` to `audit.ignore`) |
| `updateConfig` | `update` (rename `ignoreDependencies` to `ignoreDeps`) |
| `ignoredOptionalDependencies` | `overrides` with `":optional": "-"` (for example, `"fsevents:optional": "-"`) |
| `peerDependencyRules` | `overrides` with `:peer` or updated peer config |
| `dedupePeers`, `dedupePeerDependents`, `nodeExperimentalPackageMap`, `nodePackageMapType`, `registrySupportsTimeField`, `sideEffectsCacheReadonly` | Removed in pnpm 13 (use `lockfile.format: v13`, `nodePackageMap.mode`, `nodePackageMap.type`, `registries.*.supportsTimeField`, `sideEffectsCache.write: false`) |

Both camelCase and kebab-case spellings are matched via `toCamelCase`, and findings never double-fire under `pnpm12-unknown-workspace-setting`. Severity follows the project's `packageManager` or `devEngines.packageManager` pin: `FAIL` when pinned to `>=13` (including prereleases like `13.0.0-alpha.0`), and `WARN` otherwise. When `package.json` still carries a legacy `pnpm` field, `package-json-pnpm-field` also checks those keys against the deprecation table so its guidance names the pnpm 13 target.

Discontinued `@pnpm/exe` is flagged across `packageManager`, `devEngines`, dependency maps, `scripts`, Dockerfile `ENV`/`ARG`/`RUN`, and workflow/action `run:`, `env:`, and `with:` steps (ignoring cleanup commands like `npm uninstall -g @pnpm/exe`). The regular `pnpm` package now ships the standalone native executable.

Six additional pnpm 13.0.0-alpha hazards fire as `FAIL` when pinned `>=13` and `WARN` otherwise:

- **`pnpm13-lockfile-v9`**: `lockfile.format: v9` in `pnpm-workspace.yaml` (remove it or migrate to `v13`).
- **`pnpm13-override-version-ref`**: `$`-prefixed values in flat `overrides` or structured `overrides.rules` (`ERR_PNPM_OVERRIDE_VERSION_REFERENCE`; use a catalog and `catalog:`).
- **`pnpm13-removed-env-command`**: `pnpm env` in Dockerfiles, workflows, composite actions, and `package.json#scripts` (`ERR_PNPM_ENV_REMOVED`; use `pnpm runtime set node <version> -g`, `pnpm runtime unset node -g`, and `pnpm view node versions`). Prefixes like `env CI=true pnpm install` and `pnpm run env` are ignored.
- **`pnpm13-removed-cli-flag`**: `--node-experimental-package-map` (use `nodePackageMap.mode`) and `--side-effects-cache-readonly` (use `sideEffectsCache.write: false`), ignoring arguments after `--`.
- **`pnpm13-unscoped-npmrc-auth`**: unscoped `_authToken`, `_auth`, `username`, `_password`, `tokenHelper`, `cert`, or `key` in `.npmrc` and `auth.ini` (`ERR_PNPM_UNSCOPED_AUTH`), suggesting the registry-scoped form derived from any `registry=` line in the same file. Secret values are never emitted in output, annotations, JSON, or SARIF.
- **`pnpm13-docker-global-virtual-store`**: multi-stage Dockerfile `COPY --from=<stage>` copying `node_modules` from an earlier pnpm install stage without `virtualStoreType: project`, `nodeLinker: hoisted`, `symlink: false`, an equivalent `ENV`/`ARG`/inline/CLI override, or a `pnpm deploy` target copy. Deprecated/removed `enableGlobalVirtualStore: false` is not exempted.

Real output on `examples/v13-project`:

```text
=== FAIL ===
  Dockerfile:4: @pnpm/exe@13.0.0-alpha.0 in RUN is discontinued in pnpm 13 (use `pnpm` instead)
  package.json:11: @pnpm/exe@13.0.0-alpha.0 in devDependencies is discontinued in pnpm 13 (use `pnpm` instead)
  pnpm-workspace.yaml:3: 'enableGlobalVirtualStore' is removed in pnpm 13 (use "virtualStoreType" ("global" or "project")) - ERR_PNPM_UNRECOGNIZED_WORKSPACE_SETTINGS
  pnpm-workspace.yaml:4: 'ignoredOptionalDependencies' is removed in pnpm 13 (use "overrides" with ":optional": "-" ("fsevents:optional": "-")) - ERR_PNPM_UNRECOGNIZED_WORKSPACE_SETTINGS

4 fail, 0 warn - scanned 1 Dockerfile(s), 0 workflow(s), 0 action manifest(s), 1 package.json file(s) (pnpm-workspace.yaml present).
  Docs: https://pnpm.io/blog/releases/11.0, https://pnpm.io/blog/whats-different-in-pnpm-12, and https://pnpm.io/blog/releases/12.28.0
```

</details>

<details><summary><strong>JSON Output, SARIF 2.1.0 &amp; Programmatic API</strong></summary>

```bash
npx pnpm11-ci-guard --json
```

```jsonc
{
  "ok": false,
  "version": "1.1.0",
  "tool": "pnpm11-ci-guard",
  "mode": "fail",
  "ignored": [],
  "suppressed": 0,
  "hasWorkspaceYaml": true,
  "scanned": { "dockerfiles": 1, "workflows": 1, "actions": 0, "packageJsons": 1 },
  "summary": "3 fail, 7 warn - scanned 1 Dockerfile(s), 1 workflow(s), 0 action manifest(s), 1 package.json file(s) (pnpm-workspace.yaml present).",
  "fail": [
    {
      "severity": "fail",
      "rule": "docker-missing-workspace-copy",
      "file": "Dockerfile",
      "line": 17,
      "context": "RUN pnpm install",
      "message": "FAIL: Dockerfile: installs pnpm deps but does not COPY pnpm-workspace.yaml (required by pnpm v11) - add: COPY pnpm-workspace.yaml .",
      "short": "Dockerfile: missing COPY pnpm-workspace.yaml (pnpm install at line 17)",
      "fix": "Add `COPY pnpm-workspace.yaml .` before the pnpm install step",
      "docs": "https://dev.classmethod.jp/en/articles/pnpm-v10-to-v11-migration-docker-ci/"
    }
  ],
  "warn": [ /* ... */ ],
  "exitCode": 1
}
```

With `--fix`, a `fixed` object is added listing every edit and anything skipped.

### SARIF 2.1.0

```bash
npx pnpm11-ci-guard --sarif > pnpm11-ci-guard.sarif
```

Outputs a SARIF 2.1.0 log (`$schema: https://json.schemastore.org/sarif-2.1.0.json`) ready for `github/codeql-action/upload-sarif`. `FAIL` findings map to `level: "error"` and `WARN` findings map to `level: "warning"`, with normalized POSIX artifact URIs and rule descriptors for all 21 rules. Cannot be combined with `--json`.

### Programmatic API

```js
const { scan, formatText, formatSarif } = require('pnpm11-ci-guard');

const result = scan({ dir: './my-app', mode: 'warn', ignore: ['docker-missing-ci-env'] });
console.log(result.fail.length, result.warn.length);
const sarifJson = formatSarif(result);
```

`scan` throws a `ScanError` (`.code` of `NO_DIR`, `NOT_A_DIR`, `NO_ACCESS`, `BAD_MODE`, `BAD_RULE`) for unusable input, and never throws for unusable *content*: a malformed file becomes an `unreadable-input` WARN.

</details>

<details><summary><strong>Limitations</strong></summary>

- **Static analysis by default.** Reads files and never runs pnpm, Docker, or your workflow unless you pass `--verify-with <ver>` (which runs a strictly read-only `pnpm config list --json`). It cannot see env vars injected by a runner, an org secret, or `docker build --build-arg`. Local `.npmrc` and `auth.ini` files are scanned for unscoped pnpm 13 auth keys, while external or user-home npmrc files are not read.
- **Discovery is by filename** (`Dockerfile`, `Dockerfile.*`, `*.dockerfile`, case-insensitive). A Dockerfile named something else is missed.
- **Workflows must live under `.github/workflows/`.** Reusable workflows there are scanned normally. Local `action.yml` and `action.yaml` manifests are discovered throughout the project (excluding dependency and build directories). For `runs.using: composite`, step `env:` and `run:` blocks use the same checks and rule IDs as workflows. JavaScript and Docker action bodies are not analyzed. Remote actions and remote reusable workflows are not fetched or followed.
- **YAML autofixes require an explicit, safe source location.** Environment keys are matched structurally to their workflow or composite step, even when repeated. Aliases, shared anchors, flow mappings, escaped keys and existing replacement-key collisions are left unchanged rather than risking a different value or shared definition. Legacy YAML merge keys are not resolved by the parser's default YAML 1.2 schema.
- **`scanned.actions` counts discovered action manifests**, including non-composite actions whose step bodies are not analyzed; `scanned.workflows` counts workflows only.
- **`docker-missing-workspace-copy` is per-file, not per-build-stage.** A `COPY` in an earlier stage that precedes the install counts, favoring false negatives.
- **`shadowed-builtin-call` only sees literal call sites.** `pnpm $CMD` or a script that shells out indirectly is invisible to it.
- **Workspace YAML validation focuses on top-level keys plus targeted pnpm 13 blocks.** Unknown-key checks classify top-level keys only; nested checks inspect `lockfile.format` and `overrides` (flat and `overrides.rules`).
- **The known-setting list is a snapshot**, taken on 2026-12-25 against pnpm `12.31.0 / 13.0.0-alpha`. A key that is not a near-miss of a known setting is never more than a warning. Keys removed in pnpm 13 remain recognized on pnpm 12 pins except where flagged by `pnpm13-deprecated-workspace-setting`.
- **`--fix` does not migrate the `pnpm` field.** pnpm's codemod already does that properly, including `.npmrc` and workspace packages.

</details>

<details><summary><strong>Development, Related Projects &amp; References</strong></summary>

### Development

```bash
npm install
npm run build     # regenerate the self-contained dist/action.js
npm test          # node --test: 217 tests, no test-framework dependency
```

`dist/action.js` is a committed build artifact. A test asserts it is byte-identical to a fresh build, so a stale bundle fails CI. Releases publish to npm via OIDC Trusted Publishing with SLSA provenance.

### Related

[**npm-script-lens**](https://github.com/Booyaka101/npm-script-lens) audits what a dependency's install scripts actually *do* (exec / network / filesystem) before you approve them, and writes the approved set into `pnpm-workspace.yaml` as `allowBuilds`. Once you have an `allowBuilds` allowlist, a `pnpm install` inside Docker will prompt for approval and hang unless the image sets `ENV CI=true`, which is what `docker-missing-ci-env` catches.

### References

- [pnpm v10 -> v11 migration guide](https://pnpm.io/migration): the manual follow-ups this tool automates
- [pnpm v11.0 release notes](https://pnpm.io/blog/releases/11.0): the breaking changes
- [pnpm 11.6 release notes](https://pnpm.io/blog/releases/11.6): URL-scoped registry auth env vars
- [`pnpm-v10-to-v11` codemod](https://app.codemod.com/registry/pnpm-v10-to-v11): run this too; it covers what this tool does not
- [What's different in pnpm 12](https://pnpm.io/blog/whats-different-in-pnpm-12): removed CLI forms and the git dependency change
- [pnpm v12.0 release notes](https://pnpm.io/blog/releases/12.0): unrecognized workspace settings
- [pnpm v12.15.0 release notes](https://pnpm.io/blog/releases/12.15.0): `include` delegation, `bootConfig`, and `lockfile.integrityTarget`
- [pnpm v12.28.0 release notes](https://pnpm.io/blog/releases/12.28.0): the 16 deprecated `pnpm-workspace.yaml` settings ahead of pnpm 13
- [pnpm v12.29.0 release notes](https://pnpm.io/blog/releases/12.29.0): filtered dependency installs, crate tools, and `rustup` tool dependencies
- [pnpm v12.31.0 release notes](https://pnpm.io/blog/releases/12.31.0): `permissions.unused: prune`, `patchedDependencies.unused: prune`, and global `tools.github.mirror`
- [pnpm v13.0.0-alpha.0 release notes](https://github.com/pnpm/pnpm/releases/tag/v13.0.0-alpha.0): default global virtual store, removed legacy workspace settings, and `@pnpm/exe` discontinuation
- [4 pitfalls migrating pnpm v10 -> v11 in Docker/CI](https://dev.classmethod.jp/en/articles/pnpm-v10-to-v11-migration-docker-ci/)

</details>

---

**License:** MIT &copy; [Booyaka101](https://github.com/Booyaka101)
