// dsh-skip-i18n: 本文件为规则实现，输出文案硬编码中文为产品行为（无 i18n 需求）
/**
 * 检查层 · 硬编码绝对路径精筛（paths 槽位 / astConfirmKind: "hardcoded-abs-path"）
 *
 * 为什么需要精筛（正则做不到的两件事）：
 *   ① **可访问性判断**——同一个绝对路径在本机可能存在（说明是"这台机器的真实路径"，换机必失效）
 *      也可能不存在（别人机器/历史遗留写法），两者的处置不同，只有 fs 才能判断；
 *   ② **相对路径换算**——把绝对路径换算成相对该文件所在目录的路径（修复时的替换基准），
 *      供修复时直接替换；这需要文件路径上下文。
 *
 * 与正则的分工（引擎既有形态）：规则的 patterns 只做**初筛**（跨系统字面量形状），
 *   本模块给出**允许报出的行号集合**（allow 语义）+ 行号→详情（供 finding message 用）。
 *
 * 唯一实现声明：本模块是"硬编码绝对路径"检测的**唯一实现**——脚本（scripts/scan-hardcoded-paths.mjs）
 *   必须调用它，不得自带第二份 PATTERNS（同一事实两份实现 ⇒ 必然分叉）。
 */
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { relative, dirname, isAbsolute, join } from 'node:path';
import { tokenize } from '../shared/tokenizer.js';

/** 跨系统硬编码绝对路径的识别（只取"像绝对路径"的形状，避免把相对路径/URL 误判）。 */
const PATH_RES = [
  // Linux / macOS：/volume1 /home /Users /var /usr /opt /tmp /dev/shm /mnt /srv /etc /root /Applications /Volumes
  //   /dev/shm 只放精确特例：整个 /dev 下多是设备文件（/dev/null 等），放开会把它们当路径扫。
  /(?:^|["'`(\s=:])(\/(?:volume\d+|home|Users|var|usr|opt|tmp|dev\/shm|mnt|srv|etc|root|Applications|Volumes)\/[^\s"'`)\]},;]*)/g,
  // Windows：C:\ 或 C:/
  /(?:^|["'`(\s=:])([A-Za-z]:[\\/][^\s"'`)\]},;]*)/g,
  // UNC：\\server\share\...
  /(?:^|["'`(\s=:])(\\\\[A-Za-z0-9_.-]+\\[^\s"'`)\]},;]*)/g,
  // file:///...
  /(file:\/\/\/[^\s"'`)\]},;]*)/g,
];

/**
 * 命中里混入中文 / 全角标点 ⇒ **多数**是散文（说明文字、规则描述、注释里的举例），不是路径。
 * 实测两类误报都由它兜掉：
 *   ① 规则自己的描述文本被夹具引用：`/volume1/...，换机即失效）`（后面跟了中文逗号与全角括号）；
 *   ② 截图输出路径后紧跟全角括号：`/tmp/iwara-login-shots）`。
 *
 * ⚠️ 但「真实路径不含 CJK」这个假设在中文环境**不成立**：工作目录本身就可能含中文
 *   （`/volume1/.../工作区/<repo>`），那是真实存在的路径，一刀切会把它们全部漏报。
 *   所以本正则只用来**辅助判断**，最终由「是否真实存在」定夺（见 hardcodedAbsPathHits 里的组合判据）：
 *   存在 ⇒ 是路径（哪怕含中文）；不存在且含 CJK ⇒ 按散文丢弃。
 */
const PROSE_MIXED = /[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]/;

/**
 * 判断某个绝对路径是否**跨机语义一致**，因此不该当硬编码问题报。
 *
 * 两类豁免（与 audit-rules-paths.yml 里 paths/hardcoded-absolute-path 的 exceptions 对应）：
 *   ① 临时目录：`os.tmpdir()` 是跨平台常量（Linux /tmp、macOS /var/folders/…、Windows %TEMP%），
 *      写它换机也照样能用 ⇒ 不是硬编码问题。**用 tmpdir() 而不是字面 '/tmp'**：
 *      后者在 macOS/Windows 上根本不是同一个目录，拿它判断等于只对 Linux 有效。
 *   ② 系统工具目录：多候选探测是 tool-self-detection 要求的正确做法，
 *      把它当硬编码拦等于逼项目只能依赖 PATH。
 *
 * 为什么必须有这条：规则注释早就写着「已排除临时目录与系统工具目录」，
 *   但实现从没落地 ⇒ `/tmp/cache` 被报 blocker（实测：4 行样本里 /tmp 那条被拦）。
 * @param {string} raw 命中的原始路径串
 * @returns {boolean} true = 合理路径，不该报
 */
function systemPathLiteralKind(raw) {
  const p = String(raw || '').replace(/\\/g, '/');
  if (!p) return '';
  // 临时目录字面量：语义跨机一致，但**字面量不跨平台** ⇒ 该用 os.tmpdir()
  if (/^\/(tmp|var\/tmp|dev\/shm)(\/|$)/.test(p)) return 'tmp';
  // 系统工具目录字面量：该用 process.execPath / which 探测 / 环境变量
  //   含 usr/lib：`/usr/lib/node_modules/xxx` 是系统级包目录，跨机语义一致但字面量不跨平台
  //   ⇒ 归「应改用常量/探测」的 warning，不是「换机失效」的 blocker（实测：pnpm 路径被误报 blocker）。
  // 系统标准目录（配置/日志/系统工具/套件目录）：跨机语义一致、只是字面量不跨平台
  //   ⇒ 归「应改用常量/探测」的 warning，不是「换机失效」的 blocker。
  //   含 /usr/syno（NAS 系统工具）、/etc（系统配置）、/var/log 与 /var/packages（套件与日志）。
  if (/^\/(usr|etc|var|opt\/homebrew|dev\/shm)(\/|$)/.test(p)) return 'tool';
  return '';
}

/**
 * 扫描文本里的硬编码绝对路径（引擎侧唯一实现）。
 * @param {string} text 文件全文
 * @param {string} filePath 文件路径（用于换算相对路径；缺省时不做换算）
 * @returns {Array<{line:number, raw:string, accessible:boolean, relative:string, os:string}>}
 */
export function hardcodedAbsPathHits(text, filePath = '', baseDir = '') {
  const hits = [];
  // 审计传进来的 file 可能是**相对审计根**的路径（如 src/sample.mjs）⇒ 必须用 repoPath 补成绝对路径，
  //   否则 relative('src', '/tmp/x') 会算出一串 ../../（实测踩到：message 里出现 ../../../../../../tmp/…）。
  const absFile = filePath ? (isAbsolute(filePath) ? filePath : join(String(baseDir || ''), filePath)) : '';
  const lines = String(text || '').split('\n');
  lines.forEach((line, i) => {
    PATH_RES.forEach((re, idx) => {
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(line))) {
        const raw = m[1];
        if (!raw) continue;
        // 存在性先算出来：它同时决定「含 CJK 的命中是不是散文」与下面 message 的 relative 换算
        const accessible = existsSync(raw);
        // 含 CJK/全角标点且**不存在** ⇒ 散文举例（注释里写的示例），丢弃；
        //   存在 ⇒ 是真实路径（中文目录在中文环境很常见），照常参与后续判定。
        if (PROSE_MIXED.test(raw) && !accessible) continue;
        // 系统标准路径字面量（/tmp、/usr/bin…）：语义跨机一致，但**字面量不跨平台**。
        //   不当「硬编码本机路径」拦（换机不会失效），但要报「应改用系统常量」——
        //   由 paths/system-path-literal 规则消费 systemKind 分流，避免两条规则重复报同一行。
        // shell/批处理变量拼接不是字面路径（/var/packages/${PACKAGE_NAME} 之类）
        if (/\$[({]|\$[A-Za-z_]|%[A-Za-z_]+%/.test(raw)) continue;
        const systemKind = systemPathLiteralKind(raw);
        hits.push({
          line: i + 1,
          raw,
          systemKind,
          accessible,
          // 可访问才换算：不可访问的路径（别人机器/已删除）无从确定基准，只提示不改写
          relative: accessible && absFile ? relative(dirname(absFile), raw).split('\\').join('/') : '',
          os: ['posix', 'windows', 'unc', 'file-url'][idx] || 'unknown',
        });
      }
    });
  });
  return hits;
}

/**
 * astConfirmKind: "hardcoded-abs-path" 的集合取值——**本机特有路径**的行号。
 *
 * 只收 systemKind 为空的命中：`/tmp`、`/usr/bin` 这类系统标准路径语义跨机一致，
 * 换机不会失效，不属"硬编码本机路径"；它们由 systemPathLiteralLines 交给另一条规则
 * （paths/system-path-literal）报「应改用系统常量」。两条规则按 kind 分流，同一行只报一次。
 */
export function hardcodedAbsPathLines(text, filePath = '', baseDir = '') {
  // 三类「不是硬编码本机路径」的行要先剔掉：
  //   ① 路径字符串只作数据（样例常量 / 断言期望值 / fixture 字段）—— 见 hardcodedPathFixtureLines
  //   ② 整行都是注释 —— 注释里写路径示例不构成代码缺陷
  //   ③ 跨平台候选探测清单 —— 见下方 probeCandidates
  const hits = hardcodedAbsPathHits(text, filePath, baseDir);
  const dataOnlyLines = hardcodedPathFixtureLines(text);
  const commentOnly = commentOnlyLines(text);

  // 候选探测清单：同一文件内出现 ≥2 个**同名的、本机不存在的**绝对路径时，这是
  //   「按候选顺序探测运行时位置」的刻意写法（`for c in /opt/homebrew/bin/node /opt/node/bin/node …`）。
  //   候选清单必须包含各平台的绝对路径，否则探测会退化成「只认 PATH」——按「写死本机路径」报
  //   会逼人把探测改坏。
  //   判据用「同 basename + 不同目录」而不是「在数组字面量里」：这类清单在 shell 里是
  //   `for c in …` 的多行续行列表，不是 JS 数组字面量，按语法结构识别跨语言不可靠。
  //   只数「不可访问」的候选：本机真存在的那一条是实际生效位置，不该被这条判据顺带放过。
  const missingByName = new Map();
  for (const h of hits) {
    if (h.accessible) continue;
    // 刻意**不过滤 systemKind**：候选清单里的兄弟项常常一个被判成系统路径（如 /opt/homebrew/bin/node
    //   → tool）、一个不是（/opt/node/bin/node），漏掉前者就算不出「同一份清单有多个候选」。
    //   systemKind 只决定「这一行是否单独报」，不影响「它们属于同一份候选清单」这个事实。
    const baseName = String(h.raw || '').split('/').filter(Boolean).pop() || '';
    if (!baseName) continue;
    if (!missingByName.has(baseName)) missingByName.set(baseName, new Set());
    missingByName.get(baseName).add(String(h.raw || ''));
  }
  const isProbeList = [...missingByName.values()].some((paths) => paths.size >= 2);

  return new Set(
    hits
      .filter((h) => !h.systemKind)
      .filter((h) => !dataOnlyLines.has(h.line))
      .filter((h) => !commentOnly.has(h.line))
      .filter((h) => !(isProbeList && !h.accessible))
      .map((h) => h.line),
  );
}

/**
 * 整行都是注释的行号集合（行的第一个非空白 token 是注释）。
 *
 * 只判「整行注释」而不是「该行含注释」：`val p = File("/x") // 说明` 这种行里，
 *   路径仍是真实代码，必须照报——按「含注释就豁免」会把真问题放过。
 */
export function commentOnlyLines(text = '') {
  const tokens = tokenize(String(text || ''));
  const firstTokenTypeByLine = new Map();
  for (const t of tokens) {
    if (t.type === 'ws') continue;
    const endLine = Number(t.line) || 0;
    if (!endLine) continue;
    // 多行注释/块的 token.line 记为结束行，用 value 里的换行数反推起始行（与字符串同一套处理）
    const spanLines = (String(t.value).match(/\n/g) || []).length;
    const startLine = Math.max(1, endLine - spanLines);
    for (let line = startLine; line <= endLine; line++) {
      if (!firstTokenTypeByLine.has(line)) firstTokenTypeByLine.set(line, t.type);
    }
  }
  const onlyComments = new Set();
  for (const [line, type] of firstTokenTypeByLine) if (type === 'comment') onlyComments.add(line);
  return onlyComments;
}

/**
 * 会把参数当成**真实文件系统路径**使用的 callee（取「调用链首标识符」后小写比对）。
 *
 * 只收录「拿到路径就去碰文件系统」的名字；日志/断言/序列化函数刻意不收——
 *   它们是判断「这行路径只是数据」的依据。
 */
const FILE_IO_CALLEES = new Set([
  'file', 'fileinputstream', 'fileoutputstream', 'filereader', 'filewriter',
  'randomaccessfile', 'filechannel', 'paths', 'path', 'files', 'filehandler',
  'open', 'fopen', 'readfile', 'readfilesync', 'writefile', 'writefilesync',
  'createreadstream', 'createwritestream', 'readtext', 'writetext', 'readbytes',
  'writebytes', 'readlines', 'readstring', 'writestring', 'readallbytes',
  'readalllines', 'exists', 'isfile', 'isdirectory', 'mkdir', 'mkdirs',
  'createfile', 'delete', 'deleteifexists', 'listfiles', 'walk', 'unlink',
  'rmdir', 'rename', 'copyfile',
]);

/**
 * 取 `(` 处的调用链**首标识符**（小写）。`File(` → file；`Paths.get(` → paths；`a.b.c(` → a。
 * 为什么取链首而不是最后一个 ident：`Paths.get("/x")` 的最后一环是 `get`，
 *   它本身不是文件 API，真正的语义在接收者 `Paths` 上。
 */
function calleeChainHead(tokens, parenIndex) {
  let j = parenIndex - 1;
  const skipWs = () => { while (j >= 0 && (tokens[j].type === 'ws' || tokens[j].type === 'comment')) j--; };
  skipWs();
  if (j < 0 || tokens[j].type !== 'ident') return '';
  let head = String(tokens[j].value).toLowerCase();
  j--;
  skipWs();
  while (j >= 0 && tokens[j].type === 'punct' && tokens[j].value === '.') {
    j--;
    skipWs();
    if (j >= 0 && tokens[j].type === 'ident') { head = String(tokens[j].value).toLowerCase(); j--; skipWs(); }
  }
  return head;
}

/**
 * astConfirmKind 精筛 · 「路径字符串只是数据、没交给文件 API」的行号集合。
 *
 * 判据按**语义**而非目录名：同一行里的字符串字面量，若没有任何一个处在文件 API 的实参里
 *   （样例常量、断言期望值、JSON fixture 字段都是这类），这一行不构成「硬编码本机路径」。
 * 为什么不按「测试目录」降级：同一目录里既有 fixture 常量、也可能有真读文件；
 *   按目录豁免会把真问题一起放过。而在生产代码里，纯粹的路径默认值常量同样不该被报。
 *
 * 保守口径（宁可多报）：**整行所有字符串都不在文件 API 实参内**才豁免该行。
 *   只要有一个字符串被 `File(...)` / `Paths.get(...)` 之类接收，该行照报。
 *
 * 实现用 token 级而非语法树：本检查器是同步路径（树是异步资产），判定只需回答
 *   「这个字符串是否在该行某个文件 API 调用的实参内」，括号配对足够。
 */
export function hardcodedPathFixtureLines(text = '') {
  const tokens = tokenize(String(text || ''));
  const linesWithString = new Set();
  const linesInFileIo = new Set();
  const parenStack = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.type === 'punct' && t.value === '(') {
      parenStack.push(calleeChainHead(tokens, i));
      continue;
    }
    if (t.type === 'punct' && t.value === ')') { parenStack.pop(); continue; }
    if (t.type !== 'str' && t.type !== 'tmpl') continue;
    // ⚠️ token.line 是字符串的**结束行**，不是起始行：多行字符串（`"""…"""`、模板串、
    //   JSON fixture）整段只是一个 token，路径往往出现在中间几行。只按单一行号处理会两头出错——
    //   既漏掉真正含路径的那几行（继续误报），又可能把无关的收尾行误判成「仅数据」。
    //   所以用 value 里的换行数反推它覆盖的行区间，整段按同一结论处理。
    const endLine = Number(t.line) || 0;
    if (!endLine) continue;
    const spanLines = (String(t.value).match(/\n/g) || []).length;
    const startLine = Math.max(1, endLine - spanLines);
    const inFileIo = parenStack.some((callee) => FILE_IO_CALLEES.has(callee));
    for (let line = startLine; line <= endLine; line++) {
      linesWithString.add(line);
      if (inFileIo) linesInFileIo.add(line);
    }
  }
  const dataOnly = new Set();
  for (const line of linesWithString) if (!linesInFileIo.has(line)) dataOnly.add(line);
  return dataOnly;
}

/**
 * astConfirmKind: "system-path-literal" 的集合取值——系统标准路径**字面量**的行号。
 *
 * 为什么单独成规则：写 `/tmp/cache` 换机照样能跑（不是硬编码失效问题），
 *   但**字面量不跨平台**（Windows 没有 /tmp）⇒ 该用 `os.tmpdir()`；
 *   写 `/usr/bin/node` 该用 `process.execPath` 或 which 探测。
 *   所以它是「可移植性建议」，severity 用 warning，不是 blocker。
 */
export function systemPathLiteralLines(text, filePath = '', baseDir = '') {
  return new Set(
    hardcodedAbsPathHits(text, filePath, baseDir)
      .filter((h) => h.systemKind)
      .map((h) => h.line),
  );
}

/** astConfirmKind: "hardcoded-abs-path" 的行号→详情（供 finding message：可访问者附相对路径）。 */
export function hardcodedAbsPathDetail(text, filePath = '', baseDir = '') {
  const out = new Map();
  for (const h of hardcodedAbsPathHits(text, filePath, baseDir)) {
    const prev = out.get(h.line);
    // 同一行多个路径时优先展示"可访问"的那条（可操作：能直接换成相对路径）
    if (!prev || (!prev.accessible && h.accessible)) out.set(h.line, h);
  }
  return out;
}

/** 人类可读的一句话说明（可访问 ⇒ 附相对路径；不可访问 ⇒ 仅警告）。 */
export function describeHardcodedAbsPath(hit) {
  if (!hit) return '硬编码绝对路径';
  return hit.accessible && hit.relative
    ? `硬编码绝对路径 ${hit.raw}（本机可访问）⇒ 建议改为相对路径 ${hit.relative}`
    : `硬编码绝对路径 ${hit.raw}（本机不可访问，无法换算相对路径）⇒ 应改为相对路径 / path.join / 配置项传入`;
}
