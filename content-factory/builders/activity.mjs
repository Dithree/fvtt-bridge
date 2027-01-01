/**
 * dnd5e 5.3.3 Activity 构造器。
 * 支持：attack / save / damage / heal / cast / utility / check / enchant / summon / forward。
 */
import { isValidId16, randomId16 } from '../id-util.mjs';

function sanitizeFormula(formula) {
  if (typeof formula !== 'string') return '';
  return formula.trim();
}

/**
 * 兼容三种 activities 入参：
 * 1) 数组：[{ type, ... }, ...]
 * 2) 对象映射：{ [id16]: { type, ... }, ... }（Foundry 原生结构）
 * 3) 单个 activity 对象
 */
export function normalizeActivitySpecs(activitiesInput, singleActivity = null) {
  if (Array.isArray(activitiesInput)) {
    return activitiesInput.filter((a) => a && typeof a === 'object');
  }
  if (activitiesInput && typeof activitiesInput === 'object') {
    const list = [];
    for (const [k, v] of Object.entries(activitiesInput)) {
      if (!v || typeof v !== 'object') continue;
      const entry = { ...v };
      if (!isValidId16(entry._id) && isValidId16(k)) {
        entry._id = k;
      }
      list.push(entry);
    }
    return list;
  }
  if (singleActivity && typeof singleActivity === 'object') {
    return [singleActivity];
  }
  return [];
}

export function buildActivity(spec = {}, effectIds = []) {
  const type = spec.type || 'utility';
  const id = isValidId16(spec._id) ? spec._id : randomId16();

  const base = {
    _id: id,
    type,
    sort: Number.isFinite(spec.sort) ? spec.sort : 0,
    name: spec.name || '',
    img: spec.img || '',
    activation: {
      type: spec.activation?.type ?? spec.activationType ?? 'action',
      value: spec.activation?.value ?? null,
      override: Boolean(spec.activation?.override),
      condition: spec.activation?.condition ?? '',
    },
    consumption: {
      scaling: { allowed: Boolean(spec.consumption?.scaling?.allowed) },
      spellSlot: spec.consumption?.spellSlot !== undefined ? Boolean(spec.consumption.spellSlot) : type === 'cast',
      targets: Array.isArray(spec.consumption?.targets)
        ? spec.consumption.targets.map((t) => (t && typeof t === 'object'
            ? { ...t, target: t.target ?? '', scaling: t.scaling ?? {} }
            : t))
        : (Number(spec.consumeItemUses) > 0
            ? [{ type: 'itemUses', value: String(spec.consumeItemUses), target: '' }]
            : []),
    },
    description: {
      chatFlavor: spec.description?.chatFlavor ?? spec.chatFlavor ?? '',
    },
    duration: {
      units: spec.duration?.units ?? spec.durationUnits ?? 'inst',
      value: spec.duration?.value ?? spec.durationValue ?? '',
      concentration: Boolean(spec.duration?.concentration),
      override: Boolean(spec.duration?.override),
    },
    effects: Array.isArray(spec.effects)
      ? spec.effects
      : effectIds.map((eid) => ({ _id: eid, onSave: Boolean(spec.onSaveEffect), level: {} })),
    range: {
      override: Boolean(spec.range?.override),
      units: typeof spec.range === 'number' ? 'ft' : (spec.range?.units ?? spec.rangeUnits ?? 'self'),
      value: typeof spec.range === 'number' ? String(spec.range) : (spec.range?.value ?? spec.rangeValue ?? ''),
      special: spec.range?.special ?? '',
    },
    target: {
      template: {
        contiguous: false,
        units: spec.target?.template?.units ?? 'ft',
        type: spec.target?.template?.type ?? '',
        size: spec.target?.template?.size ?? '',
        count: '',
      },
      affects: {
        choice: false,
        count: spec.target?.affects?.count ?? '',
        type: spec.target?.affects?.type ?? 'creature',
        special: '',
      },
      override: Boolean(spec.target?.override),
      prompt: spec.target?.prompt !== undefined ? Boolean(spec.target.prompt) : false,
    },
    uses: {
      spent: 0,
      recovery: Array.isArray(spec.uses?.recovery) ? spec.uses.recovery : [],
      max: spec.uses?.max ?? '',
    },
  };

  // 内联 ActivityMacro（推荐：零弹窗，随物品携带）
  const macroCmd = spec.macroCommand ?? spec.macroData?.command;
  if (macroCmd) {
    base.macroData = {
      name: spec.macroName || spec.macroData?.name || spec.name || 'ActivityMacro',
      command: String(macroCmd),
    };
  }
  if (spec.flags && typeof spec.flags === 'object') {
    base.flags = structuredClone(spec.flags);
  }

  // 按类型补充专有字段
  if (type === 'attack') {
    base.attack = {
      ability: spec.ability ?? '',
      bonus: spec.attackBonus ?? '',
      critical: { threshold: spec.critThreshold ?? null },
      flat: Boolean(spec.flatAttack),
      type: {
        value: spec.attackType ?? 'melee',
        classification: spec.attackClassification ?? 'weapon',
      },
    };
  }

  if (type === 'save') {
    const ab = spec.saveAbility ?? spec.save?.ability ?? 'dex';
    const fixedDc = spec.dcFormula !== undefined
      ? String(spec.dcFormula)
      : (Number.isFinite(Number(spec.save?.dc)) ? String(spec.save.dc) : '');
    base.save = {
      ability: Array.isArray(ab) ? ab : [ab],
      dc: {
        calculation: fixedDc ? '' : (spec.dcCalculation ?? spec.save?.dc?.calculation ?? 'spellcasting'),
        formula: fixedDc,
      },
    };
  }

  if (type === 'damage' || type === 'attack' || type === 'save') {
    const parts = [];
    if (Array.isArray(spec.damageParts)) {
      for (const p of spec.damageParts) {
        if (typeof p === 'string') {
          parts.push({ custom: { enabled: true, formula: sanitizeFormula(p) }, types: ['bludgeoning'], scaling: { mode: '', number: 1, formula: '' } });
        } else {
          parts.push({
            custom: { enabled: true, formula: sanitizeFormula(p.formula || p.custom?.formula || '') },
            types: Array.isArray(p.types) ? p.types : (p.type ? [p.type] : ['slashing']),
            scaling: p.scaling || { mode: '', number: 1, formula: '' },
          });
        }
      }
    } else if (typeof spec.damage === 'string' && spec.damage.trim()) {
      parts.push({
        custom: { enabled: true, formula: sanitizeFormula(spec.damage) },
        types: spec.damageType ? [spec.damageType] : ['slashing'],
        scaling: { mode: '', number: 1, formula: '' },
      });
    }
    if (typeof spec.bonusDamage === 'string' && spec.bonusDamage.trim()) {
      parts.push({
        custom: { enabled: true, formula: sanitizeFormula(spec.bonusDamage) },
        types: spec.bonusDamageType ? [spec.bonusDamageType] : ['radiant'],
        scaling: { mode: '', number: 1, formula: '' },
      });
    }
    if (parts.length > 0 || type === 'damage') {
      base.damage = {
        critical: { allow: type === 'attack' },
        onSave: spec.onSave ?? (type === 'save' ? 'half' : 'none'),
        parts,
      };
    }
  }

  if (type === 'heal') {
    base.healing = {
      custom: {
        enabled: true,
        formula: sanitizeFormula(spec.heal ?? spec.healFormula ?? spec.formula ?? '1d8 + @mod'),
      },
      types: Array.isArray(spec.healTypes) ? spec.healTypes : ['healing'],
      scaling: spec.scaling || { mode: 'whole', number: 1, formula: '' },
    };
  }

  if (type === 'cast') {
    base.spell = {
      ability: spec.spellAbility ?? '',
      challenge: { attack: null, save: null, override: false },
      level: Number.isFinite(spec.spellLevel) ? spec.spellLevel : 1,
      properties: Array.isArray(spec.spellProperties) ? spec.spellProperties : [],
      spellbook: Boolean(spec.spellbook),
      uuid: String(spec.spellUuid || ''),
    };
  }

  if (type === 'check') {
    base.check = {
      ability: spec.checkAbility ?? 'str',
      associated: Array.isArray(spec.skills) ? spec.skills : [],
      dc: { calculation: spec.dcCalculation ?? '', formula: spec.dcFormula ? String(spec.dcFormula) : '' },
    };
  }

  if (type === 'utility' && (spec.rollFormula || spec.roll?.formula)) {
    base.roll = {
      formula: sanitizeFormula(spec.rollFormula ?? spec.roll?.formula),
      name: spec.rollName ?? spec.roll?.name ?? '',
      prompt: Boolean(spec.roll?.prompt),
      visible: Boolean(spec.roll?.visible),
    };
  }

  return base;
}
