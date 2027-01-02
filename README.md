# fvtt-bridge

**[English](README.en.md) | [中文](README.md)**

> **Foundry VTT v13 通用桥接与战斗自动化套件** —— 让任意 MCP 客户端或 AI Agent（Claude Desktop / Cursor / DeepSeek Harness / Antigravity / 海豹骰 `aiplugin4`）既能作为 **GM 备团建卡工厂**，也能作为 **AI-PL（人工智能玩家）** 直接进房走位、攻击、施法、过检定与截取战场快照。

> 如需配合 **3 层可移植人设模板、脑口分离、可自定义静默守卫、多群隔离** 与 D&D 2024 中文查书/笔记库作为群聊宿主，请搭配兄弟仓库 **[Dithree/dnd-workbench](https://github.com/Dithree/dnd-workbench)** 使用。

## 核心特性

- **无 Midi-QOL 也能玩（`vanilla-resolver` 自动降级）**：有 Midi-QOL 走完整自动化工作流；未安装 Midi-QOL 的原生 FVTT 世界自动降级为真实 Foundry 掷骰 + 确定性命中/暴击/伤害计算（GM 自动扣血，非 GM 玩家自动发聊天提示卡请 GM 扣血，绝不越权）。
- **多生物/怪群战斗三件套（正交不冲突）**：
  - `fvtt_bot_batch_act`：单次 RPC 批处理多单位移动/攻击/施法/结束回合，大幅压缩 Token 与往返耗时。
  - `mobRule` 集群规则开关：大群同质杂兵（如 10 个地精）按 DMG Mob Attacks 查表合并结算，告别刷屏。
  - `fvtt_bot_plan_horde` 轻型战术子代理：多兵种混编时可用廉价轻模型规划动作清单（离线自动回退启发式规划）。
- **战场截图（手机端看图神器）**：`fvtt_bot_screenshot` / `.fvtt截图` 自动围绕战斗角色智能裁剪（防超大地图爆内存），海豹侧直接输出 `[CQ:image,file=...]` 发图到群。
- **多端原生支持**：Foundry VTT v13 模块 + 本地 Hub + GM/Player 物理双隔离 MCP Server（20 个安全玩家工具）+ 可选海豹骰扩展（自动向 `aiplugin4` 注册全部 20 个 `fvtt_bot_*` 工具并支持 `.fvtt截图`）。

## 快速开始

前置要求：**Node.js ≥ 20**（零第三方 npm 依赖，克隆即用）。

```bash
cp .env.example .env
# 按需编辑 .env（内置中英双语注释）：填入 FVTT_BRIDGE_TOKEN 与战斗/截图开关
```

| 配置项 | 默认值 | 说明 |
|---|---|---|
| `FVTT_VANILLA_FALLBACK` | `true` | 无 Midi-QOL 世界自动降级原生结算 |
| `FVTT_SCREENSHOT_ENABLED` | `true` | 战场截图功能（`FVTT_SCREENSHOT_MODE=combat`） |
| `FVTT_TACTICAL_SUBAGENT` | `true` | 轻型战术子代理开关 |
| `FVTT_MOB_RULE` | `false` | DMG 集群攻击合并结算开关 |

1. 将 `module/` 部署到 Foundry VTT 的 `Data/modules/fvtt-bridge/` 并在世界里启用该模块。
2. 启动 Hub：`npm run hub`
3. 接入宿主：
   - **玩家隔离 MCP（推荐给 AI-PL）**：`npm run mcp:player`（20 个安全玩家工具）
   - **GM 备团建卡 MCP**：`npm run mcp`
   - **可选海豹骰桥**：运行 `npm run sealdice:bridge`（默认 `127.0.0.1:8788`），上传 `sealdice/fvtt-bridge.js` 自动注册 20 个工具给 `aiplugin4`（或在 `dnd-workbench` 的 `.env` 中填入 `FVTT_BRIDGE_URL=http://127.0.0.1:8788` 联动）。

## 部署模式选择

- **模式 A（推荐 · 客户端分离部署）**：云端 FVTT 服务器**只安装纯前端 `module/`**（不装浏览器、零额外内存负担、无需公网映射或内网穿透）。在用户自己的电脑（Windows / macOS / Linux）或 Bot 宿主机运行 `npm run hub`，在 `.env` 设置 `FVTT_URL=https://你的云端FVTT地址` 并留空 `FVTT_UPLOAD_DIR`；无头浏览器会直接复用本机 Chrome / Edge 连入远程 FVTT，并通过 `ws://127.0.0.1:30990/ws` 回连本地 Hub，图片/头像上传会自动走 `file.upload` RPC（Foundry 原生 `FilePicker.upload`）传回云端。
- **模式 B（可选 · 云端同机部署）**：适合本地电脑不常开、且云端 FVTT 服务器内存 ≥4 GB 的场景。在云端同机部署 `fvtt-bridge-hub` 并填写 `FVTT_UPLOAD_DIR`（`FVTT_UPLOAD_MODE=auto` 会优先走本地直写）。
- **本机 SSH 回环隧道与统一设置页（v1.7.2）**：若 Chrome 142+/159 拦截公网 FVTT 页面连接本机 `ws://127.0.0.1:30990/ws`，可通过 Antigravity「FVTT Bridge 设置」面板、DSH 插件配置页或 `http://127.0.0.1:30990/settings` 一键启停本机 SSH 回环隧道并改开 `http://127.0.0.1:30000`。完整说明见 [docs/REMOTE_CONNECT_AND_SETUP.md](docs/REMOTE_CONNECT_AND_SETUP.md)。
- **免手动 `/join` 无头自动登录（v1.7.3）**：支持在三端设置页配置专用 Assistant GM 账号（`FVTT_HEADLESS_USER` / `FVTT_HEADLESS_ROLE=auto`）与只写不回显的密码（仅存本机 gitignored `.env`），开启 `FVTT_AUTO_HEADLESS_LOGIN=true` 后本机 Hub 启动或首次调工具无会话时自动先通隧道再拉起无头 Chrome/Edge 登录，免除每次重载手动点 `/join`。
- **完整 Bot 跑团中间件套件（v1.8.0）**：`bot-sdk/` 提供开箱即用的 `event-digest`（SSE 双层投递与防自回声）、`ttrpg-session`（`IDLE/LOOKUP/TTRPG_ACTIVE` 三态编排 + 传奇动作计数）、`tactics-store`（怪物战术卡与跑团常驻提示块）与 `doc-compact`（大文档限幅压缩），完整对接文档见 [docs/EXTERNAL_BOT_API.md](docs/EXTERNAL_BOT_API.md)。

## 自检测试

```bash
npm test
```

## 致谢（Acknowledgements）

- **[Foundry VTT](https://foundryvtt.com/)、[dnd5e](https://github.com/foundryvtt/dnd5e) 与 [Midi-QOL](https://gitlab.com/tposney/midi-qol)**：提供优秀的虚拟桌面引擎与 D&D 5e 自动化接口。
- **[SealDice（海豹骰）](https://github.com/sealdice/sealdice-core) 与 [aiplugin4](https://github.com/baiyu-yu/plug-in)**：提供可选的中文 TRPG 骰娘运行时、CQ 码发图与 `registerTool` 工具注册协议。
- **AI 编程助手**：本项目的设计、代码实现与文档整理过程借助了 Gemini 与 DeepSeek 等 AI 助手协同完成。

## License

[MIT](LICENSE)
