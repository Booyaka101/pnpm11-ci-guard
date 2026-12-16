'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { scan, RULES } = require('../src/index.js');
const {
  parsePnpmInvocation,
  usesRemovedV13EnvCommand,
  findRemovedV13CliFlags,
  checkPnpmInvocationFlags,
} = require('../src/pnpm-commands.js');

const RULE_ENV = RULES.PNPM13_REMOVED_ENV_COMMAND || 'pnpm13-removed-env-command';
const RULE_CLI_FLAG = RULES.PNPM13_REMOVED_CLI_FLAG || 'pnpm13-removed-cli-flag';

const byRule = (findings, rule) => findings.filter((f) => f.rule === rule);
const shorts = (findings) => findings.map((f) => f.short).join('\n');

function sandbox(t, files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pnpm11-guard-v13-cli-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [name, content] of Object.entries(files)) {
    const abs = path.join(dir, name);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
  return dir;
}

// --- Unit tests for shared helpers in src/pnpm-commands.js ----------------

test('usesRemovedV13EnvCommand matches pnpm env forms and avoids env prefixes or scripts', () => {
  for (const cmd of [
    'pnpm env use --global 22',
    'pnpm env add -g lts',
    'pnpm env list',
    'corepack pnpm env use -g 22',
    'CI=true pnpm env list',
    'env CI=true pnpm env remove -g 20',
    'pnpm --dir app env list',
  ]) {
    assert.equal(usesRemovedV13EnvCommand(parsePnpmInvocation(cmd)), true, `expected match: ${cmd}`);
  }

  for (const cmd of [
    'env CI=true pnpm install',
    'env pnpm install --frozen-lockfile',
    'pnpm run env',
    'pnpm exec env',
    'echo pnpm env list',
  ]) {
    const parsed = parsePnpmInvocation(cmd);
    assert.equal(usesRemovedV13EnvCommand(parsed), false, `expected no match: ${cmd}`);
  }
});

test('findRemovedV13CliFlags catches both removed pnpm 13 flags and ignores args after -- or comments', () => {
  const cases = [
    ['pnpm install --node-experimental-package-map', ['--node-experimental-package-map']],
    ['pnpm install --node-experimental-package-map=true', ['--node-experimental-package-map']],
    ['pnpm install --no-node-experimental-package-map', ['--node-experimental-package-map']],
    ['pnpm install --side-effects-cache-readonly', ['--side-effects-cache-readonly']],
    ['pnpm i --side-effects-cache-readonly=true', ['--side-effects-cache-readonly']],
    ['pnpm install --no-side-effects-cache-readonly', ['--side-effects-cache-readonly']],
    [
      'pnpm install --node-experimental-package-map --side-effects-cache-readonly',
      ['--node-experimental-package-map', '--side-effects-cache-readonly'],
    ],
  ];

  for (const [cmd, expectedCanonicals] of cases) {
    const hits = findRemovedV13CliFlags(parsePnpmInvocation(cmd));
    assert.deepEqual(
      hits.map((h) => h.canonical),
      expectedCanonicals,
      `unexpected hits for: ${cmd}`
    );
  }

  for (const safeCmd of [
    'pnpm install -- --node-experimental-package-map',
    'pnpm install -- --side-effects-cache-readonly',
    'pnpm run build -- --side-effects-cache-readonly --node-experimental-package-map',
    'pnpm install --side-effects-cache',
    'pnpm install --frozen-lockfile # --side-effects-cache-readonly',
  ]) {
    assert.deepEqual(
      findRemovedV13CliFlags(parsePnpmInvocation(safeCmd)),
      [],
      `expected no hits for: ${safeCmd}`
    );
  }
});

test('checkPnpmInvocationFlags aggregates v12 and v13 findings with severity calibrated by pnpmPin', () => {
  const inv = parsePnpmInvocation('pnpm env use --global 22');
  const warnFindings = checkPnpmInvocationFlags(inv, {
    file: 'Dockerfile',
    line: 4,
    context: 'RUN',
    pnpmPin: { source: 'packageManager', spec: '12.29.0' },
  });
  assert.equal(warnFindings.length, 1);
  assert.equal(warnFindings[0].severity, 'warn');
  assert.equal(warnFindings[0].rule, RULE_ENV);

  const failFindings = checkPnpmInvocationFlags(inv, {
    file: 'Dockerfile',
    line: 4,
    context: 'RUN',
    pnpmPin: { source: 'packageManager', spec: '13.0.0-alpha.0' },
  });
  assert.equal(failFindings.length, 1);
  assert.equal(failFindings[0].severity, 'fail');
  assert.equal(failFindings[0].rule, RULE_ENV);
});

// --- End-to-end: pnpm env across Dockerfile, workflow, action, package.json ---

test('pnpm env fails on pnpm >=13 pin and warns on <13/unpinned across Dockerfile, workflow, action, and scripts', (t) => {
  const baseFiles = {
    Dockerfile: [
      'FROM node:24-alpine',
      'RUN env CI=true pnpm install --frozen-lockfile',
      'RUN pnpm run env',
      'RUN pnpm env use --global 22',
      'RUN corepack pnpm env add -g lts',
      '',
    ].join('\n'),
    '.github/workflows/ci.yml': [
      'name: CI',
      'on: push',
      'jobs:',
      '  build:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - name: Safe env prefix',
      '        run: env CI=true pnpm install --frozen-lockfile',
      '      - name: Safe script',
      '        run: pnpm run env',
      '      - name: Install node via pnpm env',
      '        run: pnpm env use --global 22',
      '',
    ].join('\n'),
    '.github/actions/setup/action.yml': [
      'name: Setup',
      'runs:',
      '  using: composite',
      '  steps:',
      '    - name: List node versions',
      '      shell: bash',
      '      run: pnpm env list',
      '',
    ].join('\n'),
  };

  const makePkg = (extra) =>
    `${JSON.stringify(
      {
        name: 'env-app',
        ...extra,
        scripts: {
          env: 'node print-env.js',
          safePrefix: 'env CI=true pnpm install',
          safeScript: 'pnpm run env',
          nodeSetup: 'pnpm env use --global 22',
        },
      },
      null,
      2
    )}\n`;

  // 1. Pinned to pnpm >= 13 -> FAIL
  const v13Dir = sandbox(t, {
    ...baseFiles,
    'package.json': makePkg({ packageManager: 'pnpm@13.0.0-alpha.0' }),
  });
  const v13 = scan({ dir: v13Dir });
  assert.equal(v13.exitCode, 1);
  assert.equal(byRule(v13.warn, RULE_ENV).length, 0, shorts(v13.warn));

  const envFails = byRule(v13.fail, RULE_ENV);
  assert.equal(envFails.length, 5, shorts(envFails));

  const dockerLines = envFails.filter((f) => f.file === 'Dockerfile').map((f) => f.line);
  assert.deepEqual(dockerLines, [4, 5]);

  const wfFinding = envFails.find((f) => f.file === '.github/workflows/ci.yml');
  assert.equal(wfFinding.line, 12);

  const actionFinding = envFails.find((f) => f.file === '.github/actions/setup/action.yml');
  assert.equal(actionFinding.line, 7);
  assert.match(actionFinding.context, /composite action/);

  const pkgFinding = envFails.find((f) => f.file === 'package.json');
  assert.equal(pkgFinding.line, 8);
  assert.equal(pkgFinding.context, 'scripts.nodeSetup');

  for (const f of envFails) {
    assert.match(f.message, /ERR_PNPM_ENV_REMOVED/);
    assert.match(f.message, /pnpm runtime set node <version> -g/);
    assert.match(f.message, /pnpm runtime unset node -g/);
    assert.match(f.message, /pnpm view node versions/);
  }

  // 2. Pinned to pnpm 12 and unpinned -> WARN (exitCode 0)
  for (const extra of [{ packageManager: 'pnpm@12.29.0' }, {}]) {
    const dir = sandbox(t, { ...baseFiles, 'package.json': makePkg(extra) });
    const res = scan({ dir });
    assert.equal(res.exitCode, 0, shorts(res.fail));
    assert.equal(byRule(res.fail, RULE_ENV).length, 0);
    const warns = byRule(res.warn, RULE_ENV);
    assert.equal(warns.length, 5, shorts(warns));
    for (const w of warns) {
      assert.match(w.message, /ERR_PNPM_ENV_REMOVED/);
      assert.match(w.message, /pnpm runtime set node <version> -g/);
      assert.match(w.message, /pnpm runtime unset node -g/);
      assert.match(w.message, /pnpm view node versions/);
    }
  }
});

// --- End-to-end: removed pnpm 13 CLI flags across all 4 surfaces ----------

test('removed pnpm 13 CLI flags fail on >=13 and warn on <13/unpinned across Dockerfile, workflow, action, and scripts', (t) => {
  const baseFiles = {
    Dockerfile: [
      'FROM node:24-alpine',
      'RUN pnpm install -- --side-effects-cache-readonly --node-experimental-package-map',
      'RUN pnpm install --node-experimental-package-map',
      'RUN pnpm install --side-effects-cache-readonly=true',
      '',
    ].join('\n'),
    '.github/workflows/ci.yml': [
      'name: CI',
      'on: push',
      'jobs:',
      '  build:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - name: Safe passthrough',
      '        run: pnpm run check -- --node-experimental-package-map',
      '      - name: Removed flags',
      '        run: pnpm install --no-node-experimental-package-map --side-effects-cache-readonly',
      '',
    ].join('\n'),
    '.github/actions/deps/action.yml': [
      'name: Deps',
      'runs:',
      '  using: composite',
      '  steps:',
      '    - name: Install',
      '      shell: bash',
      '      run: pnpm i --no-side-effects-cache-readonly',
      '',
    ].join('\n'),
  };

  const makePkg = (extra) =>
    `${JSON.stringify(
      {
        name: 'flags-app',
        ...extra,
        scripts: {
          safePass: 'pnpm run lint -- --side-effects-cache-readonly',
          pkgMap: 'pnpm install --node-experimental-package-map=true',
          roCache: 'pnpm install --side-effects-cache-readonly',
        },
      },
      null,
      2
    )}\n`;

  // 1. Pinned to pnpm >= 13 via devEngines.packageManager -> FAIL
  const v13Dir = sandbox(t, {
    ...baseFiles,
    'package.json': makePkg({
      devEngines: { packageManager: { name: 'pnpm', version: '^13.0.0-alpha.0' } },
    }),
  });
  const v13 = scan({ dir: v13Dir });
  assert.equal(v13.exitCode, 1);
  assert.equal(byRule(v13.warn, RULE_CLI_FLAG).length, 0);

  const flagFails = byRule(v13.fail, RULE_CLI_FLAG);
  // Dockerfile: 2 (lines 3 & 4), workflow: 2 (line 10), action: 1 (line 7), package.json: 2 (pkgMap & roCache) = 7
  assert.equal(flagFails.length, 7, shorts(flagFails));

  const dockerHits = flagFails.filter((f) => f.file === 'Dockerfile');
  assert.deepEqual(dockerHits.map((f) => f.line), [3, 4]);
  assert.match(dockerHits[0].message, /nodePackageMap\.mode/);
  assert.match(dockerHits[1].message, /sideEffectsCache\.write: false/);

  const wfHits = flagFails.filter((f) => f.file === '.github/workflows/ci.yml');
  assert.equal(wfHits.length, 2);
  assert.deepEqual(wfHits.map((f) => f.line), [10, 10]);
  assert.deepEqual(wfHits.map((f) => f.key).sort(), [
    '--node-experimental-package-map',
    '--side-effects-cache-readonly',
  ]);

  const actionHit = flagFails.find((f) => f.file === '.github/actions/deps/action.yml');
  assert.equal(actionHit.line, 7);
  assert.match(actionHit.message, /sideEffectsCache\.write: false/);

  const pkgHits = flagFails.filter((f) => f.file === 'package.json');
  assert.equal(pkgHits.length, 2);
  assert.deepEqual(pkgHits.map((f) => f.context), ['scripts.pkgMap', 'scripts.roCache']);
  assert.match(pkgHits[0].message, /nodePackageMap\.mode/);
  assert.match(pkgHits[1].message, /sideEffectsCache\.write: false/);

  // 2. Pinned <13 and unpinned -> WARN
  for (const extra of [{ packageManager: 'pnpm@12.29.0' }, {}]) {
    const dir = sandbox(t, { ...baseFiles, 'package.json': makePkg(extra) });
    const res = scan({ dir });
    assert.equal(res.exitCode, 0, shorts(res.fail));
    assert.equal(byRule(res.fail, RULE_CLI_FLAG).length, 0);
    assert.equal(byRule(res.warn, RULE_CLI_FLAG).length, 7, shorts(res.warn));
  }
});

// --- End-to-end: pnpm 12 removed flags inside package.json#scripts --------

test('pnpm 12 --resolution-only and explicit --frozen-lockfile values fail in package.json#scripts with exact lines', (t) => {
  const pkgJson = [
    '{',
    '  "name": "scripts-v12-app",',
    '  "scripts": {',
    '    "safe:frozen": "pnpm install --frozen-lockfile",',
    '    "safe:no-frozen": "pnpm install --no-frozen-lockfile",',
    '    "safe:passthrough": "pnpm run x -- --frozen-lockfile false",',
    '    "check:peers": "pnpm install --resolution-only",',
    '    "ci:space-false": "pnpm install --frozen-lockfile false",',
    '    "ci:space-true": "pnpm i --frozen-lockfile true",',
    '    "ci:eq-false": "pnpm install --frozen-lockfile=false",',
    '    "ci:eq-true": "pnpm install --frozen-lockfile=true"',
    '  }',
    '}',
    '',
  ].join('\n');

  const dir = sandbox(t, { 'package.json': pkgJson });
  const result = scan({ dir });

  assert.equal(result.exitCode, 1);
  assert.equal(result.warn.length, 0, shorts(result.warn));

  const resOnly = byRule(result.fail, RULES.PNPM12_RESOLUTION_ONLY);
  assert.equal(resOnly.length, 1, shorts(resOnly));
  assert.equal(resOnly[0].file, 'package.json');
  assert.equal(resOnly[0].line, 7);
  assert.equal(resOnly[0].context, 'scripts.check:peers');
  assert.match(resOnly[0].message, /pnpm peers check/);

  const frozen = byRule(result.fail, RULES.PNPM12_FROZEN_LOCKFILE_VALUE);
  assert.equal(frozen.length, 4, shorts(frozen));
  assert.deepEqual(
    frozen.map((f) => ({ line: f.line, context: f.context })),
    [
      { line: 8, context: 'scripts.ci:space-false' },
      { line: 9, context: 'scripts.ci:space-true' },
      { line: 10, context: 'scripts.ci:eq-false' },
      { line: 11, context: 'scripts.ci:eq-true' },
    ]
  );
  assert.match(frozen[0].message, /pnpm install --no-frozen-lockfile/);
  assert.match(frozen[1].message, /pnpm install --frozen-lockfile/);
  assert.match(frozen[2].message, /pnpm install --no-frozen-lockfile/);
  assert.match(frozen[3].message, /pnpm install --frozen-lockfile/);
});

test('workspace subpackage scripts inherit root pnpm >=13 pin and detect @pnpm/exe in scripts', (t) => {
  const dir = sandbox(t, {
    'package.json': `${JSON.stringify(
      {
        name: 'monorepo',
        packageManager: 'pnpm@13.0.0-alpha.0',
        scripts: {
          cleanup: 'npm uninstall -g @pnpm/exe',
        },
      },
      null,
      2
    )}\n`,
    'apps/web/package.json': `${JSON.stringify(
      {
        name: '@app/web',
        scripts: {
          setupNode: 'pnpm env use --global 22',
          bootstrapExe: 'npm install -g @pnpm/exe',
        },
      },
      null,
      2
    )}\n`,
  });

  const result = scan({ dir });
  assert.equal(result.exitCode, 1);
  assert.equal(result.warn.length, 0, shorts(result.warn));

  const envFails = byRule(result.fail, RULE_ENV);
  assert.equal(envFails.length, 1);
  assert.equal(envFails[0].file, 'apps/web/package.json');
  assert.equal(envFails[0].line, 4);
  assert.equal(envFails[0].context, 'scripts.setupNode');

  const exeFails = byRule(result.fail, RULES.PNPM13_DISCONTINUED_EXE);
  assert.equal(exeFails.length, 1, shorts(exeFails));
  assert.equal(exeFails[0].file, 'apps/web/package.json');
  assert.equal(exeFails[0].line, 5);
  assert.equal(exeFails[0].context, 'scripts.bootstrapExe');
});
