'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const { scan, ScanError, RULES, ALL_RULES } = require('../src/index.js');
const {
  parsePnpmInvocation,
  findPnpmInvocations,
  isUnsupportedGlobalInstall,
  usesRemovedResolutionOnly,
  usesExplicitFrozenLockfileValue,
  frozenLockfileFinding,
  shadowedBuiltinCall,
} = require('../src/pnpm-commands.js');
const { httpsResolvedSshHost, readPnpmPin } = require('../src/check-package-json.js');
const {
  SNAPSHOT_DATE,
  SNAPSHOT_PNPM_VERSION,
  KNOWN_SETTINGS,
  REFUSED_SETTINGS,
  DEPRECATED_V13_SETTINGS,
  toCamelCase,
  isKnownSetting,
  isRefusedSetting,
  closestKnownSetting,
  isPnpm13OrHigherSpec,
} = require('../src/pnpm-settings.js');
const { formatText, formatMarkdown } = require('../src/report.js');
const { applyFixes } = require('../src/fix.js');

const FIXTURES = path.join(__dirname, 'fixtures');
const fixture = (name) => path.join(FIXTURES, name);
const byRule = (findings, rule) => findings.filter((f) => f.rule === rule);
const shorts = (findings) => findings.map((f) => f.short).join('\n');

// --- shell parsing --------------------------------------------------------

test('parsePnpmInvocation identifies the subcommand past flags', () => {
  assert.equal(parsePnpmInvocation('pnpm install --frozen-lockfile').subcommand, 'install');
  assert.equal(parsePnpmInvocation('pnpm --filter web rebuild').subcommand, 'rebuild');
  assert.equal(parsePnpmInvocation('corepack pnpm i').subcommand, 'i');
  assert.equal(parsePnpmInvocation('/usr/local/bin/pnpm run build').subcommand, 'run');
  assert.equal(
    parsePnpmInvocation('--mount=type=cache,target=/pnpm/store pnpm install -r').subcommand,
    'install'
  );
});

test('parsePnpmInvocation ignores programs that are not pnpm', () => {
  assert.equal(parsePnpmInvocation('npm install -g pnpm'), null);
  assert.equal(parsePnpmInvocation('echo pnpm install'), null);
  assert.equal(parsePnpmInvocation('yarn install'), null);
});

test('findPnpmInvocations splits on shell operators', () => {
  const found = findPnpmInvocations('corepack enable && pnpm install --prod; pnpm run build');
  assert.deepEqual(found.map((f) => f.subcommand), ['install', 'run']);
});

test('isUnsupportedGlobalInstall only matches `pnpm install -g` with no package', () => {
  assert.equal(isUnsupportedGlobalInstall(parsePnpmInvocation('pnpm install -g')), true);
  assert.equal(isUnsupportedGlobalInstall(parsePnpmInvocation('pnpm install --global')), true);
  assert.equal(isUnsupportedGlobalInstall(parsePnpmInvocation('pnpm install -g typescript')), false);
  assert.equal(isUnsupportedGlobalInstall(parsePnpmInvocation('pnpm add -g typescript')), false);
  assert.equal(isUnsupportedGlobalInstall(parsePnpmInvocation('pnpm install')), false);
});

test('shadowedBuiltinCall matches the four shadowable built-ins only', () => {
  assert.equal(shadowedBuiltinCall(parsePnpmInvocation('pnpm rebuild')), 'rebuild');
  assert.equal(shadowedBuiltinCall(parsePnpmInvocation('pnpm clean')), 'clean');
  assert.equal(shadowedBuiltinCall(parsePnpmInvocation('pnpm setup')), 'setup');
  assert.equal(shadowedBuiltinCall(parsePnpmInvocation('pnpm deploy')), 'deploy');
  assert.equal(shadowedBuiltinCall(parsePnpmInvocation('pnpm build')), null);
  assert.equal(shadowedBuiltinCall(parsePnpmInvocation('pnpm run rebuild')), null);
});

// --- DETECTION 5 ----------------------------------------------------------

test('DETECTION 5 — a shadowing script alone is NOT reported', () => {
  // Measured on 15 real repos: reporting the declaration produced 40 findings,
  // 33 of them a `clean` script in one monorepo. Only a real call site matters.
  const result = scan({ dir: fixture('clean-shadow-only') });
  assert.deepEqual(result.fail, []);
  assert.deepEqual(result.warn, [], shorts(result.warn));
});

test('DETECTION 5 — it fires as a FAIL where a call site actually uses it', () => {
  const result = scan({ dir: fixture('shadowed') });
  const fails = byRule(result.fail, RULES.SHADOWED_BUILTIN_CALL);

  // Dockerfile: `pnpm rebuild` and `pnpm --filter web rebuild`. Workflow: `pnpm clean`.
  assert.equal(fails.length, 3, shorts(fails));
  assert.deepEqual(fails.map((f) => f.key).sort(), ['clean', 'rebuild', 'rebuild']);
  assert.ok(fails.some((f) => f.file === 'Dockerfile'));
  assert.ok(fails.some((f) => f.file === '.github/workflows/ci.yml'));
  assert.match(fails[0].message, /silently runs that script instead/);
  assert.match(fails[0].message, /`pnpm pm \w+` for the built-in/);
});

test('DETECTION 5 — `pnpm run <name>` is never flagged as a call site', () => {
  const result = scan({ dir: fixture('shadowed') });
  const inDockerfile = byRule(result.fail, RULES.SHADOWED_BUILTIN_CALL)
    .filter((f) => f.file === 'Dockerfile');

  // Dockerfile lines 8 and 9 are `pnpm run rebuild` / `pnpm run clean` — explicit
  // script calls that meant the script all along, so they must not be flagged.
  assert.deepEqual(inDockerfile.map((f) => f.line).sort(), [6, 7], shorts(inDockerfile));
});

test('DETECTION 5 — a `pnpm rebuild` call with no matching script is not flagged', () => {
  // The call site only changed meaning if a script of that name exists.
  const result = scan({ dir: fixture('global-install') });
  assert.equal(byRule(result.fail, RULES.SHADOWED_BUILTIN_CALL).length, 0);
});

// --- DETECTION 6 ----------------------------------------------------------

test('DETECTION 6 — bare `pnpm install -g` is a FAIL, argument forms are not', () => {
  const result = scan({ dir: fixture('global-install') });
  const fails = byRule(result.fail, RULES.UNSUPPORTED_GLOBAL_INSTALL);

  assert.equal(fails.length, 1, shorts(result.fail));
  assert.equal(fails[0].line, 5, 'only the bare `pnpm install -g` on line 5');
  assert.match(fails[0].message, /use `pnpm add -g <pkg>`/);
});

test('DETECTION 6 — `npm install -g pnpm` is not a pnpm invocation', () => {
  const result = scan({ dir: fixture('global-install') });
  assert.equal(result.fail.filter((f) => f.line === 8).length, 0);
});

// --- DETECTION 7 ----------------------------------------------------------

test('DETECTION 7 — a pnpm install with no ENV CI=true warns about hanging', () => {
  const result = scan({ dir: fixture('ci-env') });
  const warns = byRule(result.warn, RULES.DOCKER_MISSING_CI_ENV);

  assert.deepEqual(warns.map((f) => f.file).sort(), ['Dockerfile.disabled', 'Dockerfile.missing']);
  assert.match(warns[0].message, /gates dependency build scripts/);
  assert.match(warns[0].message, /hangs the image build/);
});

test('DETECTION 7 — it stays silent when the project does not gate build scripts', () => {
  // Same Dockerfile shape, but no allowBuilds/onlyBuiltDependencies anywhere.
  const result = scan({ dir: fixture('no-workspace') });
  assert.equal(byRule(result.warn, RULES.DOCKER_MISSING_CI_ENV).length, 0, shorts(result.warn));
});

test('DETECTION 7 — ENV CI=true silences it', () => {
  const result = scan({ dir: fixture('ci-env') });
  const warns = byRule(result.warn, RULES.DOCKER_MISSING_CI_ENV);
  assert.equal(warns.some((f) => f.file === 'Dockerfile.ok'), false);
});

// --- --ignore -------------------------------------------------------------

test('--ignore suppresses a rule and records how many it dropped', () => {
  const before = scan({ dir: fixture('ci-env') });
  const after = scan({ dir: fixture('ci-env'), ignore: RULES.DOCKER_MISSING_CI_ENV });

  assert.ok(byRule(before.warn, RULES.DOCKER_MISSING_CI_ENV).length > 0);
  assert.equal(byRule(after.warn, RULES.DOCKER_MISSING_CI_ENV).length, 0);
  assert.equal(after.suppressed, byRule(before.warn, RULES.DOCKER_MISSING_CI_ENV).length);
  assert.deepEqual(after.ignored, [RULES.DOCKER_MISSING_CI_ENV]);
  assert.match(after.summary, /suppressed by --ignore/);
});

test('--ignore can flip a failing scan to a passing one', () => {
  const before = scan({ dir: fixture('global-install') });
  const after = scan({ dir: fixture('global-install'), ignore: RULES.UNSUPPORTED_GLOBAL_INSTALL });
  assert.equal(before.exitCode, 1);
  assert.equal(after.exitCode, 0);
});

test('--ignore accepts a comma-separated list and an array', () => {
  const csv = scan({ dir: fixture('shadowed'), ignore: 'shadowed-builtin-call,docker-missing-ci-env' });
  const arr = scan({ dir: fixture('shadowed'), ignore: ['shadowed-builtin-call', 'docker-missing-ci-env'] });
  assert.equal(csv.fail.length, arr.fail.length);
  assert.equal(byRule(csv.fail, RULES.SHADOWED_BUILTIN_CALL).length, 0);
});

test('an unknown rule id in --ignore fails fast and lists the valid ones', () => {
  assert.throws(() => scan({ dir: fixture('clean'), ignore: 'no-such-rule' }), (err) => {
    assert.ok(err instanceof ScanError);
    assert.equal(err.code, 'BAD_RULE');
    assert.match(err.message, /Unknown rule id in --ignore: no-such-rule/);
    assert.match(err.message, /Known rules:/);
    return true;
  });
});

test('every rule id a finding can carry is in ALL_RULES', () => {
  const dirs = ['full', 'shadowed', 'global-install', 'ci-env', 'malformed', 'copy-after-install'];
  const seen = new Set();
  for (const dir of dirs) {
    const result = scan({ dir: fixture(dir) });
    for (const f of [...result.fail, ...result.warn]) seen.add(f.rule);
  }
  assert.ok(seen.size >= 7, `expected most rules to be exercised, saw ${[...seen].join(', ')}`);
  for (const rule of seen) assert.ok(ALL_RULES.includes(rule), `${rule} missing from ALL_RULES`);
});

// --- pnpm v11 to v12 ------------------------------------------------------

test('usesRemovedResolutionOnly only matches an install carrying the flag', () => {
  const only = (cmd) => usesRemovedResolutionOnly(findPnpmInvocations(cmd)[0]);
  assert.equal(only('pnpm install --resolution-only'), true);
  assert.equal(only('pnpm i --frozen-lockfile --resolution-only'), true);
  assert.equal(only('pnpm install --frozen-lockfile'), false);
  assert.equal(only('pnpm peers check'), false);
  assert.equal(only('pnpm update --resolution-only'), false);
});

test('the worked example: a pinned project fails on the flag and on the typo', () => {
  const result = scan({ dir: fixture('v12-pinned') });

  assert.equal(result.exitCode, 1);
  assert.equal(result.fail.length, 2, shorts(result.fail));
  assert.equal(result.warn.length, 0, shorts(result.warn));

  const [flag] = byRule(result.fail, RULES.PNPM12_RESOLUTION_ONLY);
  assert.equal(flag.file, 'Dockerfile');
  assert.equal(flag.line, 6);
  assert.match(flag.message, /unexpected argument '--resolution-only' found/);
  assert.match(flag.message, /pnpm peers check/);
  assert.match(flag.message, /neither a re-resolution nor an install/);

  const [setting] = byRule(result.fail, RULES.PNPM12_UNKNOWN_WORKSPACE_SETTING);
  assert.equal(setting.file, 'pnpm-workspace.yaml');
  assert.equal(setting.line, 4);
  assert.match(setting.message, /ERR_PNPM_UNRECOGNIZED_WORKSPACE_SETTINGS/);
  assert.match(setting.message, /minimumReleaseAge/);
  assert.match(setting.message, /packageManager \(pnpm@12\.5\.1\)/);
});

test('dropping the pnpm pin turns the same typo into a warning', () => {
  const result = scan({ dir: fixture('v12-unpinned') });

  assert.equal(byRule(result.fail, RULES.PNPM12_UNKNOWN_WORKSPACE_SETTING).length, 0);
  const [setting] = byRule(result.warn, RULES.PNPM12_UNKNOWN_WORKSPACE_SETTING);
  assert.equal(setting.severity, 'warn');
  assert.match(setting.message, /minimumReleaseAge/);
  assert.match(setting.message, /once package\.json pins pnpm/);

  // The removed flag still fails, so the exit code does not move.
  assert.equal(byRule(result.fail, RULES.PNPM12_RESOLUTION_ONLY).length, 1);
  assert.equal(result.exitCode, 1);
});

test('devEngines.packageManager counts as a pin, in object or list form', () => {
  const object = readPnpmPin({
    devEngines: { packageManager: { name: 'pnpm', version: '12.5.1' } },
  });
  assert.deepEqual(object, { source: 'devEngines.packageManager', spec: '12.5.1' });

  const list = readPnpmPin({ devEngines: { packageManager: [{ name: 'pnpm', version: '^12' }] } });
  assert.deepEqual(list, { source: 'devEngines.packageManager', spec: '^12' });

  assert.equal(readPnpmPin({ devEngines: { packageManager: { name: 'yarn' } } }), null);
  assert.equal(readPnpmPin({ packageManager: 'yarn@4.9.1' }), null);
  assert.deepEqual(readPnpmPin({ packageManager: 'pnpm@12.5.1' }), {
    source: 'packageManager',
    spec: '12.5.1',
  });
});

test('an unknown key that is not a near miss stays a warning even under a pin', () => {
  const result = scan({ dir: fixture('v12-git-ssh') });
  const [setting] = byRule(result.warn, RULES.PNPM12_UNKNOWN_WORKSPACE_SETTING);

  assert.equal(setting.key, 'quantumEntanglementMode');
  assert.equal(setting.severity, 'warn');
  assert.match(setting.message, /nowhere near a known setting/);
  assert.ok(setting.message.includes(SNAPSHOT_DATE));
  assert.equal(byRule(result.fail, RULES.PNPM12_UNKNOWN_WORKSPACE_SETTING).length, 0);
});

test('the removed flag is caught in a workflow run block too', () => {
  const result = scan({ dir: fixture('v12-git-ssh') });
  const [flag] = byRule(result.fail, RULES.PNPM12_RESOLUTION_ONLY);

  assert.equal(flag.file, '.github/workflows/ci.yml');
  assert.equal(flag.line, 10, 'points at the step carrying the flag, not the first pnpm install');
  assert.match(flag.context, /Check peers/);
});

test('ssh git dependencies are flagged only for the hosts pnpm 12 resolves over HTTPS', () => {
  const result = scan({ dir: fixture('v12-git-ssh') });
  const ssh = byRule(result.warn, RULES.PNPM12_SSH_GIT_DEPENDENCY);

  assert.deepEqual(ssh.map((f) => f.key).sort(), [
    'dependencies.design-tokens',
    'dependencies.internal-lib',
    'devDependencies.build-helpers',
  ]);
  for (const finding of ssh) assert.equal(finding.severity, 'warn');

  const github = ssh.find((f) => f.key === 'dependencies.internal-lib');
  assert.equal(
    github.fix,
    'git config --global url."git@github.com:".insteadOf https://github.com/'
  );
  const bitbucket = ssh.find((f) => f.key === 'devDependencies.build-helpers');
  assert.equal(
    bitbucket.fix,
    'git config --global url."git@bitbucket.org:".insteadOf https://bitbucket.org/'
  );
});

test('an ssh url with embedded credentials, an unknown host or https is left alone', () => {
  assert.equal(httpsResolvedSshHost('git+ssh://acme:s3cret@bitbucket.org/a/b.git'), null);
  assert.equal(httpsResolvedSshHost('git+ssh://git@git.acme.dev/a/b.git'), null);
  assert.equal(httpsResolvedSshHost('git+https://github.com/a/b.git'), null);
  assert.equal(httpsResolvedSshHost('github:kevva/is-positive'), null);
  assert.equal(httpsResolvedSshHost('^1.3.0'), null);
  assert.equal(httpsResolvedSshHost(null), null);
  assert.equal(httpsResolvedSshHost('git+ssh://git@GitHub.com/a/b.git'), 'github.com');
  assert.equal(httpsResolvedSshHost('git+ssh://git@github.com:a/b.git'), 'github.com');
  assert.equal(httpsResolvedSshHost('ssh://git@gitlab.com/a/b.git'), 'gitlab.com');
});

test('the settings snapshot follows what pnpm itself recognises', () => {
  assert.ok(isKnownSetting('minimumReleaseAge'));
  assert.ok(isKnownSetting('node-linker'), 'kebab-case spellings are recognised too');
  assert.ok(isKnownSetting('onlyBuiltDependencies'), 'still a setting in pnpm 12');
  assert.ok(!isKnownSetting('minimumReleasAge'));

  assert.ok(isRefusedSetting('packageManager'), 'pnpm warns about these instead of erroring');
  assert.ok(isRefusedSetting('globalBinDir'));

  assert.equal(closestKnownSetting('minimumReleasAge').name, 'minimumReleaseAge');
  assert.equal(closestKnownSetting('minimumReleasAge').distance, 1);
  assert.equal(closestKnownSetting('quantumEntanglementMode'), null);
});

test('a v12-ready project fires none of the three v11 to v12 rules', () => {
  for (const dir of ['v12-clean', 'clean']) {
    const result = scan({ dir: fixture(dir) });
    const v12 = [...result.fail, ...result.warn].filter((f) => f.rule.startsWith('pnpm12-'));
    assert.equal(v12.length, 0, `${dir}: ${shorts(v12)}`);
  }

  // A key with no value, a $schema directive and a kebab-case setting are all fine.
  const clean = scan({ dir: fixture('v12-clean') });
  assert.equal(clean.exitCode, 0);
  assert.equal(clean.ok, true);
});

test('the v11 to v12 rules can be suppressed like any other', () => {
  const result = scan({
    dir: fixture('v12-pinned'),
    ignore: 'pnpm12-resolution-only,pnpm12-unknown-workspace-setting',
  });

  assert.equal(result.fail.length, 0);
  assert.equal(result.exitCode, 0);
  assert.equal(result.suppressed, 2);
});

test('--fix fixes deterministic v12 typos while leaving semantic v12 rules untouched', () => {
  const result = scan({ dir: fixture('v12-pinned') });
  const fixResult = applyFixes(result, { rootDir: fixture('v12-pinned'), dryRun: true });

  assert.equal(fixResult.changed.length, 1);
  assert.equal(fixResult.changed[0].file, 'pnpm-workspace.yaml');
  assert.equal(fixResult.changed[0].edits[0].rule, 'pnpm12-unknown-workspace-setting');
  assert.deepEqual(fixResult.unfixable.map((f) => f.rule).sort(), [
    'pnpm12-resolution-only',
  ]);
});

test('a corepack pin carrying a sha512 hash is quoted by version alone', (t) => {
  const fs = require('node:fs');
  const os = require('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pnpm11-guard-pin-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const hash = `sha512.${'a'.repeat(128)}`;
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    `${JSON.stringify({ name: 'hashed', packageManager: `pnpm@12.5.1+${hash}` }, null, 2)}\n`
  );
  fs.writeFileSync(path.join(dir, 'pnpm-workspace.yaml'), 'minimumReleasAge: 1440\n');

  const [finding] = scan({ dir }).fail;
  assert.equal(finding.rule, RULES.PNPM12_UNKNOWN_WORKSPACE_SETTING);
  assert.match(finding.message, /packageManager \(pnpm@12\.5\.1\)/);
  assert.ok(!finding.message.includes(hash));
});

test('two pnpm steps with the same subcommand report their own lines', (t) => {
  const fs = require('node:fs');
  const os = require('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pnpm11-guard-lines-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  fs.mkdirSync(path.join(dir, '.github', 'workflows'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    `${JSON.stringify({ name: 'lines', scripts: { rebuild: 'node build.js' } }, null, 2)}\n`
  );
  fs.writeFileSync(
    path.join(dir, '.github', 'workflows', 'ci.yml'),
    [
      'name: CI',
      'on: push',
      'jobs:',
      '  build:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - name: First',
      '        run: pnpm rebuild --recursive',
      '      - name: Second',
      '        run: pnpm rebuild better-sqlite3',
      '',
    ].join('\n')
  );

  const found = byRule(scan({ dir }).fail, RULES.SHADOWED_BUILTIN_CALL);
  assert.deepEqual(
    found.map((f) => f.line),
    [8, 10]
  );
});

// --- pnpm 12: --frozen-lockfile explicit values & 12.15 workspace settings ---

test('usesExplicitFrozenLockfileValue catches = and space-separated booleans without false positives', () => {
  const spaceFalse = parsePnpmInvocation('pnpm install --frozen-lockfile false');
  assert.equal(spaceFalse.subcommand, 'install');
  assert.deepEqual(spaceFalse.args, []);
  assert.deepEqual(usesExplicitFrozenLockfileValue(spaceFalse), {
    raw: '--frozen-lockfile false',
    value: 'false',
  });

  const spaceTrue = parsePnpmInvocation('pnpm i --frozen-lockfile true');
  assert.equal(spaceTrue.subcommand, 'i');
  assert.deepEqual(usesExplicitFrozenLockfileValue(spaceTrue), {
    raw: '--frozen-lockfile true',
    value: 'true',
  });

  const eqFalse = parsePnpmInvocation('pnpm install --frozen-lockfile=false');
  assert.deepEqual(usesExplicitFrozenLockfileValue(eqFalse), {
    raw: '--frozen-lockfile=false',
    value: 'false',
  });

  const eqTrue = parsePnpmInvocation('pnpm install --frozen-lockfile=true');
  assert.deepEqual(usesExplicitFrozenLockfileValue(eqTrue), {
    raw: '--frozen-lockfile=true',
    value: 'true',
  });

  const beforeSub = parsePnpmInvocation('pnpm --frozen-lockfile false install');
  assert.equal(beforeSub.subcommand, 'install');
  assert.deepEqual(usesExplicitFrozenLockfileValue(beforeSub), {
    raw: '--frozen-lockfile false',
    value: 'false',
  });

  const bareBeforeSub = parsePnpmInvocation('pnpm --frozen-lockfile install');
  assert.equal(bareBeforeSub.subcommand, 'install');
  assert.equal(usesExplicitFrozenLockfileValue(bareBeforeSub), null);

  assert.equal(usesExplicitFrozenLockfileValue(parsePnpmInvocation('pnpm install --frozen-lockfile')), null);
  assert.equal(usesExplicitFrozenLockfileValue(parsePnpmInvocation('pnpm install --no-frozen-lockfile')), null);
  assert.equal(
    usesExplicitFrozenLockfileValue(parsePnpmInvocation('pnpm install --filter false --frozen-lockfile')),
    null
  );
  assert.equal(
    usesExplicitFrozenLockfileValue(parsePnpmInvocation('pnpm run build -- --frozen-lockfile false')),
    null
  );
  assert.equal(
    usesExplicitFrozenLockfileValue(parsePnpmInvocation('pnpm install -- --frozen-lockfile false')),
    null
  );
  assert.deepEqual(
    usesExplicitFrozenLockfileValue(parsePnpmInvocation('pnpm install --frozen-lockfile="true"')),
    { raw: '--frozen-lockfile="true"', value: 'true' }
  );
  assert.deepEqual(
    usesExplicitFrozenLockfileValue(parsePnpmInvocation("pnpm install --frozen-lockfile 'false'")),
    { raw: "--frozen-lockfile 'false'", value: 'false' }
  );
});

test('frozenLockfileFinding recommends --no-frozen-lockfile for false and bare --frozen-lockfile for true', () => {
  const f = frozenLockfileFinding({ file: '.github/workflows/ci.yml', line: 8, context: "step 'Install'", value: 'false', raw: '--frozen-lockfile false' });
  assert.equal(f.severity, 'fail');
  assert.equal(f.rule, RULES.PNPM12_FROZEN_LOCKFILE_VALUE);
  assert.match(f.message, /pnpm install --no-frozen-lockfile/);
  assert.match(f.fix, /pnpm install --no-frozen-lockfile/);

  const t = frozenLockfileFinding({ file: 'Dockerfile', line: 5, context: 'RUN', value: 'true', raw: '--frozen-lockfile=true' });
  assert.equal(t.severity, 'fail');
  assert.equal(t.rule, RULES.PNPM12_FROZEN_LOCKFILE_VALUE);
  assert.match(t.message, /pnpm install --frozen-lockfile/);
  assert.doesNotMatch(t.message, /--no-frozen-lockfile/);
  assert.match(t.fix, /pnpm install --frozen-lockfile/);
});

test('workflow, composite action, and multi-line Dockerfile detect explicit --frozen-lockfile values', (t) => {
  const fs = require('node:fs');
  const os = require('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pnpm11-guard-frozen-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  fs.mkdirSync(path.join(dir, '.github', 'workflows'), { recursive: true });
  fs.mkdirSync(path.join(dir, '.github', 'actions', 'deps'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'frozen-app' }));
  fs.writeFileSync(
    path.join(dir, 'Dockerfile'),
    [
      'FROM node:24-alpine',
      'RUN pnpm install --frozen-lockfile && \\',
      '    pnpm install --frozen-lockfile=true',
      'RUN pnpm i --frozen-lockfile=false',
      'RUN pnpm install --no-frozen-lockfile',
      '',
    ].join('\n')
  );
  fs.writeFileSync(
    path.join(dir, '.github', 'workflows', 'ci.yml'),
    [
      'name: CI',
      'on: push',
      'jobs:',
      '  build:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - name: Safe',
      '        run: pnpm install --frozen-lockfile',
      '      - name: Broken',
      '        run: pnpm install --frozen-lockfile false',
      '',
    ].join('\n')
  );
  fs.writeFileSync(
    path.join(dir, '.github', 'actions', 'deps', 'action.yml'),
    [
      'name: Deps',
      'runs:',
      '  using: composite',
      '  steps:',
      '    - name: Install',
      '      shell: bash',
      '      run: pnpm install --frozen-lockfile=false',
      '',
    ].join('\n')
  );

  const result = scan({ dir });
  const frozenFails = byRule(result.fail, RULES.PNPM12_FROZEN_LOCKFILE_VALUE);
  assert.equal(frozenFails.length, 4, shorts(frozenFails));

  const wf = frozenFails.find((f) => f.file === '.github/workflows/ci.yml');
  assert.equal(wf.line, 10);
  assert.match(wf.message, /pnpm install --no-frozen-lockfile/);

  const docker = frozenFails.filter((f) => f.file === 'Dockerfile');
  assert.deepEqual(docker.map((f) => f.line), [3, 4]);
  assert.match(docker[0].message, /pnpm install --frozen-lockfile/);
  assert.match(docker[1].message, /pnpm install --no-frozen-lockfile/);

  const action = frozenFails.find((f) => f.file === '.github/actions/deps/action.yml');
  assert.equal(action.line, 7);

  // --ignore suppresses it and --fix verifies and repairs all 4 sites across 3 files.
  const suppressed = scan({ dir, ignore: RULES.PNPM12_FROZEN_LOCKFILE_VALUE });
  assert.equal(suppressed.exitCode, 0);
  assert.equal(suppressed.suppressed, 4);

  const fixResult = applyFixes(result, { rootDir: dir, dryRun: true });
  assert.equal(fixResult.changed.length, 3);
  assert.equal(fixResult.unfixable.length, 0);
  assert.equal(fixResult.skipped.length, 0);
});

test('pnpm 12.31 / 13.0.0-alpha workspace settings snapshot recognises all new keys and normalises kebab-case', (t) => {
  const fs = require('node:fs');
  const os = require('node:os');

  assert.equal(SNAPSHOT_DATE, '2026-12-25');
  assert.equal(SNAPSHOT_PNPM_VERSION, '12.31.0 / 13.0.0-alpha');

  assert.deepEqual(KNOWN_SETTINGS, [...new Set(KNOWN_SETTINGS)].sort());
  assert.deepEqual(REFUSED_SETTINGS, [...new Set(REFUSED_SETTINGS)].sort());

  for (const key of [
    'addMissingPeerTypes',
    'autoDedupe',
    'bootConfig',
    'editor',
    'forceIgnoresPlatform',
    'ghReleaseTools',
    'globalPackagesConfig',
    'include',
    'lockfile',
    'maxTarballUnpackedSize',
    'modulesDirsByProjectName',
    'nodeLinker',
    'nodePackageMap',
    'permissions',
    'projectScopedOptionalPeers',
    'publishWaitTimeout',
    'referenceTime',
    'remoteCache',
    'saveTypes',
    'sideEffectsCache',
    'skills',
    'storeIndexFormat',
    'symlinkedLockfileTargetDirs',
    'warnUnusedOverrides',
    'auto-dedupe',
    'add-missing-peer-types',
    'gh-release-tools',
    'reference-time',
    'store-index-format',
    'warn-unused-overrides',
  ]) {
    assert.ok(isKnownSetting(key), `expected ${key} to be recognised`);
  }

  for (const key of ['ci', 'globalPackagesConfig', 'globalShims', 'macosBackup', 'otp', 'symlinkedLockfileTargetDirs', 'tools']) {
    assert.ok(isRefusedSetting(key), `expected ${key} to be refused`);
  }
  assert.equal(toCamelCase('--save-catalog-name'), 'saveCatalogName');
  assert.equal(toCamelCase('sha512'), 'sha512');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pnpm11-guard-v1229-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ name: 'v1229', packageManager: 'pnpm@12.29.0' }, null, 2)
  );
  fs.writeFileSync(
    path.join(dir, 'pnpm-workspace.yaml'),
    [
      'packages:',
      '  - packages/*',
      'autoDedupe: true',
      'include:',
      '  - packages/config.yaml',
      'permissions:',
      '  esbuild:',
      '    build: true',
      'addMissingPeerTypes: true',
      'storeIndexFormat: files',
      'ghReleaseTools:',
      '  just:',
      '    repo: casey/just',
      'referenceTime: 2026-12-01T00:00:00Z',
      'bootConfig:',
      '  minimumReleaseAge: 1440',
      'remoteCache:',
      '  org: acme',
      'lockfile:',
      '  integrityTarget: tar',
      '  includeResolutionSettings: true',
      'nodeLinker:',
      '  type: isolated',
      'sideEffectsCache:',
      '  exclude:',
      '    - husky',
      '',
    ].join('\n')
  );

  const result = scan({ dir });
  assert.deepEqual(result.fail, [], shorts(result.fail));
  assert.deepEqual(result.warn, [], shorts(result.warn));
  assert.equal(result.exitCode, 0);
});

test('pnpm 12.31 workspace shapes (unused: prune on permissions/patchedDependencies and tools.github.mirror) produce zero false positives', (t) => {
  const fs = require('node:fs');
  const os = require('node:os');

  assert.ok(isKnownSetting('patchedDependencies'));
  assert.ok(isKnownSetting('permissions'));
  assert.ok(isKnownSetting('tools'));
  assert.ok(isRefusedSetting('tools'));

  for (const spec of ['12.31.0', '13.0.0-alpha.0']) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pnpm11-guard-v1231-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

    fs.writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({ name: 'v1231', packageManager: `pnpm@${spec}` }, null, 2)
    );
    fs.writeFileSync(
      path.join(dir, 'pnpm-workspace.yaml'),
      [
        'packages:',
        '  - packages/*',
        'permissions:',
        '  unused: prune',
        '  rules:',
        '    esbuild:',
        '      build: true',
        'patchedDependencies:',
        '  unused: prune',
        '  rules:',
        '    foo@1.0.0: patches/foo@1.0.0.patch',
        'tools:',
        '  github:',
        '    mirror: https://mirror.example.com/',
        '',
      ].join('\n')
    );

    const result = scan({ dir });
    assert.deepEqual(result.fail, [], `${spec}: ${shorts(result.fail)}`);
    assert.deepEqual(result.warn, [], `${spec}: ${shorts(result.warn)}`);
    assert.equal(result.exitCode, 0);
  }
});

test('inline env prefixes and backslash-continued workflow and Dockerfile commands resolve accurately', (t) => {
  const fs = require('node:fs');
  const os = require('node:os');

  assert.deepEqual(
    usesExplicitFrozenLockfileValue(parsePnpmInvocation('CI=true pnpm install --frozen-lockfile false')),
    { raw: '--frozen-lockfile false', value: 'false' }
  );
  assert.deepEqual(
    usesExplicitFrozenLockfileValue(
      parsePnpmInvocation('env NODE_ENV=production corepack pnpm i --frozen-lockfile=true')
    ),
    { raw: '--frozen-lockfile=true', value: 'true' }
  );
  assert.equal(
    usesExplicitFrozenLockfileValue(parsePnpmInvocation('CI=true pnpm install --frozen-lockfile')),
    null
  );
  assert.equal(parsePnpmInvocation('FOO=pnpm echo hi'), null);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pnpm11-guard-cont-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  fs.mkdirSync(path.join(dir, '.github', 'workflows'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'cont-app' }));
  fs.writeFileSync(
    path.join(dir, '.github', 'workflows', 'ci.yml'),
    [
      'name: CI',
      'on: push',
      'jobs:',
      '  build:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - name: Multi-line',
      '        run: |',
      '          pnpm install \\',
      '            --frozen-lockfile false',
      '          pnpm install \\',
      '            --resolution-only',
      '',
    ].join('\n')
  );
  fs.writeFileSync(
    path.join(dir, 'Dockerfile'),
    [
      'FROM node:24-alpine',
      'RUN pnpm install --frozen-lockfile && \\',
      '    pnpm install \\',
      '    --frozen-lockfile false',
      '',
    ].join('\n')
  );

  const result = scan({ dir });
  const wfFrozen = byRule(result.fail, RULES.PNPM12_FROZEN_LOCKFILE_VALUE).find(
    (f) => f.file === '.github/workflows/ci.yml'
  );
  assert.ok(wfFrozen);
  assert.equal(wfFrozen.line, 9);

  const wfRes = byRule(result.fail, RULES.PNPM12_RESOLUTION_ONLY).find(
    (f) => f.file === '.github/workflows/ci.yml'
  );
  assert.ok(wfRes);
  assert.equal(wfRes.line, 11);

  const dockerFrozen = byRule(result.fail, RULES.PNPM12_FROZEN_LOCKFILE_VALUE).find(
    (f) => f.file === 'Dockerfile'
  );
  assert.ok(dockerFrozen);
  assert.equal(dockerFrozen.line, 3);
});

// --- pnpm 12.28+ to 13 readiness ------------------------------------------

test('DEPRECATED_V13_SETTINGS covers all 16 deprecated keys with exact guidance', () => {
  const expectedKeys = [
    'auditConfig',
    'auditLevel',
    'catalogPrune',
    'cleanupUnusedCatalogs',
    'dedupePeerDependents',
    'dedupePeers',
    'enableGlobalVirtualStore',
    'ignoredOptionalDependencies',
    'namedRegistries',
    'nodeExperimentalPackageMap',
    'nodePackageMapType',
    'peerDependencyRules',
    'registrySupportsTimeField',
    'sideEffectsCacheReadonly',
    'updateConfig',
    'warnUnusedOverrides',
  ];
  assert.deepEqual(Object.keys(DEPRECATED_V13_SETTINGS).sort(), expectedKeys.slice().sort());
  assert.match(DEPRECATED_V13_SETTINGS.enableGlobalVirtualStore, /virtualStoreType.*global.*project/);
  assert.match(DEPRECATED_V13_SETTINGS.catalogPrune, /catalog\.unused: prune/);
  assert.match(DEPRECATED_V13_SETTINGS.cleanupUnusedCatalogs, /catalog\.unused: prune/);
  assert.match(DEPRECATED_V13_SETTINGS.warnUnusedOverrides, /overrides\.unused/);
  assert.match(DEPRECATED_V13_SETTINGS.namedRegistries, /registries/);
  assert.match(DEPRECATED_V13_SETTINGS.auditLevel, /audit\.level/);
  assert.match(DEPRECATED_V13_SETTINGS.auditConfig, /"audit"/);
  assert.match(DEPRECATED_V13_SETTINGS.updateConfig, /"update"/);
  assert.match(DEPRECATED_V13_SETTINGS.ignoredOptionalDependencies, /overrides.*:optional": "-"/);
  assert.match(DEPRECATED_V13_SETTINGS.peerDependencyRules, /overrides/);
  for (const removed of [
    'dedupePeers',
    'dedupePeerDependents',
    'nodeExperimentalPackageMap',
    'nodePackageMapType',
    'registrySupportsTimeField',
    'sideEffectsCacheReadonly',
  ]) {
    assert.match(DEPRECATED_V13_SETTINGS[removed], /removed in pnpm 13/i);
  }
});

test('isPnpm13OrHigherSpec calibrates pnpm >= 13 ranges including alpha/beta/rc', () => {
  for (const v13 of [
    '13.0.0-alpha.0',
    '13.0.0-alpha.0+sha512.abcd',
    '13.0.0-beta.1',
    '13.0.0-rc.0',
    '13.0.0',
    '13.2.1',
    '^13',
    '^13.0.0',
    '^13.0.0-alpha.0',
    '~13.0.0',
    '>=13',
    '>=13.0.0',
    '>=13.0.0-alpha.0 <14.0.0',
    '13.x',
    '14.0.0',
  ]) {
    assert.equal(isPnpm13OrHigherSpec(v13), true, `expected ${v13} to be >=13`);
  }

  for (const under13 of [
    '',
    null,
    '11.6.0',
    '12.5.1',
    '12.28.0',
    '12.29.0',
    '^12.28.0',
    '~12.28.0',
    '>=12.28.0',
    '12.x || 13.x',
    'latest',
  ]) {
    assert.equal(isPnpm13OrHigherSpec(under13), false, `expected ${under13} not to require >=13`);
  }
});

test('worked example: pnpm@13.0.0-alpha.0 fails on deprecated keys and passes on virtualStoreType: global', (t) => {
  const fs = require('node:fs');
  const os = require('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pnpm11-guard-v13-worked-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ name: 'worked-v13', packageManager: 'pnpm@13.0.0-alpha.0' }, null, 2)
  );
  const workspaceContent = [
    '# Keep workspace comment intact',
    'packages:',
    '  - packages/*',
    'enableGlobalVirtualStore: true # inline comment',
    'ignoredOptionalDependencies:',
    '  - fsevents',
    '',
  ].join('\n');
  const workspacePath = path.join(dir, 'pnpm-workspace.yaml');
  fs.writeFileSync(workspacePath, workspaceContent);

  const failing = scan({ dir });
  assert.equal(failing.exitCode, 1);
  assert.equal(failing.warn.length, 0, shorts(failing.warn));
  assert.equal(byRule(failing.fail, RULES.PNPM12_UNKNOWN_WORKSPACE_SETTING).length, 0);

  const depFails = byRule(failing.fail, RULES.PNPM13_DEPRECATED_WORKSPACE_SETTING);
  assert.equal(depFails.length, 2, shorts(depFails));

  const gvs = depFails.find((f) => f.key === 'enableGlobalVirtualStore');
  assert.equal(gvs.line, 4);
  assert.match(gvs.message, /virtualStoreType/);
  assert.match(gvs.message, /ERR_PNPM_UNRECOGNIZED_WORKSPACE_SETTINGS/);

  const opt = depFails.find((f) => f.key === 'ignoredOptionalDependencies');
  assert.equal(opt.line, 5);
  assert.match(opt.message, /overrides/);
  assert.match(opt.message, /"fsevents:optional": "-"/);

  // --fix migrates both deprecated settings while preserving leading and inline comments.
  const fixed = applyFixes(failing, { rootDir: dir });
  assert.equal(fixed.changed.length, 1);
  assert.equal(fixed.skipped.length, 0);
  const rewritten = fs.readFileSync(workspacePath, 'utf8');
  assert.match(rewritten, /^# Keep workspace comment intact$/m);
  assert.match(rewritten, /^virtualStoreType: global # inline comment$/m);
  assert.match(rewritten, /^overrides:\n  "fsevents:optional": "-"$/m);

  // Post-fix workspace passes cleanly with zero warnings.
  const cleanAfterFix = scan({ dir });
  assert.equal(cleanAfterFix.exitCode, 0);
  assert.deepEqual(cleanAfterFix.fail, []);
  assert.deepEqual(cleanAfterFix.warn, []);

  // Migrating to virtualStoreType: global passes cleanly with zero warnings.
  fs.writeFileSync(
    workspacePath,
    ['# Keep workspace comment intact', 'packages:', '  - packages/*', 'virtualStoreType: global', ''].join('\n')
  );
  const clean = scan({ dir });
  assert.equal(clean.exitCode, 0);
  assert.deepEqual(clean.fail, []);
  assert.deepEqual(clean.warn, []);
});

test('deprecated workspace settings warn on <v13 or unpinned projects, handle kebab-case, and never double-fire', (t) => {
  const fs = require('node:fs');
  const os = require('node:os');

  for (const pkgJson of [
    { name: 'unpinned' },
    { name: 'v12-pin', packageManager: 'pnpm@12.28.0' },
    { name: 'dev-engines-v12', devEngines: { packageManager: { name: 'pnpm', version: '^12.28.0' } } },
  ]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pnpm11-guard-v13-warn-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify(pkgJson, null, 2));
    fs.writeFileSync(
      path.join(dir, 'pnpm-workspace.yaml'),
      [
        'packages:',
        '  - packages/*',
        '# comment should stay ignored',
        'enable-global-virtual-store: true',
        'warnUnusedOverrides: true',
        'catalogPrune: true',
        'cleanupUnusedCatalogs: true',
        'namedRegistries:',
        '  acme: https://registry.example.com/',
        'auditLevel: high',
        'auditConfig:',
        '  ignoreGhsas:',
        '    - GHSA-1234-5678-9012',
        'updateConfig:',
        '  ignoreDependencies:',
        '    - lodash',
        'peerDependencyRules:',
        '  ignoreMissing:',
        '    - react',
        'dedupePeers: true',
        'dedupePeerDependents: false',
        'nodeExperimentalPackageMap: true',
        'nodePackageMapType: v1',
        'registrySupportsTimeField: true',
        'sideEffectsCacheReadonly: true',
        'ignoredOptionalDependencies:',
        '  - fsevents',
        'onlyBuiltDependencies:',
        '  - esbuild',
        '',
      ].join('\n')
    );

    const result = scan({ dir });
    assert.equal(result.fail.length, 0, shorts(result.fail));
    assert.equal(byRule(result.warn, RULES.PNPM12_UNKNOWN_WORKSPACE_SETTING).length, 0);

    const warns = byRule(result.warn, RULES.PNPM13_DEPRECATED_WORKSPACE_SETTING);
    assert.equal(warns.length, 16, shorts(warns));
    const kebab = warns.find((w) => w.key === 'enable-global-virtual-store');
    assert.equal(kebab.line, 4);
    assert.match(kebab.message, />=12\.28/);
    assert.match(kebab.message, /13\.0\.0/);
    assert.match(kebab.message, /virtualStoreType/);
  }
});

test('missing pnpm-workspace.yaml and absent packageManager are handled gracefully', (t) => {
  const fs = require('node:fs');
  const os = require('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pnpm11-guard-empty-v13-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  fs.writeFileSync(path.join(dir, 'Dockerfile'), 'FROM node:24-alpine\nRUN pnpm install --frozen-lockfile\n');
  const result = scan({ dir });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(result.fail, []);
  assert.deepEqual(result.warn, []);
});

test('permissions in BUILD_APPROVAL_KEYS triggers docker-missing-ci-env and pnpm field names v13 replacements', (t) => {
  const fs = require('node:fs');
  const os = require('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pnpm11-guard-perms-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify(
      {
        name: 'perms-app',
        pnpm: {
          peerDependencyRules: { ignoreMissing: ['react'] },
          namedRegistries: { acme: 'https://registry.example.com/' },
        },
      },
      null,
      2
    )
  );
  fs.writeFileSync(
    path.join(dir, 'pnpm-workspace.yaml'),
    ['packages:', '  - packages/*', 'permissions:', '  esbuild:', '    build: true', ''].join('\n')
  );
  fs.writeFileSync(
    path.join(dir, 'Dockerfile'),
    ['FROM node:24-alpine', 'COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./', 'RUN pnpm install --frozen-lockfile', ''].join('\n')
  );

  const result = scan({ dir });
  const ciWarn = byRule(result.warn, RULES.DOCKER_MISSING_CI_ENV);
  assert.equal(ciWarn.length, 1);

  const pnpmField = byRule(result.fail, RULES.PACKAGE_JSON_PNPM_FIELD);
  assert.equal(pnpmField.length, 1);
  assert.match(pnpmField[0].fix, /overrides/);
  assert.match(pnpmField[0].fix, /registries/);
  assert.match(pnpmField[0].message, /peerDependencyRules -> /);
  assert.match(pnpmField[0].message, /namedRegistries -> /);
});

test('discontinued @pnpm/exe references fail on pnpm >=13 and warn on <13 across manifests, Dockerfiles, and CI', (t) => {
  const fs = require('node:fs');
  const os = require('node:os');

  const v13Dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pnpm11-guard-exe-v13-'));
  t.after(() => fs.rmSync(v13Dir, { recursive: true, force: true }));

  fs.mkdirSync(path.join(v13Dir, '.github', 'workflows'), { recursive: true });
  fs.writeFileSync(
    path.join(v13Dir, 'package.json'),
    JSON.stringify(
      {
        name: 'exe-v13',
        packageManager: '@pnpm/exe@13.0.0-alpha.0',
        devEngines: {
          packageManager: [{ name: '@pnpm/exe', version: '^13.0.0' }],
        },
        devDependencies: {
          '@pnpm/exe': '13.0.0-alpha.0',
        },
      },
      null,
      2
    )
  );
  fs.writeFileSync(
    path.join(v13Dir, 'Dockerfile'),
    [
      'FROM node:24-alpine',
      'RUN npm uninstall -g @pnpm/exe && npm install -g pnpm@13.0.0-alpha.0',
      'RUN npm install -g @pnpm/exe@13.0.0-alpha.0',
      '',
    ].join('\n')
  );
  fs.writeFileSync(
    path.join(v13Dir, '.github', 'workflows', 'ci.yml'),
    [
      'name: CI',
      'on: push',
      'jobs:',
      '  build:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - name: Uninstall old exe',
      '        run: |',
      '          # Migrated away from @pnpm/exe@13.0.0-alpha.0',
      '          npm uninstall -g @pnpm/exe',
      '      - name: Install exe',
      '        run: npm install -g @pnpm/exe@13.0.0-alpha.0',
      '',
    ].join('\n')
  );

  const v13Result = scan({ dir: v13Dir });
  const v13ExeFails = byRule(v13Result.fail, RULES.PNPM13_DISCONTINUED_EXE);
  assert.equal(v13ExeFails.length, 5, shorts(v13ExeFails));
  assert.ok(v13ExeFails.some((f) => f.file === 'package.json' && f.key === 'packageManager'));
  assert.ok(v13ExeFails.some((f) => f.file === 'package.json' && f.key === 'devEngines.packageManager'));
  assert.ok(v13ExeFails.some((f) => f.file === 'package.json' && f.key === 'devDependencies.@pnpm/exe'));
  assert.ok(v13ExeFails.some((f) => f.file === 'Dockerfile' && f.line === 3));
  assert.ok(v13ExeFails.some((f) => f.file === '.github/workflows/ci.yml' && f.line === 12));
  assert.equal(byRule(v13Result.warn, RULES.PNPM13_DISCONTINUED_EXE).length, 0);

  // On <13 or unpinned, @pnpm/exe references emit WARN (and become FAIL if project pins pnpm >=13).
  const v12Dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pnpm11-guard-exe-v12-'));
  t.after(() => fs.rmSync(v12Dir, { recursive: true, force: true }));
  fs.writeFileSync(
    path.join(v12Dir, 'package.json'),
    JSON.stringify({ name: 'exe-v12', packageManager: 'pnpm@12.28.0' }, null, 2)
  );
  fs.writeFileSync(path.join(v12Dir, 'Dockerfile'), 'FROM node:24-alpine\nRUN npm install -g @pnpm/exe\n');

  const v12Result = scan({ dir: v12Dir });
  assert.equal(byRule(v12Result.fail, RULES.PNPM13_DISCONTINUED_EXE).length, 0);
  const v12ExeWarns = byRule(v12Result.warn, RULES.PNPM13_DISCONTINUED_EXE);
  assert.equal(v12ExeWarns.length, 1);
  assert.equal(v12ExeWarns[0].line, 2);

  // Switching the same repo's packageManager pin to pnpm@13.0.0-alpha.0 escalates unpinned @pnpm/exe to FAIL.
  fs.writeFileSync(
    path.join(v12Dir, 'package.json'),
    JSON.stringify({ name: 'exe-v13-pin', packageManager: 'pnpm@13.0.0-alpha.0' }, null, 2)
  );
  // Also test subpackage sorted alphabetically before root `package.json` + workflow env/with + composite action.
  fs.mkdirSync(path.join(v12Dir, 'apps', 'web'), { recursive: true });
  fs.writeFileSync(
    path.join(v12Dir, 'apps', 'web', 'package.json'),
    JSON.stringify({ name: '@app/web', devDependencies: { '@pnpm/exe': '*' } }, null, 2)
  );
  fs.mkdirSync(path.join(v12Dir, '.github', 'workflows'), { recursive: true });
  fs.writeFileSync(
    path.join(v12Dir, '.github', 'workflows', 'ci.yml'),
    [
      'name: CI',
      'on: push',
      'env:',
      '  PNPM_PKG: "@pnpm/exe"',
      'jobs:',
      '  build:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - uses: acme/setup@v1',
      '        with:',
      '          pkg: "@pnpm/exe"',
      '',
    ].join('\n')
  );
  const escalated = scan({ dir: v12Dir });
  assert.equal(byRule(escalated.fail, RULES.PNPM13_DISCONTINUED_EXE).length, 4, shorts(escalated.fail));
  assert.ok(escalated.fail.some((f) => f.file === 'apps/web/package.json'));
  assert.ok(escalated.fail.some((f) => f.file === '.github/workflows/ci.yml' && f.line === 4));
  assert.ok(escalated.fail.some((f) => f.file === '.github/workflows/ci.yml' && f.line === 11));

  // --ignore suppresses v13 rules cleanly.
  const suppressed = scan({ dir: v12Dir, ignore: [RULES.PNPM13_DISCONTINUED_EXE] });
  assert.equal(suppressed.exitCode, 0);
  assert.equal(suppressed.suppressed, 4);
});

test('pnpm 13-only removed keys stay valid on pnpm 12 pins and fail only on pnpm >= 13 pins', (t) => {
  const fs = require('node:fs');
  const os = require('node:os');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pnpm11-guard-v13only-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  fs.writeFileSync(
    path.join(dir, 'pnpm-workspace.yaml'),
    ['packages:', '  - packages/*', 'onlyBuiltDependencies:', '  - esbuild', 'scriptsPrependNodePath: false', ''].join('\n')
  );
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ name: 'v12-legacy', packageManager: 'pnpm@12.29.0' }, null, 2)
  );
  const v12 = scan({ dir });
  assert.equal(v12.fail.length, 0);
  assert.equal(v12.warn.length, 0);

  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ name: 'v13-legacy', packageManager: 'pnpm@13.0.0-alpha.0' }, null, 2)
  );
  const v13 = scan({ dir });
  const fails = byRule(v13.fail, RULES.PNPM13_DEPRECATED_WORKSPACE_SETTING);
  assert.equal(fails.length, 2, shorts(fails));
  assert.match(fails[0].message, /allowBuilds|permissions/);
});

test('report footers include pnpm 12.28 release notes URL alongside pnpm 11 and 12 docs', () => {
  const result = {
    ok: false,
    version: '1.6.0',
    root: '.',
    mode: 'fail',
    ignored: [],
    suppressed: 0,
    hasWorkspaceYaml: true,
    scanned: { dockerfiles: 0, workflows: 0, actions: 0, packageJsons: 1 },
    summary: '1 fail, 0 warn',
    fail: [{ severity: 'fail', rule: RULES.PNPM13_DEPRECATED_WORKSPACE_SETTING, file: 'pnpm-workspace.yaml', line: 2, short: 'x', message: 'm' }],
    warn: [],
    exitCode: 1,
  };
  const text = formatText(result);
  const md = formatMarkdown(result);
  for (const out of [text, md]) {
    assert.match(out, /https:\/\/pnpm\.io\/blog\/releases\/11\.0/);
    assert.match(out, /https:\/\/pnpm\.io\/blog\/whats-different-in-pnpm-12/);
    assert.match(out, /https:\/\/pnpm\.io\/blog\/releases\/12\.28\.0/);
  }
});
