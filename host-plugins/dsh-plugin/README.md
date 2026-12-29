# @local/dsh-fvtt-bridge

DeepSeek Harness (DSH) 原生 Cordis 插件，与 Antigravity 插件 `fvtt-bridge` 及 Cortico Bot 共享同一套 `D:\应用\DeepSeek Harness\fvtt-bridge\` 核心代码与 authoring 速查知识库。

## 提供的 16 个原生工具
`fvtt_status`、`fvtt_search_world`、`fvtt_search_compendium`、`fvtt_get_document`、`fvtt_get_scene_tactics`、`fvtt_lookup_reference`、`fvtt_build_document`、`fvtt_validate_document`、`fvtt_upsert_document`、`fvtt_assemble_pc`、`fvtt_manage_compendium`、`fvtt_delete_document`、`fvtt_undo`、`fvtt_gm_sandbox_test`、`fvtt_export_sheet_summary`、`fvtt_raw_bridge_rpc`。

## 配套技能与速查手册
位于 `skills/fvtt-gm-forge/`（同时同步至 `C:\Users\Disir\.dsh\skills\fvtt-gm-forge\`）：
- `SKILL.md`：工作流总入口与 16 工具矩阵
- `references/dnd5e-533-schemas.md`：权威键集与 `fvtt_build_document` 简写参数
- `references/automation-recipes.md`：4 个自动化模板、光环 4+1 铁律、内联 `ActivityMacro`、幂等钩子与 9 大红队坑
- `references/book-and-compendium-pipeline.md`：整本书/合集包 6 阶段流水线与三端同步说明

## 配置项（DSH 插件配置页）
- `fvttBridgeRoot`：共享仓库路径（默认 `D:\应用\DeepSeek Harness\fvtt-bridge`）
- `hubHost` / `hubPort`：默认 `127.0.0.1:30990`；切云端可改为 `<YOUR_FVTT_SERVER_IP>:30990`（此时自动关闭 `autoStartHub`）
- `hubToken`：鉴权 Token（本地可空，云端必填）
- `toolkitRoot`：官方 YAML 5.3.3 与图标池目录

## 自检与同步
```powershell
node selftest.mjs
cd "D:\应用\DeepSeek Harness\fvtt-bridge"
npm run sync:plugins
npm run sync:plugins:check
```
