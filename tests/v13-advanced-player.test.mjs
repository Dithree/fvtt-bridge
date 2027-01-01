import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyTraitKeyToUpdate,
  extractAdvancementChoicesFromItem,
  normalizeTraitKey,
  validateAsiAssignments,
} from '../module/scripts/handlers/pc-advancement.mjs';
import { collectAdvancementGrantedUuids, rebindConsumptionTargets } from '../module/scripts/handlers/pc-assembler.mjs';
import {
  buildMeasuredTemplatePayload,
  diffActorResources,
  extractMidiWorkflowSummary,
  stripHtmlSummary,
  summarizeChatMessage,
} from '../module/scripts/handlers/player-actions.mjs';
import {
  closeLiveReactionDialog,
  getPendingPrompts,
  handlePlayerRespondPrompt,
  registerLiveReactionDialog,
} from '../module/scripts/handlers/player-prompts.mjs';

test('v1.3 midi-qol ReactionDialog intercept: accept callback, decline close, cleanup', async () => {
  let chosenKey = null;
  let closed = false;
  const acceptApp = {
    options: {
      actor: { id: 'act-1', name: 'TestHero' },
      title: 'TestHero',
      content: '受到攻击！',
      timeout: 30,
      activities: [
        { uuid: 'act-shield-uuid', name: '施放护盾术', type: 'utility', item: { name: '护盾术' } },
      ],
      callback: async (_app, btn) => { chosenKey = btn.key; },
    },
    close: async () => { closed = true; },
  };

  const p1 = registerLiveReactionDialog(acceptApp);
  assert.ok(p1);
  assert.equal(p1.source, 'midi-qol-reaction');
  assert.equal(p1.choices.length, 1);
  assert.ok(getPendingPrompts({ actorId: 'act-1' }).some((x) => x.promptId === p1.promptId));

  // 重复注册同一 app 应忽略
  assert.equal(registerLiveReactionDialog(acceptApp), null);

  // 选择「护盾术」触发真实 callback
  const resp = await handlePlayerRespondPrompt({ promptId: p1.promptId, choice: '护盾术' });
  assert.equal(resp.ok, true);
  assert.equal(resp.action, 'responded');
  assert.equal(chosenKey, 'act-shield-uuid');
  assert.equal(closed, false);

  // 测试拒绝关闭
  let closed2 = false;
  const declineApp = {
    options: {
      actor: { id: 'act-2', name: '战士' },
      activities: [{ uuid: 'act-oa-uuid', name: '借机攻击', type: 'attack', item: { name: '长剑' } }],
      callback: async () => { throw new Error('不应触发 callback'); },
    },
    close: async () => { closed2 = true; },
  };
  const p2 = registerLiveReactionDialog(declineApp);
  const resp2 = await handlePlayerRespondPrompt({ promptId: p2.promptId, choice: 'skip' });
  assert.equal(resp2.action, 'declined');
  assert.equal(closed2, true);

  // 测试弹窗外部超时关闭清理
  const expireApp = { options: { actor: { id: 'act-3' }, activities: [] } };
  const p3 = registerLiveReactionDialog(expireApp);
  assert.equal(closeLiveReactionDialog(expireApp), p3.promptId);
  await assert.rejects(() => handlePlayerRespondPrompt({ promptId: p3.promptId, choice: 'skip' }), (err) => err.code === 'PROMPT_EXPIRED');
});

test('v1.3 advancement inspect & ASI validation', () => {
  const okAsi = validateAsiAssignments({ str: 2 }, { points: 2, cap: 2, locked: [] });
  assert.equal(okAsi.valid, true);

  const overPts = validateAsiAssignments({ str: 2, con: 1 }, { points: 2, cap: 2 });
  assert.equal(overPts.valid, false);

  const overCap = validateAsiAssignments({ str: 3 }, { points: 4, cap: 2 });
  assert.equal(overCap.valid, false);

  const lockedErr = validateAsiAssignments({ cha: 1 }, { points: 2, cap: 2, locked: ['cha'] });
  assert.equal(lockedErr.valid, false);

  const mockClass = {
    id: 'cls1',
    name: '战士',
    type: 'class',
    system: {
      advancement: {
        advTrait1: {
          _id: 'advTrait1',
          type: 'Trait',
          level: 1,
          title: '职业技能',
          configuration: { choices: [{ count: 2, pool: ['skills:ath', 'skills:prc', 'skills:ins'] }] },
          value: { chosen: ['skills:ath'] },
        },
        advAsi4: {
          _id: 'advAsi4',
          type: 'AbilityScoreImprovement',
          level: 4,
          title: '属性值提升',
          configuration: { points: 2, cap: 2, locked: [] },
          value: {},
        },
        advChoice3: {
          _id: 'advChoice3',
          type: 'ItemChoice',
          level: 3,
          title: '战斗风格',
          configuration: { choices: { 3: 1 }, pool: [{ uuid: 'Compendium.dnd5e.feats24.Item.1234567890abcdef' }] },
          value: {},
        },
      },
    },
  };

  const lvl1 = extractAdvancementChoicesFromItem(mockClass, 1);
  assert.equal(lvl1.length, 1);
  assert.equal(lvl1[0].type, 'Trait');
  assert.equal(lvl1[0].pending, true);

  const lvl4 = extractAdvancementChoicesFromItem(mockClass, 4);
  assert.equal(lvl4.length, 3);
  assert.equal(lvl4.filter((x) => x.pending).length, 3);
});

test('v1.3 pc-assembler collectAdvancementGrantedUuids does not mutate exclude set and filters by maxLevel', () => {
  const processed = new Set(['u-already']);
  const mockOrigin = {
    type: 'class',
    system: {
      advancement: {
        a1: {
          type: 'ItemGrant',
          level: 1,
          configuration: { items: [{ uuid: 'u-already' }, { uuid: 'u-lv1' }, 'u-lv1'] },
        },
        a2: {
          type: 'ItemGrant',
          level: 3,
          configuration: { items: [{ uuid: 'u-lv3' }] },
        },
        a5: {
          type: 'ItemGrant',
          level: 5,
          configuration: { items: [{ uuid: 'u-lv5' }] },
        },
      },
    },
  };

  const granted = collectAdvancementGrantedUuids(mockOrigin, { maxLevel: 3, exclude: processed });
  assert.deepEqual(granted, ['u-lv1', 'u-lv3']);
  // 关键断言：不得提前把返回的 uuid 写入 processed 导致主循环跳过
  assert.equal(processed.has('u-lv1'), false);
  assert.equal(processed.has('u-lv3'), false);
  assert.equal(processed.size, 1);
});

test('v1.3 normalizeTraitKey and applyTraitKeyToUpdate accumulate languages and strip prefixes', () => {
  assert.deepEqual(normalizeTraitKey('languages:standard:celestial'), { prefix: 'languages', leaf: 'celestial' });
  assert.deepEqual(normalizeTraitKey('tool:art:calligrapher'), { prefix: 'tool', leaf: 'calligrapher' });
  assert.equal(normalizeTraitKey('skills:*'), null);
  assert.equal(normalizeTraitKey('bare'), null);

  const actor = { system: { traits: { languages: { value: ['common'] }, armorProf: { value: [] } } } };
  const update = {};
  assert.equal(applyTraitKeyToUpdate(actor, 'languages:standard:celestial', update), true);
  assert.equal(applyTraitKeyToUpdate(actor, 'languages:standard:elvish', update), true);
  assert.equal(applyTraitKeyToUpdate(actor, 'tool:art:calligrapher', update), true);
  assert.equal(applyTraitKeyToUpdate(actor, 'skills:ins', update), true);
  assert.equal(applyTraitKeyToUpdate(actor, 'saves:wis', update), true);
  assert.equal(applyTraitKeyToUpdate(actor, 'armor:lgt', update), true);
  assert.equal(applyTraitKeyToUpdate(actor, 'armor:med', update), true);
  assert.equal(applyTraitKeyToUpdate(actor, 'languages:*', update), false);

  assert.deepEqual(update['system.traits.languages.value'], ['common', 'celestial', 'elvish']);
  assert.deepEqual(update['system.traits.armorProf.value'], ['lgt', 'med']);
  assert.equal(update['system.tools.calligrapher.value'], 1);
  assert.equal(update['system.skills.ins.value'], 1);
  assert.equal(update['system.abilities.wis.proficient'], 1);
});

test('v1.3 extractAdvancementChoicesFromItem filters ItemChoice using configuration.choices levels', () => {
  const clericClass = {
    id: 'cls-cleric',
    name: '牧师',
    type: 'class',
    system: {
      advancement: {
        divineOrder: {
          _id: 'divineOrder',
          type: 'ItemChoice',
          title: 'Divine Order Choice',
          configuration: { choices: { 1: { count: 1 } }, pool: [{ uuid: 'u-th' }] },
          value: {},
        },
        blessedStrikes: {
          _id: 'blessedStrikes',
          type: 'ItemChoice',
          title: 'Blessed Strikes Choice',
          configuration: { choices: { 7: { count: 1 } }, pool: [{ uuid: 'u-bs' }] },
          value: {},
        },
        epicBoon: {
          _id: 'epicBoon',
          type: 'ItemChoice',
          title: 'Epic Boon',
          configuration: { choices: { 19: { count: 1 } }, pool: [{ uuid: 'u-eb' }] },
          value: {},
        },
      },
    },
  };

  const lv3 = extractAdvancementChoicesFromItem(clericClass, 3);
  assert.deepEqual(lv3.map((x) => x.title), ['Divine Order Choice']);
  assert.equal(lv3[0].level, 1);
  assert.equal(lv3[0].pending, true);

  const lv7 = extractAdvancementChoicesFromItem(clericClass, 7);
  assert.deepEqual(lv7.map((x) => x.title), ['Divine Order Choice', 'Blessed Strikes Choice']);
});

test('v1.3 rebindConsumptionTargets rebinds compendium UUIDs to local item IDs', () => {
  const items = [
    {
      id: 'QYWCiZ3Awvw6LWNf',
      name: '引导神力',
      _stats: { compendiumSource: 'Compendium.dnd-players-handbook.classes.Item.phbclcChannelDiv' },
      system: { identifier: 'channel-divinity', uses: { max: '2', spent: 0 } },
    },
    {
      id: 'rad-id',
      name: '黎明曙光',
      system: {
        identifier: 'radiance-of-the-dawn',
        activities: {
          dnd5eactivity000: {
            _id: 'dnd5eactivity000',
            consumption: {
              targets: [
                { type: 'itemUses', value: '1', target: 'Compendium.dnd-players-handbook.classes.Item.phbclcChannelDiv' },
              ],
            },
          },
        },
      },
    },
    {
      id: 'already-bound',
      name: '已绑定特性',
      system: {
        activities: {
          act1: {
            _id: 'act1',
            consumption: { targets: [{ type: 'itemUses', value: '1', target: 'QYWCiZ3Awvw6LWNf' }] },
          },
        },
      },
    },
  ];

  const res = rebindConsumptionTargets(items);
  assert.equal(res.rebound.length, 1);
  assert.equal(res.rebound[0].itemName, '黎明曙光');
  assert.equal(res.rebound[0].to, 'QYWCiZ3Awvw6LWNf');
  assert.equal(res.updates.length, 1);
  assert.equal(res.updates[0]['system.activities.dnd5eactivity000.consumption.targets'][0].target, 'QYWCiZ3Awvw6LWNf');
});

test('v1.3 diffActorResources and stripHtmlSummary capture changes cleanly', () => {
  const before = {
    hp: { value: 24, max: 24, temp: 0 },
    slots: { spell1: { value: 4, max: 4 }, spell2: { value: 2, max: 2 } },
    itemUses: { cd: { name: '引导神力', spent: 0, max: 2, remaining: 2 } },
  };
  const after = {
    hp: { value: 20, max: 24, temp: 0 },
    slots: { spell1: { value: 3, max: 4 }, spell2: { value: 2, max: 2 } },
    itemUses: { cd: { name: '引导神力', spent: 1, max: 2, remaining: 1 } },
  };
  const diff = diffActorResources(before, after);
  assert.equal(diff.changed, true);
  assert.equal(diff.hp.delta, -4);
  assert.equal(diff.slots.spell1.delta, -1);
  assert.equal(diff.slots.spell2, undefined);
  assert.equal(diff.itemUses.cd.remainingAfter, 1);

  assert.equal(stripHtmlSummary('<p>造成 <strong>2d10</strong>&nbsp;光耀伤害。</p>', 10), '造成 2d10 光耀…');
});

test('v1.3 extractMidiWorkflowSummary and summarizeChatMessage respect whisper privacy', () => {
  const wf = {
    id: 'wf-1',
    itemCardUuid: 'ChatMessage.abc',
    attackRoll: { total: 23 },
    attackTotal: 23,
    isCritical: false,
    isFumble: false,
    targets: new Set([
      { id: 't1', name: '赤魔狼', actor: { system: { attributes: { ac: { value: 14 } } } } },
      { id: 't2', name: '幽影', actor: { system: { attributes: { ac: { value: 25 } } } } },
    ]),
    hitTargets: new Set([{ id: 't1', name: '赤魔狼', actor: { system: { attributes: { ac: { value: 14 } } } } }]),
    saves: new Set([{ id: 't1', name: '赤魔狼' }, { id: 't2', name: '幽影' }]),
    failedSaves: new Set([{ id: 't1', name: '赤魔狼' }]),
    damageTotal: 19,
    damageDetail: [{ damage: 14, type: 'piercing' }, { damage: 5, type: 'necrotic' }],
    templateUuid: 'MeasuredTemplate.xyz',
    aborted: false,
  };
  const sum = extractMidiWorkflowSummary(wf);
  assert.equal(sum.attackTotal, 23);
  assert.equal(sum.hitTargets[0].ac, 14);
  assert.deepEqual(sum.missedTargets.map((x) => x.name), ['幽影']);
  assert.deepEqual(sum.failedSaves.map((x) => x.name), ['赤魔狼']);
  assert.deepEqual(sum.savedTargets.map((x) => x.name), ['幽影']);
  assert.equal(sum.damageTotal, 19);
  assert.equal(sum.damageDetail.length, 2);

  const secretMsg = { id: 'm1', whisper: ['gm-id'], content: '隐藏剧透' };
  assert.equal(summarizeChatMessage(secretMsg, { viewerUserId: 'pc-id', isGM: false }), null);
  assert.equal(summarizeChatMessage(secretMsg, { viewerUserId: 'pc-id', isGM: true }).isWhisper, true);

  const midiMsg = {
    id: 'm2',
    speaker: { alias: '茉莉Molly' },
    rolls: [{ formula: '2d20kh + 6', total: 23 }],
    flags: { 'midi-qol': { type: 4, attackTotal: 23, isHit: true, damageTotal: 19, hitTargetUuids: ['u1'] } },
    content: '<p>匕首攻击命中</p>',
  };
  const row = summarizeChatMessage(midiMsg, { viewerUserId: 'pc-id', isGM: false });
  assert.equal(row.alias, '茉莉Molly');
  assert.equal(row.midi.damageTotal, 19);
  assert.equal(row.midi.hitCount, 1);
});

test('v1.3 buildMeasuredTemplatePayload omits undefined keys and maps cube to rect', () => {
  const cone = buildMeasuredTemplatePayload({
    tplCfg: { type: 'cone', size: 15 },
    originX: 550,
    originY: 650,
    direction: -30,
    fillColor: { css: '#00e5ff' },
    userId: 'u1',
  });
  assert.equal(cone.t, 'cone');
  assert.equal(cone.angle, 53.13);
  assert.equal(cone.direction, 330);
  assert.equal(cone.fillColor, '#00e5ff');
  assert.equal('width' in cone, false);

  const cube = buildMeasuredTemplatePayload({
    tplCfg: { type: 'cube', size: 20 },
    originX: 700,
    originY: 600,
    fillColor: '#ffaa00',
  });
  assert.equal(cube.t, 'rect');
  assert.equal(cube.direction, 45);
  assert.equal(cube.distance, Math.round(20 * Math.SQRT2 * 100) / 100);
  assert.equal('angle' in cube, false);
});
