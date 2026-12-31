# Changelog

## v1.5.1 (2026-12-31) — 内置官方图标池、内容工厂 Hub 接口与防脏写修复

### 新增
- **内置 1,702 条官方图标池（`content-factory/data/icons-pool.tsv`）**：无外部工具包环境（含云端与独立部署用户）也可离线按词检索并自动匹配 dnd5e 官方图标。
- **Bridge Hub 暴露内容工厂端点**：新增 `POST /factory/lookup`、`/factory/build`、`/factory/validate`（受 Token 校验保护），`bot-sdk/client.mjs` 新增对应 `factoryLookup` / `factoryBuild` / `factoryValidate`。

### 修复
- **修复 `create_folder` 父文件夹字段 Bug**：Foundry v13 使用 `folder` 而非旧字段 `parent`，修复此前新建子文件夹被静默建到根目录的问题。
- **写入前自动规范化 16 位 `_id` 与键名一致性**：`document.upsert` 自动修正非 16 位 `effects`/`activities`/`advancement` ID 并同步引用，彻底杜绝半写入脏数据。
- **嵌入式 Item 资源消耗自动重绑**：写入角色嵌入式 Item 时自动将 `Compendium.*` / `monks-focus` 等 `itemUses` 目标重绑为角色本地 Item ID。

### 验证
- 自动化测试扩充至 **60/60 全部通过**。

## v1.5.0 (2026-12-31) — 全能文档创建、合集包自动导入与工具分层暴露

### 新增
- **客户端分离部署（模式 A 默认推荐）与远程素材上传**：
  - 新增 `file.upload` RPC（调用 Foundry 原生 `FilePicker.upload('data', targetDir, file)` 逐段自动建目录），使 Hub 与无头浏览器可完全运行在用户本机而云端 FVTT 仅安装纯前端 `module/`。
  - `bridge-hub/hub.mjs` 新增 `FVTT_UPLOAD_MODE=auto|local|rpc`（默认 `auto`：配置了 `FVTT_UPLOAD_DIR` 走本地直写，未配置则自动走 `file.upload` 远程 RPC）；`/health` 新增 `uploadMode` 字段。
  - `tools/headless-player.mjs` 补齐 macOS Chrome / Edge / Chromium 自动探测路径；`.env.example` 与中英 `README` 补充模式 A（分离部署）/ 模式 B（同机部署）配置指引。
- **全能文档创建与头像同步（`document.upsert` / `fvtt_upsert_document`）**：支持新建与更新任意 `Actor`、`Item`（含 `subclass`、`feat`、`spell`、`weapon`、`equipment`）、`JournalEntry`（快捷 `content` 自动包装为 `pages`）、`Macro` 与 `Folder`；支持 `parentActorName`（含 `"self"`）挂载嵌入式物品、快捷 `img`/`tokenImg`（`Actor` 自动同步 `prototypeToken.texture.src`）以及可选 `defaultFolderName` 默认归档。
- **SDK 便捷文档方法**：`bot-sdk/client.mjs` 新增 `getDocument`、`upsertDocument`、`deleteDocument` 与 `manageActor`。
- **合集包自动导入与去重**：新增 `compendium.manage(op="import_entry")`；`gm.op(op="place_tokens")` 支持直接传合集包 UUID / `packId` / `actorName` + `cr` 自动导入世界并复用已有角色卡。
- **统一备团工具与分层暴露**：MCP / DSH 统一 `fvtt_gm_prep`，并支持按 `gm` / `play` / `full` profile 分档暴露工具。
- **双语文档与配置模板**：补充英文 `README.en.md` 与中英双语 `.env.example`。

### 修复
- `actor.manage(op="update_actor")` 补齐 `name` 与 `system` 字段更新。
- `document.upsert` 补齐 `JournalEntry` 文档类与文件夹创建支持；`fvtt_upsert_document` 对 `JournalEntry` 跳过 dnd5e 规则条目门禁误拦截。
- `player.manage_item` 遇到未知 `op` 时返回明确引导，指向 `document.upsert` / `fvtt_document`。
- 修复 `FVTT_PLAYER_TOOLS` 导入路径问题。

### 重构与验证
- 职责聚焦 Foundry VTT 桥接本身（人设模板与静默门卫模块迁出至 `dnd-workbench`）。
- 自动化测试套件扩充至 **55/55 全部通过**（新增 `tests/document-upsert-and-create.test.mjs` 与 `tests/compendium-import-and-place.test.mjs`）。

## v1.4.0 (2026-12-29) — GitHub 初版发布

### 新增
- **多生物/怪群战斗优化**：
  - `fvtt_bot_batch_act`（`player.batch_act`）：单次 RPC 批量执行多个单位的移动/攻击/施法/掷骰/结束回合，返回紧凑中文战报。
  - **DMG 集群攻击开关（`mobRule`）**：开启后同武器同目标（≥2 人）自动按 DMG Mob Attacks 表合并结算命中次数与总伤害。
  - **轻型战术子代理（`fvtt_bot_plan_horde`）**：支持配置廉价轻模型为多兵种小队规划动作清单，未配置或超时自动降级为离线确定性战术规划。
- **无 Midi-QOL 通用降级引擎（`vanilla-resolver`）**：自动检测目标世界是否安装 Midi-QOL；未安装时自动接管原生真实掷骰、AC 比对、暴击翻倍与伤害结算（GM 身份自动扣血，玩家身份发聊天卡片提醒 GM，绝不越权）。
- **战场截图与海豹发图（`fvtt_bot_screenshot` / `.fvtt截图`）**：支持 `combat` 智能围绕战斗角色裁剪与 `full` 小图全景，海豹桥提供 `/screenshot/:id.jpg` 并自动生成 `[CQ:image,file=...]`。
- **去框架耦合的可移植套件 + 统一 `.env` 配置**：
  - 3 层人设模板（默认开）、脑口分离（默认开）、静默守卫省钱模块与滚动消息合并（默认开，模型与提示词可配）、多群隔离（默认关）。
- **海豹骰（SealDice）独立扩展**：
  - `sealdice/fvtt-bridge.js` + `sealdice/bridge/server.mjs`（默认监听 `127.0.0.1:8788`）。
  - 自动对接 `aiplugin4` 通用接口注册 20 个 `fvtt_bot_*` 工具（与查书插件天然共用网关与密钥），同时内置独立 `.aipl` 对话入口。
