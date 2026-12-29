/**
 * dnd5e 5.3.3 玩家角色卡（character）最小骨架构建器。
 * 铁律：只写基础源值（abilities.*.value），严禁手写 mod/save/skills.total/prof/spell.dc 等派生值！
 */
import { isValidId16, randomId16 } from '../id-util.mjs';

export function buildPcSkeleton(spec = {}, refIndex = null) {
  const id = isValidId16(spec._id) ? spec._id : randomId16();
  const name = String(spec.name || '未命名角色');
  const img = refIndex ? refIndex.resolveIcon(spec.img || name, 'character') : (spec.img || 'systems/dnd5e/icons/svg/actors/character.svg');

  const abilities = {};
  for (const k of ['str', 'dex', 'con', 'int', 'wis', 'cha']) {
    const raw = spec.abilities?.[k];
    const value = typeof raw === 'object' && raw !== null ? Number(raw.value ?? 10) : Number(raw ?? 10);
    abilities[k] = {
      value: Number.isFinite(value) ? value : 10,
    };
  }

  return {
    _id: id,
    name,
    type: 'character',
    img,
    system: {
      abilities,
      attributes: {
        hp: {
          value: Number.isFinite(spec.hp) ? Number(spec.hp) : 10,
          max: Number.isFinite(spec.hp) ? Number(spec.hp) : 10,
          temp: 0,
        },
        ac: {
          flat: null,
          calc: 'default',
        },
      },
      details: {
        alignment: String(spec.alignment || ''),
        biography: {
          value: typeof spec.biography === 'string' ? spec.biography : `<p>${name}</p>`,
          public: '',
        },
        xp: { value: Number(spec.xp ?? 0) },
        originalClass: String(spec.originalClass || ''),
      },
      currency: {
        pp: Number(spec.currency?.pp ?? 0),
        gp: Number(spec.currency?.gp ?? 0),
        ep: Number(spec.currency?.ep ?? 0),
        sp: Number(spec.currency?.sp ?? 0),
        cp: Number(spec.currency?.cp ?? 0),
      },
      traits: {
        size: String(spec.size || 'med'),
      },
    },
    items: Array.isArray(spec.items) ? spec.items : [],
    effects: [],
    prototypeToken: {
      name,
      texture: { src: img },
      disposition: 1,
      actorLink: true,
    },
    flags: spec.flags ? structuredClone(spec.flags) : {},
    ownership: { default: 0 },
  };
}
