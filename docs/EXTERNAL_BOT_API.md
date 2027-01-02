# FVTT Bridge v1.8.0 — 外部 Bot / 客户端通用对接 API 文档

`fvtt-bridge` 是独立于任何特定聊天软件（QQ、Discord、飞书、CLI、MCP、海豹骰）的通用 Foundry VTT v13.351 / dnd5e 5.3.3 桥接与跑团运行时底座。任意外部客户端有 **3 种即插即用接入方式**：

1. **方式 A（LLM / Agent 客户端）**：
   - 玩家安全隔离 MCP：`node "<FVTT_BRIDGE_ROOT>/mcp-server/player-server.mjs"`（**20 个安全玩家工具**，默认路由 `role: "player"`，物理隔离 GM 删改与合集包写管理权限）。
   - GM 备团建卡 MCP：`node "<FVTT_BRIDGE_ROOT>/mcp-server/server.mjs"`（**19 个 GM/备团/设置工具**）。
2. **方式 B（聊天机器人 / Node 服务，推荐）**：直接引入零依赖 **`bot-sdk/index.mjs`**（已内置三态会话编排、SSE 反应安全双层投递、怪物战术卡、传奇动作独立计数与大文档压缩）。
   ```js
   import { createFvttBotClient, createTtrpgSessionManager } from './bot-sdk/index.mjs';

   const bot = createFvttBotClient({ role: 'player', token: process.env.FVTT_BRIDGE_TOKEN });
   const ttrpg = createTtrpgSessionManager({
     bot,
     fvttUrl: process.env.FVTT_URL,
     user: process.env.FVTT_PLAYER_USER,
     password: process.env.FVTT_PLAYER_PASSWORD,
     tacticsDir: process.env.FVTT_TACTICS_DIR || './.tactics-cards',
     onImmediate: ({ event, text }) => console.log('[必醒]', event, text),
     onDigest: ({ text }) => console.log('[战况合并]', text),
   });

   await ttrpg.ensureConnected('ttrpg'); // IDLE -> TTRPG_ACTIVE（开真画布 + SSE + 双层投递）
   const ctx = await ttrpg.rpc('player.get_context', { enforcePlayerView: true });
   console.log(ttrpg.getResidentPrompt()); // 注入跑团态常驻铁律 + 当前怪物战术卡
   ```
3. **方式 C（任意语言 HTTP + SSE）**：直接调用本地单端口 `http://127.0.0.1:30990` 的 `/rpc`、`/events`、`/player/*`、`/headless/*`、`/tunnel/*`、`/api/settings`。

---

## 一、Hub 通信端点（默认 `http://127.0.0.1:30990`）

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/health` | 查看 Hub 状态、版本、在线会话、Undo 数量、`headless` 与 `recentWsEvents` 诊断 |
| `GET` | `/sessions` | 列出在线 Foundry 会话（`sessionId`、`role`、`worldId`、`canvasActive`、`capabilities`） |
| `POST` | `/rpc` | 调用任意标准 RPC action `{ action, params?, target?: { sessionId?, role?, world? }, timeoutMs? }`；本机开启 `FVTT_AUTO_HEADLESS_LOGIN=true` 且遇 `NO_SESSION` 时自动拉起无头会话并重试 |
| `GET` | `/events` | SSE 实时推送（`combat.turn_change`、`combat.my_turn`、`chat.wake`、`chat.message`、`actor.hp_change`、`midi.roll_complete`、`prompt.requested`、`scene.ready`） |
| `POST` | `/player/launch` | 拉起托管无头客户端 `{ url?, user?, userId?, password?, role?: "auto"|"gm"|"player", idleSec?, canvas?, canvasFps?, waitMs? }`（默认 `1366x768`，默认 `waitMs=120000`，上限 `180000`；`--canvas` 默认暂停闲置 PIXI ticker 降 80% CPU） |
| `POST` | `/player/stop` | 停止指定或全部托管无头客户端 `{ launchId?, sessionId?, all? }` |
| `GET` | `/player/list` | 列出当前托管无头进程 |
| `GET` / `POST` | `/headless/status` · `/headless/start` · `/headless/stop` | 本机免手动 `/join` 无头自动登录编排（单飞锁 + 自动先通 SSH 隧道） |
| `GET` / `POST` | `/tunnel/status` · `/tunnel/start` · `/tunnel/stop` | 方案 B 本机 SSH 回环隧道管理（绕过 Chrome 142+/159 LNA/PNA 拦截） |
| `GET` / `POST` | `/api/settings` | 读取/原位更新 `.env` 白名单设置（`playerPassword` / `clearPlayerPassword` 只写不回显） |
| `POST` | `/assets/upload` | 上传图片素材（≤10MB，`.png/.jpg/.jpeg/.webp/.gif`）；`FVTT_UPLOAD_MODE=auto` 自动选择本地直写或 `file.upload` 远程 RPC |
| `GET` / `POST` | `/undo` · `/undo/save` · `/undo/restore` | 持久化 Undo 快照管理 |
| `POST` | `/factory/lookup` · `/factory/build` · `/factory/validate` | 离线调用 dnd5e 5.3.3 内容制造工厂与 9 项门禁校验 |

> **鉴权说明**：非本地回环模式（`FVTT_BRIDGE_REQUIRE_TOKEN=1`）下，除 `/health` 与 `/sessions` 外全部接口强制校验 `X-Bridge-Token`、`Authorization: Bearer <token>` 或 `?token=`，失败返回 `401 UNAUTHORIZED`。

---

## 二、`bot-sdk/` 跑团中间件四件套

| 模块 | 主要导出 | 作用 |
|---|---|---|
| `bot-sdk/event-digest.mjs` | `createFvttEventDigest`、`extractSpeakerName`、`formatSpeakerLabel`、`summarizeSystemCard` | 过滤自回声与重复 ID、丢弃重复 `hp_update` 卡、保留首张敌方法术卡（保住反制/护盾反应窗口）、重复子射线进被动缓冲、过滤 Midi-QOL `-100` 哨兵值与无豁免误报、`combat.turn_change` 附带精简网格坐标并过滤自身 `end_turn` 空转唤醒 |
| `bot-sdk/ttrpg-session.mjs` | `createTtrpgSessionManager` | `IDLE` / `LOOKUP`（无画布）/ `TTRPG_ACTIVE`（真画布 + SSE + 双层投递）三态机、单飞锁、空闲自动优雅下线、自回声自动登记、传奇动作独立计数器 |
| `bot-sdk/tactics-store.mjs` | `listTacticalCards`、`readTacticalCard`、`saveTacticalCard`、`deleteTacticalCard`、`loadActiveTacticalCardsBlock`、`buildTtrpgResidentPrompt` | 怪物战术卡 Markdown CRUD（支持 `FVTT_TACTICS_DIR`）与跑团态常驻 6 条铁律块生成器 |
| `bot-sdk/doc-compact.mjs` | `compactRawDocumentResponse` | 剥离 `_stats`/`ownership`/`sort` 与非自动化 UI flags，将 Actor `items` 压为索引、支持 `itemFilter` 展开单项并默认限幅 `7500` 字符 |

---

## 三、SSE `/events` 关键字段

- `chat.wake`：`{ id, speaker, authorName, content, matchedKeyword, fromBot, isSystemCard, authorIsGM }`（配合世界设置 `chatWakeKeywords` / `chatWakeGmOnly` 实现零轮询唤醒）。
- `chat.message`：`{ id, speaker: { alias, actor, token }, authorName, content, rolls, isWhisper, fromBot, isSystemCard, isHpUpdateCard, cardType, cardTitle }`。
- `midi.roll_complete`：`{ workflowId, itemName, actorId, actorName, tokenId, attackTotal, isCritical, isFumble, hitCount, hasSave, failedSaveCount, damageTotal }`。
- `combat.turn_change` / `combat.my_turn`：`{ combatId, round, turn, actorId, actorName, previousName, previousIsMine, isMine, activeActorType, gridSize, tokens[] }`（触发 `combat.my_turn` 的硬前提是 Foundry User Management 已绑定 `game.user.character`）。
- `prompt.requested`：`{ promptId, source, title, description }`。
- `actor.hp_change`：`{ actorId, tokenId, actorType, name, hp: { value, max, temp }, delta }`。

---

## 四、38 个标准 RPC Actions 速查

### 1. 发现与检索
- `world.status`、`world.search`、`compendium.list`（默认respect世界隐藏包过滤，可传 `includeHidden` / `respectBrowserHidden`）、`compendium.search`（支持 `preferredPacks`）。

### 2. 文档读写、合集包与 GM 备团
- `document.get`（支持 `uuid` / `docType+id` / `tokenId` / `parentActorId` / `parentActorName` / `itemFilter`）、`document.export_summary`、`document.upsert`、`document.delete`、`document.restore_snapshot`
- `actor.manage`、`compendium.manage`（`create_pack` / `upsert_entries` / `export_pack` / `delete_entry` / `import_entry`）
- `gm.op`（`place_tokens` / `remove_tokens` / `list_scene_tokens` / `combat_control` 含 **`start_all`** 与 **`set_defeated`** 且 `next_turn` 自动跳过 `0 HP` 倒地 NPC / `list_folders` / `ensure_folder` / `inspect_token_effects` / `get_module_setting` / `set_canvas_mode` / `rebind_consumptions` / `request_roll`）
- `sandbox.test`（`ZZZ_BridgeTest_` 隔离实测 + `finally` 彻底清理）、`file.upload`、`scene.tactics`

### 3. 角色卡拼装与升级推进
- `pc.create_blank`、`pc.assemble`、`pc.import_from_spec`、`pc.advancement_inspect`、`pc.advancement_apply`、`pc.rebind_consumptions`、`pc.swap_item`

### 4. 通用玩家 / AI-PL 动作（16 个）
- `player.get_context`（支持 `enforcePlayerView: true` 防剧透）
- `player.get_chat_log`（支持 `enforcePlayerView: true` 防剧透）
- `player.use_action`（Midi-QOL 优先 + 无 Midi 原生降级；**NPC 自动放行，PC 未准备法术默认软提示放行并附 `unpreparedWarning`，显式 `strictPrepared: true` 才硬拦截**；近战超距附 `rangeWarning`）
- `player.roll`、`player.request_check`、`player.target`
- `player.move_token`（默认 `snapToGrid: true`，支持 **`towardTokenId` + `stopDistanceFt` + `maxMoveFt`** 网格自动对齐贴近）
- `player.rest`、`player.say`（自动打标 `flags['fvtt-bridge'].fromBot = true`）、`player.prompts`、`player.respond_prompt`
- `player.end_turn`（自动跳过 `0 HP` 倒地 NPC）、`player.manage_item`、`player.update_state`、`player.batch_act`（含 `mobRule` 集群攻击）、`player.logout`
- `canvas.screenshot`（`mode: "combat" | "full"`，按需单帧渲染不受闲置 ticker 暂停影响）

---

## 五、海豹骰桥接（`sealdice/bridge/server.mjs`）

运行 `npm run sealdice:bridge`（默认 `http://127.0.0.1:8788`），挂载 `sealdice/fvtt-bridge.js` 后自动向 `aiplugin4` 注册全部 20 个 `fvtt_bot_*` 工具并支持 `.fvtt截图`（`POST /screenshot` 返回 CQ 码与缓存 PNG URL）。

---

## 六、本机 SSH 回环隧道与无头自动登录

详见 [docs/REMOTE_CONNECT_AND_SETUP.md](REMOTE_CONNECT_AND_SETUP.md)（Antigravity `fvtt_settings_panel`、DSH 插件配置页与浏览器 `http://127.0.0.1:30990/settings` 三端统一）。
