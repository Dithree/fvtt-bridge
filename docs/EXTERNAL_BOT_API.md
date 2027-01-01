# FVTT Bridge v1.3.0 — 外部 Bot / 客户端通用对接 API 文档

`fvtt-bridge` 是独立于任何特定聊天机器人（QQ-Bot、Discord、CLI、MCP）的通用 Foundry VTT v13.351 桥接底座。任意外部客户端有 **3 种即插即用接入方式**：

1. **方式 A（推荐给 LLM / Agent 客户端）**：直接挂载隔离的 **Player-Scoped MCP Server**：
   `node "<FVTT_BRIDGE_ROOT>/mcp-server/player-server.mjs"`（暴露 **17 个安全玩家动词**，默认路由 `role: "player"`，物理隔离 GM 删改权限）。
2. **方式 B（推荐给 QQ-Bot / Node 代码）**：引入零依赖 **Bot SDK**：
   ```js
   import { createFvttBotClient } from './bot-sdk/client.mjs';
   const bot = createFvttBotClient({ role: 'player', actorId: '<可选>' });
   bot.on('combat.my_turn', (ev) => console.log('轮到我了！', ev));
   bot.on('midi.roll_complete', (ev) => console.log('Midi 战报：', ev));
   bot.on('prompt.requested', (ev) => console.log('DM 要求检定/反应：', ev));
   bot.subscribeEvents();
   const ctx = await bot.getContext();
   ```
3. **方式 C（任意语言 HTTP + SSE）**：直接调用本地单端口 `http://127.0.0.1:30990` 的 `/rpc`、`/events`、`/player/launch`、`/player/stop`。

## 一、Hub 通信端点与全仿真画布模式

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/health` | 查看 Hub 状态、版本、在线会话与 Undo 数量 |
| `GET` | `/sessions` | 列出所有在线 Foundry 会话（含 `sessionId`、`role`、`worldId`、`capabilities`） |
| `POST` | `/rpc` | 调用任意标准 RPC action，请求体：`{ action, params?, target?: { sessionId?, role?, world? }, timeoutMs? }` |
| `GET` | `/events` | SSE (`text/event-stream`) 实时推送事件（`combat.turn_change`、`combat.my_turn`、`chat.message`、`actor.hp_change`、`midi.roll_complete`、`prompt.requested`、`scene.ready`） |
| `POST` | `/player/launch` | 按需拉起独立无头玩家客户端 `{ url?, user?, userId?, password?, idleSec?, canvas? }`（**`canvas: true`** 或 CLI `--canvas` 开启 1440×900 真实画布，支持屏幕锁定准星光标、AOE 模板与 Midi-QOL 全链路结算） |
| `POST` | `/player/stop` | 停止指定托管无头玩家 `{ launchId?, sessionId? }` |
| `GET` | `/player/list` | 查看当前托管的无头玩家列表 |
| `POST` | `/assets/upload` | 上传图片素材至云端 `FVTT_UPLOAD_DIR`（默认由 `FVTT_UPLOAD_REL_PREFIX` 控制，公开默认 `fvtt-bridge-uploads/`），请求体 `{ filename?, dataBase64, mimeType?, subdir? }`（≤10MB，仅 `.png/.jpg/.jpeg/.webp/.gif`，单层安全 `subdir`，落盘 `0644`），返回 `{ ok, filename, relPath, sizeBytes, mimeType }`；非回环模式受 `X-Bridge-Token` 保护 |
| `GET` | `/undo?limit=20` | 列出最近持久化 Undo 快照 |
| `POST` | `/undo/save` | 写入 Undo 快照 |
| `POST` | `/undo/restore` | 恢复指定 `snapshotId`（空则恢复最新一条） |

> **鉴权说明**：非本地回环模式（`FVTT_BRIDGE_REQUIRE_TOKEN=1`）下，`/rpc`、`/events`、`/player/*`、`/undo*`、`/assets/*` 均校验 `X-Bridge-Token`（或 query `?token=`），失败返回 `401 UNAUTHORIZED`；`GET /health` 保持公开用于健康探测。

### SSE `/events` Payload 字段约定
- `combat.my_turn`：`{ combatId, round, turn, combatantId, actorId, tokenId, name }`。**触发硬前提**：GM 必须在 Foundry User Management 为该玩家账号绑定角色卡（`game.user.character` 非空）。
- `combat.turn_change`：字段同上（含别人回合，消费端需按 `actorId` 或 `name` 跳过自身防与 `combat.my_turn` 重复）。
- `chat.message`：`{ id, speaker, authorId, authorName, content, rolls, isWhisper }`。**注意**：`speaker` 是 Foundry 原生**对象** `{ alias, actor, token }`（不是字符串！），显示名请取 `speaker?.alias || authorName`；`rolls` 为 `[{ formula, total }]`。
- `midi.roll_complete`：`{ workflowId, itemName, actorId, tokenId, attackTotal, isCritical, isFumble, hitCount, failedSaveCount, damageTotal }`（注意无 `actorName` 字段）。
- `actor.hp_change`：`{ actorId, name, hp: { value, max, temp }, delta }`。
- `prompt.requested`：`{ promptId, source, title, description, ... }`（弹窗时限较短，建议立即结合群聊决策并调用 `player.respond_prompt`）。

## 二、32 个标准 RPC Actions

### 1. 发现与检索
- `world.status` — 世界、用户、活跃场景、画布状态、自动化模块、合集包统计
- `world.search` — `{ docTypes?, query?, subtype?, folder?, limit? }`
- `compendium.list` — 返回全部 `game.packs`
- `compendium.search` — `{ docType?, subtype?, query?, packId?, limit? }`

### 2. 文档读写与管理（GM）
- `document.get` — `{ uuid?, docType?, id?, tokenId?, mode?: "summary"|"raw" }`
- `document.export_summary` — `{ uuid?, actorId?, tokenId?, name?, format?: "markdown"|"json" }`
- `document.upsert` — `{ docType, data?, id?, parentActorId?, fromUuid?, folderName?, folderId? }`
- `actor.manage` — `{ op: "list_folders"|"create_folder"|"rename_folder"|"move_to_folder"|"update_actor"|"clone_actor"|"bind_character", ... }`（改自身角色头像/原型指示物或绑定自己角色允许 Player 角色；复制/改其他角色卡、移动/新建/重命名文件夹需要 GM/Assistant GM 权限。支持快捷字段 `img`、`tokenImg`、`tokenWidth`、`tokenHeight`、`tokenScale`、`tokenName`、`disposition`、`actorLink`、`prototypeToken`、`syncActiveTokens: true`）
- `document.delete` — `{ uuid?, docType?, id?, parentActorId?, confirmRealEntity? }`（非 `ZZZ_` 真实 PC 默认受保护）
- `document.restore_snapshot` — `{ snapshot }`
- `compendium.manage` — `{ op: "create_pack"|"upsert_entries"|"export_pack"|"delete_entry / import_entry（从合集包导入文档到世界，默认复用已导入的同源文档）", ... }`
- `gm.op` — `{ op: "list_folders"|"ensure_folder"|"inspect_token_effects"|"get_module_setting"|"set_canvas_mode"|"rebind_consumptions"|"request_roll", ... }`
  - `rebind_consumptions`：扫描角色卡全部嵌入 Item，将 `consumption.targets[]` 中未绑定的 `Compendium.*` UUID / `identifier`（含旧卡 `fromUuid` 兜底）重绑定为同卡本地 `_id`；
  - `request_roll`：优先调用 `MonksTokenBar.requestRoll`，不可用时降级发送结构化公屏 GM 检定请求卡。
- `sandbox.test` — `{ itemData?, actorData?, activityId?, runActivity?, timeoutMs? }`（`ZZZ_BridgeTest_` 隔离 + `finally` 清干净）

### 3. 角色卡拼装、白名单建卡与丢卡导入
- `pc.assemble` — `{ actorId?, name, spec, level?, maxLevel?, folderName?, replaceItems?, expandAdvancements?, applyTraitGrants?, refillSlots?, autoCreateBlank? }`
  - 支持 `spec.classLevels`、`spec.currency`、`spec.equippedNames[]`、`spec.alwaysPreparedSpells[]`、`spec.preparedSpells[]`；
  - 自动递归展开 `ItemGrant`（双集合防自跳过）、自动重绑定跨条目 `consumption.targets`、自动应用固定 `Trait.grants`、按 `level` 提升职业等级与 `HitPoints` advancement（未传 `spec.hp` 时由 `dnd5e` 自动派生并回满）、自动回满 `spell1..9`/`pact` 法术位。
- `pc.create_blank` — `{ name, img?, ownerUserId? }`（GM 直建；非 GM 走 `module.fvtt-bridge` 白名单 Socket 请求在线 GM 代建）
- `pc.import_from_spec` — `{ actorId?, name, abilities, hp, raceName?, backgroundName?, className?, subclassName?, spellNames?, featNames?, itemNames?, itemsFromUuid?, customItems?, autoCreateBlank?, expandAdvancements? }`
- `pc.advancement_inspect` — `{ actorId?, maxLevel? }`（准确按 `configuration.choices` 过滤 `ItemChoice` 等级，不误报高等级选项）
- `pc.advancement_apply` — `{ actorId, applyGrants?, applyAllGrants?, choices: [{ itemId?, itemName?, advancementId, level?, selectedTraits?, asiAssignments?, featUuid?, chosenItemUuids? }] }`（自动规范化 `languages:standard:*`、`tool:art:*` 等前缀且同批累加不覆盖）

### 4. 战术空间几何感知（无画布可跑，非 GM 自动防剧透）
- `scene.tactics` — `{ sceneId?, viewerTokenId?, targetTokenIds?, includePaths?, maxRangeFt? }`（非 GM 自动过滤 `hidden: true` 目标，返回视线/移动阻挡、3D 高度差与 A* 绕墙路径）

### 5. 通用玩家 / Bot 跑团动作（13 个，全仿真 Midi-QOL + 手动兜底双轨）
- `player.get_context` — `{ actorId?, tokenId?, sceneId?, includeTactics?, enforcePlayerView? }`（返回紧凑行动菜单、**`passiveFeatures` 无 Activity 纯描述特性摘要**、`combat.combatants` 回合顺序、附近可见目标与待响应请求；传 **`enforcePlayerView: true`** 时即便账号是 Assistant GM 也严格过滤隐藏 Token）
- `player.get_chat_log` — `{ limit?, enforcePlayerView? }`（返回最近可见聊天与 **Midi-QOL 战报摘要**；传 `enforcePlayerView: true` 时即使账号是 Assistant GM 也过滤他人 `whisper` 防剧透）
- `player.target` — `{ tokenIds[], clear?, append? }`（**有画布时走 `Token.setTarget` + `broadcastActivity`**，在房间内所有玩家/GM 屏幕上实时渲染带玩家颜色的锁定准星光标）
- `player.use_action` — `{ actorId?, tokenId?, itemId?, itemName?, itemType?, activityId?, targetIds?, useMidi?, advantage?, disadvantage?, attackMode?, autoRollDamage?, templatePosition?, templateUuid?, keepTemplate?, clearTargetsAfter?, spellLevel?, consumeSpellSlot?, consumeResources?, scaling?, timeoutMs?, chat? }`
  - **Midi-QOL 13.0.61 优先引擎**：自动调用 `MidiQOL.completeActivityUse`，通过 `attackMode` 默认补全与调用期 `dnd5e.preRollAttack/Damage` 零弹窗拦截跳过投掷武器配置框，通过 `midi-qol.preItemRollV2` 注入 `templateUuid` 绕过 `midi-qol 13.0.61` L24258 清空 `templateUuids` 的上游 Bug，并监听 `midi-qol.RollComplete` 秒级返回完整 `workflow`（`attackTotal`、`hitTargets`、`missedTargets`、`failedSaves`、`savedTargets`、`damageTotal`、`damageDetail`）；
  - **警告/错误与资源 Diff 感知**：默认 `consumeResources: true`，执行期拦截 `ui.notifications.warn/error` 并比对 `HP / 法术位 / 关联物品 uses` 前后快照；遇到未绑定消耗/未扣资源/无聊天卡/异常超时时自动置位 `needsManualFallback: true` 并给出 `fallbackHints[]` + `itemDescription`。
  - **未准备法术硬拦截**：兼容 dnd5e 5.3.3 `system.prepared` / `system.method`，未准备法术从 `player.get_context().actions` 移出至 `unpreparedSpells`，且 `player.use_action` 默认抛 `SPELL_NOT_PREPARED`（仅显式传 `allowUnprepared: true` 可豁免）。
- `player.roll` — `{ actorId?, tokenId?, kind: "ability"|"skill"|"save"|"death"|"tool"|"initiative"|"attack"|"damage"|"raw", key?, formula?, damageType?, sourceName?, dc?, saveAbility?, flavor?, advantage?, disadvantage?, bonus?, chat? }`
- `player.request_check` — `{ actorId?, tokenId?, sourceName, targetNames?, targetIds?, checkType?: "save"|"skill"|"ability", key?, dc?, damageFormula?, damageType?, rollDamage?, onSave?: "half"|"none", note? }`（LLM 手动接管迫使目标豁免的公屏请求卡，不越权改敌方数据）
- `player.move_token` — `{ tokenId?, actorId?, x?, y?, gx?, gy?, checkWalls? }`
- `player.rest` — `{ actorId?, kind: "short"|"long", chat? }`
- `player.say` — `{ actorId?, tokenId?, content, whisperUserIds? }`
- `player.prompts` — `{ actorId?, tokenId?, includeResponded? }`（查看 `monks-tokenbar` / `epic-rolls-5e` / `midi-qol` 反应弹窗待响应请求）
- `player.respond_prompt` — `{ promptId, choice?, actorId?, tokenId?, kind?, key?, advantage?, disadvantage? }`
- `player.end_turn` — `{ actorId?, combatId? }`（结束自己回合，非 GM 严格校验回合归属）
- `player.manage_item` — `{ actorId?, itemId?, itemName?, op: "equip"|"unequip"|"prepare"|"unprepare"|"attune"|"unattune"|"set_quantity"|"set_uses"|"consume_uses"|"uses_delta", value?, delta? }`
- `player.update_state` — `{ actorId?, tokenId?, hpDelta?, hpSet?, tempHp?, spellSlotDelta?, spellSlotSet?, inspiration?, dropConcentration?, toggleStatus?, statusActive?, currencyDelta?, currencySet? }`

## 三、LLM 手动接管兜底闭环推荐策略
1. 调用 `player.use_action` 后检查 `warnings`、`errors`、`resourceDiff` 与 `needsManualFallback`。
2. 若 `resourceDiff` 显示资源**未扣**，再用 `player.update_state(spellSlotDelta)` 或 `player.manage_item(op: "consume_uses", delta: -1)` 手动补扣；若已扣则**不要重复扣**。
3. 若特性没有 Activity（见 `player.get_context().passiveFeatures`）或 Midi 失败，阅读 `itemDescription` 后使用 `player.roll(kind: "damage"|"attack")` 与 `player.request_check` 完成公屏结算并通知 GM/目标玩家。
