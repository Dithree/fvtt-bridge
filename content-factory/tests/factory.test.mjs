import assert from 'node:assert/strict';
import test from 'node:test';
import { AUTOMATION_TEMPLATES, createContentFactory, formatActorSummaryMarkdown, isValidId16 } from '../index.mjs';

const factory = createContentFactory();

test('factory: build monster (npc) passes validation with inline ActivityMacro', () => {
  const res = factory.buildDocument({
    kind: 'monster',
    spec: {
      name: '风暴亡魂',
      cr: 5,
      ac: 15,
      hp: 90,
      creatureType: 'undead',
      abilities: { str: 16, dex: 14, con: 14, int: 8, wis: 12, cha: 10 },
      actions: [
        {
          name: '雷霆爪击',
          type: 'weapon',
          activities: [
            {
              type: 'attack',
              attackType: 'melee',
              damageParts: [{ formula: '2d8 + 3', type: 'lightning' }],
              macroCommand: 'if (workflow.hitTargets.size > 0) console.log("hit");',
            },
          ],
        },
        {
          name: '雷鸣吐息',
          type: 'feat',
          activities: [
            {
              type: 'save',
              saveAbility: 'con',
              dcCalculation: 'spellcasting',
              damageParts: [{ formula: '4d6', type: 'thunder' }],
            },
          ],
        },
      ],
    },
  });
  assert.equal(res.ok, true, JSON.stringify(res.validation.errors));
  assert.equal(res.document.type, 'npc');
  assert.ok(isValidId16(res.document._id));
  assert.equal(res.document.items.length, 2);
  assert.equal(res.document.items[0].flags['midi-qol']?.onUseMacroName, '[postActiveEffects]ActivityMacro');
});

test('factory: build regular spell, weapon, equipment, feat', () => {
  const spell = factory.buildDocument({
    kind: 'spell',
    spec: {
      name: '炽焰射线',
      level: 1,
      school: 'evo',
      activities: [{ type: 'attack', damageParts: [{ formula: '2d6', type: 'fire' }] }],
    },
  });
  assert.equal(spell.ok, true, JSON.stringify(spell.validation.errors));

  const weapon = factory.buildDocument({
    kind: 'weapon',
    spec: { name: '寒霜长剑', rarity: 'uncommon', magicalBonus: 1 },
  });
  assert.equal(weapon.ok, true, JSON.stringify(weapon.validation.errors));
  assert.equal(weapon.validation.warnings.length, 0, JSON.stringify(weapon.validation.warnings));

  const equip = factory.buildDocument({
    kind: 'equipment',
    spec: { name: '守护护符', rarity: 'rare' },
  });
  assert.equal(equip.ok, true, JSON.stringify(equip.validation.errors));
  assert.equal(equip.validation.warnings.length, 0, JSON.stringify(equip.validation.warnings));

  const feat = factory.buildDocument({
    kind: 'feat',
    spec: { name: '铁血坚毅', description: '<p>获得生命值上限提升。</p>' },
  });
  assert.equal(feat.ok, true, JSON.stringify(feat.validation.errors));
});

test('factory: build aura spell enforces all 4+1 rules and passes strict validation', () => {
  const res = factory.buildDocument({
    kind: 'spell',
    spec: {
      name: '冻寒之雾',
      level: 3,
      school: 'con',
      aura: true,
      auraRadiusFt: 20,
      concentration: true,
      description: '<p>在你周围形成半径 20 尺的寒雾光环。</p>',
    },
  });
  assert.equal(res.ok, true, JSON.stringify(res.validation.errors));
  assert.equal(res.document.system.target.template.type, 'emanationNoTemplate');
  assert.equal(res.document.effects.length, 1);
  assert.equal(res.document.effects[0].transfer, false);
  assert.equal(res.document.effects[0].flags.dae.selfTarget, true);
  const firstAct = Object.values(res.document.system.activities)[0];
  assert.ok(firstAct.effects.length > 0);
  assert.ok(!String(firstAct.effects[0]._id).includes('@item'));
});

test('factory: shorthand monster weapon attack, equipment heal+consumeItemUses, and aura.overTime', () => {
  const boss = factory.buildDocument({
    kind: 'monster',
    spec: {
      name: 'ZZZ_Test_烬光守卫',
      type: 'construct',
      cr: 3,
      ac: 16,
      hp: 68,
      items: [
        { name: '炽光重锤', type: 'weapon', weaponType: 'melee', attackBonus: 5, reach: 5, damage: '1d8 + 3', damageType: 'bludgeoning', bonusDamage: '1d6', bonusDamageType: 'radiant' },
        { name: '光耀吐息', type: 'feat', activities: [{ type: 'save', save: { ability: ['dex'], dc: 13 }, damage: '3d6', damageType: 'radiant', onSave: 'half', range: 15 }] },
      ],
    },
  });
  assert.equal(boss.ok, true, JSON.stringify(boss.validation.errors));
  assert.equal(boss.document.system.details.type.value, 'construct');
  const wpAct = Object.values(boss.document.items[0].system.activities)[0];
  assert.equal(wpAct.type, 'attack');
  assert.equal(wpAct.damage.parts.length, 2);
  const brAct = Object.values(boss.document.items[1].system.activities)[0];
  assert.equal(brAct.save.dc.formula, '13');
  assert.equal(brAct.damage.parts[0].custom.formula, '3d6');

  const auraSpell = factory.buildDocument({
    kind: 'spell',
    spec: {
      name: 'ZZZ_Test_炽耀圣环',
      isAura: true,
      aura: { radius: 15, overTime: { timing: 'start', ability: 'wis', dc: 13, damage: '1d8', damageType: 'radiant' } },
      level: 2,
    },
  });
  assert.equal(auraSpell.ok, true, JSON.stringify(auraSpell.validation.errors));
  assert.equal(auraSpell.document.system.target.template.size, '15');
  assert.equal(auraSpell.document.effects[0].flags.auraeffects.distanceFormula, '15');
  assert.equal(auraSpell.document.effects[0].changes[0].key, 'flags.midi-qol.OverTime');

  const relic = factory.buildDocument({
    kind: 'equipment',
    spec: {
      name: 'ZZZ_Test_晨曦圣印',
      uses: { max: 3, recovery: [{ formula: '1d3', period: 'lr' }] },
      activities: [{ type: 'heal', heal: '2d4 + 2', consumeItemUses: 1, range: 30 }],
    },
  });
  assert.equal(relic.ok, true, JSON.stringify(relic.validation.errors));
  const hAct = Object.values(relic.document.system.activities)[0];
  assert.equal(hAct.healing.custom.formula, '2d4 + 2');
  assert.equal(hAct.consumption.targets[0].value, '1');
  assert.equal(hAct.range.value, '30');
});

test('factory: build subclass with ItemGrant + ScaleValue and race', () => {
  const sub = factory.buildDocument({
    kind: 'subclass',
    spec: {
      name: '星界骑士',
      classIdentifier: 'fighter',
      advancement: [
        {
          type: 'ItemGrant',
          level: 3,
          items: ['Compendium.world.custom-pack.Item.AbCdEf1234567890'],
        },
        {
          type: 'ScaleValue',
          level: 3,
          identifier: 'star-die',
          scaleType: 'dice',
          scale: { 3: { number: 1, faces: 6 }, 10: { number: 1, faces: 8 } },
        },
      ],
    },
  });
  assert.equal(sub.ok, true, JSON.stringify(sub.validation.errors));
  assert.equal(Object.keys(sub.document.system.advancement).length, 2);

  const race = factory.buildDocument({ kind: 'race', spec: { name: '星裔' } });
  assert.equal(race.ok, true, JSON.stringify(race.validation.errors));
});

test('factory: build PC skeleton has NO forged derived values', () => {
  const pc = factory.buildDocument({
    kind: 'pc',
    spec: { name: '凯尔·铁誓', abilities: { str: 16, dex: 12, con: 14, int: 14, wis: 10, cha: 8 } },
  });
  assert.equal(pc.ok, true, JSON.stringify(pc.validation.errors));
  assert.equal(pc.document.type, 'character');
  assert.equal(pc.document.system.abilities.str.mod, undefined);
  assert.equal(pc.document.system.abilities.str.save, undefined);
  assert.equal(pc.document.system.attributes.prof, undefined);
});

test('factory: lookupReference & resolveIcon work with local toolkit or degrade cleanly', () => {
  const icon = factory.resolveIcon('Light', 'spell');
  assert.equal(typeof icon, 'string');
  assert.ok(icon.length > 0);

  const ref = factory.lookupReference({ query: 'fireball', category: 'all', limit: 5 });
  assert.equal(ref.ok, true);
  if (factory.refIndex.available) {
    assert.ok(factory.refIndex.iconCount > 1000, '应解析出超过 1000 条官方图标');
    assert.ok(ref.results.length > 0, '本地工具包存在时应能检索到参考资料');
  }
});

test('factory: formatActorSummaryMarkdown produces readable Chinese card', () => {
  const md = formatActorSummaryMarkdown({
    name: 'TestHero',
    type: 'character',
    level: 5,
    hp: { value: 29, max: 38 },
    ac: 14,
    abilities: { str: { value: 8, mod: -1, save: -1 }, wis: { value: 17, mod: 3, save: 6 } },
    slots: { 1: { value: 3, max: 4 } },
    actions: [{ name: '圣火术', type: '法术' }],
  });
  assert.ok(md.includes('TestHero'));
  assert.ok(md.includes('29/38'));
  assert.ok(md.includes('1环 3/4'));
});

test('factory: automationTemplate (overtime, aura_scaling_macro, damage_reduction_hook, condition_on_fail)', () => {
  assert.equal(AUTOMATION_TEMPLATES.length, 4);

  const ot = factory.buildDocument({
    kind: 'spell',
    spec: {
      name: '灼烧之毒',
      automationTemplate: { type: 'overtime', damageRoll: '2d6', damageType: 'acid', saveAbility: 'con' },
    },
  });
  assert.equal(ot.ok, true, JSON.stringify(ot.validation.errors));
  assert.equal(ot.document.effects[0].changes[0].key, 'flags.midi-qol.OverTime');

  const auraMacro = factory.buildDocument({
    kind: 'spell',
    spec: {
      name: '升环寒雾',
      level: 3,
      aura: true,
      auraRadiusFt: 20,
      automationTemplate: { type: 'aura_scaling_macro', stepFt: 10 },
    },
  });
  assert.equal(auraMacro.ok, true, JSON.stringify(auraMacro.validation.errors));
  assert.equal(auraMacro.document.flags['midi-qol']?.onUseMacroName, '[postActiveEffects]ActivityMacro');

  const dr = factory.buildDocument({
    kind: 'equipment',
    spec: {
      name: '温暖戒指',
      automationTemplate: { type: 'damage_reduction_hook', damageType: 'cold', reduceFormula: '2d8' },
    },
  });
  assert.equal(dr.ok, true, JSON.stringify(dr.validation.errors));
  assert.ok(Object.values(dr.document.system.activities)[0].macroData.command.includes('Hooks.off'));

  const cond = factory.buildDocument({
    kind: 'spell',
    spec: {
      name: '绊摔波动',
      automationTemplate: { type: 'condition_on_fail', statuses: ['prone'] },
    },
  });
  assert.equal(cond.ok, true, JSON.stringify(cond.validation.errors));
  assert.deepEqual(cond.document.effects[0].statuses, ['prone']);
});
