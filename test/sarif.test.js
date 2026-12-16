'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { scan, ALL_RULES, VERSION, formatSarif: indexFormatSarif } = require('../src/index.js');
const { formatSarif: reportFormatSarif } = require('../src/report.js');
const {
  formatSarif,
  buildSarifLog,
  SARIF_SCHEMA,
  SARIF_VERSION,
  RULE_METADATA,
} = require('../src/sarif.js');

const EXAMPLES = path.join(__dirname, '..', 'examples');
const NEW_V13_RULES = [
  'pnpm13-lockfile-v9',
  'pnpm13-override-version-ref',
  'pnpm13-removed-env-command',
  'pnpm13-removed-cli-flag',
  'pnpm13-unscoped-npmrc-auth',
];

function assertValidSarifLog(log, expectedVersion) {
  assert.equal(log.$schema, 'https://json.schemastore.org/sarif-2.1.0.json');
  assert.equal(log.version, '2.1.0');
  assert.ok(Array.isArray(log.runs));
  assert.equal(log.runs.length, 1);

  const [run] = log.runs;
  const driver = run.tool && run.tool.driver;
  assert.ok(driver, 'expected run.tool.driver');
  assert.equal(driver.name, 'pnpm11-ci-guard');
  assert.equal(driver.version, expectedVersion);
  assert.equal(driver.informationUri, 'https://github.com/Booyaka101/pnpm11-ci-guard');
  assert.ok(Array.isArray(driver.rules));

  const ruleIds = new Set();
  for (const rule of driver.rules) {
    assert.equal(typeof rule.id, 'string');
    assert.ok(rule.id.length > 0);
    assert.equal(ruleIds.has(rule.id), false, `duplicate rule descriptor: ${rule.id}`);
    ruleIds.add(rule.id);

    assert.equal(typeof rule.shortDescription.text, 'string');
    assert.ok(rule.shortDescription.text.length > 0);
    assert.ok(
      rule.defaultConfiguration.level === 'error' ||
        rule.defaultConfiguration.level === 'warning',
      `invalid defaultConfiguration.level for ${rule.id}`
    );
    assert.match(rule.helpUri, /^https:\/\//);
  }

  assert.ok(Array.isArray(run.results));
  for (const res of run.results) {
    assert.ok(ruleIds.has(res.ruleId), `result ruleId ${res.ruleId} missing from driver.rules`);
    assert.ok(res.level === 'error' || res.level === 'warning');
    assert.equal(typeof res.message.text, 'string');
    assert.ok(res.message.text.length > 0);

    assert.ok(Array.isArray(res.locations));
    assert.equal(res.locations.length, 1);
    const phys = res.locations[0].physicalLocation;
    assert.ok(phys && phys.artifactLocation);
    assert.equal(typeof phys.artifactLocation.uri, 'string');
    assert.ok(phys.artifactLocation.uri.length > 0);
    assert.equal(phys.artifactLocation.uri.includes('\\'), false);
    assert.equal(phys.artifactLocation.uri.startsWith('./'), false);

    if ('region' in phys) {
      assert.equal(typeof phys.region.startLine, 'number');
      assert.ok(Number.isInteger(phys.region.startLine));
      assert.ok(phys.region.startLine >= 1);
    }
  }
}

test('constants use SchemaStore SARIF 2.1.0 URL and version 2.1.0', () => {
  assert.equal(SARIF_SCHEMA, 'https://json.schemastore.org/sarif-2.1.0.json');
  assert.equal(SARIF_VERSION, '2.1.0');
});

test('RULE_METADATA covers all existing rules plus all 5 new v13 rules', () => {
  for (const ruleId of ALL_RULES) {
    assert.ok(RULE_METADATA[ruleId], `missing RULE_METADATA entry for ${ruleId}`);
  }
  for (const ruleId of NEW_V13_RULES) {
    assert.ok(RULE_METADATA[ruleId], `missing RULE_METADATA entry for new rule ${ruleId}`);
  }
});

test('buildSarifLog handles clean project with empty results cleanly', () => {
  const result = scan({ dir: path.join(EXAMPLES, 'clean-project') });
  assert.equal(result.fail.length, 0);
  assert.equal(result.warn.length, 0);

  const log = buildSarifLog(result);
  assertValidSarifLog(log, VERSION);
  assert.deepEqual(log.runs[0].results, []);
  const expectedRuleCount = new Set([...ALL_RULES, ...NEW_V13_RULES]).size;
  assert.equal(log.runs[0].tool.driver.rules.length, expectedRuleCount);
});

test('formatSarif returns pretty-printed JSON matching buildSarifLog', () => {
  const result = { version: '1.6.0', fail: [], warn: [] };
  const text = formatSarif(result);
  assert.equal(text, JSON.stringify(buildSarifLog(result), null, 2));
  const parsed = JSON.parse(text);
  assertValidSarifLog(parsed, '1.6.0');
});

test('maps fail/warn severities, properties, line vs no-line locations, and Windows paths', () => {
  const synthetic = {
    version: '1.7.0',
    fail: [
      {
        severity: 'fail',
        rule: 'pnpm13-unscoped-npmrc-auth',
        file: '.\\packages\\app\\.npmrc',
        line: 4,
        message: 'FAIL: packages/app/.npmrc:4: unscoped _authToken fails in pnpm 13',
        short: 'packages/app/.npmrc:4: unscoped _authToken',
        fix: 'Scope with //registry.npmjs.org/:_authToken',
        context: null,
        docs: 'https://github.com/pnpm/pnpm/releases/tag/v13.0.0-alpha.0',
      },
      {
        severity: 'fail',
        rule: 'docker-missing-workspace-copy',
        file: './Dockerfile',
        line: null,
        message: 'FAIL: Dockerfile: missing COPY pnpm-workspace.yaml',
        short: 'Dockerfile: missing COPY pnpm-workspace.yaml',
        fix: null,
        context: 'stage builder',
        docs: null,
      },
    ],
    warn: [
      {
        severity: 'warn',
        rule: 'unreadable-input',
        file: '././.github\\workflows\\broken.yml',
        line: 0,
        message: 'WARN: .github/workflows/broken.yml: invalid YAML',
        short: null,
        fix: null,
        context: null,
        docs: null,
      },
      {
        severity: 'warn',
        rule: 'unreadable-input',
        file: '.',
        line: undefined,
        message: 'WARN: .: directory could not be read',
        short: '.: unreadable',
        fix: null,
        context: null,
        docs: null,
      },
    ],
  };

  const log = buildSarifLog(synthetic);
  assertValidSarifLog(log, '1.7.0');

  const [r0, r1, r2, r3] = log.runs[0].results;

  assert.equal(r0.ruleId, 'pnpm13-unscoped-npmrc-auth');
  assert.equal(r0.level, 'error');
  assert.equal(r0.locations[0].physicalLocation.artifactLocation.uri, 'packages/app/.npmrc');
  assert.deepEqual(r0.locations[0].physicalLocation.region, { startLine: 4 });
  assert.deepEqual(r0.properties, {
    short: 'packages/app/.npmrc:4: unscoped _authToken',
    fix: 'Scope with //registry.npmjs.org/:_authToken',
  });

  assert.equal(r1.ruleId, 'docker-missing-workspace-copy');
  assert.equal(r1.level, 'error');
  assert.equal(r1.locations[0].physicalLocation.artifactLocation.uri, 'Dockerfile');
  assert.equal('region' in r1.locations[0].physicalLocation, false);
  assert.deepEqual(r1.properties, {
    short: 'Dockerfile: missing COPY pnpm-workspace.yaml',
    context: 'stage builder',
  });

  assert.equal(r2.level, 'warning');
  assert.equal(
    r2.locations[0].physicalLocation.artifactLocation.uri,
    '.github/workflows/broken.yml'
  );
  assert.equal('region' in r2.locations[0].physicalLocation, false);
  assert.equal('properties' in r2, false);

  assert.equal(r3.level, 'warning');
  assert.equal(r3.locations[0].physicalLocation.artifactLocation.uri, '.');
  assert.equal('region' in r3.locations[0].physicalLocation, false);
  assert.deepEqual(r3.properties, { short: '.: unreadable' });
});

test('synthesizes deduplicated fallback descriptor for unknown rule ids', () => {
  const synthetic = {
    version: '1.7.0',
    fail: [
      {
        severity: 'fail',
        rule: 'future-custom-rule',
        file: 'package.json',
        line: 2,
        message: 'FAIL: custom issue 1',
        short: 'custom 1',
        docs: 'https://example.com/future-rule',
      },
      {
        severity: 'fail',
        rule: 'future-custom-rule',
        file: 'package.json',
        line: 5,
        message: 'FAIL: custom issue 2',
        short: 'custom 2',
        docs: 'https://example.com/future-rule',
      },
    ],
    warn: [
      {
        severity: 'warn',
        rule: 'another-unknown-rule',
        file: 'Dockerfile',
        line: null,
        message: 'WARN: another issue',
        short: 'another',
        docs: null,
      },
    ],
  };

  const log = buildSarifLog(synthetic);
  assertValidSarifLog(log, '1.7.0');

  const rules = log.runs[0].tool.driver.rules;
  const customMatches = rules.filter((r) => r.id === 'future-custom-rule');
  assert.equal(customMatches.length, 1);
  assert.equal(customMatches[0].defaultConfiguration.level, 'error');
  assert.equal(customMatches[0].helpUri, 'https://example.com/future-rule');

  const warnFallback = rules.find((r) => r.id === 'another-unknown-rule');
  assert.ok(warnFallback);
  assert.equal(warnFallback.defaultConfiguration.level, 'warning');
  assert.equal(warnFallback.helpUri, 'https://github.com/Booyaka101/pnpm11-ci-guard');
});

function assertExampleProjectSarif(projectName, { requireFail = false, requireWarn = false } = {}) {
  const result = scan({ dir: path.join(EXAMPLES, projectName) });
  const expectedFindings = [...result.fail, ...result.warn];
  assert.ok(expectedFindings.length > 0, `expected findings in examples/${projectName}`);
  if (requireFail) assert.ok(result.fail.length > 0, `expected FAIL in examples/${projectName}`);
  if (requireWarn) assert.ok(result.warn.length > 0, `expected WARN in examples/${projectName}`);

  const log = JSON.parse(formatSarif(result));
  assertValidSarifLog(log, result.version);

  const sarifResults = log.runs[0].results;
  assert.equal(sarifResults.length, expectedFindings.length);

  for (let i = 0; i < expectedFindings.length; i++) {
    const f = expectedFindings[i];
    const r = sarifResults[i];
    assert.equal(r.ruleId, f.rule);
    assert.equal(r.level, f.severity === 'fail' ? 'error' : 'warning');
    assert.equal(r.message.text, f.message);
    assert.equal(r.locations[0].physicalLocation.artifactLocation.uri, f.file);
    if (f.line != null) {
      assert.deepEqual(r.locations[0].physicalLocation.region, { startLine: f.line });
    } else {
      assert.equal('region' in r.locations[0].physicalLocation, false);
    }
    assert.equal(r.properties.short, f.short);
    if (f.fix) assert.equal(r.properties.fix, f.fix);
    if (f.context) assert.equal(r.properties.context, f.context);
  }
}

test('examples/broken-project produces valid SARIF covering every finding', () => {
  assertExampleProjectSarif('broken-project', { requireFail: true, requireWarn: true });
});

test('examples/v13-project produces valid SARIF covering every finding', () => {
  assertExampleProjectSarif('v13-project', { requireFail: true });
});

test('formatSarif is re-exported from src/report.js and src/index.js', () => {
  assert.equal(reportFormatSarif, formatSarif);
  assert.equal(indexFormatSarif, formatSarif);
});

test('scan() discovers .npmrc/auth.ini, fires all 5 new v13 rules, supports --ignore, and never leaks secrets', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pnpm11-guard-v13-int-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const secretToken = 'npm_TOPSECRET_TOKEN_987654321';
  const secretPass = 'SUPER_SECRET_PASSWORD_12345';

  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify(
      {
        name: 'v13-integration-fixture',
        private: true,
        packageManager: 'pnpm@13.0.0-alpha.0',
        scripts: {
          setup: 'pnpm env use --global 22',
          installci: 'pnpm install --node-experimental-package-map --side-effects-cache-readonly',
        },
      },
      null,
      2
    )
  );
  fs.writeFileSync(
    path.join(dir, 'pnpm-workspace.yaml'),
    [
      'lockfile:',
      '  format: v9',
      'overrides:',
      '  foo: "$bar"',
      '',
    ].join('\n')
  );
  fs.writeFileSync(
    path.join(dir, '.npmrc'),
    [
      `//registry.npmjs.org/:_authToken=${secretToken}`,
      `_authToken=${secretToken}`,
      '',
    ].join('\n')
  );
  fs.mkdirSync(path.join(dir, 'config'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'config', 'auth.ini'), `_password=${secretPass}\n`);
  fs.mkdirSync(path.join(dir, 'node_modules', 'dep'), { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'node_modules', 'dep', '.npmrc'),
    `_authToken=${secretToken}\n`
  );

  const result = scan({ dir });
  assert.deepEqual(Object.keys(result.scanned).sort(), [
    'actions',
    'dockerfiles',
    'packageJsons',
    'workflows',
  ]);
  assert.equal(result.exitCode, 1);

  const firedRules = new Set(result.fail.map((f) => f.rule));
  for (const ruleId of NEW_V13_RULES) {
    assert.ok(firedRules.has(ruleId), `expected ${ruleId} to fire in full scan()`);
  }

  const npmrcFindings = result.fail.filter((f) => f.rule === 'pnpm13-unscoped-npmrc-auth');
  assert.deepEqual(
    npmrcFindings.map((f) => f.file),
    ['.npmrc', 'config/auth.ini']
  );

  const sarifText = formatSarif(result);
  assert.equal(sarifText.includes(secretToken), false, 'SARIF output must never leak _authToken');
  assert.equal(sarifText.includes(secretPass), false, 'SARIF output must never leak _password');

  const log = JSON.parse(sarifText);
  assertValidSarifLog(log, result.version);
  assert.equal(log.runs[0].results.length, result.fail.length + result.warn.length);

  const suppressed = scan({ dir, ignore: NEW_V13_RULES });
  assert.equal(suppressed.fail.length, 0);
  assert.equal(suppressed.warn.length, 0);
  assert.equal(suppressed.suppressed, result.fail.length + result.warn.length);
  assert.equal(suppressed.ok, true);
  assert.equal(suppressed.exitCode, 0);
});
