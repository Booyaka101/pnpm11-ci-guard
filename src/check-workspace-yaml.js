'use strict';

const yaml = require('js-yaml');
const { readTextFile } = require('./walk.js');
const {
  RULES,
  makeFinding,
  unreadableFileFinding,
  invalidYamlFinding,
  relPath,
} = require('./findings.js');
const {
  SNAPSHOT_DATE,
  SNAPSHOT_PNPM_VERSION,
  SCHEMA_KEY,
  NEAR_MISS_DISTANCE,
  toCamelCase,
  isKnownSetting,
  isRefusedSetting,
  closestKnownSetting,
  getDeprecatedV13Setting,
  getRemovedV13OnlySetting,
  isPnpm13Pin,
} = require('./pnpm-settings.js');

const DOCS_V12 = 'https://pnpm.io/blog/releases/12.0';
const DOCS_V12_28 = 'https://pnpm.io/blog/releases/12.28.0';
const DOCS_V13 = 'https://github.com/pnpm/pnpm/releases/tag/v13.0.0-alpha.0';

/**
 * DETECTION 9 — a top-level key in pnpm-workspace.yaml that pnpm does not recognise,
 * plus pnpm 12.28+ deprecations removed in pnpm 13 (ERR_PNPM_UNRECOGNIZED_WORKSPACE_SETTINGS).
 *
 * pnpm 11 ignores unknown keys without a word, so a misspelled `minimumReleaseAge` reads
 * as a policy that is in force while it has never applied. pnpm 12 reports it, and the
 * severity follows pnpm's own split: a project that pins pnpm gets
 * ERR_PNPM_UNRECOGNIZED_WORKSPACE_SETTINGS and a stopped command, everyone else gets a
 * warning and the command goes ahead.
 *
 * A key that is nowhere near a known setting stays a warning even under a pin, because
 * the settings list here is a snapshot and a future pnpm will add names it does not have.
 *
 * @param {Object} input
 * @param {string} input.rootDir
 * @param {string|null} input.workspaceYaml absolute path, or null when there is none
 * @param {{source: string, spec: string|null}|null} input.pnpmPin
 * @returns {{findings: object[], hasProjectLocalVirtualStore: boolean}}
 */
function checkWorkspaceYamlSource({ file, source, pnpmPin = null }) {
  if (source === null) {
    return { findings: [unreadableFileFinding(file)], hasProjectLocalVirtualStore: false };
  }

  let doc;
  try {
    doc = yaml.load(source);
  } catch (err) {
    return { findings: [invalidYamlFinding(file, err)], hasProjectLocalVirtualStore: false };
  }

  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    return { findings: [], hasProjectLocalVirtualStore: false };
  }

  const lines = source.split(/\r?\n/);
  const findings = [];
  const v13Pin = isPnpm13Pin(pnpmPin);
  const hasProjectLocalVirtualStore = detectsProjectLocalVirtualStore(doc);

  for (const [key, value] of Object.entries(doc)) {
    if (key === SCHEMA_KEY) continue;
    // pnpm skips a key with no value, so `someSetting:` on its own never errors.
    if (value === null || value === undefined) continue;

    // Check deprecated v13 keys before unknown-setting fallback so keys stay in
    // KNOWN_SETTINGS for pnpm 12 pins without ever double-firing as unknown.
    const deprecated = getDeprecatedV13Setting(key);
    if (deprecated) {
      findings.push(
        deprecatedSettingFinding({
          file,
          lines,
          key,
          value,
          camelKey: deprecated.key,
          guidance: deprecated.guidance,
          pnpmPin,
          removedInV13Only: false,
        })
      );
      continue;
    }

    if (v13Pin) {
      const removed = getRemovedV13OnlySetting(key);
      if (removed) {
        findings.push(
          deprecatedSettingFinding({
            file,
            lines,
            key,
            value,
            camelKey: removed.key,
            guidance: removed.guidance,
            pnpmPin,
            removedInV13Only: true,
          })
        );
        continue;
      }
    }

    if (isKnownSetting(key)) {
      findings.push(...checkKnownSettingValue({ file, lines, key, value, pnpmPin }));
      continue;
    }
    if (isRefusedSetting(key)) continue;

    findings.push(unknownSettingFinding({ file, lines, key, pnpmPin }));
  }

  return { findings, hasProjectLocalVirtualStore };
}

function checkWorkspaceYaml({ rootDir, workspaceYaml, pnpmPin }) {
  if (!workspaceYaml) return { findings: [], hasProjectLocalVirtualStore: false };

  const file = relPath(rootDir, workspaceYaml);
  const source = readTextFile(workspaceYaml);
  return checkWorkspaceYamlSource({ file, source, pnpmPin });
}

/**
 * True when pnpm-workspace.yaml explicitly opts into a project-local or non-symlinked
 * node_modules layout that survives multi-stage Docker COPY in pnpm 13.
 * Deprecated/removed `enableGlobalVirtualStore: false` is intentionally NOT exempted.
 */
function detectsProjectLocalVirtualStore(doc) {
  for (const [key, value] of Object.entries(doc)) {
    const camel = toCamelCase(key);
    if (camel === 'virtualStoreType' && typeof value === 'string') {
      if (value.trim().toLowerCase() === 'project') return true;
    } else if (camel === 'nodeLinker') {
      const linker =
        typeof value === 'string'
          ? value
          : isPlainObject(value) && typeof value.type === 'string'
            ? value.type
            : '';
      if (linker.trim().toLowerCase() === 'hoisted') return true;
    } else if (camel === 'symlink' && value === false) {
      return true;
    }
  }
  return false;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function checkKnownSettingValue({ file, lines, key, value, pnpmPin }) {
  if (!isPlainObject(value)) return [];
  const camel = toCamelCase(key);
  if (camel === 'lockfile') return checkLockfileV9({ file, lines, key, value, pnpmPin });
  if (camel === 'overrides') return checkOverrideVersionRefs({ file, lines, key, value, pnpmPin });
  return [];
}

function checkLockfileV9({ file, lines, key, value, pnpmPin }) {
  for (const [subKey, rawFormat] of Object.entries(value)) {
    if (toCamelCase(subKey) !== 'format') continue;
    if (rawFormat === null || rawFormat === undefined || typeof rawFormat === 'object') continue;
    const formatted = String(rawFormat).trim();
    if (formatted.toLowerCase() !== 'v9') continue;

    const line = locateNestedYamlKey(lines, [key, subKey]);
    return [
      v13PinFinding({
        rule: RULES.PNPM13_LOCKFILE_V9 || 'pnpm13-lockfile-v9',
        file,
        line,
        key: `${key}.${subKey}`,
        context: 'lockfile.format',
        pnpmPin,
        summary: `'lockfile.format: ${formatted}' fails in pnpm 13 — remove 'lockfile.format' or set it to 'v13'.`,
        failSuffix: (pinText) =>
          pinText
            ? `package.json pins pnpm through ${pinText}, so pnpm 13 rejects lockfile.format: v9.`
            : 'pnpm 13 rejects lockfile.format: v9.',
        warnSuffix: (pinText) =>
          'Remove it or switch to lockfile.format: v13 before upgrading to pnpm 13' +
          (pinText ? ` (currently pinned via ${pinText}).` : '.'),
        shortText: `'lockfile.format: ${formatted}' fails in pnpm 13 (remove it or use 'v13')`,
        fix: "Remove 'lockfile.format' or set it to 'v13'",
      }),
    ];
  }
  return [];
}

function checkOverrideVersionRefs({ file, lines, key, value, pnpmPin }) {
  const structured = isPlainObject(value.rules);
  const entries = structured ? Object.entries(value.rules) : Object.entries(value);
  const pathPrefix = structured ? [key, 'rules'] : [key];
  const keyPrefix = pathPrefix.join('.');
  const findings = [];

  for (const [selector, rawValue] of entries) {
    if (typeof rawValue !== 'string') continue;
    const trimmed = rawValue.trim();
    if (!trimmed.startsWith('$')) continue;

    const line = locateNestedYamlKey(lines, [...pathPrefix, selector]);
    findings.push(
      v13PinFinding({
        rule: RULES.PNPM13_OVERRIDE_VERSION_REF || 'pnpm13-override-version-ref',
        file,
        line,
        key: `${keyPrefix}.${selector}`,
        context: keyPrefix,
        pnpmPin,
        summary: `override '${selector}': '${trimmed}' uses a $-prefixed version reference, which fails in pnpm 13 with ERR_PNPM_OVERRIDE_VERSION_REFERENCE.`,
        failSuffix: (pinText) =>
          (pinText ? `package.json pins pnpm through ${pinText}. ` : '') +
          'Define the version in a catalog and reference it with catalog: from both the dependency and the override.',
        warnSuffix: (pinText) =>
          'Define the version in a catalog and reference it with catalog: from both the dependency and the override before upgrading to pnpm 13' +
          (pinText ? ` (currently pinned via ${pinText}).` : '.'),
        shortText: `override '${selector}': '${trimmed}' fails in pnpm 13 with ERR_PNPM_OVERRIDE_VERSION_REFERENCE (use catalog:)`,
        fix: `Define '${selector}' in a catalog and reference it with 'catalog:' from both the dependency and the override`,
      })
    );
  }

  return findings;
}

function v13PinFinding({
  rule,
  file,
  line,
  key,
  context,
  pnpmPin,
  forceFail = false,
  summary,
  failSuffix,
  warnSuffix,
  shortText,
  fix,
  docs = DOCS_V13,
}) {
  const isFail = forceFail || isPnpm13Pin(pnpmPin);
  const severity = isFail ? 'fail' : 'warn';
  const where = line == null ? file : `${file}:${line}`;
  const pinText = pnpmPin ? describePin(pnpmPin) : null;
  const lead = typeof summary === 'function' ? summary(isFail) : summary;
  const tail = isFail ? failSuffix(pinText) : warnSuffix(pinText);
  const compact = typeof shortText === 'function' ? shortText(isFail) : shortText;

  return makeFinding({
    severity,
    rule,
    file,
    line,
    key,
    context,
    message: `${severity.toUpperCase()}: ${where}: ${lead} ${tail}`,
    short: `${where}: ${compact}`,
    fix,
    docs,
  });
}

function formatDeprecatedGuidance(camelKey, value, baseGuidance) {
  if (camelKey === 'ignoredOptionalDependencies' && Array.isArray(value)) {
    const pkgs = value
      .filter((entry) => typeof entry === 'string' && entry.trim() !== '')
      .map((entry) => entry.trim());
    if (pkgs.length > 0) {
      const examples = pkgs
        .slice(0, 2)
        .map((pkg) => `"${pkg}:optional": "-"`)
        .join(', ');
      return `use "overrides" with ":optional": "-" (${examples})`;
    }
  }
  return baseGuidance;
}

function deprecatedSettingFinding({
  file,
  lines,
  key,
  value,
  camelKey,
  guidance,
  pnpmPin,
  removedInV13Only,
}) {
  const line = locateTopLevelYamlKey(lines, key);
  const effectiveGuidance = formatDeprecatedGuidance(camelKey, value, guidance);

  return v13PinFinding({
    rule: RULES.PNPM13_DEPRECATED_WORKSPACE_SETTING,
    file,
    line,
    key,
    context: 'top-level setting',
    pnpmPin,
    forceFail: removedInV13Only,
    summary: (isFail) =>
      isFail
        ? `'${key}' is removed in pnpm 13 — ${effectiveGuidance}.`
        : `'${key}' is deprecated — ${effectiveGuidance}.`,
    failSuffix: (pinText) =>
      pinText
        ? `package.json pins pnpm through ${pinText}, so pnpm 13 stops the command with ERR_PNPM_UNRECOGNIZED_WORKSPACE_SETTINGS.`
        : 'pnpm 13 stops the command with ERR_PNPM_UNRECOGNIZED_WORKSPACE_SETTINGS.',
    warnSuffix: (pinText) =>
      'Warns in pnpm >=12.28 and fails in 13.0.0 with ERR_PNPM_UNRECOGNIZED_WORKSPACE_SETTINGS' +
      (pinText ? ` (currently pinned via ${pinText}).` : '.'),
    shortText: (isFail) =>
      isFail
        ? `'${key}' is removed in pnpm 13 (${effectiveGuidance}) — ERR_PNPM_UNRECOGNIZED_WORKSPACE_SETTINGS`
        : `'${key}' warns in >=12.28 and fails in 13.0.0 (${effectiveGuidance})`,
    fix: effectiveGuidance[0].toUpperCase() + effectiveGuidance.slice(1),
    docs: removedInV13Only ? DOCS_V13 : DOCS_V12_28,
  });
}

function unknownSettingFinding({ file, lines, key, pnpmPin }) {
  const line = locateTopLevelYamlKey(lines, key);
  const where = line == null ? file : `${file}:${line}`;
  const suggestion = closestKnownSetting(key);
  const nearMiss = suggestion !== null && suggestion.distance <= NEAR_MISS_DISTANCE;
  const severity = pnpmPin && nearMiss ? 'fail' : 'warn';

  const named = suggestion
    ? `'${key}' is not a pnpm setting. Did you mean '${suggestion.name}'? pnpm 11 ignored ` +
      'the key silently, so the setting has never applied.'
    : `'${key}' is not a setting pnpm recognised as of ${SNAPSHOT_DATE} ` +
      `(pnpm ${SNAPSHOT_PNPM_VERSION}), and pnpm 11 ignored it silently.`;

  const pinned = pnpmPin
    ? `package.json pins pnpm through ${describePin(pnpmPin)}, so pnpm 12 stops the command ` +
      'with ERR_PNPM_UNRECOGNIZED_WORKSPACE_SETTINGS rather than ignoring the key.'
    : 'pnpm 12 reports the key and carries on. It fails the command with ' +
      'ERR_PNPM_UNRECOGNIZED_WORKSPACE_SETTINGS once package.json pins pnpm.';

  const held =
    severity === 'warn' && pnpmPin
      ? ' Kept at a warning because the key is nowhere near a known setting, so it may be one a newer pnpm added.'
      : '';

  return makeFinding({
    severity,
    rule: RULES.PNPM12_UNKNOWN_WORKSPACE_SETTING,
    file,
    line,
    key,
    context: 'top-level setting',
    message: `${severity.toUpperCase()}: ${where}: ${named} ${pinned}${held}`,
    short:
      `${where}: '${key}' is not a pnpm setting` +
      (suggestion ? ` (did you mean '${suggestion.name}'?)` : '') +
      (severity === 'fail' ? ', ERR_PNPM_UNRECOGNIZED_WORKSPACE_SETTINGS under the pnpm pin' : ''),
    fix: nearMiss
      ? `Rename '${key}' to '${suggestion.name}'`
      : `Remove '${key}', unless a newer pnpm than ${SNAPSHOT_PNPM_VERSION} introduced it`,
    docs: DOCS_V12,
  });
}

function describePin(pnpmPin) {
  if (!pnpmPin.spec) return pnpmPin.source;
  // Corepack pins often carry a 128-character +sha512 hash. The version is the useful half.
  const version = pnpmPin.spec.split('+')[0];
  return `${pnpmPin.source} (pnpm@${version})`;
}

/** Line of an unindented `key:`, quoted or not. Comments and nested keys are skipped. */
function locateTopLevelYamlKey(lines, key) {
  return locateNestedYamlKey(lines, [key]);
}

/**
 * Walk a YAML mapping path by indentation, skipping blank lines, comments, and deeper
 * subtrees (including block scalars). Falls back to the deepest matched parent line so
 * flow-style mappings like `lockfile: { format: v9 }` still report a concrete line.
 */
function locateNestedYamlKey(lines, pathSegments) {
  let startIdx = 0;
  let parentIndent = -1;
  let lastMatchedLine = null;

  for (const segment of pathSegments) {
    let childIndent = parentIndent === -1 ? 0 : null;
    let matchedIdx = -1;

    for (let i = startIdx; i < lines.length; i += 1) {
      const line = lines[i];
      if (/^\s*(?:#.*)?$/.test(line)) continue;

      const indent = /^[ ]*/.exec(line)[0].length;
      if (parentIndent >= 0 && indent <= parentIndent) break;
      if (childIndent === null) childIndent = indent;
      if (indent !== childIndent) continue;

      if (parseYamlMappingKey(line.slice(indent)) === segment) {
        matchedIdx = i;
        break;
      }
    }

    if (matchedIdx === -1) return lastMatchedLine;
    lastMatchedLine = matchedIdx + 1;
    parentIndent = /^[ ]*/.exec(lines[matchedIdx])[0].length;
    startIdx = matchedIdx + 1;
  }

  return lastMatchedLine;
}

/** Extract the decoded mapping key from a trimmed YAML line, or null if not a key line. */
function parseYamlMappingKey(trimmed) {
  if (!trimmed || trimmed.startsWith('#') || trimmed === '---' || trimmed === '...') return null;
  if (trimmed === '-' || /^-\s/.test(trimmed)) return null;

  if (trimmed[0] === '"' || trimmed[0] === "'") {
    const quote = trimmed[0];
    let out = '';
    for (let i = 1; i < trimmed.length; i += 1) {
      if (quote === '"' && trimmed[i] === '\\' && i + 1 < trimmed.length) {
        out += trimmed[i + 1];
        i += 1;
        continue;
      }
      if (quote === "'" && trimmed[i] === "'" && trimmed[i + 1] === "'") {
        out += "'";
        i += 1;
        continue;
      }
      if (trimmed[i] === quote) {
        return /^\s*:/.test(trimmed.slice(i + 1)) ? out : null;
      }
      out += trimmed[i];
    }
    return null;
  }

  // Unquoted YAML mapping key separator `:` must be followed by whitespace or EOL,
  // preserving colons inside unquoted selectors such as `foo:peer: "$bar"`.
  const sep = /:(?:\s|$)/.exec(trimmed);
  if (!sep) return null;
  return trimmed.slice(0, sep.index).trim();
}

module.exports = {
  checkWorkspaceYaml,
  checkWorkspaceYamlSource,
  locateTopLevelYamlKey,
  locateNestedYamlKey,
  parseYamlMappingKey,
};
