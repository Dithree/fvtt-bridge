/**
 * dnd5e 5.3.3 高频自动化模板库（固化 09_自动化成品 已实证模式，免手写脆弱宏）。
 * 包含：
 *  - overtime：midi-qol flags.midi-qol.OverTime 回合初/末持续伤害与豁免
 *  - aura_scaling_macro：postActiveEffects 内联 ActivityMacro（解决光环 @item.* 解析为 0）
 *  - damage_reduction_hook：幂等源码匹配 Hooks.on + workflow.damageList 减伤/分摊
 *  - condition_on_fail：豁免失败附加非 transfer 状态 ActiveEffect（带 dae.specialDuration）
 *  - attack_bonus_buff：攻击命中/伤害加值 Buff ActiveEffect（system.bonuses.{mwak,rwak,msak,rsak}.{attack,damage}，支持 @scale 成长骰）
 */
import { randomId16 } from '../id-util.mjs';

export const AUTOMATION_TEMPLATES = Object.freeze([
  'overtime',
  'aura_scaling_macro',
  'damage_reduction_hook',
  'condition_on_fail',
  'attack_bonus_buff',
]);

/** 构建 OverTime 持续效果配置串 */
export function buildOverTimeEffect(opts = {}) {
  const turn = opts.turn === 'end' ? 'end' : 'start';
  const label = String(opts.name || '持续伤害');
  const roll = String(opts.damageRoll || '1d6');
  const damageType = String(opts.damageType || 'poison');
  const saveAbility = opts.saveAbility ? String(opts.saveAbility) : '';
  const saveDC = opts.saveDC !== undefined ? String(opts.saveDC) : '@attributes.spell.dc';
  const saveRemove = opts.saveRemove !== false;

  const parts = [
    `turn=${turn}`,
    `label=${label}`,
    `damageRoll=${roll}`,
    `damageType=${damageType}`,
    'applyCondition=true',
  ];
  if (saveAbility) {
    parts.push(`saveAbility=${saveAbility}`);
    parts.push(`saveDC=${saveDC}`);
    parts.push(`saveRemove=${saveRemove ? 'true' : 'false'}`);
  }

  return {
    _id: randomId16(),
    name: label,
    type: 'base',
    img: opts.img || 'icons/svg/hazard.svg',
    transfer: false,
    disabled: false,
    duration: {
      startTime: null,
      seconds: opts.seconds ?? null,
      rounds: opts.rounds ?? 10,
      turns: null,
    },
    statuses: Array.isArray(opts.statuses) ? opts.statuses : [],
    changes: [
      {
        key: 'flags.midi-qol.OverTime',
        mode: 5, // Override
        value: parts.join(','),
        priority: 20,
      },
    ],
    flags: {
      dae: {
        specialDuration: Array.isArray(opts.specialDuration) ? opts.specialDuration : [],
      },
    },
  };
}

/** 构建光环升环动态半径修正内联 ActivityMacro 源码（避免 @item.* 转移后解析为 0） */
export function buildAuraScalingMacroCommand({
  effectName = '光环',
  baseRadiusFt = 20,
  stepFt = 10,
  baseSpellLevel = 3,
} = {}) {
  const safeName = JSON.stringify(String(effectName));
  return [
    `// 内联 ActivityMacro：按实际施法环阶写死光环数值半径（避免 @item.* 解析为 0）`,
    `const effectName = ${safeName};`,
    `const castLevel = Number(args?.[0]?.spellLevel ?? workflow?.castData?.castLevel ?? ${baseSpellLevel});`,
    `const extra = Math.max(0, castLevel - ${baseSpellLevel});`,
    `const radius = ${Number(baseRadiusFt)} + extra * ${Number(stepFt)};`,
    `const actor = workflow?.actor ?? token?.actor;`,
    `if (!actor) return;`,
    `const targetEffect = actor.effects.find(e => e.name === effectName || e.name.includes(effectName));`,
    `if (!targetEffect) return;`,
    `await targetEffect.update({ "flags.auraeffects.distanceFormula": String(radius) });`,
  ].join('\n');
}

/** 构建幂等源码匹配 Hooks.on + workflow.damageList 减伤/分摊模板 */
export function buildDamageReductionHookCommand({
  itemName = '守护效果',
  damageType = 'cold',
  reduceFormula = '2d8',
  pass = 'midi-qol.preDamageApplication',
} = {}) {
  const safeItem = JSON.stringify(String(itemName));
  const safeType = JSON.stringify(String(damageType).toLowerCase());
  const safeFormula = JSON.stringify(String(reduceFormula));
  const safeHook = JSON.stringify(String(pass));
  return [
    `// 幂等注册常驻减伤钩子（按函数源码去重，避免热加载重复触发）`,
    `const HOOK_NAME = ${safeHook};`,
    `const handler = async (workflow) => {`,
    `  if (!workflow?.damageList?.length) return;`,
    `  for (const entry of workflow.damageList) {`,
    `    const tok = await fromUuid(entry.tokenUuid).catch(() => null);`,
    `    const actor = tok?.actor;`,
    `    if (!actor || !actor.effects.some(e => !e.disabled && e.name.includes(${safeItem}))) continue;`,
    `    let reduced = 0;`,
    `    const match = (entry.damageDetail || []).find(d => String(d.type || "").toLowerCase() === ${safeType} && d.value > 0);`,
    `    if (!match) continue;`,
    `    const roll = await new Roll(${safeFormula}).evaluate();`,
    `    reduced = Math.min(match.value, roll.total);`,
    `    match.value -= reduced;`,
    `    entry.totalDamage = Math.max(0, (entry.totalDamage || 0) - reduced);`,
    `    entry.appliedDamage = Math.max(0, (entry.appliedDamage || 0) - reduced);`,
    `  }`,
    `};`,
    `const SELF_SRC = String(handler);`,
    `for (const ev of [...(Hooks.events[HOOK_NAME] || [])]) {`,
    `  const fn = ev?.fn ?? ev;`,
    `  if (typeof fn === "function" && String(fn) === SELF_SRC) Hooks.off(HOOK_NAME, fn);`,
    `}`,
    `Hooks.on(HOOK_NAME, handler);`,
  ].join('\n');
}

/** 构建豁免失败附加非 transfer 状态 ActiveEffect */
export function buildConditionOnFailEffect(opts = {}) {
  const statuses = Array.isArray(opts.statuses) ? opts.statuses : (opts.status ? [opts.status] : ['prone']);
  return {
    _id: randomId16(),
    name: String(opts.name || statuses.join(' / ') || '状态效果'),
    type: 'base',
    img: opts.img || 'icons/svg/downgrade.svg',
    transfer: false,
    disabled: false,
    duration: {
      startTime: null,
      seconds: opts.seconds ?? null,
      rounds: opts.rounds ?? 1,
      turns: opts.turns ?? null,
    },
    statuses,
    changes: Array.isArray(opts.changes) ? opts.changes : [],
    flags: {
      dae: {
        specialDuration: Array.isArray(opts.specialDuration) ? opts.specialDuration : ['turnEnd'],
      },
    },
  };
}

const VALID_ATTACK_TYPES = new Set(['mwak', 'rwak', 'msak', 'rsak']);

function normalizeAttackTypes(input) {
  if (!input) return ['mwak', 'rwak'];
  const list = Array.isArray(input) ? input : [input];
  const out = [];
  for (const raw of list) {
    const key = String(raw || '').trim().toLowerCase();
    if (key === 'all') {
      for (const t of VALID_ATTACK_TYPES) if (!out.includes(t)) out.push(t);
    } else if (key === 'weapon' || key === 'weapons') {
      for (const t of ['mwak', 'rwak']) if (!out.includes(t)) out.push(t);
    } else if (key === 'spell' || key === 'spells') {
      for (const t of ['msak', 'rsak']) if (!out.includes(t)) out.push(t);
    } else if (VALID_ATTACK_TYPES.has(key) && !out.includes(key)) {
      out.push(key);
    }
  }
  return out.length > 0 ? out : ['mwak', 'rwak'];
}

function normalizeBonusValue(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  if (s.startsWith('+') || s.startsWith('-')) return s;
  return `+${s}`;
}

/**
 * 构建攻击命中/伤害加值 Buff ActiveEffect（如祝福、精准蓄力、成长骰武器/法术加值）。
 * 支持 @scale.<classIdentifier>.<scaleIdentifier> 成长骰公式（例如 1@scale.monk.martial-arts）。
 */
export function buildAttackBonusBuffEffect(opts = {}) {
  const attackTypes = normalizeAttackTypes(opts.attackTypes ?? opts.attackType);
  const transfer = Boolean(opts.transfer);
  const attackBonus = normalizeBonusValue(opts.attackBonus);
  const damageBonus = normalizeBonusValue(opts.damageBonus);
  const extraChanges = Array.isArray(opts.extraChanges) ? opts.extraChanges : [];

  const changes = [];
  for (const t of attackTypes) {
    if (attackBonus) {
      changes.push({
        key: `system.bonuses.${t}.attack`,
        mode: 2, // ADD
        value: attackBonus,
        priority: 20,
      });
    }
    if (damageBonus) {
      changes.push({
        key: `system.bonuses.${t}.damage`,
        mode: 2, // ADD
        value: damageBonus,
        priority: 20,
      });
    }
  }
  for (const ch of extraChanges) {
    if (ch && typeof ch === 'object' && ch.key) changes.push(ch);
  }
  if (changes.length === 0) {
    for (const t of attackTypes) {
      changes.push({
        key: `system.bonuses.${t}.damage`,
        mode: 2,
        value: '+1d4',
        priority: 20,
      });
    }
  }

  return {
    _id: randomId16(),
    name: String(opts.name || '攻击加值'),
    type: 'base',
    img: opts.img || 'icons/svg/upgrade.svg',
    transfer,
    disabled: false,
    duration: {
      startTime: null,
      seconds: opts.seconds ?? null,
      rounds: opts.rounds !== undefined ? opts.rounds : (transfer ? null : 1),
      turns: opts.turns ?? null,
    },
    statuses: Array.isArray(opts.statuses) ? opts.statuses : [],
    changes,
    flags: {
      dae: {
        selfTarget: transfer ? false : (opts.selfTarget !== false),
        specialDuration: Array.isArray(opts.specialDuration)
          ? opts.specialDuration
          : (transfer ? [] : ['turnEnd']),
      },
    },
  };
}

/** 将 spec.automationTemplate 应用到 item 构建参数上（纯函数返回增强后的效果与宏指令） */
export function resolveAutomationTemplate(templateSpec, context = {}) {
  if (!templateSpec) return { effects: [], macroCommand: '', onUseMacroName: '' };
  const name = typeof templateSpec === 'string' ? templateSpec : String(templateSpec.type || templateSpec.name || '');
  const opts = typeof templateSpec === 'object' ? templateSpec : {};

  if (name === 'overtime') {
    return {
      effects: [buildOverTimeEffect({ name: opts.effectName || context.name, ...opts })],
      macroCommand: '',
      onUseMacroName: '',
    };
  }
  if (name === 'aura_scaling_macro') {
    return {
      effects: [],
      macroCommand: buildAuraScalingMacroCommand({
        effectName: opts.effectName || `${context.name || '光环'} 光环`,
        baseRadiusFt: opts.baseRadiusFt ?? context.auraRadiusFt ?? 20,
        stepFt: opts.stepFt ?? 10,
        baseSpellLevel: opts.baseSpellLevel ?? context.level ?? 3,
      }),
      onUseMacroName: '[postActiveEffects]ActivityMacro',
    };
  }
  if (name === 'damage_reduction_hook') {
    return {
      effects: [],
      macroCommand: buildDamageReductionHookCommand({
        itemName: opts.itemName || context.name || '守护效果',
        damageType: opts.damageType || 'cold',
        reduceFormula: opts.reduceFormula || '2d8',
      }),
      onUseMacroName: '[postActiveEffects]ActivityMacro',
    };
  }
  if (name === 'condition_on_fail') {
    return {
      effects: [buildConditionOnFailEffect({ name: opts.effectName || context.name, ...opts })],
      macroCommand: '',
      onUseMacroName: '',
    };
  }
  if (name === 'attack_bonus_buff') {
    return {
      effects: [buildAttackBonusBuffEffect({ name: opts.effectName || context.name, ...opts })],
      macroCommand: '',
      onUseMacroName: '',
    };
  }
  return { effects: [], macroCommand: '', onUseMacroName: '' };
}
