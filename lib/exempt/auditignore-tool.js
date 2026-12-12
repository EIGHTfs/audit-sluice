// dsh-skip-complexity: 豁免文件读写工具（增/删/列/校验/迁移五个独立动作，共用同一套行解析）
/**
 * `.auditignore` 的**工具化读写**（供 AI / CLI / 插件调用）。
 *
 * 为什么需要这一层，而不是让人直接写文件：
 *   文件名是豁免机制的唯一入口，而写错文件名**不会报错**——实测有项目写成 `.adultignore`
 *   （audit→adult），内容格式完全正确、豁免一条没生效，排查成本极高。
 *   把写入收敛到工具里，文件名由代码固定（AUDIT_IGNORE_CANONICAL），拼写错误从根本上不可能发生。
 *
 * 另一个价值是**格式**：`.auditignore` 有两档语法——
 *   整文件/整目录：`lib/score/index.js`、`dist/`
 *   细粒度：`路径 : 规则1,规则2  # 理由`（冒号后每段必须形如 slot/rule，否则整行按文件模式处理）
 *   手写很容易把细粒度写成「路径 规则」而静默退化成整文件豁免，把不该放的也一起放了。
 *
 * 全部写操作默认 dryRun；真写才落盘。删除按「路径」整条移除（不按行号，行号会因增删漂移）。
 */
import { existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';

import { AUDIT_IGNORE_CANONICAL, AUDIT_IGNORE_ALIASES, resolveAuditIgnore, describeAuditIgnoreSource } from '../engine/auditignore-path.js';

/** 细粒度段的形态：`slot/rule`，允许 `*` 通配。与 auditignore-rules.js 的解析口径一致。 */
const SCOPED_SEGMENT = /^[a-z][a-z0-9_-]*\/[a-z0-9*_-]+$/i;

/** 解析一行 → {kind:'blank'|'comment'|'file'|'scoped', ...}。与引擎解析保持同一口径。 */
function parseLine(rawLine) {
  const line = String(rawLine ?? '');
  const trimmed = line.trim();
  if (!trimmed) return { kind: 'blank', raw: line };
  if (trimmed.startsWith('#')) return { kind: 'comment', raw: line, text: trimmed.replace(/^#+\s*/, '') };
  // 细粒度：先剥离行尾 `# 理由`（理由里允许任意字符，但不影响前面的规则段判定）
  const hashAt = line.indexOf('#');
  const body = (hashAt >= 0 ? line.slice(0, hashAt) : line).trim();
  const reason = hashAt >= 0 ? line.slice(hashAt + 1).trim() : '';
  const colonAt = body.indexOf(' : ');
  if (colonAt > 0) {
    const target = body.slice(0, colonAt).trim();
    const rules = body.slice(colonAt + 3).split(',').map((item) => item.trim()).filter(Boolean);
    // 冒号后每一段都必须是 slot/rule，否则按文件模式处理（与引擎的保护一致）
    if (target && rules.length && rules.every((rule) => SCOPED_SEGMENT.test(rule))) {
      return { kind: 'scoped', raw: line, target, rules, reason };
    }
  }
  return { kind: 'file', raw: line, target: body, reason };
}

/** 读文件并按行解析（不存在 → 空数组）。 */
function readLines(file) {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8').split('\n');
}

/** 原子写（临时文件 + rename），避免写一半留下坏文件。 */
function writeAtomic(file, text) {
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmp, text, 'utf8');
  renameSync(tmp, file);
}

/** 规整路径：去掉开头 `./`、反斜杠统一、去掉结尾多余空格。 */
function normalizeTarget(target) {
  return String(target || '').trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\s+$/, '');
}

/**
 * 列出豁免条目（含解析告警）。
 * @returns {{ok:boolean, file:string, canonical:boolean, entries:Array, warnings:string[], note:string}}
 */
export function listAuditIgnore({ repoPath = '' } = {}) {
  const resolved = resolveAuditIgnore(repoPath);
  const warnings = [];
  const note = describeAuditIgnoreSource(resolved);
  if (!resolved) {
    return { ok: true, file: '', canonical: false, entries: [], warnings, note: '' };
  }
  const lines = readLines(resolved.path);
  const entries = [];
  const lineNumbers = new Map(); // 归一化 target → 行号，用于提示重复
  let lastCommentText = ''; // 整路径档的理由写在上一行注释里，解析时要回看它
  lines.forEach((rawLine, index) => {
    const parsed = parseLine(rawLine);
    if (parsed.kind === 'comment') { lastCommentText = parsed.text || ''; return; }
    if (parsed.kind === 'blank') { lastCommentText = ''; return; }
    const target = normalizeTarget(parsed.target);
    if (!target) return;
    const lineNo = index + 1;
    // 整路径档没有行内理由时，回看紧邻注释 `# <target> — <理由>`，避免 check 误报「没写理由」
    let reason = parsed.reason || '';
    if (!reason && parsed.kind === 'file' && lastCommentText.startsWith(target)) {
      reason = lastCommentText.slice(target.length).replace(/^\s*[—–-]\s*/, '').trim();
    }
    entries.push({
      line: lineNo,
      kind: parsed.kind,
      target,
      rules: parsed.rules || [],
      reason,
    });
    lastCommentText = '';
    if (lineNumbers.has(target)) {
      warnings.push(`第 ${lineNumbers.get(target)} 行与第 ${lineNo} 行重复豁免同一路径：${target}`);
    } else {
      lineNumbers.set(target, lineNo);
    }
    // 最常见的手写错误：用了空格而不是 ` : ` 期望的分隔，整行退化成「文件豁免」
    if (parsed.kind === 'file' && /\s{2,}| \S+\/\S+$/.test(parsed.target)) {
      warnings.push(`第 ${lineNo} 行含空格，被当成整路径处理：${parsed.target}（细粒度写法是「路径 : 规则」）`);
    }
  });
  return { ok: true, file: resolved.path, canonical: resolved.canonical, entries, warnings, note };
}

/**
 * 新增一条豁免。
 *
 * @param {object} options
 * @param {string} options.repoPath 仓库根
 * @param {string} options.path 相对仓库根的路径（文件或目录）
 * @param {string[]} [options.rules] 细粒度规则（如 ['readability/magic-number-smart']）；为空 = 整文件/整目录豁免
 * @param {string} [options.reason] 理由（强烈建议写：半年后要靠它判断能不能删）
 * @param {boolean} [options.dryRun=true] 默认只预演
 */
export function addAuditIgnore({ repoPath = '', path: targetPath = '', rules = [], reason = '', dryRun = true } = {}) {
  const target = normalizeTarget(targetPath);
  if (!target) return { ok: false, error: 'path 必填（相对仓库根的路径）' };

  const ruleList = (Array.isArray(rules) ? rules : String(rules || '').split(','))
    .map((item) => String(item).trim())
    .filter(Boolean);
  const badRule = ruleList.find((rule) => !SCOPED_SEGMENT.test(rule));
  if (badRule) {
    return { ok: false, error: `规则名不合法：${badRule}（应形如 slot/rule，如 readability/magic-number-smart）` };
  }

  const file = join(repoPath, AUDIT_IGNORE_CANONICAL);
  const resolved = resolveAuditIgnore(repoPath);
  const existing = resolved?.path === file ? readLines(file) : [];
  const note = describeAuditIgnoreSource(resolved);

  // 已有同一路径 → 合并规则而不是再写一行（否则两份豁免各自为政，改了一处不生效）
  let mergedInto = 0;
  let changed = false;
  const nextLines = existing.map((rawLine, index) => {
    const parsed = parseLine(rawLine);
    if (parsed.kind === 'blank' || parsed.kind === 'comment') return rawLine;
    if (normalizeTarget(parsed.target) !== target) return rawLine;
    mergedInto = index + 1;
    if (!ruleList.length) return rawLine; // 已有整路径豁免，无需再加细粒度
    const merged = [...new Set([...(parsed.rules || []), ...ruleList])];
    changed = true;
    const keptReason = parsed.reason || reason;
    return `${target} : ${merged.join(',')}${keptReason ? ` # ${keptReason}` : ''}`;
  });

  if (!mergedInto) {
    // 追加：保持文件尾部有换行，避免与下一行粘连
    if (nextLines.length && String(nextLines[nextLines.length - 1]).trim() !== '') nextLines.push('');
    if (ruleList.length) {
      // 细粒度档：引擎会剥离行尾 `# 理由`，所以理由可以写在行内
      nextLines.push(`${target} : ${ruleList.join(',')}${reason ? ` # ${reason}` : ''}`);
    } else {
      // 整路径档：**行内不能写理由**。gitignore 语法只在行首认注释，
      //   写成 `dist/ # 构建产物` 会让引擎把整个串当路径，豁免静默失效（实测如此）。
      //   理由改写到上一行注释。
      if (reason) nextLines.push(`# ${target} — ${reason}`);
      nextLines.push(target);
    }
    changed = true;
  }

  if (!reason && !mergedInto) {
    // 不是错误，但值得提示：没有理由的豁免半年后无法判断能否删除
  }
  const payload = { ok: true, file, target, rules: ruleList, merged: mergedInto > 0, changed, note };
  if (dryRun !== false) return { ...payload, dryRun: true, preview: nextLines.join('\n') };
  writeAtomic(file, `${nextLines.join('\n').replace(/\n+$/, '')}\n`);
  return { ...payload, dryRun: false };
}

/**
 * 删除某路径的豁免（整条移除，含其细粒度规则）。
 * 按目标路径匹配，不按行号——行号会因增删漂移，按行号删很容易删错行。
 */
export function removeAuditIgnore({ repoPath = '', path: targetPath = '', dryRun = true } = {}) {
  const target = normalizeTarget(targetPath);
  if (!target) return { ok: false, error: 'path 必填' };
  const resolved = resolveAuditIgnore(repoPath);
  if (!resolved) return { ok: true, removed: 0, note: '没有豁免文件，无需删除' };
  const lines = readLines(resolved.path);
  const kept = [];
  let removed = 0;
  for (const rawLine of lines) {
    const parsed = parseLine(rawLine);
    if (parsed.kind === 'blank' || parsed.kind === 'comment') { kept.push(rawLine); continue; }
    if (normalizeTarget(parsed.target) === target) { removed += 1; continue; }
    kept.push(rawLine);
  }
  const payload = { ok: true, file: resolved.path, target, removed };
  if (dryRun !== false) return { ...payload, dryRun: true, preview: kept.join('\n') };
  if (!removed) return { ...payload, dryRun: false };
  writeAtomic(resolved.path, `${kept.join('\n').replace(/\n+$/, '')}\n`);
  return { ...payload, dryRun: false };
}

/**
 * 校验豁免文件：格式能否被引擎正确解析、有无重复、有无更该修规则而不是豁免的迹象。
 * 只读，不改文件。
 */
export function checkAuditIgnore({ repoPath = '' } = {}) {
  const listed = listAuditIgnore({ repoPath });
  const resolved = resolveAuditIgnore(repoPath);
  const issues = [...listed.warnings];
  if (resolved && !resolved.canonical) {
    issues.unshift(`文件名不是标准名：${resolved.name}（标准名 ${AUDIT_IGNORE_CANONICAL}）`);
  }
  if (resolved?.rejected?.length) {
    issues.unshift(`存在多余文件 ${resolved.rejected.join('、')}，未被读取`);
  }
  const missingReason = listed.entries.filter((entry) => !entry.reason).map((entry) => `第 ${entry.line} 行：${entry.target}`);
  if (missingReason.length) issues.push(`以下条目没有写理由：${missingReason.join('；')}`);
  return { ok: issues.length === 0, file: listed.file, entries: listed.entries, issues };
}

/**
 * 把误拼文件的内容搬进标准名（`.adultignore` → `.auditignore`）。
 * 只做「合并搬运 + 保留原文件为 .bak」；不删除原文件（删文件是不可逆操作，交给使用者）。
 */
export function migrateAuditIgnore({ repoPath = '', dryRun = true } = {}) {
  const resolved = resolveAuditIgnore(repoPath);
  if (!resolved) return { ok: false, error: '没有找到任何豁免文件' };
  if (resolved.canonical) {
    return { ok: true, migrated: false, note: `已经是标准名 ${AUDIT_IGNORE_CANONICAL}，无需迁移` };
  }
  const canonicalPath = join(repoPath, AUDIT_IGNORE_CANONICAL);
  const canonicalLines = readLines(canonicalPath);
  const aliasText = readFileSync(resolved.path, 'utf8');
  const merged = `${canonicalLines.join('\n').replace(/\n+$/, '')}${canonicalLines.length ? '\n' : ''}${aliasText.replace(/\n+$/, '')}\n`;
  const payload = { ok: true, migrated: true, from: resolved.name, to: AUDIT_IGNORE_CANONICAL };
  if (dryRun !== false) return { ...payload, dryRun: true, preview: merged };
  writeAtomic(canonicalPath, merged);
  // 原文件改名保留（可恢复），而不是删除
  const backup = `${resolved.path}.bak-${Date.now()}`;
  renameSync(resolved.path, backup);
  return { ...payload, dryRun: false, backup };
}

/** 别名清单（供 CLI/工具展示「支持哪些误拼」）。 */
export const SUPPORTED_ALIASES = AUDIT_IGNORE_ALIASES;
