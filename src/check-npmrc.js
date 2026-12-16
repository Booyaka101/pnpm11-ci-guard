'use strict';

const { readTextFile } = require('./walk.js');
const { RULES, makeFinding, unreadableFileFinding, relPath } = require('./findings.js');
const { isPnpm13Pin } = require('./pnpm-settings.js');

const DOCS_V13 = 'https://github.com/pnpm/pnpm/releases/tag/v13.0.0-alpha.0';
const DEFAULT_REGISTRY_NERF_DART = '//registry.npmjs.org/';

// Exact auth setting keys that pnpm 13 rejects when not scoped to a registry URL
// (ERR_PNPM_UNSCOPED_AUTH).
const UNSCOPED_AUTH_KEYS = [
  '_authToken',
  '_auth',
  'username',
  '_password',
  'tokenHelper',
  'cert',
  'key',
];

const UNSCOPED_AUTH_KEY_SET = new Set(UNSCOPED_AUTH_KEYS);

/**
 * Derive a registry-scoped auth key suggestion (e.g. `//npm.pkg.github.com/:_authToken`)
 * from an optional `registry=` URL, defaulting to `//registry.npmjs.org/:<key>`.
 *
 * Strips any credentials, query string, or fragment so secrets in a registry URL never leak.
 *
 * @param {string} key
 * @param {string|null|undefined} [registryUrl]
 * @returns {string}
 */
function scopedKeySuggestion(key, registryUrl) {
  const nerfDart = registryToNerfDart(registryUrl);
  return `${nerfDart}:${key}`;
}

function registryToNerfDart(registryUrl) {
  if (typeof registryUrl !== 'string') return DEFAULT_REGISTRY_NERF_DART;
  const cleaned = unquote(registryUrl.trim()).trim();
  if (!cleaned) return DEFAULT_REGISTRY_NERF_DART;

  const candidate = cleaned.startsWith('//') ? `https:${cleaned}` : cleaned;
  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    return DEFAULT_REGISTRY_NERF_DART;
  }

  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.host) {
    return DEFAULT_REGISTRY_NERF_DART;
  }

  const pathname = parsed.pathname.endsWith('/') ? parsed.pathname : `${parsed.pathname}/`;
  return `//${parsed.host}${pathname}`;
}

function unquote(value) {
  const quoted = /^(["'])(.*)\1$/.exec(value);
  return quoted ? quoted[2] : value;
}

function parseRegistryValue(raw) {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const quote = trimmed[0];
  if (quote === '"' || quote === "'") {
    const closeIdx = trimmed.indexOf(quote, 1);
    if (closeIdx !== -1) {
      return trimmed.slice(1, closeIdx).trim();
    }
  }
  // Strip inline INI comments following whitespace on unquoted values.
  return trimmed.replace(/\s+[#;].*$/, '').trim();
}

/**
 * Detect unscoped auth settings in `.npmrc` and `auth.ini` files.
 *
 * pnpm 12 warns and falls back to the registry declared in the same file (or npmjs);
 * pnpm 13 fails with `ERR_PNPM_UNSCOPED_AUTH`. Auth values are never read into findings
 * so secrets cannot leak into CI logs or reports.
 *
 * @param {Object} input
 * @param {string} input.rootDir
 * @param {string[]} [input.npmrcFiles=[]] absolute paths to `.npmrc` / `auth.ini` files
 * @param {{source: string, spec: string|null}|null} [input.pnpmPin=null]
 * @returns {{findings: object[]}}
 */
function checkNpmrc({ rootDir, npmrcFiles = [], pnpmPin = null }) {
  const findings = [];
  const isFail = isPnpm13Pin(pnpmPin);
  const severity = isFail ? 'fail' : 'warn';
  const rule = RULES.PNPM13_UNSCOPED_NPMRC_AUTH || 'pnpm13-unscoped-npmrc-auth';

  for (const abs of npmrcFiles) {
    const file = relPath(rootDir, abs);
    const source = readTextFile(abs);

    if (source === null) {
      findings.push(unreadableFileFinding(file));
      continue;
    }

    const lines = source.split(/\r?\n/);
    let fileRegistry = null;
    const hits = [];

    for (let i = 0; i < lines.length; i += 1) {
      const trimmed = lines[i].trim();
      if (trimmed === '' || trimmed.startsWith('#') || trimmed.startsWith(';')) continue;

      const eqIdx = trimmed.indexOf('=');
      if (eqIdx === -1) continue;

      const key = trimmed.slice(0, eqIdx).trim();
      const rawValue = trimmed.slice(eqIdx + 1).trim();
      if (!key || !rawValue) continue;

      if (key === 'registry') {
        const reg = parseRegistryValue(rawValue);
        if (reg) fileRegistry = reg;
        continue;
      }

      if (UNSCOPED_AUTH_KEY_SET.has(key)) {
        hits.push({ key, line: i + 1 });
      }
    }

    for (const hit of hits) {
      const where = `${file}:${hit.line}`;
      const suggested = scopedKeySuggestion(hit.key, fileRegistry);
      const message = isFail
        ? `FAIL: ${where}: unscoped auth setting '${hit.key}' fails in pnpm 13 with ERR_PNPM_UNSCOPED_AUTH — scope it to a registry URL such as '${suggested}'.`
        : `WARN: ${where}: unscoped auth setting '${hit.key}' is deprecated in pnpm 12 and fails in pnpm 13 with ERR_PNPM_UNSCOPED_AUTH — scope it to a registry URL such as '${suggested}'.`;
      const short = isFail
        ? `${where}: unscoped '${hit.key}' fails in pnpm 13 (ERR_PNPM_UNSCOPED_AUTH; use '${suggested}')`
        : `${where}: unscoped '${hit.key}' warns in pnpm 12 and fails in pnpm 13 (use '${suggested}')`;

      findings.push(
        makeFinding({
          severity,
          rule,
          file,
          line: hit.line,
          key: hit.key,
          context: 'npmrc auth setting',
          message,
          short,
          fix: `Scope '${hit.key}' to a registry URL, e.g. '${suggested}'`,
          docs: DOCS_V13,
        })
      );
    }
  }

  return { findings };
}

module.exports = {
  checkNpmrc,
  UNSCOPED_AUTH_KEYS,
  scopedKeySuggestion,
};
