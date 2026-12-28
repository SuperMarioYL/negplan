[English](./README.md) · [Website](https://negplan.lei6393.com) · [GitHub](https://github.com/SuperMarioYL/negplan)

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="./assets/presentation/hero-mobile-dark.svg">
  <source media="(max-width: 600px)" srcset="./assets/presentation/hero-mobile-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="./assets/presentation/hero-dark.svg">
  <img src="./assets/presentation/hero-light.svg" width="960" alt="Hero diagram">
</picture>

# negplan

**把明确不做的工作写下来。**

[![ci](https://img.shields.io/github/actions/workflow/status/SuperMarioYL/negplan/ci.yml?branch=main&label=ci&logo=github)](https://github.com/SuperMarioYL/negplan/actions/workflows/ci.yml)
[![release](https://img.shields.io/github/v/release/SuperMarioYL/negplan?logo=github)](https://github.com/SuperMarioYL/negplan/releases)
[![node](https://img.shields.io/badge/node-22%2B-3C873A?logo=node.js&logoColor=white)](https://nodejs.org)
[![license](https://img.shields.io/github/license/SuperMarioYL/negplan)](./LICENSE)

negplan 为编码任务提供可携带的 Markdown 台账，记录计划实施、明确排除的工作及原因。CLI 可以创建并校验这份文档，对提议的 diff 按允许范围进行门禁，并输出带人工覆盖回写的否决/允许摘要。

## 为什么需要它

排除项与需求并列、带有 ID 和原因时，更容易讨论。把约定保存在文件中，人或能读取 Markdown 的 Agent 都可使用。

- **明确排除项** — 每个排除项保留原因。
- **保存可携带文件** — Markdown 可随项目保存。
- **检查结构** — 校验器报告违反 schema 的字段。

## 架构

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="./assets/presentation/architecture-mobile-dark.svg">
  <source media="(max-width: 600px)" srcset="./assets/presentation/architecture-mobile-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="./assets/presentation/architecture-dark.svg">
  <img src="./assets/presentation/architecture-light.svg" width="960" alt="Architecture diagram">
</picture>

init 展开 Markdown 模板；解析器将 YAML frontmatter 与三个表格章节读成类型化台账，专用校验器检查随仓 schema，serializeLedger 写出规范格式。gate 从 stdin 读取 unified diff，将每个 hunk 映射到其头部引用的 will_implement 条目，并把 allowed/creep 判定写入 gates 表。render 输出否决/允许摘要，--override 把人工答复写回台账。

| 组件 | 职责 |
| --- | --- |
| `Markdown template` | templates/ledger.template.md |
| `Ledger parser` | src/ledger.ts |
| `Schema validation` | schemas/ledger.schema.json |
| `Canonical serialization` | serializeLedger |
| `Diff gate` | src/gate.ts |
| `Veto/allow summary` | src/render.ts |

## 安装与快速上手

使用仓库清单声明的运行时版本。以下源码安装步骤可复现随仓示例。

```bash
git clone https://github.com/SuperMarioYL/negplan.git
cd negplan
npm ci
npm run build
```

需要 Node.js 22+；解析并校验完整台账示例，门禁一个含引用与未引用 hunk 的 diff，覆盖一个否决项，并输出摘要。

```bash
node examples/presentation-demo.mjs
```

## 实际运行示例

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="./assets/presentation/process-mobile-dark.svg">
  <source media="(max-width: 600px)" srcset="./assets/presentation/process-mobile-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="./assets/presentation/process-dark.svg">
  <img src="./assets/presentation/process-light.svg" width="960" alt="Process diagram">
</picture>

示例台账包含两个允许项与三个排除项；往返校验通过，status=unexpected 被拒绝。随后门禁将一个未引用条目的 hunk 判为 creep，人工覆盖一个否决项，最后 render 输出完整摘要。

```text
{
  "task": "Build the login page",
  "will_implement": 2,
  "will_not_implement": 3,
  "validation": {
    "valid": true,
    "errors": []
  }
}
roundtrip valid: true
{
  "valid": false,
  "errors": [
    ".status: must be one of drafting, negotiating, gating, done"
  ]
}
gate verdicts: [
  'src/routes/login.ts @@ -1,1 +1,2 @@ satisfies w1 -> allowed (w1)',
  'src/cache.ts @@ -10,1 +10,2 @@ -> creep'
]
negplan — Build the login page (status: negotiating)
will_implement: 3   will_not_implement: 3 (1 overridden)
vetoes:
  n1 OAuth/SSO providers — Out of scope for v0.1; plain session only [veto]
  n2 Password reset email flow — Defer to next sprint; needs an MTA [overridden]
  n3 Rate-limiting middleware — Land after login works; avoid premature infra [veto]
gate verdicts: 1 allowed / 1 creep / 0 overridden
  g1 src/routes/login.ts @@ -1,1 +1,2 @@ satisfies w1 -> allowed (w1)
  g2 src/cache.ts @@ -10,1 +10,2 @@ -> creep
```

完整命令与输出保存在 [docs/demo-results.json](./docs/demo-results.json). 输入和复现代码均随仓提供。

![已有终端录制](./assets/demo.gif)

保留已有录制供参考；上方文字示例给出当前可复现的操作。

## 用法

安装后在仓库根目录运行以下命令；处理自己的数据时替换相应路径。

```bash
node dist/src/cli.js init --task "Add CSV export" --output .negplan.md
# Fill the allowed/excluded entries in .negplan.md, then:
node dist/src/cli.js validate --file .negplan.md
node dist/src/cli.js validate --file examples/example-ledger.md
# Gate a proposed diff: cite the will_implement entry after the @@ header
printf '+++ b/src/export.ts\n@@ -1,1 +1,2 @@ satisfies w1\n+exportCsv()' | node dist/src/cli.js gate .negplan.md
```

`gate` 在所有 hunk 都引用了 will_implement 条目时返回 0，有 hunk 被判为 creep 时返回 1，用法或台账错误（包括台账无法写入）返回 2。每个 hunk 输出一行判定，并追加到台账的 gates 表；文件中的其他内容不会被重写。

引用必须显式：条目 id 跟在 `satisfies`、`implements`、`cites` 或 `for` 之后，或直接位于 `@@` 头部之后的开头。git 默认会在每个 hunk 头部追加所在函数签名，因此那段文本里的 `w<n>`（例如 `@@ -12,3 +12,4 @@ def scale(w1, w2):`）不算引用，该 hunk 会被判为 creep。

```bash
# Print the veto/allow summary (the shareable artifact)
node dist/src/cli.js render .negplan.md
# Override vetoes the human answered "y" to; writes the ledger back
node dist/src/cli.js render .negplan.md --override n2
# Force a held creep hunk through (the human accepts the out-of-scope change)
node dist/src/cli.js override g2 .negplan.md
```

`render --override` 将列出的否决项标记为 `overridden: true`，并把其意图作为新条目移入 will_implement，rationale 注明来源否决项。`override <change_id>` 将 gates 表中被扣留的 creep 行标记为 `overridden` 并写入 `human_override: true`，把人的决定记录进审计日志；只有 `creep` 行可以放行。

## 配置

台账开头包含 task、可选 agent/created_at 与 status（drafting、negotiating、gating 或 done）。will_implement 行含 id、summary、rationale；will_not_implement 还包含 overridden。gates 定义 change_id、file、hunk、entry_id、verdict、human_override——这是门禁追加、`override` 更新的审计轨迹。init --force 会覆盖已有文件；不加时保留现有约定。

## 集成与职责分工

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="./assets/presentation/integrations-mobile-dark.svg">
  <source media="(max-width: 600px)" srcset="./assets/presentation/integrations-mobile-light.svg">
  <source media="(prefers-color-scheme: dark)" srcset="./assets/presentation/integrations-dark.svg">
  <img src="./assets/presentation/integrations-light.svg" width="960" alt="Integrations diagram">
</picture>

根据工作流选择输入与输出路径。本文本地示例验证其中明确说明的子流程。

| 路径 | 已实现职责 |
| --- | --- |
| Markdown + YAML | Task and scope decisions |
| init CLI | Create a starting document |
| validate CLI | Document-shape check |
| gate CLI | Hold uncited diff hunks as creep |
| render CLI | Veto/allow summary + override write-back |
| TypeScript functions | Parse and serialize ledgers |
| Agent-readable file | Manual scope agreement |

## 限制与后续方向

- 门禁按 hunk 头部引用的 will_implement 条目匹配，不理解 diff 语义，格式正确但引用错误的判定仍会通过。
- 校验检查文档结构，不判断计划是否合理，也不验证生成代码是否遵守约定。
- 表格解析器只支持特定格式，不是完整 Markdown 实现；条目应沿用提供的表格格式。
- 每次门禁都是一条独立审计记录：`negplan override` 之后再次门禁同一 diff 会新增一行 `creep` 并再次返回 1。放行新的那一行，或把该工作加入 `will_implement` 后重新门禁。

v0.2.0 完成了原始路线图：台账契约（m1）、diff 到台账的约束（m2）、带覆盖回写的否决/允许摘要（m3）均可在本地对可携带 Markdown 台账使用。v0.3.0 修复了 init frontmatter 的引号处理与覆盖后摘要过期的问题，并新增 `negplan override`，被扣留的 creep hunk 可由人放行，无需手改台账。v0.4.0 加固了门禁与台账文件本身：只在引用位置读取条目 id（git 的函数上下文不再能放行未引用的 hunk）、正确记录含空格或非 ASCII 字符的真实 `git diff` 路径、回写判定时保留你为台账补充的说明文字、台账无法写入时返回 2 而非 creep 的退出码，并让 init 对任务中的换行做转义，保证写出的文件总能被解析。v0.5.0 加固了手工编辑台账与 CLI 的边缘行为：台账可以省略可选的 `agent` 与 `created_at` frontmatter 字段，接受带 UTF-8 BOM 的文件，标题中仅含 "will implement" 的说明文字仍按普通文本处理，重复的受管表格不会丢失已记录的行，回写改为原子写入，写入中断时上一份有效台账保持不变，含换行的 git 引号路径可在 gates 表中完整往返，`gate` 将无法读取的台账或 stdin 读取失败报告为退出码 2，非空但格式错误或不受支持的 diff 以退出码 2 拒绝而非当作干净的通过，`init` 会把含 `$&`、`$$`、`$'` 或模板占位符的任务原样写入。

## 许可与贡献

许可见 [LICENSE](./LICENSE). 反馈问题时请提供最小输入、执行命令和实际输出。
