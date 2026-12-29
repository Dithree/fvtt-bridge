# Changelog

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
