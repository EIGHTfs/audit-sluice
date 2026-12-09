/**
 * dsh-git-push — 两个此前零行为测试的树化判据（2026-11-13 补）
 *
 * 为什么补：`paths/hardcoded-absolute-path` 与 `performance/loop-full-rewrite-call` 这两个
 *   astConfirmKind 在规则 yml 里声明了，但**没有任何测试断言它们「真命中会报 / 误报不会报」**。
 *   零覆盖状态下调整判定逻辑不会变红，将来若把审计引擎重写，也没有等价性标尺。
 *
 * 每个判据都给「真命中」与「不该报」两侧，且都覆盖实现里明确写到的排除条件。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { hardcodedAbsPathHits, hardcodedAbsPathLines, systemPathLiteralLines } from '../lib/checks/hardcoded-path.js';
import { loopFullRewriteCallLines } from '../lib/ast/perf.js';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir, homedir } from 'node:os';
import { join } from 'node:path';

// ---------- hardcoded-abs-path ----------

test('hardcoded-abs-path：Linux 绝对路径字面量真命中（4 种形态都识别）', () => {
  // 用 String.raw 避免 JS 转义与实现里的反斜杠语义互相干扰（首版就栽在这上面）
  const text = [
    String.raw`const a = '/volume1/data/x.json';`,
    String.raw`const b = 'C:\Users\me\y.json';`,
    String.raw`const c = '\\server\share\z.json';`,
    String.raw`const d = 'file:///tmp/w.json';`,
  ].join('\n');
  // 形状识别：4 种写法都必须被正则认出（这一层与「报不报」无关）
  const hits = hardcodedAbsPathHits(text);
  assert.ok(hits.length >= 4, `四种形态都应命中（实际 ${hits.length} 条：${hits.map((h) => h.os).join(',')}）`);
  const kinds = new Set(hits.map((h) => h.os));
  for (const k of ['posix', 'windows', 'unc', 'file-url']) assert.ok(kinds.has(k), `应识别 ${k} 形态`);

  // 报出口径：路径只作为**数据**（常量默认值 / 断言期望值 / fixture 字段）时不报——
  //   这类写法不参与文件系统操作，换机不会失效，报出来只会制造逐条核实的噪音
  assert.deepEqual([...hardcodedAbsPathLines(text)], [], '仅作为数据的路径字面量不报');

  // 对照：同一个字面量一旦交给文件 API，必须照报（否则只是把误报换成了漏报）
  const ioText = [
    String.raw`const a = readFileSync('/volume1/data/x.json');`,
    String.raw`const b = File('C:\Users\me\y.json');`,
    String.raw`const c = Paths.get('/volume1/other.json');`,
  ].join('\n');
  assert.deepEqual([...hardcodedAbsPathLines(ioText)].sort((x, y) => x - y), [1, 2, 3],
    '真做文件 IO 的三行都必须报');
});

test('hardcoded-abs-path：相对路径 / path.join 写法不该报', () => {
  const text = [
    "const a = './x.json';",
    "const b = '../y.json';",
    "const c = path.join(base, 'z.json');",
    "const d = join(os.tmpdir(), 'w.json');",
  ].join('\n');
  assert.equal(hardcodedAbsPathHits(text).length, 0, '相对路径与 path.join 都不含绝对路径字面量');
});

test('hardcoded-abs-path：散文举例（混入中文/全角标点）不该报 —— 实现里 PROSE_MIXED 的守点', () => {
  // 实测两类误报都由它兜掉：规则描述被夹具引用、截图路径后紧跟全角括号
  const text = [
    "// 规则说明：/volume1/data/x.json，换机即失效）",
    "// 日志输出：/tmp/iwara-login-shots）",
  ].join('\n');
  assert.equal(hardcodedAbsPathHits(text).length, 0, '含 CJK / 全角标点的命中应直接丢弃，不是「只警告」');
});

test('hardcoded-abs-path：accessible 区分本机可访问与不可访问（前者附相对路径，后者不换算）', () => {
  // 必须用**真实存在**的路径才能测「可访问」分支 —— 首版我用了不存在的 /tmp/xxx 却断言 true，属测试逻辑错
  // 不能用 tmpdir()：临时目录现在被豁免（跨机语义一致），用它造样本测不到「应报」分支
  // 基准目录必须**不含 CJK**：PROSE_MIXED 会把含中文的命中当散文丢弃（引擎既有设计），
  //   用 cwd（.../工作区/...）造样本会让本用例假失败。homedir 不含中文且不在豁免白名单里。
  const realDir = mkdtempSync(join(homedir(), '.dsh-hcp-'));
  // 必须真的建出那个文件：existsSync 查的是**完整文件路径**，只建目录会判不可访问
  writeFileSync(join(realDir, 'x.json'), '');
  try {
    // PATH_RES 要求 /tmp/ 后仍有内容，所以拿 mkdtemp 出来的真实目录路径
    const text = [
      `const here = '${realDir}/x.json';`,
      "const gone = '/volume1/definitely-not-exists-xyz/q.json';",
    ].join('\n');
    const hits = hardcodedAbsPathHits(text, join(realDir, 'sample.mjs'), realDir);
    const here = hits.find((h) => h.raw.startsWith(realDir));
    const gone = hits.find((h) => h.raw.startsWith('/volume1/definitely-not-exists-xyz'));
    assert.equal(here?.accessible, true, '真实存在的目录应判可访问');
    assert.ok(here?.relative, '可访问时应换算相对路径');
    assert.equal(gone?.accessible, false, '不存在的路径判不可访问');
    assert.equal(gone?.relative, '', '不可访问时不换算（无基准）');
  } finally { rmSync(realDir, { recursive: true, force: true }); }
});

// ---------- loop-full-rewrite-call ----------

test('loop-full-rewrite-call：循环里调用「整份重写文件」的函数真命中', () => {
  const text = [
    'function saveAll(list) {',
    "  writeFileSync('index.json', JSON.stringify(list));",
    '}',
    'for (const item of items) {',
    '  saveAll(item);',
    '}',
  ].join('\n');
  const lines = loopFullRewriteCallLines(text);
  assert.equal(lines.size, 1, '循环体内那次调用应命中');
  assert.ok(lines.has(5), `命中行应为 5（实际 ${[...lines]})`);
});

test('loop-full-rewrite-call：同样的调用在循环外不该报', () => {
  const text = [
    'function saveAll(list) {',
    "  writeFileSync('index.json', JSON.stringify(list));",
    '}',
    'saveAll(items);',
  ].join('\n');
  assert.equal(loopFullRewriteCallLines(text).size, 0, '不在循环里不算「每轮重写」');
});

test('loop-full-rewrite-call：循环里调的函数不含整份重写（无 writeFileSync+JSON.stringify）不该报', () => {
  const text = [
    'function pushOne(item) {',
    '  list.push(item);',
    '}',
    'for (const item of items) {',
    '  pushOne(item);',
    '}',
  ].join('\n');
  assert.equal(loopFullRewriteCallLines(text).size, 0, '只改内存不落盘，不是本规则的目标形态');
});

// ── 临时目录/系统工具目录豁免（2026-11-18 修：注释说排除了但实现从没落地）──
test('系统标准路径字面量：报 warning 归 system-path-literal，不归 hardcoded-absolute-path', () => {
  // 语义：/tmp 换机照样能跑（不是硬编码失效），但字面量不跨平台（Windows 无 /tmp）
  //   ⇒ 报「应改用 os.tmpdir()」的可移植性建议，severity=warning，不是 blocker。
  const text = [
    "const a = '/tmp/cache';",
    "const b = '/var/tmp/keep';",
    "const c = '/dev/shm/mem';",
    "const d = '/usr/bin/node';",
    "const e = '/usr/local/bin/git';",
    "const f = '/opt/homebrew/bin/brew';",
  ].join('\n');
  const hits = hardcodedAbsPathHits(text);
  assert.equal(hits.length, 6, '六个字面量都要被识别');
  assert.ok(hits.every((h) => h.systemKind), '全部应带 systemKind（tmp/tool）');
  assert.equal(hardcodedAbsPathLines(text).size, 0, '不该归 hardcoded-absolute-path（那是换机失效类）');
  assert.equal(systemPathLiteralLines(text).size, 6, '应全部归 system-path-literal');
});

test('用常量写法不报：os.tmpdir() / path.join(__dirname) 都不是字面量', () => {
  const text = [
    "const a = join(tmpdir(), 'x');",
    "const b = path.join(__dirname, 'rel');",
  ].join('\n');
  assert.equal(hardcodedAbsPathHits(text).length, 0, '常量写法没有绝对路径字面量');
});

test('系统工具目录字面量同样归 system-path-literal（建议 process.execPath / which 探测）', () => {
  const text = [
    "const a = '/usr/bin/node';",
    "const b = '/usr/local/bin/git';",
    "const c = '/opt/homebrew/bin/brew';",
  ].join('\n');
  const hits = hardcodedAbsPathHits(text);
  assert.equal(hits.length, 3);
  assert.ok(hits.every((h) => h.systemKind === 'tool'), '工具目录应标 systemKind=tool');
  assert.equal(systemPathLiteralLines(text).size, 3);
  assert.equal(hardcodedAbsPathLines(text).size, 0, '不该归换机失效类');
});

test('/var/packages 不豁免：套件目录既可能装工具也可能装业务数据', () => {
  const text = "const p = '/var/packages/App/target/data.json';";
  assert.equal(hardcodedAbsPathHits(text).length, 1,
    'NAS 套件安装目录不当白名单（否则业务硬编码一起放过）');
});

test('真实硬编码路径仍要报：/volume1、/home、/Users', () => {
  const text = [
    "const a = '/volume1/data/x';",
    "const b = '/home/user/y';",
    "const c = '/Users/me/z';",
  ].join('\n');
  assert.equal(hardcodedAbsPathHits(text).length, 3, '这些换机就失效，必须报');
});

test('临时目录前缀不能过宽：/tmpfoo 不是临时目录', () => {
  const text = "const a = '/tmpfoo/data';";
  assert.equal(hardcodedAbsPathHits(text).length, 0,
    '/tmpfoo 不匹配 /tmp 前缀正则（要求后面是 / 或结尾）⇒ 但它也不在 PATH_RES 白名单里，故不报');
});

test('hardcoded-abs-path：中文路径按「是否存在」定夺，不是一律丢弃', async () => {
  const { join } = await import('node:path');
  const { existsSync } = await import('node:fs');

  // ① 机制层（与运行环境无关）：真实存在的中文路径必须**进入 hits**，不被 PROSE_MIXED 丢弃。
  //   这里用 /tmp 前缀只为拿到一个「能真实创建」的目录，判的是 hits 层；
  //   /tmp 属系统标准路径（由 paths/system-path-literal 管），所以不断言 lines 层。
  const { mkdtempSync, writeFileSync, mkdirSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const base = mkdtempSync(join(tmpdir(), 'audit-cn-'));
  const cnDir = join(base, '工作区');
  mkdirSync(cnDir);
  const cnFile = join(cnDir, '样本.json');
  writeFileSync(cnFile, '{}');
  const hits = hardcodedAbsPathHits(`const p = File("${cnFile}");`);
  assert.equal(hits.length, 1, '存在的中文路径必须被识别为路径，不能因含 CJK 直接丢弃');
  assert.equal(hits[0].accessible, true);

  // ② 端到端（本机仓库路径本身含中文时才有意义）：它出现在 lines 层
  const repoRoot = process.cwd();
  const repoFile = join(repoRoot, 'package.json');
  if (/[\u4e00-\u9fff]/.test(repoFile) && existsSync(repoFile)) {
    assert.deepEqual([...hardcodedAbsPathLines(`const p = File("${repoFile}");`)], [1],
      '本机仓库路径含中文且真实存在，必须被报（这正是修复前漏掉的那类）');
  }

  // ③ 不存在的中文路径 ⇒ 仍按散文/示例丢弃（保持原判据意图，避免把注释里的举例变成噪音）
  assert.deepEqual([...hardcodedAbsPathLines('const q = "/volume1/不存在的中文目录/file.json";')], [],
    '不存在的中文路径无法证明是真实路径，按散文丢弃');

  // ④ 注释里的中文路径示例 ⇒ 不报（整行注释本来就不参与判定）
  assert.deepEqual([...hardcodedAbsPathLines('// 示例：/volume1/xxx/工作区/某目录，换机即失效')], [],
    '注释里的路径示例不报');
});
