#!/usr/bin/env node
// dsh-skip-i18n: CLI 输出硬编码中文为产品行为（无 i18n 需求）
/**
 * scan-version.mjs — 版本一致性校验
 *
 * 本包的版本事实源是 **package.json**（没有 lib/self 那一层），因此校验三处：
 *   1) package.json 的 version（唯一事实源）
 *   2) cli.mjs HELP 首行用 `v${VERSION}` 模板（模板渲染，不在源码里写死版本号）
 *   3) CHANGELOG.md 里有该版本的条目（发版后必须留记录）
 * 任一不一致 → exit 1（版本漂移拦截）。
 *
 * 用法：node scripts/scan-version.mjs [--json]
 */
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const json = process.argv.includes('--json');

/** 语义化版本比较（只用于「CHANGELOG 最新条目是否等于当前版本」这类等值判断，故只做解析）。 */
function parseVersion(text) {
  const m = /^(\d+)\.(\d+)\.(\d+)/.exec(String(text || '').trim());
  return m ? { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]) } : null;
}

/** 从 CHANGELOG 取最新一条 `## x.y.z` 版本条目。 */
function latestChangelogVersion(text) {
  const m = /^##\s+(\d+\.\d+\.\d+)/m.exec(String(text || ''));
  return m ? m[1] : '';
}

function main() {
  const errors = [];

  // 1) package.json —— 本包唯一版本事实源
  let pkgVersion = '';
  try {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
    pkgVersion = String(pkg.version || '');
    if (!parseVersion(pkgVersion)) errors.push(`package.json version 不是合法语义化版本：${pkgVersion || '(空)'}`);
  } catch (e) {
    errors.push(`读 package.json 失败: ${e?.message || e}`);
  }

  // 2) CLI 入口必须用 v${VERSION} 模板，而不是写死版本号
  //    写死的话每次发版都要记得改这里，漏改就会 HELP 显示旧版本（而且没人会发现）
  const cliPath = join(ROOT, 'cli.mjs');
  let cliUsesTemplate = false;
  if (!existsSync(cliPath)) {
    errors.push('找不到 cli.mjs');
  } else {
    try {
      const text = readFileSync(cliPath, 'utf8');
      cliUsesTemplate = text.includes('v${VERSION}');
      if (!cliUsesTemplate) errors.push('cli.mjs HELP 未引用 v${VERSION} 模板（应在 HELP 首行 <CLI名> v${VERSION}）');
      // 反向检查：源码里不该出现写死的当前版本号（模板之外的重复表达必然漂移）
      if (pkgVersion && text.includes(`v${pkgVersion}`)) {
        errors.push(`cli.mjs 里写死了当前版本号 v${pkgVersion}——应改用 v\${VERSION} 模板`);
      }
    } catch (e) {
      errors.push(`读 cli.mjs 失败: ${e?.message || e}`);
    }
  }

  // 3) CHANGELOG 必须有当前版本的条目
  const changelogPath = join(ROOT, 'CHANGELOG.md');
  let changelogVersion = '';
  if (!existsSync(changelogPath)) {
    errors.push('找不到 CHANGELOG.md');
  } else {
    try {
      changelogVersion = latestChangelogVersion(readFileSync(changelogPath, 'utf8'));
      if (!changelogVersion) {
        errors.push('CHANGELOG.md 未找到任何 `## x.y.z` 版本条目');
      } else if (pkgVersion && changelogVersion !== pkgVersion) {
        errors.push(`CHANGELOG.md 最新条目 ${changelogVersion} 与 package.json ${pkgVersion} 不一致——发版后须补该版本条目`);
      }
    } catch (e) {
      errors.push(`读 CHANGELOG.md 失败: ${e?.message || e}`);
    }
  }

  const ok = errors.length === 0;
  if (json) {
    console.log(JSON.stringify({ ok, pkgVersion, changelogVersion, cliUsesTemplate, errors }, null, 2));
  } else {
    console.log(`版本一致性 ${ok ? '✅' : '❌'}: package.json=${pkgVersion || '未找到'} / CHANGELOG=${changelogVersion || '未找到'} / cli 用 v\${VERSION} 模板=${cliUsesTemplate}`);
    for (const e of errors) console.error(`  ✗ ${e}`);
    if (!ok) console.error('\n修法：以 package.json 为单一事实源，同步 CHANGELOG 条目；CLI 用 v${VERSION} 模板渲染');
  }
  process.exitCode = ok ? 0 : 1;
}

main();
