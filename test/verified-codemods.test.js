'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const yaml = require('js-yaml');

const { scan, RULES } = require('../src/index.js');
const {
  applyFixes,
  formatFixReport,
  rewriteFrozenLockfileFlagOnLine,
  rewriteDiscontinuedExeOnLine,
  rewriteRemovedEnvCommandOnLine,
} = require('../src/fix.js');
const { runNode, ROOT } = require('./helpers/run.js');

const CLI = path.join(ROOT, 'bin', 'cli.js');

function makeSandbox(t, files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pnpm11-guard-codemod-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dir, rel.split('/').join(path.sep));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
  }
  return dir;
}

const readFile = (dir, rel) =>
  fs.readFileSync(path.join(dir, rel.split('/').join(path.sep)), 'utf8');

// ---- Line-level span-preserving unit tests ---------------------------------

test('rewriteFrozenLockfileFlagOnLine preserves surrounding flags, passthrough args, and comments', () => {
  assert.equal(
    rewriteFrozenLockfileFlagOnLine('RUN pnpm install --frozen-lockfile false --prod # keep'),
    'RUN pnpm install --no-frozen-lockfile --prod # keep'
  );
  assert.equal(
    rewriteFrozenLockfileFlagOnLine('        run: pnpm i --frozen-lockfile="TRUE"'),
    '        run: pnpm i --frozen-lockfile'
  );
  assert.equal(
    rewriteFrozenLockfileFlagOnLine('RUN pnpm run x -- --frozen-lockfile false'),
    null
  );
  assert.equal(
    rewriteFrozenLockfileFlagOnLine('RUN pnpm install # --frozen-lockfile false'),
    null
  );
});

test('rewriteDiscontinuedExeOnLine rewrites @pnpm/exe while sparing uninstall commands and comments', () => {
  assert.equal(
    rewriteDiscontinuedExeOnLine('RUN npm uninstall -g @pnpm/exe && npm install -g @pnpm/exe@13.0.0-alpha.0 # keep @pnpm/exe'),
    'RUN npm uninstall -g @pnpm/exe && npm install -g pnpm@13.0.0-alpha.0 # keep @pnpm/exe'
  );
  assert.equal(
    rewriteDiscontinuedExeOnLine('  PNPM_PKG: "@pnpm/exe@13.0.0"'),
    '  PNPM_PKG: "pnpm@13.0.0"'
  );
  assert.equal(
    rewriteDiscontinuedExeOnLine('RUN npm uninstall -g @pnpm/exe'),
    null
  );
});

test('rewriteRemovedEnvCommandOnLine rewrites deterministic global env and remote list forms only', () => {
  assert.equal(
    rewriteRemovedEnvCommandOnLine('RUN corepack pnpm env use --global 22 && pnpm install # node 22'),
    'RUN corepack pnpm runtime set node 22 -g && pnpm install # node 22'
  );
  assert.equal(
    rewriteRemovedEnvCommandOnLine('        run: pnpm env add lts -g'),
    '        run: pnpm runtime set node lts -g'
  );
  assert.equal(
    rewriteRemovedEnvCommandOnLine('        run: pnpm env list --remote'),
    '        run: pnpm view node versions'
  );
  // Ambiguous local / remove-specific forms stay untouched.
  assert.equal(rewriteRemovedEnvCommandOnLine('RUN pnpm env use 22'), null);
  assert.equal(rewriteRemovedEnvCommandOnLine('RUN pnpm env remove -g 20'), null);
  assert.equal(rewriteRemovedEnvCommandOnLine('RUN pnpm run env'), null);
});

// ---- Multi-hop Dockerfile + workflow + action + workspace end-to-end -------

test('multi-hop codemod fixes v11->v12->v13 rules across Dockerfile, workflow, action, and pnpm-workspace.yaml', (t) => {
  const dir = makeSandbox(t, {
    'package.json': JSON.stringify(
      {
        name: 'multi-hop-app',
        private: true,
        packageManager: 'pnpm@13.0.0-alpha.0',
      },
      null,
      2
    ),
    Dockerfile: [
      'FROM node:24-alpine',
      'WORKDIR /app',
      'ENV npm_config_registry=https://registry.npmjs.org/ # keep registry comment',
      'RUN npm install -g @pnpm/exe@13.0.0-alpha.0',
      'RUN pnpm env use --global 22',
      'COPY package.json pnpm-lock.yaml ./',
      'RUN pnpm install --frozen-lockfile false',
      'CMD ["node", "index.js"]',
      '',
    ].join('\n'),
    '.github/workflows/ci.yml': [
      'name: CI',
      'on: push',
      'env:',
      '  npm_config_prefer_offline: "true" # workflow comment',
      'jobs:',
      '  build:',
      '    runs-on: ubuntu-latest',
      '    steps:',
      '      - uses: actions/checkout@v7',
      '      - name: Setup pnpm',
      '        run: npm install -g @pnpm/exe@13.0.0-alpha.0',
      '      - name: Setup node',
      '        run: pnpm env add -g lts',
      '      - name: Install',
      '        run: pnpm install --frozen-lockfile=true',
      '',
    ].join('\n'),
    '.github/actions/deps/action.yml': [
      'name: Deps',
      'runs:',
      '  using: composite',
      '  steps:',
      '    - shell: bash',
      '      run: pnpm i --frozen-lockfile false',
      '',
    ].join('\n'),
    'pnpm-workspace.yaml': [
      '# Top workspace comment',
      'packages:',
      "  - 'packages/*'",
      '# Keep comment above typo',
      'minimumReleasAge: 1440 # 24h cooldown',
      'enableGlobalVirtualStore: true # global store',
      'ignoredOptionalDependencies:',
      '  - fsevents',
      'lockfile:',
      '  # legacy lockfile pin',
      '  format: "V9" # keep inline',
      '',
    ].join('\n'),
  });

  const before = scan({ dir });
  assert.equal(before.exitCode, 1);

  const fixResult = applyFixes(before, { rootDir: dir });
  assert.equal(fixResult.skipped.length, 0, JSON.stringify(fixResult.skipped));
  assert.equal(fixResult.unfixable.length, 0, JSON.stringify(fixResult.unfixable));
  assert.equal(fixResult.changed.length, 4);

  const dockerfile = readFile(dir, 'Dockerfile');
  assert.match(dockerfile, /^ENV pnpm_config_registry=https:\/\/registry\.npmjs\.org\/ # keep registry comment$/m);
  assert.match(dockerfile, /^RUN npm install -g pnpm@13\.0\.0-alpha\.0$/m);
  assert.match(dockerfile, /^RUN pnpm runtime set node 22 -g$/m);
  assert.match(dockerfile, /^COPY pnpm-workspace\.yaml \.\nRUN pnpm install --no-frozen-lockfile$/m);

  const workflow = readFile(dir, '.github/workflows/ci.yml');
  assert.match(workflow, /pnpm_config_prefer_offline: "true" # workflow comment/);
  assert.match(workflow, /run: npm install -g pnpm@13\.0\.0-alpha\.0/);
  assert.match(workflow, /run: pnpm runtime set node lts -g/);
  assert.match(workflow, /run: pnpm install --frozen-lockfile$/m);
  assert.doesNotThrow(() => yaml.load(workflow));

  const action = readFile(dir, '.github/actions/deps/action.yml');
  assert.match(action, /run: pnpm i --no-frozen-lockfile/);

  const workspace = readFile(dir, 'pnpm-workspace.yaml');
  assert.match(workspace, /^# Top workspace comment$/m);
  assert.match(workspace, /^# Keep comment above typo$/m);
  assert.match(workspace, /^minimumReleaseAge: 1440 # 24h cooldown$/m);
  assert.match(workspace, /^virtualStoreType: global # global store$/m);
  assert.match(workspace, /^overrides:\n  "fsevents:optional": "-"$/m);
  assert.match(workspace, /^  # legacy lockfile pin$/m);
  assert.match(workspace, /^  format: "v13" # keep inline$/m);

  // Re-scanning after fixes must be 100% clean and idempotent.
  const after = scan({ dir });
  assert.equal(after.exitCode, 0);
  assert.deepEqual(after.fail, []);
  assert.deepEqual(after.warn, []);

  const secondPass = applyFixes(after, { rootDir: dir });
  assert.equal(secondPass.changed.length, 0);
  assert.equal(readFile(dir, 'pnpm-workspace.yaml'), workspace);
});

// ---- Chained multi-hop inside pnpm-workspace.yaml --------------------------

test('chained multi-hop fixes a typo of a deprecated v13 setting in one pass and rejects unfixable chains', (t) => {
  // Chain 1: typo `enableGlobalVirtualStor` -> `enableGlobalVirtualStore` -> `virtualStoreType: global`
  const dir1 = makeSandbox(t, {
    'package.json': JSON.stringify({ name: 'chain-ok', packageManager: 'pnpm@13.0.0-alpha.0' }),
    'pnpm-workspace.yaml': [
      'packages:',
      '  - packages/*',
      'enableGlobalVirtualStor: true # keep me',
      '',
    ].join('\n'),
  });
  const res1 = scan({ dir: dir1 });
  const fix1 = applyFixes(res1, { rootDir: dir1 });
  assert.equal(fix1.changed.length, 1);
  assert.equal(fix1.skipped.length, 0);
  assert.match(readFile(dir1, 'pnpm-workspace.yaml'), /^virtualStoreType: global # keep me$/m);
  const after1 = scan({ dir: dir1 });
  assert.deepEqual(after1.fail, []);
  assert.deepEqual(after1.warn, []);

  // Chain 2: typo `peerDependencyRule` -> `peerDependencyRules` (deprecated & NOT auto-fixable).
  // Closed-loop verifier MUST reject because it would introduce an unresolvable new finding.
  const original2 = ['packages:', '  - packages/*', 'peerDependencyRule:', '  ignoreMissing:', '    - react', ''].join('\n');
  const dir2 = makeSandbox(t, {
    'package.json': JSON.stringify({ name: 'chain-reject', packageManager: 'pnpm@13.0.0-alpha.0' }),
    'pnpm-workspace.yaml': original2,
  });
  const res2 = scan({ dir: dir2 });
  const fix2 = applyFixes(res2, { rootDir: dir2 });
  assert.equal(fix2.changed.length, 0, 'must reject chained hop that introduces unfixable finding');
  assert.equal(fix2.skipped.length, 1);
  assert.equal(fix2.skipped[0].verificationFailed, true);
  assert.match(fix2.skipped[0].reason, /verification failed/);
  assert.equal(readFile(dir2, 'pnpm-workspace.yaml'), original2, 'file on disk must remain untouched');
});

// ---- Comprehensive workspace YAML migrations & comment preservation --------

test('workspace migrations handle auditLevel + auditConfig merge in either order, updateConfig, nodePackageMapType, dedupePeers, sideEffectsCacheReadonly, and removals', (t) => {
  const dir = makeSandbox(t, {
    'package.json': JSON.stringify({ name: 'ws-full', packageManager: 'pnpm@13.0.0-alpha.0' }),
    'pnpm-workspace.yaml': [
      '# Preserve header',
      'packages:',
      '  - packages/*',
      'auditLevel: high # strict audit',
      'auditConfig:',
      '  # advisory ignore list',
      '  ignoreGhsas:',
      '    - GHSA-1111-2222-3333',
      'updateConfig:',
      '  ignoreDependencies:',
      '    - typescript',
      'nodePackageMapType: global',
      'sideEffectsCacheReadonly: true',
      'dedupePeers: true',
      'dedupePeerDependents: true',
      'enablePnp: false',
      'catalogPrune: true',
      'overrides:',
      '  rules:',
      '    lodash: "^4.17.21"',
      'warnUnusedOverrides: true',
      'ignoredOptionalDependencies:',
      '  - fsevents',
      '',
    ].join('\n'),
  });

  const before = scan({ dir });
  assert.equal(before.exitCode, 1);

  const fixed = applyFixes(before, { rootDir: dir });
  assert.equal(fixed.skipped.length, 0, JSON.stringify(fixed.skipped));
  assert.equal(fixed.unfixable.length, 0, JSON.stringify(fixed.unfixable));

  const out = readFile(dir, 'pnpm-workspace.yaml');
  const parsed = yaml.load(out);

  assert.match(out, /^# Preserve header$/m);
  assert.match(out, /# advisory ignore list/);
  assert.deepEqual(parsed.audit, {
    ignore: ['GHSA-1111-2222-3333'],
    level: 'high',
  });
  assert.deepEqual(parsed.update, { ignoreDeps: ['typescript'] });
  assert.deepEqual(parsed.nodePackageMap, { type: 'global' });
  assert.deepEqual(parsed.sideEffectsCache, { write: false });
  assert.deepEqual(parsed.lockfile, { format: 'v13' });
  assert.deepEqual(parsed.catalog, { unused: 'prune' });
  assert.deepEqual(parsed.overrides, {
    unused: 'warn',
    rules: {
      lodash: '^4.17.21',
      'fsevents:optional': '-',
    },
  });
  assert.equal('dedupePeers' in parsed, false);
  assert.equal('dedupePeerDependents' in parsed, false);
  assert.equal('enablePnp' in parsed, false);

  const after = scan({ dir });
  assert.equal(after.exitCode, 0);
  assert.deepEqual(after.fail, []);
  assert.deepEqual(after.warn, []);
});

test('workspace migrations preserve CRLF, handle flow lockfile.format: v9, kebab-case, and skip flat catalog/collision safely', (t) => {
  const dir = makeSandbox(t, {
    'package.json': JSON.stringify({ name: 'ws-edge', packageManager: 'pnpm@13.0.0-alpha.0' }),
    'pnpm-workspace.yaml': [
      'packages:',
      '  - packages/*',
      'enable-global-virtual-store: false',
      'lockfile: { format: v9 }',
      'sideEffectsCacheReadonly: false',
      'catalog:',
      '  react: ^19.0.0',
      'catalogPrune: true',
      'peerDependencyRules:',
      '  ignoreMissing:',
      '    - react',
      '',
    ].join('\r\n'),
  });

  const before = scan({ dir });
  const fixed = applyFixes(before, { rootDir: dir });

  assert.equal(fixed.changed.length, 1);
  // catalogPrune skipped because catalog is flat; peerDependencyRules is unfixable (manual).
  assert.equal(fixed.skipped.length, 1);
  assert.equal(fixed.skipped[0].finding.key, 'catalogPrune');
  assert.match(fixed.skipped[0].reason, /flat layout/);
  assert.deepEqual(
    fixed.unfixable.map((f) => f.key),
    ['peerDependencyRules']
  );

  const updated = readFile(dir, 'pnpm-workspace.yaml');
  assert.ok(updated.includes('\r\n'), 'CRLF must be preserved');
  assert.equal(/(?<!\r)\n/.test(updated), false, 'no bare LF should be introduced');
  assert.match(updated, /^virtualStoreType: project\r$/m);
  assert.match(updated, /^lockfile: \{ format: v13 \}\r$/m);
  assert.equal(updated.includes('sideEffectsCacheReadonly'), false);
  assert.ok(updated.includes('catalogPrune: true'));
});

// ---- Closed-loop verification guardrail tests ------------------------------

test('closed-loop guardrail rejects and never emits unverified edits in both write and dry-run modes', (t) => {
  const original = [
    'packages:',
    '  - packages/*',
    'enableGlobalVirtualStore: true',
    '',
  ].join('\n');
  const dir = makeSandbox(t, {
    'package.json': JSON.stringify({ name: 'guardrail', packageManager: 'pnpm@13.0.0-alpha.0' }),
    'pnpm-workspace.yaml': original,
  });

  const result = scan({ dir });

  for (const dryRun of [true, false]) {
    const fixResult = applyFixes(result, {
      rootDir: dir,
      dryRun,
      verify: () => ({ ok: false, reason: 'simulated verification failure' }),
    });

    assert.equal(fixResult.changed.length, 0, `dryRun=${dryRun} must emit zero changed files`);
    assert.equal(fixResult.skipped.length, 1);
    assert.equal(fixResult.skipped[0].verificationFailed, true);
    assert.match(fixResult.skipped[0].reason, /verification failed: simulated verification failure/);
    assert.equal(readFile(dir, 'pnpm-workspace.yaml'), original, 'file on disk must remain untouched');

    const report = formatFixReport(fixResult, { dryRun });
    assert.match(report, /=== COULD NOT FIX ===/);
    assert.match(report, /simulated verification failure/);
  }
});

test('package.json findings stay in unfixable while CLI --fix repairs Dockerfile and workspace in examples/v13-project copy', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pnpm11-guard-v13-ex-'));
  fs.cpSync(path.join(ROOT, 'examples', 'v13-project'), dir, { recursive: true });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const pkgBefore = readFile(dir, 'package.json');
  const { code, stdout } = await runNode(CLI, ['--dir', dir, '--fix', '--json']);

  // package.json still holds @pnpm/exe devDependency (human review), so exit code stays 1.
  assert.equal(code, 1);
  const parsed = JSON.parse(stdout);
  assert.equal(parsed.fixed.skipped.length, 0);
  assert.deepEqual(
    parsed.fixed.files.map((f) => f.file).sort(),
    ['Dockerfile', 'pnpm-workspace.yaml']
  );
  assert.equal(readFile(dir, 'package.json'), pkgBefore, 'package.json must not be modified');
  assert.match(readFile(dir, 'Dockerfile'), /npm install -g pnpm@13\.0\.0-alpha\.0/);
  assert.match(readFile(dir, 'pnpm-workspace.yaml'), /virtualStoreType: global/);
  assert.equal(parsed.fail.length, 1);
  assert.equal(parsed.fail[0].file, 'package.json');
  assert.equal(parsed.fail[0].rule, RULES.PNPM13_DISCONTINUED_EXE);
});
