'use strict';

/**
 * SARIF 2.1.0 formatter for GitHub Code Scanning and `--sarif` CLI output.
 * Pure rendering — no I/O, no external dependencies.
 */

// SchemaStore mirror of the SARIF 2.1.0 schema; the upstream OASIS raw GitHub URL 404s.
const SARIF_SCHEMA = 'https://json.schemastore.org/sarif-2.1.0.json';
const SARIF_VERSION = '2.1.0';
const TOOL_NAME = 'pnpm11-ci-guard';
const INFORMATION_URI = 'https://github.com/Booyaka101/pnpm11-ci-guard';

const DOCS_V11 = 'https://pnpm.io/blog/releases/11.0';
const DOCS_MIGRATION = 'https://pnpm.io/migration';
const DOCS_PITFALLS =
  'https://dev.classmethod.jp/en/articles/pnpm-v10-to-v11-migration-docker-ci/';
const DOCS_V12 = 'https://pnpm.io/blog/whats-different-in-pnpm-12';
const DOCS_V12_RELEASE = 'https://pnpm.io/blog/releases/12.0';
const DOCS_V12_28 = 'https://pnpm.io/blog/releases/12.28.0';
const DOCS_V13 = 'https://github.com/pnpm/pnpm/releases/tag/v13.0.0-alpha.0';

const RULE_METADATA = Object.freeze({
  'docker-npm-config-env': Object.freeze({
    shortDescription: 'ENV/ARG npm_config_* in Dockerfile is silently ignored by pnpm v11',
    defaultLevel: 'warning',
    helpUri: DOCS_V11,
  }),
  'workflow-npm-config-env': Object.freeze({
    shortDescription: 'env.npm_config_* in workflow or composite action is silently ignored by pnpm v11',
    defaultLevel: 'warning',
    helpUri: DOCS_V11,
  }),
  'package-json-pnpm-field': Object.freeze({
    shortDescription: 'Top-level pnpm field in package.json is ignored by pnpm v11',
    defaultLevel: 'error',
    helpUri: DOCS_V11,
  }),
  'docker-missing-workspace-copy': Object.freeze({
    shortDescription: 'Dockerfile runs pnpm install without copying pnpm-workspace.yaml',
    defaultLevel: 'error',
    helpUri: DOCS_PITFALLS,
  }),
  'shadowed-builtin-call': Object.freeze({
    shortDescription: 'pnpm <builtin> call is shadowed by a package.json script in pnpm v11',
    defaultLevel: 'error',
    helpUri: DOCS_MIGRATION,
  }),
  'unsupported-global-install': Object.freeze({
    shortDescription: 'Bare pnpm install -g was removed in pnpm v11',
    defaultLevel: 'error',
    helpUri: DOCS_MIGRATION,
  }),
  'docker-missing-ci-env': Object.freeze({
    shortDescription: 'Dockerfile gates build scripts without setting ENV CI=true',
    defaultLevel: 'warning',
    helpUri: DOCS_PITFALLS,
  }),
  'unreadable-input': Object.freeze({
    shortDescription: 'Input file or directory could not be read or parsed',
    defaultLevel: 'warning',
    helpUri: `${INFORMATION_URI}#rules`,
  }),
  'pnpm12-resolution-only': Object.freeze({
    shortDescription: 'pnpm install --resolution-only was removed in pnpm 12',
    defaultLevel: 'error',
    helpUri: DOCS_V12,
  }),
  'pnpm12-frozen-lockfile-value': Object.freeze({
    shortDescription: 'Explicit boolean values on --frozen-lockfile are rejected in pnpm 12',
    defaultLevel: 'error',
    helpUri: DOCS_V12,
  }),
  'pnpm12-unknown-workspace-setting': Object.freeze({
    shortDescription: 'Unrecognized top-level setting in pnpm-workspace.yaml fails or warns in pnpm 12',
    defaultLevel: 'warning',
    helpUri: DOCS_V12_RELEASE,
  }),
  'pnpm12-ssh-git-dependency': Object.freeze({
    shortDescription: 'git+ssh:// dependency on GitHub, GitLab, or Bitbucket resolves over HTTPS in pnpm 12',
    defaultLevel: 'warning',
    helpUri: DOCS_V12,
  }),
  'pnpm13-deprecated-workspace-setting': Object.freeze({
    shortDescription: 'Deprecated pnpm-workspace.yaml setting is removed in pnpm 13',
    defaultLevel: 'warning',
    helpUri: DOCS_V12_28,
  }),
  'pnpm13-discontinued-exe': Object.freeze({
    shortDescription: 'Discontinued @pnpm/exe package reference fails in pnpm 13',
    defaultLevel: 'warning',
    helpUri: DOCS_V13,
  }),
  'pnpm13-lockfile-v9': Object.freeze({
    shortDescription: 'lockfile.format: v9 in pnpm-workspace.yaml fails in pnpm 13',
    defaultLevel: 'warning',
    helpUri: DOCS_V13,
  }),
  'pnpm13-override-version-ref': Object.freeze({
    shortDescription: '$-prefixed override version reference in pnpm-workspace.yaml fails in pnpm 13',
    defaultLevel: 'warning',
    helpUri: DOCS_V13,
  }),
  'pnpm13-removed-env-command': Object.freeze({
    shortDescription: 'pnpm env command was removed in pnpm 13 (ERR_PNPM_ENV_REMOVED)',
    defaultLevel: 'warning',
    helpUri: DOCS_V13,
  }),
  'pnpm13-removed-cli-flag': Object.freeze({
    shortDescription: 'Removed pnpm 13 CLI flag (--node-experimental-package-map or --side-effects-cache-readonly)',
    defaultLevel: 'warning',
    helpUri: DOCS_V13,
  }),
  'pnpm13-unscoped-npmrc-auth': Object.freeze({
    shortDescription: 'Unscoped auth setting in .npmrc or auth.ini fails in pnpm 13 (ERR_PNPM_UNSCOPED_AUTH)',
    defaultLevel: 'warning',
    helpUri: DOCS_V13,
  }),
  'pnpm13-docker-global-virtual-store': Object.freeze({
    shortDescription: 'Multi-stage Dockerfile copies node_modules from a pnpm stage where virtualStoreType defaults to global in pnpm 13',
    defaultLevel: 'warning',
    helpUri: DOCS_V13,
  }),
  'live-verify-diff': Object.freeze({
    shortDescription: 'Differential result from --verify-with live pnpm binary config probe',
    defaultLevel: 'warning',
    helpUri: INFORMATION_URI,
  }),
});

function mapSeverityToLevel(severity) {
  return severity === 'fail' ? 'error' : 'warning';
}

function normalizeArtifactUri(file) {
  if (typeof file !== 'string' || file.length === 0) return '.';
  const posix = file.replace(/\\/g, '/').replace(/\/+/g, '/').replace(/^(?:\.\/)+/, '');
  return posix || '.';
}

function buildRuleDescriptors(findings) {
  const descriptors = [];
  const seen = new Set();

  for (const [id, meta] of Object.entries(RULE_METADATA)) {
    seen.add(id);
    descriptors.push({
      id,
      shortDescription: { text: meta.shortDescription },
      defaultConfiguration: { level: meta.defaultLevel },
      helpUri: meta.helpUri,
    });
  }

  for (const finding of findings) {
    if (!finding || !finding.rule || seen.has(finding.rule)) continue;
    seen.add(finding.rule);
    descriptors.push({
      id: finding.rule,
      shortDescription: { text: `${TOOL_NAME} rule ${finding.rule}` },
      defaultConfiguration: { level: mapSeverityToLevel(finding.severity) },
      helpUri: finding.docs || INFORMATION_URI,
    });
  }

  return descriptors;
}

function buildSarifResult(finding) {
  const physicalLocation = {
    artifactLocation: {
      uri: normalizeArtifactUri(finding.file),
    },
  };

  // SARIF 2.1.0 requires region.startLine to be an integer >= 1; omit region when absent.
  if (typeof finding.line === 'number' && Number.isInteger(finding.line) && finding.line >= 1) {
    physicalLocation.region = { startLine: finding.line };
  }

  const entry = {
    ruleId: finding.rule,
    level: mapSeverityToLevel(finding.severity),
    message: { text: String(finding.message || '') },
    locations: [{ physicalLocation }],
  };

  const properties = {};
  if (finding.short) properties.short = finding.short;
  if (finding.fix) properties.fix = finding.fix;
  if (finding.context) properties.context = finding.context;
  if (Object.keys(properties).length > 0) {
    entry.properties = properties;
  }

  return entry;
}

/**
 * Build a SARIF 2.1.0 log object from a `scan()` result.
 *
 * @param {ReturnType<import('./index.js').scan>} result
 * @returns {object}
 */
function buildSarifLog(result) {
  const fail = Array.isArray(result && result.fail) ? result.fail : [];
  const warn = Array.isArray(result && result.warn) ? result.warn : [];
  const findings = [...fail, ...warn];

  return {
    $schema: SARIF_SCHEMA,
    version: SARIF_VERSION,
    runs: [
      {
        tool: {
          driver: {
            name: TOOL_NAME,
            version: result && result.version ? String(result.version) : '0.0.0',
            informationUri: INFORMATION_URI,
            rules: buildRuleDescriptors(findings),
          },
        },
        results: findings.map(buildSarifResult),
      },
    ],
  };
}

/**
 * Serialize a `scan()` result as formatted SARIF 2.1.0 JSON.
 *
 * @param {ReturnType<import('./index.js').scan>} result
 * @returns {string}
 */
function formatSarif(result) {
  return JSON.stringify(buildSarifLog(result), null, 2);
}

module.exports = {
  formatSarif,
  buildSarifLog,
  SARIF_SCHEMA,
  SARIF_VERSION,
  RULE_METADATA,
};
