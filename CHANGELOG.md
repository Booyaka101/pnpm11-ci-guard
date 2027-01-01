# Changelog

All notable changes to this project are documented here. This project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.8.0] - 2027-01-01

### Added

- **GitHub Action `sarif-file` and `verify-with` inputs plus `sarif` output (`action.yml`, `src/action-main.js`, `dist/action.js`).**
  Workflows can now write SARIF 2.1.0 reports directly for GitHub Code Scanning (creating parent
  directories as needed and writing before exiting non-zero so `if: always()` `upload-sarif` steps
  still find the file when `mode: fail` exits 1), consume the `sarif` step output, and run opt-in
  read-only `pnpm config list --json` differential checks via `verify-with`. Extracted
  `writeTargetFile` to unify file writes and warning handling across `appendToFileCommand` and
  `writeSarifFile`.
- **`pnpm13-docker-global-virtual-store` (FAIL or WARN).**
  Adds stage-aware detection in `src/check-dockerfiles.js` for multi-stage Dockerfiles that run
  `pnpm install` or `pnpm i` in an earlier stage and `COPY --from=<stage>` a `node_modules`
  directory into a runtime stage without configuring `virtualStoreType: project`,
  `nodeLinker: hoisted`, `symlink: false`, an equivalent `ENV`/`ARG`/inline/CLI override, or a
  copy from a `pnpm deploy` target directory. Tracks 0-based numeric stage references,
  case-insensitive aliases, stage inheritance, `WORKDIR`, and instruction-order overrides.
  Does not exempt deprecated/removed `enableGlobalVirtualStore: false`. Emits `FAIL` on pnpm
  `>=13` pins and `WARN` otherwise, pointing at the `COPY --from=...` line. Registered in
  `src/findings.js`, `src/sarif.js`, and CLI `--help`.

### Changed

- **pnpm 12.31.0 / 13.0.0-alpha workspace settings snapshot (`src/pnpm-settings.js`).**
  Updated `SNAPSHOT_DATE` to `2026-12-25` and `SNAPSHOT_PNPM_VERSION` to `12.31.0 / 13.0.0-alpha`,
  with regression tests confirming pnpm 12.31 workspace shapes (`permissions.unused: prune`,
  `patchedDependencies.unused: prune`, and global `tools.github.mirror`) produce zero false
  positives.
- **Reused `stripQuotes` from `src/dockerfile-parse.js` and shared `parseCopyArgs` with
  `copiesWholeContext` in `src/check-dockerfiles.js`.**
- **Updated `test/action.test.js`, `test/new-rules.test.js`, and added
  `test/v13-docker-store.test.js`** (217 tests total) and regenerated `dist/action.js`.

## [1.7.1] - 2026-12-21

### Changed

- Publish via npm OIDC Trusted Publishing with SLSA provenance.

## [1.7.0] - 2026-12-20

### Added

- **Verified multi-hop span-preserving codemods (`src/fix.js`, `src/pnpm-settings.js`).**
  Expanded `--fix` and `--fix-dry-run` across v11, v12, and v13 rules in Dockerfiles,
  GitHub workflows/composite actions, and `pnpm-workspace.yaml` (explicit `--frozen-lockfile`
  values, `@pnpm/exe` -> `pnpm`, deterministic global `pnpm env` -> `pnpm runtime`/`pnpm view`,
  near-miss workspace setting typos, `lockfile.format: v9` -> `v13`, and deterministic v13
  workspace migrations including chained typo -> v13 hops), preserving surrounding comments,
  formatting, spans, ordering, and CRLF line endings. Added pure in-memory checker entrypoints
  (`checkDockerfileSource`, `checkWorkflowSource`, `checkWorkspaceYamlSource`) and a mandatory
  closed-loop verification guardrail: every candidate rewrite is re-scanned in memory before
  acceptance, rejecting parse errors, unresolved target findings, or newly introduced
  unfixable findings without writing to disk.
- **Opt-in `--verify-with <pnpm-version>` live binary differential config check (`src/verify-live.js`, `src/cli-main.js`, `src/index.js`, `src/findings.js`, `src/report.js`, `src/sarif.js`).**
  Runs a strictly read-only `pnpm config list --json` via local `pnpm`, `corepack pnpm@<ver>`,
  or an explicit binary path (`shell: false` with safe Windows `.cmd` shim unwrapping), diffs
  live pnpm errors and warnings against static config findings (`confirmed`, `liveOnly`,
  `staticOnly`), surfaces `live-verify-diff` findings in terminal, JSON, and SARIF outputs,
  and degrades gracefully when the requested binary is unavailable or times out.
- **Rebuilt `dist/action.js` bundle and added `test/verified-codemods.test.js` and `test/verify-live.test.js`** (205 tests total).

## [1.6.0] - 2026-12-16

### Added

- **`pnpm13-deprecated-workspace-setting` (FAIL or WARN).** Flags all 16 workspace keys
  deprecated in pnpm 12.28.0 and removed in pnpm 13.0.0-alpha.0 (`enableGlobalVirtualStore`,
  `catalogPrune`, `cleanupUnusedCatalogs`, `warnUnusedOverrides`, `namedRegistries`,
  `auditLevel`, `auditConfig`, `updateConfig`, `ignoredOptionalDependencies`,
  `peerDependencyRules`, `dedupePeers`, `dedupePeerDependents`, `nodeExperimentalPackageMap`,
  `nodePackageMapType`, `registrySupportsTimeField`, and `sideEffectsCacheReadonly`) with
  exact replacement guidance, normalizing camelCase and kebab-case via `toCamelCase`. Fires
  as `FAIL` when `packageManager` or `devEngines.packageManager` pins pnpm `>=13`
  (including prereleases like `13.0.0-alpha.0`), and `WARN` otherwise (noting it warns in
  `>=12.28` and fails in `13.0.0`). On pnpm `>=13` pins, also catches the additional v10/v12
  keys removed in pnpm 13 (`onlyBuiltDependencies`, `onlyBuiltDependenciesFile`,
  `neverBuiltDependencies`, `ignoredBuiltDependencies`, `enablePnp`, `npmPath`, `unsafePerm`,
  `useBetaCli`, `scriptsPrependNodePath`, and `projectScopedOptionalPeers`) while keeping
  them recognized under pnpm 12 pins.
- **`pnpm13-discontinued-exe` (FAIL or WARN).** Detects discontinued `@pnpm/exe`
  references across `package.json` (`packageManager`, `devEngines`, dependency maps, and
  `scripts`), Dockerfile `ENV`/`ARG`/`RUN` instructions, GitHub Actions workflows, and
  composite actions, recommending `pnpm` instead while ignoring uninstall cleanup commands
  such as `npm uninstall -g @pnpm/exe`. Fails when targeting pnpm `>=13` and warns otherwise.
- **`pnpm13-lockfile-v9` (FAIL or WARN).** Flags `lockfile.format: v9` in
  `pnpm-workspace.yaml` (case-insensitive) with exact line lookup, failing on pnpm `>=13`
  pins and warning otherwise.
- **`pnpm13-override-version-ref` (FAIL or WARN).** Flags `$`-prefixed version references
  in flat `overrides` and structured `overrides.rules` in `pnpm-workspace.yaml`
  (`ERR_PNPM_OVERRIDE_VERSION_REFERENCE`), recommending `catalog:` in both dependency and
  override.
- **`pnpm13-removed-env-command` (FAIL or WARN).** Detects `pnpm env` invocations in
  Dockerfiles, GitHub Actions workflows, composite actions, and `package.json#scripts`
  (`ERR_PNPM_ENV_REMOVED`), recommending `pnpm runtime set node <version> -g`,
  `pnpm runtime unset node -g`, and `pnpm view node versions`, while ignoring `env VAR=1
  pnpm ...` prefixes and `pnpm run env`.
- **`pnpm13-removed-cli-flag` (FAIL or WARN).** Detects `--node-experimental-package-map`
  (recommending `nodePackageMap.mode`) and `--side-effects-cache-readonly` (recommending
  `sideEffectsCache.write: false`) in Dockerfiles, workflows, composite actions, and
  `package.json#scripts`, ignoring arguments after `--`.
- **`pnpm13-unscoped-npmrc-auth` (FAIL or WARN).** Discovers `.npmrc` and `auth.ini` files
  and flags unscoped `_authToken`, `_auth`, `username`, `_password`, `tokenHelper`, `cert`,
  and `key` entries (`ERR_PNPM_UNSCOPED_AUTH`), deriving registry-scoped key suggestions
  from any `registry=` setting in the same file (defaulting to `//registry.npmjs.org/:<key>`)
  while never emitting secret values in findings, JSON, or SARIF.
- **SARIF 2.1.0 output (`--sarif` and `formatSarif`).** Adds `src/sarif.js` and the `--sarif`
  CLI flag (mutually exclusive with `--json`) emitting SchemaStore SARIF 2.1.0 JSON with
  rule descriptors for all 19 rules, normalized POSIX artifact URIs, optional line regions,
  and programmatic `formatSarif` export from `src/index.js` and `src/report.js`.
- **`permissions` in `BUILD_APPROVAL_KEYS`.** Recognizes pnpm 12.15+/13 `permissions`
  alongside `allowBuilds` when checking `docker-missing-ci-env`.
- **`examples/v13-project`.** Runnable demo for the pnpm 12.28+ to pnpm 13 checks.

### Changed

- **Expanded `package.json#scripts` CLI flag scanning.** `pnpm12-resolution-only` and
  `pnpm12-frozen-lockfile-value` now also scan `package.json#scripts` alongside Dockerfiles,
  workflows, and composite actions via a shared invocation checker in `src/pnpm-commands.js`.

- **pnpm 12.29.0 / 13.0.0-alpha.0 workspace settings snapshot.** Updated `src/pnpm-settings.js`
  to `2026-12-11` (`12.29.0 / 13.0.0-alpha.0`), adding `editor`, `ghReleaseTools`,
  `globalPackagesConfig`, `projectScopedOptionalPeers`, `referenceTime`,
  `symlinkedLockfileTargetDirs`, and `warnUnusedOverrides`, plus machine-refused keys (`ci`,
  `globalPackagesConfig`, `globalShims`, `otp`, `symlinkedLockfileTargetDirs`, `tools`).
- **`package-json-pnpm-field` pnpm 13 guidance.** Inspects deprecated keys found inside
  `package.json#pnpm` against `DEPRECATED_V13_SETTINGS` so fix messages name the pnpm 13
  replacement target (such as `overrides` or `registries`) instead of advising a verbatim
  copy to `pnpm-workspace.yaml`.
- **Report footers and CLI help.** Added `https://pnpm.io/blog/releases/12.28.0` to text,
  Markdown summary, and CLI help footers, and updated `examples/clean-project/pnpm-workspace.yaml`
  to use non-deprecated `overrides` and `allowBuilds`.

## [1.5.0] - 2026-12-05

### Added

- **`pnpm12-frozen-lockfile-value` (FAIL).** Flags `pnpm install --frozen-lockfile false`,
  `--frozen-lockfile true`, `--frozen-lockfile=false`, and `--frozen-lockfile=true` in
  Dockerfile `RUN` lines, workflow `run:` blocks, and local composite actions. Recommends
  `pnpm install --no-frozen-lockfile` for `false` and bare `pnpm install --frozen-lockfile`
  for `true`.
- **pnpm 12.15.0 workspace settings snapshot.** Updated `src/pnpm-settings.js` to
  2026-10-21 (`pnpm 12.15.0`), adding `addMissingPeerTypes`, `autoDedupe`, `bootConfig`,
  `forceIgnoresPlatform`, `include`, `macosBackup`, `maxTarballUnpackedSize`,
  `modulesDirsByProjectName`, `nodePackageMap`, `permissions`, `publishWaitTimeout`,
  `remoteCache`, `saveTypes`, `skills`, and `storeIndexFormat`.

### Fixed

- `parsePnpmInvocation` and `splitSegments` now collapse backslash line continuations in
  workflow `run:` blocks, skip leading inline env assignments and `env` prefixes before
  `pnpm`, and consume a `true`/`false` literal immediately after `--frozen-lockfile` instead
  of treating it as a subcommand or package argument, while preserving bare
  `--frozen-lockfile`, `--filter false`, and arguments past `--`.
- `yamlSource.runLine` falls back to matching whitespace-normalized tokens across
  backslash continuations in block scalars so multi-line workflow commands report their
  starting line.
- `locateSegmentLine` in `check-dockerfiles.js` advances a per-`RUN` physical-line cursor
  and matches `invocation.segment` first, fixing line reporting when a multi-line `RUN`
  chain calls `pnpm install` more than once.
- `toCamelCase` in `src/pnpm-settings.js` preserves digits in setting names instead of
  dropping them.

## [1.4.0] - 2026-11-01

### Added

- Discover local `action.yml` and `action.yaml` manifests and check composite
  action steps for ignored npm configuration, unsupported global installs,
  removed resolution-only flags and shadowed built-in commands. Reuse workflow
  rule IDs, suppression and environment autofixes. Report discovered action
  manifests separately in `scanned.actions` and the text summary.
- Cover reusable workflows, non-composite exclusions, malformed manifests,
  dry-run/idempotent fixes and dependency/build directory exclusions in regressions.

### Fixed

- Use structural YAML source locations for workflow and composite step keys and
  commands. Repeated keys can be fixed independently without touching inputs or
  block-scalar text. Leave aliases, shared anchors, flow mappings, escaped keys
  and existing replacement-key collisions for manual review. Explain skipped
  fixes instead of silently dropping findings without safe source lines.

## [1.3.2] - 2026-10-19

### Changed

- Update js-yaml from 5.4.1 to 5.4.2 and regenerate the committed action bundle.

## [1.3.1] — 2026-09-22

### Fixed

- **js-yaml 5.4.1 shipped to npm and `@v1`.** The bump merged after the 1.3.0 tag,
  so the released bundle still embedded 5.3.0. 5.4.1 caps merge sequence size and
  counts empty mappings toward `maxTotalMergeKeys`, closing a CPU-exhaustion path
  ([nodeca/js-yaml#797](https://github.com/nodeca/js-yaml/issues/797)). This tool
  parses workflow files and `pnpm-workspace.yaml` out of whatever repository it runs
  against, so the parser is reached by input the runner did not write. No rule
  behaviour change.

## [1.3.0] — 2026-09-22

### Added

- **Three rules for the v11 to v12 hop.** pnpm 12.0 landed on 2026-08-26, after the
  last release here. The v10 to v11 rules are unchanged.
- **`pnpm12-resolution-only` (FAIL).** A Dockerfile `RUN` line or a workflow `run:`
  block calling `pnpm install --resolution-only`. pnpm 12 does not implement the flag
  and rejects the command with `error: unexpected argument '--resolution-only' found`,
  so the step exits non-zero. The replacement is `pnpm peers check`, which reads the
  peer dependency issues out of the lockfile and needs neither a re-resolution nor an
  install. This is the only change in pnpm 12 that stops a build rather than changing
  a result.
- **`pnpm12-unknown-workspace-setting` (FAIL or WARN).** A top-level key in
  `pnpm-workspace.yaml` that is not a pnpm setting. pnpm 11 ignored such a key without
  a word, so a misspelled `minimumReleaseAge` reads as a policy in force while it has
  never applied. Severity follows pnpm's own split: FAIL when package.json pins pnpm
  through `packageManager` or `devEngines.packageManager`, because pnpm 12 then stops
  the command with `ERR_PNPM_UNRECOGNIZED_WORKSPACE_SETTINGS`, and WARN otherwise. A
  key within edit distance 2 of a real setting is named in the message. A key that is
  nowhere near one stays a warning even under a pin, so a setting introduced by a
  future pnpm never hard-fails a green pipeline.
- **`pnpm12-ssh-git-dependency` (WARN).** A dependency specified as
  `git+ssh://git@github.com/...` (or gitlab.com, or bitbucket.org). pnpm 12 resolves
  every specifier for those three hosts through the HTTPS URL and never records an SSH
  one, so an image or runner holding only an SSH deploy key loses access. The fix is
  `git config --global url."git@github.com:".insteadOf https://github.com/`. Hosts pnpm
  does not recognise keep their exact URL, and a URL carrying embedded credentials is
  left alone, so neither is flagged.
- **`src/pnpm-settings.js`**, a snapshot of the 288 settings pnpm recognises, read from
  pnpm's own recognizer on 2026-09-21 against pnpm 12.5.1, with the 30 keys pnpm
  refuses from a workspace file rather than erroring on.

### Changed

- `--help` splits its rule list into v10 to v11 and v11 to v12 sections.
- A workflow `run:` finding now points at the step that carries the command instead of
  the first line mentioning the same subcommand. This also corrects the line on a v11
  finding when one workflow runs the same pnpm subcommand twice: two `pnpm rebuild`
  steps used to be reported at the first step's line, twice.
- The clean-run summary and the job summary mention v12.
- A `packageManager` pin carrying a corepack `+sha512` hash is quoted by version alone.
- Annotation titles read `pnpm11-ci-guard: <rule>` instead of `pnpm v11: <rule>`, which was
  wrong on a v12 finding and inconsistent with the tool's own error annotations.
- The `unreadable-input` finding for a file that cannot be read or does not parse as YAML
  now comes from one builder in `src/findings.js` instead of a copy per checker. Output is
  byte-identical, verified against a recorded baseline over every fixture in both modes.

### Fixed

- **A backslash in a finding message no longer breaks the job summary table.** The cell
  escaper handled `|` but not `\`, so a message containing `\|` produced an escaped
  backslash followed by a live column break. Caught by CodeQL on the release PR.

### Not changed

- **`--fix` does not touch the new rules, deliberately.** Rewriting
  `--resolution-only` into a separate `pnpm peers check` step changes what the pipeline
  does, and inserting a git config line into someone's image is not a mechanical edit.

## [1.2.3] — 2026-08-10

### Fixed

- **`dist/action.js` rebuilt for js-yaml 5.2.3.** Dependabot bumped the dependency
  but does not regenerate the committed bundle, so the published action still
  embedded 5.2.2. Consumers pinning `@v1` were running the older parser.

## [1.2.2] — 2026-07-27

### Changed

- **`action.yml` description shortened to 125 characters** to satisfy the GitHub
  Marketplace limit (it was 209, which blocked publishing). No behaviour change.

## [1.2.1] — 2026-07-27

### Fixed

- **README action snippet moved off `actions/checkout@v4`**, three majors behind
  current. That README ships in the npm tarball, so the package page was handing
  out a stale action to anyone copying it. No code change.

## [1.2.0] — 2026-07-27

Everything this repo depends on is now on its current major, and kept there
automatically rather than by memory.

### Changed

- **js-yaml 4 → 5.2.2.** The parsing API used here (`load`, `err.mark.line`,
  `err.reason`) is unchanged; all 93 tests pass untouched. js-yaml 5 renamed its
  CommonJS bundle to `dist/js-yaml.cjs.js`, so `scripts/build-action.js` now probes
  both layouts, verifies whichever it finds pulls in nothing external before inlining
  it, and strips the sourcemap comment that would otherwise dangle in `dist/action.js`.
- **`actions/checkout` v4 → v7**, **`actions/setup-node` v4 → v7** in CI.
- **CI matrix adds Node 26**, now ubuntu + windows × node 18/20/22/24/26.

### Added

- **`.github/dependabot.yml`** — weekly grouped updates for npm and github-actions,
  so this does not go stale again.

### Not changed

- `runs.using: node24` in `action.yml`. Verified against GitHub's metadata-syntax
  reference: `node20` and `node24` are the only JavaScript action runtimes, so this
  is already the newest available. There is no `node26`.

## [1.1.0] — 2026-07-27

Repositioned around the gap pnpm's own tooling leaves open, after confirming that
the official `pnpm-v10-to-v11` codemod exists, covers `package.json`/`.npmrc`/
`pnpm-workspace.yaml`, and explicitly declines the `npm_config_*` → `pnpm_config_*`
rename that the migration guide tells you to perform "wherever they are set (CI
configs, shell profiles, Docker images)".

### Added

- **`--fix` / `--fix-dry-run`** — performs that rename in Dockerfiles and workflow
  YAML, and inserts the missing `COPY pnpm-workspace.yaml`. Rewrites only the key
  token, never URL-scoped auth, preserves CRLF, idempotent, and re-scans afterwards
  so the report reflects disk. Deliberately does **not** migrate the `pnpm` field —
  it points at pnpm's codemod instead.
- **`shadowed-builtin-call`** (FAIL) — a Dockerfile or workflow runs
  `pnpm rebuild`/`clean`/`setup`/`deploy` while a script of that name exists, so the
  call silently changed meaning in v11. Requires reading `package.json` and the
  Dockerfile together.
- **`unsupported-global-install`** (FAIL) — bare `pnpm install -g`, removed in v11.
- **`docker-missing-ci-env`** (WARN) — the project gates dependency build scripts but
  the image never sets `ENV CI=true`, so v11 prompts and hangs the build.
- **`--ignore <rules>`** CLI flag and `ignore` Action input, so one noisy rule cannot
  force a team to drop the whole tool.
- `ignored` / `suppressed` in the JSON payload.

### Changed

- README now leads with the codemod relationship and tells users to run the codemod.
- `docker-missing-ci-env` requires the project to actually gate build scripts
  (`allowBuilds` / `onlyBuiltDependencies` / … in `package.json#pnpm` or
  `pnpm-workspace.yaml`). Measured unconditionally it fired on **14 of 14** real
  Dockerfiles; gated, it fires on 9 genuine cases.
- pnpm invocations are now parsed rather than regex-matched, so `pnpm import`,
  `pnpm run install-deps`, `corepack pnpm i` and `--mount=…` prefixes are all
  classified correctly.

### Removed

- **`shadowed-builtin-script`** — reporting a script merely *named* `clean`/`rebuild`
  produced 40 findings across 15 real repos, 33 of them a `clean` script in a single
  monorepo, and it is harmless until something calls it. The declaration is now only
  used to qualify `shadowed-builtin-call`.

## [1.0.0] — 2026-07-27

First release.

### Added

- **Detection 1** — `ENV`/`ARG npm_config_*` in Dockerfiles (`WARN`), reported with
  the exact physical line and the `pnpm_config_*` rename. Understands backslash
  continuations, multiple assignments per instruction, the legacy `ENV KEY value`
  form, `# escape=` parser directives and upper-case `NPM_CONFIG_*`.
- **Detection 2** — `env.npm_config_*` in `.github/workflows/*.yml` (`WARN`), walked
  at workflow root, job and step level, naming the job or step in the message.
- **Detection 3** — a top-level `pnpm` field in `package.json` (`FAIL`), listing the
  keys found. Checks workspace package manifests as well as the root, and tracks
  brace depth so a `"pnpm"` devDependency is not mistaken for the field.
- **Detection 4** — a Dockerfile that runs `pnpm install`/`pnpm i` without copying
  `pnpm-workspace.yaml` (`FAIL`), only when that file exists at the project root.
  A `COPY . .` or a multi-file COPY naming the file satisfies it, but only when it
  precedes the install.
- **Exemption** — `npm_config_//…` URL-scoped registry auth is never flagged; pnpm
  11.6+ still reads it.
- CLI: `npx pnpm11-ci-guard [--dir path] [--json] [--mode fail|warn] [--color] [--help] [--version]`.
- GitHub Action (`runs.using: node24`) with `root-dir` and `mode` inputs;
  `fail-count`, `warn-count`, `ok` and `json` outputs; inline file/line annotations
  and a job-summary table.
- Self-contained `dist/action.js` bundle (js-yaml inlined) built by
  `npm run build`, with a test asserting the committed copy is not stale.
- `examples/broken-project` and `examples/clean-project` for a before/after demo.

[1.0.0]: https://github.com/Booyaka101/pnpm11-ci-guard/releases/tag/v1.0.0
