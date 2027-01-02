# FVTT Bridge GM 制造与操作规范（v1.8.0）

当任务涉及创建、修改、校验、批量导入或测试 Foundry VTT（v13.351 / dnd5e 5.3.3 / midi-qol 13.0.61）中的角色、怪物、法术、光环法术、武器、装备、消耗品、专长、子职、种族、背景或合集包时：

1. **先查后建，不翻源代码盲猜**：
   - 先读 `fvtt-gm-forge` 技能内置的三份速查参考（`references/dnd5e-533-schemas.md`、`references/automation-recipes.md`、`references/book-and-compendium-pipeline.md`）。
   - 调用 `fvtt_lookup_reference` 检索本机官方源包 YAML 5.3.3、官方图标池（1702 条）与金标准样例；严禁凭记忆猜字段名、键结构或图标路径。
   - **不编造派生值**：源书未给出的怪物技能加值、法术 DC、HP 上限、先攻与 PC 的 `mod`/`save`/`skills.total` 均交由 dnd5e 系统计算。

2. **声明式构建优先 + 9 项门禁**：
   - 先用 `fvtt_build_document` 产出合规结构并自动过完 9 项门禁校验；能用 `dnd5e 5.3.3` 原生 `activities` / `advancement` / `ActiveEffect` 解决的，绝不盲写脆弱世界宏。
   - 需要脚本逻辑时优先内联 `ActivityMacro`（`flags["midi-qol"].onUseMacroName = "[pass]ActivityMacro"` + `activities[id].macroData.command`），避免缺宏弹窗。
   - 光环法术必须满足 4+1 铁律：`emanationNoTemplate`、`activity.effects` 非空、`effect.transfer = false`、`flags.dae.selfTarget = true`、禁在转移光环中使用 `@item.*`。

3. **写前必验、写后可撤**：
   - `fvtt_upsert_document` 默认强制执行门禁校验并自动保存 Undo 快照；误操作优先调用 `fvtt_undo(op="restore")` 撤销。
   - 若手动拼装或修改了复杂 JSON，写入前必须先调用 `fvtt_validate_document`。

4. **隔离测试红线**：
   - 一切实机验证一律走 `fvtt_gm_sandbox_test`（`ZZZ_BridgeTest_` 前缀 + `finally` 彻底清理并核验 `leftover === 0`；支持直接传 `uuid` / `itemUuid` / `actorUuid` 或内联 `itemData` / `actorData`，缺目标报错绝不空测），**严禁触碰真实玩家角色卡**，也不要在未获授权时删除真实实体。

5. **运行时读数与整书/合集包纪律**：
   - 查看实时效果 / HP / 抗性时传 `tokenId` 读取 `token.actor`，不要误读静态 `game.actors`。
   - 批量录入整本书或合集包时，必须采用“判断表 JSON + 生成器 / `fvtt_build_document`”分离模式；World 合集包的 `metadata.id` 必须写为 `world.<包名>`，自引用 UUID 必须为 `Compendium.world.<包名>.Item.<16位id>`，并透传条目 `sort` 保持等级顺序。
   - 外链 WebP/图片若已部署 `ext-img-proxy` 同源代理（如 `<YOUR_FVTT_SERVER_IP>:30000` / `<YOUR_FVTT_DOMAIN>`），可直接填写外链地址自动代理加载。

6. **AI 玩家账号与模组统一落点约定（仅限 `fvtt-bridge` 本模组，不影响其他模组）**：
   - **服务器专属文件目录**：所有由本模组上传或生成的头像/立绘/指示物/素材一律落入 `FVTT_UPLOAD_REL_PREFIX` 指定的目录（公开默认 `fvtt-bridge-uploads/`），严禁往 `Data/` 根目录乱放。
   - **世界内默认文件夹**：可通过环境变量 `FVTT_DEFAULT_FOLDER` 指定新建 `Actor`、`Item`、`JournalEntry`、`Macro` 的默认归档文件夹（未配置且未传 `folderId`/`folderName` 时放根目录）；用户明确要求修改/移动其他角色或指定其他位置时按指令执行。
   - **`fvtt_assemble_pc` 现支持 `op: assemble / import_from_spec / inspect_advancements / apply_advancements / swap_item / rebind_consumptions`**：新建 PC 自动回写 `ItemGrant value.added` / `advancementOrigin`（无需手工补写升级推进项），并遵循 `FVTT_DEFAULT_FOLDER`。
- **角色卡绑定与防剧透**：为 AI 玩家账号建卡后，务必提醒 GM 在 Foundry User Management 绑定 `game.user.character`（`combat.my_turn` 触发硬前提）；若需 AI 执行跨角色/文件夹管理，可设 Assistant GM（`role: 3`），跑团查询侧统一传 `enforcePlayerView: true` 保持防剧透。
- **远程连接与设置页（v1.7.2/v1.7.3/v1.7.4/v1.8.0）**：若本机浏览器访问公网 FVTT 被 Chrome LNA/PNA 拦截，或希望免手动点 `/join` 自动上线，引导用户通过 `fvtt_settings_panel`、DSH 插件配置页或 `http://127.0.0.1:30990/settings` 启用 SSH 回环隧道与无头自动登录（推荐专用 Assistant GM 账号，密码仅存本机 `.env`；详见 `docs/REMOTE_CONNECT_AND_SETUP.md`）。跑团 Bot 接入详见 `docs/EXTERNAL_BOT_API.md`（`bot-sdk` 已内置事件瘦身双层投递、三态会话编排、怪物战术卡与大文档压缩）。
