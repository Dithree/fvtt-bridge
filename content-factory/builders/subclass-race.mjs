/**
 * dnd5e 5.3.3 职业/子职/种族/背景构建器（含 Advancement：ItemGrant / ScaleValue / ASI / Trait）。
 */
import { isValidId16, randomId16 } from '../id-util.mjs';

function buildAdvancementMap(specs = []) {
  const out = {};
  const list = Array.isArray(specs)
    ? specs.filter((a) => a && typeof a === 'object')
    : (specs && typeof specs === 'object'
      ? Object.entries(specs)
        .filter(([, v]) => v && typeof v === 'object')
        .map(([k, v]) => (!isValidId16(v._id) && isValidId16(k) ? { ...v, _id: k } : v))
      : []);
  for (const adv of list) {
    const id = isValidId16(adv._id) ? adv._id : randomId16();
    const cfg = adv.configuration && typeof adv.configuration === 'object' ? adv.configuration : {};
    const type = adv.type || 'ItemGrant';
    const base = {
      _id: id,
      type,
      level: Number.isFinite(adv.level) ? adv.level : 1,
      title: adv.title || '',
      hint: adv.hint || '',
      icon: adv.icon || null,
      value: adv.value && typeof adv.value === 'object' ? structuredClone(adv.value) : {},
      flags: adv.flags && typeof adv.flags === 'object' ? structuredClone(adv.flags) : {},
    };

    if (type === 'ItemGrant') {
      const rawItems = Array.isArray(adv.items)
        ? adv.items
        : (Array.isArray(cfg.items) ? cfg.items : []);
      base.configuration = {
        items: rawItems.map((it) => (
          typeof it === 'string'
            ? { uuid: it, optional: false }
            : { uuid: String(it?.uuid || ''), optional: Boolean(it?.optional) }
        )),
        optional: Boolean(adv.optional ?? cfg.optional),
        spell: adv.spell ?? cfg.spell ?? null,
      };
    } else if (type === 'ScaleValue') {
      base.configuration = {
        identifier: String(adv.identifier || cfg.identifier || 'scale'),
        type: adv.scaleType || cfg.type || 'dice',
        distance: cfg.distance ? structuredClone(cfg.distance) : { units: adv.distanceUnits || 'ft' },
        scale: adv.scale || (cfg.scale ? structuredClone(cfg.scale) : {}),
      };
    } else if (type === 'AbilityScoreImprovement') {
      base.configuration = {
        cap: adv.cap ?? cfg.cap ?? 2,
        fixed: adv.fixed || (cfg.fixed ? structuredClone(cfg.fixed) : { str: 0, dex: 0, con: 0, int: 0, wis: 0, cha: 0 }),
        locked: Array.isArray(adv.locked) ? adv.locked : (Array.isArray(cfg.locked) ? cfg.locked : []),
        points: adv.points ?? cfg.points ?? 2,
        recommendation: cfg.recommendation ?? null,
      };
    } else if (type === 'Trait') {
      base.configuration = {
        allowReplacements: Boolean(adv.allowReplacements ?? cfg.allowReplacements),
        choices: Array.isArray(adv.choices) ? adv.choices : (Array.isArray(cfg.choices) ? structuredClone(cfg.choices) : []),
        grants: Array.isArray(adv.grants) ? adv.grants : (Array.isArray(cfg.grants) ? [...cfg.grants] : []),
        mode: adv.mode || cfg.mode || 'default',
      };
    } else {
      base.configuration = structuredClone(cfg);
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

  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const system = {
    description: {
      value: typeof spec.description === 'string' ? spec.description : `<p>${name}</p>`,
      chat: '',
    },
    identifier: String(spec.identifier || slug || 'custom'),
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
