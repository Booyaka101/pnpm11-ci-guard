'use strict';

/**
 * Shared shell-ish parsing for "how is pnpm actually being invoked here".
 *
 * Used by the Dockerfile checker (RUN lines), workflow/action checker (step `run:`
 * blocks), and package.json checker (`scripts`) so pnpm invocations and CLI flags
 * are recognised identically in each.
 */

const { RULES, makeFinding } = require('./findings.js');
const { isPnpm13OrHigherSpec, isPnpm13Pin } = require('./pnpm-settings.js');

const DOCS_V12 = 'https://pnpm.io/blog/whats-different-in-pnpm-12';
const DOCS_V13 = 'https://github.com/pnpm/pnpm/releases/tag/v13.0.0-alpha.0';

/**
 * pnpm v11 built-in commands that a same-named package.json script now shadows.
 *
 * pnpm migration guide, verbatim: "If your `package.json` defines a script named
 * `clean`, `setup`, `deploy`, or `rebuild`, `pnpm <name>` now runs the script
 * instead of the built-in command. Use `pnpm pm <name>` to force the built-in."
 */
const SHADOWABLE_BUILTINS = ['clean', 'setup', 'deploy', 'rebuild'];

/** Flags that consume the following token, so it is not the subcommand. */
const VALUE_FLAGS = new Set([
  '--filter',
  '--filter-prod',
  '-F',
  '--dir',
  '-C',
  '--workspace-concurrency',
  '--reporter',
  '--config',
  '--store-dir',
  '--virtual-store-dir',
  '--package-import-method',
  '--use-node-version',
  '--registry',
]);

/** Split a shell command into independently-executed segments. */
function splitSegments(command) {
  return String(command)
    .replace(/\\\r?\n/g, ' ')
    .split(/&&|\|\||[;\n|]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function stripQuotes(token) {
  if (typeof token !== 'string' || token.length < 2) return token;
  const first = token[0];
  const last = token[token.length - 1];
  return (first === '"' || first === "'") && last === first ? token.slice(1, -1) : token;
}

function normalizeBooleanLiteral(token) {
  if (typeof token !== 'string') return null;
  const lower = stripQuotes(token).toLowerCase();
  return lower === 'true' || lower === 'false' ? lower : null;
}

/**
 * Parse one shell segment into a pnpm invocation, or null when pnpm is not the
 * program being run. Recognises `pnpm`, `pnpm.cjs`, `/usr/local/bin/pnpm`,
 * `corepack pnpm` and a leading `RUN --mount=...` style prefix.
 *
 * @param {string} segment
 * @returns {{subcommand: string|null, args: string[], flags: string[]}|null}
 */
function parsePnpmInvocation(segment) {
  const tokens = String(segment).trim().split(/\s+/).filter(Boolean);
  let i = 0;

  // Skip Docker RUN-level flags such as --mount=type=cache,...
  while (i < tokens.length && tokens[i].startsWith('--mount')) i += 1;
  // Skip leading inline env assignments and an optional `env` prefix (e.g. `CI=true pnpm ...`).
  while (i < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[i])) i += 1;
  if (tokens[i] === 'env') {
    i += 1;
    while (i < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[i])) i += 1;
  }
  // Skip `corepack` / `npx` style prefixes.
  if (tokens[i] === 'corepack') i += 1;

  const program = tokens[i];
  if (!program) return null;
  const base = program.split(/[\\/]/).pop();
  if (base !== 'pnpm' && base !== 'pnpm.cjs' && base !== 'pnpm.exe') return null;
  i += 1;

  const flags = [];
  const args = [];
  let subcommand = null;

  for (; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token.startsWith('#')) break;
    if (token === '--') {
      args.push(...tokens.slice(i + 1));
      break;
    }
    if (token.startsWith('-')) {
      flags.push(token);
      const name = token.split('=')[0];
      if (!token.includes('=')) {
        if (VALUE_FLAGS.has(name)) {
          i += 1;
        } else if (name === '--frozen-lockfile' && normalizeBooleanLiteral(tokens[i + 1])) {
          // Consume an explicit true/false literal right after --frozen-lockfile so
          // `pnpm --frozen-lockfile false install` still locates `install` and
          // `pnpm install --frozen-lockfile false` does not treat `false` as a package arg.
          flags[flags.length - 1] = `${token} ${tokens[i + 1]}`;
          i += 1;
        }
      }
      continue;
    }
    if (subcommand === null) {
      subcommand = token;
      continue;
    }
    args.push(token);
  }

  return { subcommand, args, flags };
}

/**
 * Every pnpm invocation inside a shell command, with the segment it came from.
 *
 * @param {string} command
 * @returns {{subcommand: string|null, args: string[], flags: string[], segment: string}[]}
 */
function findPnpmInvocations(command) {
  const found = [];
  for (const segment of splitSegments(command)) {
    const parsed = parsePnpmInvocation(segment);
    if (parsed) found.push({ ...parsed, segment });
  }
  return found;
}

/** Does this invocation install dependencies (`pnpm install` / `pnpm i`)? */
function isInstall(invocation) {
  return invocation.subcommand === 'install' || invocation.subcommand === 'i';
}

/**
 * `pnpm install -g` with NO package argument.
 *
 * pnpm migration guide, verbatim: "`pnpm install -g` (with no arguments) is no
 * longer supported. Use `pnpm add -g <pkg>` instead."
 */
function isUnsupportedGlobalInstall(invocation) {
  if (!isInstall(invocation)) return false;
  const isGlobal = invocation.flags.some((f) => f === '-g' || f === '--global');
  return isGlobal && invocation.args.length === 0;
}

/**
 * DETECTION 8 — `pnpm install --resolution-only`. pnpm 12 dropped the flag, and its
 * argument parser rejects the command outright rather than ignoring it.
 */
function usesRemovedResolutionOnly(invocation) {
  return isInstall(invocation) && invocation.flags.includes('--resolution-only');
}

/**
 * Shared builder for pnpm 12/13 command & flag findings across Dockerfiles, workflows, and scripts.
 */
function commandFinding({ severity = 'fail', rule, file, line, context, key, docs = DOCS_V12, describe }) {
  const where = line == null ? file : `${file}:${line}`;
  const { message, short, fix } = describe(where, severity);
  return makeFinding({ severity, rule, file, line, context, key, message, short, fix, docs });
}

/**
 * The finding for the above, shared by the Dockerfile, workflow, and script checkers.
 *
 * @param {{file: string, line: number|null, context: string}} site
 */
function resolutionOnlyFinding({ file, line, context }) {
  return commandFinding({
    file,
    line,
    context,
    rule: RULES.PNPM12_RESOLUTION_ONLY,
    key: '--resolution-only',
    describe: (where) => ({
      message:
        `FAIL: ${where}: \`pnpm install --resolution-only\` (${context}) stops the build on ` +
        `pnpm 12 with "error: unexpected argument '--resolution-only' found". Run ` +
        '`pnpm peers check` instead: it reads the peer dependency issues out of the lockfile, ' +
        'so it needs neither a re-resolution nor an install.',
      short: `${where}: \`pnpm install --resolution-only\` is removed in pnpm 12 (use \`pnpm peers check\`)`,
      fix: 'Replace with `pnpm peers check`',
    }),
  });
}

/**
 * DETECTION 11 — `pnpm install --frozen-lockfile false|true` or `--frozen-lockfile=false|true`.
 * pnpm 12 rejects space-separated boolean values on `--frozen-lockfile` (`pnpm/pnpm#14741`),
 * and pnpm 12.0-12.3 also rejected the `=` form. Recommend `--no-frozen-lockfile` or bare
 * `--frozen-lockfile`.
 *
 * @param {{subcommand: string|null, args: string[], flags: string[]}} invocation
 * @returns {{raw: string, value: 'true'|'false'}|null}
 */
function usesExplicitFrozenLockfileValue(invocation) {
  if (!isInstall(invocation)) return null;
  for (const flag of invocation.flags) {
    if (flag.startsWith('--frozen-lockfile=')) {
      const value = normalizeBooleanLiteral(flag.slice('--frozen-lockfile='.length));
      if (value) return { raw: flag, value };
      continue;
    }
    if (flag.startsWith('--frozen-lockfile ')) {
      const value = normalizeBooleanLiteral(flag.slice('--frozen-lockfile '.length));
      if (value) return { raw: flag, value };
    }
  }
  return null;
}

/**
 * Build the FAIL finding for an explicit boolean value passed to `--frozen-lockfile`.
 *
 * @param {{file: string, line: number|null, context: string, value: string, raw?: string}} site
 */
function frozenLockfileFinding({ file, line, context, value, raw }) {
  const normalized = normalizeBooleanLiteral(value) || String(value).toLowerCase();
  const used = raw || `--frozen-lockfile ${normalized}`;
  const replacement =
    normalized === 'false' ? 'pnpm install --no-frozen-lockfile' : 'pnpm install --frozen-lockfile';
  const detail = used.includes('=')
    ? `passes an explicit boolean value that pnpm 12.0-12.3 rejects and pnpm 12 docs replace. Use \`${replacement}\` instead.`
    : `stops the build on pnpm 12 because boolean flags no longer accept separate value arguments. Use \`${replacement}\` instead.`;

  return commandFinding({
    file,
    line,
    context,
    rule: RULES.PNPM12_FROZEN_LOCKFILE_VALUE,
    key: '--frozen-lockfile',
    describe: (where) => ({
      message: `FAIL: ${where}: \`pnpm install ${used}\` (${context}) ${detail}`,
      short: `${where}: \`pnpm install ${used}\` passes an explicit boolean value (use \`${replacement}\`)`,
      fix: `Replace with \`${replacement}\``,
    }),
  });
}

/**
 * A bare `pnpm <name>` where <name> is a shadowable built-in. `pnpm run <name>`
 * is unambiguous and always meant the script, so it is never flagged.
 */
function shadowedBuiltinCall(invocation) {
  if (!invocation.subcommand) return null;
  if (!SHADOWABLE_BUILTINS.includes(invocation.subcommand)) return null;
  return invocation.subcommand;
}

const UNINSTALL_SUBCOMMANDS = new Set(['uninstall', 'un', 'remove', 'rm']);
const EXE_REF_RE = /(?:^|[\s"'`=:(,/])(@pnpm\/exe(?:@([^\s"'`,;)|&/]+))?)(?=$|[\s"'`,;)|&/])/i;

function isUninstallSegment(segment) {
  const tokens = String(segment).trim().split(/\s+/).filter(Boolean);
  let i = 0;
  while (i < tokens.length && tokens[i].startsWith('--mount')) i += 1;
  while (i < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[i])) i += 1;
  if (tokens[i] === 'env') {
    i += 1;
    while (i < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[i])) i += 1;
  }
  const program = tokens[i] ? tokens[i].split(/[\\/]/).pop().toLowerCase() : '';
  if (!['npm', 'npm.cmd', 'pnpm', 'pnpm.cjs', 'pnpm.exe', 'yarn', 'bun'].includes(program)) {
    return false;
  }
  for (let j = i + 1; j < tokens.length; j += 1) {
    if (tokens[j] === '--') return false;
    if (tokens[j].startsWith('-')) continue;
    return UNINSTALL_SUBCOMMANDS.has(tokens[j].toLowerCase());
  }
  return false;
}

/** Match a discontinued `@pnpm/exe` reference in a string (returning `{ ref, spec }` or null). */
function matchDiscontinuedExe(text) {
  if (typeof text !== 'string') return null;
  const m = EXE_REF_RE.exec(text);
  if (!m) return null;
  return { ref: m[1], spec: m[2] ? stripQuotes(m[2]) : '' };
}

/**
 * Find `@pnpm/exe` installs/invocations in a shell command, skipping uninstall/remove cleanup commands.
 *
 * @param {string} command
 * @returns {{segment: string, ref: string, spec: string}[]}
 */
function findDiscontinuedExeInCommand(command) {
  const found = [];
  for (const segment of splitSegments(command)) {
    if (segment.startsWith('#') || isUninstallSegment(segment)) continue;
    const codePart = segment.replace(/\s+#.*$/, '');
    const hit = matchDiscontinuedExe(codePart);
    if (hit) found.push({ segment, ...hit });
  }
  return found;
}

/**
 * Shared FAIL/WARN finding for discontinued `@pnpm/exe` references (dropped in pnpm 13).
 */
function discontinuedExeFinding({ file, line, context, key = '@pnpm/exe', ref = '@pnpm/exe', spec = '', pnpmPin = null }) {
  const isV13 = isPnpm13OrHigherSpec(spec) || isPnpm13Pin(pnpmPin);
  const detail = isV13
    ? 'is discontinued in pnpm 13 — pnpm is no longer published as @pnpm/exe. Install the `pnpm` package instead (it is the same standalone native executable; run `npm uninstall -g @pnpm/exe` before `npm install -g pnpm`).'
    : 'is discontinued starting in pnpm 13 — pnpm is no longer published as @pnpm/exe. Migrate to the `pnpm` package before upgrading to pnpm 13.';
  return commandFinding({
    severity: isV13 ? 'fail' : 'warn',
    rule: RULES.PNPM13_DISCONTINUED_EXE,
    file,
    line,
    context,
    key,
    docs: DOCS_V13,
    describe: (where, severity) => ({
      message: `${severity.toUpperCase()}: ${where}: ${ref} (${context}) ${detail}`,
      short: `${where}: ${ref} in ${context} is discontinued in pnpm 13 (${isV13 ? 'use `pnpm` instead' : 'migrate to `pnpm`'})`,
      fix: 'Replace `@pnpm/exe` with `pnpm` (run `npm uninstall -g @pnpm/exe` before `npm install -g pnpm`)',
    }),
  });
}

/**
 * pnpm 13 removed `pnpm env` (fails with ERR_PNPM_ENV_REMOVED).
 *
 * @param {{subcommand: string|null, args: string[], flags: string[]}} invocation
 */
function usesRemovedV13EnvCommand(invocation) {
  return Boolean(invocation && invocation.subcommand === 'env');
}

/**
 * Shared FAIL/WARN finding for removed `pnpm env` command (dropped in pnpm 13).
 *
 * @param {{file: string, line: number|null, context: string, pnpmPin?: {source: string, spec: string|null}|null}} site
 */
function removedEnvCommandFinding({ file, line, context, pnpmPin = null }) {
  const isV13 = isPnpm13Pin(pnpmPin);
  const detail = isV13
    ? 'is removed in pnpm 13 and fails with ERR_PNPM_ENV_REMOVED. Use `pnpm runtime set node <version> -g` to install Node.js, `pnpm runtime unset node -g` to remove every installed version, and `pnpm view node versions` to list its versions.'
    : 'is removed in pnpm 13 (fails with ERR_PNPM_ENV_REMOVED). Migrate to `pnpm runtime set node <version> -g`, `pnpm runtime unset node -g`, or `pnpm view node versions` before upgrading to pnpm 13.';
  return commandFinding({
    severity: isV13 ? 'fail' : 'warn',
    rule: RULES.PNPM13_REMOVED_ENV_COMMAND || 'pnpm13-removed-env-command',
    file,
    line,
    context,
    key: 'pnpm env',
    docs: DOCS_V13,
    describe: (where, severity) => ({
      message: `${severity.toUpperCase()}: ${where}: \`pnpm env\` (${context}) ${detail}`,
      short: `${where}: \`pnpm env\` in ${context} is removed in pnpm 13 (use \`pnpm runtime set node <version> -g\`)`,
      fix: 'Replace `pnpm env` with `pnpm runtime set node <version> -g`, `pnpm runtime unset node -g`, or `pnpm view node versions`',
    }),
  });
}

const REMOVED_V13_CLI_FLAGS = [
  {
    canonical: '--node-experimental-package-map',
    variants: new Set(['--node-experimental-package-map', '--no-node-experimental-package-map']),
    setting: 'nodePackageMap.mode',
  },
  {
    canonical: '--side-effects-cache-readonly',
    variants: new Set(['--side-effects-cache-readonly', '--no-side-effects-cache-readonly']),
    setting: 'sideEffectsCache.write: false',
  },
];

/**
 * Find pnpm 13 removed CLI flags (`--node-experimental-package-map`, `--side-effects-cache-readonly`)
 * on a parsed pnpm invocation (arguments after `--` are never in `invocation.flags`).
 *
 * @param {{subcommand: string|null, args: string[], flags: string[]}} invocation
 * @returns {{raw: string, canonical: string, setting: string}[]}
 */
function findRemovedV13CliFlags(invocation) {
  if (!invocation || !Array.isArray(invocation.flags)) return [];
  const hits = [];
  const seen = new Set();

  for (const flag of invocation.flags) {
    const name = flag.split('=')[0];
    for (const entry of REMOVED_V13_CLI_FLAGS) {
      if (!entry.variants.has(name) || seen.has(entry.canonical)) continue;
      seen.add(entry.canonical);
      hits.push({ raw: flag, canonical: entry.canonical, setting: entry.setting });
    }
  }

  return hits;
}

/**
 * Shared FAIL/WARN finding for a CLI flag removed in pnpm 13.
 *
 * @param {{file: string, line: number|null, context: string, raw?: string, canonical: string, setting: string, pnpmPin?: {source: string, spec: string|null}|null}} site
 */
function removedV13CliFlagFinding({
  file,
  line,
  context,
  raw,
  canonical,
  setting,
  pnpmPin = null,
}) {
  const isV13 = isPnpm13Pin(pnpmPin);
  const used = raw || canonical;
  const detail = isV13
    ? `is removed in pnpm 13. Configure \`${setting}\` in \`pnpm-workspace.yaml\` instead.`
    : `is removed in pnpm 13. Migrate to \`${setting}\` in \`pnpm-workspace.yaml\` before upgrading to pnpm 13.`;
  return commandFinding({
    severity: isV13 ? 'fail' : 'warn',
    rule: RULES.PNPM13_REMOVED_CLI_FLAG || 'pnpm13-removed-cli-flag',
    file,
    line,
    context,
    key: canonical,
    docs: DOCS_V13,
    describe: (where, severity) => ({
      message: `${severity.toUpperCase()}: ${where}: \`${used}\` (${context}) ${detail}`,
      short: `${where}: \`${used}\` in ${context} is removed in pnpm 13 (use \`${setting}\` in pnpm-workspace.yaml)`,
      fix: `Remove \`${used}\` and configure \`${setting}\` in \`pnpm-workspace.yaml\``,
    }),
  });
}

/**
 * Run all pnpm 12/13 CLI command & flag checks for a single parsed pnpm invocation.
 * Shared by Dockerfile (`RUN`), workflow/action (`run:`), and `package.json#scripts` checkers.
 *
 * @param {{subcommand: string|null, args: string[], flags: string[]}} invocation
 * @param {{file: string, line: number|null, context: string, pnpmPin?: {source: string, spec: string|null}|null}} site
 * @returns {object[]}
 */
function checkPnpmInvocationFlags(invocation, { file, line, context, pnpmPin = null }) {
  if (!invocation) return [];
  const findings = [];

  if (usesRemovedResolutionOnly(invocation)) {
    findings.push(resolutionOnlyFinding({ file, line, context }));
  }

  const frozenValue = usesExplicitFrozenLockfileValue(invocation);
  if (frozenValue) {
    findings.push(frozenLockfileFinding({ file, line, context, ...frozenValue }));
  }

  if (usesRemovedV13EnvCommand(invocation)) {
    findings.push(removedEnvCommandFinding({ file, line, context, pnpmPin }));
  }

  for (const flagHit of findRemovedV13CliFlags(invocation)) {
    findings.push(removedV13CliFlagFinding({ file, line, context, ...flagHit, pnpmPin }));
  }

  return findings;
}

module.exports = {
  SHADOWABLE_BUILTINS,
  REMOVED_V13_CLI_FLAGS,
  splitSegments,
  parsePnpmInvocation,
  findPnpmInvocations,
  isInstall,
  isUnsupportedGlobalInstall,
  usesRemovedResolutionOnly,
  resolutionOnlyFinding,
  usesExplicitFrozenLockfileValue,
  frozenLockfileFinding,
  usesRemovedV13EnvCommand,
  removedEnvCommandFinding,
  findRemovedV13CliFlags,
  removedV13CliFlagFinding,
  checkPnpmInvocationFlags,
  shadowedBuiltinCall,
  isUninstallSegment,
  matchDiscontinuedExe,
  findDiscontinuedExeInCommand,
  discontinuedExeFinding,
};
