/**
 * dnd5e 5.3.3 怪物（npc Actor）构建器。
 * 遵循 00_接手手册.md 铁律：只写源值，不猜/不手算派生值（法术 DC 用 calculation: "spellcasting"）。
 */
import { isValidId16, randomId16 } from '../id-util.mjs';
import { buildActivity } from './activity.mjs';

function buildAbilityBlock(input = {}) {
  const keys = ['str', 'dex', 'con', 'int', 'wis', 'cha'];
  const out = {};
  for (const k of keys) {
    const raw = input[k];
    const value = typeof raw === 'object' && raw !== null ? Number(raw.value ?? 10) : Number(raw ?? 10);
    out[k] = {
      value: Number.isFinite(value) ? value : 10,
      proficient: typeof raw === 'object' && raw !== null ? Number(raw.proficient ?? 0) : 0,
    };
  }
  return out;
}

function buildEmbeddedMonsterItem(it, refIndex) {
  const id = isValidId16(it._id) ? it._id : randomId16();
  const type = it.type || 'feat';
  const img = refIndex ? refIndex.resolveIcon(it.img || it.name || type, type) : (it.img || 'icons/svg/sword.svg');

  const activities = {};
  const actSpecs = Array.isArray(it.activities) ? [...it.activities] : (it.activity ? [it.activity] : []);
  if (actSpecs.length === 0 && type === 'weapon' && (it.damage || it.attackBonus !== undefined || it.reach)) {
    actSpecs.push({
      type: 'attack',
      name: it.name || '攻击',
      attackType: it.weaponType === 'ranged' ? 'ranged' : 'melee',
      attackBonus: it.attackBonus !== undefined ? String(it.attackBonus) : '',
      flatAttack: it.attackBonus !== undefined,
      range: it.reach ? { units: 'ft', value: String(it.reach) } : { units: 'touch' },
      damage: it.damage,
      damageType: it.damageType,
      bonusDamage: it.bonusDamage,
      bonusDamageType: it.bonusDamageType,
    });
  }
  for (const as of actSpecs) {
    const built = buildActivity(as);
    activities[built._id] = built;
  }

  const item = {
    _id: id,
    name: it.name || '未命名动作',
    type,
    img,
    system: {
      description: {
        value: typeof it.description === 'string' ? it.description : `<p>${it.name || ''}</p>`,
        chat: '',
      },
      source: { custom: it.source || 'GM 自创' },
      activities,
      uses: {
        max: it.uses?.max ?? '',
        spent: 0,
        recovery: Array.isArray(it.uses?.recovery) ? it.uses.recovery : [],
      },
    },
    effects: Array.isArray(it.effects) ? it.effects : [],
    flags: it.flags ? { ...it.flags } : {},
  };

  if (type === 'feat') {
    item.system.type = { value: 'monster', subtype: '' };
  }
  if (type === 'weapon') {
    item.system.type = { value: it.weaponType || 'natural', baseItem: '' };
    item.system.equipped = true;
  }
  // 若内联了 ActivityMacro，自动补齐 midi-qol 触发旗标
  const hasMacro = Object.values(activities).some((a) => a.macroData?.command);
  if (hasMacro && !item.flags['midi-qol']?.onUseMacroName) {
    item.flags['midi-qol'] = {
      ...(item.flags['midi-qol'] || {}),
      onUseMacroName: '[postActiveEffects]ActivityMacro',
    };
  }
  return item;
}

export function buildMonster(spec = {}, refIndex = null) {
  const id = isValidId16(spec._id) ? spec._id : randomId16();
  const name = String(spec.name || '未命名怪物');
  const img = refIndex ? refIndex.resolveIcon(spec.img || name, 'monster') : (spec.img || 'icons/svg/mystery-man.svg');
  const hpMax = Number(spec.hp ?? spec.hpMax ?? 10);
  const acFlat = Number(spec.ac ?? 10);
  const cr = spec.cr !== undefined ? Number(spec.cr) : 1;

  const items = [];
  for (const list of [spec.traits, spec.actions, spec.bonusActions, spec.reactions, spec.legendaryActions, spec.items]) {
    if (!Array.isArray(list)) continue;
    for (const it of list) {
      items.push(buildEmbeddedMonsterItem(it, refIndex));
    }
  }

  return {
    _id: id,
    name,
    type: 'npc',
    img,
    system: {
      abilities: buildAbilityBlock(spec.abilities),
      attributes: {
        ac: {
          flat: Number.isFinite(acFlat) ? acFlat : 10,
          calc: spec.acCalc || 'natural',
        },
        hp: {
          value: Number.isFinite(hpMax) ? hpMax : 10,
          max: Number.isFinite(hpMax) ? hpMax : 10,
          temp: 0,
          formula: String(spec.hpFormula || ''),
        },
        movement: {
          walk: Number(spec.movement?.walk ?? spec.speed ?? 30),
          burrow: Number(spec.movement?.burrow ?? 0),
          climb: Number(spec.movement?.climb ?? 0),
          fly: Number(spec.movement?.fly ?? 0),
          swim: Number(spec.movement?.swim ?? 0),
          units: 'ft',
          hover: Boolean(spec.movement?.hover),
        },
        senses: {
          darkvision: Number(spec.senses?.darkvision ?? 0),
          blindsight: Number(spec.senses?.blindsight ?? 0),
          tremorsense: Number(spec.senses?.tremorsense ?? 0),
          truesight: Number(spec.senses?.truesight ?? 0),
          units: 'ft',
          special: String(spec.senses?.special || ''),
        },
        spellcasting: String(spec.spellcasting || ''),
      },
      details: {
        alignment: String(spec.alignment || ''),
        type: {
          value: String(spec.creatureType || spec.type || 'monstrosity'),
          subtype: String(spec.subtype || ''),
        },
        cr: Number.isFinite(cr) ? cr : 1,
        habitat: { value: Array.isArray(spec.habitat) ? spec.habitat : [] },
        biography: {
          value: typeof spec.biography === 'string' ? spec.biography : `<p>${name}</p>`,
          public: '',
        },
        source: { custom: String(spec.source || 'GM 自创') },
      },
      traits: {
        size: String(spec.size || 'med'),
        di: { value: Array.isArray(spec.di) ? spec.di : [], custom: '' },
        dr: { value: Array.isArray(spec.dr) ? spec.dr : [], custom: '' },
        dv: { value: Array.isArray(spec.dv) ? spec.dv : [], custom: '' },
        ci: { value: Array.isArray(spec.ci) ? spec.ci : [], custom: '' },
        languages: { value: Array.isArray(spec.languages) ? spec.languages : [], custom: '' },
      },
    },
    items,
    effects: Array.isArray(spec.effects) ? spec.effects : [],
    prototypeToken: {
      name,
      texture: { src: img },
      disposition: spec.disposition ?? -1,
      actorLink: false,
    },
    flags: spec.flags ? { ...spec.flags } : {},
    ownership: { default: 0 },
  };
}
