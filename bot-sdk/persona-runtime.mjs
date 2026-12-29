/**
 * persona-runtime.mjs — 去 Cortico 耦合的轻量可移植人设与会话隔离运行时。
 *
 * 借鉴 MaiBot（麦麦）思路并大幅精简为 3 层结构，开箱即用：
 * - Layer 1: 核心人格与表达风格（默认开启，PERSONA_ENABLED=true）
 * - Layer 2: 跑团/日常模式约束 + 脑口分离机制（默认开启，BRAIN_MOUTH_SPLIT_ENABLED=true）
 * - Layer 3: 按群/全局作用域隔离的记忆与战术卡（默认关闭多群隔离，MULTI_GROUP_ISOLATION_ENABLED=false）
 */
import { existsSync, readFileSync } from 'node:fs';

export const DEFAULT_CONSTITUTION_TEMPLATE = ({ name = '跑团助手', style = '自然、干脆、有画面感，不说空话套话' } = {}) => [
  `# 身份与说话风格`,
  `你是「${name}」，一名熟悉 D&D 5e / 2024 规则的桌游玩家（AI-PL）兼跑团搭档。`,
  `表达风格：${style}。`,
  `- 像真实桌游同伴一样自然交流，不自称“作为AI语言模型”，不堆砌客服套话。`,
  `- 战斗轮先用工具完成真实移动/攻击/施法结算，再根据真实骰果写 1~3 句有画面感的战斗 RP，绝不编造未发生的命中或伤害数值。`,
].join('\n');

export const BRAIN_MOUTH_PROMPT = [
  `# 脑口分离输出规范`,
  `- 若需要进行战术推演、目标评估、法术位盘点或内心权衡，请全部放进 <thought>...</thought> 标签内。`,
  `- <thought> 之外只写发到群聊/桌面的自然发言与角色扮演台词；系统会自动剥离 <thought> 内容，只把台词发给玩家。`,
].join('\n');

export const TTRPG_MODE_PROMPT = [
  `# 跑团工具铁律`,
  `- 查规则/怪物/法术优先调查书工具，操作角色/走位/攻击/掷骰优先调 FVTT 工具，所有数值以工具返回为准。`,
  `- 同时操控多个同质杂兵（如 5+ 只地精）时，优先使用 fvtt_bot_batch_act（必要时配合 fvtt_bot_plan_horde 与 mobRule 集群规则）一次结算，减少刷屏与往返耗时。`,
].join('\n');

/**
 * 拼装 3 层可移植系统提示词。
 */
export function buildPortableSystemPrompt({
  personaEnabled = true,
  brainMouthSplitEnabled = true,
  personaName = '跑团助手',
  personaStyle = '自然、干脆、有画面感，不说空话套话',
  personaFile = '',
  mode = 'ttrpg',
  scopedMemoryText = '',
  tacticsCards = [],
  extraPrompt = '',
} = {}) {
  const sections = [];

  // Layer 1: 核心人格层
  if (personaEnabled) {
    if (personaFile && existsSync(personaFile)) {
      sections.push(readFileSync(personaFile, 'utf8').trim());
    } else {
      sections.push(DEFAULT_CONSTITUTION_TEMPLATE({ name: personaName, style: personaStyle }));
    }
  }

  // Layer 2: 模式约束 + 脑口分离
  if (mode === 'ttrpg') {
    sections.push(TTRPG_MODE_PROMPT);
  }
  if (brainMouthSplitEnabled) {
    sections.push(BRAIN_MOUTH_PROMPT);
  }

  // Layer 3: 作用域记忆与怪物战术卡
  const memParts = [];
  if (scopedMemoryText && String(scopedMemoryText).trim()) {
    memParts.push(`## 当前记忆\n${String(scopedMemoryText).trim()}`);
  }
  if (Array.isArray(tacticsCards) && tacticsCards.length > 0) {
    memParts.push(`## 怪物/角色战术卡\n${tacticsCards.map((c) => `- ${c}`).join('\n')}`);
  }
  if (memParts.length > 0) {
    sections.push(`# 场景与记忆上下文\n${memParts.join('\n\n')}`);
  }

  if (extraPrompt && String(extraPrompt).trim()) {
    sections.push(String(extraPrompt).trim());
  }

  return sections.join('\n\n');
}

/**
 * 脑口分离解析器：剥离 <thought> / <inner> / 【内心】 段，只保留公屏发言。
 */
export function splitBrainAndMouth(rawText, { enabled = true } = {}) {
  const text = String(rawText || '').trim();
  if (!enabled || !text) {
    return { thought: '', mouth: text };
  }

  const thoughts = [];
  const stripped = text
    .replace(/<thought>([\s\S]*?)<\/thought>/gi, (_, inner) => {
      thoughts.push(inner.trim());
      return '';
    })
    .replace(/<inner>([\s\S]*?)<\/inner>/gi, (_, inner) => {
      thoughts.push(inner.trim());
      return '';
    })
    .replace(/【内心】([\s\S]*?)【\/内心】/g, (_, inner) => {
      thoughts.push(inner.trim());
      return '';
    })
    .trim();

  // 兜底：若模型忘记在 <thought> 外写话，不返回空消息，避免冷场
  const mouth = stripped || (thoughts.length > 0 ? '（思考片刻后点了点头）' : text);
  return {
    thought: thoughts.join('\n').trim(),
    mouth,
  };
}

/**
 * 多群隔离状态存储（默认关闭：所有群共用 'global' 槽；开启后按 groupId / userId 严格隔离）。
 */
export function createScopedStore({ multiGroupIsolation = false, maxHistory = 24, maxScopes = 200 } = {}) {
  const scopes = new Map();

  function scopeKeyOf({ groupId = '', userId = '' } = {}) {
    if (!multiGroupIsolation) return 'global';
    if (groupId) return `group:${groupId}`;
    if (userId) return `private:${userId}`;
    return 'global';
  }

  function getScope(ctx = {}) {
    const key = scopeKeyOf(ctx);
    if (scopes.has(key)) {
      const existing = scopes.get(key);
      scopes.delete(key);
      scopes.set(key, existing);
      return existing;
    }
    const created = {
      key,
      history: [],
      memoryNote: '',
      tacticsCards: [],
      boundActorId: '',
    };
    scopes.set(key, created);
    if (scopes.size > maxScopes) {
      const oldest = scopes.keys().next().value;
      if (oldest !== undefined) scopes.delete(oldest);
    }
    return created;
  }

  function pushMessage(ctx, role, content) {
    const sc = getScope(ctx);
    sc.history.push({ role, content: String(content || '') });
    if (sc.history.length > maxHistory) {
      sc.history.splice(0, sc.history.length - maxHistory);
    }
    return sc;
  }

  function clearScope(ctx = {}) {
    const key = scopeKeyOf(ctx);
    scopes.delete(key);
    return key;
  }

  return {
    multiGroupIsolation: Boolean(multiGroupIsolation),
    scopeKeyOf,
    getScope,
    pushMessage,
    clearScope,
    size: () => scopes.size,
  };
}
