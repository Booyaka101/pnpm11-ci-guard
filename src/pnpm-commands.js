'use strict';

/**
 * Shared shell-ish parsing for "how is pnpm actually being invoked here".
 *
 * Used by both the Dockerfile checker (RUN lines) and the workflow checker
 * (step `run:` blocks) so a `pnpm rebuild` is recognised identically in each.
 */

const { RULES, makeFinding } = require('./findings.js');

const DOCS_V12 = 'https://pnpm.io/blog/whats-different-in-pnpm-12';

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
 * Shared builder for pnpm 12 install-flag FAIL findings used by Dockerfile and workflow checkers.
 */
function v12InstallFlagFinding({ file, line, context, rule, key, describe }) {
  const where = line == null ? file : `${file}:${line}`;
  const { message, short, fix } = describe(where);
  return makeFinding({
    severity: 'fail',
    rule,
    file,
    line,
    context,
    key,
    message,
    short,
    fix,
    docs: DOCS_V12,
  });
}

/**
 * The finding for the above, shared by the Dockerfile and workflow checkers because the
 * command and the advice are identical in both; only the location differs.
 *
 * @param {{file: string, line: number|null, context: string}} site
 */
function resolutionOnlyFinding({ file, line, context }) {
  return v12InstallFlagFinding({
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

  return v12InstallFlagFinding({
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

module.exports = {
  SHADOWABLE_BUILTINS,
  splitSegments,
  parsePnpmInvocation,
  findPnpmInvocations,
  isInstall,
  isUnsupportedGlobalInstall,
  usesRemovedResolutionOnly,
  resolutionOnlyFinding,
  usesExplicitFrozenLockfileValue,
  frozenLockfileFinding,
  shadowedBuiltinCall,
};
