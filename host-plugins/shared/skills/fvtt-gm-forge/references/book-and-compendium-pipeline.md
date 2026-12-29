# 整本书 / 合集包批量导入与三端同步手册

> 当用户要求“一口气把某本书、某章怪物、一批专长/法术/子职或整个合集包做进 FVTT”时，直接照本 6 阶段流水线执行，不要边猜边硬写。

---

## Phase 1：规则提取与事实核对

- 若本地已有 D&D 2024 书库条目，先用 `dnd-workbench`（`dnd_search` / `dnd_filter` / `dnd_get_entry`）核对原文数值、环阶、豁免与持续时间。
- 若用户直接贴规则书/私设 PDF/Markdown 文本，忠实提取源值；**源书未写的派生值（技能加值、法术 DC、PC HP 上限等）绝不自行编造**。
- 先明确包身份：
  - 包名 `<pack>`（纯 ASCII/短横线，如 `heroes-of-faerun-feats`）
  - 中文标签 `label`（如 `费伦英雄 专长`）
  - 文档类型 `type`（`Item` 或 `Actor`）
  - 合集包 `metadata.id`：**必须是 `world.<pack>`**（World 合集包铁律）。

---

## Phase 2：判断表驱动构建（不把机制写死在代码里）

根据规模选择两条路线之一：

### 路线 A：中小批量（≤30 条）— 直接走 `fvtt_build_document`
- 先列一份清单（名称 / `kind` / 机制要点 / `automationTemplate` / 图标关键词）。
- 每条先调 `fvtt_lookup_reference`（查图标 + 官方相似条目），再调 `fvtt_build_document({ kind, spec, autoFixIcons: true })`。
- **绝对不要跳过 `fvtt_build_document` 手搓整份 200 行 JSON**。

### 路线 B：整本书 / 大批量（>30 条）— 判断表 JSON + 批量解析器
复用本地零依赖工具包 `D:\应用\DeepSeek Harness\FVTT源码与解析工具包\01_解析工具\`：
- 法术：`启封奥秘转FVTT.mjs`、`空际远坠转FVTT.mjs`
- 专长：`启封奥秘专长转FVTT.mjs`、`探秘艾伯伦专长转FVTT.mjs`、`费伦英雄专长转FVTT.mjs`、`鸦阁魔障深藏专长转FVTT.mjs`
- 魔法物品：`启封奥秘魔法物品转FVTT.mjs`
- 子职（含 `advancement` + `ScaleValue` + 内联宏）：`启封奥秘子职转FVTT.mjs`
- 种族：`鸦阁种族转FVTT.mjs`
- 怪物：`鸦阁怪物转FVTT.mjs`、`耐瑟怪物转FVTT.mjs`（参数化支持 `--img-dir`）
- 打包器：`打包合集.mjs`（Item，已透传 `sort`）与 `打包Actor合集.mjs`（Actor，支持按生物类型或 `--group-by file`）

> **判断表模式**：把“每条给什么活动、几次充能、消耗什么、用哪个模板”写成独立 JSON 表；**新增书/条目 = 改表，不要动生成器骨架**。

---

## Phase 3：批量门禁校验与红队自证

- 对 `fvtt_build_document` 产出的文档，逐批过 `fvtt_validate_document({ document, strictIcons: true, isWorldPack: true })`，确保 `valid: true`（0 errors）。
- 若走工具包脚本，交付前跑对应门禁（`D:\应用\DeepSeek Harness\FVTT源码与解析工具包\02_门禁与审计脚本\`）：
  - `_复算校验_通用.mjs <输出目录>`
  - `_自检_结构.mjs`
  - `_核对_HTML配平.mjs`
  - `_核对_自动化.mjs`
  - `_对抗_门禁自证.mjs`（注入错误必须能报错）

---

## Phase 4：合集包打包与安全写入

1. 调用 `fvtt_manage_compendium` 创建/检视/批量写入合集包（或用打包器产出 Compendium JSON 导入）。
2. 写入前必检 4 项：
   - `metadata.id === "world.<pack>"`
   - 所有 `ItemGrant` UUID 前缀与实际包 ID 严格一致（`Compendium.world.<pack>.Item.<16位id>`）
   - 子职特性/章节条目保留 `sort` 字段，防止列表被按字母乱序排列
   - 怪物外链 WebP 指示物在云端可直接保留 URL（由 `ext-img-proxy` 自动代理并缓存）；本地未装代理时才需下载落盘。
3. 写入世界时优先通过 `fvtt_upsert_document`，确保自动留存 `Undo` 快照（回滚用 `fvtt_undo`）。

---

## Phase 5：代表性 `ZZZ_` 沙箱实测

**不要只靠静态 JSON 校验就交差！** 按书中内容类型，各抽至少 1 个代表条目执行 `fvtt_gm_sandbox_test({ runActivity: true, ... })`：
- 若含法术/光环：抽 1 个光环或核心法术测施法与效果施加。
- 若含怪物：抽 1 个带特技/施法/抗性的怪物测放上场与攻击。
- 若含子职/专长：抽 1 个带 `ItemGrant` / `ScaleValue` / 主动资源的条目测授予与消耗。
- **验收标准**：每次测试都返回 `ok: true` 且 **`leftover === 0`**（无残留 `ZZZ_BridgeTest_` 实体），且不触碰真实玩家角色卡。

---

## Phase 6：Antigravity / DSH / Cortico 三端同步

所有插件规则、速查手册和工具源码以 `D:\应用\DeepSeek Harness\fvtt-bridge\` 为**单一事实源**：

| 组件 | 源位置 | 同步/部署方式 |
| :--- | :--- | :--- |
| **Antigravity 插件**（规则 + 技能 + 16 MCP 工具） | `fvtt-bridge/host-plugins/` | `npm run sync:plugins` → `~/.gemini/config/plugins/fvtt-bridge/` |
| **DSH 插件 + 技能**（16 原生 Cordis 工具 + 手册） | `fvtt-bridge/host-plugins/` | `npm run sync:plugins` → `~/.dsh/plugins/dsh-fvtt-bridge/` 与 `~/.dsh/skills/fvtt-gm-forge/` |
| **漂移体检** | `fvtt-bridge/tools/sync-host-plugins.mjs` | `npm run sync:plugins:check`（SHA256 逐文件校验） |
| **Cortico Bot 端**（按需上线/散团登出/唤醒状态机） | `D:\cortico\bots\cortico\fvtt\` | 与 `bridge-hub/`、`module/`、`docs/EXTERNAL_BOT_API.md` 同步更新 |
| **云端 FVTT 服务**（`<YOUR_FVTT_SERVER_IP>`） | `/opt/fvtt-bridge/` & Docker `foundry` | 变更 `bridge-hub/` 或 `module/` 后同步推送并核验 `/api/status` |

> **升级提示**：每次在 `fvtt-bridge` 新增了规则坑点、自动化模板或 `fvtt_*` 工具，顺手补进 `host-plugins/shared/` 并跑一次 `npm run sync:plugins` + `npm run sync:plugins:check`，Antigravity 和 DSH 两端就永久保持一致。

## 六端同根共源维护矩阵（长期铁律）

任何公共内核、规则库或协议缺陷修复，均须按同一批次联动以下 **6 个消费端**，避免单端修完其他端长期漂移：

| 领域 | Antigravity | DSH | Cortico | 唯一源 / 同步方式 |
| :--- | :--- | :--- | :--- | :--- |
| **D&D 2024 查书与数值** | `dnd-workbench` 插件 | `dsh-dnd-workbench` 插件 | `bots/cortico/commands/dnd/` | `D:\cortico\build\ph2024\`（`entries-all.jsonl` / `rules.sqlite` / `tags.jsonl`）与经验笔记同步更新 |
| **FVTT 桥接与操作** | `fvtt-bridge` 插件 | `dsh-fvtt-bridge` 插件 | `bots/cortico/fvtt/` | `D:\应用\DeepSeek Harness\fvtt-bridge\`（改插件跑 `npm run sync:plugins && npm run sync:plugins:check`；改 `bridge-hub/`、`module/`、`docs/EXTERNAL_BOT_API.md` 同步云端 `/opt/fvtt-bridge/` 与 Cortico 侧） |
