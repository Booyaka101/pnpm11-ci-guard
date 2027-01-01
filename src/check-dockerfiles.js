'use strict';

const path = require('node:path');
const { readTextFile } = require('./walk.js');
const { parseDockerfile, extractAssignedKeys, stripQuotes } = require('./dockerfile-parse.js');
const { isIgnoredNpmConfigKey, toPnpmConfigKey } = require('./npm-config.js');
const { RULES, makeFinding, unreadableFileFinding, relPath } = require('./findings.js');
const { isPnpm13Pin } = require('./pnpm-settings.js');
const {
  findPnpmInvocations,
  isInstall,
  isUnsupportedGlobalInstall,
  checkPnpmInvocationFlags,
  shadowedBuiltinCall,
  matchDiscontinuedExe,
  findDiscontinuedExeInCommand,
  discontinuedExeFinding,
} = require('./pnpm-commands.js');

const DOCS_V11 = 'https://pnpm.io/blog/releases/11.0';
const DOCS_MIGRATION = 'https://pnpm.io/migration';
const DOCS_PITFALLS = 'https://dev.classmethod.jp/en/articles/pnpm-v10-to-v11-migration-docker-ci/';
const DOCS_V13 = 'https://github.com/pnpm/pnpm/releases/tag/v13.0.0-alpha.0';

/**
 * DETECTION 1 — `ENV`/`ARG npm_config_*` in a Dockerfile (silently ignored by pnpm v11).
 * DETECTION 4 — a Dockerfile that installs pnpm deps but never copies pnpm-workspace.yaml.
 * DETECTION 6 — `pnpm install -g` with no package argument (unsupported in v11).
 * DETECTION 7 — a pnpm install in an image that never sets `ENV CI=true`.
 *
 * Also collects every `pnpm <subcommand>` call site so the caller can correlate
 * them with package.json scripts that shadow a built-in (DETECTION 5).
 *
 * @param {Object} input
 * @param {string} input.rootDir absolute project root
 * @param {string[]} input.dockerfiles absolute paths
 * @param {boolean} input.hasWorkspaceYaml whether pnpm-workspace.yaml exists at the root
 * @param {boolean} [input.hasBuildApproval] whether dependency build scripts are gated
 * @param {boolean} [input.hasProjectLocalVirtualStore] whether pnpm-workspace.yaml opts out of global virtual store
 * @returns {{findings: object[], builtinCalls: {file: string, line: number, name: string, segment: string}[]}}
 */
function checkDockerfileSource({
  file,
  source,
  hasWorkspaceYaml,
  hasBuildApproval,
  hasProjectLocalVirtualStore = false,
  pnpmPin = null,
}) {
  const findings = [];
  const builtinCalls = [];

  if (source === null) {
    return { findings: [unreadableFileFinding(file)], builtinCalls };
  }

  const { instructions } = parseDockerfile(source);

  // ---- DETECTION 1 -------------------------------------------------------
  for (const instruction of instructions) {
    if (instruction.keyword !== 'ENV' && instruction.keyword !== 'ARG') continue;
    for (const { key, line } of extractAssignedKeys(instruction)) {
      if (isIgnoredNpmConfigKey(key)) {
        const renamed = toPnpmConfigKey(key);
        findings.push(
          makeFinding({
            severity: 'warn',
            rule: RULES.DOCKER_NPM_CONFIG_ENV,
            file,
            line,
            key,
            context: instruction.keyword,
            message: `WARN: ${file}:${line}: ${key} is silently ignored by pnpm v11 — rename to ${renamed}`,
            short: `${file}:${line}: ${instruction.keyword} ${key} — silently ignored by pnpm v11 (rename: ${renamed})`,
            fix: `Rename to ${renamed}`,
            docs: DOCS_V11,
          })
        );
      }
    }
    for (const part of instruction.physicalLines) {
      const exeHit = matchDiscontinuedExe(part.text);
      if (exeHit) {
        findings.push(
          discontinuedExeFinding({
            file,
            line: part.line,
            context: instruction.keyword,
            key: '@pnpm/exe',
            ref: exeHit.ref,
            spec: exeHit.spec,
            pnpmPin,
          })
        );
      }
    }
  }

  // ---- DETECTION 6 + collect pnpm call sites -----------------------------
  let installInstruction = null;

  for (const instruction of instructions) {
    if (instruction.keyword !== 'RUN') continue;

    // Strip the RUN keyword so the parser sees the shell command itself.
    const shell = instruction.text.replace(/^[A-Za-z]+\s*/, '');

    let searchFrom = 0;

    for (const invocation of findPnpmInvocations(shell)) {
      const located = locateSegmentLine(instruction, invocation, searchFrom);
      const line = located.line;
      searchFrom = located.nextIndex;

      if (isUnsupportedGlobalInstall(invocation)) {
        findings.push(
          makeFinding({
            severity: 'fail',
            rule: RULES.UNSUPPORTED_GLOBAL_INSTALL,
            file,
            line,
            context: 'RUN',
            message:
              `FAIL: ${file}:${line}: \`pnpm install -g\` with no arguments is no longer ` +
              `supported in pnpm v11 — use \`pnpm add -g <pkg>\``,
            short: `${file}:${line}: \`pnpm install -g\` unsupported in v11 (use \`pnpm add -g <pkg>\`)`,
            fix: 'Replace with `pnpm add -g <pkg>`',
            docs: DOCS_MIGRATION,
          })
        );
      }

      findings.push(
        ...checkPnpmInvocationFlags(invocation, { file, line, context: 'RUN', pnpmPin })
      );

      const builtin = shadowedBuiltinCall(invocation);
      if (builtin) builtinCalls.push({ file, line, name: builtin, segment: invocation.segment });

      if (!installInstruction && isInstall(invocation)) installInstruction = instruction;
    }

    let exeSearchFrom = 0;
    for (const exeHit of findDiscontinuedExeInCommand(shell)) {
      const located = locateSegmentLine(
        instruction,
        { segment: exeHit.segment, subcommand: null },
        exeSearchFrom
      );
      exeSearchFrom = located.nextIndex;
      findings.push(
        discontinuedExeFinding({
          file,
          line: located.line,
          context: 'RUN',
          key: '@pnpm/exe',
          ref: exeHit.ref,
          spec: exeHit.spec,
          pnpmPin,
        })
      );
    }
  }

  // ---- DETECTION 7 -------------------------------------------------------
  // Only meaningful when the project actually gates dependency build scripts.
  // Without that config pnpm has nothing to prompt about, and measuring on 15
  // real repos showed the unconditional form firing on 14 of 14 Dockerfiles —
  // a rule that hits everyone is a tax, not a signal.
  if (hasBuildApproval && installInstruction && !setsCiEnv(instructions)) {
    findings.push(
      makeFinding({
        severity: 'warn',
        rule: RULES.DOCKER_MISSING_CI_ENV,
        file,
        line: installInstruction.startLine,
        key: 'CI',
        context: 'RUN pnpm install',
        message:
          `WARN: ${file}:${installInstruction.startLine}: this project gates dependency build scripts, ` +
          `but the image never sets \`ENV CI=true\` — pnpm v11 prompts for build-script approval ` +
          `instead of following your config, which hangs the image build. Add \`ENV CI=true\`.`,
        short: `${file}:${installInstruction.startLine}: gates build scripts but no \`ENV CI=true\` — v11 may prompt and hang the build`,
        fix: 'Add `ENV CI=true` before the install',
        docs: DOCS_PITFALLS,
      })
    );
  }

  // ---- DETECTION 8 (pnpm 13 multi-stage global virtual store) ------------
  findings.push(
    ...checkMultiStageGlobalVirtualStore({
      file,
      instructions,
      hasProjectLocalVirtualStore,
      pnpmPin,
    })
  );

  // ---- DETECTION 4 -------------------------------------------------------
  if (!hasWorkspaceYaml || !installInstruction) return { findings, builtinCalls };

  // Only COPY/ADD instructions that run *before* the install can help it.
  if (copiesWorkspaceYaml(instructions, installInstruction.startLine)) {
    return { findings, builtinCalls };
  }

  findings.push(
    makeFinding({
      severity: 'fail',
      rule: RULES.DOCKER_MISSING_WORKSPACE_COPY,
      file,
      line: installInstruction.startLine,
      context: 'RUN pnpm install',
      message:
        `FAIL: ${file}: installs pnpm deps but does not COPY pnpm-workspace.yaml ` +
        `(required by pnpm v11) — add: COPY pnpm-workspace.yaml .`,
      short: `${file}: missing COPY pnpm-workspace.yaml (pnpm install at line ${installInstruction.startLine})`,
      fix: 'Add `COPY pnpm-workspace.yaml .` before the pnpm install step',
      docs: DOCS_PITFALLS,
    })
  );

  return { findings, builtinCalls };
}

function checkDockerfiles({
  rootDir,
  dockerfiles,
  hasWorkspaceYaml,
  hasBuildApproval,
  hasProjectLocalVirtualStore = false,
  pnpmPin = null,
}) {
  const findings = [];
  const builtinCalls = [];

  for (const abs of dockerfiles) {
    const file = relPath(rootDir, abs);
    const source = readTextFile(abs);
    const checked = checkDockerfileSource({
      file,
      source,
      hasWorkspaceYaml,
      hasBuildApproval,
      hasProjectLocalVirtualStore,
      pnpmPin,
    });
    findings.push(...checked.findings);
    builtinCalls.push(...checked.builtinCalls);
  }

  return { findings, builtinCalls };
}

/** Find the physical line a shell segment sits on within a multi-line RUN. */
function locateSegmentLine(instruction, invocation, fromIndex = 0) {
  const parts = instruction.physicalLines;
  const needle = invocation.subcommand ? `pnpm ${invocation.subcommand}` : 'pnpm';
  const candidates = invocation.segment ? [invocation.segment, needle, 'pnpm'] : [needle, 'pnpm'];

  for (const target of candidates) {
    for (let idx = fromIndex; idx < parts.length; idx += 1) {
      const pos = parts[idx].text.indexOf(target);
      if (pos === -1) continue;
      const hasMoreOnLine = parts[idx].text.indexOf('pnpm', pos + target.length) !== -1;
      return { line: parts[idx].line, nextIndex: hasMoreOnLine ? idx : idx + 1 };
    }
  }
  return { line: instruction.startLine, nextIndex: fromIndex };
}

/**
 * Does the image set a truthy `CI` env var? `ENV CI=true` puts pnpm v11 into
 * non-interactive mode so it follows `allowBuilds` instead of prompting.
 */
function setsCiEnv(instructions) {
  for (const instruction of instructions) {
    if (instruction.keyword !== 'ENV' && instruction.keyword !== 'ARG') continue;
    const match = /(?:^|\s)CI\s*=\s*("[^"]*"|'[^']*'|\S+)/.exec(instruction.text);
    if (!match) continue;
    const value = match[1].replace(/^["']|["']$/g, '').toLowerCase();
    if (value === 'false' || value === '0' || value === '') continue;
    return true;
  }
  return false;
}

/**
 * A Dockerfile satisfies the workspace requirement if any COPY/ADD names
 * pnpm-workspace.yaml explicitly, or copies the whole build context (`COPY . .`),
 * which brings the file along with everything else.
 */
function copiesWorkspaceYaml(instructions, beforeLine = Infinity) {
  for (const instruction of instructions) {
    if (instruction.startLine >= beforeLine) continue;
    if (instruction.keyword !== 'COPY' && instruction.keyword !== 'ADD') continue;
    if (instruction.text.includes('pnpm-workspace.yaml')) return true;
    if (copiesWholeContext(instruction)) return true;
  }
  return false;
}

function parseCopyArgs(instruction) {
  const raw = instruction.text.replace(/^[A-Za-z]+\s*/, '').trim();
  const flags = [];
  let rest = raw;

  while (rest.startsWith('--')) {
    const spaceIdx = rest.search(/\s/);
    if (spaceIdx === -1) {
      flags.push(rest);
      rest = '';
      break;
    }
    flags.push(rest.slice(0, spaceIdx));
    rest = rest.slice(spaceIdx).trimStart();
  }

  let args;
  if (rest.startsWith('[')) {
    try {
      const parsed = JSON.parse(rest);
      args = Array.isArray(parsed) ? parsed.map(String) : [];
    } catch {
      args = [];
    }
  } else {
    args = rest
      .split(/\s+/)
      .filter(Boolean)
      .map(stripQuotes);
  }

  if (args.length < 2) return { flags, sources: [], dest: null };
  return { flags, sources: args.slice(0, -1), dest: args[args.length - 1] };
}

function copiesWholeContext(instruction) {
  const { sources } = parseCopyArgs(instruction);
  return sources.some((s) => s === '.' || s === './' || s === '*' || s === './*');
}

function resolveDockerPath(rawPath, baseDir) {
  const cleaned = stripQuotes(rawPath).trim();
  if (!cleaned) return '';
  return path.posix.resolve(baseDir || '/', cleaned);
}

function parseFromInstruction(instruction, index, earlierStages) {
  const tokens = instruction.text
    .replace(/^[A-Za-z]+\s*/, '')
    .split(/\s+/)
    .filter((tok) => tok && !tok.startsWith('--'));
  const image = tokens[0] ? stripQuotes(tokens[0]) : '';
  const hasAs = tokens.length >= 3 && tokens[1].toLowerCase() === 'as';
  const alias = hasAs ? stripQuotes(tokens[2]) : null;
  const parent = image
    ? earlierStages.find((stage) => stage.name !== null && stage.name === image.toLowerCase()) || null
    : null;

  return {
    index,
    name: alias ? alias.toLowerCase() : null,
    workdir: parent ? parent.workdir : '/',
    layout: parent ? { ...parent.layout } : { virtualStoreType: null, nodeLinker: null, symlink: null },
    hasNonSelfContainedInstall: parent ? parent.hasNonSelfContainedInstall : false,
    deployTargets: parent ? parent.deployTargets.slice() : [],
  };
}

function applyStageLayoutEnv(layout, text) {
  const re =
    /(?:^|\s)(pnpm_config_(?:virtual_store_type|node_linker|symlink))(?:\s*=\s*("[^"]*"|'[^']*'|\S*)|\s+("[^"]*"|'[^']*'|[^\s=]+))/gi;
  let m;
  while ((m = re.exec(text)) !== null) {
    const key = m[1].toLowerCase();
    const rawValue = m[2] !== undefined ? m[2] : m[3];
    const value = stripQuotes(rawValue || '').trim().toLowerCase();
    if (key === 'pnpm_config_virtual_store_type') layout.virtualStoreType = value;
    else if (key === 'pnpm_config_node_linker') layout.nodeLinker = value;
    else if (key === 'pnpm_config_symlink') layout.symlink = value;
  }
}

function isSelfContainedLayout(layout) {
  return (
    layout.virtualStoreType === 'project' ||
    layout.nodeLinker === 'hoisted' ||
    layout.symlink === 'false'
  );
}

function invocationIsSelfContained(invocation, stageLayout) {
  const effective = { ...stageLayout };
  const segment = String(invocation.segment || '');
  const beforeArgs = segment.split(/\s+--\s+/)[0];

  // Apply only leading inline env assignments before the pnpm command.
  const leadTokens = beforeArgs.trim().split(/\s+/).filter(Boolean);
  let i = 0;
  while (i < leadTokens.length && leadTokens[i].startsWith('--mount')) i += 1;
  while (i < leadTokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(leadTokens[i])) {
    applyStageLayoutEnv(effective, leadTokens[i]);
    i += 1;
  }
  if (leadTokens[i] === 'env') {
    i += 1;
    while (i < leadTokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(leadTokens[i])) {
      applyStageLayoutEnv(effective, leadTokens[i]);
      i += 1;
    }
  }

  const vstMatch = /(?:^|\s)--(?:config\.)?(?:virtual[-_]store[-_]type|virtualStoreType)(?:=|\s+)["']?([A-Za-z]+)["']?(?=$|\s)/gi;
  let m;
  while ((m = vstMatch.exec(beforeArgs)) !== null) {
    effective.virtualStoreType = m[1].toLowerCase();
  }
  const linkerMatch = /(?:^|\s)--(?:config\.)?(?:node[-_]linker|nodeLinker)(?:=|\s+)["']?([A-Za-z]+)["']?(?=$|\s)/gi;
  while ((m = linkerMatch.exec(beforeArgs)) !== null) {
    effective.nodeLinker = m[1].toLowerCase();
  }
  const symlinkMatch = /(?:^|\s)(?:--(?:config\.)?symlink(?:=|\s+)["']?(true|false)["']?|(--no-symlink))(?=$|\s)/gi;
  while ((m = symlinkMatch.exec(beforeArgs)) !== null) {
    effective.symlink = m[2] ? 'false' : m[1].toLowerCase();
  }

  return isSelfContainedLayout(effective);
}

function findReferencedStage(fromRef, earlierStages) {
  const lower = fromRef.toLowerCase();
  const byName = earlierStages.find((stage) => stage.name === lower);
  if (byName) return byName;
  if (/^\d+$/.test(lower)) {
    const idx = Number(lower);
    return earlierStages.find((stage) => stage.index === idx) || null;
  }
  return null;
}

function isCopiedFromDeployTarget(resolvedSrc, deployTargets) {
  return deployTargets.some(
    (target) => target && (resolvedSrc === target || resolvedSrc.startsWith(`${target}/`))
  );
}

function copiesNodeModules(sources, builderStage) {
  for (const src of sources) {
    const normalized = src.replace(/\\/g, '/');
    if (!/(?:^|\/)node_modules(?:\/|$)/.test(normalized)) continue;
    const resolved = resolveDockerPath(normalized, '/');
    if (isCopiedFromDeployTarget(resolved, builderStage.deployTargets)) continue;
    return true;
  }
  return false;
}

function checkMultiStageGlobalVirtualStore({
  file,
  instructions,
  hasProjectLocalVirtualStore,
  pnpmPin,
}) {
  if (hasProjectLocalVirtualStore) return [];

  const stages = [];
  const findings = [];
  let currentStage = null;
  const isV13 = isPnpm13Pin(pnpmPin);

  for (const instruction of instructions) {
    if (instruction.keyword === 'FROM') {
      currentStage = parseFromInstruction(instruction, stages.length, stages);
      stages.push(currentStage);
      continue;
    }

    if (!currentStage) continue;

    if (instruction.keyword === 'WORKDIR') {
      const target = instruction.text.replace(/^[A-Za-z]+\s*/, '').trim();
      if (target) currentStage.workdir = resolveDockerPath(target, currentStage.workdir);
      continue;
    }

    if (instruction.keyword === 'ENV' || instruction.keyword === 'ARG') {
      applyStageLayoutEnv(currentStage.layout, instruction.text.replace(/^[A-Za-z]+\s*/, ''));
      continue;
    }

    if (instruction.keyword === 'RUN') {
      const shell = instruction.text.replace(/^[A-Za-z]+\s*/, '');
      for (const invocation of findPnpmInvocations(shell)) {
        if (isInstall(invocation) && !invocationIsSelfContained(invocation, currentStage.layout)) {
          currentStage.hasNonSelfContainedInstall = true;
        }
        if (invocation.subcommand === 'deploy' && invocation.args.length > 0) {
          const target = resolveDockerPath(
            invocation.args[invocation.args.length - 1],
            currentStage.workdir
          );
          if (target) currentStage.deployTargets.push(target);
        }
      }
      continue;
    }

    if (instruction.keyword === 'COPY') {
      const { flags, sources } = parseCopyArgs(instruction);
      const fromFlag = flags.find((flag) => flag.toLowerCase().startsWith('--from='));
      if (!fromFlag || sources.length === 0) continue;

      const fromRef = stripQuotes(fromFlag.slice('--from='.length));
      if (!fromRef) continue;

      const earlierStages = stages.slice(0, currentStage.index);
      const builderStage = findReferencedStage(fromRef, earlierStages);
      if (!builderStage || !builderStage.hasNonSelfContainedInstall) continue;
      if (!copiesNodeModules(sources, builderStage)) continue;

      const severity = isV13 ? 'fail' : 'warn';
      const line = instruction.startLine;
      const message = isV13
        ? `FAIL: ${file}:${line}: COPY --from=${fromRef} copies node_modules from a pnpm 13 stage where virtualStoreType defaults to global, leaving broken symlinks in the runtime image. Set \`virtualStoreType: project\` in pnpm-workspace.yaml, add \`ENV pnpm_config_virtual_store_type=project\`, or use \`pnpm deploy\`.`
        : `WARN: ${file}:${line}: COPY --from=${fromRef} copies node_modules from a pnpm stage where pnpm 13 defaults virtualStoreType to global, leaving broken symlinks in the runtime image. Set \`virtualStoreType: project\` in pnpm-workspace.yaml, add \`ENV pnpm_config_virtual_store_type=project\`, or use \`pnpm deploy\` before upgrading to pnpm 13.`;

      findings.push(
        makeFinding({
          severity,
          rule: RULES.PNPM13_DOCKER_GLOBAL_VIRTUAL_STORE,
          file,
          line,
          key: 'virtualStoreType',
          context: `COPY --from=${fromRef}`,
          message,
          short: isV13
            ? `${file}:${line}: COPY --from=${fromRef} copies node_modules under pnpm 13 global virtual store (use \`virtualStoreType: project\` or \`pnpm deploy\`)`
            : `${file}:${line}: COPY --from=${fromRef} copies node_modules — breaks in pnpm 13 global virtual store (use \`virtualStoreType: project\` or \`pnpm deploy\`)`,
          fix: 'Set `virtualStoreType: project` in `pnpm-workspace.yaml`, add `ENV pnpm_config_virtual_store_type=project` before `pnpm install`, or copy the output of `pnpm deploy`',
          docs: DOCS_V13,
        })
      );
    }
  }

  return findings;
}

module.exports = { checkDockerfiles, checkDockerfileSource, copiesWorkspaceYaml, setsCiEnv };
