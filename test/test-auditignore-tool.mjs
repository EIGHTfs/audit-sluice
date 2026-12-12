/**
 * `.auditignore` 定位 + 工具化读写
 *
 * 这组测试的核心不是「函数能跑」，而是**闭环**：
 *   工具写出的文件，引擎必须能按同一口径读回。
 *   实测踩过两次反例——
 *     ① 整路径档写成 `dist/ # 理由`：gitignore 只在行首认注释，引擎会把整串当路径，豁免静默失效；
 *     ② 理由写在上一行注释里，而解析只读行内：check 误报「没写理由」。
 *   两者都是「写和读用了两套口径」，所以两个方向都要断言。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { AUDIT_IGNORE_CANONICAL, describeAuditIgnoreSource, resolveAuditIgnore } from '../lib/engine/auditignore-path.js';
import {
  addAuditIgnore, checkAuditIgnore, listAuditIgnore, migrateAuditIgnore, removeAuditIgnore,
} from '../lib/exempt/auditignore-tool.js';
import { splitAuditIgnore } from '../lib/engine/auditignore-rules.js';

const makeRepo = () => mkdtempSync(join(tmpdir(), 'audit-ignore-'));
const cleanup = (dir) => { try { rmSync(dir, { recursive: true, force: true }); } catch { /* 忽略 */ } };

/* ───────── 一、文件名定位 ───────── */

test('标准名优先：同时存在 .auditignore 与误拼变体时用标准名，并报告多余文件', () => {
  const repo = makeRepo();
  try {
    writeFileSync(join(repo, AUDIT_IGNORE_CANONICAL), 'dist/\n');
    writeFileSync(join(repo, '.adultignore'), 'old/\n');
    const r = resolveAuditIgnore(repo);
    assert.equal(r.name, AUDIT_IGNORE_CANONICAL);
    assert.equal(r.canonical, true);
    assert.deepEqual(r.rejected, ['.adultignore']);
    assert.match(describeAuditIgnoreSource(r), /以 .auditignore 为准/);
  } finally { cleanup(repo); }
});

test('误拼变体可用但必须明说：只能拿到非标准名时必须提示改名', () => {
  const repo = makeRepo();
  try {
    writeFileSync(join(repo, '.adultignore'), 'dist/\n');
    const r = resolveAuditIgnore(repo);
    assert.equal(r.name, '.adultignore');
    assert.equal(r.canonical, false, '必须标成非标准名，否则会把拼写错误长期固化');
    assert.match(describeAuditIgnoreSource(r), /非标准名|建议改名/);
  } finally { cleanup(repo); }
});

test('没有任何豁免文件时返回 null（不制造空文件）', () => {
  const repo = makeRepo();
  try {
    assert.equal(resolveAuditIgnore(repo), null);
    assert.equal(describeAuditIgnoreSource(null), '');
  } finally { cleanup(repo); }
});

/* ───────── 二、写入后引擎必须读得回 ───────── */

test('整路径豁免：理由写到上一行注释，引擎解析出的路径不含理由', () => {
  const repo = makeRepo();
  try {
    addAuditIgnore({ repoPath: repo, path: 'dist/', reason: '构建产物', dryRun: false });
    const text = readFileSync(join(repo, AUDIT_IGNORE_CANONICAL), 'utf8');
    assert.match(text, /^# dist\/ — 构建产物$/m, '理由应在行首注释里');
    assert.match(text, /^dist\/$/m, '路径行本身不能带行内 #');
    // 反向：引擎看到的是纯路径，不是 "dist/ # 构建产物"
    const split = splitAuditIgnore(text);
    assert.ok(split.wholeText.includes('dist/'), '引擎应能看到 dist/');
    assert.ok(!/dist\/ #/.test(split.wholeText), '引擎不该看到行内理由');
  } finally { cleanup(repo); }
});

test('细粒度豁免：行内理由被引擎正确剥离为 reason', () => {
  const repo = makeRepo();
  try {
    addAuditIgnore({ repoPath: repo, path: 'lib/x.js', rules: ['readability/magic-number-smart'], reason: '参数表', dryRun: false });
    const split = splitAuditIgnore(readFileSync(join(repo, AUDIT_IGNORE_CANONICAL), 'utf8'));
    assert.equal(split.scoped.length, 1);
    assert.equal(split.scoped[0].filePattern, 'lib/x.js');
    assert.deepEqual(split.scoped[0].rulePatterns, ['readability/magic-number-smart']);
    assert.equal(split.scoped[0].reason, '参数表', '行内理由应被剥离成独立字段');
  } finally { cleanup(repo); }
});

test('理由写在注释里时，list/check 必须能回读（不能误报没写理由）', () => {
  const repo = makeRepo();
  try {
    addAuditIgnore({ repoPath: repo, path: 'dist/', reason: '构建产物', dryRun: false });
    const listed = listAuditIgnore({ repoPath: repo });
    assert.equal(listed.entries[0].reason, '构建产物', '理由在上一行注释里也要能读回');
    const checked = checkAuditIgnore({ repoPath: repo });
    assert.equal(checked.ok, true, `check 不该报缺理由：${JSON.stringify(checked.issues)}`);
  } finally { cleanup(repo); }
});

/* ───────── 三、增删语义 ───────── */

test('同一路径重复 add 合并规则，不写第二行', () => {
  const repo = makeRepo();
  try {
    addAuditIgnore({ repoPath: repo, path: 'lib/x.js', rules: ['readability/a'], dryRun: false });
    const second = addAuditIgnore({ repoPath: repo, path: 'lib/x.js', rules: ['readability/b'], dryRun: false });
    assert.equal(second.merged, true);
    const entries = listAuditIgnore({ repoPath: repo }).entries;
    assert.equal(entries.length, 1, '不能出现两行各自为政');
    assert.deepEqual(entries[0].rules.sort(), ['readability/a', 'readability/b']);
  } finally { cleanup(repo); }
});

test('remove 按路径整条删除（不是按行号）', () => {
  const repo = makeRepo();
  try {
    addAuditIgnore({ repoPath: repo, path: 'a/', reason: 'x', dryRun: false });
    addAuditIgnore({ repoPath: repo, path: 'b/', reason: 'y', dryRun: false });
    const r = removeAuditIgnore({ repoPath: repo, path: 'a/', dryRun: false });
    assert.equal(r.removed, 1);
    assert.deepEqual(listAuditIgnore({ repoPath: repo }).entries.map((e) => e.target), ['b/']);
  } finally { cleanup(repo); }
});

test('非法规则名被拒绝（形如 slot/rule，否则整行会退化成文件豁免）', () => {
  const repo = makeRepo();
  try {
    const r = addAuditIgnore({ repoPath: repo, path: 'x.js', rules: ['not-a-rule'], dryRun: true });
    assert.equal(r.ok, false);
    assert.match(r.error, /不合法/);
    assert.equal(existsSync(join(repo, AUDIT_IGNORE_CANONICAL)), false, '被拒时不该建文件');
  } finally { cleanup(repo); }
});

test('默认 dryRun：不写盘', () => {
  const repo = makeRepo();
  try {
    const r = addAuditIgnore({ repoPath: repo, path: 'dist/' });
    assert.equal(r.dryRun, true);
    assert.equal(existsSync(join(repo, AUDIT_IGNORE_CANONICAL)), false);
  } finally { cleanup(repo); }
});

/* ───────── 四、迁移 ───────── */

test('migrate：把误拼文件内容搬进标准名，原文件改名保留而非删除', () => {
  const repo = makeRepo();
  try {
    writeFileSync(join(repo, '.adultignore'), '# 旧清单\ndist/\n');
    const preview = migrateAuditIgnore({ repoPath: repo, dryRun: true });
    assert.equal(preview.migrated, true);
    assert.equal(existsSync(join(repo, AUDIT_IGNORE_CANONICAL)), false, '预演不写盘');

    const done = migrateAuditIgnore({ repoPath: repo, dryRun: false });
    assert.equal(done.migrated, true);
    const text = readFileSync(join(repo, AUDIT_IGNORE_CANONICAL), 'utf8');
    assert.match(text, /dist\//, '旧内容应搬到标准名');
    assert.equal(existsSync(done.backup), true, '原文件改名保留（可恢复），不直接删除');
    assert.equal(existsSync(join(repo, '.adultignore')), false, '原名应已迁走，避免两份文件各自为政');
  } finally { cleanup(repo); }
});
