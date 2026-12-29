/**
 * dnd5e 5.3.3 职业/子职/种族/背景构建器（含 Advancement：ItemGrant / ScaleValue / ASI / Trait）。
 */
import { isValidId16, randomId16 } from '../id-util.mjs';

function buildAdvancementMap(specs = []) {
  const out = {};
  for (const adv of specs) {
    const id = isValidId16(adv._id) ? adv._id : randomId16();
    const type = adv.type || 'ItemGrant';
    const base = {
      _id: id,
      type,
      level: Number.isFinite(adv.level) ? adv.level : 1,
      title: adv.title || '',
      hint: adv.hint || '',
      icon: adv.icon || null,
      value: {},
      flags: {},
    };

    if (type === 'ItemGrant') {
      base.configuration = {
        items: (adv.items || []).map((it) => (
          typeof it === 'string'
            ? { uuid: it, optional: false }
            : { uuid: String(it.uuid || ''), optional: Boolean(it.optional) }
        )),
        optional: Boolean(adv.optional),
        spell: adv.spell || null,
      };
    } else if (type === 'ScaleValue') {
      base.configuration = {
        identifier: String(adv.identifier || 'scale'),
        type: adv.scaleType || 'dice',
        distance: { units: adv.distanceUnits || 'ft' },
        scale: adv.scale || {},
      };
    } else if (type === 'AbilityScoreImprovement') {
      base.configuration = {
        cap: adv.cap ?? 2,
        fixed: adv.fixed || { str: 0, dex: 0, con: 0, int: 0, wis: 0, cha: 0 },
        locked: Array.isArray(adv.locked) ? adv.locked : [],
        points: adv.points ?? 2,
        recommendation: null,
      };
    } else if (type === 'Trait') {
      base.configuration = {
        allowReplacements: Boolean(adv.allowReplacements),
        choices: Array.isArray(adv.choices) ? adv.choices : [],
        grants: Array.isArray(adv.grants) ? adv.grants : [],
        mode: adv.mode || 'default',
      };
    } else {
      base.configuration = adv.configuration || {};
    }

    out[id] = base;
  }
  return out;
}

export function buildOriginOrClass(kind, spec = {}, refIndex = null) {
  const type = String(kind || spec.type || 'subclass');
  const id = isValidId16(spec._id) ? spec._id : randomId16();
  const name = String(spec.name || '未命名条目');
  const img = refIndex ? refIndex.resolveIcon(spec.img || name, type) : (spec.img || 'icons/svg/upgrade.svg');

  const system = {
    description: {
      value: typeof spec.description === 'string' ? spec.description : `<p>${name}</p>`,
      chat: '',
    },
    identifier: String(spec.identifier || name.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'custom'),
    source: { custom: String(spec.source || 'GM 自创') },
    advancement: buildAdvancementMap(spec.advancement || []),
  };

  if (type === 'subclass') {
    system.classIdentifier = String(spec.classIdentifier || 'fighter');
    system.spellcasting = spec.spellcasting || {
      progression: 'none',
      ability: '',
      preparation: { formula: '' },
    };
  } else if (type === 'class') {
    system.levels = Number.isFinite(spec.levels) ? spec.levels : 1;
    system.hd = {
      denomination: String(spec.hitDice || 'd8'),
      spent: 0,
      additional: '',
    };
    system.spellcasting = spec.spellcasting || {
      progression: 'none',
      ability: '',
      preparation: { formula: '' },
    };
  } else if (type === 'race') {
    system.type = { value: spec.creatureType || 'humanoid', subtype: spec.subtype || '' };
    system.movement = spec.movement || { walk: 30, burrow: 0, climb: 0, fly: 0, swim: 0, units: 'ft', hover: false };
    system.senses = spec.senses || { darkvision: 0, blindsight: 0, tremorsense: 0, truesight: 0, units: 'ft', special: '' };
  }

  return {
    _id: id,
    name,
    type,
    img,
    system,
    effects: Array.isArray(spec.effects) ? spec.effects : [],
    flags: spec.flags ? structuredClone(spec.flags) : {},
    ownership: { default: 0 },
  };
}
