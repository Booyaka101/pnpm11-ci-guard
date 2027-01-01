'use strict';

/**
 * Verified multi-hop span-preserving codemods for pnpm v10->v11->v12->v13.
 *
 * Covers Dockerfiles, GitHub Actions workflows/composite actions, and
 * pnpm-workspace.yaml while preserving surrounding formatting, comments,
 * quoting, indentation, and key ordering.
 *
 * Closed-loop verification guardrail:
 *   Every candidate rewrite (including --fix-dry-run) is re-scanned in memory
 *   through the real checkers before it is accepted or written. If the rewrite
 *   fails to parse, fails to clear the targeted finding, or introduces any new
 *   unresolvable finding, it is rejected and reported cleanly in `skipped`.
 */

const fs = require('node:fs');
const path = require('node:path');
const yaml = require('js-yaml');

const { RULES } = require('./findings.js');
const { toPnpmConfigKey } = require('./npm-config.js');
const { isDockerfileName, isYamlName } = require('./walk.js');
const { isUninstallSegment } = require('./pnpm-commands.js');
const { checkDockerfileSource } = require('./check-dockerfiles.js');
const { checkWorkflowSource } = require('./check-workflows.js');
const { checkWorkspaceYamlSource, parseYamlMappingKey } = require('./check-workspace-yaml.js');
const {
  NEAR_MISS_DISTANCE,
  toCamelCase,
  closestKnownSetting,
  getWorkspaceSettingCodemod,
} = require('./pnpm-settings.js');

/** Rules that have span-preserving codemods on supported file surfaces. */
const FIXABLE_RULES = [
  RULES.DOCKER_NPM_CONFIG_ENV,
  RULES.WORKFLOW_NPM_CONFIG_ENV,
  RULES.DOCKER_MISSING_WORKSPACE_COPY,
  RULES.PNPM12_FROZEN_LOCKFILE_VALUE,
  RULES.PNPM12_UNKNOWN_WORKSPACE_SETTING,
  RULES.PNPM13_DEPRECATED_WORKSPACE_SETTING,
  RULES.PNPM13_LOCKFILE_V9,
  RULES.PNPM13_DISCONTINUED_EXE,
  RULES.PNPM13_REMOVED_ENV_COMMAND,
];

const MAX_HOPS_PER_FINDING = 4;

/**
 * @param {object} result a value returned by `scan()`
 * @param {{rootDir: string, dryRun?: boolean, verify?: Function}} opts
 * @returns {{changed: {file: string, edits: {line: number, before: string, after: string, rule: string, inserted?: boolean, removed?: boolean}[]}[],
 *            unfixable: object[], skipped: {finding: object, reason: string, verificationFailed?: boolean}[]}}
 */
function applyFixes(result, opts) {
  const rootDir = opts.rootDir;
  const dryRun = Boolean(opts.dryRun);
  const verifyOverride = typeof opts.verify === 'function' ? opts.verify : null;

  const context = {
    hasWorkspaceYaml: Boolean(result.hasWorkspaceYaml),
    hasBuildApproval: Boolean(result.hasBuildApproval),
    hasProjectLocalVirtualStore: Boolean(result.hasProjectLocalVirtualStore),
    pnpmPin: result.pnpmPin || null,
  };

  const all = [...result.fail, ...result.warn];
  const fixable = [];
  const unfixable = [];
  const skipped = [];

  for (const finding of all) {
    const fileKind = classifyFileKind(finding.file);
    if (!hasDeterministicCodemod(finding, fileKind)) {
      unfixable.push(finding);
      continue;
    }
    if (!finding.line) {
      skipped.push({ finding, reason: 'no unambiguous source line for automatic fixing' });
      continue;
    }
    fixable.push({ finding, fileKind });
  }

  /** @type {Map<string, {fileKind: string, findings: object[]}>} */
  const byFile = new Map();
  for (const item of fixable) {
    if (!byFile.has(item.finding.file)) {
      byFile.set(item.finding.file, { fileKind: item.fileKind, findings: [] });
    }
    byFile.get(item.finding.file).findings.push(item.finding);
  }

  const changed = [];

  for (const [file, group] of byFile) {
    const abs = path.join(rootDir, file.split('/').join(path.sep));

    let original;
    try {
      original = fs.readFileSync(abs, 'utf8');
    } catch (err) {
      for (const f of group.findings) skipped.push({ finding: f, reason: describe(err) });
      continue;
    }

    const processed = processFileFixes({
      file,
      fileKind: group.fileKind,
      original,
      findings: group.findings,
      context,
      verifyOverride,
    });

    skipped.push(...processed.skipped);
    if (processed.edits.length === 0 || processed.finalText === original) continue;

    // Final whole-file closed-loop verification before accepting or writing.
    const wholeCheck = verifyWholeFile({
      file,
      fileKind: group.fileKind,
      original,
      finalText: processed.finalText,
      context,
      verifyOverride,
    });
    if (!wholeCheck.ok) {
      for (const f of processed.appliedFindings) {
        skipped.push({
          finding: f,
          reason: `verification failed: ${wholeCheck.reason}`,
          verificationFailed: true,
        });
      }
      continue;
    }

    if (!dryRun) {
      try {
        fs.writeFileSync(abs, processed.finalText, 'utf8');
      } catch (err) {
        for (const f of processed.appliedFindings) skipped.push({ finding: f, reason: describe(err) });
        continue;
      }
    }

    processed.edits.sort((a, b) => a.line - b.line);
    changed.push({ file, edits: processed.edits });
  }

  changed.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
  return { changed, unfixable, skipped };
}

function classifyFileKind(file) {
  if (typeof file !== 'string' || !file) return null;
  const normalized = file.replace(/\\/g, '/');
  const base = path.posix.basename(normalized);
  if (base === 'pnpm-workspace.yaml' || base === 'pnpm-workspace.yml') return 'workspace';
  if (isDockerfileName(base)) return 'dockerfile';
  if (base === 'action.yml' || base === 'action.yaml') return 'action';
  if (isYamlName(base) && normalized.includes('.github/workflows/')) return 'workflow';
  return null;
}

function hasDeterministicCodemod(finding, fileKind) {
  if (!fileKind || !FIXABLE_RULES.includes(finding.rule)) return false;

  if (fileKind === 'workspace') {
    if (finding.rule === RULES.PNPM13_LOCKFILE_V9) return true;
    if (finding.rule === RULES.PNPM12_UNKNOWN_WORKSPACE_SETTING) {
      const suggestion = finding.key ? closestKnownSetting(finding.key) : null;
      return Boolean(suggestion && suggestion.distance <= NEAR_MISS_DISTANCE);
    }
    if (finding.rule === RULES.PNPM13_DEPRECATED_WORKSPACE_SETTING) {
      return Boolean(finding.key && getWorkspaceSettingCodemod(finding.key));
    }
    return false;
  }

  if (fileKind === 'dockerfile') {
    return [
      RULES.DOCKER_NPM_CONFIG_ENV,
      RULES.DOCKER_MISSING_WORKSPACE_COPY,
      RULES.PNPM12_FROZEN_LOCKFILE_VALUE,
      RULES.PNPM13_DISCONTINUED_EXE,
      RULES.PNPM13_REMOVED_ENV_COMMAND,
    ].includes(finding.rule);
  }

  // workflow or composite action
  return [
    RULES.WORKFLOW_NPM_CONFIG_ENV,
    RULES.PNPM12_FROZEN_LOCKFILE_VALUE,
    RULES.PNPM13_DISCONTINUED_EXE,
    RULES.PNPM13_REMOVED_ENV_COMMAND,
  ].includes(finding.rule);
}

/** Order findings so line-local rewrites run before insertions and structural migrations run cleanly. */
function orderFindingsForFile(findings) {
  const priority = (f) => {
    if (f.rule === RULES.PNPM13_LOCKFILE_V9) return 1;
    if (f.rule === RULES.PNPM12_UNKNOWN_WORKSPACE_SETTING) return 2;
    if (f.rule === RULES.PNPM13_DEPRECATED_WORKSPACE_SETTING) {
      const cm = f.key ? getWorkspaceSettingCodemod(f.key) : null;
      if (cm && cm.kind === 'rename-mapping') return 3;
      return 4;
    }
    if (f.rule === RULES.DOCKER_MISSING_WORKSPACE_COPY) return 9;
    return 5;
  };
  return findings.slice().sort((a, b) => {
    const pa = priority(a);
    const pb = priority(b);
    if (pa !== pb) return pa - pb;
    return (a.line || 0) - (b.line || 0);
  });
}

function processFileFixes({ file, fileKind, original, findings, context, verifyOverride }) {
  const newline = original.includes('\r\n') ? '\r\n' : '\n';
  let currentText = original;
  let currentScan = rescanFileText({ file, fileKind, source: currentText, context });
  const edits = [];
  const skipped = [];
  const appliedFindings = [];

  for (const originalFinding of orderFindingsForFile(findings)) {
    const activeFinding = matchActiveFinding(currentScan, originalFinding);
    if (!activeFinding) continue;

    const stepResult = applyMultiHopForFinding({
      file,
      fileKind,
      text: currentText,
      newline,
      beforeFindings: currentScan,
      targetFinding: activeFinding,
      context,
      verifyOverride,
    });

    if (!stepResult.ok) {
      skipped.push({
        finding: originalFinding,
        reason: stepResult.reason,
        ...(stepResult.verificationFailed ? { verificationFailed: true } : {}),
      });
      continue;
    }

    currentText = stepResult.text;
    currentScan = stepResult.afterFindings;
    edits.push(...stepResult.edits);
    appliedFindings.push(originalFinding);
  }

  return { finalText: currentText, edits, skipped, appliedFindings };
}

function matchActiveFinding(currentFindings, originalFinding) {
  const exact = currentFindings.find(
    (f) =>
      f.rule === originalFinding.rule &&
      (f.key || '') === (originalFinding.key || '') &&
      f.line === originalFinding.line
  );
  if (exact) return exact;
  return (
    currentFindings.find(
      (f) => f.rule === originalFinding.rule && (f.key || '') === (originalFinding.key || '')
    ) || null
  );
}

/**
 * Apply a codemod for one finding and follow up to MAX_HOPS_PER_FINDING chained hops
 * when fixing an earlier hop exposes a deterministically fixable later hop
 * (for example, a v12 typo of a v13 deprecated workspace setting).
 * Rejects and rolls back completely if verification does not pass cleanly.
 */
function applyMultiHopForFinding({
  file,
  fileKind,
  text,
  newline,
  beforeFindings,
  targetFinding,
  context,
  verifyOverride,
}) {
  let candidateText = text;
  let nextTarget = targetFinding;
  const hopEdits = [];

  for (let hop = 0; hop < MAX_HOPS_PER_FINDING; hop += 1) {
    const attempt = applySingleCodemod({
      text: candidateText,
      newline,
      fileKind,
      finding: nextTarget,
    });
    if (!attempt.ok) {
      return {
        ok: false,
        reason: attempt.reason,
        verificationFailed: hop > 0,
      };
    }

    hopEdits.push(attempt.edit);
    candidateText = attempt.text;

    const check = verifyCandidate({
      file,
      fileKind,
      beforeText: text,
      afterText: candidateText,
      beforeFindings,
      targetFinding,
      context,
      verifyOverride,
    });

    if (check.ok) {
      return { ok: true, text: candidateText, edits: hopEdits, afterFindings: check.afterFindings };
    }

    if (check.fatal || !check.newFindings || check.newFindings.length === 0) {
      return {
        ok: false,
        reason: `verification failed: ${check.reason}`,
        verificationFailed: true,
      };
    }

    // Only continue chaining if a newly introduced finding is itself deterministically fixable.
    const followUp = check.newFindings.find((nf) => hasDeterministicCodemod(nf, fileKind) && nf.line);
    if (!followUp || hop === MAX_HOPS_PER_FINDING - 1) {
      return {
        ok: false,
        reason: `verification failed: ${check.reason}`,
        verificationFailed: true,
      };
    }

    nextTarget = followUp;
  }

  return {
    ok: false,
    reason: 'verification failed: exceeded maximum codemod hops',
    verificationFailed: true,
  };
}

function applySingleCodemod({ text, newline, fileKind, finding }) {
  if (fileKind === 'workspace') {
    return applyWorkspaceCodemod(text, newline, finding);
  }
  return applyLineOrInsertCodemod(text, newline, finding);
}

function applyLineOrInsertCodemod(text, newline, finding) {
  const lines = text.split(/\r?\n/);
  const index = finding.line - 1;
  const before = lines[index];
  if (before === undefined) {
    return { ok: false, reason: 'line no longer exists' };
  }

  if (finding.rule === RULES.DOCKER_MISSING_WORKSPACE_COPY) {
    const indent = /^\s*/.exec(before)[0];
    const inserted = `${indent}COPY pnpm-workspace.yaml .`;
    lines.splice(index, 0, inserted);
    return {
      ok: true,
      text: lines.join(newline),
      edit: {
        line: finding.line,
        before: '(nothing)',
        after: inserted,
        rule: finding.rule,
        inserted: true,
      },
    };
  }

  let after = null;
  let missReason = `could not rewrite '${finding.key || finding.rule}' on that line`;

  if (
    finding.rule === RULES.DOCKER_NPM_CONFIG_ENV ||
    finding.rule === RULES.WORKFLOW_NPM_CONFIG_ENV
  ) {
    after = renameKeyOnLine(before, finding.key);
    missReason = `could not locate '${finding.key}' on that line`;
  } else if (finding.rule === RULES.PNPM12_FROZEN_LOCKFILE_VALUE) {
    after = rewriteFrozenLockfileFlagOnLine(before);
    missReason = 'could not safely rewrite --frozen-lockfile value on that line';
  } else if (finding.rule === RULES.PNPM13_DISCONTINUED_EXE) {
    after = rewriteDiscontinuedExeOnLine(before);
    missReason = 'could not safely rewrite @pnpm/exe reference on that line';
  } else if (finding.rule === RULES.PNPM13_REMOVED_ENV_COMMAND) {
    after = rewriteRemovedEnvCommandOnLine(before);
    missReason = 'pnpm env form requires manual migration to pnpm runtime or pnpm view';
  }

  if (after === null || after === before) {
    return { ok: false, reason: missReason };
  }

  lines[index] = after;
  return {
    ok: true,
    text: lines.join(newline),
    edit: {
      line: finding.line,
      before,
      after,
      rule: finding.rule,
    },
  };
}

// ---- Closed-loop in-memory verification ------------------------------------

function rescanFileText({ file, fileKind, source, context }) {
  if (fileKind === 'dockerfile') {
    return checkDockerfileSource({
      file,
      source,
      hasWorkspaceYaml: context.hasWorkspaceYaml,
      hasBuildApproval: context.hasBuildApproval,
      hasProjectLocalVirtualStore: context.hasProjectLocalVirtualStore,
      pnpmPin: context.pnpmPin,
    }).findings;
  }
  if (fileKind === 'workflow' || fileKind === 'action') {
    return checkWorkflowSource({
      file,
      source,
      isAction: fileKind === 'action',
      pnpmPin: context.pnpmPin,
    }).findings;
  }
  if (fileKind === 'workspace') {
    return checkWorkspaceYamlSource({
      file,
      source,
      pnpmPin: context.pnpmPin,
    }).findings;
  }
  return [];
}

function findingSignature(finding) {
  return `${finding.rule}\0${finding.key || ''}`;
}

function countBySignature(findings) {
  const counts = new Map();
  for (const f of findings) {
    const sig = findingSignature(f);
    counts.set(sig, (counts.get(sig) || 0) + 1);
  }
  return counts;
}

function findIntroducedFindings(beforeFindings, afterFindings) {
  const beforeCounts = countBySignature(beforeFindings);
  const seen = new Map();
  const introduced = [];
  for (const f of afterFindings) {
    const sig = findingSignature(f);
    const nextCount = (seen.get(sig) || 0) + 1;
    seen.set(sig, nextCount);
    if (nextCount > (beforeCounts.get(sig) || 0)) {
      introduced.push(f);
    }
  }
  return introduced;
}

function runCommonVerificationChecks({
  file,
  fileKind,
  beforeText,
  afterText,
  beforeFindings,
  targetFinding,
  context,
  verifyOverride,
}) {
  if (fileKind === 'workspace' || fileKind === 'workflow' || fileKind === 'action') {
    try {
      const parsed = yaml.load(afterText);
      if (parsed !== null && parsed !== undefined && (typeof parsed !== 'object' || Array.isArray(parsed))) {
        return { ok: false, fatal: true, reason: 'rewritten YAML root is no longer a mapping' };
      }
    } catch (err) {
      return {
        ok: false,
        fatal: true,
        reason: `rewritten YAML failed to parse (${err.reason || err.message || err})`,
      };
    }
  }

  const afterFindings = rescanFileText({ file, fileKind, source: afterText, context });

  if (verifyOverride) {
    const custom = verifyOverride({
      file,
      fileKind,
      beforeText,
      afterText,
      targetFinding,
      beforeFindings,
      afterFindings,
    });
    if (custom && custom.ok === false) {
      return { ok: false, fatal: true, reason: custom.reason || 'rejected by verifier' };
    }
  }

  const parseError = afterFindings.find((f) => f.rule === RULES.UNREADABLE_INPUT);
  if (parseError) {
    return { ok: false, fatal: true, reason: `parse error introduced (${parseError.short})` };
  }

  return { ok: true, afterFindings };
}

function verifyCandidate(params) {
  const base = runCommonVerificationChecks(params);
  if (!base.ok) return base;

  const { beforeFindings, targetFinding } = params;
  const { afterFindings } = base;

  const targetSig = findingSignature(targetFinding);
  const beforeCount = countBySignature(beforeFindings).get(targetSig) || 0;
  const afterCount = countBySignature(afterFindings).get(targetSig) || 0;
  if (afterCount >= beforeCount) {
    return {
      ok: false,
      fatal: true,
      reason: `target finding '${targetFinding.rule}' remained after rewrite`,
    };
  }

  const introduced = findIntroducedFindings(beforeFindings, afterFindings);
  if (introduced.length > 0) {
    const summary = introduced.map((f) => `${f.rule}${f.key ? `(${f.key})` : ''}`).join(', ');
    return {
      ok: false,
      fatal: false,
      reason: `rewrite introduced new finding(s): ${summary}`,
      newFindings: introduced,
      afterFindings,
    };
  }

  return { ok: true, afterFindings };
}

function verifyWholeFile({ file, fileKind, original, finalText, context, verifyOverride }) {
  const beforeFindings = rescanFileText({ file, fileKind, source: original, context });
  const base = runCommonVerificationChecks({
    file,
    fileKind,
    beforeText: original,
    afterText: finalText,
    beforeFindings,
    targetFinding: null,
    context,
    verifyOverride,
  });
  if (!base.ok) return { ok: false, reason: base.reason };

  const introduced = findIntroducedFindings(beforeFindings, base.afterFindings);
  if (introduced.length > 0) {
    const summary = introduced.map((f) => `${f.rule}${f.key ? `(${f.key})` : ''}`).join(', ');
    return { ok: false, reason: `final file introduced new finding(s): ${summary}` };
  }

  if (base.afterFindings.length >= beforeFindings.length) {
    return { ok: false, reason: 'final file did not reduce finding count' };
  }

  return { ok: true };
}

// ---- Span-preserving line rewriters (Dockerfile & workflow) ----------------

/**
 * Split a line into `{ code, comment }` where `code + comment === line`,
 * ignoring `#` inside single or double quotes.
 */
function splitCodeAndComment(line) {
  let quote = null;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quote) {
      if (quote === '"' && ch === '\\' && i + 1 < line.length) {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '#' && (i === 0 || /\s/.test(line[i - 1]))) {
      let splitAt = i;
      while (splitAt > 0 && (line[splitAt - 1] === ' ' || line[splitAt - 1] === '\t')) {
        splitAt -= 1;
      }
      return { code: line.slice(0, splitAt), comment: line.slice(splitAt) };
    }
  }
  return { code: line, comment: '' };
}

/**
 * Replace exactly one `npm_config_*` key token on a line, leaving everything else
 * (indentation, quoting, the value, trailing comments, `\` continuations) alone.
 */
function renameKeyOnLine(line, key) {
  if (!key) return null;
  const index = line.indexOf(key);
  if (index === -1) return null;

  // Guard against matching a substring of a longer identifier.
  const preceding = index === 0 ? '' : line[index - 1];
  if (/[A-Za-z0-9_]/.test(preceding)) return null;

  const renamed = toPnpmConfigKey(key);
  if (renamed === key) return null;

  return line.slice(0, index) + renamed + line.slice(index + key.length);
}

/**
 * Rewrite `--frozen-lockfile false|true` and `--frozen-lockfile=false|true`
 * to `--no-frozen-lockfile` or `--frozen-lockfile` outside comments and before `--`.
 */
function rewriteFrozenLockfileFlagOnLine(line) {
  const { code, comment } = splitCodeAndComment(line);
  const sepMatch = /\s--(?:\s|$)/.exec(code);
  const head = sepMatch ? code.slice(0, sepMatch.index) : code;
  const tail = sepMatch ? code.slice(sepMatch.index) : '';

  const re =
    /--frozen-lockfile(?:=|\s+)(?:"(true|false)"|'(true|false)'|(true|false))(?=$|[\s;&|)])/gi;
  let changed = false;
  const nextHead = head.replace(re, (_, q1, q2, bare) => {
    changed = true;
    const val = (q1 || q2 || bare).toLowerCase();
    return val === 'false' ? '--no-frozen-lockfile' : '--frozen-lockfile';
  });

  if (!changed) return null;
  return nextHead + tail + comment;
}

/**
 * Rewrite discontinued `@pnpm/exe` package references to `pnpm` on a single line,
 * skipping comments and uninstall commands.
 */
function rewriteDiscontinuedExeOnLine(line) {
  const { code, comment } = splitCodeAndComment(line);
  const parts = code.split(/(&&|\|\||[;|])/);
  let changed = false;

  const updatedParts = parts.map((part, idx) => {
    if (idx % 2 === 1) return part;
    const shellPart = part.replace(/^\s*(?:RUN\s+|run\s*:\s*)/i, '');
    if (isUninstallSegment(shellPart)) return part;
    return part.replace(
      /(^|[\s"'`=:(,/])@pnpm\/exe(?=$|[@\s"'`,;)|&/])/gi,
      (_, prefix) => {
        changed = true;
        return `${prefix}pnpm`;
      }
    );
  });

  if (!changed) return null;
  return updatedParts.join('') + comment;
}

/**
 * Rewrite deterministic global `pnpm env` commands on a single line:
 *   - `pnpm env use|add (-g|--global) <ver>` -> `pnpm runtime set node <ver> -g`
 *   - `pnpm env use|add <ver> (-g|--global)` -> `pnpm runtime set node <ver> -g`
 *   - `pnpm env list --remote`               -> `pnpm view node versions`
 */
function rewriteRemovedEnvCommandOnLine(line) {
  const { code, comment } = splitCodeAndComment(line);
  let changed = false;

  const setRe =
    /(^|[\s;&|(])((?:[^\s"'`;&|(]*[\\/])?pnpm(?:\.cjs|\.exe)?)\s+env\s+(?:use|add)\s+(?:(?:-g|--global)\s+([^\s;&|)]+)|([^\s;&|)-][^\s;&|)]*)\s+(?:-g|--global))(?=$|[\s;&|)])/g;
  let next = code.replace(setRe, (_, prefix, bin, v1, v2) => {
    changed = true;
    return `${prefix}${bin} runtime set node ${v1 || v2} -g`;
  });

  const listRe =
    /(^|[\s;&|(])((?:[^\s"'`;&|(]*[\\/])?pnpm(?:\.cjs|\.exe)?)\s+env\s+list\s+--remote(?=$|[\s;&|)])/g;
  next = next.replace(listRe, (_, prefix, bin) => {
    changed = true;
    return `${prefix}${bin} view node versions`;
  });

  if (!changed) return null;
  return next + comment;
}

// ---- Span-preserving pnpm-workspace.yaml codemods --------------------------

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function findActualKey(obj, camelTarget) {
  if (!isPlainObject(obj)) return null;
  for (const key of Object.keys(obj)) {
    if (toCamelCase(key) === camelTarget) return key;
  }
  return null;
}

function parseYamlLineParts(line) {
  const indent = /^[ ]*/.exec(line)[0];
  const rest = line.slice(indent.length);
  const key = parseYamlMappingKey(rest);
  if (key === null) return null;

  let rawKeyEnd;
  let quote = '';
  if (rest[0] === '"' || rest[0] === "'") {
    quote = rest[0];
    let i = 1;
    while (i < rest.length) {
      if (quote === '"' && rest[i] === '\\') {
        i += 2;
        continue;
      }
      if (quote === "'" && rest[i] === "'" && rest[i + 1] === "'") {
        i += 2;
        continue;
      }
      if (rest[i] === quote) {
        rawKeyEnd = i + 1;
        break;
      }
      i += 1;
    }
    if (rawKeyEnd === undefined) return null;
  } else {
    const sep = /:(?:\s|$)/.exec(rest);
    if (!sep) return null;
    rawKeyEnd = sep.index;
  }

  const rawKey = rest.slice(0, rawKeyEnd);
  const afterKey = rest.slice(rawKeyEnd);
  const colonMatch = /^(\s*:\s*)(.*)$/.exec(afterKey);
  if (!colonMatch) return null;

  const colonSep = colonMatch[1];
  const { code: rawValue, comment } = splitCodeAndComment(colonMatch[2]);
  return { indent, key, rawKey, quote, colonSep, rawValue: rawValue.trimEnd(), comment };
}

function replaceYamlKeyOnLine(line, newKey) {
  const parts = parseYamlLineParts(line);
  if (!parts) return null;
  const formattedKey = parts.quote ? `${parts.quote}${newKey}${parts.quote}` : newKey;
  return `${parts.indent}${formattedKey}${parts.colonSep}${parts.rawValue}${parts.comment}`;
}

function findBlockSpan(lines, pathSegments) {
  let startIdx = 0;
  let parentIndent = -1;
  let matchedStart = -1;
  let matchedIndent = 0;

  for (const segment of pathSegments) {
    let childIndent = parentIndent === -1 ? 0 : null;
    let found = -1;

    for (let i = startIdx; i < lines.length; i += 1) {
      const line = lines[i];
      if (/^\s*(?:#.*)?$/.test(line)) continue;
      const indent = /^[ ]*/.exec(line)[0].length;
      if (parentIndent >= 0 && indent <= parentIndent) break;
      if (childIndent === null) childIndent = indent;
      if (indent !== childIndent) continue;
      if (parseYamlMappingKey(line.slice(indent)) === segment) {
        found = i;
        break;
      }
    }

    if (found === -1) return null;
    matchedStart = found;
    matchedIndent = /^[ ]*/.exec(lines[found])[0].length;
    parentIndent = matchedIndent;
    startIdx = found + 1;
  }

  let end = lines.length;
  for (let i = matchedStart + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^\s*(?:#.*)?$/.test(line)) continue;
    const indent = /^[ ]*/.exec(line)[0].length;
    if (indent <= matchedIndent) {
      end = i;
      break;
    }
  }

  // Leave trailing blank lines and sibling-level comments attached to the following key.
  while (end > matchedStart + 1) {
    const prev = lines[end - 1];
    if (prev.trim() === '') {
      end -= 1;
      continue;
    }
    const prevIndent = /^[ ]*/.exec(prev)[0].length;
    if (prev.trim().startsWith('#') && prevIndent <= matchedIndent) {
      end -= 1;
      continue;
    }
    break;
  }

  return { start: matchedStart, end, indent: matchedIndent };
}

function detectChildIndent(lines, span) {
  for (let i = span.start + 1; i < span.end; i += 1) {
    const line = lines[i];
    if (/^\s*(?:#.*)?$/.test(line)) continue;
    const indent = /^[ ]*/.exec(line)[0].length;
    if (indent > span.indent) return ' '.repeat(indent);
  }
  return ' '.repeat(span.indent + 2);
}

function makeWorkspaceEdit(lines, start, end, replacementLines, rule) {
  const before = lines.slice(start, end).join('\n');
  const after = replacementLines.join('\n');
  const edit = {
    line: start + 1,
    before,
    after,
    rule,
  };
  if (replacementLines.length === 0) edit.removed = true;
  return edit;
}

/**
 * Migrate a top-level workspace key into a nested parent mapping (creating the parent
 * in-place if absent, or appending into an existing block mapping if present).
 */
function nestEntriesIntoParent({ lines, newline, doc, span, parentPath, entries, rule }) {
  const parentTop = findActualKey(doc, toCamelCase(parentPath[0]));
  const hasParent = parentTop !== null;

  if (!hasParent) {
    const parentKey = parentPath[0];
    const replacement = [
      `${parentKey}:`,
      ...entries.map((e) => `  ${e.formattedKey}: ${e.rawValue}${e.comment || ''}`),
    ];
    const edit = makeWorkspaceEdit(lines, span.start, span.end, replacement, rule);
    const next = lines.slice();
    next.splice(span.start, span.end - span.start, ...replacement);
    return { ok: true, text: next.join(newline), edit };
  }

  // Resolve target object and YAML span along parentPath.
  let targetObj = doc[parentTop];
  const resolvedPath = [parentTop];
  for (let i = 1; i < parentPath.length; i += 1) {
    if (!isPlainObject(targetObj)) {
      return { ok: false, reason: `'${resolvedPath.join('.')}' is not a YAML mapping` };
    }
    const seg = findActualKey(targetObj, toCamelCase(parentPath[i]));
    if (!seg) {
      return { ok: false, reason: `'${parentPath.join('.')}' does not exist as a block mapping` };
    }
    resolvedPath.push(seg);
    targetObj = targetObj[seg];
  }

  if (!isPlainObject(targetObj)) {
    return { ok: false, reason: `'${resolvedPath.join('.')}' is not a YAML mapping` };
  }

  const parentSpan = findBlockSpan(lines, resolvedPath);
  if (!parentSpan) {
    return { ok: false, reason: `could not locate block span for '${resolvedPath.join('.')}'` };
  }
  const parentHeader = parseYamlLineParts(lines[parentSpan.start]);
  if (parentHeader && parentHeader.rawValue.startsWith('{')) {
    return { ok: false, reason: `cannot safely merge into flow-style '${resolvedPath.join('.')}'` };
  }

  const toAdd = [];
  for (const entry of entries) {
    const existingKey = entry.exactKey
      ? (Object.prototype.hasOwnProperty.call(targetObj, entry.key) ? entry.key : null)
      : findActualKey(targetObj, toCamelCase(entry.key));
    if (existingKey !== null) {
      if (entry.skipIfPresent) continue;
      return {
        ok: false,
        reason: `'${resolvedPath.join('.')}.${existingKey}' already exists`,
      };
    }
    toAdd.push(entry);
  }

  const childIndent = detectChildIndent(lines, parentSpan);
  const insertedLines = toAdd.map(
    (e) => `${childIndent}${e.formattedKey}: ${e.rawValue}${e.comment || ''}`
  );

  const edit = makeWorkspaceEdit(
    lines,
    span.start,
    span.end,
    insertedLines.length > 0 ? insertedLines : [],
    rule
  );

  const next = lines.slice();
  // Apply higher index splice first so lower indices remain valid.
  if (parentSpan.end > span.start) {
    if (insertedLines.length > 0) next.splice(parentSpan.end, 0, ...insertedLines);
    next.splice(span.start, span.end - span.start);
  } else {
    next.splice(span.start, span.end - span.start);
    if (insertedLines.length > 0) next.splice(parentSpan.end, 0, ...insertedLines);
  }

  return { ok: true, text: next.join(newline), edit };
}

function rewriteLockfileV9Line(line) {
  const { code, comment } = splitCodeAndComment(line);
  // Block line: `  format: v9` / `  format: "V9"` / `  format: 'v9'`
  const blockRe = /^(\s*(?:["']?format["']?)\s*:\s*)(['"]?)v9(\2)(\s*)$/i;
  const blockMatch = blockRe.exec(code);
  if (blockMatch) {
    return `${blockMatch[1]}${blockMatch[2]}v13${blockMatch[3]}${blockMatch[4]}${comment}`;
  }
  // Flow line: `lockfile: { format: v9 }`
  const flowRe = /(\bformat\s*:\s*)(['"]?)v9(\2)(?=\s*[,}])/i;
  if (flowRe.test(code)) {
    return code.replace(flowRe, '$1$2v13$3') + comment;
  }
  return null;
}

function applyRenameMappingCodemod({ lines, newline, doc, span, codemod, rule }) {
  if (span.end <= span.start + 1) {
    return { ok: false, reason: `cannot rewrite non-block '${codemod.key}' mapping` };
  }

  const childIndentLen = detectChildIndent(lines, span).length;
  const renamedChildren = [];
  const nextChildKeys = [];

  for (let i = span.start + 1; i < span.end; i += 1) {
    const rawLine = lines[i];
    const indentLen = /^[ ]*/.exec(rawLine)[0].length;
    if (/^\s*(?:#.*)?$/.test(rawLine) || indentLen !== childIndentLen) {
      renamedChildren.push(rawLine);
      continue;
    }
    const parts = parseYamlLineParts(rawLine);
    if (!parts) {
      renamedChildren.push(rawLine);
      continue;
    }
    const camel = toCamelCase(parts.key);
    const renamed =
      codemod.childRenames && Object.prototype.hasOwnProperty.call(codemod.childRenames, camel)
        ? codemod.childRenames[camel]
        : null;
    if (renamed) {
      nextChildKeys.push(toCamelCase(renamed));
      renamedChildren.push(replaceYamlKeyOnLine(rawLine, renamed) || rawLine);
    } else {
      nextChildKeys.push(camel);
      renamedChildren.push(rawLine);
    }
  }

  const existingTarget = findActualKey(doc, toCamelCase(codemod.target));
  if (!existingTarget) {
    const nextHeader = replaceYamlKeyOnLine(lines[span.start], codemod.target);
    if (!nextHeader) return { ok: false, reason: `could not rename '${codemod.key}'` };
    const replacement = [nextHeader, ...renamedChildren];
    const edit = makeWorkspaceEdit(lines, span.start, span.end, replacement, rule);
    const next = lines.slice();
    next.splice(span.start, span.end - span.start, ...replacement);
    return { ok: true, text: next.join(newline), edit };
  }

  // Merge non-colliding children into an existing block mapping (e.g. auditLevel + auditConfig).
  const targetObj = doc[existingTarget];
  if (!isPlainObject(targetObj)) {
    return { ok: false, reason: `'${existingTarget}' already exists and is not a mapping` };
  }
  for (const childCamel of nextChildKeys) {
    if (findActualKey(targetObj, childCamel) !== null) {
      return { ok: false, reason: `'${existingTarget}' already defines '${childCamel}'` };
    }
  }
  const targetSpan = findBlockSpan(lines, [existingTarget]);
  if (!targetSpan) {
    return { ok: false, reason: `could not locate block span for '${existingTarget}'` };
  }
  const targetHeader = parseYamlLineParts(lines[targetSpan.start]);
  if (targetHeader && targetHeader.rawValue.startsWith('{')) {
    return { ok: false, reason: `cannot merge into flow-style '${existingTarget}'` };
  }

  const targetIndent = detectChildIndent(lines, targetSpan);
  const reindented = renamedChildren.map((line) => {
    if (line.trim() === '') return line;
    const indentLen = /^[ ]*/.exec(line)[0].length;
    const delta = targetIndent.length - childIndentLen;
    if (delta === 0) return line;
    if (delta > 0) return ' '.repeat(delta) + line;
    return line.slice(Math.min(-delta, indentLen));
  });

  const edit = makeWorkspaceEdit(lines, span.start, span.end, reindented, rule);
  const next = lines.slice();
  if (targetSpan.end > span.start) {
    next.splice(targetSpan.end, 0, ...reindented);
    next.splice(span.start, span.end - span.start);
  } else {
    next.splice(span.start, span.end - span.start);
    next.splice(targetSpan.end, 0, ...reindented);
  }
  return { ok: true, text: next.join(newline), edit };
}

function applyWorkspaceCodemod(text, newline, finding) {
  const lines = text.split(/\r?\n/);

  if (finding.rule === RULES.PNPM13_LOCKFILE_V9) {
    const idx = finding.line - 1;
    const before = lines[idx];
    if (before === undefined) return { ok: false, reason: 'line no longer exists' };
    const after = rewriteLockfileV9Line(before);
    if (!after || after === before) {
      return { ok: false, reason: 'could not locate lockfile.format v9 value on that line' };
    }
    lines[idx] = after;
    return {
      ok: true,
      text: lines.join(newline),
      edit: { line: finding.line, before, after, rule: finding.rule },
    };
  }

  let doc;
  try {
    doc = yaml.load(text);
  } catch (err) {
    return { ok: false, reason: `invalid YAML (${err.reason || err.message || err})` };
  }
  if (!isPlainObject(doc)) {
    return { ok: false, reason: 'workspace file is not a YAML mapping' };
  }

  const span = findBlockSpan(lines, [finding.key]);
  if (!span) {
    return { ok: false, reason: `could not locate top-level key '${finding.key}'` };
  }

  if (finding.rule === RULES.PNPM12_UNKNOWN_WORKSPACE_SETTING) {
    const suggestion = closestKnownSetting(finding.key);
    if (!suggestion || suggestion.distance > NEAR_MISS_DISTANCE) {
      return { ok: false, reason: `no confident typo match for '${finding.key}'` };
    }
    if (findActualKey(doc, toCamelCase(suggestion.name)) !== null) {
      return { ok: false, reason: `'${suggestion.name}' already exists in pnpm-workspace.yaml` };
    }
    const before = lines[span.start];
    const after = replaceYamlKeyOnLine(before, suggestion.name);
    if (!after || after === before) {
      return { ok: false, reason: `could not rewrite key '${finding.key}'` };
    }
    lines[span.start] = after;
    return {
      ok: true,
      text: lines.join(newline),
      edit: { line: span.start + 1, before, after, rule: finding.rule },
    };
  }

  if (finding.rule !== RULES.PNPM13_DEPRECATED_WORKSPACE_SETTING) {
    return { ok: false, reason: `unsupported workspace rule '${finding.rule}'` };
  }

  const codemod = getWorkspaceSettingCodemod(finding.key);
  if (!codemod) {
    return { ok: false, reason: `'${finding.key}' requires manual migration` };
  }

  const value = doc[finding.key];
  const headerParts = parseYamlLineParts(lines[span.start]);
  const inlineComment = headerParts ? headerParts.comment : '';

  if (codemod.kind === 'remove') {
    const edit = makeWorkspaceEdit(lines, span.start, span.end, [], finding.rule);
    const next = lines.slice();
    next.splice(span.start, span.end - span.start);
    return { ok: true, text: next.join(newline), edit };
  }

  if (codemod.kind === 'bool-to-enum') {
    if (typeof value !== 'boolean' || span.end !== span.start + 1) {
      return { ok: false, reason: `'${finding.key}' value is not a single-line boolean` };
    }
    if (findActualKey(doc, toCamelCase(codemod.target)) !== null) {
      return { ok: false, reason: `'${codemod.target}' already exists in pnpm-workspace.yaml` };
    }
    const mapped = value ? codemod.whenTrue : codemod.whenFalse;
    const before = lines[span.start];
    const after = `${codemod.target}: ${mapped}${inlineComment}`;
    lines[span.start] = after;
    return {
      ok: true,
      text: lines.join(newline),
      edit: { line: span.start + 1, before, after, rule: finding.rule },
    };
  }

  if (codemod.kind === 'nest-scalar') {
    if (
      span.end !== span.start + 1 ||
      !headerParts ||
      !headerParts.rawValue ||
      typeof value === 'object'
    ) {
      return { ok: false, reason: `'${finding.key}' value is not a single-line scalar` };
    }
    return nestEntriesIntoParent({
      lines,
      newline,
      doc,
      span,
      parentPath: [codemod.parent],
      entries: [
        {
          key: codemod.child,
          formattedKey: codemod.child,
          rawValue: headerParts.rawValue,
          comment: inlineComment,
        },
      ],
      rule: finding.rule,
    });
  }

  if (codemod.kind === 'bool-to-nested-when-true') {
    if (typeof value !== 'boolean' || span.end !== span.start + 1) {
      return { ok: false, reason: `'${finding.key}' value is not a single-line boolean` };
    }
    if (!value) {
      const edit = makeWorkspaceEdit(lines, span.start, span.end, [], finding.rule);
      const next = lines.slice();
      next.splice(span.start, span.end - span.start);
      return { ok: true, text: next.join(newline), edit };
    }
    const existingParentKey = findActualKey(doc, toCamelCase(codemod.parent));
    if (existingParentKey && isPlainObject(doc[existingParentKey])) {
      const existingChildKey = findActualKey(doc[existingParentKey], toCamelCase(codemod.child));
      if (
        existingChildKey !== null &&
        String(doc[existingParentKey][existingChildKey]).toLowerCase() ===
          String(codemod.whenTrue).toLowerCase()
      ) {
        const edit = makeWorkspaceEdit(lines, span.start, span.end, [], finding.rule);
        const next = lines.slice();
        next.splice(span.start, span.end - span.start);
        return { ok: true, text: next.join(newline), edit };
      }
    }
    return nestEntriesIntoParent({
      lines,
      newline,
      doc,
      span,
      parentPath: [codemod.parent],
      entries: [
        {
          key: codemod.child,
          formattedKey: codemod.child,
          rawValue: codemod.whenTrue,
          comment: inlineComment,
        },
      ],
      rule: finding.rule,
    });
  }

  if (codemod.kind === 'bool-to-structured-field') {
    if (typeof value !== 'boolean' || span.end !== span.start + 1) {
      return { ok: false, reason: `'${finding.key}' value is not a single-line boolean` };
    }
    const existingParentKey = findActualKey(doc, toCamelCase(codemod.parent));
    if (existingParentKey) {
      const parentObj = doc[existingParentKey];
      if (!isPlainObject(parentObj) || !isPlainObject(parentObj[codemod.entriesKey])) {
        return {
          ok: false,
          reason: `'${existingParentKey}' uses flat layout; restructure under '${codemod.entriesKey}' manually`,
        };
      }
    }
    return nestEntriesIntoParent({
      lines,
      newline,
      doc,
      span,
      parentPath: [codemod.parent],
      entries: [
        {
          key: codemod.child,
          formattedKey: codemod.child,
          rawValue: value ? codemod.whenTrue : codemod.whenFalse,
          comment: inlineComment,
        },
      ],
      rule: finding.rule,
    });
  }

  if (codemod.kind === 'rename-mapping') {
    if (!isPlainObject(value)) {
      return { ok: false, reason: `'${finding.key}' is not a YAML mapping` };
    }
    return applyRenameMappingCodemod({
      lines,
      newline,
      doc,
      span,
      codemod,
      rule: finding.rule,
    });
  }

  if (codemod.kind === 'ignored-optional-to-overrides') {
    if (
      !Array.isArray(value) ||
      value.length === 0 ||
      !value.every((entry) => typeof entry === 'string' && entry.trim() !== '')
    ) {
      return { ok: false, reason: `'${finding.key}' must be a non-empty list of package names` };
    }
    const existingOverrides = findActualKey(doc, 'overrides');
    const structured =
      existingOverrides !== null &&
      isPlainObject(doc[existingOverrides]) &&
      isPlainObject(doc[existingOverrides].rules);
    const parentPath = structured ? ['overrides', 'rules'] : ['overrides'];
    const entries = value.map((pkg) => {
      const selector = `${pkg.trim()}:optional`;
      return {
        key: selector,
        exactKey: true,
        skipIfPresent: true,
        formattedKey: JSON.stringify(selector),
        rawValue: '"-"',
        comment: '',
      };
    });
    return nestEntriesIntoParent({
      lines,
      newline,
      doc,
      span,
      parentPath,
      entries,
      rule: finding.rule,
    });
  }

  return { ok: false, reason: `unsupported codemod kind '${codemod.kind}'` };
}

function describe(err) {
  if (!err) return 'unknown error';
  if (err.code === 'EACCES' || err.code === 'EPERM') return 'permission denied';
  if (err.code === 'ENOENT') return 'file no longer exists';
  return err.message || String(err);
}

/** Human-readable summary of what `--fix` did. */
function formatFixReport(fixResult, { dryRun = false } = {}) {
  const out = [];
  const verb = dryRun ? 'would change' : 'changed';

  if (fixResult.changed.length === 0) {
    out.push(dryRun ? 'Nothing to fix automatically.' : 'No automatic fixes applied.');
  } else {
    const total = fixResult.changed.reduce((n, c) => n + c.edits.length, 0);
    out.push(`=== FIXED === (${total} edit(s) across ${fixResult.changed.length} file(s), ${verb})`);
    for (const { file, edits } of fixResult.changed) {
      out.push(`  ${file}`);
      for (const edit of edits) {
        if (edit.inserted) {
          for (const line of String(edit.after).split(/\r?\n/)) {
            out.push(`    + ${edit.line}: ${line.trim()}`);
          }
        } else if (edit.removed) {
          for (const line of String(edit.before).split(/\r?\n/)) {
            out.push(`    - ${edit.line}: ${line.trim()}`);
          }
        } else {
          for (const line of String(edit.before).split(/\r?\n/)) {
            out.push(`    - ${edit.line}: ${line.trim()}`);
          }
          for (const line of String(edit.after).split(/\r?\n/)) {
            out.push(`    + ${edit.line}: ${line.trim()}`);
          }
        }
      }
    }
  }

  if (fixResult.skipped.length > 0) {
    out.push('');
    out.push(`=== COULD NOT FIX === (${fixResult.skipped.length})`);
    for (const { finding, reason } of fixResult.skipped) {
      out.push(`  ${finding.file}:${finding.line || '?'}: ${reason}`);
    }
  }

  if (fixResult.unfixable.length > 0) {
    out.push('');
    out.push(`=== NEEDS A HUMAN === (${fixResult.unfixable.length})`);
    for (const finding of fixResult.unfixable) {
      out.push(`  ${finding.short}`);
    }
    if (fixResult.unfixable.some((f) => f.rule === RULES.PACKAGE_JSON_PNPM_FIELD)) {
      out.push('');
      out.push("  The 'pnpm' field is migrated by pnpm's own codemod. Run:");
      out.push('    pnpx codemod run pnpm-v10-to-v11');
    }
  }

  return out.join('\n');
}

module.exports = {
  applyFixes,
  formatFixReport,
  renameKeyOnLine,
  rewriteFrozenLockfileFlagOnLine,
  rewriteDiscontinuedExeOnLine,
  rewriteRemovedEnvCommandOnLine,
  FIXABLE_RULES,
};
