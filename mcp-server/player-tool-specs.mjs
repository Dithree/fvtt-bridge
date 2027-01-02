/**
 * 独立安全隔离的玩家专用 MCP 工具定义与执行器（12 个安全玩家动词）。
 * 默认路由 target: { role: 'player' }，物理隔离一切 GM 删改/世界修改/合集包写管理权限！
 */
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFvttBotClient } from '../bot-sdk/client.mjs';
import {
  buildTtrpgResidentPrompt,
  deleteTacticalCard,
  listTacticalCards,
  readTacticalCard,
  saveTacticalCard,
} from '../bot-sdk/tactics-store.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..');

function resolveTacticsDir(overrideDir) {
  return String(overrideDir || process.env.FVTT_TACTICS_DIR || join(REPO_ROOT, '.tactics-cards')).trim();
}

const defaultBot = createFvttBotClient({
  role: process.env.FVTT_BOT_ROLE || 'player',
  world: process.env.FVTT_BOT_WORLD || '',
  actorId: process.env.FVTT_BOT_ACTOR_ID || '',
});

export const FVTT_PLAYER_TOOLS = Object.freeze([
  {
    name: 'fvtt_bot_status',
    description: '查看 FVTT Bridge Hub 连接状态与当前在线玩家/GM 会话列表。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'fvtt_bot_get_context',
    description: '获取紧凑的玩家行动菜单（HP/AC/属性豁免/法术位/状态/可用动作与法术清单/战斗回合/视野内附近目标/待响应检定请求）。',
    inputSchema: {
      type: 'object',
      properties: {
        actorId: { type: 'string' },
        tokenId: { type: 'string' },
        sceneId: { type: 'string' },
        includeTactics: { type: 'boolean', description: '默认 true' },
        enforcePlayerView: { type: 'boolean', description: '设为 true 时即便账号为 Assistant GM 也严格隐藏 GM 隐藏单位防剧透' },
      },
    },
  },
  {
    name: 'fvtt_bot_roll',
    description: '执行原生 D&D 5e 2024 掷骰：技能(skill)、豁免(save)、属性(ability)、死亡豁免(death)、工具(tool)、先攻(initiative)、攻击(attack)、伤害(damage)或自定义公式(raw)。',
    inputSchema: {
      type: 'object',
      required: ['kind'],
      properties: {
        kind: { type: 'string', enum: ['ability', 'skill', 'save', 'death', 'tool', 'initiative', 'attack', 'damage', 'raw'] },
        key: { type: 'string', description: '属性/技能/工具简写（如 str/dex/prc/ste/calligrapher）' },
        formula: { type: 'string', description: 'raw/attack/damage 时的公式（如 1d20+5 或 2d10+3）' },
        damageType: { type: 'string', description: '如 光耀 / 火焰 / 暗蚀' },
        sourceName: { type: 'string', description: '手动接管来源特性或法术名' },
        dc: { type: 'number', description: '附带提示的豁免 DC' },
        saveAbility: { type: 'string', description: '如 con / dex / wis' },
        flavor: { type: 'string' },
        advantage: { type: 'boolean' },
        disadvantage: { type: 'boolean' },
        bonus: { type: 'string' },
        actorId: { type: 'string' },
        tokenId: { type: 'string' },
      },
    },
  },
  {
    name: 'fvtt_bot_use_action',
    description: '使用武器/法术/特性（默认优先走真实 Midi-QOL 13.0.61 completeActivityUse 工作流，自动在画布锁定目标准星光标并返回结构化 hitTargets/failedSaves/damageTotal；未准备法术默认软提示放行并返回 unpreparedWarning，传 strictPrepared: true 可硬拦截；近战超距附带 rangeWarning；不可用或失败时返回 needsManualFallback 提示）。',
    inputSchema: {
      type: 'object',
      properties: {
        itemId: { type: 'string' },
        itemName: { type: 'string' },
        itemType: { type: 'string', description: '可选类型过滤（spell/weapon/feat）' },
        activityId: { type: 'string' },
        targetIds: { type: 'array', items: { type: 'string' } },
        useMidi: { type: 'boolean', description: '默认 true（优先 Midi-QOL 合并卡）' },
        advantage: { type: 'boolean' },
        disadvantage: { type: 'boolean' },
        attackMode: { type: 'string', description: '可选攻击模式（如 oneHanded / twoHanded / thrown）' },
        autoRollDamage: { type: 'string', description: 'onHit / always / none' },
        templatePosition: { type: 'object', description: 'AOE 模板位置 { x, y, direction? }' },
        templateUuid: { type: 'string', description: '可选：预放置的 MeasuredTemplate UUID（绕过 Midi 模板清空问题）' },
        keepTemplate: { type: 'boolean', description: '施法后是否保留 AOE 模板' },
        clearTargetsAfter: { type: 'boolean' },
        spellLevel: { type: 'number' },
        scaling: { type: 'number', description: '升环/增效缩放等级' },
        consumeSpellSlot: { type: 'boolean' },
        consumeResources: { type: 'boolean' },
        strictPrepared: { type: 'boolean', description: '设为 true 时对 PC 未准备法术硬拦截（默认 false，仅返回 unpreparedWarning 软提示）' },
        allowUnprepared: { type: 'boolean', description: '兼容旧参数：显式允许施放未准备法术' },
        timeoutMs: { type: 'number' },
        actorId: { type: 'string' },
        tokenId: { type: 'string' },
      },
    },
  },
  {
    name: 'fvtt_bot_target',
    description: '设置或清空当前用户的攻击/施法目标 Token。',
    inputSchema: {
      type: 'object',
      properties: {
        tokenIds: { type: 'array', items: { type: 'string' } },
        clear: { type: 'boolean' },
      },
    },
  },
  {
    name: 'fvtt_bot_move_token',
    description: '在地图数据层移动自己拥有的 Token（默认 snapToGrid=true 网格对齐；支持 towardTokenId + stopDistanceFt + maxMoveFt 自动贴近目标无需手算像素；可选墙体碰撞检测）。',
    inputSchema: {
      type: 'object',
      properties: {
        tokenId: { type: 'string' },
        actorId: { type: 'string' },
        x: { type: 'number' },
        y: { type: 'number' },
        gx: { type: 'number', description: '按网格坐标 X' },
        gy: { type: 'number', description: '按网格坐标 Y' },
        towardTokenId: { type: 'string', description: '自动朝指定目标 Token 移动并对齐网格' },
        stopDistanceFt: { type: 'number', description: '配合 towardTokenId：距目标多近停下（尺，默认 5）' },
        maxMoveFt: { type: 'number', description: '配合 towardTokenId：本次最大移动距离（尺）' },
        snapToGrid: { type: 'boolean', description: '是否对齐网格中心（默认 true）' },
        checkWalls: { type: 'boolean', description: '默认 true' },
      },
    },
  },
  {
    name: 'fvtt_bot_rest',
    description: '执行短休（short）或长休（long），跳过确认弹窗。',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['short', 'long'], description: '默认 short' },
        actorId: { type: 'string' },
        chat: { type: 'boolean' },
      },
    },
  },
  {
    name: 'fvtt_bot_chat_log',
    description: '读取当前用户可见的最近聊天与 Midi-QOL 战报摘要（含命中/暴击/豁免/伤害，自动过滤他人密语防剧透）。',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: '默认 20，最大 60' },
        enforcePlayerView: { type: 'boolean', description: '设为 true 时即便账号为 Assistant GM 也过滤他人密语防剧透' },
      },
    },
  },
  {
    name: 'fvtt_bot_say',
    description: '以角色身份向 FVTT 聊天栏发送发言（支持私密密语 whisperUserIds）。',
    inputSchema: {
      type: 'object',
      required: ['content'],
      properties: {
        content: { type: 'string' },
        actorId: { type: 'string' },
        whisperUserIds: { type: 'array', items: { type: 'string' } },
      },
    },
  },
  {
    name: 'fvtt_bot_tactics',
    description: '战术空间感知与怪物战术卡工具：默认 op="spatial" 执行纯几何战术态势分析（距离、高度差、视线遮挡、绕墙 A* 路径）；也可传 op="list_cards"|"read_card"|"save_card"|"delete_card" 管理怪物战术卡，或 op="resident_prompt" 生成跑团态常驻提示块。',
    inputSchema: {
      type: 'object',
      properties: {
        op: { type: 'string', enum: ['spatial', 'list_cards', 'read_card', 'save_card', 'delete_card', 'resident_prompt'], description: '默认 spatial' },
        sceneId: { type: 'string' },
        viewerTokenId: { type: 'string' },
        targetTokenIds: { type: 'array', items: { type: 'string' } },
        includePaths: { type: 'boolean' },
        maxRangeFt: { type: 'number' },
        monsterName: { type: 'string', description: '战术卡名称（read_card / save_card / delete_card）' },
        content: { type: 'string', description: '战术卡 Markdown 正文（save_card）' },
        tacticsDir: { type: 'string', description: '可选：覆盖战术卡目录（默认读 FVTT_TACTICS_DIR 或仓库 .tactics-cards）' },
        activeActorNames: { type: 'array', items: { type: 'string' }, description: 'resident_prompt：当前参战单位名称' },
        legendaryState: { type: 'object', description: 'resident_prompt：可选 { actorName, remaining, max }' },
      },
    },
  },
  {
    name: 'fvtt_bot_prompts',
    description: '查看待响应的 DM 检定/豁免请求或 midi-qol 实时反应弹窗（护盾术/借机攻击等），或回应指定 promptId（choice 传技能/法术名或 "skip"）。',
    inputSchema: {
      type: 'object',
      properties: {
        op: { type: 'string', enum: ['list', 'respond'], description: '默认 list' },
        promptId: { type: 'string' },
        choice: { type: 'string', description: '回应 midi-qol 反应弹窗时填写技能/法术名/key，跳过填 "skip"' },
        actorId: { type: 'string' },
        tokenId: { type: 'string' },
        advantage: { type: 'boolean' },
        disadvantage: { type: 'boolean' },
      },
    },
  },
  {
    name: 'fvtt_bot_search_compendium',
    description: '只读检索 FVTT 合集包中的法术/装备/种族/职业/专长（返回真实 UUID）。',
    inputSchema: {
      type: 'object',
      properties: {
        docType: { type: 'string', description: '默认 Item' },
        subtype: { type: 'string' },
        query: { type: 'string' },
        packId: { type: 'string' },
        limit: { type: 'number' },
      },
    },
  },
  {
    name: 'fvtt_bot_sheet',
    description: '角色卡双向流转：export（导出群聊 Markdown 摘要）/ import（按结构化规格自动匹配合集包并导入）/ create_blank（通过白名单 GM Socket 申请空白 PC 卡）。',
    inputSchema: {
      type: 'object',
      required: ['op'],
      properties: {
        op: { type: 'string', enum: ['export', 'import', 'create_blank'] },
        actorId: { type: 'string' },
        name: { type: 'string' },
        format: { type: 'string', enum: ['markdown', 'json'] },
        spec: { type: 'object', description: 'op=import 时的角色卡规格 { name, abilities, hp, raceName?, className?, spellNames?, itemNames?, autoCreateBlank? }' },
      },
    },
  },
  {
    name: 'fvtt_bot_end_turn',
    description: '结束当前战斗回合（非 GM 严格校验是否轮到自己）。',
    inputSchema: {
      type: 'object',
      properties: {
        actorId: { type: 'string' },
        combatId: { type: 'string' },
      },
    },
  },
  {
    name: 'fvtt_bot_manage_item_and_state',
    description: '日常角色与手动接管资源管理：mode=manage_item（装备/卸下、准备/取消准备法术、同调、改数量/剩余次数、consume_uses 增减充能）或 mode=update_state（调 HP/临时HP/法术位/英雄激励/状态效果/金币）。',
    inputSchema: {
      type: 'object',
      required: ['mode'],
      properties: {
        mode: { type: 'string', enum: ['manage_item', 'update_state'] },
        actorId: { type: 'string' },
        tokenId: { type: 'string' },
        itemId: { type: 'string' },
        itemName: { type: 'string' },
        op: { type: 'string', enum: ['equip', 'unequip', 'prepare', 'unprepare', 'attune', 'unattune', 'set_quantity', 'set_uses', 'consume_uses', 'uses_delta'] },
        value: { type: 'number' },
        delta: { type: 'number', description: 'consume_uses 时增减量（如 -1 消耗 1 次，+1 恢复 1 次）' },
        hpDelta: { type: 'number' },
        hpSet: { type: 'number' },
        tempHp: { type: 'number' },
        spellSlotDelta: { type: 'object', description: '如 { "1": -1, "pact": -1 }' },
        spellSlotSet: { type: 'object', description: '如 { "1": 3 }' },
        inspiration: { type: 'boolean' },
        toggleStatus: { type: 'string', description: '如 prone / concentrating / dodging / invisible / poisoned' },
        status: { type: 'string', description: 'toggleStatus 的别名' },
        statusActive: { type: 'boolean' },
        dropConcentration: { type: 'boolean', description: '主动放弃当前专注' },
        clearReaction: { type: 'boolean', description: '清除「已使用反应」(dnd5ereaction000 / reaction) 状态标记' },
        removeEffectIds: { type: 'array', items: { type: 'string' }, description: '按 ActiveEffect ID 列表删除角色/Token 上的效果' },
        removeEffectNames: { type: 'array', items: { type: 'string' }, description: '按 ActiveEffect 名称（子串匹配）删除角色/Token 上的效果' },
        currencyDelta: { type: 'object' },
        currencySet: { type: 'object' },
      },
    },
  },
  {
    name: 'fvtt_bot_request_check',
    description: 'LLM 手动接管兜底：向公屏发送结构化豁免/检定请求卡（附目标名单、DC、伤害骰与效果说明，供 GM 或目标结算，不越权修改敌方数据）。',
    inputSchema: {
      type: 'object',
      required: ['sourceName'],
      properties: {
        actorId: { type: 'string' },
        tokenId: { type: 'string' },
        sourceName: { type: 'string' },
        targetNames: { type: 'array', items: { type: 'string' } },
        targetIds: { type: 'array', items: { type: 'string' } },
        checkType: { type: 'string', enum: ['save', 'skill', 'ability'] },
        key: { type: 'string' },
        dc: { type: 'number' },
        damageFormula: { type: 'string' },
        damageType: { type: 'string' },
        rollDamage: { type: 'boolean' },
        onSave: { type: 'string', enum: ['half', 'none', ''] },
        note: { type: 'string' },
      },
    },
  },
  {
    name: 'fvtt_bot_advancement',
    description: '带分支选择的升级/车卡向导：op=inspect（查看未完成的 Trait/ASI/ItemChoice 分支）或 op=apply（批量提交技能熟练/属性加点/专长UUID/条目选择）。',
    inputSchema: {
      type: 'object',
      required: ['op'],
      properties: {
        op: { type: 'string', enum: ['inspect', 'apply'] },
        actorId: { type: 'string' },
        maxLevel: { type: 'number' },
        choices: { type: 'array', items: { type: 'object' } },
      },
    },
  },
  {
    name: 'fvtt_bot_batch_act',
    description: '多生物/怪群单次批处理战斗执行器：将多个单位的 move / use_action / roll / say / end_turn / mob_attack 合并为 1 次 RPC，支持开启 mobRule（DMG 集群攻击规则）自动合并同武器同目标攻击并返回汇总战报。',
    inputSchema: {
      type: 'object',
      required: ['actions'],
      properties: {
        actions: {
          type: 'array',
          items: { type: 'object' },
          description: '动作数组，每项包含 type（move/use_action/roll/say/end_turn/mob_attack）及对应参数',
        },
        mobRule: { type: 'boolean', description: '默认 false；开启后同武器同目标（>=2人）自动按 DMG 集群规则结算' },
        stopOnError: { type: 'boolean', description: '默认 false' },
        postSummaryChat: { type: 'boolean', description: '默认 true' },
        applyDamage: { type: 'boolean', description: '默认 true（仅 GM 身份生效）' },
      },
    },
  },
  {
    name: 'fvtt_bot_plan_horde',
    description: '轻型战术子代理：根据精简战场单位快照与战术卡，为多生物/怪群产出可直接喂给 fvtt_bot_batch_act 的 actions[] 动作计划（支持配置轻模型 LLM，未配置或超时时自动降级为离线确定性战术规划）。',
    inputSchema: {
      type: 'object',
      required: ['controlledUnits', 'enemies'],
      properties: {
        controlledUnits: { type: 'array', items: { type: 'object' } },
        enemies: { type: 'array', items: { type: 'object' } },
        tacticsCards: { type: 'array', items: { type: 'string' } },
        mobRule: { type: 'boolean' },
        strategy: { type: 'string', enum: ['focus_low_hp', 'nearest'] },
        enabled: { type: 'boolean', description: '轻型子代理开关，默认 true' },
        llmConfig: { type: 'object', description: '可选 { apiBase, apiKey, model }' },
      },
    },
  },
  {
    name: 'fvtt_bot_screenshot',
    description: '截取当前 Foundry VTT 战场画布快照（支持 mode=combat 自动围绕战斗角色智能裁剪防超大地图爆内存，或 mode=full 截取小地图全景），返回 JPEG base64 与尺寸信息，供手机端玩家看图。',
    inputSchema: {
      type: 'object',
      properties: {
        mode: { type: 'string', enum: ['combat', 'full'], description: '默认 combat' },
        maxWidth: { type: 'number', description: '默认 1440' },
        maxHeight: { type: 'number', description: '默认 900' },
        quality: { type: 'number', description: 'JPEG 质量 0.1~1.0，默认 0.82' },
      },
    },
  },
]);

export async function callFvttPlayerTool(name, args = {}, { bot = defaultBot } = {}) {
  switch (name) {
    case 'fvtt_bot_status': {
      const h = await bot.hub.ensureHubRunning();
      const s = await bot.sessions();
      return { ok: true, hub: { url: bot.hub.baseUrl, version: h.version }, sessions: s.sessions || [], headless: h.headless || null };
    }
    case 'fvtt_bot_get_context':
      return await bot.getContext(args);
    case 'fvtt_bot_roll':
      return await bot.roll(args);
    case 'fvtt_bot_use_action':
      return await bot.useAction(args);
    case 'fvtt_bot_target':
      return await bot.target(args);
    case 'fvtt_bot_move_token':
      return await bot.moveToken({ checkWalls: true, ...args });
    case 'fvtt_bot_rest':
      return await bot.rest(args);
    case 'fvtt_bot_chat_log':
      return await bot.getChatLog(args);
    case 'fvtt_bot_say':
      return await bot.say(args);
    case 'fvtt_bot_request_check':
      return await bot.requestCheck(args);
    case 'fvtt_bot_tactics': {
      const op = String(args.op || 'spatial').trim().toLowerCase();
      if (op === 'spatial') {
        const { op: _op, monsterName: _mn, content: _c, tacticsDir: _td, activeActorNames: _an, legendaryState: _ls, ...spatialArgs } = args;
        return await bot.getTactics(spatialArgs);
      }
      const dir = resolveTacticsDir(args.tacticsDir);
      if (op === 'list_cards') return { ok: true, tacticsDir: dir, cards: listTacticalCards(dir) };
      if (op === 'read_card') {
        const card = readTacticalCard(dir, args.monsterName);
        return card ? { ok: true, card } : { ok: false, error: { code: 'CARD_NOT_FOUND', message: `找不到战术卡: ${args.monsterName || ''}` } };
      }
      if (op === 'save_card') {
        const saved = saveTacticalCard(dir, args.monsterName, args.content);
        return { ok: true, saved };
      }
      if (op === 'delete_card') {
        return { ok: true, deleted: deleteTacticalCard(dir, args.monsterName) };
      }
      if (op === 'resident_prompt') {
        return {
          ok: true,
          prompt: buildTtrpgResidentPrompt({
            tacticsDir: dir,
            activeActorNames: args.activeActorNames || [],
            legendaryState: args.legendaryState || null,
          }),
        };
      }
      return { ok: false, error: { code: 'UNKNOWN_TACTICS_OP', message: `未知战术工具操作: ${op}` } };
    }
    case 'fvtt_bot_prompts':
      if (args.op === 'respond') return await bot.respondPrompt(args);
      return await bot.listPrompts(args);
    case 'fvtt_bot_search_compendium':
      return await bot.searchCompendium(args);
    case 'fvtt_bot_sheet':
      if (args.op === 'create_blank') return await bot.createBlankPc({ name: args.name });
      if (args.op === 'import') {
        const spec = { ...(args.spec || {}), ...(args.name ? { name: args.name } : {}), ...(args.actorId ? { actorId: args.actorId } : {}) };
        return await bot.importCharacter(spec);
      }
      return await bot.exportSheetSummary({ actorId: args.actorId, name: args.name, format: args.format || 'markdown' });
    case 'fvtt_bot_end_turn':
      return await bot.endTurn(args);
    case 'fvtt_bot_manage_item_and_state':
      if (args.mode === 'manage_item') return await bot.manageItem(args);
      return await bot.updateState(args);
    case 'fvtt_bot_advancement':
      if (args.op === 'apply') return await bot.applyAdvancements(args);
      return await bot.inspectAdvancements(args);
    case 'fvtt_bot_batch_act':
      return await bot.batchAct(args);
    case 'fvtt_bot_plan_horde':
      return { ok: true, result: await bot.planHorde(args) };
    case 'fvtt_bot_screenshot':
      return await bot.screenshot(args);
    default:
      return { ok: false, error: { code: 'UNKNOWN_TOOL', message: `未知玩家工具: ${name}` } };
  }
}
