/**
 * batch-combat.mjs — 多生物/怪群单次批处理战斗执行器（player.batch_act）。
 *
 * 将多个单位的移动、攻击/施法、掷骰、台词、结束回合打包为 1 次 RPC，大幅降低工具往返与 Token 消耗。
 * 支持：
 * - 普通逐动作批处理（move / use_action / roll / say / end_turn / mob_attack）
 * - mobRule=true 时自动将同武器/同目标的多次 use_action 合并为 DMG 集群攻击结算（resolveMobAttack），
 *   并在 Foundry 聊天栏发出 1 条汇总卡片（若当前为 GM 且允许扣血则自动应用总伤害）。
 */

import {
  handlePlayerMoveToken,
  handlePlayerUseAction,
  handlePlayerRoll,
  handlePlayerSay,
  handlePlayerEndTurn,
} from './player-actions.mjs';
import { resolveMobAttack, extractActivityCombatProfile } from './vanilla-resolver.mjs';

function resolveTargetTokenInfo(targetId) {
  const scene = globalThis.canvas?.scene || globalThis.game?.scenes?.active || null;
  const tokens = Array.from(scene?.tokens?.values?.() ?? []);
  const tok = tokens.find((t) => t.id === targetId || t.actorId === targetId || t.name === targetId) || null;
  const actor = tok?.actor || globalThis.game?.actors?.get?.(targetId) || null;
  const ac = Number(actor?.system?.attributes?.ac?.value ?? 10);
  return {
    token: tok,
    actor,
    name: tok?.name || actor?.name || String(targetId || '目标'),
    ac,
  };
}

function resolveAttackerActionProfile(step) {
  const actor = step.actorId ? globalThis.game?.actors?.get?.(step.actorId) : null;
  const item = actor?.items?.find?.((it) => (
    (step.itemId && it.id === step.itemId)
    || (step.itemName && it.name === step.itemName)
  )) || null;
  const acts = item?.system?.activities ? Array.from(item.system.activities.values?.() ?? []) : [];
  const activity = step.activityId ? acts.find((a) => (a._id || a.id) === step.activityId) : acts[0];
  const prof = actor && item && activity ? extractActivityCombatProfile(actor, item, activity) : null;
  return {
    actionName: step.actionName || item?.name || step.itemName || '攻击',
    attackBonus: Number.isFinite(Number(step.attackBonus)) ? Number(step.attackBonus) : Number(prof?.attackBonus ?? 4),
    damageFormula: step.damageFormula || prof?.damageFormula || '1d6+2',
    damageType: step.damageType || prof?.damageType || '穿刺',
  };
}

async function applyMobDamageIfGm(targetInfo, totalDamage, summaryText, { applyDamage = true, postChat = true, chatCreator = null } = {}) {
  const isGm = Boolean(globalThis.game?.user?.isGM);
  let applied = false;
  if (isGm && applyDamage && totalDamage > 0 && targetInfo.actor) {
    if (typeof targetInfo.actor.applyDamage === 'function') {
      await targetInfo.actor.applyDamage(totalDamage);
      applied = true;
    } else if (typeof targetInfo.actor.update === 'function' && Number.isFinite(Number(targetInfo.actor.system?.attributes?.hp?.value))) {
      const curHp = Number(targetInfo.actor.system.attributes.hp.value);
      await targetInfo.actor.update({ 'system.attributes.hp.value': Math.max(0, curHp - totalDamage) });
      applied = true;
    }
  }
  if (postChat) {
    const createMsg = chatCreator || globalThis.ChatMessage?.create?.bind(globalThis.ChatMessage);
    if (typeof createMsg === 'function') {
      try {
        const suffix = !applied && totalDamage > 0 ? '<br/>⚠️ 请 GM 协助扣除集群伤害。' : '';
        await createMsg({ content: summaryText + suffix });
      } catch { /* ignore */ }
    }
  }
  return { applied, gmActionRequired: !applied && totalDamage > 0 };
}

/**
 * 执行批量战斗动作。
 * @param {object} params
 * @param {Array<object>} params.actions
 * @param {boolean} [params.mobRule=false] 开启 DMG 集群攻击合并（同武器+同目标自动聚合）
 * @param {boolean} [params.stopOnError=false]
 * @param {boolean} [params.postSummaryChat=true]
 * @param {object} [deps] 仅用于单元测试注入 mock handler
 */
export async function handlePlayerBatchAct(params = {}, deps = {}) {
  const rawActions = Array.isArray(params.actions) ? params.actions : [];
  if (rawActions.length === 0) {
    const err = new Error('batch_act 需要提供非空的 actions 数组');
    err.code = 'INVALID_BATCH_ACTIONS';
    throw err;
  }

  const mobRule = Boolean(params.mobRule);
  const stopOnError = Boolean(params.stopOnError);
  const postSummaryChat = params.postSummaryChat !== false;
  const applyDamage = params.applyDamage !== false;

  const execMove = deps.move || handlePlayerMoveToken;
  const execUse = deps.useAction || handlePlayerUseAction;
  const execRoll = deps.roll || handlePlayerRoll;
  const execSay = deps.say || handlePlayerSay;
  const execEndTurn = deps.endTurn || handlePlayerEndTurn;
  const chatCreator = deps.chatCreator || null;

  // 若开启 mobRule，先把同目标+同武器且 >=2 人的 use_action 聚合成 mob_attack
  const plannedSteps = [];
  if (mobRule) {
    const attackBuckets = new Map();
    const bucketOrder = [];
    for (let i = 0; i < rawActions.length; i++) {
      const a = rawActions[i];
      if (a?.type === 'use_action' && Array.isArray(a.targetIds) && a.targetIds.length === 1 && !a.noMobGroup) {
        const key = `${a.targetIds[0]}::${a.itemName || a.itemId || 'attack'}::${Boolean(a.advantage)}::${Boolean(a.disadvantage)}`;
        if (!attackBuckets.has(key)) {
          attackBuckets.set(key, []);
          bucketOrder.push({ key, insertAt: plannedSteps.length });
        }
        attackBuckets.get(key).push({ idx: i, step: a });
      } else {
        plannedSteps.push({ idx: i, step: a });
      }
    }
    // 桶内 >=2 人走 mob_attack，单人仍走普通 use_action
    for (const { key } of bucketOrder) {
      const items = attackBuckets.get(key);
      if (items.length >= 2) {
        const first = items[0].step;
        plannedSteps.push({
          idx: items[0].idx,
          step: {
            type: 'mob_attack',
            attackers: items.map((x) => x.step.actorId || x.step.tokenId || `unit_${x.idx}`),
            targetId: first.targetIds[0],
            itemId: first.itemId,
            itemName: first.itemName,
            actionName: first.actionName || first.itemName || '集群攻击',
            attackBonus: first.attackBonus,
            damageFormula: first.damageFormula,
            damageType: first.damageType,
            targetAc: first.targetAc,
            targetName: first.targetName,
            advantage: Boolean(first.advantage),
            disadvantage: Boolean(first.disadvantage),
            actorId: first.actorId,
          },
        });
      } else {
        plannedSteps.push(items[0]);
      }
    }
  } else {
    for (let i = 0; i < rawActions.length; i++) {
      plannedSteps.push({ idx: i, step: rawActions[i] });
    }
  }

  const results = [];
  let succeeded = 0;
  let failed = 0;
  let totalDamageDealt = 0;
  const reportLines = [];

  for (let i = 0; i < plannedSteps.length; i++) {
    const { step } = plannedSteps[i];
    const type = String(step?.type || '').toLowerCase();
    try {
      let data = null;
      if (type === 'move') {
        data = await execMove(step);
        reportLines.push(`• 移动(${step.actorName || step.actorId || step.tokenId || i + 1})：成功`);
      } else if (type === 'use_action') {
        data = await execUse(step);
        const dmg = Number(data?.damageTotal ?? data?.vanilla?.damageTotal ?? data?.midi?.damageTotal ?? 0) || 0;
        totalDamageDealt += dmg;
        reportLines.push(`• 动作(${step.actorName || step.actorId || i + 1} · ${step.itemName || step.itemId || '技能'})：${dmg > 0 ? `造成 ${dmg} 点伤害` : '已执行'}`);
      } else if (type === 'roll') {
        data = await execRoll(step);
        reportLines.push(`• 掷骰(${step.actorName || step.actorId || i + 1} · ${step.kind || 'raw'})：${data?.total ?? '?'}`);
      } else if (type === 'say') {
        data = await execSay(step);
        reportLines.push(`• 发言(${step.actorName || step.actorId || i + 1})：已发送`);
      } else if (type === 'end_turn') {
        data = await execEndTurn(step);
        reportLines.push(`• 结束回合(${step.actorName || step.actorId || i + 1})：完成`);
      } else if (type === 'mob_attack') {
        const targetInfo = step.targetId ? resolveTargetTokenInfo(step.targetId) : {
          token: null,
          actor: null,
          name: step.targetName || '目标',
          ac: Number(step.targetAc) || 15,
        };
        const prof = resolveAttackerActionProfile(step);
        const mobRes = resolveMobAttack({
          attackers: step.attackers || [],
          targetName: step.targetName || targetInfo.name,
          targetAc: Number.isFinite(Number(step.targetAc)) ? Number(step.targetAc) : targetInfo.ac,
          attackBonus: prof.attackBonus,
          damageFormula: prof.damageFormula,
          damageType: prof.damageType,
          advantage: Boolean(step.advantage),
          disadvantage: Boolean(step.disadvantage),
          actionName: prof.actionName,
        });
        const applyInfo = await applyMobDamageIfGm(targetInfo, mobRes.totalDamage, mobRes.summary, {
          applyDamage,
          postChat: postSummaryChat,
          chatCreator,
        });
        data = { ...mobRes, ...applyInfo };
        totalDamageDealt += mobRes.totalDamage;
        reportLines.push(`• ${mobRes.summary}`);
      } else {
        throw new Error(`不支持的批量动作类型: ${type}`);
      }
      succeeded += 1;
      results.push({ index: i, type, ok: true, data });
    } catch (err) {
      failed += 1;
      const message = err?.message || String(err);
      results.push({ index: i, type, ok: false, error: { code: err?.code || 'BATCH_STEP_ERROR', message } });
      reportLines.push(`• ❌ 步骤 ${i + 1}(${type}) 失败：${message}`);
      if (stopOnError) break;
    }
  }

  return {
    ok: failed === 0,
    mobRule,
    totalActions: plannedSteps.length,
    succeeded,
    failed,
    totalDamageDealt,
    results,
    compactReport: [
      `【批量战斗结算】共 ${plannedSteps.length} 步（成功 ${succeeded} / 失败 ${failed}，累计伤害 ${totalDamageDealt}）`,
      ...reportLines,
    ].join('\n'),
  };
}
