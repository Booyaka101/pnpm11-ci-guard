'use strict';

// Snapshot of the settings pnpm recognises in pnpm-workspace.yaml, read from pnpm's own
// recognizer on 2026-12-11 against pnpm 12.29.0 / 13.0.0-alpha.0: the three key lists and
// WorkspaceSettings / MachineSettings serde fields in pnpm/crates/config/src/known_settings.rs,
// workspace_yaml/settings.rs, and workspace_yaml/machine.rs, unioned with config_types.rs and
// the `include` key in pnpm/crates/workspace/src/include.rs. pnpm matches on camelCase, so
// kebab-case spellings normalize via toCamelCase (pnpm warns about kebab-case separately).
// Keys removed in pnpm 13 stay in KNOWN_SETTINGS so pnpm 12 pins still recognise them.

const SNAPSHOT_DATE = '2026-12-11';
const SNAPSHOT_PNPM_VERSION = '12.29.0 / 13.0.0-alpha.0';

const KNOWN_SETTINGS = [
  'access', 'addMissingPeerTypes', 'aggregateOutput', 'allowBuilds', 'allowNew',
  'allowSameVersion', 'allowUnusedPatches', 'allowedDeprecatedVersions', 'audit', 'auditConfig',
  'auditIgnorePrune', 'auditLevel', 'auth', 'authConfig', 'autoConfirmAllPrompts', 'autoDedupe',
  'autoInstallPeers', 'autoInstallPeersFromHighestMatch', 'bail', 'bin', 'binLinks',
  'blockExoticSubdeps', 'bootConfig', 'ca', 'cacheDir', 'cafile', 'cargo', 'catalog',
  'catalogMode', 'catalogPrune', 'catalogs', 'cert', 'changedFilesIgnorePattern',
  'childConcurrency', 'ci', 'cleanupUnusedCatalogs', 'color', 'commitHooks', 'concurrencyGroups',
  'configByUri', 'configDependencies', 'configDir', 'cpu', 'dangerouslyAllowAllBuilds',
  'dedupeDirectDeps', 'dedupeInjectedDeps', 'dedupePeerDependents', 'dedupePeers',
  'deployAllFiles', 'depth', 'description', 'dev', 'dir', 'disallowWorkspaceCycles',
  'dlxCacheMaxAge', 'dryRun', 'editor', 'embedReadme', 'enableGlobalVirtualStore', 'enableModulesDir',
  'enablePnp', 'enablePrePostScripts', 'engineStrict', 'excludeLinksFromLockfile', 'executionEnv',
  'extendNodePath', 'externalDependencies', 'extraBinPaths', 'extraEnv', 'failIfNoMatch',
  'fetchMinSpeedKiBps', 'fetchRetries', 'fetchRetryFactor', 'fetchRetryMaxtimeout',
  'fetchRetryMintimeout', 'fetchTimeout', 'fetchWarnTimeoutMs', 'fetchingConcurrency', 'filter',
  'filterProd', 'force', 'forceIgnoresPlatform', 'forceLegacyDeploy', 'frozenLockfile',
  'frozenStore', 'ghReleaseTools', 'git', 'gitBranchLockfile', 'gitChecks', 'gitShallowHosts', 'gitTagVersion',
  'global', 'globalBinDir', 'globalDir', 'globalPackagesConfig', 'globalPath', 'globalPkgDir', 'globalPnpmfile',
  'globalPrefix', 'globalShims', 'globalVirtualStoreDir', 'hoist', 'hoistPattern',
  'hoistWorkspacePackages', 'hoistingLimits', 'httpProxy', 'httpsProxy', 'ignoreCompatibilityDb',
  'ignoreCurrentSpecifiers', 'ignorePnpmfile', 'ignoreScripts', 'ignoreWorkspace',
  'ignoreWorkspaceCycles', 'ignoreWorkspaceRootCheck', 'ignoredBuiltDependencies',
  'ignoredOptionalDependencies', 'include', 'includeWorkspaceRoot', 'initAuthorEmail',
  'initAuthorName', 'initAuthorUrl', 'initLicense', 'initPackageManager', 'initType',
  'initVersion', 'injectWorkspacePackages', 'json', 'key', 'legacyDirFiltering', 'libc',
  'linkWorkspacePackages', 'localAddress', 'lockfile', 'lockfileDir', 'lockfileIncludeTarballUrl',
  'lockfileOnly', 'loglevel', 'long', 'macosBackup', 'maxSockets', 'maxTarballUnpackedSize',
  'maxsockets', 'mergeGitBranchLockfiles', 'mergeGitBranchLockfilesBranchPattern', 'message',
  'minimumReleaseAge', 'minimumReleaseAgeExclude', 'minimumReleaseAgeExcludePrune',
  'minimumReleaseAgeIgnoreMissingTime', 'minimumReleaseAgeStrict', 'modulesCacheMaxAge',
  'modulesDir', 'modulesDirsByProjectName', 'namedRegistries', 'networkConcurrency',
  'neverBuiltDependencies', 'noProxy', 'nodeDownloadMirrors', 'nodeExperimentalPackageMap',
  'nodeLinker', 'nodeOptions', 'nodePackageMap', 'nodePackageMapType', 'nodeVersion', 'noproxy',
  'npmPath', 'npmrcAuthFile', 'offline', 'only', 'onlyBuiltDependencies',
  'onlyBuiltDependenciesFile', 'optimisticRepeatInstall', 'optional', 'os', 'otp', 'overrides',
  'packDestination', 'packGzipLevel', 'packageConfigs', 'packageExtensions',
  'packageImportMethod', 'packageLock', 'packageManagerNetworkConfig', 'packageManagerRegistries',
  'packages', 'parseable', 'patchedDependencies', 'patchesDir', 'peerDependencyRules',
  'peersSuffixMaxLength', 'pending', 'permissions', 'pipelineBase', 'pipelines', 'pmOnFail',
  'pnpmExecPath', 'pnpmHomeDir', 'pnpmfile', 'pnprServer', 'preferFrozenLockfile',
  'preferOffline', 'preferSymlinkedExecutables', 'preferWorkspacePackages', 'prefix',
  'preserveAbsolutePaths', 'production', 'progress', 'projectScopedOptionalPeers', 'provenance', 'proxy', 'publicHoistPattern',
  'publishBranch', 'publishWaitTimeout', 'python', 'recursive', 'recursiveInstall', 'referenceTime', 'registries',
  'registriesByPrefix', 'registriesByScope', 'registry', 'registryOptionsByUrl',
  'registrySupportsTimeField', 'remoteCache', 'remoteSideEffectsCache', 'reporter',
  'reporterHidePrefix', 'requiredScripts', 'resolutionMode', 'resolvePeersFromWorkspaceRoot',
  'reverse', 'runtime', 'runtimeOnFail', 'save', 'saveCatalogName', 'saveDev', 'saveExact',
  'saveOptional', 'savePeer', 'savePrefix', 'saveProd', 'saveTypes', 'saveWorkspaceProtocol',
  'scope', 'scriptShell', 'scriptsPrependNodePath', 'shamefullyHoist', 'sharedWorkspaceLockfile',
  'shellEmulator', 'sideEffectsCache', 'sideEffectsCacheRead', 'sideEffectsCacheReadonly',
  'sideEffectsCacheWrite', 'signGitTag', 'skills', 'skipManifestObfuscation', 'sort', 'stateDir',
  'storeDir', 'storeIndexFormat', 'stream', 'strictDepBuilds', 'strictPeerDependencies',
  'strictSsl', 'strictStorePkgContentCheck', 'supportedArchitectures', 'symlink', 'symlinkedLockfileTargetDirs',
  'syncInjectedDepsAfterScripts', 'tag', 'tagVersionPrefix', 'tasks', 'testPattern', 'tools',
  'trustLockfile', 'trustPolicy', 'trustPolicyExclude', 'trustPolicyExcludePrune',
  'trustPolicyIgnoreAfter', 'tryLoadDefaultPnpmfile', 'umask', 'unsafePerm', 'update',
  'updateConfig', 'updateNotifier', 'useBetaCli', 'useGitBranchLockfile', 'useLockfile',
  'useRunningStoreServer', 'useStderr', 'useStoreServer', 'userAgent', 'userConfig', 'userconfig',
  'verifyDepsBeforeRun', 'verifyStoreIntegrity', 'version', 'versioning', 'virtualStoreDir',
  'virtualStoreDirMaxLength', 'virtualStoreOnly', 'virtualStoreType', 'warnUnusedOverrides', 'workspaceConcurrency',
  'workspaceDir', 'workspacePackagePatterns', 'workspacePackages', 'workspacePrefix',
  'workspaceRoot', 'yes',
];

// pnpm reads these from the command line or the user's config rather than the workspace file.
// It warns about them and never raises ERR_PNPM_UNRECOGNIZED_WORKSPACE_SETTINGS for them.
const REFUSED_SETTINGS = [
  'allProjects', 'allProjectsGraph', 'authConfig', 'bin', 'ci', 'cliOptions', 'configByUri',
  'configDir', 'dir', 'explicitlySetKeys', 'finders', 'globalBinDir', 'globalDir',
  'globalPackagesConfig', 'globalPkgDir', 'globalShims', 'hooks', 'macosBackup', 'npmrcAuthFile',
  'otp', 'packageManager', 'packageManagerNetworkConfig', 'packageManagerRegistries',
  'pnpmHomeDir', 'prodAllProjectsGraph', 'prodOnlySelectedProjectDirs', 'rootProjectManifest',
  'rootProjectManifestDir', 'scope', 'selectedProjectsGraph', 'stateDir',
  'symlinkedLockfileTargetDirs', 'tools', 'userConfig', 'userconfig', 'wantedPackageManager',
  'workspaceDir',
];

// The 16 workspace keys pnpm 12.28.0 warns on and pnpm 13.0.0-alpha.0 stops reading
// (failing with ERR_PNPM_UNRECOGNIZED_WORKSPACE_SETTINGS when pnpm >= 13 is pinned).
const DEPRECATED_V13_SETTINGS = {
  auditConfig: 'use "audit" (move "ignoreGhsas" to "audit.ignore")',
  auditLevel: 'use "audit.level"',
  catalogPrune: 'use "catalog.unused: prune" (or "ignore") with packages under "catalog.entries"',
  cleanupUnusedCatalogs: 'use "catalog.unused: prune" (or "ignore") with packages under "catalog.entries"',
  dedupePeerDependents: 'removed in pnpm 13 (remove it)',
  dedupePeers: 'removed in pnpm 13 (remove it, and set "lockfile.format: v13" if true)',
  enableGlobalVirtualStore: 'use "virtualStoreType" ("global" or "project")',
  ignoredOptionalDependencies: 'use "overrides" with ":optional": "-" (for example, "fsevents:optional": "-")',
  namedRegistries: 'declare a "prefix" under "registries"',
  nodeExperimentalPackageMap: 'removed in pnpm 13 (use "nodePackageMap.mode")',
  nodePackageMapType: 'removed in pnpm 13 (use "nodePackageMap.type")',
  peerDependencyRules: 'use "overrides" with ":peer" or updated peer config per pnpm 12.28 warnings; removed in pnpm 13',
  registrySupportsTimeField: 'removed in pnpm 13 (use "supportsTimeField" in "registries")',
  sideEffectsCacheReadonly: 'removed in pnpm 13 (remove it, and set "sideEffectsCache.write: false" if true)',
  updateConfig: 'use "update" (rename "ignoreDependencies" to "ignoreDeps")',
  warnUnusedOverrides: 'use "overrides.unused" ("warn" or "ignore") with selectors under "overrides.rules"',
};

// Additional legacy keys pnpm 13 stops reading outright (not part of the 12.28 deprecation list,
// so they remain valid under pnpm 12 pins and fail only when pnpm >= 13 is pinned).
const REMOVED_V13_ONLY_SETTINGS = {
  enablePnp: 'removed in pnpm 13 (remove it)',
  ignoredBuiltDependencies: 'removed in pnpm 13 (use "allowBuilds" or "permissions")',
  neverBuiltDependencies: 'removed in pnpm 13 (use "allowBuilds" or "permissions")',
  npmPath: 'removed in pnpm 13 (remove it)',
  onlyBuiltDependencies: 'removed in pnpm 13 (use "allowBuilds" or "permissions")',
  onlyBuiltDependenciesFile: 'removed in pnpm 13 (use "allowBuilds" or "permissions")',
  projectScopedOptionalPeers: 'removed in pnpm 13 (remove it — peers resolve only from direct or root dependencies)',
  scriptsPrependNodePath: 'removed in pnpm 13 (remove it)',
  unsafePerm: 'removed in pnpm 13 (remove it)',
  useBetaCli: 'removed in pnpm 13 (remove it)',
};

// Structured codemod descriptors for pnpm-workspace.yaml settings deprecated or removed in v13.
// Keys absent from this map require manual semantic migration and are never auto-rewritten.
const WORKSPACE_SETTING_CODEMODS = Object.freeze({
  enableGlobalVirtualStore: Object.freeze({
    kind: 'bool-to-enum',
    target: 'virtualStoreType',
    whenTrue: 'global',
    whenFalse: 'project',
  }),
  auditLevel: Object.freeze({
    kind: 'nest-scalar',
    parent: 'audit',
    child: 'level',
  }),
  auditConfig: Object.freeze({
    kind: 'rename-mapping',
    target: 'audit',
    childRenames: Object.freeze({ ignoreGhsas: 'ignore' }),
  }),
  updateConfig: Object.freeze({
    kind: 'rename-mapping',
    target: 'update',
    childRenames: Object.freeze({ ignoreDependencies: 'ignoreDeps' }),
  }),
  nodePackageMapType: Object.freeze({
    kind: 'nest-scalar',
    parent: 'nodePackageMap',
    child: 'type',
  }),
  sideEffectsCacheReadonly: Object.freeze({
    kind: 'bool-to-nested-when-true',
    parent: 'sideEffectsCache',
    child: 'write',
    whenTrue: 'false',
  }),
  dedupePeers: Object.freeze({
    kind: 'bool-to-nested-when-true',
    parent: 'lockfile',
    child: 'format',
    whenTrue: 'v13',
  }),
  ignoredOptionalDependencies: Object.freeze({
    kind: 'ignored-optional-to-overrides',
  }),
  catalogPrune: Object.freeze({
    kind: 'bool-to-structured-field',
    parent: 'catalog',
    entriesKey: 'entries',
    child: 'unused',
    whenTrue: 'prune',
    whenFalse: 'ignore',
  }),
  cleanupUnusedCatalogs: Object.freeze({
    kind: 'bool-to-structured-field',
    parent: 'catalog',
    entriesKey: 'entries',
    child: 'unused',
    whenTrue: 'prune',
    whenFalse: 'ignore',
  }),
  warnUnusedOverrides: Object.freeze({
    kind: 'bool-to-structured-field',
    parent: 'overrides',
    entriesKey: 'rules',
    child: 'unused',
    whenTrue: 'warn',
    whenFalse: 'ignore',
  }),
  dedupePeerDependents: Object.freeze({ kind: 'remove' }),
  enablePnp: Object.freeze({ kind: 'remove' }),
  npmPath: Object.freeze({ kind: 'remove' }),
  projectScopedOptionalPeers: Object.freeze({ kind: 'remove' }),
  scriptsPrependNodePath: Object.freeze({ kind: 'remove' }),
  unsafePerm: Object.freeze({ kind: 'remove' }),
  useBetaCli: Object.freeze({ kind: 'remove' }),
});

// pnpm skips the JSON-schema directive before it classifies anything.
const SCHEMA_KEY = '$schema';

const knownSet = new Set(KNOWN_SETTINGS);
const refusedSet = new Set(REFUSED_SETTINGS);

// lodash-style word split, which is what pnpm's to_camel_case is built on: it breaks on
// separators and on case boundaries so 'node-linker' and 'nodeLinker' collapse to one name.
const WORDS = /[A-Z]{2,}(?=[A-Z][a-z]+|\d|\b)|[A-Z]?[a-z]+\d*|[A-Z]+\d*|\d+/g;

function toCamelCase(key) {
  const parts = String(key).match(WORDS);
  if (!parts) return '';
  return parts
    .map((word, i) => (i === 0 ? word.toLowerCase() : word[0].toUpperCase() + word.slice(1).toLowerCase()))
    .join('');
}

function isKnownSetting(key) {
  return knownSet.has(toCamelCase(key));
}

function isRefusedSetting(key) {
  return refusedSet.has(toCamelCase(key));
}

function editDistance(a, b) {
  if (a === b) return 0;
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 0; i < a.length; i += 1) {
    const current = [i + 1];
    for (let j = 0; j < b.length; j += 1) {
      const substitute = previous[j] + (a[i] === b[j] ? 0 : 1);
      current.push(Math.min(current[j] + 1, previous[j + 1] + 1, substitute));
    }
    previous = current;
  }
  return previous[b.length];
}

// pnpm suggests a setting when the similarity clears didyoumean2's default threshold, so the
// name we print is the name pnpm itself would print.
const SUGGESTION_SIMILARITY = 0.4;

// A typo this close to a real setting is a policy that silently never applied, which is the
// case worth failing over. Anything further away may simply be a setting a newer pnpm added.
const NEAR_MISS_DISTANCE = 2;

function closestKnownSetting(key) {
  const camel = toCamelCase(key).toLowerCase();
  if (!camel) return null;
  let best = null;
  for (const candidate of KNOWN_SETTINGS) {
    const distance = editDistance(camel, candidate.toLowerCase());
    const similarity = 1 - distance / Math.max(camel.length, candidate.length);
    if (similarity >= SUGGESTION_SIMILARITY && (best === null || similarity > best.similarity)) {
      best = { name: candidate, distance, similarity };
    }
  }
  return best;
}

function lookupSettingMap(map, key) {
  const camel = toCamelCase(key);
  if (!Object.prototype.hasOwnProperty.call(map, camel)) return null;
  return { key: camel, guidance: map[camel] };
}

function getDeprecatedV13Setting(key) {
  return lookupSettingMap(DEPRECATED_V13_SETTINGS, key);
}

function getRemovedV13OnlySetting(key) {
  return lookupSettingMap(REMOVED_V13_ONLY_SETTINGS, key);
}

function getWorkspaceSettingCodemod(key) {
  const camel = toCamelCase(key);
  if (!Object.prototype.hasOwnProperty.call(WORKSPACE_SETTING_CODEMODS, camel)) return null;
  return { key: camel, ...WORKSPACE_SETTING_CODEMODS[camel] };
}

function isV13ComparatorBranch(branch) {
  const hyphen = /^(.+?)\s+-\s+(.+)$/.exec(branch);
  if (hyphen) return isV13ComparatorToken(hyphen[1]);

  const rawTokens = branch.split(/\s+/).filter(Boolean);
  const tokens = [];
  for (let i = 0; i < rawTokens.length; i += 1) {
    if (/^(>=|<=|>|<|=|\^|~)$/.test(rawTokens[i]) && rawTokens[i + 1]) {
      tokens.push(rawTokens[i] + rawTokens[i + 1]);
      i += 1;
    } else {
      tokens.push(rawTokens[i]);
    }
  }
  return tokens.some((token) => isV13ComparatorToken(token));
}

function isV13ComparatorToken(token) {
  const cleaned = String(token).trim().replace(/^npm:/i, '');
  const m = /^(>=|=|\^|~|>)?v?(\d+)(?:\.[0-9xX*]+(?:\.[0-9xX*]+)?)?(?:-[0-9A-Za-z.-]+)?(?:\+.*)?$/.exec(
    cleaned
  );
  if (!m) return false;
  const op = m[1] || '';
  const major = Number(m[2]);
  if (Number.isNaN(major)) return false;
  // Upper-bound comparators (`<`, `<=`) never match the regex above and never imply >=13 on their own.
  if (op === '>') return major >= 13;
  return major >= 13;
}

/** True when a semver spec / range requires pnpm >= 13 (including 13.0.0-alpha/beta/rc). */
function isPnpm13OrHigherSpec(spec) {
  if (typeof spec !== 'string') return false;
  const withoutBuild = spec.trim().split('+')[0].trim();
  if (!withoutBuild) return false;
  const branches = withoutBuild
    .split('||')
    .map((b) => b.trim())
    .filter(Boolean);
  if (branches.length === 0) return false;
  return branches.every((branch) => isV13ComparatorBranch(branch));
}

/** True when `readPnpmPin()` returned a pnpm >= 13 pin. */
function isPnpm13Pin(pnpmPin) {
  return Boolean(pnpmPin && pnpmPin.spec && isPnpm13OrHigherSpec(pnpmPin.spec));
}

module.exports = {
  SNAPSHOT_DATE,
  SNAPSHOT_PNPM_VERSION,
  KNOWN_SETTINGS,
  REFUSED_SETTINGS,
  DEPRECATED_V13_SETTINGS,
  REMOVED_V13_ONLY_SETTINGS,
  WORKSPACE_SETTING_CODEMODS,
  SCHEMA_KEY,
  NEAR_MISS_DISTANCE,
  toCamelCase,
  isKnownSetting,
  isRefusedSetting,
  closestKnownSetting,
  getDeprecatedV13Setting,
  getRemovedV13OnlySetting,
  getWorkspaceSettingCodemod,
  isPnpm13OrHigherSpec,
  isPnpm13Pin,
};
