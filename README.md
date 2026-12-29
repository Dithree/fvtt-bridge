# fvtt-bridge

**[English](README.en.md) | [中文](README.md)**

> **Foundry VTT v13 通用桥接与 AI-PL 自动化套件** —— 让你的 AI（海豹骰 / DeepSeek Harness / Antigravity / 任意 MCP 客户端）既能作为 **GM 备团建卡工厂**，也能作为 **AI-PL（人工智能玩家）** 直接进房走位、攻击、施法、过检定、截战场图并自然 RP。

## 核心特性

- **无 Midi-QOL 也能玩（`vanilla-resolver` 自动降级）**：有 Midi-QOL 走完整自动化工作流；未安装 Midi-QOL 的原生 FVTT 世界自动降级为真实 Foundry 掷骰 + 确定性命中/暴击/伤害计算（GM 身份自动扣血，非 GM 玩家自动发聊天提示卡请 GM 扣血，绝不越权）。
- **多生物/怪群战斗三件套（正交不冲突）**：
  - `fvtt_bot_batch_act`：单次 RPC 批处理多单位移动/攻击/施法/结束回合，大幅压缩 Token 与往返耗时。
  - `mobRule` 集群规则开关：大群同质杂兵（如 10 个地精）按 DMG Mob Attacks 查表合并结算，告别刷屏。
  - `fvtt_bot_plan_horde` 轻型战术子代理：多兵种混编时可用廉价轻模型规划动作清单（离线自动回退启发式规划）。
- **战场截图（手机端看图神器）**：`fvtt_bot_screenshot` / `.fvtt截图` 自动围绕战斗角色智能裁剪（防超大地图爆内存），海豹侧直接输出 `[CQ:image,file=...]` 发图到群。
- **开箱即用的省钱与人设套件（全部集中在同一份 `.env`）**：
  - **3 层可移植人设模板**（默认开启）
  - **脑口分离**（默认开启：内心推理放 `<thought>` 自动隐藏，只把自然台词和战斗 RP 发到群聊）
  - **静默守卫 + 滚动消息合并**（默认开启：关键词零开销直通，普通闲聊由廉价模型拦截，模型与提示词均可配置）
  - **多群隔离**（默认关闭：按需开启按群号隔离上下文与怪物战术卡）
- **多端原生支持**：Foundry VTT 模块 + 本地 Hub + GM/Player 物理双隔离 MCP Server（20 个安全玩家工具）+ **海豹骰（SealDice）扩展**（自动对接 `aiplugin4` 共用网关密钥，也内置独立 `.aipl` 入口）+ DSH / Antigravity 插件同步。

## 快速开始

### 1. 环境准备与统一配置

前置要求：**Node.js ≥ 20**（零第三方 npm 依赖，克隆即用）。

```bash
cp .env.example .env
# 按需编辑 .env：填入 FVTT_BRIDGE_TOKEN、LLM_API_BASE、LLM_API_KEY 等
```

常用默认开关一览（均在 `.env` 内修改）：

| 配置项 | 默认值 | 说明 |
|---|---|---|
| `PERSONA_ENABLED` | `true` | 可移植 3 层人设模板 |
| `BRAIN_MOUTH_SPLIT_ENABLED` | `true` | 脑口分离（隐藏 `<thought>`，只吐自然发言） |
| `SILENT_GATE_ENABLED` | `true` | 静默守卫省钱模块（支持 `SILENT_GATE_MODEL` 与 `SILENT_GATE_PROMPT` 自定义） |
| `FVTT_SCREENSHOT_ENABLED` | `true` | 战场截图功能（`SEALDICE_IMAGE_FORMAT=cq_url`） |
| `MULTI_GROUP_ISOLATION_ENABLED` | `false` | 多群上下文与战术卡隔离 |
| `FVTT_VANILLA_FALLBACK` | `true` | 无 Midi-QOL 世界自动降级原生结算 |
| `FVTT_MOB_RULE` | `false` | DMG 集群攻击合并结算开关 |
| `FVTT_TACTICAL_SUBAGENT` | `true` | 轻型战术子代理开关 |

### 2. 安装 Foundry VTT 模块并启动 Hub

1. 将 `module/` 目录部署到 Foundry VTT 的 `Data/modules/fvtt-bridge/` 并在世界里启用该模块。
2. 启动本地 Hub：
   ```bash
   npm run hub
   ```

### 3. 接入不同宿主

- **海豹骰（SealDice）**：运行 `npm run sealdice:bridge`（默认 `127.0.0.1:8788`），上传 `sealdice/fvtt-bridge.js` 到海豹 WebUI 并重载。详见 [`sealdice/README.md`](sealdice/README.md)。
  - 已装 `aiplugin4` 的用户会自动注册全部 20 个 `fvtt_bot_*` 工具，与 `dnd-workbench` 查书插件天然共用 `aiplugin4` 网关与密钥。
  - 未装 `aiplugin4` 或希望使用本仓库独立人设/脑口分离/静默守卫的用户，在 `.env` 填入网关密钥后即可使用 `.aipl <话术>` 与 `.fvtt截图`。
- **MCP 客户端（DSH / Antigravity / Claude Desktop 等）**：
  - 玩家隔离模式（推荐给 AI-PL）：`npm run mcp:player`
  - GM 备团建卡模式：`npm run mcp`
- **同步 DSH / Antigravity 宿主插件**：
  ```bash
  npm run sync:plugins
  npm run sync:plugins:check
  ```

## 自检测试

```bash
npm test
```

## 致谢（Acknowledgements）

本项目的架构设计与生态适配借鉴或依赖了以下优秀的开源项目与社区生态，特此致谢：

- **[aiplugin4](https://github.com/baiyu-yu/plug-in)**：海豹骰生态通用 LLM 宿主插件，提供了 `globalThis.aiplugin4.registerTool` 工具注册协议、提示词段注入与 OpenAI 兼容模型配置规范。
- **[SealDice（海豹骰）](https://github.com/sealdice/sealdice-core)**：提供强大的 TRPG 骰娘核心、goja JS 扩展运行时与标准 CQ 码发图能力。
- **[MaiBot（麦麦）](https://github.com/MaiM-with-u/MaiBot)**：本仓库精简版 3 层人设模板、脑口分离与拟人化群聊表达机制的设计灵感来源。
- **[Foundry VTT](https://foundryvtt.com/)、[dnd5e](https://github.com/foundryvtt/dnd5e) 与 [Midi-QOL](https://gitlab.com/tposney/midi-qol)**：提供优秀的虚拟桌面引擎与 D&D 5e 自动化接口。

- **AI 编程助手**：本项目的设计、代码实现与文档整理过程借助了 Gemini 与 DeepSeek 等 AI 助手协同完成。

## License

[MIT](LICENSE)
