// dsh-skip-complexity: 文件名解析器本体（别名清单 + 优先级 + 提示文案三段直连，无嵌套分支）
/**
 * `.auditignore` 的定位与「文件名拼错」检测。
 *
 * 为什么需要单独一层：文件名是豁免机制的**唯一入口**，拼错就完全读不到，
 *   而引擎不会报错——实测有项目把文件写成 `.adultignore`（adult=成人 / audit=审计，
 *   差三个字母），内容格式完全正确、豁免却一条都没生效，用户只能以为「这个机制坏了」。
 *   静默失败比报错更糟：报错至少知道该改什么。
 *
 * 策略：
 *   · 标准名 `.auditignore` 优先（两个文件同时存在时以它为准，避免「改哪个才生效」的歧义）；
 *   · 查找不到标准名时接受几个**高频手误**变体，让误拼的项目立刻可用；
 *   · 但**必须如实告知「你用的不是标准名」**——否则等于把拼写错误长期固化，
 *     将来换工具或换版本又会静默失效。
 *
 * 刻意不做模糊匹配（如 Levenshtein 距离）：豁免文件决定「哪些问题被放过」，
 *   认错一个近似名会把本该报的问题藏起来，代价远大于让人改个文件名。
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';

export const AUDIT_IGNORE_CANONICAL = '.auditignore';

/** 高频误拼变体（按常见程度排序）。只收「人类手误」形态。 */
export const AUDIT_IGNORE_ALIASES = Object.freeze([
  '.adultignore', // audit → adult
  '.audit-ignore', // 多打一个连字符
  '.auditIgnore', // 误用驼峰
  '.auditignor', // 少打结尾的 e
]);

/**
 * 解析仓库根的豁免文件。
 *
 * @param {string} root 仓库根
 * @returns {{path:string,name:string,canonical:boolean,rejected?:string[]}|null}
 *   null = 没有任何豁免文件；
 *   canonical=false = 用的是误拼变体（调用方应把 describeAuditIgnoreSource 的提示透出去）；
 *   rejected = 标准名存在时，发现但未采用的变体（同样应当提示，避免两份文件各自为政）。
 */
export function resolveAuditIgnore(root) {
  if (!root) return null;
  const canonicalPath = join(root, AUDIT_IGNORE_CANONICAL);
  const presentAliases = AUDIT_IGNORE_ALIASES
    .map((name) => ({ name, path: join(root, name) }))
    .filter((item) => existsSync(item.path));
  if (existsSync(canonicalPath)) {
    return presentAliases.length
      ? { path: canonicalPath, name: AUDIT_IGNORE_CANONICAL, canonical: true, rejected: presentAliases.map((item) => item.name) }
      : { path: canonicalPath, name: AUDIT_IGNORE_CANONICAL, canonical: true };
  }
  if (presentAliases.length) {
    return { path: presentAliases[0].path, name: presentAliases[0].name, canonical: false };
  }
  return null;
}

/**
 * 给报告/工具展示的来源说明。无异常返回空串（不制造噪音）。
 * @param {ReturnType<typeof resolveAuditIgnore>} resolved
 */
export function describeAuditIgnoreSource(resolved) {
  if (!resolved) return '';
  if (!resolved.canonical) {
    return `豁免文件用的是非标准名 ${resolved.name}，已按它读取；标准名是 ${AUDIT_IGNORE_CANONICAL}`
      + `（建议改名：换工具或换版本时非标准名可能不再被识别）`;
  }
  if (resolved.rejected?.length) {
    return `同时存在 ${resolved.rejected.join('、')}，以 ${AUDIT_IGNORE_CANONICAL} 为准；其余文件未被读取`;
  }
  return '';
}

/** 只取路径（绝大多数调用点只需要它）。 */
export function resolveAuditIgnorePath(root) {
  return resolveAuditIgnore(root)?.path || '';
}
