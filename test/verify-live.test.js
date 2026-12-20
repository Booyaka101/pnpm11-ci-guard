'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { scan, ScanError, RULES, formatText, formatJson } = require('../src/index.js');
const {
  verifyWithLivePnpm,
  parseVerifySpec,
  versionMatchesSpec,
  parseLivePnpmOutput,
} = require('../src/verify-live.js');
const { runNode, ROOT } = require('./helpers/run.js');

const CLI = path.join(ROOT, 'bin', 'cli.js');
const CLEAN = path.join(ROOT, 'examples', 'clean-project');

function makeSandbox(t, files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pnpm11-guard-live-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dir, rel.split('/').join(path.sep));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
  }
  return dir;
}

// ---- Spec parsing & version matching ---------------------------------------

test('parseVerifySpec validates versions, local/system, and explicit paths while rejecting unsafe inputs', () => {
  assert.deepEqual(parseVerifySpec('12.29.0'), { raw: '12.29.0', kind: 'version' });
  assert.deepEqual(parseVerifySpec('13.0.0-alpha.0'), { raw: '13.0.0-alpha.0', kind: 'version' });
  assert.deepEqual(parseVerifySpec('local'), { raw: 'local', kind: 'local' });
  assert.deepEqual(parseVerifySpec('system'), { raw: 'system', kind: 'local' });
  assert.deepEqual(parseVerifySpec('/usr/local/bin/pnpm'), { raw: '/usr/local/bin/pnpm', kind: 'path' });
  assert.deepEqual(parseVerifySpec('C:\\tools\\pnpm.exe'), { raw: 'C:\\tools\\pnpm.exe', kind: 'path' });

  for (const bad of ['', '   ', '12.0.0; rm -rf /', '12.0.0\nwhoami', '--evil']) {
    assert.throws(() => parseVerifySpec(bad), /Invalid --verify-with value/);
  }
});

test('versionMatchesSpec handles exact, major, and major.minor matching', () => {
  assert.equal(versionMatchesSpec('12.29.0', '12.29.0'), true);
  assert.equal(versionMatchesSpec('12.29.0', '12.29'), true);
  assert.equal(versionMatchesSpec('12.29.0', '12'), true);
  assert.equal(versionMatchesSpec('13.0.0-alpha.0', '13.0.0-alpha.0'), true);
  assert.equal(versionMatchesSpec('12.29.0', '13.0.0-alpha.0'), false);
  assert.equal(versionMatchesSpec('12.29.0', '12.28.0'), false);
});

test('parseLivePnpmOutput extracts effective config JSON, ERR_PNPM_* errors, and WARN diagnostics', () => {
  const ok = parseLivePnpmOutput(
    '{"node-linker":"isolated","virtual-store-type":"global"}\n',
    ' WARN  Deprecated setting "enableGlobalVirtualStore"\n',
    0
  );
  assert.deepEqual(ok.effectiveConfigKeys, ['node-linker', 'virtual-store-type']);
  assert.equal(ok.errors.length, 0);
  assert.equal(ok.warnings.length, 1);
  assert.deepEqual(ok.warnings[0].keys, ['enableGlobalVirtualStore']);

  const err = parseLivePnpmOutput(
    '',
    ' ERR_PNPM_UNRECOGNIZED_WORKSPACE_SETTINGS  Unknown workspace settings: minimumReleasAge, mysteryFlag\n',
    1
  );
  assert.equal(err.errors.length, 1);
  assert.equal(err.errors[0].code, 'ERR_PNPM_UNRECOGNIZED_WORKSPACE_SETTINGS');
  assert.deepEqual(err.errors[0].keys, ['minimumReleasAge', 'mysteryFlag']);
});

// ---- Differential probe with mocked runner ---------------------------------

test('verifyWithLivePnpm confirms static findings when local pnpm matches requested version', (t) => {
  const dir = makeSandbox(t, {
    'package.json': JSON.stringify({ name: 'v12-app', packageManager: 'pnpm@12.29.0' }),
    'pnpm-workspace.yaml': 'packages:\n  - packages/*\nminimumReleasAge: 1440\n',
  });

  const calls = [];
  const runner = (cmd, args) => {
    calls.push([cmd, ...args]);
    if (args.includes('--version')) {
      return { status: 0, stdout: '12.29.0\n', stderr: '', error: null };
    }
    return {
      status: 1,
      stdout: '',
      stderr: 'ERR_PNPM_UNRECOGNIZED_WORKSPACE_SETTINGS Unknown workspace settings: minimumReleasAge\n',
      error: null,
    };
  };

  const result = scan({ dir, verifyWith: '12.29.0', verifyRunner: runner });
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], ['pnpm', '--version']);
  assert.deepEqual(calls[1], ['pnpm', 'config', 'list', '--json']);

  assert.equal(result.verification.available, true);
  assert.equal(result.verification.status, 'matched');
  assert.equal(result.verification.actualVersion, '12.29.0');
  assert.equal(result.verification.confirmed.length, 1);
  assert.equal(result.verification.confirmed[0].key, 'minimumReleasAge');
  assert.equal(result.verification.liveOnly.length, 0);
  assert.equal(result.verification.staticOnly.length, 0);

  const text = formatText(result, { color: false });
  assert.match(text, /=== LIVE VERIFY ===/);
  assert.match(text, /1 confirmed, 0 live-only, 0 static-only/);

  const json = JSON.parse(formatJson(result));
  assert.equal(json.verification.status, 'matched');
});

test('verifyWithLivePnpm falls back to corepack when local pnpm version differs and surfaces live-only errors', (t) => {
  const dir = makeSandbox(t, {
    'package.json': JSON.stringify({ name: 'v13-live-diff', packageManager: 'pnpm@13.0.0-alpha.0' }),
    'pnpm-workspace.yaml': 'packages:\n  - packages/*\nvirtualStoreType: global\n',
  });

  const runner = (cmd, args) => {
    if (cmd === 'pnpm' && args.includes('--version')) {
      return { status: 0, stdout: '10.12.0\n', stderr: '', error: null };
    }
    if (cmd === 'corepack' && args.includes('--version')) {
      return { status: 0, stdout: '13.0.0-alpha.0\n', stderr: '', error: null };
    }
    if (cmd === 'corepack' && args.includes('config')) {
      return {
        status: 1,
        stdout: '',
        stderr: 'ERR_PNPM_UNRECOGNIZED_WORKSPACE_SETTINGS Unknown workspace settings: brandNewDisallowedKey\n',
        error: null,
      };
    }
    return { status: 1, stdout: '', stderr: 'unexpected call', error: null };
  };

  const result = scan({ dir, verifyWith: '13.0.0-alpha.0', verifyRunner: runner });
  assert.equal(result.exitCode, 1);
  assert.equal(result.verification.available, true);
  assert.equal(result.verification.binary, 'corepack pnpm@13.0.0-alpha.0');
  assert.equal(result.verification.status, 'error');
  assert.equal(result.verification.liveOnly.length, 1);
  assert.equal(result.fail.length, 1);
  assert.equal(result.fail[0].rule, RULES.LIVE_VERIFY_DIFF);
  assert.match(result.fail[0].message, /ERR_PNPM_UNRECOGNIZED_WORKSPACE_SETTINGS/);
});

test('verifyWithLivePnpm handles missing binary and timeout gracefully without crashing or false FAIL', (t) => {
  const dir = makeSandbox(t, {
    'package.json': JSON.stringify({ name: 'missing-bin' }),
    'pnpm-workspace.yaml': 'packages:\n  - packages/*\n',
  });

  const missingRunner = () => ({
    status: null,
    stdout: '',
    stderr: '',
    error: Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' }),
  });

  const missing = scan({ dir, verifyWith: '13.0.0-alpha.0', verifyRunner: missingRunner });
  assert.equal(missing.exitCode, 0, 'missing binary must warn, never falsely fail');
  assert.equal(missing.fail.length, 0);
  assert.equal(missing.warn.length, 1);
  assert.equal(missing.warn[0].rule, RULES.LIVE_VERIFY_DIFF);
  assert.equal(missing.verification.available, false);
  assert.equal(missing.verification.status, 'unavailable');
  assert.match(missing.verification.reason, /not found on PATH/);

  const timeoutRunner = (cmd, args) => {
    if (args.includes('--version')) {
      return { status: 0, stdout: '12.29.0\n', stderr: '', error: null };
    }
    return {
      status: null,
      stdout: '',
      stderr: '',
      error: Object.assign(new Error('ETIMEDOUT'), { code: 'ETIMEDOUT' }),
    };
  };

  const timedOut = verifyWithLivePnpm({
    rootDir: dir,
    spec: '12.29.0',
    staticFindings: [],
    runner: timeoutRunner,
  });
  assert.equal(timedOut.available, false);
  assert.equal(timedOut.status, 'unavailable');
  assert.match(timedOut.reason, /timed out/);
});

test('verifyWithLivePnpm reports staticOnly findings when live binary accepts config without warning', (t) => {
  const dir = makeSandbox(t, {
    'package.json': JSON.stringify({ name: 'static-only', packageManager: 'pnpm@12.29.0' }),
    'pnpm-workspace.yaml': 'packages:\n  - packages/*\nenableGlobalVirtualStore: true\n',
  });

  const runner = (cmd, args) => {
    if (args.includes('--version')) {
      return { status: 0, stdout: '12.29.0\n', stderr: '', error: null };
    }
    return {
      status: 0,
      stdout: '{"enable-global-virtual-store":true}\n',
      stderr: '',
      error: null,
    };
  };

  const result = scan({ dir, verifyWith: '12.29.0', verifyRunner: runner });
  assert.equal(result.verification.available, true);
  assert.equal(result.verification.status, 'diff');
  assert.equal(result.verification.staticOnly.length, 1);
  assert.equal(result.verification.staticOnly[0].key, 'enableGlobalVirtualStore');
  assert.deepEqual(result.verification.effectiveConfigKeys, ['enable-global-virtual-store']);
});

// ---- CLI wiring & real stub binary execution -------------------------------

test('CLI --verify-with rejects invalid/missing values with exit 2 and handles missing binary cleanly', async () => {
  const missingVal = await runNode(CLI, ['--dir', CLEAN, '--verify-with']);
  assert.equal(missingVal.code, 2);
  assert.match(missingVal.stderr, /Missing value for --verify-with/);

  const badVal = await runNode(CLI, ['--dir', CLEAN, '--verify-with=12;echo']);
  assert.equal(badVal.code, 2);
  assert.match(badVal.stderr, /Invalid --verify-with value/);

  const nonexistent = path.join(ROOT, 'nonexistent-pnpm-binary', 'pnpm');
  const graceful = await runNode(CLI, ['--dir', CLEAN, '--verify-with', nonexistent, '--json']);
  assert.equal(graceful.code, 0);
  const parsed = JSON.parse(graceful.stdout);
  assert.equal(parsed.verification.available, false);
  assert.equal(parsed.verification.status, 'unavailable');
  assert.equal(parsed.warn.length, 1);
  assert.equal(parsed.warn[0].rule, RULES.LIVE_VERIFY_DIFF);
});

test('CLI --verify-with invokes a real executable stub binary and reports differential JSON', async (t) => {
  const dir = makeSandbox(t, {
    'package.json': JSON.stringify({ name: 'stub-probe' }),
    'pnpm-workspace.yaml': 'packages:\n  - packages/*\n',
  });

  const stubJs = path.join(dir, 'fake-pnpm.js');
  fs.writeFileSync(
    stubJs,
    [
      'const args = process.argv.slice(2);',
      'if (args.includes("--version")) {',
      '  process.stdout.write("13.0.0-alpha.0\\n");',
      '  process.exit(0);',
      '}',
      'process.stdout.write(JSON.stringify({ "virtual-store-type": "global" }) + "\\n");',
      'process.exit(0);',
      '',
    ].join('\n'),
    'utf8'
  );

  let stubBin;
  if (process.platform === 'win32') {
    stubBin = path.join(dir, 'fake-pnpm.cmd');
    fs.writeFileSync(stubBin, `@echo off\r\n"${process.execPath}" "${stubJs}" %*\r\n`, 'utf8');
  } else {
    stubBin = path.join(dir, 'fake-pnpm.sh');
    fs.writeFileSync(stubBin, `#!/bin/sh\nexec "${process.execPath}" "${stubJs}" "$@"\n`, 'utf8');
    fs.chmodSync(stubBin, 0o755);
  }

  const { code, stdout } = await runNode(CLI, ['--dir', dir, '--verify-with', stubBin, '--json']);
  assert.equal(code, 0);
  const parsed = JSON.parse(stdout);
  assert.equal(parsed.verification.available, true);
  assert.equal(parsed.verification.status, 'matched');
  assert.equal(parsed.verification.actualVersion, '13.0.0-alpha.0');
  assert.deepEqual(parsed.verification.effectiveConfigKeys, ['virtual-store-type']);
});

test('scan() throws ScanError with BAD_VERIFY_WITH for invalid verifyWith option', () => {
  assert.throws(
    () => scan({ dir: CLEAN, verifyWith: 'bad;spec' }),
    (err) => err instanceof ScanError && err.code === 'BAD_VERIFY_WITH'
  );
});
