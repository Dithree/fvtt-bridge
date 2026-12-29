/**
 * vanilla-resolver.mjs — 无 Midi-QOL 世界的通用 D&D 5e 自动降级结算引擎 + DMG 集群攻击（Mob Attacks）结算器。
 *
 * 设计目标：
 * 1. 当目标 Foundry VTT 世界未安装或未启用 Midi-QOL 时，自动接管攻击/伤害/豁免掷骰：
 *    - 优先调用原生 Roll 并在 FVTT 聊天栏投出真实可验证骰子；
 *    - 确定性比对目标 AC（含大成功双倍骰子 / 大失败自动失手）；
 *    - 若当前账号是 GM 且允许自动扣血，直接应用伤害；
 *    - 若当前账号是普通玩家（非 GM），绝不越权改写敌方角色卡，而是发一条清晰的中文结算卡片提醒 GM 一键扣血/过豁免。
 * 2. 提供官方 DMG 集群攻击规则（Mob Attacks）结算器，供多生物/怪群战斗批量出命中数与总伤害。
 * 3. 纯 ESM，零外部依赖，既可在 Foundry 浏览器端运行，也可在 Node.js 单元测试里直接跑。
 */

/** DMG Mob Attacks 表：给定命中所需最小 d20 骰面，返回每命中 1 次所需的攻击者数量 */
export function dmgMobAttackersNeeded(d20Needed) {
  const n = Math.max(1, Math.min(20, Math.ceil(Number(d20Needed) || 1)));
  if (n <= 5) return 1;
  if (n <= 12) return 2;
  if (n <= 14) return 3;
  if (n <= 16) return 4;
  if (n <= 18) return 5;
  if (n === 19) return 10;
  return 20;
}

/** 估算简单骰子公式的数学期望（如 "1d6+2" -> 5.5, "2d8+3" -> 12） */
export function estimateDiceAverage(formula) {
  const str = String(formula || '').replace(/\s+/g, '');
  if (!str) return 0;
  const tokens = str.match(/[+-]?[^+-]+/g) || [];
  let total = 0;
  for (const raw of tokens) {
    const sign = raw.startsWith('-') ? -1 : 1;
    const body = raw.replace(/^[+-]/, '');
    const m = /^(\d*)d(\d+)$/i.exec(body);
    if (m) {
      const count = m[1] ? Number(m[1]) : 1;
      const faces = Number(m[2]);
      total += sign * count * ((faces + 1) / 2);
    } else if (/^\d+(\.\d+)?$/.test(body)) {
      total += sign * Number(body);
    }
  }
  return Math.round(total * 100) / 100;
}

/** 将伤害公式翻倍骰子数（大成功暴击：1d6+2 -> 2d6+2） */
export function doubleDiceFormula(formula) {
  return String(formula || '0').replace(/(\d*)d(\d+)/gi, (_, countStr, faces) => {
    const count = countStr ? Number(countStr) : 1;
    return `${count * 2}d${faces}`;
  });
}

/** 检测当前 Foundry 环境是否启用了可用版本的 Midi-QOL */
export function isMidiAvailable() {
  return typeof globalThis.MidiQOL?.completeActivityUse === 'function';
}

/** 从 dnd5e 5.x activity / item / actor 推导攻击加值与基础伤害公式 */
export function extractActivityCombatProfile(actor, item, activity) {
  const actType = String(activity?.type || '').toLowerCase();
  const isAttack = actType === 'attack' || Boolean(activity?.attack);
  const isSave = actType === 'save' || Boolean(activity?.save);

  const prof = Number(actor?.system?.attributes?.prof ?? 2);
  const abilities = actor?.system?.abilities || {};
  const abilityKey = activity?.ability
    || item?.system?.ability
    || (activity?.attack?.type?.value === 'ranged' ? 'dex' : 'str');
  const abMod = Number(abilities?.[abilityKey]?.mod ?? 0);

  let attackBonus = null;
  if (isAttack) {
    if (Number.isFinite(Number(activity?.attack?.flatBonus))) {
      attackBonus = Number(activity.attack.flatBonus);
    } else {
      const extraBonus = Number(activity?.attack?.bonus || 0) || 0;
      const magicBonus = Number(item?.system?.magicalBonus || 0) || 0;
      attackBonus = abMod + prof + extraBonus + magicBonus;
    }
  }

  let saveDC = null;
  let saveAbility = null;
  if (isSave) {
    saveAbility = Array.from(activity?.save?.ability ?? [])[0]
      || activity?.save?.ability
      || 'dex';
    if (Array.isArray(saveAbility)) saveAbility = saveAbility[0] || 'dex';
    saveDC = Number(activity?.save?.dc?.value ?? activity?.save?.dc?.calculationValue)
      || Number(actor?.system?.attributes?.spelldc)
      || (8 + prof + abMod);
  }

  // 提取伤害公式与类型
  let damageFormula = '';
  let damageType = '';
  const parts = activity?.damage?.parts || item?.system?.damage?.parts || [];
  if (Array.isArray(parts) && parts.length > 0) {
    const first = parts[0];
    if (Array.isArray(first)) {
      damageFormula = String(first[0] || '');
      damageType = String(first[1] || '');
    } else if (first && typeof first === 'object') {
      const num = first.number || 1;
      const den = first.denomination || 6;
      const bonus = first.bonus ? `+${first.bonus}` : '';
      damageFormula = first.custom?.enabled && first.custom?.formula
        ? String(first.custom.formula)
        : `${num}d${den}${bonus}`;
      const types = first.types instanceof Set ? Array.from(first.types) : (Array.isArray(first.types) ? first.types : []);
      damageType = String(types[0] || first.type || '');
    }
  }
  if (!damageFormula && item?.system?.damage?.base) {
    const base = item.system.damage.base;
    const num = base.number || 1;
    const den = base.denomination || 6;
    const modSign = abMod >= 0 ? `+${abMod}` : `${abMod}`;
    damageFormula = `${num}d${den}${abMod !== 0 ? modSign : ''}`;
    const types = base.types instanceof Set ? Array.from(base.types) : (Array.isArray(base.types) ? base.types : []);
    damageType = String(types[0] || '');
  }

  // 替换 @mod 占位符
  if (damageFormula.includes('@mod')) {
    damageFormula = damageFormula.replace(/@mod/g, String(abMod));
  }

  return {
    activityType: actType || 'utility',
    isAttack,
    isSave,
    attackBonus,
    saveDC,
    saveAbility: saveAbility ? String(saveAbility) : null,
    damageFormula: damageFormula.trim(),
    damageType: damageType.trim(),
  };
}

/** 简易本地兜底掷骰器（仅在无 Foundry Roll 类时用于单测或纯计算回退） */
async function evaluateFormula(formula, { RollClass = globalThis.Roll, rollFactory = null } = {}) {
  if (typeof rollFactory === 'function') {
    return await rollFactory(formula);
  }
  if (typeof RollClass === 'function') {
    const r = new RollClass(String(formula));
    await r.evaluate();
    const d20Term = r.dice?.find?.((d) => d.faces === 20);
    const d20Natural = d20Term?.results?.find?.((x) => x.active)?.result
      ?? d20Term?.results?.[0]?.result
      ?? null;
    return {
      formula: r.formula || String(formula),
      total: Number(r.total),
      d20Natural,
      rollObj: r,
    };
  }
  // 纯 JS 兜底解析（支持 NdM、kh/kl、+/- 常数）
  const str = String(formula || '0').replace(/\s+/g, '');
  const tokens = str.match(/[+-]?[^+-]+/g) || [];
  let total = 0;
  let d20Natural = null;
  for (const raw of tokens) {
    const sign = raw.startsWith('-') ? -1 : 1;
    const body = raw.replace(/^[+-]/, '');
    const m = /^(\d*)d(\d+)(kh|kl)?(\d+)?$/i.exec(body);
    if (m) {
      const count = m[1] ? Number(m[1]) : 1;
      const faces = Number(m[2]);
      const keepMode = m[3]?.toLowerCase() || '';
      const keepCount = m[4] ? Number(m[4]) : 1;
      const rolls = Array.from({ length: count }, () => Math.floor(Math.random() * faces) + 1);
      let kept = rolls;
      if (keepMode === 'kh') kept = [...rolls].sort((a, b) => b - a).slice(0, keepCount);
      else if (keepMode === 'kl') kept = [...rolls].sort((a, b) => a - b).slice(0, keepCount);
      if (faces === 20 && d20Natural === null) d20Natural = kept[0];
      total += sign * kept.reduce((s, v) => s + v, 0);
    } else if (/^\d+$/.test(body)) {
      total += sign * Number(body);
    }
  }
  return { formula: str, total, d20Natural, rollObj: null };
}

/**
 * 无 Midi-QOL 通用结算引擎：
 * 真实掷骰 + 确定性命中/暴击/伤害判定 + GM 自动扣血或玩家聊天提醒。
 */
export async function resolveVanillaAction({
  actor,
  item,
  activity,
  targetTokens = [],
  advantage = false,
  disadvantage = false,
  autoRollDamage = 'onHit',
  applyDamage = true,
  chat = true,
  isGm = Boolean(globalThis.game?.user?.isGM),
  rollFactory = null,
  chatCreator = null,
} = {}) {
  const profile = extractActivityCombatProfile(actor, item, activity);
  const targets = Array.isArray(targetTokens) ? targetTokens : [];

  let attackRoll = null;
  let isCritical = false;
  let isFumble = false;
  const hitTargets = [];
  const missedTargets = [];

  if (profile.isAttack) {
    const d20Part = advantage && !disadvantage
      ? '2d20kh1'
      : (disadvantage && !advantage ? '2d20kl1' : '1d20');
    const bonus = Number(profile.attackBonus || 0);
    const atkFormula = bonus >= 0 ? `${d20Part} + ${bonus}` : `${d20Part} - ${Math.abs(bonus)}`;
    attackRoll = await evaluateFormula(atkFormula, { rollFactory });
    isCritical = attackRoll.d20Natural === 20;
    isFumble = attackRoll.d20Natural === 1;

    for (const t of targets) {
      const tActor = t?.actor || t;
      const ac = Number(tActor?.system?.attributes?.ac?.value ?? t?.ac ?? 10);
      const hit = !isFumble && (isCritical || attackRoll.total >= ac);
      const entry = {
        tokenId: t?.id || null,
        actorId: tActor?.id || null,
        name: t?.name || tActor?.name || '未知目标',
        ac,
        hit,
      };
      if (hit) hitTargets.push(entry);
      else missedTargets.push(entry);
    }
  }

  let damageRoll = null;
  const shouldRollDamage = Boolean(profile.damageFormula) && (
    autoRollDamage === 'always'
    || (profile.isSave && autoRollDamage !== 'none')
    || (profile.isAttack && autoRollDamage !== 'none' && (hitTargets.length > 0 || targets.length === 0))
  );

  if (shouldRollDamage) {
    const dmgFormula = isCritical ? doubleDiceFormula(profile.damageFormula) : profile.damageFormula;
    damageRoll = await evaluateFormula(dmgFormula, { rollFactory });
  }

  const damageTotal = damageRoll ? damageRoll.total : 0;
  const appliedDamage = [];
  let gmActionRequired = false;

  if (damageTotal > 0 && hitTargets.length > 0) {
    if (isGm && applyDamage) {
      for (const h of hitTargets) {
        const t = targets.find((x) => (x?.id && x.id === h.tokenId) || (x?.actor?.id && x.actor.id === h.actorId));
        const tActor = t?.actor || t;
        if (tActor && typeof tActor.applyDamage === 'function') {
          await tActor.applyDamage(damageTotal);
          appliedDamage.push({ ...h, applied: damageTotal });
        } else if (tActor && typeof tActor.update === 'function' && Number.isFinite(Number(tActor.system?.attributes?.hp?.value))) {
          const curHp = Number(tActor.system.attributes.hp.value);
          const nextHp = Math.max(0, curHp - damageTotal);
          await tActor.update({ 'system.attributes.hp.value': nextHp });
          appliedDamage.push({ ...h, applied: damageTotal, hpBefore: curHp, hpAfter: nextHp });
        } else {
          gmActionRequired = true;
        }
      }
    } else {
      gmActionRequired = true;
    }
  } else if (profile.isSave && targets.length > 0) {
    gmActionRequired = true;
  }

  // 生成中文战报与聊天栏提示
  const lines = [`【原生结算 · ${actor?.name || '角色'} 使用 ${item?.name || '动作'}】`];
  if (attackRoll) {
    const tag = isCritical ? '（大成功！）' : (isFumble ? '（大失败！）' : '');
    lines.push(`• 攻击掷骰：${attackRoll.formula} = ${attackRoll.total}${tag}`);
    if (hitTargets.length > 0) {
      lines.push(`• 命中：${hitTargets.map((t) => `${t.name}(AC ${t.ac})`).join('、')}`);
    }
    if (missedTargets.length > 0) {
      lines.push(`• 未命中：${missedTargets.map((t) => `${t.name}(AC ${t.ac})`).join('、')}`);
    }
  }
  if (profile.isSave) {
    lines.push(`• 豁免要求：${String(profile.saveAbility || '').toUpperCase()} DC ${profile.saveDC}`);
    if (targets.length > 0) {
      lines.push(`• 目标：${targets.map((t) => t?.name || t?.actor?.name || '目标').join('、')}`);
    }
  }
  if (damageRoll) {
    lines.push(`• 伤害掷骰：${damageRoll.formula} = ${damageTotal}${profile.damageType ? ` ${profile.damageType}` : ''}`);
  }
  if (appliedDamage.length > 0) {
    lines.push(`• 已自动扣除伤害：${appliedDamage.map((a) => `${a.name} -${a.applied}`).join('、')}`);
  } else if (gmActionRequired) {
    lines.push('• ⚠️ 当前世界未启用 Midi-QOL（或为玩家身份），请 GM 协助结算扣血/豁免。');
  }
  const gmPromptText = lines.join('\n');

  if (chat) {
    const createMsg = chatCreator || globalThis.ChatMessage?.create?.bind(globalThis.ChatMessage);
    if (typeof createMsg === 'function') {
      try {
        await createMsg({
          content: gmPromptText.replace(/\n/g, '<br/>'),
          speaker: actor?.id ? { actor: actor.id, alias: actor.name } : undefined,
        });
      } catch { /* ignore chat errors in headless/mock */ }
    }
  }

  return {
    engine: 'vanilla-resolver',
    midiAvailable: false,
    profile,
    attackTotal: attackRoll ? attackRoll.total : null,
    attackFormula: attackRoll ? attackRoll.formula : null,
    d20Natural: attackRoll ? attackRoll.d20Natural : null,
    isCritical,
    isFumble,
    hitTargets,
    missedTargets,
    damageTotal,
    damageFormula: damageRoll ? damageRoll.formula : null,
    damageType: profile.damageType || null,
    saveDC: profile.saveDC,
    saveAbility: profile.saveAbility,
    appliedDamage,
    gmActionRequired,
    gmPromptText,
  };
}

/**
 * DMG 集群攻击（Mob Attacks）批量结算器。
 * 适合 5~20 个同质杂兵（如 10 个地精）集火同一目标，避免刷屏掷骰。
 */
export function resolveMobAttack({
  attackers = [],
  targetName = '目标',
  targetAc = 15,
  attackBonus = 4,
  damageFormula = '1d6+2',
  damageType = '穿刺',
  advantage = false,
  disadvantage = false,
  actionName = '集群攻击',
} = {}) {
  const count = Array.isArray(attackers) ? attackers.length : Math.max(0, Number(attackers) || 0);
  const ac = Number(targetAc) || 10;
  const bonus = Number(attackBonus) || 0;
  // 优势等效命中阈值 -4（更容易命中），劣势等效 +4（DMG 常用集群修正）
  const advShift = advantage && !disadvantage ? -4 : (disadvantage && !advantage ? 4 : 0);
  const rawNeeded = ac - bonus + advShift;
  const d20Needed = Math.max(1, Math.min(20, rawNeeded));
  const attackersPerHit = dmgMobAttackersNeeded(d20Needed);
  const hits = count > 0 ? Math.floor(count / attackersPerHit) : 0;
  const avgPerHit = Math.floor(estimateDiceAverage(damageFormula));
  const totalDamage = hits * avgPerHit;

  const summary = hits > 0
    ? `【DMG 集群结算】${count} 名单位以「${actionName}」（+${bonus}）围攻 ${targetName}（AC ${ac}）：需骰 ${d20Needed}+，每 ${attackersPerHit} 人命中 1 次 → 共命中 ${hits} 次，造成 ${totalDamage} 点${damageType}伤害（每次均伤 ${avgPerHit}）。`
    : `【DMG 集群结算】${count} 名单位以「${actionName}」（+${bonus}）围攻 ${targetName}（AC ${ac}）：需骰 ${d20Needed}+，每 ${attackersPerHit} 人命中 1 次 → 兵力不足以触发命中（0 命中）。`;

  return {
    mode: 'mob_rule',
    actionName,
    attackerCount: count,
    targetName,
    targetAc: ac,
    attackBonus: bonus,
    d20Needed,
    attackersPerHit,
    hits,
    avgDamagePerHit: avgPerHit,
    totalDamage,
    damageType,
    summary,
  };
}
