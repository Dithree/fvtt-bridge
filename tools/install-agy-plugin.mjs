/**
 * 在 Antigravity 全局插件目录安装 fvtt-bridge 插件（MCP + 规则 + 技能）。
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(HERE, '..');
const PLUGIN_DIR = process.env.AGY_FVTT_PLUGIN_DIR
  || join(homedir(), '.gemini', 'config', 'plugins', 'fvtt-bridge');
const NODE_EXE = process.execPath;
const MCP_SCRIPT = join(REPO_ROOT, 'mcp-server', 'server.mjs');
const MCP_CWD = join(REPO_ROOT, 'mcp-server');

const pluginJson = {
  name: 'fvtt-bridge',
  displayName: 'FVTT Bridge（GM 内容制造与通用桥接）',
  version: JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')).version,
  description: '通过独立通用 FVTT Bridge 模块连接本地 Foundry VTT v13.351，提供 16 个高层 MCP 工具：官方 YAML/图标池检索、声明式 dnd5e 5.3.3 内容构建、9 项门禁校验、直连写入与 Undo、PC 拼装、ZZZ_ 隔离沙箱测试、战术几何感知与角色卡摘要导出。',
  suggestedPrompts: [
    '帮我查一下 FVTT Bridge 当前连接状态与活跃自动化模块',
    '按这段规则文本生成一个 dnd5e 5.3.3 怪物并做 ZZZ_ 隔离沙箱测试',
    '创建一个三环光环法术，校验 4+1 铁律并写入当前世界',
  ],
};

const mcpConfigJson = {
  mcpServers: {
    'fvtt-bridge': {
      command: NODE_EXE,
      args: [MCP_SCRIPT],
      cwd: MCP_CWD,
      env: {
        FVTT_BRIDGE_HOST: process.env.FVTT_BRIDGE_HOST || '127.0.0.1',
        FVTT_BRIDGE_PORT: process.env.FVTT_BRIDGE_PORT || '30990',
        ...(process.env.FVTT_TOOLKIT_ROOT ? { FVTT_TOOLKIT_ROOT: process.env.FVTT_TOOLKIT_ROOT } : {}),
        ...(process.env.FVTT_DEFAULT_FOLDER ? { FVTT_DEFAULT_FOLDER: process.env.FVTT_DEFAULT_FOLDER } : {}),
      },
    },
  },
};

const rulesMd = `# FVTT Bridge GM 制造与操作规范

当任务涉及创建、修改、校验或测试 Foundry VTT（v13.351 / dnd5e 5.3.3）中的角色、怪物、法术、光环法术、武器、装备、专长、子职、种族或合集包时：

1. **先查后建**：优先调用 \`fvtt_lookup_reference\` 检索本机官方源包 YAML 5.3.3、官方图标池与金标准样例，严禁凭记忆猜字段或图标路径。
2. **声明式构建优先**：先用 \`fvtt_build_document\` 产出合规结构并自动跑 9 项门禁校验；能用 \`dnd5e 5.3.3\` 原生 Activities / ActiveEffects 解决的，绝不盲写脆弱世界宏；需要脚本逻辑时优先内联 \`ActivityMacro\`。
3. **写前必验、写后可撤**：\`fvtt_upsert_document\` 默认强制执行门禁校验并保存 Undo 快照；误操作优先调用 \`fvtt_undo(op="restore")\` 撤销。
4. **隔离测试红线**：一切实机验证一律走 \`fvtt_gm_sandbox_test\`（\`ZZZ_BridgeTest_\` 前缀 + \`finally\` 彻底清理并核验 \`leftover === 0\`），**严禁触碰真实玩家角色卡**，也不要在未获授权时删除真实实体。
5. **运行时读数**：查看实时效果/HP/抗性时传 \`tokenId\` 读取 \`token.actor\`，不要误读静态 \`game.actors\`。
`;

const skillMd = `---
name: fvtt-gm-forge
description: 使用 fvtt-bridge MCP 工具在 Foundry VTT (v13.351 / dnd5e 5.3.3) 中高效地从规则文本构建、校验、沙箱实测并写入怪物、角色、法术、光环法术、物品、专长、子职与合集包。
---

# FVTT GM 内容制造工作流

## 标准 5 步流水线

1. **体检连接**：调用 \`fvtt_status\` 确认 Bridge Hub 与 Foundry GM 会话在线，并读取当前活跃自动化模块（如 \`midi-qol\`、\`dae\`、\`auraeffects\`）。
2. **参考对齐**：调用 \`fvtt_lookup_reference\`（\`category: "official_yaml" | "golden" | "automation" | "icon"\`）确认目标结构的权威键集、UUID 与合法官方图标路径。
3. **声明式构建 + 门禁校验**：
   - 常规怪物 / 法术 / 光环法术 / 物品 / 子职 / 种族 / PC 骨架 → 调用 \`fvtt_build_document\`。
   - 若手工调整了复杂 JSON → 务必调用 \`fvtt_validate_document\` 过完 9 项门禁。
   - 光环法术自动核验 4+1 铁律：\`emanationNoTemplate\`、\`activity.effects\` 非空、\`effect.transfer = false\`、\`flags.dae.selfTarget = true\`、禁 \`@item.\`。
4. **ZZZ_ 隔离实测**：对含自动化/活动的新条目调用 \`fvtt_gm_sandbox_test\`（必要时 \`runActivity: true\`），确认 \`ok: true\` 且 \`leftover: 0\`。
5. **写入与汇报**：调用 \`fvtt_upsert_document\` / \`fvtt_assemble_pc\` / \`fvtt_manage_compendium\` 落盘（自动保存 Undo 快照）；汇报文档 UUID、\`snapshotId\` 与验证证据。
`;

mkdirSync(join(PLUGIN_DIR, 'rules'), { recursive: true });
mkdirSync(join(PLUGIN_DIR, 'skills', 'fvtt-gm-forge'), { recursive: true });

writeFileSync(join(PLUGIN_DIR, 'plugin.json'), `${JSON.stringify(pluginJson, null, 2)}\n`, 'utf8');
writeFileSync(join(PLUGIN_DIR, 'mcp_config.json'), `${JSON.stringify(mcpConfigJson, null, 2)}\n`, 'utf8');
writeFileSync(join(PLUGIN_DIR, 'rules', 'AGENTS.md'), rulesMd, 'utf8');
writeFileSync(join(PLUGIN_DIR, 'skills', 'fvtt-gm-forge', 'SKILL.md'), skillMd, 'utf8');

// 回读校验 JSON 合法性
JSON.parse(readFileSync(join(PLUGIN_DIR, 'plugin.json'), 'utf8'));
JSON.parse(readFileSync(join(PLUGIN_DIR, 'mcp_config.json'), 'utf8'));

console.log(JSON.stringify({
  ok: true,
  pluginDir: PLUGIN_DIR,
  nodeExe: NODE_EXE,
  mcpScript: MCP_SCRIPT,
  files: [
    'plugin.json',
    'mcp_config.json',
    'rules/AGENTS.md',
    'skills/fvtt-gm-forge/SKILL.md',
  ],
}, null, 2));
