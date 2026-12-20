'use strict';

/**
 * Opt-in live pnpm binary differential config check (`--verify-with <pnpm-version>`).
 *
 * Runs a strictly read-only `pnpm config list --json` against the target project root
 * and diffs the live binary's config errors and warnings against the static scan.
 * Never installs packages, never mutates project files, and degrades gracefully when
 * the requested pnpm binary is unavailable.
 */

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { RULES, makeFinding } = require('./findings.js');
const { toCamelCase } = require('./pnpm-settings.js');

const DEFAULT_TIMEOUT_MS = 15000;
const VERSION_SPEC_RE = /^[A-Za-z0-9][A-Za-z0-9._+-]*$/;
const SEMVER_LINE_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

/** Static rules whose checks overlap with pnpm's own config/workspace loader. */
const CONFIG_STATIC_RULES = new Set([
  RULES.PNPM12_UNKNOWN_WORKSPACE_SETTING,
  RULES.PNPM13_DEPRECATED_WORKSPACE_SETTING,
  RULES.PNPM13_LOCKFILE_V9,
  RULES.PNPM13_OVERRIDE_VERSION_REF,
  RULES.PNPM13_UNSCOPED_NPMRC_AUTH,
]);

/**
 * Validate a `--verify-with` target spec.
 * Accepts `'local'`, `'system'`, a version/tag spec (e.g. `12.29.0`, `13.0.0-alpha.0`, `12`),
 * or an explicit binary path containing `/` or `\`.
 *
 * @param {string} raw
 * @returns {{raw: string, kind: 'local'|'path'|'version'}}
 */
function parseVerifySpec(raw) {
  if (typeof raw !== 'string') {
    throw new Error('Invalid --verify-with value: expected a pnpm version, "local", or binary path.');
  }
  const trimmed = raw.trim();
  if (!trimmed || /[\r\n\0;|&`$<>]/.test(trimmed)) {
    throw new Error('Invalid --verify-with value: empty or contains unsupported characters.');
  }
  const lower = trimmed.toLowerCase();
  if (lower === 'local' || lower === 'system') {
    return { raw: trimmed, kind: 'local' };
  }
  if (trimmed.includes('/') || trimmed.includes('\\')) {
    return { raw: trimmed, kind: 'path' };
  }
  if (!VERSION_SPEC_RE.test(trimmed)) {
    throw new Error(
      `Invalid --verify-with value '${trimmed}'. Expected a pnpm version (e.g. 12.29.0, 13.0.0-alpha.0), "local", or a binary path.`
    );
  }
  return { raw: trimmed, kind: 'version' };
}

/** True when `actual` (e.g. `12.29.0`) satisfies a requested version spec (e.g. `12`, `12.29`, `12.29.0`). */
function versionMatchesSpec(actual, spec) {
  if (!actual || !spec) return false;
  const normActual = String(actual).trim().replace(/^v/i, '');
  const normSpec = String(spec).trim().replace(/^v/i, '');
  if (normActual === normSpec) return true;
  if (/^\d+$/.test(normSpec)) return normActual.startsWith(`${normSpec}.`);
  if (/^\d+\.\d+$/.test(normSpec)) return normActual.startsWith(`${normSpec}.`);
  return false;
}

function resolveWinCmdTarget(cmdPath) {
  try {
    const text = fs.readFileSync(cmdPath, 'utf8');
    // Match npm/corepack `%dp0%\...` shim targets or quoted `"node.exe" "script.js"` wrappers.
    const dp0 = '%dp0%\\';
    const dpIdx = text.indexOf(dp0);
    if (dpIdx !== -1) {
      const start = dpIdx + dp0.length;
      let end = start;
      while (end < text.length && !/[\r\n"\s]/.test(text[end])) end += 1;
      const candidate = path.resolve(path.dirname(cmdPath), text.slice(start, end));
      if (fs.existsSync(candidate)) return candidate;
    }
    for (const rawLine of text.split(/\r?\n/)) {
      const tokens = [];
      let i = 0;
      while (i < rawLine.length) {
        if (rawLine[i] === '"') {
          const end = rawLine.indexOf('"', i + 1);
          if (end === -1) break;
          tokens.push(rawLine.slice(i + 1, end));
          i = end + 1;
        } else {
          i += 1;
        }
      }
      for (const tok of tokens) {
        if (/\.(?:[cm]?js)$/i.test(tok) && fs.existsSync(tok)) return tok;
      }
    }
  } catch {
    /* unreadable shim */
  }
  return null;
}

function resolveOnPathWindows(binName) {
  const pathEnv = process.env.PATH || process.env.Path || '';
  for (const dir of pathEnv.split(';')) {
    if (!dir) continue;
    for (const ext of ['.exe', '.cmd', '.bat']) {
      const full = path.join(dir, `${binName}${ext}`);
      if (fs.existsSync(full)) return full;
    }
  }
  return binName;
}

function defaultRunner(command, args, opts = {}) {
  let target = command;
  const isWin = process.platform === 'win32';
  if (isWin && !target.includes('/') && !target.includes('\\')) {
    target = resolveOnPathWindows(target);
  }
  if (isWin && /\.(?:cmd|bat)$/i.test(target)) {
    const unwrapped = resolveWinCmdTarget(target);
    if (unwrapped) target = unwrapped;
  }
  const execCmd = /\.(?:[cm]?js)$/i.test(target) ? process.execPath : target;
  const execArgs = /\.(?:[cm]?js)$/i.test(target) ? [target, ...args] : args;
  const res = spawnSync(execCmd, execArgs, {
    cwd: opts.cwd,
    encoding: 'utf8',
    timeout: opts.timeoutMs || DEFAULT_TIMEOUT_MS,
    windowsHide: true,
    shell: false,
    env: {
      ...process.env,
      COREPACK_ENABLE_DOWNLOAD_PROMPT: '0',
      CI: 'true',
      NO_COLOR: '1',
    },
  });
  return {
    status: res.status,
    stdout: typeof res.stdout === 'string' ? res.stdout : '',
    stderr: typeof res.stderr === 'string' ? res.stderr : '',
    error: res.error || null,
  };
}

function firstMatchingLine(text, predicate) {
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (line && predicate(line)) return line;
  }
  return null;
}

function extractVersion(stdout, stderr) {
  return firstMatchingLine(`${stdout || ''}\n${stderr || ''}`, (line) => SEMVER_LINE_RE.test(line));
}

function describeSpawnFailure(res, label) {
  if (res.error) {
    if (res.error.code === 'ENOENT') return `${label} not found on PATH`;
    if (res.error.code === 'ETIMEDOUT') return `${label} timed out`;
    return `${label} failed (${res.error.message || res.error.code})`;
  }
  const detail = firstDiagnosticLine(res.stderr) || firstDiagnosticLine(res.stdout);
  return detail
    ? `${label} exited with code ${res.status} (${detail})`
    : `${label} exited with code ${res.status}`;
}

function resolvePnpmBinary(parsedSpec, rootDir, runner) {
  const opts = { cwd: rootDir, timeoutMs: DEFAULT_TIMEOUT_MS };

  if (parsedSpec.kind === 'path') {
    const probe = runner(parsedSpec.raw, ['--version'], opts);
    const actualVersion = probe.status === 0 ? extractVersion(probe.stdout, probe.stderr) : null;
    if (probe.status === 0 && actualVersion) {
      return { ok: true, command: parsedSpec.raw, prefixArgs: [], actualVersion, binary: parsedSpec.raw };
    }
    return {
      ok: false,
      reason: probe.status === 0
        ? `binary '${parsedSpec.raw}' did not output a valid pnpm version`
        : describeSpawnFailure(probe, `binary '${parsedSpec.raw}'`),
    };
  }

  const localProbe = runner('pnpm', ['--version'], opts);
  const localVersion = localProbe.status === 0 ? extractVersion(localProbe.stdout, localProbe.stderr) : null;

  if (parsedSpec.kind === 'local') {
    if (localProbe.status === 0 && localVersion) {
      return { ok: true, command: 'pnpm', prefixArgs: [], actualVersion: localVersion, binary: 'pnpm' };
    }
    return { ok: false, reason: describeSpawnFailure(localProbe, 'pnpm') };
  }

  if (localProbe.status === 0 && localVersion && versionMatchesSpec(localVersion, parsedSpec.raw)) {
    return { ok: true, command: 'pnpm', prefixArgs: [], actualVersion: localVersion, binary: 'pnpm' };
  }

  const corepackTarget = `pnpm@${parsedSpec.raw}`;
  const corepackProbe = runner('corepack', [corepackTarget, '--version'], opts);
  const corepackVersion =
    corepackProbe.status === 0 ? extractVersion(corepackProbe.stdout, corepackProbe.stderr) : null;
  if (corepackProbe.status === 0 && corepackVersion) {
    return {
      ok: true,
      command: 'corepack',
      prefixArgs: [corepackTarget],
      actualVersion: corepackVersion,
      binary: `corepack ${corepackTarget}`,
    };
  }

  const localNote = localVersion
    ? `local pnpm is ${localVersion} (requested ${parsedSpec.raw})`
    : describeSpawnFailure(localProbe, 'local pnpm');
  const corepackNote = describeSpawnFailure(corepackProbe, `corepack ${corepackTarget}`);
  return {
    ok: false,
    reason: `${localNote}; ${corepackNote}`,
  };
}

function stripAnsi(text) {
  return String(text || '').replace(new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g'), '');
}

function firstDiagnosticLine(text) {
  return firstMatchingLine(stripAnsi(text), () => true) || '';
}

function extractSettingKeysFromMessage(message) {
  const keys = new Set();
  const listMatch =
    /(?:unknown|unrecognized|deprecated)[ \t]+(?:workspace[ \t]+)?settings?[ \t]*:([^\n.]+)/i.exec(message);
  if (listMatch) {
    for (const part of listMatch[1].split(',')) {
      const cleaned = part.trim().replace(/^['"`]|['"`]$/g, '');
      if (cleaned && /^[A-Za-z0-9_.-]+$/.test(cleaned)) keys.add(cleaned);
    }
  }
  const quoted = /['"`]([A-Za-z_][A-Za-z0-9_.-]*)['"`]/g;
  let m;
  while ((m = quoted.exec(message)) !== null) {
    if (!m[1].startsWith('ERR_PNPM_')) keys.add(m[1]);
  }
  return [...keys];
}

function parseJsonTail(stdout) {
  const cleaned = stripAnsi(stdout).trim();
  if (!cleaned) return null;
  const idx = cleaned.indexOf('{');
  if (idx === -1) return null;
  try {
    const parsed = JSON.parse(cleaned.slice(idx));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Parse stdout/stderr and exit code from `pnpm config list --json`.
 *
 * @param {string} stdout
 * @param {string} stderr
 * @param {number|null} exitCode
 */
function parseLivePnpmOutput(stdout, stderr, exitCode) {
  const config = parseJsonTail(stdout);
  const effectiveConfigKeys = config ? Object.keys(config).sort() : [];
  const errors = [];
  const warnings = [];
  const seenErrors = new Set();
  const seenWarnings = new Set();

  const lines = `${stripAnsi(stderr)}\n${stripAnsi(stdout)}`.split(/\r?\n/);

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line || line.startsWith('{') || line.startsWith('}') || /^"[^"]+"\s*:/.test(line)) {
      continue;
    }

    const codeMatch = /\b(ERR_PNPM_[A-Z0-9_]+)\b/.exec(line);
    if (codeMatch) {
      const code = codeMatch[1];
      const nextLine = lines[i + 1] ? lines[i + 1].trim() : '';
      const message =
        nextLine && !/^(?:ERR_PNPM_|WARN\b|ERROR\b)/.test(nextLine) && !line.includes(':')
          ? `${line}: ${nextLine}`
          : line;
      const dedupeKey = `${code}|${message}`;
      if (!seenErrors.has(dedupeKey)) {
        seenErrors.add(dedupeKey);
        errors.push({
          severity: 'fail',
          code,
          keys: extractSettingKeysFromMessage(message),
          message,
        });
      }
      continue;
    }

    if (/^(?:WARN\b| WARN )/i.test(line) && /(?:setting|deprecated|unrecognized|unknown|unscoped|lockfile|override|npmrc|auth)/i.test(line)) {
      if (!seenWarnings.has(line)) {
        seenWarnings.add(line);
        warnings.push({
          severity: 'warn',
          code: 'PNPM_WARN',
          keys: extractSettingKeysFromMessage(line),
          message: line.replace(/^(?: )?WARN(?: )?\s*/i, '').trim(),
        });
      }
    }
  }

  if (exitCode !== 0 && errors.length === 0) {
    const fallback = firstDiagnosticLine(stderr) || firstDiagnosticLine(stdout) || `pnpm exited with code ${exitCode}`;
    errors.push({
      severity: 'fail',
      code: 'PNPM_CONFIG_ERROR',
      keys: extractSettingKeysFromMessage(fallback),
      message: fallback,
    });
  }

  return { errors, warnings, effectiveConfigKeys };
}

function diagnosticMatchesStatic(diag, finding) {
  const code = diag.code || '';
  const msg = (diag.message || '').toLowerCase();
  const diagCamelKeys = new Set((diag.keys || []).map((k) => toCamelCase(k)));
  const findingKey = finding.key ? String(finding.key) : '';
  const findingCamel = findingKey ? toCamelCase(findingKey) : '';

  if (code === 'ERR_PNPM_UNSCOPED_AUTH') {
    return finding.rule === RULES.PNPM13_UNSCOPED_NPMRC_AUTH;
  }
  if (code === 'ERR_PNPM_OVERRIDE_VERSION_REFERENCE') {
    return finding.rule === RULES.PNPM13_OVERRIDE_VERSION_REF;
  }
  if (code === 'ERR_PNPM_UNRECOGNIZED_WORKSPACE_SETTINGS') {
    if (
      finding.rule !== RULES.PNPM12_UNKNOWN_WORKSPACE_SETTING &&
      finding.rule !== RULES.PNPM13_DEPRECATED_WORKSPACE_SETTING
    ) {
      return false;
    }
    return diagCamelKeys.size === 0 || diagCamelKeys.has(findingCamel);
  }
  if (msg.includes('lockfile') && msg.includes('v9')) {
    return finding.rule === RULES.PNPM13_LOCKFILE_V9;
  }
  if (findingKey && (diagCamelKeys.has(findingCamel) || msg.includes(findingKey.toLowerCase()))) {
    return CONFIG_STATIC_RULES.has(finding.rule);
  }
  return false;
}

function diffStaticAndLive(staticFindings, live) {
  const configStatic = staticFindings.filter((f) => CONFIG_STATIC_RULES.has(f.rule));
  const matchedStaticIdx = new Set();
  const confirmed = [];
  const liveOnly = [];

  for (const diag of [...live.errors, ...live.warnings]) {
    let matched = false;
    for (let i = 0; i < configStatic.length; i += 1) {
      if (!diagnosticMatchesStatic(diag, configStatic[i])) continue;
      matched = true;
      if (!matchedStaticIdx.has(i)) {
        matchedStaticIdx.add(i);
        confirmed.push({
          rule: configStatic[i].rule,
          key: configStatic[i].key,
          file: configStatic[i].file,
          liveCode: diag.code,
          message: diag.message,
        });
      }
    }
    if (!matched) {
      liveOnly.push(diag);
    }
  }

  const staticOnly = configStatic
    .filter((_, i) => !matchedStaticIdx.has(i))
    .map((f) => ({
      rule: f.rule,
      key: f.key,
      file: f.file,
      severity: f.severity,
      short: f.short,
    }));

  return { confirmed, liveOnly, staticOnly };
}

/**
 * Run opt-in live binary differential config verification against `rootDir`.
 *
 * @param {Object} input
 * @param {string} input.rootDir
 * @param {string} input.spec value from `--verify-with`
 * @param {object[]} [input.staticFindings=[]]
 * @param {Function} [input.runner] optional process runner override for tests
 */
function verifyWithLivePnpm({ rootDir, spec, staticFindings = [], runner = defaultRunner }) {
  const parsedSpec = parseVerifySpec(spec);
  const resolved = resolvePnpmBinary(parsedSpec, rootDir, runner);

  if (!resolved.ok) {
    const reason = resolved.reason;
    return {
      requested: parsedSpec.raw,
      status: 'unavailable',
      available: false,
      binary: null,
      actualVersion: null,
      exitCode: null,
      reason,
      confirmed: [],
      liveOnly: [],
      staticOnly: [],
      effectiveConfigKeys: [],
      findings: [
        makeFinding({
          severity: 'warn',
          rule: RULES.LIVE_VERIFY_DIFF,
          file: '.',
          context: `verify-with ${parsedSpec.raw}`,
          message: `WARN: --verify-with ${parsedSpec.raw}: live pnpm binary unavailable (${reason}). Static scan results still apply.`,
          short: `verify-with ${parsedSpec.raw}: live pnpm binary unavailable (${reason})`,
          fix: `Install or activate pnpm ${parsedSpec.raw} locally, or pass a direct binary path to --verify-with`,
        }),
      ],
    };
  }

  const probe = runner(
    resolved.command,
    [...resolved.prefixArgs, 'config', 'list', '--json'],
    { cwd: rootDir, timeoutMs: DEFAULT_TIMEOUT_MS }
  );

  if (probe.error) {
    const reason = describeSpawnFailure(probe, resolved.binary);
    return {
      requested: parsedSpec.raw,
      status: 'unavailable',
      available: false,
      binary: resolved.binary,
      actualVersion: resolved.actualVersion,
      exitCode: null,
      reason,
      confirmed: [],
      liveOnly: [],
      staticOnly: [],
      effectiveConfigKeys: [],
      findings: [
        makeFinding({
          severity: 'warn',
          rule: RULES.LIVE_VERIFY_DIFF,
          file: '.',
          context: `verify-with ${resolved.actualVersion}`,
          message: `WARN: --verify-with ${parsedSpec.raw}: live config probe failed to execute (${reason}).`,
          short: `verify-with ${parsedSpec.raw}: live config probe failed (${reason})`,
        }),
      ],
    };
  }

  const parsed = parseLivePnpmOutput(probe.stdout, probe.stderr, probe.status);
  const diff = diffStaticAndLive(staticFindings, parsed);
  const hasLiveError = diff.liveOnly.some((d) => d.severity === 'fail');
  const status = hasLiveError
    ? 'error'
    : diff.liveOnly.length > 0 || diff.staticOnly.length > 0
      ? 'diff'
      : 'matched';

  const findings = diff.liveOnly.map((diag) => {
    const sev = diag.severity === 'fail' ? 'fail' : 'warn';
    const tag = sev.toUpperCase();
    return makeFinding({
      severity: sev,
      rule: RULES.LIVE_VERIFY_DIFF,
      file: 'pnpm-workspace.yaml',
      key: diag.keys[0] || diag.code,
      context: `pnpm@${resolved.actualVersion} config list`,
      message: `${tag}: live pnpm@${resolved.actualVersion} reported ${diag.code} not predicted by static scan: ${diag.message}`,
      short: `pnpm@${resolved.actualVersion} live check (${diag.code}): ${diag.message}`,
      fix: 'Inspect workspace config against the live pnpm binary output',
    });
  });

  return {
    requested: parsedSpec.raw,
    status,
    available: true,
    binary: resolved.binary,
    actualVersion: resolved.actualVersion,
    exitCode: probe.status,
    reason: null,
    confirmed: diff.confirmed,
    liveOnly: diff.liveOnly,
    staticOnly: diff.staticOnly,
    effectiveConfigKeys: parsed.effectiveConfigKeys,
    findings,
  };
}

module.exports = {
  verifyWithLivePnpm,
  parseVerifySpec,
  versionMatchesSpec,
  parseLivePnpmOutput,
  diffStaticAndLive,
  CONFIG_STATIC_RULES,
};
