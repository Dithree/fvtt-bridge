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

test('factory: automationTemplate (overtime, aura_scaling_macro, damage_reduction_hook, condition_on_fail, attack_bonus_buff)', () => {
  assert.equal(AUTOMATION_TEMPLATES.length, 5);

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

  assert.ok(AUTOMATION_TEMPLATES.includes('attack_bonus_buff'));
  const buff = factory.buildDocument({
    kind: 'feat',
    spec: {
      name: '精准蓄力',
      activationType: 'bonus',
      automationTemplate: {
        type: 'attack_bonus_buff',
        attackTypes: ['rwak'],
        attackBonus: '1@scale.monk.martial-arts',
        damageBonus: '1@scale.monk.martial-arts',
        rounds: 1,
        specialDuration: ['1Attack', 'turnEnd'],
      },
    },
  });
  assert.equal(buff.ok, true, JSON.stringify(buff.validation.errors));
  assert.equal(buff.document.effects.length, 1);
  const ef = buff.document.effects[0];
  assert.equal(ef.transfer, false);
  assert.equal(ef.flags.dae.selfTarget, true);
  assert.deepEqual(ef.flags.dae.specialDuration, ['1Attack', 'turnEnd']);
  assert.equal(ef.changes.length, 2);
  assert.deepEqual(ef.changes[0], {
    key: 'system.bonuses.rwak.attack',
    mode: 2,
    value: '+1@scale.monk.martial-arts',
    priority: 20,
  });
  assert.deepEqual(ef.changes[1], {
    key: 'system.bonuses.rwak.damage',
    mode: 2,
    value: '+1@scale.monk.martial-arts',
    priority: 20,
  });
  const buffAct = Object.values(buff.document.system.activities)[0];
  assert.equal(buffAct.effects.length, 1);
  assert.equal(buffAct.effects[0]._id, ef._id);
});

test('factory: buildItem & buildMonster preserve object-map activities and equipment subtype', () => {
  const eq = factory.buildDocument({
    kind: 'equipment',
    spec: {
      name: '测试护腕',
      type: 'wondrous',
      rarity: 'uncommon',
      attunement: 'required',
      activities: {
        customAct0000001: {
          _id: 'customAct0000001',
          type: 'utility',
          name: '轻身',
          activation: { type: 'bonus' },
          consumption: { targets: [{ type: 'itemUses', value: '1' }] },
          roll: { formula: '1d6', name: '恢复' },
          macroData: { name: 'Inline', command: 'console.log(1);' },
          flags: { custom: { ok: true } },
        },
      },
      uses: { max: '1', recovery: [{ period: 'dawn', type: 'recoverAll' }] },
    },
  });
  assert.equal(eq.ok, true, JSON.stringify(eq.validation.errors));
  assert.equal(eq.document.system.type.value, 'wondrous');
  const act = eq.document.system.activities.customAct0000001;
  assert.ok(act, '应保留对象映射格式传入的 activity');
  assert.equal(act._id, 'customAct0000001');
  assert.equal(act.activation.type, 'bonus');
  assert.equal(act.consumption.targets[0].target, '');
  assert.deepEqual(act.consumption.targets[0].scaling, {});
  assert.equal(act.roll.formula, '1d6');
  assert.equal(act.macroData.command, 'console.log(1);');
  assert.deepEqual(act.flags, { custom: { ok: true } });
  assert.equal(eq.document.flags['midi-qol']?.onUseMacroName, '[postActiveEffects]ActivityMacro');

  const mon = factory.buildDocument({
    kind: 'monster',
    spec: {
      name: '映射测试兽',
      actions: [
        {
          name: '蓄力一击',
          type: 'feat',
          activities: {
            monAct0000000001: {
              type: 'utility',
              name: '咆哮',
              activation: { type: 'action' },
            },
          },
        },
      ],
    },
  });
  assert.equal(mon.ok, true, JSON.stringify(mon.validation.errors));
  assert.ok(mon.document.items[0].system.activities.monAct0000000001);
});

test('factory: lookupReference returns matched bundled manual section snippet', () => {
  const ot = factory.lookupReference({ query: 'OverTime', category: 'automation', limit: 3 });
  assert.equal(ot.ok, true);
  const manualHit = ot.results.find((r) => r.pack === 'dnd5e-manual');
  if (manualHit) {
    assert.ok(manualHit.snippet.toLowerCase().includes('overtime'), `snippet 应包含命中词 OverTime，实际: ${manualHit.snippet.slice(0, 120)}`);
    assert.ok(!manualHit.snippet.startsWith('# dnd5e / Midi-QOL / DAE 自动化配方速查'), '不应总是从文件开头第 1 行截断');
  }

  const acts = factory.lookupReference({ query: 'activities', category: 'official_yaml', limit: 10, maxSnippetChars: 1200 });
  assert.equal(acts.ok, true);
  const schemaHit = acts.results.find((r) => r.relPath.startsWith('dnd5e-533-schemas.md#') && Number(r.relPath.split('#')[1]) > 2);
  if (schemaHit) {
    assert.ok(schemaHit.snippet.toLowerCase().includes('activities'), '命中章节 snippet 应包含 activities');
    assert.ok(!schemaHit.snippet.startsWith('# dnd5e 5.3.3 / Foundry v13.351 数据结构与构建速查'), '不应总是返回文件头');
    assert.ok(schemaHit.snippet.length <= 1205);
  }
});

test('factory: lookupReference matches v1.7.1 advanced automation recipes', () => {
  const cases = [
    { query: 'DialogV2', category: 'automation', expect: 'dialogv2' },
    { query: '免专注', category: 'automation', expect: 'concentration' },
    { query: '双法术', category: 'automation', expect: 'spellslot: false' },
    { query: 'languages:standard', category: 'automation', expect: 'languages:standard:*' },
  ];
  for (const c of cases) {
    const res = factory.lookupReference({ query: c.query, category: c.category, limit: 5, maxSnippetChars: 2400 });
    assert.equal(res.ok, true);
    const hit = res.results.find((r) => r.pack === 'dnd5e-manual' && r.snippet.toLowerCase().includes(c.expect));
    assert.ok(hit, `lookupReference(${c.query}) 应命中包含 ${c.expect} 的手册章节`);
  }
});
