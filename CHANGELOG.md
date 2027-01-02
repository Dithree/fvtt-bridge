# Changelog

## [1.8.0] - 2027-01-02

### Added / 实战跑团中间件全面回流 `bot-sdk/`（零依赖、平台无关）
- **新增 `bot-sdk/event-digest.mjs`**：通用 SSE 事件瘦身与反应安全双层投递（过滤自回声/重复 ID、`hp_update` 重复卡丢弃、保留首张敌方法术卡保障法术反制/护盾反应窗口、重复子射线卡进被动缓冲、过滤 Midi-QOL `-100` 哨兵值与无豁免误报、`combat.turn_change` 坐标快照、过滤自身 `end_turn` 空转唤醒、发言人标签 `角色（用户名）`、`combat.my_turn` / `prompt.requested` / `chat.wake` / 传奇动作窗口即时必醒）。
- **新增 `bot-sdk/ttrpg-session.mjs`**：`IDLE / LOOKUP / TTRPG_ACTIVE` 三态会话编排器（查卡无画布、进团自动升级真画布 + 挂载 `eventDigest` + 订阅 SSE、单飞锁、空闲优雅下线、自回声自动登记、传奇动作独立计数器）。
- **新增 `bot-sdk/tactics-store.mjs`**：怪物战术卡 CRUD（按 `tacticsDir` 隔离）与 `buildTtrpgResidentPrompt` 跑团常驻 6 条铁律块生成器。
- **新增 `bot-sdk/doc-compact.mjs` & `bot-sdk/index.mjs`**：大文档原始回执压缩器 `compactRawDocumentResponse`（默认限幅 7500 字符、剥离噪声 flags、Actor `items` 索引化 + `itemFilter` 精读），以及统一 `bot-sdk` 入口导出；`bot-sdk/client.mjs` 新增 `compact` 选项、`gmOp` 与 `headless{Status,Start,Stop}`。

### Fixed & Improved / 补齐全部遗漏 MCP Schema、修复海豹桥转发 Bug 与重写对接文档
- **补齐 `mcp-server/player-tool-specs.mjs` Schema**：`fvtt_bot_move_token` 补齐 `towardTokenId`、`stopDistanceFt`、`maxMoveFt`、`snapToGrid`；`fvtt_bot_use_action` 补齐软准备 `strictPrepared` / `allowUnprepared` / `attackMode` / `scaling` / `templateUuid` / `keepTemplate`；`fvtt_bot_get_context` / `fvtt_bot_chat_log` 补齐 `enforcePlayerView`；`fvtt_bot_tactics` 新增 `list_cards` / `read_card` / `save_card` / `delete_card` / `resident_prompt`；`fvtt_bot_status` 附带 `headless` 状态。
- **补齐 `mcp-server/tool-specs.mjs` Schema**：`fvtt_get_document` 补齐 `parentActorId`、`parentActorName`、`itemFilter`、`compact`、`fullRaw`；`fvtt_gm_prep` `combatOp` 补齐 `start_all` 与 `set_defeated`（含 `tokenId`/`defeated`）。
- **修复 `sealdice/bridge/server.mjs` 真实转发 Bug**：修正 `dispatchPlayerTool(name, args, { bot: getClient() })` 参数顺序与 `actorId` 字段名，并在 `/screenshot` 中兼容解包 `{ ok, result: { base64 } }`。
- **重写 `docs/EXTERNAL_BOT_API.md` 至 `v1.8.0`**：同步全部 38 个 RPC Actions、20 玩家工具 / 19 GM 工具、跑团四件套接入示例、方案 B SSH 隧道与无头自动登录说明。
- **新增测试 `tests/ttrpg-bot-runtime.test.mjs`** 并补齐海豹桥真实转发路径单测。

## [1.7.4] - 2027-01-02

### Fixed / 无头登录默认等待窗口与视口修正
- **提高无头登录默认等待上限（`bridge-hub/hub.mjs` / `bridge-hub/player-launcher.mjs` / `bridge-hub/client.mjs`）**：经 SSH 隧道首次加载全新无头 Chrome 临时缓存目录约需 70 秒，将 `ensureHeadlessSession` 与 `player-launcher` 默认 `waitMs` 提高至 `120000`（上限 `180000`），`client.mjs` 的 `rpc()` 与 `headlessStart()` HTTP 超时同步提高至 `135000`，消除首次自动上线误超时。
- **默认无头视口调整为 `1366x768`（`tools/headless-player.mjs`）**：消除 Foundry VTT 低于 `1366×768` 的分辨率弹窗提示（仍可通过 `--window-size` 覆写）。
- **对齐模块版本号**：将 `module/module.json`、`module/scripts/main.mjs` 及三端插件/UI 版本号统一升至 `1.7.4`。

## [1.7.3] - 2027-01-02

### Added & Fixed / 本机免手动 `/join` 无头自动登录与三端配置闭环
- **无头客户端角色与安全加固（`tools/headless-player.mjs`）**：新增 `--role <auto|gm|player>`（`FVTT_HEADLESS_ROLE`，默认保持 `player` 兼容现有 Bot）；补齐 64 位 Edge 探测路径；显式指定 `--user`/`--user-id` 未匹配时直接报错，严禁误登他人顶号；登录页停留失败时快速读取错误提示退出，不再干等 90s。
- **启动器增强（`bridge-hub/player-launcher.mjs`）**：透传 `--role`、采集子进程 `stderr` 摘要辅助排错，优先匹配显式角色及 `gm`/`player` 已认证会话。
- **Hub 编排与按需自动唤醒（`bridge-hub/hub.mjs` / `bridge-hub/client.mjs`）**：新增 `/headless/status`、`/headless/start`、`/headless/stop`（非回环模式纳入 Token 鉴权）与单飞防重入锁；支持 `FVTT_AUTO_HEADLESS_LOGIN=true` 在本机 Hub 启动时或 `POST /rpc` 遇 `NO_SESSION` 时自动先通 SSH 隧道再拉起无头登录并重试 RPC；`/health` 与 `/api/settings` 附带脱敏 `headless` 状态。
- **设置存储与只写密码边界（`bridge-hub/settings-store.mjs`）**：白名单新增 `FVTT_URL`、`FVTT_HEADLESS_USER`、`FVTT_HEADLESS_ROLE`、`FVTT_AUTO_HEADLESS_LOGIN`、`FVTT_HEADLESS_CANVAS`、`FVTT_HEADLESS_IDLE_SEC`；支持仅通过 `playerPassword` / `clearPlayerPassword` 原位写入或清空 `.env` 中的 `FVTT_PLAYER_PASSWORD`，绝不回显明文。
- **三端设置与同步**：`mcp-server/ui/settings.html`（Antigravity 面板与浏览器 `/settings`）、`mcp-server/tool-specs.mjs`（`fvtt_bridge_settings` / `fvtt_status`）、`host-plugins/dsh-plugin/lib/index.js`、`tools/sync-host-plugins.mjs` 全面打通无头登录配置（密码绝不写入 `mcp_config.json` 或 `.local-paths.json`）。

## [1.7.2] - 2027-01-02

### Added / 方案 B SSH 回环隧道与跨平台设置页（AGY / DSH / 浏览器三端统一）
- **本机 SSH 回环隧道管理（`bridge-hub/ssh-tunnel.mjs`）**：通过 `127.0.0.1:<localPort> -> 远端 127.0.0.1:<remotePort>` 绕过 Chrome 142+/159 本地网络访问（LNA/PNA）拦截，零公网新端口、零云端 Bot 干扰；支持 `FVTT_AUTO_START_TUNNEL` 随本机 Hub 自动拉起与 `stopSync()` 优雅清理。
- **白名单 `.env` 设置读写（`bridge-hub/settings-store.mjs`）**：原位更新 13 项白名单非密钥设置，保留注释与未托管键，绝不回传 Token 或密码。
- **三端统一可视化设置页**：
  - Antigravity MCP App 面板：`fvtt_settings_panel`（`ui://fvtt-bridge/settings.html`，支持侧边栏与全局入口）与 `fvtt_bridge_settings` 工具（总工具数 17 → 19）。
  - 独立浏览器设置页：Hub `GET /` 与 `GET /settings` 直接提供单文件设置 UI，配套 `/api/settings` 与 `/tunnel/{status,start,stop}` 接口。
  - DSH 原生插件 Config 页：`host-plugins/dsh-plugin/lib/index.js` 补齐 `sshTarget` / `sshIdentityFile` / `sshPort` / `tunnelLocalPort` / `tunnelRemoteHost` / `tunnelRemotePort` / `autoStartTunnel` / `defaultFolder` / `uploadRelPrefix` / `preferredPacks` 配置项并同步透传 `sync-host-plugins.mjs`。
- **完整远程连接与用户配置指南**：新增 `docs/REMOTE_CONNECT_AND_SETUP.md`，同步更新 `README.md`、`.env.example` 与双端技能/规则文档。

## [1.7.1] - 2027-01-02

### Added / 高阶自动化配方手册扩充（防误判“做不了”）
- **扩充 `automation-recipes.md`（新增第 7–12 节）**：补齐 Foundry v13 + dnd5e 5.3.3 可直接复用的 6 大高阶模式骨架——`DialogV2` 动态克隆改造法术（DC+1 / 改伤害类型 / 改豁免属性 / 重命名 / 长休清理）、条件免专注克隆法术、双法术交联壳法术串联施法、全语言/全熟练 `Trait` 通配键与 `CONFIG.DND5E.languages` 遍历宏与 `enchant` 活动、高频实战特性（反应加 AC / 命中追伤 / 临时生命 / `flags.midi-qol.*` / 休息钩子），以及 5 级自动化边界决策原则。
- **扩充 `dnd5e-533-schemas.md`**：补齐 `Trait` 推进项完整 JSON 样例、`languages:standard:*` / `languages:exotic:*` 等通配键，以及 AC/法术 DC/语言/`flags.midi-qol.*` 常用 AE 键。
- **补充检索单测**：`content-factory/tests/factory.test.mjs` 验证 `lookupReference` 精准命中 `DialogV2`、`免专注`、`双法术`、`languages:standard`。

## [1.7.0] - 2027-01-02

### Improved & Fixed / 实战战斗全面优化（软约束法术准备、事件瘦身、智能网格移动与一键开战跳死怪）
- **修复 NPC 法术误判并改为软约束**：`sheet-summary.mjs` 的 `getSpellPrepInfo` 对非 `character` 角色（如怪物 `npc`）提前放行，修复合集包怪物法术 `prepared: 0` 导致的误拦；`player-actions.mjs` 的 `player.use_action` 取消默认 `SPELL_NOT_PREPARED` 硬拦截（仅在显式 `strictPrepared: true` 时拦截），未准备法术放行时附带 `spellPrepState` 与 `unpreparedWarning` 提醒。
- **事件瘦身与战报修复**：`player-hooks.mjs` 的 `midi-qol.RollComplete` 仅在确实存在豁免检定（`hasSave`）时统计 `failedSaveCount`，消除纯攻击检定误报「1 目标豁免失败」；`createChatMessage` 补齐 `isHpUpdateCard`、`cardType`、`cardTitle` 供下游瘦身去重；`updateCombat` 的 `combat.turn_change` 附带精简 `tokens` 网格坐标快照（最多 12 个）；`updateActor` 补充 `actorType`/`tokenId`。
- **网格移动与近战预警**：`player.move_token` 新增 `towardTokenId`、`stopDistanceFt`、`maxMoveFt` 与默认 `snapToGrid: true`，并返回 `gridPos`/`distanceToTargetFt`；`player.use_action` 对超距近战攻击附带 `rangeWarning` 软提示。
- **一键开战与自动跳过倒地 NPC**：`gm.op` 的 `combat_control` 新增 `start_all`（建战+拉全员+掷先攻+开战）与 `set_defeated`，`combatants` 返回 `defeated`；`player.end_turn` 与 `combat_control(next_turn)` 自动将 `0 HP` NPC 标为 `defeated: true` 并跳过其回合。

## [1.6.10] - 2027-01-02

### Fixed & Optimized / 默认暂停无头画布闲置 ticker 与 canvasActive 判定修正
- **无头 `--canvas` 默认暂停常驻渲染循环**：实测 Foundry/PixiJS（或性能模块）会将 `canvas.app.ticker.maxFPS` 钳制在 `>= 10` FPS，即使低至 5 FPS 软渲染仍占 268% CPU。`tools/headless-player.mjs` 现将默认 `--canvas-fps` 改为 `0`（设 `ticker.autoStart = false` 并调用 `ticker.stop()`，并在 `canvasReady` 后 1.5s 再次确认停止，防止第三方模块异步重启），显式传入 `> 0` 时仍按 `maxFPS` 限帧；`canvas.screenshot` 等 RPC 按需单帧渲染不受影响。连接 Hub 前等待 `canvas.ready && canvas.scene` 就绪，确保首次 `hello` 上报正确。
- **修正 `canvasActive` 判定**：`module/scripts/main.mjs`、`discovery.mjs`、`documents.mjs` 统一改为 `Boolean(globalThis.canvas?.ready && globalThis.canvas?.scene)`，以正确反映「画布已加载可用但闲置 ticker 已暂停」与 `tearDown()` 已卸载的区别。

## [1.6.9] - 2027-01-02

### Fixed & Optimized / 无头画布限帧、Foundry v13 canvasActive 判定与 document.get 按物品过滤
- **无头 Chrome 软渲染限帧与默认分辨率优化**：`tools/headless-player.mjs` 新增 `--canvas-fps`（环境变量 `FVTT_CANVAS_MAX_FPS`，默认 `0.25`，传 `0` 暂停 ticker）与 `--window-size`（默认 `1280x720`）；启用 `--canvas` 时自动设为低开销 `core.performanceMode = 0` 并通过幂等 `canvasReady` 钩子保持低 FPS，防止 SwiftShader 软渲染打满 CPU；`--no-canvas` 拆画布条件补齐 `canvas.ready || canvas.app?.ticker?.started` 并显式停止 ticker。`bridge-hub/player-launcher.mjs` 透传可选 `canvasFps`。
- **修复 Foundry v13 `canvasActive` 判定**：`module/scripts/main.mjs`、`discovery.mjs`、`documents.mjs` 统一改为检查 `canvas.ready && (canvas.app?.ticker?.started || canvas.ticker?.started)`，修正 v13 下画布已开启但仍报 `canvasActive: false` 的问题。
- **增强 `document.get`**：`module/scripts/handlers/documents.mjs` 补齐 `parentActorName`（支持 `"self"`），并在读取 `Actor` 且 `mode="raw"` 时支持 `itemFilter`（大小写不敏感匹配 `name` / `system.identifier`，返回 `matchedItems` 并将 `raw.items` 精简为索引）。

## [1.6.8] - 2027-01-02

### Fixed / 修复 Assistant GM 4001 掉线、假上线与僵尸 Chrome 泄漏
- **修复 `gmForceLocalHub` 误伤无头 Assistant GM**：`module/scripts/main.mjs` 将 `gmForceLocalHub` 默认值改为 `false`，并排除 `roleOverride === 'player'`，防止带 GM 权限的无头 Bot `authToken` 被抹空导致 `4001:unauthorized`。
- **修复 `player-launcher` 未认证会话误判与多开僵尸进程**：`bridge-hub/player-launcher.mjs` 跳过 `role === 'unknown'` 的未完成 `hello` 连接；同 `user` 再次 `launch` 前自动停止旧托管进程；认证等待超时自动清理失败进程并返回 `PLAYER_LAUNCH_TIMEOUT`。
- **合集包隐藏过滤与 WS 诊断**：纳入 `compendium.list`/`search` 策略 2 隐藏包过滤（`includeHidden` / `respectBrowserHidden`）以及 Hub `/health` 的 `recentWsEvents` 诊断记录。

## [1.6.7] - 2027-01-01

### Added / FVTT 聊天框自定义 @ 唤醒事件与防自激标记
- **新增世界级自定义唤醒词设置**：`module/scripts/main.mjs` 与三语 `lang/*.json` 新增 `chatWakeKeywords`（默认 `@ai`，支持逗号分隔多关键词自定义，留空关闭）与 `chatWakeGmOnly`（是否仅限 GM 唤醒）。
- **新增标准 `chat.wake` 事件与防自激保护**：`player-actions.mjs` 的 `player.say` 为 Bot 发言打上 `flags['fvtt-bridge'].fromBot = true`；`player-hooks.mjs` 在 `createChatMessage` 中附带 `fromBot`、`isSystemCard`、`authorIsGM` 字段，过滤 Bot 自发消息、Midi-QOL/dnd5e 系统卡片与掷骰卡片，命中唤醒词时向 Hub 推送标准 `chat.wake` SSE 事件供任意外部 Bot 待机唤醒。

## [1.6.6] - 2027-01-01

### Added & Fixed / 攻击加值 Buff 模板、ScaleValue 门禁与参考手册修正
- **新增第 5 个声明式模板 `attack_bonus_buff`**：`content-factory/builders/automation-templates.mjs` 新增 `buildAttackBonusBuffEffect`，自动生成 `transfer: false`、`flags.dae.selfTarget: true` 的 `ActiveEffect`，按 `attackTypes`（`mwak`/`rwak`/`msak`/`rsak` 或简写 `weapon`/`spell`/`all`）写入 `system.bonuses.<type>.{attack,damage}`（`mode: 2` ADD，自动补 `+` 前缀），支持 `@scale.<classIdentifier>.<scaleIdentifier>` 成长骰公式与 `specialDuration`。
- **新增门禁规则 `INVALID_SCALE_VAR`**：`content-factory/validator.mjs` 在 `effects[].changes[].value` 与所有 `activities` 公式字段中拦截非法二段式 `@scale.<class>.die`（如 `@scale.monk.die`、`@scale.rogue.die`），并给出精确三段式替换提示（如 `1@scale.monk.martial-arts`、`@scale.rogue.sneak-attack`）。
- **修正内置 Skill 参考手册**：修正 `dnd5e-533-schemas.md` 中原 `@scale.<identifier>.die` 误导写法，补充 2024 常见职业 `ScaleValue` 三段式速查与 `system.bonuses.{mwak,rwak,msak,rsak}.{attack,damage}` 常用 AE 键；在 `automation-recipes.md` 补充 `1.5 attack_bonus_buff` 示例与第 10 条红队坑。

## [1.6.5] - 2027-01-01

### Fixed & Enhanced / 实战战斗测试问题全面修复
- **反应状态与效果清除（P0）**：`player.update_state` 新增 `clearReaction`、`removeEffectIds`、`removeEffectNames` 与 `status` 别名，支持从合成 `token.actor` 直接删除「已使用反应」（`dnd5ereaction000`）或指定 ActiveEffect。
- **未链接 NPC Token 嵌入式物品编辑（P0）**：`documents.mjs`（`resolveTargetDocument` / `document.upsert` / `document.delete` / `document.restore_snapshot`）新增 `parentTokenId` 支持，并对误改未链接 NPC 原型 Actor 输出明确提醒。
- **战斗结算透明度与超时兜底（P1）**：`extractMidiWorkflowSummary` 新增 `attackFormula` 与目标防御性 `targetEffects`；`player.use_action` 在 `ACTIVITY_TIMEOUT` 时自动抓拍 `recentChat` 与 `targetHpDiff`，防止盲目重掷。
- **聊天事件 HTML 清理（P1）**：`player-hooks.mjs` 的 `createChatMessage` 推送前彻底剥离 HTML/CSS 标签与实体。

## [1.6.4] - 2027-01-01

### Fixed / 跨层契约与稳定性全面修复（15 项）
- **Undo 防误删正式 PC（P0）**：`pc.advancement_apply` 补齐 `beforeSnapshot` / `id` / `uuid` / `name` / `docType`；`pc.swap_item` 补齐 `id` / `uuid` / `docType`；MCP `fvtt_assemble_pc` 对已有角色局部更新增加双保险（禁止写入 null `beforeSnapshot`），并修复 `swap_item` Undo 标签。
- **构建器与门禁（P0）**：`subclass-race.mjs` 兼容对象映射格式 `advancement` 与 Foundry 原生 `configuration.*` 字段，修复纯中文名 `identifier` 退化为 `"-"`；`validator.mjs` 在非 `isWorldPack` 场景放行世界私设 `Item.<16位id>` 授予引用。
- **默认文件夹与回执防爆（P1/P2）**：`fvtt_upsert_document` 去掉 `!params.data?._id` 误拦截（避免 `build` 产物丢失默认归档文件夹）；MCP `fvtt_upsert_document` / `fvtt_assemble_pc` / `fvtt_delete_document` 存完 Undo 后统一剥离 `beforeSnapshot`；`fvtt_lookup_reference` schema 补齐 `maxSnippetChars`。
- **PC 拼装、推进与消耗重绑（P1）**：`pc.assemble` 改用 `uuidToItemId` 写入 `advancementOrigin` 与 `value.added`（兼容汉化包保留旧 `compendiumSource`）；`pc.advancement_apply` 兼容数组格式 `advancement` 且 `ItemChoice` 追加合并 `value.added.${lvl}`；`pc.rebind_consumptions` 补齐权限校验与跨包 `Compendium.*` 解析。
- **合集包、鉴权与启动器（P1/P2）**：`importCompendiumDocument` 按 `preferredPacks` 与 2024 优先级打分排序（`place_tokens` 透传 `preferredPacks`）；`compendium.manage(upsert_entries)` 自动规整非法内嵌 `_id`；`hub.mjs` 兼容 `Authorization: Bearer <token>`；`player-launcher.mjs` 兼容非 `player` 角色上线；`documents.mjs` 修复 UUID 正则点号转义；`main.mjs` 动态读取模块清单版本号。

## [1.6.3] - 2027-01-01

### Fixed / 缺陷修复
- **`build` 兼容对象映射格式 `spec.activities` 与子类型简写**：`normalizeActivitySpecs` 同时支持数组、Foundry 原生 `{ [id16]: activity }` 对象映射与单个 `activity` 对象，`buildActivity` 补齐 `macroData`、`roll`、`flags` 与 `consumption.targets` 默认字段；`buildItem` 兼容 `spec.type` 字符串/对象简写；`buildMonster` 同步接入。
- **`lookupReference` 返回命中章节切片而非文件开头**：内置参考手册按 `##` 二级标题保留独立章节原文 `sectionText`，并新增 `sliceAroundMatch` 按命中关键词截取窗口（支持 `maxSnippetChars`，钳制 400–4000）；修正对 `.md` 误跑 YAML 头解析的问题。
- **`sandbox.test` 支持 `uuid` / `itemUuid` / `actorUuid` 并杜绝空测假通过**：无任何测试目标时直接返回 `ok: false`；支持 `fromUuid` 自动解析 Item/Actor（Actor 克隆至 `ZZZ_BridgeTest_` 前缀临时角色）；装备/武器默认自动装备并满足同调（`equipItem !== false`）；`runActivity` 找不到物品时明确返回 `no-item-to-run`；返回 `testedTarget` 供核验。

## [1.6.2] - 2027-01-01

### Added & Changed / 灵活选包与单项替换
- **Tiered pack priority & optional `FVTT_PREFERRED_PACKS`**: `preferredPacks` (matches packId, packLabel, packageName, or module title) > full 2024 module packs > built-in `dnd5e.*24` SRD packs > `world.*` / legacy `dnd5e.*`.
- **Alternative candidate transparency**: `pc.import_from_spec` now returns `alternatives` whenever multiple packs match the same entry name, and supports per-slot overrides (`raceUuid`, `backgroundUuid`, `classUuid`, `subclassUuid`).
- **New RPC `pc.swap_item`** (also in `fvtt_assemble_pc` & `bot-sdk`): swaps a single race/background/class/subclass/feat in place, cascades cleanup of old `advancementOrigin` granted children, expands new advancements, rebinds `itemUses`, and saves an Undo snapshot.

## [1.6.1] - 2027-01-01

### Changed / 安全与去硬编码
- Removed all personal hardcoded folder names, bot names, domains, and local machine paths across code, plugin manifests, docs, and tests.
- Default world folder is now driven by optional env var `FVTT_DEFAULT_FOLDER` (empty by default, leaving documents at root unless configured).
- Default upload directory `FVTT_UPLOAD_REL_PREFIX` now defaults to `fvtt-bridge-uploads`.
- `tools/sync-host-plugins.mjs` renders machine-local `mcp_config.json` and `.local-paths.json` from local `.env` / `process.env` without touching generic repository templates.
- `tools/headless-gm-connect.mjs` reads `FVTT_ENV_FILE` or local `.env` instead of hardcoded paths.
- Added permanent automated guard test `tests/no-personal-hardcode.test.mjs` into `npm test`.

## [1.6.0] - 2027-01-01 — 根治 PC 建卡 / 合集包检索 / 升级推进 / Undo / 离线参考索引 / 玩家全停

### 修复（Fixes）
- **PC 建卡**：`pc.assemble` 1 级角色也正确推进 HitPoints advancement；新建 Actor 统一经 `ensureFolderByName` 处理 `folderId`/`folderName`/`defaultFolderName`/`rootFolder`；`ItemGrant` 自动展开后回写 `value.added` 与 `advancementOrigin`；唯一选项 `Size` advancement 自动应用；输出 `pendingAdvancements` 与 `folder`；支持 `advancementChoices` 自动应用。
- **合集包检索**：新增 `compendiumPackPriority`（2024/玩家手册 > dnd5e. > world.）、60s TTL 进程内索引缓存与 `getCachedCompendiumIndexes`；`compendium.search` 显式 `packId` 忽略错误 `docType`；有 `query` 时按完全同名 100 > 前缀 60 > 包含 35（2024 +15 / world. +8）打分排序后再截取 `limit`，不再被无关包截断丢掉 2024 官方包。写/删合集包后自动 `clearCompendiumIndexCache()`。
- **升级推进**：`pc.advancement_apply` 支持 `Size` advancement；`ItemChoice` 空 pool 可直接选 `chosenItemUuids`；`ASI:feat`/`ItemChoice` 保留 `compendiumSource` 与 `advancementOrigin`；新增 `pc.rebind_consumptions`（`handlePcRebindConsumptions`）重绑 `itemUses` 消耗引用。
- **Undo / 文档**：`rvtt_upsert_document` 新增 `expandAdvancements`/`level`/`maxLevel`；已有 Actor 传 `data.items` 抛 `INVALID_ACTOR_ITEMS_UPDATE`；`fromUuid` 拷贝补写 `compendiumSource`；`clone_actor` 支持 `Compendium.*`/`Actor.*` UUID 拉取源数据。
- **离线参考索引**：`content-factory/ref-index.mjs` 不再硬编码本机工具包路径（`DEFAULT_TOOLKIT_ROOT = ''`），仅显式配置才加载外部工具包；自动索引仓库内置 3 份参考手册（dnd5e-533-schemas / automation-recipes / book-and-compendium-pipeline），`toolkitRoot` 返回 `'bundled'`。
- **玩家全停**：`bridge-hub/player-launcher.mjs` `stop({ all: true })` 遍历所有托管进程依次 `player.logout`（3s 超时）+ SIGTERM 并清空，返回 `stoppedCount` / `stoppedList`。

### 新增（New）
- `fvtt_assemble_pc` 支持 `op: assemble | import_from_spec | inspect_advancements | apply_advancements | rebind_consumptions`（`fvtt_upsert_document`/`fvtt_assemble_pc` 写操作统一 `hub.saveUndo` 返回 `snapshotId`）；`handlePcImportFromSpec` 同时检索世界物品 `game.items`（含私设子职如 `剑圣宗`）与合集包缓存索引。
- `bot-sdk/client.mjs` 新增 `assemblePc`、`importPcFromSpec`（保留 `importCharacter` 别名）、`rebindConsumptions`、`stopAllPlayers`。

### Tests
- 新增 `tests/pc-assembly-and-advancement.test.mjs`（`node:test` 纯离线 mock）：合集包优先级/缓存/排序、PC 1 级/7 级 HitPoints、ItemGrant 回写、Size 自动应用、`pendingAdvancements`、世界物品命中、Size/空 pool ItemChoice/ASI:feat 溯源/重绑、`INVALID_ACTOR_ITEMS_UPDATE`、`clone_actor` UUID、`stop({all:true})`、ref-index 无本机路径泄露。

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
