# @local/dsh-fvtt-bridge

DeepSeek Harness (DSH) 原生 Cordis 插件，与 Antigravity 插件 `fvtt-bridge` 及其他外部 Bot 共享同一套 `<FVTT_BRIDGE_ROOT>` 核心代码与 authoring 速查知识库。

## 提供的 19 个原生工具
`fvtt_status`、`fvtt_search_world`、`fvtt_search_compendium`、`fvtt_get_document`、`fvtt_get_scene_tactics`、`fvtt_lookup_reference`、`fvtt_build_document`、`fvtt_validate_document`、`fvtt_upsert_document`、`fvtt_assemble_pc`、`fvtt_manage_compendium`、`fvtt_delete_document`、`fvtt_undo`、`fvtt_gm_sandbox_test`、`fvtt_export_sheet_summary`、`fvtt_gm_prep`、`fvtt_settings_panel`、`fvtt_bridge_settings`、`fvtt_raw_bridge_rpc`。

## 配套技能与速查手册
位于 `skills/fvtt-gm-forge/`（同时同步至 `~/.dsh/skills/fvtt-gm-forge/`）：
- `SKILL.md`：工作流总入口与 16 工具矩阵
- `references/dnd5e-533-schemas.md`：权威键集与 `fvtt_build_document` 简写参数
- `references/automation-recipes.md`：4 个自动化模板、光环 4+1 铁律、内联 `ActivityMacro`、幂等钩子与 9 大红队坑
- `references/book-and-compendium-pipeline.md`：整本书/合集包 6 阶段流水线与三端同步说明

## 配置项（DSH 插件配置页）
- `fvttBridgeRoot`：共享仓库路径（优先读环境变量 `FVTT_BRIDGE_ROOT` 或同步生成的 `.local-paths.json`）
- `hubHost` / `hubPort`：默认 `127.0.0.1:30990`；切云端可改为 `<YOUR_FVTT_SERVER_IP>:30990`（此时自动关闭 `autoStartHub`）
- `hubToken`：鉴权 Token（本地可空，云端必填）
- `defaultFolder` / `uploadRelPrefix` / `preferredPacks` / `toolkitRoot`：默认世界文件夹、上传相对前缀、优先合集包关键词与离线工具包目录
- `sshTarget` / `sshIdentityFile` / `sshPort` / `tunnelLocalPort` / `tunnelRemoteHost` / `tunnelRemotePort` / `autoStartTunnel`：方案 B 本机 SSH 回环隧道配置（绕过 Chrome 142+/159 本地网络拦截，与云端 Bot 物理隔离；详见 `<FVTT_BRIDGE_ROOT>/docs/REMOTE_CONNECT_AND_SETUP.md`）
- `fvttUrl` / `headlessUser` / `headlessPassword`（secret）/ `headlessRole` / `autoHeadlessLogin` / `headlessCanvas` / `headlessIdleSec`：本机免手动 `/join` 无头自动登录配置（推荐专用 Assistant GM 账号，密码仅透传内存/本地 `.env`，绝不写入 `.local-paths.json`）
- `toolProfile`：`gm`（默认 19 个 GM/备团/设置工具）、`play`（20 个安全玩家工具，含 `towardTokenId`、`strictPrepared`、`enforcePlayerView` 与战术卡管理）、`full`（39 个全量工具）

## 自检与同步
```powershell
node selftest.mjs
cd "<FVTT_BRIDGE_ROOT>"
npm run sync:plugins
npm run sync:plugins:check
```
