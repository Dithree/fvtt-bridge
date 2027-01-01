/**
 * dnd5e 5.3.3 通用 Item 构建器（spell / weapon / equipment / consumable / feat / loot）。
 * 内置光环法术 4+1 铁律自动装配与 ActivityMacro 内联支持。
 */
import { isValidId16, randomId16 } from '../id-util.mjs';
import { buildActivity, normalizeActivitySpecs } from './activity.mjs';
import { resolveAutomationTemplate } from './automation-templates.mjs';

function resolveSubType(explicit, specType, itemType, fallback) {
  if (explicit) return explicit;
  if (specType && typeof specType === 'object' && specType.value) return specType.value;
  if (typeof specType === 'string' && specType && specType !== itemType) return specType;
  return fallback;
}

function resolveBaseItem(explicit, specType) {
  if (explicit) return explicit;
  if (specType && typeof specType === 'object' && specType.baseItem) return specType.baseItem;
  return '';
}

function buildEffects(specEffects = [], { isAura = false, fallbackImg = 'icons/svg/aura.svg', defaultName = '' } = {}) {
  const out = [];
  for (const ef of specEffects) {
    const id = isValidId16(ef._id) ? ef._id : randomId16();
    const effectObj = {
      _id: id,
      name: ef.name || defaultName || '效果',
      type: ef.type || 'base',
      img: ef.img || fallbackImg,
      transfer: isAura ? false : Boolean(ef.transfer),
      disabled: Boolean(ef.disabled),
      duration: {
        startTime: null,
        seconds: ef.duration?.seconds ?? null,
        rounds: ef.duration?.rounds ?? null,
        turns: ef.duration?.turns ?? null,
      },
      statuses: Array.isArray(ef.statuses) ? ef.statuses : [],
      changes: Array.isArray(ef.changes) ? ef.changes : [],
      flags: ef.flags ? structuredClone(ef.flags) : {},
    };
    if (isAura) {
      effectObj.flags.dae = {
        ...(effectObj.flags.dae || {}),
        selfTarget: true,
      };
      if (ef.auraRadiusFt !== undefined) {
        effectObj.flags.auraeffects = {
          ...(effectObj.flags.auraeffects || {}),
          applyToSelf: Boolean(ef.applyToSelf ?? true),
          bestFormula: '',
          canStack: false,
          collisionTypes: ['move'],
          combatOnly: false,
          disableOnHidden: true,
          distanceFormula: String(ef.auraRadiusFt),
          disposition: ef.disposition ?? 0,
          evaluatePreApply: false,
          overrideName: '',
          script: '',
        };
      }
    }
    out.push(effectObj);
  }
  return out;
}

export function buildItem(kind, spec = {}, refIndex = null) {
  const type = String(kind || spec.type || 'feat');
  const id = isValidId16(spec._id) ? spec._id : randomId16();
  const name = String(spec.name || '未命名物品');
  const img = refIndex ? refIndex.resolveIcon(spec.img || name, type) : (spec.img || 'icons/svg/item-bag.svg');
  const isAura = Boolean(spec.aura === true || (spec.aura && typeof spec.aura === 'object') || spec.isAura === true);
  const auraRadius = Number(spec.aura?.radius ?? spec.auraRadiusFt ?? spec.targetSize ?? 10) || 10;
  const autoTpl = resolveAutomationTemplate(spec.automationTemplate, {
    name,
    auraRadiusFt: auraRadius,
    level: spec.level ?? 3,
  });

  let rawEffects = Array.isArray(spec.effects) ? [...spec.effects] : [];
  if (isAura && rawEffects.length === 0) {
    const changes = Array.isArray(spec.auraChanges) ? [...spec.auraChanges] : [];
    const ot = spec.aura?.overTime;
    if (ot && typeof ot === 'object') {
      const expr = [
        `turn=${ot.timing || 'start'}`,
        `saveAbility=${ot.ability || 'wis'}`,
        `saveDC=${ot.dc ?? 13}`,
        ot.damage ? `damageRoll=${ot.damage}` : '',
        ot.damageType ? `damageType=${ot.damageType}` : '',
        `label=${name}`,
      ].filter(Boolean).join(',');
      changes.push({ key: 'flags.midi-qol.OverTime', mode: 5, value: expr });
    }
    rawEffects = [{
      name: `${name} 光环`,
      auraRadiusFt: auraRadius,
      changes,
    }];
  }
  if (autoTpl.effects.length > 0) {
    rawEffects.push(...autoTpl.effects);
  }
  const effects = buildEffects(rawEffects, { isAura, fallbackImg: img, defaultName: name });
  const effectIds = effects.map((e) => e._id);

  const activities = {};
  let actSpecs = normalizeActivitySpecs(spec.activities, spec.activity);
  if (actSpecs.length === 0 && (isAura || autoTpl.effects.length > 0 || autoTpl.macroCommand)) {
    actSpecs = [{
      type: 'utility',
      name: `施放${name}`,
      activationType: spec.activationType || 'action',
      durationUnits: spec.durationUnits || (isAura ? 'minute' : 'inst'),
      durationValue: spec.durationValue ?? (isAura ? '10' : ''),
      concentration: Boolean(spec.concentration),
      effects: effectIds.map((eid) => ({ _id: eid, onSave: false, level: {} })),
    }];
  }

  for (let i = 0; i < actSpecs.length; i += 1) {
    const aSpec = { ...actSpecs[i] };
    // 光环法术或模板自动把 effectIds / macroCommand 关联到首个活动
    if ((isAura || autoTpl.effects.length > 0) && i === 0 && !Array.isArray(aSpec.effects)) {
      aSpec.effects = effectIds.map((eid) => ({ _id: eid, onSave: false, level: {} }));
    }
    if (autoTpl.macroCommand && i === 0 && !aSpec.macroCommand) {
      aSpec.macroCommand = autoTpl.macroCommand;
    }
    const built = buildActivity(aSpec, (isAura || autoTpl.effects.length > 0) && i === 0 ? effectIds : []);
    activities[built._id] = built;
  }

  const system = {
    description: {
      value: typeof spec.description === 'string' ? spec.description : `<p>${name}</p>`,
      chat: typeof spec.chatDescription === 'string' ? spec.chatDescription : '',
    },
    source: { custom: String(spec.source || 'GM 自创') },
    activities,
    uses: {
      max: spec.uses?.max ?? '',
      spent: Number(spec.uses?.spent ?? 0),
      recovery: Array.isArray(spec.uses?.recovery) ? spec.uses.recovery : [],
    },
  };

  if (type === 'spell') {
    system.level = Number.isFinite(spec.level) ? spec.level : 1;
    system.school = String(spec.school || 'evo');
    system.properties = Array.isArray(spec.properties) ? spec.properties : ['vocal', 'somatic'];
    system.materials = {
      value: String(spec.materials?.value || ''),
      consumed: Boolean(spec.materials?.consumed),
      cost: Number(spec.materials?.cost || 0),
      supply: 0,
    };
    system.activation = {
      type: spec.activationType || 'action',
      value: spec.activationValue ?? null,
      condition: '',
    };
    system.duration = {
      units: spec.durationUnits || (isAura ? 'minute' : 'inst'),
      value: spec.durationValue ?? (isAura ? '10' : ''),
    };
    system.range = {
      units: spec.rangeUnits || (isAura ? 'self' : 'ft'),
      value: spec.rangeValue ?? (isAura ? '' : '60'),
      special: '',
    };
    system.target = {
      template: {
        contiguous: false,
        units: 'ft',
        type: isAura ? 'emanationNoTemplate' : (spec.templateType || ''),
        size: isAura ? String(auraRadius) : String(spec.targetSize ?? ''),
        count: '',
      },
      affects: {
        choice: false,
        count: spec.affectsCount ? String(spec.affectsCount) : '',
        type: spec.affectsType || (isAura ? 'creature' : 'creature'),
        special: '',
      },
    };
    system.prepared = spec.prepared !== undefined ? Number(spec.prepared) : 1;
    system.method = spec.method || 'spell';
  } else if (type === 'weapon') {
    system.type = { value: resolveSubType(spec.weaponType, spec.type, type, 'martialM'), baseItem: resolveBaseItem(spec.baseItem, spec.type) };
    system.properties = Array.isArray(spec.properties) ? spec.properties : [];
    system.rarity = spec.rarity || '';
    system.attunement = spec.attunement || '';
    system.quantity = Number(spec.quantity ?? 1);
    system.weight = { value: Number(spec.weight ?? 0), units: 'lb' };
    system.price = { value: Number(spec.price ?? 0), denomination: spec.priceUnit || 'gp' };
    system.magicalBonus = spec.magicalBonus ?? null;
    system.equipped = Boolean(spec.equipped);
  } else if (type === 'equipment') {
    system.type = { value: resolveSubType(spec.equipmentType, spec.type, type, 'wondrous'), baseItem: resolveBaseItem(spec.baseItem, spec.type) };
    system.properties = Array.isArray(spec.properties) ? spec.properties : [];
    system.rarity = spec.rarity || '';
    system.attunement = spec.attunement || '';
    system.quantity = Number(spec.quantity ?? 1);
    system.weight = { value: Number(spec.weight ?? 0), units: 'lb' };
    system.price = { value: Number(spec.price ?? 0), denomination: spec.priceUnit || 'gp' };
    system.armor = spec.armor || { value: null, magicalBonus: null, dex: null };
  } else if (type === 'consumable') {
    system.type = { value: resolveSubType(spec.consumableType, spec.type, type, 'potion'), subtype: spec.consumableSubtype || (typeof spec.type === 'object' ? (spec.type?.subtype || '') : '') };
    system.rarity = spec.rarity || '';
    system.quantity = Number(spec.quantity ?? 1);
    system.weight = { value: Number(spec.weight ?? 0.5), units: 'lb' };
    system.price = { value: Number(spec.price ?? 0), denomination: spec.priceUnit || 'gp' };
  } else if (type === 'feat') {
    system.type = { value: resolveSubType(spec.featType, spec.type, type, 'feat'), subtype: spec.featSubtype || (typeof spec.type === 'object' ? (spec.type?.subtype || '') : '') };
    system.prerequisites = { level: spec.levelReq ?? null };
    system.requirements = String(spec.requirements || '');
    system.identifier = String(spec.identifier || '');
  } else if (type === 'loot') {
    system.type = { value: resolveSubType(spec.lootType, spec.type, type, 'treasure'), subtype: spec.lootSubtype || (typeof spec.type === 'object' ? (spec.type?.subtype || '') : '') };
    system.rarity = spec.rarity || '';
    system.quantity = Number(spec.quantity ?? 1);
    system.weight = { value: Number(spec.weight ?? 0), units: 'lb' };
    system.price = { value: Number(spec.price ?? 0), denomination: spec.priceUnit || 'gp' };
  }

  const flags = spec.flags ? structuredClone(spec.flags) : {};
  if (isAura) {
    flags['fvtt-bridge'] = { ...(flags['fvtt-bridge'] || {}), isAura: true };
  }
  const hasMacro = Object.values(activities).some((a) => a.macroData?.command);
  if (hasMacro && !flags['midi-qol']?.onUseMacroName) {
    flags['midi-qol'] = {
      ...(flags['midi-qol'] || {}),
      onUseMacroName: '[postActiveEffects]ActivityMacro',
    };
  }

  return {
    _id: id,
    name,
    type,
    img,
    system,
    effects,
    flags,
    ownership: { default: 0 },
  };
}
