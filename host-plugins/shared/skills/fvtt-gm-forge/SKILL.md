---
name: fvtt-gm-forge
description: 使用 fvtt-bridge 16 个工具在 Foundry VTT (v13.351 / dnd5e 5.3.3 / midi-qol 13.0.61) 中高效构建、校验、沙箱实测、写入单个条目或整本书/合集包（怪物、角色、法术、光环法术、武器、装备、专长、子职、种族与自动化）。
whenToUse: 当用户要求在 FVTT 中新增/修改/批量导入某本书、合集包、怪物、法术、光环法术、魔法物品、专长、子职、种族、背景或 PC 角色卡，或编写 dnd5e 5.3.3 / Midi-QOL / DAE 自动化特性时激活。
---

# FVTT GM 内容制造与整书合集包工作流（v1.7.4）

> **核心原则**：写新特性或录整本书前，**先按任务类型读下方 `references/` 速查手册，再用 `fvtt_lookup_reference` 与 `fvtt_build_document`，不要盲翻 Foundry 源码重新研究字段。**

## 按需查阅的内置参考手册（必读导航）

| 任务场景 | 先读哪份参考 | 解决什么问题 |
| :--- | :--- | :--- |
| 写新怪物 / PC / 法术 / 武器 / 装备 / 专长 / 子职 / 种族 / 合集包 JSON | [dnd5e-533-schemas.md](./references/dnd5e-533-schemas.md) | 权威键集、16 位 `_id`、`activities` / `advancement` / `ActiveEffect` 字段、`fvtt_build_document` 简写参数 |
| 写持续伤害、光环法术、减伤钩子、条件状态、攻击加值 Buff、内联宏或排错 | [automation-recipes.md](./references/automation-recipes.md) | 5 个内置 `automationTemplate`、光环 4+1 铁律、内联 `ActivityMacro`、幂等 `Hooks.on`、Midi-QOL/DAE 速查与 10 大红队坑 |
| 一口气录入整本书 / 批量构建并打包合集包 / 多端同步 | [book-and-compendium-pipeline.md](./references/book-and-compendium-pipeline.md) | 6 阶段流水线、判断表驱动模式、现有批量解析器清单、`world.<pack>` UUID 与 `sort` 规则、本地/云端/Cortico 同步 |

## 16 个高层工具矩阵（Antigravity 与 DSH 完全一致）

| 工具 | 用途 | 关键提示 |
| :--- | :--- | :--- |
| `fvtt_status` | 体检 Hub 与 Foundry 在线状态、活跃模块、工具包索引统计 | 开工第一步必调 |
| `fvtt_search_world` | 检索当前世界 Actor / Item / Scene / Macro / Folder | 查重、找目标文件夹或 ID |
| `fvtt_search_compendium` | 列出（`listOnly: true`）或检索合集包条目 | 拿官方 `spells24` 等绝对 UUID |
| `fvtt_get_document` | 读取指定文档全文（支持传 `tokenId` 读实时 `token.actor`） | 查运行时效果/HP 必须传 `tokenId` |
| `fvtt_get_scene_tactics` | 读取场景网格、墙体阻挡、距离与 Token 列表 | 战术验证与排布 |
| `fvtt_lookup_reference` | 检索官方 YAML 5.3.3、金标准样例、自动化规范与 1702 条官方图标池 | 严禁凭记忆猜字段/图标 |
| `fvtt_build_document` | 声明式构建 `monster`/`npc`/`pc`/`spell`/`weapon`/`equipment`/`consumable`/`feat`/`loot`/`subclass`/`class`/`race`/`background` 并自动跑 9 项门禁 | 支持 `automationTemplate` 免手写脆弱宏 |
| `fvtt_validate_document` | 对手工修改或外部 JSON 执行完整 9 项门禁校验 | 传 `isWorldPack: true` 校验合集包身份 |
| `fvtt_upsert_document` | 创建/更新任意 `Actor` / `Item`（含 `subclass`、`feat`、`spell`、`weapon`、`equipment`）/ `JournalEntry`（支持 `content` 自动包装为 `pages`）/ `Macro`；支持 `parentActorId`/`parentActorName` 嵌入、快捷 `img`/`tokenImg`、支持 `FVTT_DEFAULT_FOLDER` 默认文件夹；写前门禁校验 + 自动保存 Undo 快照 | 失败先看 `validation.errors` |
| `fvtt_assemble_pc` | 拼装完整 PC 角色卡（按条目 UUID 自动算 HP/AC/属性/法术位）；支持 `op: assemble / import_from_spec / inspect_advancements / apply_advancements / swap_item / rebind_consumptions`；遵循 `FVTT_DEFAULT_FOLDER` 默认文件夹，并自动回写 ItemGrant 的 `value.added` 与 `advancementOrigin` | 不要手算 PC 派生值 |
| `fvtt_manage_compendium` | 创建/管理/批量写入合集包（Item/Actor/Macro） | 注意 `metadata.id = world.<包名>` |
| `fvtt_delete_document` | 删除指定文档（保存 Undo 快照） | 禁止误删真实玩家卡 |
| `fvtt_undo` | 列出或恢复 Undo 快照（`op: "list" \| "restore"`） | 误操作一键回滚 |
| `fvtt_gm_sandbox_test` | 创建 `ZZZ_BridgeTest_` 隔离实体实测并在 `finally` 自动清理 | 必须核验 `ok: true` 且 `leftover === 0` |
| `fvtt_export_sheet_summary` | 导出可读中文角色卡摘要（Markdown） | 汇总核对角色卡 |
| `fvtt_raw_bridge_rpc` | 透传底层 Bridge RPC（仅高层工具未覆盖时用） | 高层工具优先 |

## 单条目 5 步标准流水线

1. **体检连接**：`fvtt_status` 确认在线世界与活跃自动化模块（`midi-qol`、`dae`、`auraeffects`）。
2. **查参考对齐**：读对应 `references/*.md` + `fvtt_lookup_reference` 对齐键集、UUID 与图标路径。
3. **构建与校验**：`fvtt_build_document`（或手工改后 `fvtt_validate_document`）确保 9 项门禁 0 错误。
4. **隔离沙箱实测**：含自动化/活动的新条目调用 `fvtt_gm_sandbox_test`（必要时 `runActivity: true`），确认 `leftover === 0`。
5. **写入与汇报**：`fvtt_upsert_document` / `fvtt_assemble_pc` 落盘，汇报文档 UUID、`snapshotId` 与实测证据。

## 整本书 / 合集包批量流水线（概要，详见手册）

1. **规则提取**：用源书文本或 `dnd-workbench` 核对精确数值，绝不编造。
2. **判断表驱动**：把“每条给什么 `activity` / `effect` / `automationTemplate` / `consumption`”拆成声明式 spec JSON，批量走 `fvtt_build_document` 或 `FVTT源码与解析工具包/01_解析工具/` 现有解析器。
3. **批量门禁**：全量过 `fvtt_validate_document`（`strictIcons: true` 可查无效图标）+ 红队自证。
4. **打包落盘**：`fvtt_manage_compendium` 或 `打包合集.mjs` / `打包Actor合集.mjs` 写入，`metadata.id` 严格用 `world.<包名>` 并透传 `sort`。
5. **抽样沙箱实测**：挑代表性法术、怪物、子职/专长各 1 个跑 `fvtt_gm_sandbox_test(runActivity: true)`，核验 `leftover === 0`。

## 环境与三端同步拓扑

- **本地 FVTT**：`http://127.0.0.1:30000`（Bridge Hub 默认 `ws://127.0.0.1:30990/ws`，`fvtt-bridge` 插件默认直连本地 Hub 并可自动拉起）。
- **方案 B 本机 SSH 回环隧道与无头自动登录（v1.7.2/v1.7.3/v1.7.4）**：在 `FVTT Bridge 设置` 面板（Antigravity 侧栏/全局、DSH 插件配置页或 `http://127.0.0.1:30990/settings`）配置 `FVTT_SSH_TARGET` / `FVTT_SSH_IDENTITY_FILE` 与专用 `FVTT_HEADLESS_USER` / `FVTT_AUTO_HEADLESS_LOGIN=true`（密码只写存入本机 `.env`），Hub 启动或首次 RPC 无会话时会自动先通隧道再无头登录，免手动点 `/join` 且不影响云端 Bot。详见 `<FVTT_BRIDGE_ROOT>/docs/REMOTE_CONNECT_AND_SETUP.md`。
- **分离部署（模式 A，推荐）**：云端 FVTT 只装 `module/`，用户本机/独立机跑 Hub + 本机 Chrome/Edge（`FVTT_URL` 指向云端地址，留空 `FVTT_UPLOAD_DIR`，`FVTT_UPLOAD_MODE=auto` 自动走 `file.upload` RPC 经 Foundry `FilePicker.upload` 回传素材）。
- **云端 FVTT（同机模式 B，可选）**：`http://<YOUR_FVTT_SERVER_IP>:30000` / `https://<YOUR_FVTT_DOMAIN>`（Docker 容器 `foundry`；部署 `fvtt-bridge` 与可选 `ext-img-proxy` 外链 WebP/CORS 代理；Bridge Hub `30990` 由 systemd `fvtt-bridge-hub.service` 托管，仅供白名单访问）。
- **AI 玩家建卡与模组统一落点**：使用 `fvtt_assemble_pc` 为 AI 玩家账号拼好角色卡后，提醒 GM 在 Foundry User Management 绑定 `game.user.character`（`combat.my_turn` 触发前提）。可通过环境变量 `FVTT_UPLOAD_REL_PREFIX`（默认 `fvtt-bridge-uploads`）与 `FVTT_DEFAULT_FOLDER` 统一指定上传目录与新建实体的默认世界文件夹。
- **单一事实源与同步命令**：`<FVTT_BRIDGE_ROOT>/host-plugins/` 是 Antigravity 与 DSH 双端插件的唯一源；改完插件或速查手册后在 `fvtt-bridge/` 下运行：
  - `npm run sync:plugins`（同步至 AGY 插件、DSH 插件与 DSH 技能目录）
  - `npm run sync:plugins:check`（SHA256 漂移体检）
- **与外部 Bot 联动**：若外部 Bot 与远端 `/opt/fvtt-bridge/` 共享同一套 `fvtt-bridge` 协议与内核，升级 `bridge-hub/`、`module/` 或 `content-factory/` 后须同步检查 Bot 侧对接与远端部署。
