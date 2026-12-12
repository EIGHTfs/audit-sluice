---
name: audit-quickstart
description: audit-sluice 三分钟上手：跑出第一次审计、读懂结果、决定是否拦截、用豁免只兜真误报。处理「审计包怎么用」「第一次跑审计」「审计结果怎么看」「blocked 是什么意思」「要不要写豁免」类请求时加载。
whenToUse: 第一次使用审计引擎，或需要向他人解释「这个包怎么用、输出怎么读」时。
generatedBy: global:deepseek-v4.1-flash
---

# audit-sluice 快速上手

## 先记住我

- 审计引擎是**代码管道**，不是建议清单：它给结论（拦 / 不拦）、给评分、给可复现的规则 ID。
- **`summary.blocker` 与 `blocked` 数组是同一口径**（都只算未豁免项）。判断是否拦截，看这两个中的任意一个都行，值必然一致。
- 豁免（`.auditignore`）只用于**兜误报**，不用来绕过真问题。真问题该改代码。

## 一、三分钟跑出第一次审计

### 方式 A：CLI（不依赖任何宿主）

```bash
node cli.mjs audit --repo <仓库绝对路径> --scope full --json
```

- `--scope full` 全量扫；`--scope diff` 只看本次改动（提交前用这个）。
- 退出码：`0` 无拦截 / `1` 有拦截 / `2` 参数或执行错误。**别只看输出，先看退出码。**

### 方式 B：作为 DSH 插件的工具

```
code_audit({ repo: "<仓库路径>", scope: "diff" })
```

### 方式 C：HTTP API

```
GET /api/preprocess/audit?repo=<编码后的路径>&scope=diff&groupBy=rule
```

三个入口同一套引擎，同一份规则，结果一致。

## 二、读懂输出（只看四个字段就够）

```json
{
  "summary": { "blocker": 0, "warning": 13, "notice": 3, "total": 16 },
  "blocked": [],
  "quality": { "score": 95.62, "level": "A" },
  "findings": [ { "file": "...", "line": 42, "rule": "...", "severity": "...", "message": "..." } ]
}
```

| 字段 | 怎么用 |
|---|---|
| `summary.blocker` | **是否放行**的唯一判据。0 = 通过 |
| `blocked` | 被拦的具体条目（已剔除豁免项）。为空即无拦截 |
| `quality.score` | 0–100 评分 + A/B/C 等级。**仅供参考，不参与拦截判定** |
| `findings[].rule` | 规则 ID。要查规则含义、要写豁免，都用它 |

**常见误读**：`warning` 多不等于不通过。拦截只看 `blocker`（含 `error` 级）。

## 三、遇到问题时按顺序做

1. **先看 `rule` 是什么** —— 每条规则都有明确判据，别凭 message 文案猜。
2. **确认是真问题还是误报** —— 打开 `file:line` 那一行亲眼看。**不要**跳过这步直接挂豁免。
3. **真问题 → 改代码**；**误报 → 写豁免**（见下节）。
4. **改完重跑** `--scope diff`，确认 blocker 归零。

## 四、豁免（只在确认是误报后写）

**用工具写，不要手写文件**。文件名和格式都容易错，而错法是静默的：

```bash
# 整目录豁免（dist/ 这类构建产物）
node cli.mjs exempt --repo <路径> --action add --path dist/ --reason 构建产物 --write

# 细粒度：只免这一条规则，其余照审
node cli.mjs exempt --repo <路径> --action add --path lib/x.js --rule readability/magic-number-smart --reason 参数表 --write

# 先看效果（默认就是预演，不加 --write 不落盘）
node cli.mjs exempt --repo <路径> --action add --path dist/ --reason 构建产物

# 盘点 / 校验 / 把误拼文件搬正
node cli.mjs exempt --repo <路径> --action list
node cli.mjs exempt --repo <路径> --action check
node cli.mjs exempt --repo <路径> --action migrate --write
```

三条纪律：

- **精确到文件/行**，不要用目录通配（同目录里既有 fixture 也可能有真读文件的代码）。
- **必须写理由**，否则半年后没人知道为什么豁免（`--action check` 会列出没写理由的条目）。
- 修好规则后**回头删掉对应豁免** —— 留着会掩盖同类新问题。

两个静默失败的真实教训（工具已经帮你避开，手写时要知道）：

| 错法 | 后果 |
|---|---|
| 文件名写成 `.adultignore` | 引擎只认 `.auditignore`，整份清单一条都不生效，**且不报错**（工具会认并提示改名，`--action migrate` 可搬正） |
| 整路径写 `dist/ # 理由` | gitignore 只在**行首**认注释，整串会被当成路径 ⇒ 豁免失效（工具把理由写到上一行） |

## 五、这套引擎的误报是怎么处理的

遇到反复误报，正确的顺序是：

1. 先确认**是不是规则判据写错了**（读 `lib/checks/` 或 `lib/ast/` 里对应实现）。
2. 是 → **修规则**，别长期挂豁免。一个误报模式会命中几十处，逐条豁免是纯消耗。
3. 修规则时**必须同时留「不能误放」的对照样本**（真问题仍要报），否则只是把误报换成了漏报。

## 六、下一步

- 规则怎么加、怎么改判据 → `audit-rule-authoring`
- 完整参数、10 维度评分、槽位、链接检查、文档漂移检查 → `guide-audit`
