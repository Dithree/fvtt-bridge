import test from 'node:test';
import assert from 'node:assert/strict';

import {
  dmgMobAttackersNeeded,
  estimateDiceAverage,
  doubleDiceFormula,
  resolveVanillaAction,
  resolveMobAttack,
} from '../module/scripts/handlers/vanilla-resolver.mjs';
import { handlePlayerBatchAct } from '../module/scripts/handlers/batch-combat.mjs';
import { planHordeTurn, planHordeDeterministic } from '../bot-sdk/tactical-subagent.mjs';

test('DMG 集群攻击查表与公式辅助函数', () => {
  assert.equal(dmgMobAttackersNeeded(5), 1);
  assert.equal(dmgMobAttackersNeeded(11), 2);
  assert.equal(dmgMobAttackersNeeded(14), 3);
  assert.equal(dmgMobAttackersNeeded(16), 4);
  assert.equal(dmgMobAttackersNeeded(18), 5);
  assert.equal(dmgMobAttackersNeeded(19), 10);
  assert.equal(dmgMobAttackersNeeded(20), 20);

  assert.equal(estimateDiceAverage('1d6+2'), 5.5);
  assert.equal(estimateDiceAverage('2d8+3'), 12);
  assert.equal(doubleDiceFormula('1d6+2'), '2d6+2');
  assert.equal(doubleDiceFormula('2d8+1d4+3'), '4d8+2d4+3');
});

test('vanilla-resolver：非 GM 玩家命中目标时发提醒且不越权改写敌方 HP', async () => {
  let chatPosted = null;
  let hpMutated = false;
  const targetActor = {
    id: 'enemy1',
    name: '地精斥候',
    system: { attributes: { ac: { value: 15 }, hp: { value: 12 } } },
    async applyDamage() { hpMutated = true; },
  };
  const actor = {
    id: 'pc1',
    name: '测试战士',
    system: { attributes: { prof: 2 }, abilities: { str: { mod: 3 } } },
  };
  const item = { id: 'w1', name: '长剑', type: 'weapon', system: { damage: { base: { number: 1, denomination: 8, types: new Set(['slashing']) } } } };
  const activity = { type: 'attack', attack: { type: { value: 'melee' } } };

  const res = await resolveVanillaAction({
    actor,
    item,
    activity,
    targetTokens: [{ id: 'tok1', name: '地精斥候', actor: targetActor }],
    isGm: false,
    rollFactory: async (formula) => {
      if (formula.includes('d20')) return { formula, total: 18, d20Natural: 13 };
      return { formula, total: 9, d20Natural: null };
    },
    chatCreator: async (payload) => { chatPosted = payload; },
  });

  assert.equal(res.engine, 'vanilla-resolver');
  assert.equal(res.hitTargets.length, 1);
  assert.equal(res.damageTotal, 9);
  assert.equal(res.gmActionRequired, true);
  assert.equal(hpMutated, false);
  assert.ok(chatPosted?.content?.includes('请 GM 协助结算'));
});

test('vanilla-resolver：GM 身份暴击时自动翻倍骰子并扣血', async () => {
  let appliedVal = 0;
  let seenDmgFormula = '';
  const targetActor = {
    id: 'enemy2',
    name: '兽人',
    system: { attributes: { ac: { value: 13 }, hp: { value: 20 } } },
    async applyDamage(v) { appliedVal = v; },
  };
  const actor = {
    id: 'gm1',
    name: '玩家圣武士',
    system: { attributes: { prof: 2 }, abilities: { str: { mod: 3 } } },
  };
  const item = { id: 'w2', name: '战锤', type: 'weapon', system: { damage: { base: { number: 1, denomination: 8, types: new Set(['bludgeoning']) } } } };
  const activity = { type: 'attack', attack: { type: { value: 'melee' } } };

  const res = await resolveVanillaAction({
    actor,
    item,
    activity,
    targetTokens: [{ id: 'tok2', name: '兽人', actor: targetActor }],
    isGm: true,
    rollFactory: async (formula) => {
      if (formula.includes('d20')) return { formula, total: 25, d20Natural: 20 };
      seenDmgFormula = formula;
      return { formula, total: 14, d20Natural: null };
    },
    chatCreator: async () => {},
  });

  assert.equal(res.isCritical, true);
  assert.ok(seenDmgFormula.startsWith('2d8'));
  assert.equal(appliedVal, 14);
  assert.equal(res.gmActionRequired, false);
});

test('resolveMobAttack：10 个地精（+4, 1d6+2）围攻 AC 15 目标应命中 5 次共 25 伤害', () => {
  const res = resolveMobAttack({
    attackers: Array.from({ length: 10 }, (_, i) => `goblin_${i}`),
    targetName: '圣武士',
    targetAc: 15,
    attackBonus: 4,
    damageFormula: '1d6+2',
    damageType: '穿刺',
    actionName: '短弓',
  });
  // AC 15 - (+4) = 11 -> DMG 表每 2 人命中 1 次 -> 10 / 2 = 5 命中；floor(5.5) = 5 -> 25 伤害
  assert.equal(res.d20Needed, 11);
  assert.equal(res.attackersPerHit, 2);
  assert.equal(res.hits, 5);
  assert.equal(res.totalDamage, 25);
});

test('handlePlayerBatchAct：开启 mobRule 时自动把 10 个地精攻击聚合成 1 次集群结算', async () => {
  let useCalls = 0;
  let chatCount = 0;
  const actions = Array.from({ length: 10 }, (_, i) => ({
    type: 'use_action',
    actorId: `g${i}`,
    actorName: `地精${i + 1}`,
    itemName: '短弓',
    targetIds: ['pc_tank'],
    targetName: '重甲战士',
    targetAc: 16,
    attackBonus: 4,
    damageFormula: '1d6+2',
    damageType: '穿刺',
  }));

  const res = await handlePlayerBatchAct(
    { actions, mobRule: true, postSummaryChat: true },
    {
      useAction: async () => { useCalls += 1; return { damageTotal: 5 }; },
      chatCreator: async () => { chatCount += 1; },
    },
  );

  assert.equal(useCalls, 0, '同武器同目标 10 人应合并为 mob_attack，不再逐个调 useAction');
  assert.equal(res.totalActions, 1);
  assert.equal(res.succeeded, 1);
  assert.equal(res.totalDamageDealt, 25);
  assert.equal(chatCount, 1);
  assert.ok(res.compactReport.includes('DMG 集群结算'));
});

test('tactical-subagent：支持离线回退与 Mock 轻模型 LLM 模式', async () => {
  const units = [
    { id: 'g1', name: '地精1', hp: 7, x: 0, y: 0, primaryAction: { itemName: '弯刀', attackBonus: 4, damageFormula: '1d6+2' } },
    { id: 'g2', name: '地精2', hp: 7, x: 5, y: 0, primaryAction: { itemName: '弯刀', attackBonus: 4, damageFormula: '1d6+2' } },
  ];
  const enemies = [
    { id: 'pc1', name: '满血战士', hp: 40, maxHp: 40, ac: 18, x: 10, y: 0 },
    { id: 'pc2', name: '残血法师', hp: 6, maxHp: 24, ac: 12, x: 20, y: 0 },
  ];

  // 1. 离线回退：优先集火残血法师
  const offline = planHordeDeterministic({ controlledUnits: units, enemies, mobRule: true });
  assert.equal(offline.engine, 'deterministic');
  assert.equal(offline.actions.length, 2);
  assert.equal(offline.actions[0].targetIds[0], 'pc2');

  // 2. Mock 轻模型 LLM
  const llm = await planHordeTurn({
    controlledUnits: units,
    enemies,
    mobRule: false,
    llmConfig: { apiBase: 'https://mock.local/v1', apiKey: 'sk-test', model: 'flash-mini' },
    fetchImpl: async () => ({
      ok: true,
      async json() {
        return {
          choices: [{
            message: {
              content: JSON.stringify({
                rationale: '两只地精夹击残血法师',
                actions: [
                  { type: 'use_action', actorId: 'g1', actorName: '地精1', itemName: '弯刀', targetIds: ['pc2'] },
                  { type: 'use_action', actorId: 'g2', actorName: '地精2', itemName: '弯刀', targetIds: ['pc2'] },
                ],
              }),
            },
          }],
        };
      },
    }),
  });
  assert.equal(llm.engine, 'llm-subagent');
  assert.equal(llm.actions.length, 2);
  assert.equal(llm.rationale, '两只地精夹击残血法师');
});
