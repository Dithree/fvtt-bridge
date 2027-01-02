import { FVTT_PLAYER_TOOLS, callFvttPlayerTool } from './player-tool-specs.mjs';
/**
 * fvtt-bridge MCP 工具定义与执行器（19 个高层工具）。
 * 写入前自动跑 validateDocument 门禁校验，并自动向 Bridge Hub 写入 Undo 快照。
 */
import { compactRawDocumentResponse } from '../bot-sdk/doc-compact.mjs';
import { createHubClient } from '../bridge-hub/client.mjs';
import { createContentFactory } from '../content-factory/index.mjs';

const factory = createContentFactory();

function getDefaultWorldFolder() {
  return String(process.env.FVTT_DEFAULT_FOLDER || '').trim();
}

function getPreferredPacks() {
  return String(process.env.FVTT_PREFERRED_PACKS || '')
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);
}
const defaultHub = createHubClient();

export const FVTT_BRIDGE_TOOLS = Object.freeze([
  {
    name: 'fvtt_status',
    description: '获取 FVTT Bridge Hub 连接状态、在线会话以及当前活跃 FVTT 世界信息（自动化模块、合集包统计、活跃场景、画布状态、能力列表）。',
    inputSchema: {
      type: 'object',
      properties: {
        target: { type: 'object', description: '可选路由目标 { sessionId?, role?, world? }' },
      },
    },
  },
  {
    name: 'fvtt_search_world',
    description: '检索当前 FVTT 世界中的 Actor / Item / Scene / Macro / Folder。',
    inputSchema: {
      type: 'object',
      properties: {
        docTypes: { type: 'array', items: { type: 'string' }, description: '默认 ["Actor","Item","Scene","Macro","Folder"]' },
        query: { type: 'string', description: '名称或 ID 关键词' },
        subtype: { type: 'string', description: '文档子类型（如 npc / character / spell / feat）' },
        folder: { type: 'string', description: '文件夹名过滤' },
        limit: { type: 'number', description: '最大返回条数（默认 50）' },
        target: { type: 'object' },
      },
    },
  },
  {
    name: 'fvtt_search_compendium',
    description: '列出合集包或按关键词/类型检索 FVTT game.packs 中的条目（返回真实 Compendium UUID）。',
    inputSchema: {
      type: 'object',
      properties: {
        listOnly: { type: 'boolean', description: '为 true 时仅返回合集包清单' },
        docType: { type: 'string', description: 'Item 或 Actor（默认 Item）' },
        subtype: { type: 'string', description: '子类型过滤（如 spell / class / subclass / race / npc）' },
        query: { type: 'string', description: '名称或 identifier 关键词' },
        packId: { type: 'string', description: '限定合集包 ID' },
        preferredPacks: { type: 'array', items: { type: 'string' }, description: '可选：优先合集包 ID/名称/模块标题关键词列表（高于默认分层；未传则读 FVTT_PREFERRED_PACKS）' },
        includeHidden: { type: 'boolean', description: '可选：为 true 时包含世界/搜索中已隐藏的合集包（默认 false，自动屏蔽隐藏包）' },
        respectBrowserHidden: { type: 'boolean', description: '可选：为 true 时同时屏蔽仅在 dnd5e 车卡器中隐藏（通道分离）的合集包（默认 false）' },
        limit: { type: 'number', description: '最大返回条数（默认 50）' },
        target: { type: 'object' },
      },
    },
  },
  {
    name: 'fvtt_get_document',
    description: '读取指定文档详情（默认 summary 模式正确提取 dnd5e 5.3.3 派生值与嵌入 activities；传 tokenId 可读运行时 token.actor；读取 Actor 原始文档支持 parentActorId/parentActorName、itemFilter 按名展开单项与 compact 压缩限幅）。',
    inputSchema: {
      type: 'object',
      properties: {
        uuid: { type: 'string' },
        docType: { type: 'string' },
        id: { type: 'string' },
        parentActorId: { type: 'string', description: '读取嵌入物品时的所属 Actor ID' },
        parentActorName: { type: 'string', description: '读取嵌入物品时的所属 Actor 名称（支持 "self"）' },
        itemFilter: { type: 'string', description: 'mode="raw" 读 Actor 时按名称或 identifier 子串仅展开匹配物品完整配置' },
        compact: { type: 'boolean', description: 'mode="raw" 时设为 true 启用噪声剥离、items 索引化与 7500 字符限幅（默认 false 保留全文）' },
        fullRaw: { type: 'boolean', description: '显式跳过 compact 压缩返回完整原始 JSON' },
        tokenId: { type: 'string', description: '场景 Token ID（优先读 token.actor 运行时状态）' },
        mode: { type: 'string', enum: ['summary', 'raw'], description: '默认 summary' },
        target: { type: 'object' },
      },
    },
  },
  {
    name: 'fvtt_get_scene_tactics',
    description: '基于 scene.walls / grid / tokens 的纯几何战术态势分析：距离、高度差、视线遮挡（尊重门开关与单向墙）与绕墙 A* 路径。',
    inputSchema: {
      type: 'object',
      properties: {
        sceneId: { type: 'string' },
        viewerTokenId: { type: 'string' },
        targetTokenIds: { type: 'array', items: { type: 'string' } },
        includePaths: { type: 'boolean', description: '是否计算 A* 绕墙路径（默认 true）' },
        maxRangeFt: { type: 'number', description: '最大筛查距离（默认 300 尺）' },
        target: { type: 'object' },
      },
    },
  },
  {
    name: 'fvtt_lookup_reference',
    description: '检索本机官方 dnd5e 5.3.3 YAML 源包、官方图标池、金标准样例与自动化成品，确保字段与图标零幻觉。',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '检索关键词（英文/中文/路径片段）' },
        category: { type: 'string', enum: ['all', 'official_yaml', 'golden', 'automation', 'icon'], description: '默认 all' },
        limit: { type: 'number', description: '最大条数（默认 15）' },
        maxSnippetChars: { type: 'number', description: '单条参考手册 snippet 最大字符数（400-4000，默认 1600）' },
        includeSnippet: { type: 'boolean', description: '是否附带文件内容片段（默认 true）' },
      },
    },
  },
  {
    name: 'fvtt_build_document',
    description: '离线声明式构建符合 dnd5e 5.3.3 schema 的怪物/法术/光环法术/武器/装备/专长/子职/种族/PC骨架，并自动执行 9 项门禁校验。',
    inputSchema: {
      type: 'object',
      required: ['kind', 'spec'],
      properties: {
        kind: {
          type: 'string',
          enum: ['monster', 'npc', 'spell', 'weapon', 'equipment', 'consumable', 'feat', 'loot', 'subclass', 'class', 'race', 'background', 'pc', 'character'],
        },
        spec: { type: 'object', description: '声明式规格对象' },
        autoFixIcons: { type: 'boolean', description: '默认 true' },
        strictIcons: { type: 'boolean', description: '默认 false' },
      },
    },
  },
  {
    name: 'fvtt_validate_document',
    description: '对任意 Foundry Actor/Item 或 Compendium 导出包 JSON 执行 9 项 dnd5e 5.3.3 实证门禁校验。',
    inputSchema: {
      type: 'object',
      required: ['document'],
      properties: {
        document: { type: 'object' },
        strictIcons: { type: 'boolean', description: '默认 false' },
        isWorldPack: { type: 'boolean', description: '默认 false' },
      },
    },
  },
  {
    name: 'fvtt_upsert_document',
    description: '向 FVTT 世界创建/更新任意文档（Actor/Item 含子职 subclass、特性 feat、法术 spell、武器装备等/JournalEntry/Macro/Folder）或从合集包拷贝导入；支持 parentActorId/parentActorName 写入嵌入式物品、快捷 img/tokenImg、日记 content 自动包装为 pages；未指定文件夹且配置了 FVTT_DEFAULT_FOLDER 时新建顶层文档自动归入对应世界文件夹。写入前自动跑 9 项门禁校验（可用 skipValidation 覆盖），成功后自动保存 Undo 快照。',
    inputSchema: {
      type: 'object',
      properties: {
        docType: { type: 'string', enum: ['Actor', 'Item', 'JournalEntry', 'Folder', 'Macro'], description: '默认 Item' },
        data: { type: 'object' },
        id: { type: 'string' },
        parentActorId: { type: 'string', description: '向指定 Actor ID 嵌入 Item 时填写' },
        parentActorName: { type: 'string', description: '向指定 Actor 名称（支持 "self"）嵌入 Item 时填写' },
        parentTokenId: { type: 'string', description: '向场景中未链接 NPC Token 的运行时合成 Actor 嵌入/更新 Item 时填写（避免误改世界原型 Actor）' },
        fromUuid: { type: 'string', description: '从合集包 UUID 拷贝导入' },
        img: { type: 'string', description: '快捷设置头像或物品图标路径' },
        tokenImg: { type: 'string', description: 'Actor 快捷设置原型指示物贴图路径' },
        content: { type: 'string', description: 'JournalEntry 快捷正文（无 pages 时自动包装为单页 text）' },
        folderName: { type: 'string', description: '自动匹配或创建文件夹' },
        folderId: { type: 'string' },
        rootFolder: { type: 'boolean', description: 'true 时强制放在根目录，忽略 FVTT_DEFAULT_FOLDER 默认文件夹' },
        strictIcons: { type: 'boolean' },
        expandAdvancements: { type: 'boolean', description: '可选：内嵌 class/subclass/race/background 时自动展开 ItemGrant 特性与熟练（默认 false）' },
        level: { type: 'number', description: '可选：目标等级（用于展开 HitPoints/ItemGrant 最高等级）' },
        maxLevel: { type: 'number', description: '可选：展开升级推进项的最高等级' },
        skipValidation: { type: 'boolean', description: '仅在明确调试时设为 true' },
        label: { type: 'string', description: 'Undo 记录说明' },
        target: { type: 'object' },
      },
    },
  },
  {
    name: 'fvtt_assemble_pc',
    description: '按 dnd5e 5.3.3 规则拼装/导入/检查/推进/替换/重绑玩家角色卡。op 支持 assemble（默认，按 UUID 拼装）、import_from_spec（按名称匹配世界物品+合集包，并返回同名候选 alternatives）、inspect_advancements（查看待选 advancement）、apply_advancements（批量应用选择）、swap_item（精准替换旧种族/背景/职业/子职/专长并级联清理旧衍生特性）、rebind_consumptions（重绑 itemUses 消耗）。支持 preferredPacks 或 raceUuid/backgroundUuid/classUuid/subclassUuid 指定来源包。写入时自动存 Undo 快照。',
    inputSchema: {
      type: 'object',
      required: [],
      properties: {
        op: { type: 'string', enum: ['assemble', 'import_from_spec', 'inspect_advancements', 'apply_advancements', 'swap_item', 'rebind_consumptions'], description: '默认 assemble' },
        preferredPacks: { type: 'array', items: { type: 'string' }, description: '可选：优先合集包 ID/名称/模块标题关键词列表' },
        raceUuid: { type: 'string', description: '可选：显式指定种族 UUID 覆盖同名检索' },
        backgroundUuid: { type: 'string', description: '可选：显式指定背景 UUID 覆盖同名检索' },
        classUuid: { type: 'string', description: '可选：显式指定职业 UUID 覆盖同名检索' },
        subclassUuid: { type: 'string', description: '可选：显式指定子职 UUID 覆盖同名检索' },
        oldItemId: { type: 'string', description: 'swap_item：旧条目 ID' },
        oldItemType: { type: 'string', description: 'swap_item：旧条目类型（race/background/class/subclass/feat）' },
        oldItemName: { type: 'string', description: 'swap_item：旧条目名称' },
        newUuid: { type: 'string', description: 'swap_item：新条目精确 UUID' },
        newName: { type: 'string', description: 'swap_item：新条目名称（配合 packId/preferredPacks 检索）' },
        packId: { type: 'string', description: 'swap_item：限定新条目来源合集包 ID' },
        cleanupGrantedChildren: { type: 'boolean', description: 'swap_item：是否级联清理旧条目授予的衍生特性（默认 true）' },
        actorId: { type: 'string', description: '可选：更新已有 PC' },
        name: { type: 'string' },
        spec: { type: 'object', description: '{ abilities, hp, level, classLevels, currency, biography, equippedNames[], preparedSpells[], alwaysPreparedSpells[], itemsFromUuid[], items[] }' },
        level: { type: 'number', description: '可选：目标角色等级（自动提升职业等级与 HitPoints advancement）' },
        maxLevel: { type: 'number', description: '可选：展开 ItemGrant 与 Trait grants 的最高等级' },
        expandAdvancements: { type: 'boolean', description: '可选：是否自动展开 ItemGrant（默认 true）' },
        applyTraitGrants: { type: 'boolean', description: '可选：是否自动应用固定 Trait grants（默认 true）' },
        refillSlots: { type: 'boolean', description: '可选：是否自动回满法术位（默认 true）' },
        folderName: { type: 'string' },
        folderId: { type: 'string' },
        defaultFolderName: { type: 'string' },
        rootFolder: { type: 'boolean' },
        replaceItems: { type: 'boolean' },
        choices: { type: 'array', description: 'apply_advancements 用的分支选择列表' },
        advancementChoices: { type: 'array', description: 'assemble/import_from_spec 后自动应用的 advancement 选择' },
        className: { type: 'string' },
        subclassName: { type: 'string' },
        raceName: { type: 'string' },
        backgroundName: { type: 'string' },
        spellNames: { type: 'array' },
        featNames: { type: 'array' },
        itemNames: { type: 'array' },
        abilities: { type: 'object' },
        classLevels: { type: 'object' },
        target: { type: 'object' },
      },
    },
  },
  {
    name: 'fvtt_manage_compendium',
    description: '管理 FVTT 合集包：创建 World Compendium（强制 world.<name>）、批量写入条目、导出或删除条目。',
    inputSchema: {
      type: 'object',
      required: ['op'],
      properties: {
        op: { type: 'string', enum: ['create_pack', 'upsert_entries', 'export_pack', 'delete_entry', 'import_entry'] },
        packId: { type: 'string' },
        name: { type: 'string' },
        label: { type: 'string' },
        docType: { type: 'string', enum: ['Item', 'Actor', 'Macro'] },
        entries: { type: 'array', items: { type: 'object' } },
        folders: { type: 'array', items: { type: 'object' } },
        entryId: { type: 'string' },
        uuid: { type: 'string', description: 'import_entry 时可直接传合集包 UUID（如 Compendium.dnd5e.actors24.Actor.xxx）' },
        cr: { type: 'number', description: 'import_entry 按名称查怪物合集包时的可选 CR 过滤' },
        folder: { type: 'string', description: 'import_entry 导入世界后的目标文件夹 ID' },
        reuseExisting: { type: 'boolean', description: 'import_entry 默认 true：若世界已存在同源导入文档则直接复用' },
        target: { type: 'object' },
      },
    },
  },
  {
    name: 'fvtt_delete_document',
    description: '删除 FVTT 文档（硬安全锁：拒绝删除非 ZZZ_ 前缀真实 PC，除非显式传 confirmRealEntity: true）；删除前自动存 Undo 快照。',
    inputSchema: {
      type: 'object',
      properties: {
        uuid: { type: 'string' },
        docType: { type: 'string' },
        id: { type: 'string' },
        parentActorId: { type: 'string' },
        confirmRealEntity: { type: 'boolean', description: '默认 false' },
        target: { type: 'object' },
      },
    },
  },
  {
    name: 'fvtt_undo',
    description: '查看最近的 Undo 快照列表，或恢复指定 snapshotId（不传 snapshotId 时恢复最新一条）。',
    inputSchema: {
      type: 'object',
      properties: {
        op: { type: 'string', enum: ['list', 'restore'], description: '默认 list' },
        snapshotId: { type: 'string' },
        limit: { type: 'number', description: 'list 时最大条数（默认 20）' },
        target: { type: 'object' },
      },
    },
  },
  {
    name: 'fvtt_gm_sandbox_test',
    description: '在隔离的 ZZZ_BridgeTest_ 临时角色与 Token 上验证派生值、token.actor.effects 与可选 activity.use() 执行（支持直接传 uuid / itemUuid / actorUuid 或内联 itemData / actorData；缺目标时返回 ok: false 绝不空测），并在 finally 彻底清理汇报 leftover（应为 0）。',
    inputSchema: {
      type: 'object',
      properties: {
        uuid: { type: 'string', description: '待测 Item 或 Actor UUID（如 Item.xxx / Actor.xxx）' },
        itemUuid: { type: 'string', description: '待测 Item UUID' },
        actorUuid: { type: 'string', description: '待测 Actor UUID（克隆到临时 ZZZ_BridgeTest_ 角色）' },
        itemData: { type: 'object' },
        actorData: { type: 'object' },
        equipItem: { type: 'boolean', description: '测试装备/武器时是否自动装备并满足同调（默认 true）' },
        activityId: { type: 'string' },
        runActivity: { type: 'boolean', description: '默认 false' },
        timeoutMs: { type: 'number', description: '2000-20000，默认 10000' },
        target: { type: 'object' },
      },
    },
  },
  {
    name: 'fvtt_export_sheet_summary',
    description: '把 FVTT 中的指定角色卡/怪物卡导出为适合发 QQ 群的中文 Markdown 或 JSON 摘要。',
    inputSchema: {
      type: 'object',
      properties: {
        uuid: { type: 'string' },
        actorId: { type: 'string' },
        tokenId: { type: 'string' },
        name: { type: 'string' },
        format: { type: 'string', enum: ['markdown', 'json'], description: '默认 markdown' },
        target: { type: 'object' },
      },
    },
  },
  {
    name: 'fvtt_gm_prep',
    description:
      'GM 备团与战斗控场工具：place_tokens（在当前/指定场景放置 Token，支持世界 Actor 与合集包 uuid/actorUuid/packId/actorName+cr 自动导入并去重）、import_compendium（从合集包导入 Actor/Item/JournalEntry 到世界）、remove_tokens（移除场景 Token）、list_scene_tokens（查看场景 Token）、combat_control（战斗控制：一键开战推荐 start_all，另支持 start/add/add_all/roll_all/roll_npc/next_turn/set_defeated/end，且 next_turn 自动跳过 0 HP 倒地 NPC）。',
    inputSchema: {
      type: 'object',
      required: ['op'],
      properties: {
        op: { type: 'string', enum: ['place_tokens', 'import_compendium', 'remove_tokens', 'list_scene_tokens', 'combat_control'] },
        sceneId: { type: 'string' },
        sceneName: { type: 'string' },
        tokens: { type: 'array', items: { type: 'object' } },
        uuid: { type: 'string' },
        packId: { type: 'string' },
        entryId: { type: 'string' },
        name: { type: 'string' },
        docType: { type: 'string' },
        cr: { type: 'number' },
        tokenIds: { type: 'array', items: { type: 'string' } },
        tokenId: { type: 'string', description: 'combat_control(set_defeated) 目标 Token ID' },
        defeated: { type: 'boolean', description: 'combat_control(set_defeated) 是否标为倒地/击败' },
        combatOp: { type: 'string', enum: ['start_all', 'start', 'add', 'add_all', 'roll_all', 'roll_npc', 'next_turn', 'set_defeated', 'end'] },
        target: { type: 'object' },
      },
    },
  },
  {
    name: 'fvtt_settings_panel',
    title: 'FVTT Bridge 设置',
    description: '打开 FVTT Bridge 可视化设置面板：管理方案 B 本机 SSH 回环隧道、默认文件夹/上传前缀/优先合集包及跨平台用户说明。',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    _meta: {
      ui: { resourceUri: 'ui://fvtt-bridge/settings.html' },
      'com.google.antigravity/ui': {
        entrypoints: [
          { type: 'aux_pane', title: 'FVTT Bridge 设置' },
          { type: 'global', title: 'FVTT Bridge 设置' },
        ],
      },
    },
  },
  {
    name: 'fvtt_bridge_settings',
    description: '读取或保存 FVTT Bridge 本地配置（.env 白名单非密钥项，含只写不回显的 playerPassword）并控制方案 B SSH 回环隧道与无头自动登录（tunnel_status/start/stop、headless_status/start/stop）。',
    inputSchema: {
      type: 'object',
      properties: {
        op: { type: 'string', enum: ['get', 'save', 'tunnel_status', 'tunnel_start', 'tunnel_stop', 'headless_status', 'headless_start', 'headless_stop'], description: '操作类型（默认 get）' },
        settings: { type: 'object', description: 'op=save 时提交的白名单配置键值对' },
        playerPassword: { type: 'string', description: 'op=save 时只写不回显的无头登录密码（写入 .env FVTT_PLAYER_PASSWORD）' },
        clearPlayerPassword: { type: 'boolean', description: 'op=save 时设为 true 清空已保存的 FVTT_PLAYER_PASSWORD' },
        tunnel: { type: 'object', description: 'op=tunnel_start 时的可选隧道覆盖参数' },
        headless: { type: 'object', description: 'op=headless_start 时的可选无头登录覆盖参数' },
      },
    },
  },
  {
    name: 'fvtt_raw_bridge_rpc',
    description: '高级透传通道：直接调用 FVTT Bridge 任意已注册 RPC action。',
    inputSchema: {
      type: 'object',
      required: ['action'],
      properties: {
        action: { type: 'string' },
        params: { type: 'object' },
        target: { type: 'object' },
        timeoutMs: { type: 'number' },
      },
    },
  },
]);

export const FVTT_TOOL_PROFILES = Object.freeze({
  gm: FVTT_BRIDGE_TOOLS,
  play: FVTT_PLAYER_TOOLS,
  full: Object.freeze([...FVTT_BRIDGE_TOOLS, ...FVTT_PLAYER_TOOLS]),
});

export function getFvttToolsForProfile(profile = 'gm') {
  const key = String(profile || 'gm').trim().toLowerCase();
  return FVTT_TOOL_PROFILES[key] || FVTT_BRIDGE_TOOLS;
}

function checkWriteError(rpcRes) {
  if (!rpcRes?.ok) {
    return { ok: false, error: rpcRes?.error || { code: 'RPC_FAILED', message: 'Bridge RPC 调用失败' } };
  }
  return null;
}

export async function callFvttBridgeTool(name, args = {}, { hub = defaultHub, contentFactory = factory } = {}) {
  if (String(name || '').startsWith('fvtt_bot_')) {
    return await callFvttPlayerTool(name, args, { hub });
  }
  switch (name) {
    case 'fvtt_status': {
      const h = await hub.ensureHubRunning();
      let worldStatus = null;
      if (Array.isArray(h.sessions) && h.sessions.length > 0) {
        const res = await hub.rpc('world.status', {}, { target: args.target || {} });
        worldStatus = res.ok ? res.result : { error: res.error };
      }
      return {
        ok: true,
        hub: { url: hub.baseUrl, version: h.version, uptimeSec: h.uptimeSec, sessionCount: h.sessions?.length || 0, undoCount: h.undoCount },
        sessions: h.sessions || [],
        headless: h.headless || null,
        worldStatus,
        toolkit: contentFactory.refIndex.stats(),
      };
    }

    case 'fvtt_search_world': {
      const { target, ...params } = args;
      return await hub.rpc('world.search', params, { target: target || {} });
    }

    case 'fvtt_search_compendium': {
      const { target, listOnly, ...params } = args;
      if (listOnly) {
        return await hub.rpc(
          'compendium.list',
          {
            includeHidden: Boolean(params.includeHidden),
            respectBrowserHidden: Boolean(params.respectBrowserHidden),
          },
          { target: target || {} },
        );
      }
      if (!params.preferredPacks) {
        const pref = getPreferredPacks();
        if (pref.length > 0) params.preferredPacks = pref;
      }
      return await hub.rpc('compendium.search', params, { target: target || {} });
    }

    case 'fvtt_get_document': {
      const { target, compact, fullRaw, ...params } = args;
      const res = await hub.rpc('document.get', params, { target: target || {} });
      if (compact === true && params.mode === 'raw') {
        return compactRawDocumentResponse(res, { fullRaw: fullRaw === true, itemFilter: params.itemFilter || '' });
      }
      return res;
    }

    case 'fvtt_get_scene_tactics': {
      const { target, ...params } = args;
      return await hub.rpc('scene.tactics', params, { target: target || {} });
    }

    case 'fvtt_lookup_reference': {
      return contentFactory.lookupReference(args);
    }

    case 'fvtt_build_document': {
      return contentFactory.buildDocument(args);
    }

    case 'fvtt_validate_document': {
      const validation = contentFactory.validateDocument(args.document, {
        strictIcons: Boolean(args.strictIcons),
        isWorldPack: Boolean(args.isWorldPack),
      });
      return { ok: validation.valid, validation };
    }

    case 'fvtt_upsert_document': {
      const { target, skipValidation, strictIcons, label, ...params } = args;
      const docType = params.docType || 'Item';
      // 写入前自动跑门禁校验（仅当直接提供 data 且未传 fromUuid 时强校验；跳过 Folder/Macro/JournalEntry）
      if (
        !skipValidation
        && params.data
        && !params.fromUuid
        && docType !== 'Folder'
        && docType !== 'Macro'
        && docType !== 'JournalEntry'
      ) {
        const v = contentFactory.validateDocument(params.data, { strictIcons: Boolean(strictIcons) });
        if (!v.valid) {
          return {
            ok: false,
            error: {
              code: 'VALIDATION_FAILED',
              message: `写入前门禁校验未通过（${v.errors.length} 个错误），已拦截写入`,
              details: v,
            },
          };
        }
      }
      // 新建顶层 Actor/Item/JournalEntry/Macro 且未显式指定文件夹时，按环境变量 FVTT_DEFAULT_FOLDER 归档（后端仅在真正新建时使用，不覆盖已有文档文件夹）
      if (
        !params.parentActorId
        && !params.parentActorName
        && !params.folderId
        && !params.folderName
        && !params.data?.folder
        && params.rootFolder !== true
        && (docType === 'Actor' || docType === 'Item' || docType === 'JournalEntry' || docType === 'Macro')
      ) {
        const defFolder = getDefaultWorldFolder();
        if (defFolder) params.defaultFolderName = defFolder;
      }
      // 透传 expandAdvancements / level / maxLevel
      if (params.expandAdvancements !== undefined) params.expandAdvancements = Boolean(params.expandAdvancements);
      const rpcRes = await hub.rpc('document.upsert', params, { target: target || {} });
      const err = checkWriteError(rpcRes);
      if (err) return err;

      const r = rpcRes.result;
      const undo = await hub.saveUndo({
        label: label || `${r.created ? '新建' : '更新'} ${r.docType}:${r.name}`,
        worldId: target?.world || '',
        docType: r.docType,
        uuid: r.uuid,
        id: r.id,
        afterId: r.id,
        parentActorId: r.parentActorId || null,
        beforeSnapshot: r.beforeSnapshot ?? null,
      });
      const { beforeSnapshot: _stripped, ...cleanResult } = r || {};
      return { ok: true, sessionId: rpcRes.sessionId, snapshotId: undo.snapshotId, result: cleanResult };
    }

    case 'fvtt_assemble_pc': {
      const { target, ...params } = args;
      const op = params.op || 'assemble';
      // 默认文件夹：新建 PC 未显式指定 folderId/folderName/rootFolder 时注入 defaultFolderName
      const isNewPc = !params.actorId && !params.folderId && !params.folderName && params.rootFolder !== true;
      if ((op === 'assemble' || op === 'import_from_spec') && isNewPc && !params.defaultFolderName) {
        const defFolder = getDefaultWorldFolder();
        if (defFolder) params.defaultFolderName = defFolder;
      }
      let rpcAction = 'pc.assemble';
      if (op === 'import_from_spec') rpcAction = 'pc.import_from_spec';
      else if (op === 'inspect_advancements') rpcAction = 'pc.advancement_inspect';
      else if (op === 'apply_advancements') rpcAction = 'pc.advancement_apply';
      else if (op === 'swap_item') rpcAction = 'pc.swap_item';
      else if (op === 'rebind_consumptions') rpcAction = 'pc.rebind_consumptions';

      if ((op === 'import_from_spec' || op === 'swap_item') && !params.preferredPacks) {
        const pref = getPreferredPacks();
        if (pref.length > 0) params.preferredPacks = pref;
      }

      const rpcRes = await hub.rpc(rpcAction, params, { target: target || {} });
      const isWrite = op === 'assemble' || op === 'import_from_spec' || op === 'apply_advancements' || op === 'swap_item';
      if (!isWrite) {
        const err = checkWriteError(rpcRes);
        if (err) return err;
        return { ok: true, sessionId: rpcRes.sessionId, result: rpcRes.result };
      }
      const err = checkWriteError(rpcRes);
      if (err) return err;
      const r = rpcRes.result;
      const docId = r.id || r.actorId || '';
      const docUuid = r.uuid || (docId ? `Actor.${docId}` : '');
      const opLabel = op === 'assemble'
        ? (r.created ? '拼装新PC' : '更新PC')
        : op === 'import_from_spec'
          ? '按规格导入PC'
          : op === 'swap_item'
            ? '替换PC条目'
            : '应用PC升级推进';
      let snapshotId;
      // 双保险：对已有角色执行局部更新（apply_advancements / swap_item）时，绝不保存 null beforeSnapshot
      const isExistingPcPatch = op === 'apply_advancements' || op === 'swap_item';
      if (!isExistingPcPatch || (r.beforeSnapshot && typeof r.beforeSnapshot === 'object')) {
        const undo = await hub.saveUndo({
          label: `${opLabel}:${r.name || docId}`,
          worldId: target?.world || '',
          docType: 'Actor',
          uuid: docUuid,
          id: docId,
          afterId: docId,
          beforeSnapshot: r.beforeSnapshot ?? null,
        });
        snapshotId = undo.snapshotId;
      }
      const { beforeSnapshot: _stripped, ...cleanResult } = r || {};
      return { ok: true, sessionId: rpcRes.sessionId, ...(snapshotId ? { snapshotId } : {}), result: cleanResult };
    }

    case 'fvtt_manage_compendium': {
      const { target, ...params } = args;
      return await hub.rpc('compendium.manage', params, { target: target || {} });
    }

    case 'fvtt_delete_document': {
      const { target, ...params } = args;
      const rpcRes = await hub.rpc('document.delete', params, { target: target || {} });
      const err = checkWriteError(rpcRes);
      if (err) return err;
      const r = rpcRes.result;
      const undo = await hub.saveUndo({
        label: `删除 ${r.docType}:${r.name}`,
        worldId: target?.world || '',
        docType: r.docType,
        uuid: r.uuid,
        id: r.id,
        beforeSnapshot: r.beforeSnapshot ?? null,
      });
      const { beforeSnapshot: _stripped, ...cleanResult } = r || {};
      return { ok: true, sessionId: rpcRes.sessionId, snapshotId: undo.snapshotId, result: cleanResult };
    }

    case 'fvtt_undo': {
      const op = args.op || 'list';
      if (op === 'restore') {
        return await hub.restoreUndo(args.snapshotId || '', args.target);
      }
      return await hub.listUndo(args.limit || 20);
    }

    case 'fvtt_gm_sandbox_test': {
      const { target, ...params } = args;
      return await hub.rpc('sandbox.test', params, { target: target || {}, timeoutMs: (params.timeoutMs || 10000) + 8000 });
    }

    case 'fvtt_export_sheet_summary': {
      const { target, ...params } = args;
      return await hub.rpc('document.export_summary', params, { target: target || {} });
    }

    case 'fvtt_gm_prep': {
      const { target, op, ...rest } = args;
      if (op === 'import_compendium') {
        return await hub.rpc('compendium.manage', { op: 'import_entry', ...rest }, { target: target || {}, timeoutMs: 75000 });
      }
      return await hub.rpc('gm.op', { op, ...rest }, { target: target || {}, timeoutMs: 75000 });
    }

    case 'fvtt_settings_panel': {
      const snap = await hub.getSettings();
      const t = snap?.tunnel || {};
      const hd = snap?.headless || {};
      const sessions = Array.isArray(snap?.hub?.sessions) ? snap.hub.sessions : [];
      const headlessText = hd.configured
        ? (hd.enabled ? `自动登录=${hd.user}` : `手动=${hd.user}`)
        : '未配置';
      const summary = `FVTT Bridge v${snap?.hub?.version || '1.8.0'} · 会话 ${sessions.length} · 隧道 ${t.reachable ? '已连通' : '未连通'} (${t.localUrl || 'http://127.0.0.1:30000'}) · 无头 ${headlessText}`;
      return {
        content: [{ type: 'text', text: summary }],
        structuredContent: snap,
      };
    }

    case 'fvtt_bridge_settings': {
      const op = String(args.op || 'get').trim().toLowerCase();
      if (op === 'save') {
        return await hub.saveSettings(args.settings || {}, {
          playerPassword: typeof args.playerPassword === 'string' ? args.playerPassword : undefined,
          clearPlayerPassword: args.clearPlayerPassword === true,
        });
      }
      if (op === 'tunnel_status') return await hub.tunnelStatus();
      if (op === 'tunnel_start') return await hub.tunnelStart(args.tunnel || {});
      if (op === 'tunnel_stop') return await hub.tunnelStop();
      if (op === 'headless_status') return await hub.headlessStatus();
      if (op === 'headless_start') return await hub.headlessStart(args.headless || {});
      if (op === 'headless_stop') return await hub.headlessStop();
      return await hub.getSettings();
    }

    case 'fvtt_raw_bridge_rpc': {
      return await hub.rpc(args.action, args.params || {}, {
        target: args.target || {},
        timeoutMs: args.timeoutMs || 25000,
      });
    }

    default:
      return { ok: false, error: { code: 'UNKNOWN_TOOL', message: `未知 MCP 工具: ${name}` } };
  }
}
