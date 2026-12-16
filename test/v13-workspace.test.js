'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { checkWorkspaceYaml } = require('../src/check-workspace-yaml.js');
const { RULES } = require('../src/findings.js');

const RULE_LOCKFILE_V9 = RULES.PNPM13_LOCKFILE_V9 || 'pnpm13-lockfile-v9';
const RULE_OVERRIDE_REF = RULES.PNPM13_OVERRIDE_VERSION_REF || 'pnpm13-override-version-ref';
const DOCS_V13 = 'https://github.com/pnpm/pnpm/releases/tag/v13.0.0-alpha.0';

const PIN_V13 = { source: 'packageManager', spec: '13.0.0-alpha.0' };
const PIN_V12 = { source: 'packageManager', spec: '12.29.0' };
const PIN_DEV_ENGINES_V13 = { source: 'devEngines.packageManager', spec: '^13.0.0-alpha.0' };

function makeTempWorkspace(t, yamlContent) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pnpm11-guard-v13-ws-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const workspaceYaml = path.join(dir, 'pnpm-workspace.yaml');
  fs.writeFileSync(workspaceYaml, yamlContent, 'utf8');
  return { rootDir: dir, workspaceYaml };
}

// --- lockfile.format: v9 --------------------------------------------------

test('lockfile.format: v9 fails on pnpm 13 pin and reports exact format line skipping comments', (t) => {
  const content = [
    '# Top-level comment',
    'packages:',
    '  - packages/*',
    'audit:',
    '  format: json',
    'lockfile:',
    '  # format: v9 (commented out)',
    '# column-0 comment inside lockfile block',
    '  integrityTarget: tar',
    '  format: v9 # pin legacy lockfile',
    '',
  ].join('\n');
  const { rootDir, workspaceYaml } = makeTempWorkspace(t, content);

  const { findings } = checkWorkspaceYaml({ rootDir, workspaceYaml, pnpmPin: PIN_V13 });
  assert.equal(findings.length, 1);

  const [f] = findings;
  assert.equal(f.rule, RULE_LOCKFILE_V9);
  assert.equal(f.severity, 'fail');
  assert.equal(f.file, 'pnpm-workspace.yaml');
  assert.equal(f.line, 10);
  assert.equal(f.key, 'lockfile.format');
  assert.equal(f.docs, DOCS_V13);
  assert.match(f.message, /^FAIL: pnpm-workspace\.yaml:10:/);
  assert.match(f.message, /lockfile\.format: v9/);
  assert.match(f.message, /v13/);
  assert.match(f.message, /packageManager \(pnpm@13\.0\.0-alpha\.0\)/);
  assert.match(f.fix, /v13/);

  // Must never mutate the file or strip comments.
  assert.equal(fs.readFileSync(workspaceYaml, 'utf8'), content);
});

test('lockfile.format: v9 warns on pnpm 12 pin and when unpinned, and matches case-insensitively', (t) => {
  const content = ['packages:', '  - packages/*', 'lockfile:', '  format: "V9"', ''].join('\n');
  const { rootDir, workspaceYaml } = makeTempWorkspace(t, content);

  for (const pnpmPin of [PIN_V12, null]) {
    const { findings } = checkWorkspaceYaml({ rootDir, workspaceYaml, pnpmPin });
    assert.equal(findings.length, 1);
    assert.equal(findings[0].rule, RULE_LOCKFILE_V9);
    assert.equal(findings[0].severity, 'warn');
    assert.equal(findings[0].line, 4);
    assert.equal(findings[0].docs, DOCS_V13);
    assert.match(findings[0].message, /^WARN: pnpm-workspace\.yaml:4:/);
    assert.match(findings[0].message, /v13/);
    if (pnpmPin) {
      assert.match(findings[0].message, /pnpm@12\.29\.0/);
    }
  }
});

test('lockfile.format: v9 falls back to lockfile: line for flow-style YAML without matching later sections', (t) => {
  const content = [
    'packages:',
    '  - packages/*',
    'lockfile: { format: v9 }',
    'other:',
    '  format: v9',
    '',
  ].join('\n');
  const { rootDir, workspaceYaml } = makeTempWorkspace(t, content);

  const { findings } = checkWorkspaceYaml({ rootDir, workspaceYaml, pnpmPin: PIN_DEV_ENGINES_V13 });
  const v9 = findings.filter((f) => f.rule === RULE_LOCKFILE_V9);
  assert.equal(v9.length, 1);
  assert.equal(v9[0].severity, 'fail');
  assert.equal(v9[0].line, 3);
});

test('lockfile.format: v13, missing format, boolean lockfile, and non-v9 values stay clean', (t) => {
  const cases = [
    ['packages:', '  - packages/*', 'lockfile:', '  format: v13', ''].join('\n'),
    ['packages:', '  - packages/*', 'lockfile:', '  integrityTarget: tar', ''].join('\n'),
    ['packages:', '  - packages/*', 'lockfile: false', ''].join('\n'),
    ['packages:', '  - packages/*', 'lockfile:', '  format: 9', ''].join('\n'),
    ['packages:', '  - packages/*', 'lockfile:', '  format:', ''].join('\n'),
  ];

  for (const content of cases) {
    const { rootDir, workspaceYaml } = makeTempWorkspace(t, content);
    const { findings } = checkWorkspaceYaml({ rootDir, workspaceYaml, pnpmPin: PIN_V13 });
    assert.deepEqual(findings, [], `expected clean for:\n${content}`);
  }
});

// --- $-prefixed overrides -------------------------------------------------

test('flat overrides with $-prefixed values fail on pnpm 13 pin with exact lines and catalog: guidance', (t) => {
  const content = [
    '# Keep comments intact',
    'packages:',
    '  - packages/*',
    'catalog:',
    '  foo: ^1.0.0',
    'overrides:',
    '  # foo: "$commented"',
    '  foo: "$bar"',
    '  "a>b:peer": "$baz"',
    "  '@scope/pkg:optional': '$qux'",
    '  normal: "^2.0.0"',
    '  fromCatalog: "catalog:"',
    '  namedCatalog: "catalog:react19"',
    '  dropped: "-"',
    '',
  ].join('\n');
  const { rootDir, workspaceYaml } = makeTempWorkspace(t, content);

  const { findings } = checkWorkspaceYaml({ rootDir, workspaceYaml, pnpmPin: PIN_V13 });
  assert.equal(findings.length, 3);

  const byKey = new Map(findings.map((f) => [f.key, f]));
  assert.deepEqual([...byKey.keys()].sort(), [
    'overrides.@scope/pkg:optional',
    'overrides.a>b:peer',
    'overrides.foo',
  ]);

  const foo = byKey.get('overrides.foo');
  assert.equal(foo.rule, RULE_OVERRIDE_REF);
  assert.equal(foo.severity, 'fail');
  assert.equal(foo.line, 8);
  assert.equal(foo.context, 'overrides');
  assert.equal(foo.docs, DOCS_V13);
  assert.match(foo.message, /^FAIL: pnpm-workspace\.yaml:8:/);
  assert.match(foo.message, /'foo'/);
  assert.match(foo.message, /'\$bar'/);
  assert.match(foo.message, /ERR_PNPM_OVERRIDE_VERSION_REFERENCE/);
  assert.match(foo.message, /catalog:/);
  assert.match(foo.fix, /catalog:/);

  assert.equal(byKey.get('overrides.a>b:peer').line, 9);
  assert.equal(byKey.get('overrides.@scope/pkg:optional').line, 10);

  // Never mutates the file.
  assert.equal(fs.readFileSync(workspaceYaml, 'utf8'), content);
});

test('structured overrides ({ unused, rules }) checks rules entries, skips unused, and warns on <v13/unpinned', (t) => {
  const content = [
    'packages:',
    '  - packages/*',
    'overrides:',
    '  unused: warn',
    '  # rules:',
    '  rules:',
    '    # react: "$old"',
    '    react: "$react"',
    '    lodash: "^4.17.21"',
    '    "pkg>sub": "$sub"',
    '',
  ].join('\n');
  const { rootDir, workspaceYaml } = makeTempWorkspace(t, content);

  for (const pnpmPin of [PIN_V12, null]) {
    const { findings } = checkWorkspaceYaml({ rootDir, workspaceYaml, pnpmPin });
    assert.equal(findings.length, 2);

    const react = findings.find((f) => f.key === 'overrides.rules.react');
    assert.ok(react);
    assert.equal(react.rule, RULE_OVERRIDE_REF);
    assert.equal(react.severity, 'warn');
    assert.equal(react.line, 8);
    assert.equal(react.context, 'overrides.rules');
    assert.equal(react.docs, DOCS_V13);
    assert.match(react.message, /^WARN: pnpm-workspace\.yaml:8:/);
    assert.match(react.message, /ERR_PNPM_OVERRIDE_VERSION_REFERENCE/);
    assert.match(react.message, /catalog:/);

    const sub = findings.find((f) => f.key === 'overrides.rules.pkg>sub');
    assert.ok(sub);
    assert.equal(sub.severity, 'warn');
    assert.equal(sub.line, 10);
  }
});

test('structured overrides skips unused even if its value starts with $ and escalates rules to fail on pnpm 13', (t) => {
  const content = [
    'overrides:',
    '  unused: "$not-a-rule"',
    '  rules:',
    '    foo: "$foo"',
    '',
  ].join('\n');
  const { rootDir, workspaceYaml } = makeTempWorkspace(t, content);

  const { findings } = checkWorkspaceYaml({ rootDir, workspaceYaml, pnpmPin: PIN_V13 });
  assert.equal(findings.length, 1);
  assert.equal(findings[0].key, 'overrides.rules.foo');
  assert.equal(findings[0].severity, 'fail');
  assert.equal(findings[0].line, 4);
});

test('overrides edge cases: CRLF, flow-style fallback, flat package named rules, and clean overrides', (t) => {
  const crlf = [
    'overrides:',
    '  rules: "$rules"',
    '  bareDollar: "$"',
    '',
  ].join('\r\n');
  const first = makeTempWorkspace(t, crlf);
  const res1 = checkWorkspaceYaml({ ...first, pnpmPin: PIN_V13 });
  assert.equal(res1.findings.length, 2);
  assert.deepEqual(
    res1.findings.map((f) => ({ key: f.key, line: f.line })),
    [
      { key: 'overrides.rules', line: 2 },
      { key: 'overrides.bareDollar', line: 3 },
    ]
  );

  const flow = ['packages:', '  - packages/*', 'overrides: { foo: "$bar" }', ''].join('\n');
  const second = makeTempWorkspace(t, flow);
  const res2 = checkWorkspaceYaml({ ...second, pnpmPin: PIN_V13 });
  assert.equal(res2.findings.length, 1);
  assert.equal(res2.findings[0].line, 3);

  const clean = [
    'packages:',
    '  - packages/*',
    'overrides:',
    '  unused: warn',
    '  rules:',
    '    foo: "catalog:"',
    '    bar: "^2.0.0"',
    '    "fsevents:optional": "-"',
    '',
  ].join('\n');
  const third = makeTempWorkspace(t, clean);
  const res3 = checkWorkspaceYaml({ ...third, pnpmPin: PIN_V13 });
  assert.deepEqual(res3.findings, []);
});

test('both lockfile.format: v9 and $-prefixed overrides report together without unknown-setting false positives', (t) => {
  const content = [
    'packages:',
    '  - packages/*',
    'lockfile:',
    '  format: v9',
    'overrides:',
    '  react: "$react"',
    '',
  ].join('\n');
  const { rootDir, workspaceYaml } = makeTempWorkspace(t, content);

  const { findings } = checkWorkspaceYaml({ rootDir, workspaceYaml, pnpmPin: PIN_V13 });
  assert.equal(findings.length, 2);
  assert.deepEqual(findings.map((f) => f.rule).sort(), [RULE_LOCKFILE_V9, RULE_OVERRIDE_REF].sort());
  assert.ok(findings.every((f) => f.severity === 'fail'));
});
