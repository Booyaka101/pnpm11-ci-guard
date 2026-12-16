'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { RULES } = require('../src/findings.js');
const {
  checkNpmrc,
  UNSCOPED_AUTH_KEYS,
  scopedKeySuggestion,
} = require('../src/check-npmrc.js');

const EXPECTED_RULE = RULES.PNPM13_UNSCOPED_NPMRC_AUTH || 'pnpm13-unscoped-npmrc-auth';
const EXPECTED_DOCS = 'https://github.com/pnpm/pnpm/releases/tag/v13.0.0-alpha.0';

function makeTempDir(t, prefix = 'pnpm11-guard-npmrc-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeRel(rootDir, rel, content) {
  const abs = path.join(rootDir, ...rel.split('/'));
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
  return abs;
}

test('UNSCOPED_AUTH_KEYS exposes the exact 7 pnpm 13 auth keys', () => {
  assert.deepEqual(UNSCOPED_AUTH_KEYS, [
    '_authToken',
    '_auth',
    'username',
    '_password',
    'tokenHelper',
    'cert',
    'key',
  ]);
});

test('scopedKeySuggestion derives registry nerf-darts and falls back to npmjs', () => {
  assert.equal(scopedKeySuggestion('_authToken'), '//registry.npmjs.org/:_authToken');
  assert.equal(scopedKeySuggestion('_authToken', null), '//registry.npmjs.org/:_authToken');
  assert.equal(scopedKeySuggestion('_authToken', ''), '//registry.npmjs.org/:_authToken');
  assert.equal(
    scopedKeySuggestion('_authToken', 'https://npm.pkg.github.com/'),
    '//npm.pkg.github.com/:_authToken'
  );
  assert.equal(
    scopedKeySuggestion('_authToken', 'https://npm.pkg.github.com'),
    '//npm.pkg.github.com/:_authToken'
  );
  assert.equal(
    scopedKeySuggestion('_password', '"https://registry.example.com/artifactory/api/npm/local"'),
    '//registry.example.com/artifactory/api/npm/local/:_password'
  );
  assert.equal(
    scopedKeySuggestion('username', "'http://localhost:4873/'"),
    '//localhost:4873/:username'
  );
  assert.equal(
    scopedKeySuggestion('_auth', '//npm.pkg.github.com/'),
    '//npm.pkg.github.com/:_auth'
  );
  // Embedded credentials, query strings, and fragments must never leak into suggestions.
  assert.equal(
    scopedKeySuggestion(
      '_authToken',
      'https://alice:TOP_SECRET_REG_PASS@private.example.com/npm/?token=LEAK#frag'
    ),
    '//private.example.com/npm/:_authToken'
  );
  // Unparseable or env-expanded registry URLs safely fall back to npmjs.
  assert.equal(scopedKeySuggestion('cert', '${NPM_REGISTRY}'), '//registry.npmjs.org/:cert');
  assert.equal(scopedKeySuggestion('key', 'not a url'), '//registry.npmjs.org/:key');
});

test('flags all 7 unscoped auth keys with exact 1-based line numbers and zero secret leakage', (t) => {
  const dir = makeTempDir(t);
  const secrets = [
    'npm_SUPER_SECRET_TOKEN_987654321',
    'YmFzZTY0X2F1dGhfc2VjcmV0',
    'ci-bot-secret-user',
    'c2VjcmV0X3Bhc3N3b3Jk',
    '/opt/internal/secret-token-helper --vault-prod',
    '-----BEGIN CERTIFICATE-----SECRET_CERT_BODY',
    '-----BEGIN PRIVATE KEY-----SECRET_KEY_BODY',
  ];

  const npmrc = writeRel(
    dir,
    '.npmrc',
    [
      '# Header comment',
      `; Semicolon comment`,
      `_authToken=${secrets[0]}`,
      `_auth=${secrets[1]}`,
      `username=${secrets[2]}`,
      `_password=${secrets[3]}`,
      `tokenHelper=${secrets[4]}`,
      `cert=${secrets[5]}`,
      `key=${secrets[6]}`,
      '',
    ].join('\n')
  );

  const { findings } = checkNpmrc({
    rootDir: dir,
    npmrcFiles: [npmrc],
    pnpmPin: { source: 'packageManager', spec: '13.0.0-alpha.0' },
  });

  assert.equal(findings.length, 7);
  assert.deepEqual(
    findings.map((f) => ({ key: f.key, line: f.line, severity: f.severity, rule: f.rule })),
    [
      { key: '_authToken', line: 3, severity: 'fail', rule: EXPECTED_RULE },
      { key: '_auth', line: 4, severity: 'fail', rule: EXPECTED_RULE },
      { key: 'username', line: 5, severity: 'fail', rule: EXPECTED_RULE },
      { key: '_password', line: 6, severity: 'fail', rule: EXPECTED_RULE },
      { key: 'tokenHelper', line: 7, severity: 'fail', rule: EXPECTED_RULE },
      { key: 'cert', line: 8, severity: 'fail', rule: EXPECTED_RULE },
      { key: 'key', line: 9, severity: 'fail', rule: EXPECTED_RULE },
    ]
  );

  for (const finding of findings) {
    assert.equal(finding.file, '.npmrc');
    assert.equal(finding.docs, EXPECTED_DOCS);
    assert.match(finding.message, /^FAIL: \.npmrc:\d+:/);
    assert.match(finding.message, /ERR_PNPM_UNSCOPED_AUTH/);
    assert.match(finding.message, new RegExp(`//registry\\.npmjs\\.org/:${finding.key}`));
    assert.match(finding.short, new RegExp(`//registry\\.npmjs\\.org/:${finding.key}`));
    assert.match(finding.fix, new RegExp(`//registry\\.npmjs\\.org/:${finding.key}`));

    const serialized = JSON.stringify(finding);
    for (const secret of secrets) {
      assert.equal(
        serialized.includes(secret),
        false,
        `finding for ${finding.key} leaked secret value: ${secret}`
      );
    }
  }
});

test('does not flag already-scoped auth keys, scoped registry routes, comments, or empty entries', (t) => {
  const dir = makeTempDir(t);
  const npmrc = writeRel(
    dir,
    '.npmrc',
    [
      '# _authToken=commented-out-hash',
      '  ; _password=commented-out-semicolon',
      '',
      '   ',
      'no-equals-sign-line',
      '=missing-key',
      '_authToken=',
      '_password =   ',
      'registry=https://registry.npmjs.org/',
      '@myorg:registry=https://npm.pkg.github.com/',
      '//registry.npmjs.org/:_authToken=${NPM_TOKEN}',
      '//npm.pkg.github.com/:_authToken=${NODE_AUTH_TOKEN}',
      '//private.example.com/npm/:_auth=dXNlcjpwYXNz',
      '//private.example.com/npm/:username=ci-user',
      '//private.example.com/npm/:_password=c2VjcmV0',
      '//private.example.com/npm/:tokenHelper=/usr/local/bin/get-token',
      '//private.example.com/npm/:cert=CERTDATA',
      '//private.example.com/npm/:key=KEYDATA',
      'always-auth=true',
      'strict-ssl=true',
      '_authtoken=wrong-case-not-an-auth-key',
      'USERNAME=wrong-case-not-an-auth-key',
      '',
    ].join('\n')
  );

  const { findings } = checkNpmrc({
    rootDir: dir,
    npmrcFiles: [npmrc],
    pnpmPin: { source: 'packageManager', spec: '13.0.0-alpha.0' },
  });

  assert.deepEqual(findings, []);
});

test('uses custom registry= declaration from the same file for scoped key suggestions', (t) => {
  const dir = makeTempDir(t);

  // Also verifies registry= declared AFTER _authToken= and with quotes + inline comment,
  // and that @scope:registry does not hijack the default file registry.
  const npmrc = writeRel(
    dir,
    '.npmrc',
    [
      '@other:registry=https://other.example.com/',
      '_authToken=ghp_SECRET_GITHUB_TOKEN',
      'registry="https://npm.pkg.github.com/" # github packages',
      '',
    ].join('\n')
  );

  const { findings } = checkNpmrc({
    rootDir: dir,
    npmrcFiles: [npmrc],
    pnpmPin: { source: 'packageManager', spec: '13.0.0' },
  });

  assert.equal(findings.length, 1);
  assert.equal(findings[0].line, 2);
  assert.equal(findings[0].key, '_authToken');
  assert.match(findings[0].message, /\/\/npm\.pkg\.github\.com\/:_authToken/);
  assert.match(findings[0].short, /\/\/npm\.pkg\.github\.com\/:_authToken/);
  assert.match(findings[0].fix, /\/\/npm\.pkg\.github\.com\/:_authToken/);
  assert.equal(JSON.stringify(findings[0]).includes('ghp_SECRET_GITHUB_TOKEN'), false);
});

test('strips credentials embedded in custom registry= URL before building suggestion', (t) => {
  const dir = makeTempDir(t);
  const npmrc = writeRel(
    dir,
    '.npmrc',
    [
      'registry=https://ci-user:SUPER_SECRET_INLINE_PASS@artifactory.example.com/npm/private/',
      '_authToken=SECRET_BEARER_TOKEN',
      '',
    ].join('\n')
  );

  const { findings } = checkNpmrc({
    rootDir: dir,
    npmrcFiles: [npmrc],
    pnpmPin: { source: 'packageManager', spec: '13.0.0-alpha.0' },
  });

  assert.equal(findings.length, 1);
  const serialized = JSON.stringify(findings[0]);
  assert.match(findings[0].fix, /\/\/artifactory\.example\.com\/npm\/private\/:_authToken/);
  assert.equal(serialized.includes('SUPER_SECRET_INLINE_PASS'), false);
  assert.equal(serialized.includes('SECRET_BEARER_TOKEN'), false);
});

test('handles CRLF line endings, UTF-8 BOM, and auth.ini files', (t) => {
  const dir = makeTempDir(t);
  const authIni = writeRel(
    dir,
    '.config/pnpm/auth.ini',
    '\uFEFF; pnpm auth file\r\nregistry=https://npm.internal.example/repo\r\n  _authToken = MY_PRIVATE_TOKEN_123\r\n'
  );

  const { findings } = checkNpmrc({
    rootDir: dir,
    npmrcFiles: [authIni],
    pnpmPin: { source: 'packageManager', spec: '13.0.0-alpha.0' },
  });

  assert.equal(findings.length, 1);
  assert.equal(findings[0].file, '.config/pnpm/auth.ini');
  assert.equal(findings[0].line, 3);
  assert.equal(findings[0].severity, 'fail');
  assert.equal(findings[0].rule, EXPECTED_RULE);
  assert.match(findings[0].fix, /\/\/npm\.internal\.example\/repo\/:_authToken/);
  assert.equal(JSON.stringify(findings[0]).includes('MY_PRIVATE_TOKEN_123'), false);
});

test('severity is fail on pnpm 13 pin and warn on pnpm 12 or unpinned', (t) => {
  const dir = makeTempDir(t);
  const npmrc = writeRel(dir, '.npmrc', '_authToken=${NPM_TOKEN}\n');

  const v13 = checkNpmrc({
    rootDir: dir,
    npmrcFiles: [npmrc],
    pnpmPin: { source: 'packageManager', spec: '13.0.0-alpha.0' },
  });
  assert.equal(v13.findings.length, 1);
  assert.equal(v13.findings[0].severity, 'fail');
  assert.match(v13.findings[0].message, /^FAIL:/);
  assert.match(v13.findings[0].message, /ERR_PNPM_UNSCOPED_AUTH/);

  const v12 = checkNpmrc({
    rootDir: dir,
    npmrcFiles: [npmrc],
    pnpmPin: { source: 'packageManager', spec: '12.29.0' },
  });
  assert.equal(v12.findings.length, 1);
  assert.equal(v12.findings[0].severity, 'warn');
  assert.match(v12.findings[0].message, /^WARN:/);
  assert.match(v12.findings[0].message, /pnpm 12/);
  assert.match(v12.findings[0].message, /ERR_PNPM_UNSCOPED_AUTH/);

  const unpinned = checkNpmrc({
    rootDir: dir,
    npmrcFiles: [npmrc],
    pnpmPin: null,
  });
  assert.equal(unpinned.findings.length, 1);
  assert.equal(unpinned.findings[0].severity, 'warn');
  assert.match(unpinned.findings[0].message, /^WARN:/);
});

test('emits unreadable-input warning when an npmrc/auth.ini file cannot be read', (t) => {
  const dir = makeTempDir(t);
  const missing = path.join(dir, '.npmrc');

  const { findings } = checkNpmrc({
    rootDir: dir,
    npmrcFiles: [missing],
    pnpmPin: { source: 'packageManager', spec: '13.0.0-alpha.0' },
  });

  assert.equal(findings.length, 1);
  assert.equal(findings[0].severity, 'warn');
  assert.equal(findings[0].rule, RULES.UNREADABLE_INPUT);
  assert.equal(findings[0].file, '.npmrc');
});

test('returns empty findings when npmrcFiles is omitted or empty', (t) => {
  const dir = makeTempDir(t);
  assert.deepEqual(checkNpmrc({ rootDir: dir }), { findings: [] });
  assert.deepEqual(checkNpmrc({ rootDir: dir, npmrcFiles: [] }), { findings: [] });
});
