# 海豹骰（SealDice）接入 · fvtt-bridge（AI-PL 与 FVTT 战斗自动化）

本目录将 `fvtt-bridge` 的全部 19 个安全隔离玩家工具（含无 Midi-QOL 自动降级、多生物批量战斗 `fvtt_bot_batch_act`、DMG 集群攻击开关与轻型战术子代理）接入 **海豹骰（SealDice）**，并支持两种 LLM 接入方式：

1. **模式 A（推荐，与查书插件天然共用网关与密钥）：对接 `aiplugin4`**
   - 装好海豹生态通用 LLM 插件 **`aiplugin4`** 并配置好 OpenAI 兼容网关与密钥后，上传 `sealdice/fvtt-bridge.js` 并启动本地桥即可自动注册 19 个 `fvtt_bot_*` 工具。
   - 与 `dsh-dnd-workbench` 查书插件完全解耦，可只装其一，也可同时装并共用 `aiplugin4` 的同一套模型配置。
2. **模式 B（独立 AI-PL 对话入口 + 统一 `.env` 配置）**
   - 复制仓库根目录 `.env.example` 为 `.env`，填入 `LLM_API_BASE`、`LLM_API_KEY`、`LLM_MODEL`（也支持用 `FVTT_LLM_*` / `TACTICAL_LLM_*` 单独覆写模型）。
   - 内置开关（全部集中在同一个 `.env`）：
     - `PERSONA_ENABLED=true`（3 层可移植人设模板，默认开）
     - `BRAIN_MOUTH_SPLIT_ENABLED=true`（脑口分离，自动隐藏 `<thought>` 内心推演，默认开）
     - `MULTI_GROUP_ISOLATION_ENABLED=false`（多群隔离，默认关）
     - `FVTT_MOB_RULE=false`（DMG 集群攻击规则，默认关）
     - `FVTT_TACTICAL_SUBAGENT=true`（轻型战术子代理，默认开）
     - `FVTT_VANILLA_FALLBACK=true`（无 Midi-QOL 自动降级原生结算，默认开）

## 快速启动

```bash
# 1. 在 fvtt-bridge 仓库根目录复制配置模板（按需填写）
cp .env.example .env

# 2. 启动海豹 FVTT 桥（默认监听 127.0.0.1:8788，与查书桥 8787 互不冲突）
node sealdice/bridge/server.mjs
```

随后在海豹 WebUI → **扩展功能 → JS 扩展 → 上传插件** → 选择 `sealdice/fvtt-bridge.js` → **重载 JS**。

## 群聊指令

| 指令 | 说明 |
|---|---|
| `.fvtt状态` | 查看桥状态、当前开关、独立网关状态与 `aiplugin4` 工具注册数 |
| `.fvttai` / `.fvttai 重试` | 查看或重新向 `aiplugin4` 注册 19 个 `fvtt_bot_*` 工具 |
| `.aipl <话术>` | 调用内置 AI-PL 对话入口（含 3 层人设 + 脑口分离 + 工具调用循环） |
| `.aipl 重置` | 清空当前群（或全局）对话记忆 |
| `.aipl 战术 <内容>` | 为当前作用域记录怪物或角色战术卡 |
| `.fvtt帮助` | 查看帮助 |
