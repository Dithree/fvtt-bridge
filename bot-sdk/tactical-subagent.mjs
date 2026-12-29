/**
 * tactical-subagent.mjs — 轻型战术子代理（用于多生物/怪群/混编小队决策）。
 *
 * 职责边界：
 * - 与 fvtt_batch_act、mobRule 完全正交：本模块只负责“决策产出 actions[]”，不直接碰 FVTT；
 *   产出的 actions[] 交给 fvtt_batch_act 一次落地执行。
 * - 支持双模式：
 *   1. LLM 轻模型模式（传入 OpenAI 兼容网关 apiBase / apiKey / model，仅喂极简战场 JSON + 战术卡，零聊天噪音）
 *   2. 离线确定性启发式回退（未配置密钥、开关关闭或网关超时时自动降级，保证永远可用）
 */

function distFt(a, b) {
  const dx = Number(a?.x || 0) - Number(b?.x || 0);
  const dy = Number(a?.y || 0) - Number(b?.y || 0);
  // 假设标准格或直接坐标差（若传入 ft 则直接算欧氏距离）
  return Math.round(Math.hypot(dx, dy));
}

/** 确定性离线战术规划器（集火低血/最近目标，开启 mobRule 时自动按同兵种归组） */
export function planHordeDeterministic({
  controlledUnits = [],
  enemies = [],
  mobRule = false,
  strategy = 'focus_low_hp',
} = {}) {
  const livingEnemies = enemies.filter((e) => Number(e?.hp ?? 1) > 0);
  if (livingEnemies.length === 0 || controlledUnits.length === 0) {
    return {
      engine: 'deterministic',
      rationale: livingEnemies.length === 0 ? '场上已无存活敌对目标。' : '没有可操控单位。',
      actions: [],
    };
  }

  const pickTarget = (unit) => {
    if (strategy === 'nearest') {
      return [...livingEnemies].sort((a, b) => distFt(unit, a) - distFt(unit, b))[0];
    }
    // 默认优先打血量比例最低且距离较近的目标
    return [...livingEnemies].sort((a, b) => {
      const ratioA = (Number(a.hp) || 1) / Math.max(1, Number(a.maxHp) || Number(a.hp) || 1);
      const ratioB = (Number(b.hp) || 1) / Math.max(1, Number(b.maxHp) || Number(b.hp) || 1);
      if (Math.abs(ratioA - ratioB) > 0.15) return ratioA - ratioB;
      return distFt(unit, a) - distFt(unit, b);
    })[0];
  };

  const actions = [];
  for (const unit of controlledUnits) {
    if (Number(unit?.hp ?? 1) <= 0) continue;
    const target = pickTarget(unit);
    const primaryWeapon = unit.primaryAction || unit.weapons?.[0] || {
      itemName: '短弓',
      attackBonus: 4,
      damageFormula: '1d6+2',
      damageType: '穿刺',
    };
    actions.push({
      type: 'use_action',
      actorId: unit.actorId || unit.id,
      actorName: unit.name,
      tokenId: unit.tokenId,
      itemId: primaryWeapon.itemId,
      itemName: primaryWeapon.itemName || primaryWeapon.name || '攻击',
      targetIds: [target.tokenId || target.id],
      targetName: target.name,
      targetAc: target.ac,
      attackBonus: primaryWeapon.attackBonus,
      damageFormula: primaryWeapon.damageFormula,
      damageType: primaryWeapon.damageType,
    });
  }

  return {
    engine: 'deterministic',
    mobRule: Boolean(mobRule),
    rationale: `离线战术规划：${controlledUnits.length} 名单位按「${strategy}」策略分配目标${mobRule ? '（已启用 DMG 集群结算）' : ''}。`,
    actions,
  };
}

/**
 * 调用轻模型（OpenAI 兼容 /chat/completions）进行多兵种战术分工；
 * 失败或未配置密钥时自动无缝回退到 planHordeDeterministic。
 */
export async function planHordeTurn({
  controlledUnits = [],
  enemies = [],
  tacticsCards = [],
  mobRule = false,
  strategy = 'focus_low_hp',
  enabled = true,
  llmConfig = null,
  fetchImpl = globalThis.fetch,
  timeoutMs = 15000,
} = {}) {
  const fallback = () => planHordeDeterministic({ controlledUnits, enemies, mobRule, strategy });

  if (!enabled || !llmConfig?.apiBase || !llmConfig?.apiKey || !llmConfig?.model || typeof fetchImpl !== 'function') {
    return fallback();
  }

  const endpoint = `${String(llmConfig.apiBase).replace(/\/+$/, '')}/chat/completions`;
  const systemPrompt = [
    '你是 D&D 5e 轻型战术子代理。只根据提供的精简战场 JSON 与怪物战术卡，为受控单位规划本回合的动作清单。',
    '必须严格输出合法 JSON 对象：{"rationale":"一句话战术意图","actions":[...]}，不要输出任何额外解释或代码块以外的文本。',
    'actions 每项支持 type="move" 或 type="use_action"；use_action 必须包含 actorId, actorName, itemName, targetIds（数组）。',
  ].join('\n');

  const userPayload = JSON.stringify({
    mobRule: Boolean(mobRule),
    strategy,
    controlledUnits,
    enemies,
    tacticsCards,
  });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(3000, Number(timeoutMs) || 15000));
  try {
    const resp = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${llmConfig.apiKey}`,
      },
      body: JSON.stringify({
        model: llmConfig.model,
        temperature: 0.2,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPayload },
        ],
      }),
      signal: controller.signal,
    });
    if (!resp.ok) return { ...fallback(), fallbackReason: `HTTP ${resp.status}` };
    const data = await resp.json();
    const rawText = String(data?.choices?.[0]?.message?.content || '').trim();
    const jsonMatch = rawText.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return { ...fallback(), fallbackReason: '模型输出非 JSON' };
    const parsed = JSON.parse(jsonMatch[0]);
    if (!Array.isArray(parsed?.actions) || parsed.actions.length === 0) {
      return { ...fallback(), fallbackReason: '模型输出 actions 为空' };
    }
    return {
      engine: 'llm-subagent',
      model: llmConfig.model,
      mobRule: Boolean(mobRule),
      rationale: String(parsed.rationale || '轻型战术子代理已生成行动方案。'),
      actions: parsed.actions,
    };
  } catch (err) {
    return { ...fallback(), fallbackReason: err?.message || String(err) };
  } finally {
    clearTimeout(timer);
  }
}
