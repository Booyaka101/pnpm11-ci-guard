'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { scan, RULES, formatSarif } = require('../src/index.js');
const { applyFixes } = require('../src/fix.js');
const { RULE_METADATA } = require('../src/sarif.js');

const RULE_ID = 'pnpm13-docker-global-virtual-store';
const DOCS_V13 = 'https://github.com/pnpm/pnpm/releases/tag/v13.0.0-alpha.0';

function makeProject(t, files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pnpm11-guard-v13-docker-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dir, rel.split('/').join(path.sep));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
  }
  return dir;
}

const byRule = (findings, rule = RULE_ID) => findings.filter((f) => f.rule === rule);

test('rule is registered in RULES and SARIF RULE_METADATA', () => {
  assert.equal(RULES.PNPM13_DOCKER_GLOBAL_VIRTUAL_STORE, RULE_ID);
  assert.ok(RULE_METADATA[RULE_ID]);
  assert.equal(RULE_METADATA[RULE_ID].helpUri, DOCS_V13);
});

test('worked example: pnpm@13.0.0-alpha.0 fails on line 9 COPY --from=builder node_modules', (t) => {
  const dockerfile = [
    'FROM node:24-alpine AS builder',
    'WORKDIR /app',
    'COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./',
    'RUN pnpm install --frozen-lockfile',
    'RUN pnpm run build',
    '',
    'FROM node:24-alpine AS runtime',
    'WORKDIR /app',
    'COPY --from=builder /app/node_modules ./node_modules',
    'COPY --from=builder /app/dist ./dist',
    '',
  ].join('\n');

  const dir = makeProject(t, {
    'package.json': JSON.stringify({ name: 'v13-docker', packageManager: 'pnpm@13.0.0-alpha.0' }),
    'pnpm-workspace.yaml': 'packages:\n  - apps/*\n',
    Dockerfile: dockerfile,
  });

  const result = scan({ dir });
  assert.equal(result.exitCode, 1);
  const fails = byRule(result.fail);
  assert.equal(fails.length, 1);
  assert.equal(fails[0].line, 9);
  assert.equal(fails[0].context, 'COPY --from=builder');
  assert.equal(fails[0].docs, DOCS_V13);
  assert.match(
    fails[0].message,
    /^FAIL: Dockerfile:9: COPY --from=builder copies node_modules from a pnpm 13 stage where virtualStoreType defaults to global, leaving broken symlinks in the runtime image/
  );

  const sarif = JSON.parse(formatSarif(result));
  const sarifResult = sarif.runs[0].results.find((r) => r.ruleId === RULE_ID);
  assert.ok(sarifResult);
  assert.equal(sarifResult.level, 'error');
  assert.equal(sarifResult.locations[0].physicalLocation.region.startLine, 9);

  const suppressed = scan({ dir, ignore: RULE_ID });
  assert.equal(suppressed.exitCode, 0);
  assert.equal(suppressed.suppressed, 1);

  const fixResult = applyFixes(result, { rootDir: dir, dryRun: true });
  assert.equal(fixResult.changed.length, 0);
  assert.equal(fixResult.unfixable.filter((f) => f.rule === RULE_ID).length, 1);
});

test('pnpm-workspace.yaml project-local settings clear the rule, while enableGlobalVirtualStore: false does not', (t) => {
  const dockerfile = [
    'FROM node:24-alpine AS builder',
    'WORKDIR /app',
    'COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./',
    'RUN pnpm install --frozen-lockfile',
    'FROM node:24-alpine AS runtime',
    'COPY --from=builder /app/node_modules ./node_modules',
    '',
  ].join('\n');

  for (const ws of [
    'packages:\n  - apps/*\nvirtualStoreType: project\n',
    'packages:\n  - apps/*\nvirtual-store-type: project\n',
    'packages:\n  - apps/*\nnodeLinker: hoisted\n',
    'packages:\n  - apps/*\nnode-linker:\n  type: hoisted\n',
    'packages:\n  - apps/*\nsymlink: false\n',
  ]) {
    const dir = makeProject(t, {
      'package.json': JSON.stringify({ name: 'exempt', packageManager: 'pnpm@13.0.0-alpha.0' }),
      'pnpm-workspace.yaml': ws,
      Dockerfile: dockerfile,
    });
    const result = scan({ dir });
    assert.equal(byRule([...result.fail, ...result.warn]).length, 0, ws);
    assert.equal(result.exitCode, 0, ws);
  }

  const deprecatedDir = makeProject(t, {
    'package.json': JSON.stringify({ name: 'deprecated', packageManager: 'pnpm@13.0.0-alpha.0' }),
    'pnpm-workspace.yaml': 'packages:\n  - apps/*\nenableGlobalVirtualStore: false\n',
    Dockerfile: dockerfile,
  });
  const deprecatedRes = scan({ dir: deprecatedDir });
  assert.equal(byRule(deprecatedRes.fail).length, 1);
  assert.equal(byRule(deprecatedRes.fail, RULES.PNPM13_DEPRECATED_WORKSPACE_SETTING).length, 1);
  assert.equal(deprecatedRes.exitCode, 1);

  // Comments and virtualStoreType: global must not exempt.
  const commentDir = makeProject(t, {
    'package.json': JSON.stringify({ name: 'comment', packageManager: 'pnpm@13.0.0-alpha.0' }),
    'pnpm-workspace.yaml': 'packages:\n  - apps/*\n# virtualStoreType: project\nvirtualStoreType: global\n',
    Dockerfile: dockerfile,
  });
  assert.equal(byRule(scan({ dir: commentDir }).fail).length, 1);
});

test('builder ENV/ARG, inline env, and CLI flags exempt only installs they govern', (t) => {
  const exemptDockerfiles = [
    [
      'FROM node:24-alpine AS builder',
      'ENV pnpm_config_virtual_store_type=project',
      'COPY pnpm-workspace.yaml ./',
      'RUN pnpm install --frozen-lockfile',
      'FROM node:24-alpine',
      'COPY --from=builder /app/node_modules ./node_modules',
    ].join('\n'),
    [
      'FROM node:24-alpine AS builder',
      'ARG pnpm_config_node_linker=hoisted',
      'COPY pnpm-workspace.yaml ./',
      'RUN pnpm install --frozen-lockfile',
      'FROM node:24-alpine',
      'COPY --from=builder /app/node_modules ./node_modules',
    ].join('\n'),
    [
      'FROM node:24-alpine AS builder',
      'ENV PNPM_CONFIG_SYMLINK false',
      'COPY pnpm-workspace.yaml ./',
      'RUN pnpm install --frozen-lockfile',
      'FROM node:24-alpine',
      'COPY --from=builder /app/node_modules ./node_modules',
    ].join('\n'),
    [
      'FROM node:24-alpine AS builder',
      'COPY pnpm-workspace.yaml ./',
      'RUN pnpm_config_virtual_store_type=project pnpm install --frozen-lockfile',
      'FROM node:24-alpine',
      'COPY --from=builder /app/node_modules ./node_modules',
    ].join('\n'),
    [
      'FROM node:24-alpine AS builder',
      'COPY pnpm-workspace.yaml ./',
      'RUN pnpm install --frozen-lockfile --config.virtual-store-type=project',
      'FROM node:24-alpine',
      'COPY --from=builder /app/node_modules ./node_modules',
    ].join('\n'),
    [
      'FROM node:24-alpine AS builder',
      'COPY pnpm-workspace.yaml ./',
      'RUN pnpm i --node-linker=hoisted',
      'FROM node:24-alpine',
      'COPY --from=builder /app/node_modules ./node_modules',
    ].join('\n'),
    [
      'FROM node:24-alpine AS base',
      'ENV pnpm_config_virtual_store_type=project',
      'FROM base AS builder',
      'COPY pnpm-workspace.yaml ./',
      'RUN pnpm install --frozen-lockfile',
      'FROM node:24-alpine AS runtime',
      'COPY --from=builder /app/node_modules ./node_modules',
    ].join('\n'),
  ];

  for (const Dockerfile of exemptDockerfiles) {
    const dir = makeProject(t, {
      'package.json': JSON.stringify({ name: 'env-exempt', packageManager: 'pnpm@13.0.0-alpha.0' }),
      'pnpm-workspace.yaml': 'packages:\n  - apps/*\n',
      Dockerfile,
    });
    assert.equal(byRule(scan({ dir }).fail).length, 0, Dockerfile);
  }

  // ENV after install or reset back to global still fails.
  const nonExemptDockerfiles = [
    [
      'FROM node:24-alpine AS builder',
      'COPY pnpm-workspace.yaml ./',
      'RUN pnpm install --frozen-lockfile',
      'ENV pnpm_config_virtual_store_type=project',
      'FROM node:24-alpine',
      'COPY --from=builder /app/node_modules ./node_modules',
    ].join('\n'),
    [
      'FROM node:24-alpine AS base',
      'ENV pnpm_config_virtual_store_type=project',
      'FROM base AS builder',
      'ENV pnpm_config_virtual_store_type=global',
      'COPY pnpm-workspace.yaml ./',
      'RUN pnpm install --frozen-lockfile',
      'FROM node:24-alpine',
      'COPY --from=builder /app/node_modules ./node_modules',
    ].join('\n'),
    [
      'FROM node:24-alpine AS builder',
      'COPY pnpm-workspace.yaml ./',
      'RUN pnpm install --frozen-lockfile -- --node-linker=hoisted',
      'FROM node:24-alpine',
      'COPY --from=builder /app/node_modules ./node_modules',
    ].join('\n'),
    [
      'FROM node:24-alpine AS builder',
      'ENV pnpm_config_virtual_store_type=project',
      'COPY pnpm-workspace.yaml ./',
      'RUN pnpm install --frozen-lockfile --config.virtual-store-type=global',
      'FROM node:24-alpine',
      'COPY --from=builder /app/node_modules ./node_modules',
    ].join('\n'),
  ];

  for (const Dockerfile of nonExemptDockerfiles) {
    const dir = makeProject(t, {
      'package.json': JSON.stringify({ name: 'env-fail', packageManager: 'pnpm@13.0.0-alpha.0' }),
      'pnpm-workspace.yaml': 'packages:\n  - apps/*\n',
      Dockerfile,
    });
    assert.equal(byRule(scan({ dir }).fail).length, 1, Dockerfile);
  }
});

test('emits WARN on pnpm 12 pins and unpinned projects, FAIL on devEngines >= 13', (t) => {
  const dockerfile = [
    'FROM node:24-alpine AS builder',
    'COPY pnpm-workspace.yaml ./',
    'RUN pnpm install --frozen-lockfile',
    'FROM node:24-alpine',
    'COPY --from=builder ./node_modules ./node_modules',
    '',
  ].join('\n');

  for (const pkg of [
    { name: 'unpinned' },
    { name: 'v12', packageManager: 'pnpm@12.31.0' },
  ]) {
    const dir = makeProject(t, {
      'package.json': JSON.stringify(pkg),
      'pnpm-workspace.yaml': 'packages:\n  - apps/*\n',
      Dockerfile: dockerfile,
    });
    const res = scan({ dir });
    assert.equal(byRule(res.fail).length, 0);
    assert.equal(byRule(res.warn).length, 1);
    assert.equal(byRule(res.warn)[0].line, 5);
    assert.equal(res.exitCode, 0);
  }

  const devEnginesDir = makeProject(t, {
    'package.json': JSON.stringify({
      name: 'v13-devengines',
      devEngines: { packageManager: { name: 'pnpm', version: '^13.0.0-alpha.0' } },
    }),
    'pnpm-workspace.yaml': 'packages:\n  - apps/*\n',
    Dockerfile: dockerfile,
  });
  const devRes = scan({ dir: devEnginesDir });
  assert.equal(byRule(devRes.fail).length, 1);
  assert.equal(devRes.exitCode, 1);
});

test('edge cases: numeric --from=0, case-insensitive alias, JSON array COPY, pnpm deploy, external images, single-stage, dist only', (t) => {
  const numericDir = makeProject(t, {
    'package.json': JSON.stringify({ name: 'num', packageManager: 'pnpm@13.0.0-alpha.0' }),
    'pnpm-workspace.yaml': 'packages:\n  - apps/*\n',
    Dockerfile: [
      'FROM --platform=$BUILDPLATFORM node:24-alpine',
      'COPY pnpm-workspace.yaml ./',
      'RUN pnpm i --frozen-lockfile',
      'FROM node:24-alpine',
      'COPY --from=0 /app/node_modules ./node_modules',
      '',
    ].join('\n'),
  });
  const numFails = byRule(scan({ dir: numericDir }).fail);
  assert.equal(numFails.length, 1);
  assert.equal(numFails[0].line, 5);
  assert.match(numFails[0].message, /COPY --from=0 copies node_modules/);

  const aliasJsonDir = makeProject(t, {
    'package.json': JSON.stringify({ name: 'alias', packageManager: 'pnpm@13.0.0-alpha.0' }),
    'pnpm-workspace.yaml': 'packages:\n  - apps/*\n',
    Dockerfile: [
      'FROM node:24-alpine AS Builder',
      'COPY pnpm-workspace.yaml ./',
      'RUN pnpm install --frozen-lockfile',
      'FROM node:24-alpine',
      'COPY --from=builder ["/app/node_modules", "./node_modules"]',
      '',
    ].join('\n'),
  });
  assert.equal(byRule(scan({ dir: aliasJsonDir }).fail).length, 1);

  const deployDir = makeProject(t, {
    'package.json': JSON.stringify({ name: 'deploy', packageManager: 'pnpm@13.0.0-alpha.0' }),
    'pnpm-workspace.yaml': 'packages:\n  - apps/*\n',
    Dockerfile: [
      'FROM node:24-alpine AS builder',
      'WORKDIR /app',
      'COPY pnpm-workspace.yaml ./',
      'RUN pnpm install --frozen-lockfile',
      'RUN pnpm deploy --filter=web --prod /prod',
      'RUN pnpm deploy --filter=api --prod ./out',
      'FROM node:24-alpine AS web',
      'COPY --from=builder /prod/node_modules ./node_modules',
      'COPY --from=builder /app/out/node_modules ./out/node_modules',
      'COPY --from=builder /app/dist ./dist',
      'COPY --from=builder /app/my_node_modules_backup ./backup',
      'COPY --from=external-image:tag /app/node_modules ./ext_modules',
      '',
    ].join('\n'),
  });
  assert.equal(byRule(scan({ dir: deployDir }).fail).length, 0);

  // Copying /app/node_modules instead of /prod/node_modules still fails.
  const deployLeakDir = makeProject(t, {
    'package.json': JSON.stringify({ name: 'deploy-leak', packageManager: 'pnpm@13.0.0-alpha.0' }),
    'pnpm-workspace.yaml': 'packages:\n  - apps/*\n',
    Dockerfile: [
      'FROM node:24-alpine AS builder',
      'WORKDIR /app',
      'COPY pnpm-workspace.yaml ./',
      'RUN pnpm install --frozen-lockfile',
      'RUN pnpm deploy --prod /prod',
      'FROM node:24-alpine AS runtime',
      'COPY --from=builder /app/node_modules ./node_modules',
      '',
    ].join('\n'),
  });
  const leakFails = byRule(scan({ dir: deployLeakDir }).fail);
  assert.equal(leakFails.length, 1);
  assert.equal(leakFails[0].line, 7);

  // Single-stage Dockerfile and dist-only multi-stage are clean.
  const singleStageDir = makeProject(t, {
    'package.json': JSON.stringify({ name: 'single', packageManager: 'pnpm@13.0.0-alpha.0' }),
    'pnpm-workspace.yaml': 'packages:\n  - apps/*\n',
    Dockerfile: 'FROM node:24-alpine\nCOPY pnpm-workspace.yaml ./\nRUN pnpm install --frozen-lockfile\n',
  });
  assert.equal(byRule(scan({ dir: singleStageDir }).fail).length, 0);
});

test('inherited stage install is flagged when runtime copies node_modules from descendant', (t) => {
  const dir = makeProject(t, {
    'package.json': JSON.stringify({ name: 'inherit', packageManager: 'pnpm@13.0.0-alpha.0' }),
    'pnpm-workspace.yaml': 'packages:\n  - apps/*\n',
    Dockerfile: [
      'FROM node:24-alpine AS deps',
      'COPY pnpm-workspace.yaml ./',
      'RUN pnpm install --frozen-lockfile',
      'FROM deps AS build',
      'RUN pnpm run build',
      'FROM node:24-alpine AS runtime',
      'COPY --from=build node_modules ./node_modules',
      '',
    ].join('\n'),
  });
  const fails = byRule(scan({ dir }).fail);
  assert.equal(fails.length, 1);
  assert.equal(fails[0].line, 7);
});
