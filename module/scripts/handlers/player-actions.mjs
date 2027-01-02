/**
 * 通用玩家/Bot 动作处理器（7 个标准 RPC actions）：
 *   player.get_context / player.roll / player.use_action /
 *   player.target / player.move_token / player.rest / player.say
 *
 * 重点解决 dnd5e 5.3.3 无头环境施法配置弹窗挂死问题：
 *   调用 activity.use(usageConfig, { configure: false }, { create: true })，
 *   构造显式 spell.slot / consume / create.measuredTemplate，带硬超时与 .catch 防挂死。
 */
import { buildActorSummaryObject, getSpellPrepInfo } from './sheet-summary.mjs';
import { computeTactics, isLineOfSightBlocked } from './spatial.mjs';
import { getPendingPrompts } from './player-prompts.mjs';
import { resolveVanillaAction } from './vanilla-resolver.mjs';

const SLOT_KEYS = ['spell1', 'spell2', 'spell3', 'spell4', 'spell5', 'spell6', 'spell7', 'spell8', 'spell9', 'pact'];

/** 纯函数：去除 HTML 标签并截断为紧凑摘要 */
export function stripHtmlSummary(html, maxLen = 260) {
  const text = String(html || '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return '';
  return text.length > maxLen ? `${text.slice(0, maxLen)}…` : text;
}

function formatUsesLabel(uses) {
  const max = Number(uses?.max || 0);
  if (!max) return '';
  const spent = Number(uses?.spent || 0);
  return `${Math.max(0, max - spent)}/${max}`;
}

/** 纯函数：捕获角色 HP / 法术位 / 物品及关联耗用项 uses 快照 */
export function snapshotActorResources(actor, item = null) {
  const hpObj = actor?.system?.attributes?.hp || {};
  const slots = {};
  for (const k of SLOT_KEYS) {
    const s = actor?.system?.spells?.[k];
    const max = Number(s?.max || 0);
    if (max > 0) slots[k] = { value: Number(s?.value || 0), max };
  }
  const itemUses = {};
  const unresolvedTargets = [];
  const captureItem = (targetItem) => {
    if (!targetItem) return;
    const id = targetItem.id || targetItem._id;
    const max = Number(targetItem.system?.uses?.max || 0);
    if (!id || max <= 0) return;
    const spent = Number(targetItem.system?.uses?.spent || 0);
    itemUses[id] = { name: targetItem.name || '', spent, max, remaining: Math.max(0, max - spent) };
  };
  if (item) {
    captureItem(item);
    for (const act of listActivitiesForItem(item)) {
      for (const t of act?.consumption?.targets || []) {
        if (!t || t.type !== 'itemUses' || !t.target) continue;
        const found = actor?.items?.get?.(t.target);
        if (found) captureItem(found);
        else unresolvedTargets.push(t.target);
      }
    }
  }
  return {
    hp: { value: Number(hpObj.value ?? 0), max: Number(hpObj.max ?? 0), temp: Number(hpObj.temp ?? 0) },
    slots,
    itemUses,
    unresolvedTargets,
  };
}

/** 纯函数：计算资源快照前后差值 */
export function diffActorResources(before, after) {
  const diff = { changed: false, hp: null, slots: {}, itemUses: {} };
  if (before?.hp && after?.hp && (before.hp.value !== after.hp.value || before.hp.temp !== after.hp.temp)) {
    diff.hp = { before: before.hp.value, after: after.hp.value, delta: after.hp.value - before.hp.value, tempAfter: after.hp.temp };
    diff.changed = true;
  }
  const allSlots = new Set([...Object.keys(before?.slots || {}), ...Object.keys(after?.slots || {})]);
  for (const k of allSlots) {
    const bv = before?.slots?.[k]?.value ?? 0;
    const av = after?.slots?.[k]?.value ?? 0;
    if (bv !== av) {
      diff.slots[k] = { before: bv, after: av, delta: av - bv, max: after?.slots?.[k]?.max ?? before?.slots?.[k]?.max ?? 0 };
      diff.changed = true;
    }
  }
  const allItems = new Set([...Object.keys(before?.itemUses || {}), ...Object.keys(after?.itemUses || {})]);
  for (const id of allItems) {
    const bi = before?.itemUses?.[id];
    const ai = after?.itemUses?.[id];
    const bs = bi?.spent ?? 0;
    const as = ai?.spent ?? 0;
    if (bs !== as) {
      diff.itemUses[id] = {
        name: ai?.name || bi?.name || '',
        spentBefore: bs,
        spentAfter: as,
        remainingAfter: ai?.remaining ?? Math.max(0, (bi?.max ?? 0) - as),
        max: ai?.max ?? bi?.max ?? 0,
      };
      diff.changed = true;
    }
  }
  return diff;
}

function resolveActorAndToken({ actorId, tokenId, sceneId } = {}) {
  const scene = (sceneId ? game.scenes.get(sceneId) : null)
    || game.scenes?.active
    || globalThis.canvas?.scene
    || null;

  let tokenDoc = null;
  let placeable = null;
  let actor = null;

  if (tokenId && scene) {
    tokenDoc = scene.tokens?.get?.(tokenId) || null;
    placeable = globalThis.canvas?.tokens?.get?.(tokenId) || null;
    actor = placeable?.actor || tokenDoc?.actor || null;
  }

  if (!actor && actorId) {
    actor = game.actors?.get?.(actorId) || null;
    if (actor && scene) {
      tokenDoc = Array.from(scene.tokens?.values?.() ?? []).find((t) => t.actorId === actor.id) || null;
      placeable = tokenDoc ? (globalThis.canvas?.tokens?.get?.(tokenDoc.id) || null) : null;
      if (placeable?.actor) actor = placeable.actor;
    }
  }

  if (!actor && game.user?.character) {
    actor = game.user.character;
    if (scene) {
      tokenDoc = Array.from(scene.tokens?.values?.() ?? []).find((t) => t.actorId === actor.id) || null;
      placeable = tokenDoc ? (globalThis.canvas?.tokens?.get?.(tokenDoc.id) || null) : null;
      if (placeable?.actor) actor = placeable.actor;
    }
  }

  return { actor, tokenDoc, placeable, scene };
}

function listActivitiesForItem(itemDoc) {
  const col = itemDoc?.system?.activities;
  if (!col) return [];
  if (typeof col.values === 'function') return Array.from(col.values());
  if (typeof col === 'object') return Object.values(col);
  return [];
}

function matchItem(actor, { itemId, itemName, itemType }) {
  const all = actor?.items?.values ? Array.from(actor.items.values()) : [];
  if (itemId) {
    const exact = actor.items.get(itemId);
    return { item: exact || null, matchedBy: exact ? 'id' : 'none', candidates: exact ? [exact.name] : [] };
  }

  const q = String(itemName || '').trim().toLowerCase();
  const typeFilter = String(itemType || '').trim().toLowerCase();
  const pool = typeFilter ? all.filter((i) => String(i.type || '').toLowerCase() === typeFilter) : all;

  // 精确匹配优先
  const exact = pool.find((i) => String(i.name || '').trim().toLowerCase() === q);
  if (exact) {
    return { item: exact, matchedBy: 'exact', candidates: [exact.name] };
  }

  // 包含匹配（返回全部候选方便防错诊断）
  const partials = pool.filter((i) => String(i.name || '').toLowerCase().includes(q));
  if (partials.length > 0) {
    return {
      item: partials[0],
      matchedBy: 'partial',
      candidates: partials.slice(0, 8).map((i) => `${i.name}(${i.type})`),
    };
  }
  return { item: null, matchedBy: 'none', candidates: [] };
}

function requireOwnerOrGm(actor) {
  if (!actor) return;
  if (game.user?.isGM) return;
  if (actor.isOwner === true) return;
  const err = new Error(`当前玩家账号无权操作角色「${actor.name}」（需要 OWNER 权限）`);
  err.code = 'NOT_OWNER';
  throw err;
}

/** player.get_context：返回 2-4KB 紧凑玩家行动菜单 + 当前战斗 + 附近视野目标 + 待处理 DM 请求 */
export async function handlePlayerGetContext(params = {}) {
  const { actor, tokenDoc, scene } = resolveActorAndToken(params);
  if (!actor) {
    const err = new Error('找不到玩家角色（请传 actorId / tokenId，或为用户绑定默认角色）');
    err.code = 'ACTOR_NOT_FOUND';
    throw err;
  }

  const summary = buildActorSummaryObject(actor);
  const items = actor.items?.values ? Array.from(actor.items.values()) : [];
  const availableActions = [];
  const unpreparedSpells = [];
  const passiveFeatures = [];
  const passiveTypes = new Set(['feat', 'race', 'background', 'class', 'subclass']);

  for (const it of items) {
    const acts = listActivitiesForItem(it);
    const uses = formatUsesLabel(it.system?.uses);
    const descSummary = stripHtmlSummary(it.system?.description?.value, 140);
    if (it.type === 'spell') {
      const prep = getSpellPrepInfo(it, actor.type);
      if (!prep.prepared) {
        unpreparedSpells.push({
          itemId: it.id,
          name: it.name,
          spellLevel: it.system?.level ?? 0,
          prepState: prep.prepState,
        });
        continue;
      }
      for (const act of acts) {
        let needsOptions = false;
        try {
          if (typeof act._requiresConfigurationDialog === 'function') {
            needsOptions = Boolean(act._requiresConfigurationDialog(act._prepareUsageConfig?.({}) || {}));
          }
        } catch {
          needsOptions = false;
        }
        availableActions.push({
          itemId: it.id,
          itemName: it.name,
          itemType: it.type,
          spellLevel: it.system?.level ?? 0,
          prepared: true,
          prepState: prep.prepState,
          activityId: act._id || act.id,
          activityType: act.type,
          name: act.name || act.type,
          activation: act.activation?.type || '',
          uses,
          summary: descSummary,
          needsOptions,
        });
      }
      continue;
    }
    if (acts.length === 0) {
      if (passiveTypes.has(it.type)) {
        passiveFeatures.push({
          itemId: it.id,
          name: it.name,
          itemType: it.type,
          uses,
          summary: descSummary,
        });
      }
      continue;
    }
    for (const act of acts) {
      let needsOptions = false;
      try {
        if (typeof act._requiresConfigurationDialog === 'function') {
          needsOptions = Boolean(act._requiresConfigurationDialog(act._prepareUsageConfig?.({}) || {}));
        }
      } catch {
        needsOptions = false;
      }
      availableActions.push({
        itemId: it.id,
        itemName: it.name,
        itemType: it.type,
        spellLevel: it.type === 'spell' ? (it.system?.level ?? 0) : null,
        activityId: act._id || act.id,
        activityType: act.type,
        name: act.name || act.type,
        activation: act.activation?.type || '',
        uses,
        summary: descSummary,
        needsOptions,
      });
    }
  }

  const combat = game.combat || null;
  const combatInfo = combat
    ? {
        id: combat.id,
        round: combat.round,
        turn: combat.turn,
        activeName: combat.combatant?.name ?? '',
        activeActorId: combat.combatant?.actorId ?? null,
        isMyTurn: Boolean(combat.combatant?.actorId === actor.id),
        combatants: Array.from(combat.combatants?.values?.() ?? []).slice(0, 20).map((c) => ({
          id: c.id,
          name: c.name,
          actorId: c.actorId ?? null,
          tokenId: c.tokenId ?? null,
          initiative: c.initiative ?? null,
          defeated: Boolean(c.defeated),
          isActive: Boolean(c.id === combat.combatant?.id),
        })),
      }
    : null;

  let tactics = null;
  if (params.includeTactics !== false && scene && tokenDoc) {
    const gridSize = Number(scene.grid?.size || 100);
    const gridDistance = Number(scene.grid?.distance || 5);
    const walls = Array.from(scene.walls?.values?.() ?? []).map((w) => ({
      c: Array.from(w.c || []),
      sight: w.sight ?? 20,
      move: w.move ?? 20,
      door: w.door ?? 0,
      ds: w.ds ?? 0,
      dir: w.dir ?? 0,
    }));
    const tokens = Array.from(scene.tokens?.values?.() ?? []).map((t) => ({
      id: t.id,
      name: t.name,
      actorId: t.actorId || t.actor?.id || null,
      disposition: t.disposition ?? 0,
      elevation: t.elevation ?? 0,
      hidden: Boolean(t.hidden),
      x: t.x ?? 0,
      y: t.y ?? 0,
      width: t.width ?? 1,
      height: t.height ?? 1,
    }));
    tactics = computeTactics({
      gridSize,
      gridDistance,
      walls,
      tokens,
      viewerTokenId: tokenDoc.id,
      includePaths: false,
      maxRangeFt: 180,
      isGM: params.enforcePlayerView ? false : Boolean(game.user?.isGM),
    });
  }

  const CONDITION_RULE_MAP = {
    poisoned: '中毒(Poisoned)：攻击检定与属性检定劣势',
    prone: '倒地(Prone)：自身攻击检定劣势；5尺内近战打你优势、远程打你劣势',
    blinded: '目盲(Blinded)：攻击检定劣势，敌方打你优势，视觉检定自动失败',
    restrained: '束缚(Restrained)：速度为0，攻击与敏捷豁免劣势，敌方打你优势',
    frightened: '恐慌(Frightened)：恐惧源在视线内时属性/攻击检定劣势，且无法主动靠近',
    paralyzed: '麻痹(Paralyzed)：失能，力量/敏捷豁免自动失败，5尺内命中必重击',
    stunned: '震慑(Stunned)：失能，力量/敏捷豁免自动失败，敌方打你优势',
    incapacitated: '失能(Incapacitated)：无法执行动作、附赠动作与反应',
    invisible: '隐形(Invisible)：攻击检定优势，敌方打你劣势',
    exhaustion: '力竭(Exhaustion)：检定/豁免受力竭等级减值',
  };
  const activeStatuses = new Set();
  for (const st of Array.from(actor.statuses ?? [])) activeStatuses.add(String(st).toLowerCase());
  for (const eff of Array.from(actor.effects?.values?.() ?? [])) {
    if (eff.disabled) continue;
    for (const st of Array.from(eff.statuses ?? [])) activeStatuses.add(String(st).toLowerCase());
    const nm = String(eff.name ?? "").toLowerCase();
    if (/poison|中毒/.test(nm)) activeStatuses.add("poisoned");
    if (/prone|倒地/.test(nm)) activeStatuses.add("prone");
    if (/blind|目盲/.test(nm)) activeStatuses.add("blinded");
    if (/restrain|束缚/.test(nm)) activeStatuses.add("restrained");
    if (/frighten|恐慌/.test(nm)) activeStatuses.add("frightened");
    if (/paralyz|麻痹/.test(nm)) activeStatuses.add("paralyzed");
    if (/stun|震慑/.test(nm)) activeStatuses.add("stunned");
  }
  const conditionAlerts = Array.from(activeStatuses)
    .map((k) => CONDITION_RULE_MAP[k] || null)
    .filter(Boolean);
  const compactActions = availableActions.slice(0, 35);
  const compactUnprepared = unpreparedSpells.length > 15
    ? unpreparedSpells.slice(0, 25).map((u) => (typeof u === "string" ? u : (u?.name ?? String(u))))
    : unpreparedSpells;
  return {
    actor: summary,
    tokenId: tokenDoc?.id ?? null,
    scene: scene ? { id: scene.id, name: scene.name } : null,
    combat: combatInfo,
    ...(conditionAlerts.length ? { conditionAlerts } : {}),
    targets: Array.from(game.user?.targets ?? []).map((t) => ({ id: t.id, name: t.name, actorId: t.actor?.id ?? null })),
    actions: compactActions,
    unpreparedSpells: compactUnprepared,
    passiveFeatures: passiveFeatures.slice(0, 20),
    pendingPrompts: getPendingPrompts({ actorId: actor.id, tokenId: tokenDoc?.id }),
    nearby: tactics?.targets?.slice(0, 12) ?? [],
  };
}

/** player.roll：调用 Foundry / dnd5e 5.3.3 原生掷骰（跳过弹窗） */
export async function handlePlayerRoll(params = {}) {
  const { actor } = resolveActorAndToken(params);
  const kind = String(params.kind || 'raw').toLowerCase();
  const advantage = Boolean(params.advantage);
  const disadvantage = Boolean(params.disadvantage);
  const beforeChat = game.messages?.size ?? 0;

  if (kind === 'raw' || kind === 'damage' || kind === 'attack') {
    let formula = String(params.formula || '1d20');
    if (kind === 'attack' && (advantage || disadvantage) && /\b1d20\b/i.test(formula)) {
      formula = formula.replace(/\b1d20\b/i, advantage ? '2d20kh' : '2d20kl');
    }
    const roll = new Roll(formula);
    await roll.evaluate();
    let flavor = String(params.flavor || '').trim();
    if (!flavor && (params.sourceName || params.damageType || params.dc !== undefined || kind !== 'raw')) {
      const prefix = params.sourceName ? `【手动接管 · ${params.sourceName}】` : '【手动掷骰】';
      const detail = kind === 'damage'
        ? `${params.damageType || ''}伤害`.trim()
        : (kind === 'attack' ? '攻击检定' : (params.damageType || ''));
      const saveHint = params.dc !== undefined && params.dc !== null
        ? `（${String(params.saveAbility || '').toUpperCase()} 豁免 DC ${params.dc}）`
        : '';
      flavor = `${prefix}${detail}${saveHint}`;
    }
    const speaker = actor ? ChatMessage.getSpeaker({ actor }) : {};
    if (params.chat !== false) {
      await roll.toMessage({ speaker, flavor });
    }
    return {
      ok: true,
      kind,
      formula: roll.formula,
      total: roll.total,
      damageType: params.damageType || null,
      flavor,
      dice: (roll.dice || []).map((d) => ({ faces: d.faces, results: (d.results || []).map((r) => r.result) })),
      chatDelta: (game.messages?.size ?? beforeChat) - beforeChat,
    };
  }

  if (!actor) {
    const err = new Error(`掷骰类型 "${kind}" 需要绑定 actor`);
    err.code = 'ACTOR_NOT_FOUND';
    throw err;
  }
  requireOwnerOrGm(actor);

  const rollCfg = {
    ...(params.key ? (kind === 'skill' ? { skill: params.key } : { ability: params.key }) : {}),
    advantage,
    disadvantage,
    fastForward: true,
    ...(params.bonus ? { rolls: [{ parts: [String(params.bonus)] }] } : {}),
  };
  const dialogCfg = { configure: false };
  const msgCfg = { create: params.chat !== false };

  let rolls;
  if (kind === 'save') {
    rolls = await actor.rollSavingThrow(rollCfg, dialogCfg, msgCfg);
  } else if (kind === 'skill') {
    rolls = await actor.rollSkill(rollCfg, dialogCfg, msgCfg);
  } else if (kind === 'ability') {
    rolls = await actor.rollAbilityCheck(rollCfg, dialogCfg, msgCfg);
  } else if (kind === 'death') {
    rolls = await actor.rollDeathSave({ advantage, disadvantage }, dialogCfg, msgCfg);
  } else if (kind === 'tool') {
    rolls = await actor.rollToolCheck({ tool: params.key, advantage, disadvantage }, dialogCfg, msgCfg);
  } else if (kind === 'initiative') {
    const combatant = game.combat?.combatants?.find?.((c) => c.actorId === actor.id);
    if (combatant && game.combat) {
      await game.combat.rollInitiative([combatant.id]);
      const fresh = game.combat.combatants.get(combatant.id);
      return {
        ok: true,
        kind,
        total: fresh?.initiative ?? null,
        chatDelta: (game.messages?.size ?? beforeChat) - beforeChat,
      };
    }
    const r = await actor.getInitiativeRoll({ advantage, disadvantage }).evaluate();
    await r.toMessage({ speaker: ChatMessage.getSpeaker({ actor }), flavor: '先攻' });
    rolls = [r];
  } else {
    const err = new Error(`不支持的掷骰类型 kind="${kind}"`);
    err.code = 'UNSUPPORTED_ROLL_KIND';
    throw err;
  }

  const list = Array.isArray(rolls) ? rolls : (rolls ? [rolls] : []);
  const first = list[0];
  return {
    ok: true,
    kind,
    key: params.key || null,
    total: first?.total ?? null,
    formula: first?.formula ?? null,
    advantage,
    disadvantage,
    chatDelta: (game.messages?.size ?? beforeChat) - beforeChat,
  };
}

/** 纯函数：从 Midi-QOL workflow 提取结构化战报摘要 */
export function extractMidiWorkflowSummary(wf) {
  if (!wf || typeof wf !== 'object') return null;
  const mapTargets = (col, withAc = false) => {
    if (!col) return [];
    const list = typeof col.values === 'function' ? Array.from(col.values()) : (Array.isArray(col) ? col : []);
    return list.map((t) => {
      const doc = t?.document || t;
      const ac = doc?.actor?.system?.attributes?.ac?.value ?? t?.actor?.system?.attributes?.ac?.value ?? null;
      const row = { id: doc?.id || t?.id || null, name: doc?.name || t?.name || '' };
      if (withAc) row.ac = ac;
      return row;
    }).filter((x) => x.id || x.name);
  };
  const hitSet = wf.hitTargets ? mapTargets(wf.hitTargets, true) : [];
  const allTargets = wf.targets ? mapTargets(wf.targets, true) : [];
  const hitIds = new Set(hitSet.map((x) => x.id).filter(Boolean));
  const missedTargets = wf.attackRoll
    ? allTargets.filter((x) => x.id && !hitIds.has(x.id))
    : [];
  const failedSaves = mapTargets(wf.failedSaves, false);
  const failedIds = new Set(failedSaves.map((x) => x.id).filter(Boolean));
  const saveAll = mapTargets(wf.saves, false);
  const savedTargets = saveAll.filter((x) => x.id && !failedIds.has(x.id));
  const dmgDetail = Array.isArray(wf.damageDetail)
    ? wf.damageDetail.map((d) => ({ damage: d?.damage ?? d?.value ?? 0, type: d?.type || '' })).filter((d) => d.damage || d.type)
    : [];
  const collectTargetEffects = (col) => {
    if (!col) return [];
    const list = typeof col.values === 'function' ? Array.from(col.values()) : (Array.isArray(col) ? col : []);
    const out = [];
    for (const t of list) {
      const doc = t?.document || t;
      const tActor = doc?.actor || t?.actor;
      if (!tActor) continue;
      const rawEffs = Array.from(tActor.appliedEffects ?? tActor.effects?.values?.() ?? []);
      const effs = rawEffs
        .filter((e) => e && !e.disabled)
        .slice(0, 12)
        .map((e) => ({
          id: e.id || null,
          name: e.name || '',
          changes: Array.isArray(e.changes)
            ? e.changes.slice(0, 8).map((c) => ({ key: c?.key || '', value: String(c?.value ?? '') }))
            : [],
        }))
        .filter((e) => e.name || e.changes.length > 0);
      if (effs.length > 0) {
        out.push({ tokenId: doc?.id || t?.id || null, name: doc?.name || t?.name || tActor.name || '', effects: effs });
      }
    }
    return out;
  };
  const targetEffects = collectTargetEffects(wf.targets || wf.hitTargets);
  return {
    workflowId: wf.id || wf.sequenceId || null,
    itemCardUuid: wf.itemCardUuid || null,
    attackFormula: wf.attackRoll?.formula || null,
    attackTotal: (wf.attackRoll && Number(wf.attackTotal ?? wf.attackRoll?.total) !== -100)
      ? (wf.attackTotal ?? wf.attackRoll?.total)
      : null,
    isCritical: Boolean(wf.isCritical),
    isFumble: Boolean(wf.isFumble),
    hitTargets: hitSet,
    missedTargets,
    failedSaves,
    savedTargets,
    targetEffects,
    damageTotal: wf.damageTotal ?? null,
    damageDetail: dmgDetail,
    templateUuid: wf.templateUuid || null,
    aborted: Boolean(wf.aborted),
  };
}

/** 纯函数：精简聊天消息并遵守 whisper 防剧透 */
export function summarizeChatMessage(msg, { viewerUserId = null, isGM = false } = {}) {
  if (!msg) return null;
  const whisper = Array.isArray(msg.whisper) ? msg.whisper.map(String) : [];
  if (whisper.length > 0 && !isGM && (!viewerUserId || !whisper.includes(String(viewerUserId)))) {
    return null;
  }
  const f = msg.flags || {};
  const mw = f['midi-qol'] || null;
  return {
    id: msg.id || null,
    timestamp: msg.timestamp ?? null,
    alias: msg.speaker?.alias || msg.author?.name || '系统',
    isWhisper: whisper.length > 0,
    rolls: (msg.rolls || []).map((r) => ({ formula: r?.formula || '', total: r?.total ?? null })),
    midi: mw
      ? {
          type: mw.type ?? null,
          attackTotal: mw.attackTotal ?? mw.attackRoll?.total ?? null,
          isHit: mw.isHit ?? null,
          isCritical: Boolean(mw.isCritical),
          isFumble: Boolean(mw.isFumble),
          damageTotal: mw.damageTotal ?? null,
          hitCount: Array.isArray(mw.hitTargetUuids) ? mw.hitTargetUuids.length : 0,
          failedSaveCount: Array.isArray(mw.failedSaveUuids) ? mw.failedSaveUuids.length : 0,
        }
      : null,
    text: stripHtmlSummary(msg.content, 220),
  };
}

/** 纯函数：构建无 undefined 字段的 Foundry v13 MeasuredTemplate 载荷 */
export function buildMeasuredTemplatePayload({ tplCfg, originX, originY, direction = 0, fillColor = '#4aa3ff', userId = null } = {}) {
  const rawType = String(tplCfg?.type || 'radius').toLowerCase();
  const size = Number(tplCfg?.size || 15);
  let t = 'circle';
  let distance = size;
  let dir = ((Number(direction) || 0) % 360 + 360) % 360;
  const payload = {
    t,
    x: Number(originX) || 0,
    y: Number(originY) || 0,
    direction: dir,
    distance,
    fillColor: typeof fillColor === 'string' && fillColor.startsWith('#')
      ? fillColor
      : (fillColor?.css || '#4aa3ff'),
  };
  if (rawType === 'cone') {
    payload.t = 'cone';
    payload.angle = Number(tplCfg?.angle || 53.13);
  } else if (rawType === 'line' || rawType === 'ray') {
    payload.t = 'ray';
    payload.width = Number(tplCfg?.width || 5);
  } else if (rawType === 'cube' || rawType === 'square' || rawType === 'rect') {
    payload.t = 'rect';
    payload.distance = Math.round(size * Math.SQRT2 * 100) / 100;
    payload.direction = 45;
  }
  if (userId) payload.user = String(userId);
  return payload;
}

/** player.use_action：优先走 Midi-QOL 13.0.61 completeActivityUse 全链路，降级兼容原生 activity.use */
export async function handlePlayerUseAction(params = {}) {
  const { actor, scene } = resolveActorAndToken(params);
  if (!actor) {
    const err = new Error('找不到玩家角色');
    err.code = 'ACTOR_NOT_FOUND';
    throw err;
  }
  requireOwnerOrGm(actor);

  const { item, matchedBy, candidates } = matchItem(actor, params);
  if (!item) {
    const err = new Error(`在角色「${actor.name}」身上找不到条目: ${params.itemId || params.itemName}`);
    err.code = 'ITEM_NOT_FOUND';
    err.details = { candidates };
    throw err;
  }

  const acts = listActivitiesForItem(item);
  const activity = params.activityId
    ? acts.find((a) => (a._id || a.id) === params.activityId)
    : acts[0];
  if (!activity) {
    const err = new Error(`条目「${item.name}」没有可用 activity`);
    err.code = 'ACTIVITY_NOT_FOUND';
    throw err;
  }

  // 法术准备状态改为软约束（默认不硬拦截）：让 Bot 知晓准备状态并给出提示，仅 strictPrepared===true 时硬拦截
  const prepInfo = item.type === 'spell' ? getSpellPrepInfo(item, actor.type) : null;
  if (prepInfo && !prepInfo.prepared && params.strictPrepared === true && params.allowUnprepared !== true) {
    const err = new Error(
      `法术「${item.name}」（${item.system?.level ?? '?'}环）当前未准备（${prepInfo.prepState}），strictPrepared 已拦截施放。`,
    );
    err.code = 'SPELL_NOT_PREPARED';
    err.details = {
      itemId: item.id,
      itemName: item.name,
      spellLevel: item.system?.level ?? null,
      prepState: prepInfo.prepState,
    };
    throw err;
  }
  const unpreparedWarning = prepInfo && !prepInfo.prepared
    ? `注意：法术「${item.name}」在角色卡上标为未准备（${prepInfo.prepState}），已放行施放；常规请优先施放已准备法术，仅在 DM/玩家许可或角色卡未勾选准备栏时使用。`
    : null;

  // 近战攻击距离软预警（不硬拦截，便于发现“信息过时/未拖 token”隔空挥空）
  let rangeWarning = null;
  const atkTypeVal = String(activity?.attack?.type?.value || item?.system?.actionType || '').toLowerCase();
  const isMeleeAtk = atkTypeVal === 'mwak' || atkTypeVal === 'msak'
    || (activity?.type === 'attack' && String(activity?.attack?.type?.value || '').toLowerCase() === 'melee');
  if (isMeleeAtk && Array.isArray(params.targetIds) && params.targetIds.length > 0 && scene) {
    const attackerTok = tokenDoc || Array.from(scene.tokens?.values?.() ?? []).find((t) => t.actorId === actor.id || t.actor?.id === actor.id) || null;
    const firstTgt = scene.tokens?.get?.(String(params.targetIds[0])) || null;
    if (attackerTok && firstTgt) {
      const gSize = Number(scene.grid?.size || 100);
      const gDist = Number(scene.grid?.distance || 5);
      const rawReach = Number(item?.system?.range?.reach ?? activity?.range?.value ?? 5);
      const reachFt = Number.isFinite(rawReach) && rawReach > 0 ? rawReach : 5;
      const ax = Number(attackerTok.x ?? 0) + (Number(attackerTok.width ?? 1) * gSize) / 2;
      const ay = Number(attackerTok.y ?? 0) + (Number(attackerTok.height ?? 1) * gSize) / 2;
      const tx = Number(firstTgt.x ?? 0) + (Number(firstTgt.width ?? 1) * gSize) / 2;
      const ty = Number(firstTgt.y ?? 0) + (Number(firstTgt.height ?? 1) * gSize) / 2;
      const distGrid = Math.max(Math.abs(tx - ax), Math.abs(ty - ay)) / gSize;
      const distFt = Math.round(distGrid * gDist * 10) / 10;
      if (distFt > reachFt + gDist) {
        rangeWarning = `近战目标「${firstTgt.name || firstTgt.id}」距攻击者约 ${distFt} 尺（超出触及 ${reachFt} 尺）；自身格(${Math.round(attackerTok.x / gSize)},${Math.round(attackerTok.y / gSize)})，目标格(${Math.round(firstTgt.x / gSize)},${Math.round(firstTgt.y / gSize)})。`;
      }
    }
  }

  // 可选：通过真实画布 setTarget 把带颜色的锁定准星光标广播给房间所有人
  if (Array.isArray(params.targetIds)) {
    await handlePlayerTarget({ tokenIds: params.targetIds, clear: params.targetIds.length === 0 });
  }

  const spellLevel = params.spellLevel !== undefined && params.spellLevel !== null
    ? Number(params.spellLevel)
    : (item.type === 'spell' ? Number(item.system?.level ?? 0) : null);

  const consumeSpellSlot = params.consumeSpellSlot !== undefined
    ? Boolean(params.consumeSpellSlot)
    : Boolean(item.type === 'spell' && spellLevel > 0);
  const consumeResources = params.consumeResources !== undefined ? Boolean(params.consumeResources) : true;
  const advantage = Boolean(params.advantage);
  const disadvantage = Boolean(params.disadvantage);
  const hasMidi = params.useMidi !== false && typeof globalThis.MidiQOL?.completeActivityUse === 'function';

  // 若为 AOE 模板活动且有画布 + 指定位置（或可从自身/目标推出中心），预先创建模板并传 templateUuid 避免卡拖拽弹窗
  let autoTemplateDoc = null;
  let templateUuid = params.templateUuid || null;
  const capturedWarnings = [];
  const capturedErrors = [];
  const tplCfg = activity.target?.template;
  if (hasMidi && !templateUuid && tplCfg?.type && scene && typeof scene.createEmbeddedDocuments === 'function') {
    const pos = params.templatePosition || null;
    const firstTarget = Array.from(game.user?.targets ?? [])[0] || null;
    const casterToken = Array.from(scene.tokens?.values?.() ?? []).find((t) => t.actorId === actor.id) || null;
    const rangeUnits = activity.range?.units;
    let originX = null;
    let originY = null;
    let direction = 0;
    const gs = Number(scene.grid?.size || 100);
    if (pos && Number.isFinite(Number(pos.x)) && Number.isFinite(Number(pos.y))) {
      originX = Number(pos.x);
      originY = Number(pos.y);
      direction = Number(pos.direction || 0);
    } else if (rangeUnits === 'self' && casterToken) {
      originX = casterToken.x + ((casterToken.width || 1) * gs) / 2;
      originY = casterToken.y + ((casterToken.height || 1) * gs) / 2;
      if (firstTarget) {
        const tx = firstTarget.center?.x ?? (firstTarget.x + ((firstTarget.width || 1) * gs) / 2);
        const ty = firstTarget.center?.y ?? (firstTarget.y + ((firstTarget.height || 1) * gs) / 2);
        direction = (Math.atan2(ty - originY, tx - originX) * 180) / Math.PI;
      }
    } else if (firstTarget) {
      originX = firstTarget.center?.x ?? (firstTarget.x + ((firstTarget.width || 1) * gs) / 2);
      originY = firstTarget.center?.y ?? (firstTarget.y + ((firstTarget.height || 1) * gs) / 2);
    }
    if (originX !== null && originY !== null) {
      try {
        const tplPayload = buildMeasuredTemplatePayload({
          tplCfg,
          originX,
          originY,
          direction,
          fillColor: game.user?.color,
          userId: game.user?.id,
        });
        const [createdTpl] = await scene.createEmbeddedDocuments('MeasuredTemplate', [tplPayload]);
        autoTemplateDoc = createdTpl || null;
        templateUuid = createdTpl?.uuid || null;
      } catch (tplErr) {
        capturedWarnings.push(`自动创建 AOE 模板失败: ${tplErr?.message || String(tplErr)}`);
      }
    }
  }

  const activeTargets = new Set(Array.from(game.user?.targets ?? []));
  const targetUuids = Array.from(activeTargets)
    .map((t) => t?.document?.uuid || t?.uuid || null)
    .filter(Boolean);
  const targetHpBefore = new Map();
  for (const t of activeTargets) {
    const doc = t?.document || t;
    const tId = doc?.id || t?.id;
    const tActor = doc?.actor || t?.actor;
    const hpVal = tActor?.system?.attributes?.hp?.value;
    if (tId && hpVal !== undefined) {
      targetHpBefore.set(String(tId), {
        tokenId: String(tId),
        name: doc?.name || t?.name || tActor?.name || '',
        before: Number(hpVal),
        max: Number(tActor?.system?.attributes?.hp?.max ?? 0),
      });
    }
  }

  const usageConfig = {
    consume: {
      spellSlot: consumeSpellSlot,
      resources: consumeResources,
      action: false,
    },
    create: {
      measuredTemplate: false,
    },
    ...(params.attackMode ? { attackMode: String(params.attackMode) } : (item.type === 'weapon' ? { attackMode: 'oneHanded' } : {})),
    ...(spellLevel !== null && spellLevel > 0 ? { spell: { slot: `spell${spellLevel}` } } : {}),
    ...(params.scaling !== undefined ? { scaling: params.scaling } : {}),
    ...(hasMidi ? {
      midiOptions: {
        targetsToUse: activeTargets,
        targetUuids,
        ...(spellLevel !== null && spellLevel > 0 ? { spellLevel } : {}),
        advantage,
        disadvantage,
        configureDialog: false,
        fastForward: true,
        fastForwardAttack: true,
        fastForwardDamage: true,
        fastForwardSet: true,
        autoRollAttack: true,
        autoRollDamage: params.autoRollDamage || 'onHit',
        noUseWarning: false,
        ...(templateUuid ? { templateUuid } : {}),
        workflowOptions: {
          targetConfirmation: 'none',
          fastForwardAttack: true,
          fastForwardDamage: true,
          fastForwardSet: true,
          autoFastAttack: true,
          autoFastDamage: true,
          autoRollAttack: true,
          autoRollDamage: params.autoRollDamage || 'onHit',
          advantage,
          disadvantage,
          ...(params.attackMode ? { versatile: params.attackMode === 'twoHanded' } : {}),
          ...(templateUuid ? { templateUuid } : {}),
        },
      },
    } : {}),
  };

  const defaultTimeout = hasMidi ? 18000 : 10000;
  const timeoutMs = Math.max(2000, Math.min(22000, Number(params.timeoutMs) || defaultTimeout));
  const beforeChat = game.messages?.size ?? 0;
  const beforeRes = snapshotActorResources(actor, item);
  const expectedItemTargets = (activity.consumption?.targets || []).filter((t) => t?.type === 'itemUses' && t?.target);

  // 针对 dnd5e 5.3.3 投掷武器/多攻击模式武器：在本次调用内精准拦截 preRollAttack/Damage 并强制跳过弹窗
  const skipHooks = [];
  const HooksApi = globalThis.Hooks;
  const shouldSkipDialogs = params.skipDialogs !== false;
  if (shouldSkipDialogs && HooksApi && typeof HooksApi.on === 'function') {
    const patchRollDialog = (rollConfig, dialogConfig) => {
      try {
        const subjectActorId = rollConfig?.subject?.actor?.id || rollConfig?.workflow?.actor?.id || null;
        if (subjectActorId && subjectActorId !== actor.id) return;
        if (dialogConfig) dialogConfig.configure = false;
        if (!rollConfig.attackMode && dialogConfig?.options?.attackModeOptions?.length) {
          rollConfig.attackMode = params.attackMode || dialogConfig.options.attackModeOptions[0]?.value || 'oneHanded';
        }
      } catch { /* ignore */ }
    };
    const hAtk = HooksApi.on('dnd5e.preRollAttack', patchRollDialog);
    const hDmg = HooksApi.on('dnd5e.preRollDamage', patchRollDialog);
    const hAtk2 = HooksApi.on('dnd5e.preRollAttackV2', patchRollDialog);
    const hDmg2 = HooksApi.on('dnd5e.preRollDamageV2', patchRollDialog);
    skipHooks.push(
      ['dnd5e.preRollAttack', hAtk],
      ['dnd5e.preRollDamage', hDmg],
      ['dnd5e.preRollAttackV2', hAtk2],
      ['dnd5e.preRollDamageV2', hDmg2]
    );
  }

  // 针对 midi-qol 13.0.61 上游 Bug (L24242→L24258 清空 templateUuids)：在 preItemRollV2 重新注入 templateUuid
  if (hasMidi && templateUuid && HooksApi && typeof HooksApi.on === 'function') {
    const injectTemplate = (ctx) => {
      try {
        const wf = ctx?.workflow || ctx;
        if (!wf || wf.actor?.id !== actor.id || wf.item?.id !== item.id) return;
        wf.templateUuid = templateUuid;
      } catch { /* ignore */ }
    };
    skipHooks.push(
      ['midi-qol.preItemRollV2', HooksApi.on('midi-qol.preItemRollV2', injectTemplate)],
      ['midi-qol.preambleComplete', HooksApi.on('midi-qol.preambleComplete', injectTemplate)]
    );
  }

  const notif = globalThis.ui?.notifications;
  const origWarn = notif && typeof notif.warn === 'function' ? notif.warn : null;
  const origError = notif && typeof notif.error === 'function' ? notif.error : null;
  if (origWarn) {
    notif.warn = function (...args) {
      capturedWarnings.push(String(args[0] ?? ''));
      return origWarn.apply(this, args);
    };
  }
  if (origError) {
    notif.error = function (...args) {
      capturedErrors.push(String(args[0] ?? ''));
      return origError.apply(this, args);
    };
  }

  let timer;
  let rollCompleteHookId = null;
  try {
    const engine = hasMidi ? 'midi-qol' : 'dnd5e';
    const invokePromise = hasMidi
      ? Promise.resolve(globalThis.MidiQOL.completeActivityUse(activity, usageConfig, { configure: false }, { create: params.chat !== false }))
      : Promise.resolve(activity.use(usageConfig, { configure: false }, { create: params.chat !== false }));
    invokePromise.catch(() => {});
    const racers = [
      invokePromise,
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          const e = new Error(`${engine} 执行超时（${timeoutMs}ms）：可能触发了未预期的交互窗口或画布未开启`);
          e.code = 'ACTIVITY_TIMEOUT';
          reject(e);
        }, timeoutMs);
      }),
    ];
    // 实测 midi-qol 13.0.61 在 waitForDamageApplication 下不会立即触发 postCleanup，监听 RollComplete 实现秒级返回完整 workflow
    if (hasMidi && HooksApi && typeof HooksApi.on === 'function') {
      racers.push(new Promise((resolve) => {
        rollCompleteHookId = HooksApi.on('midi-qol.RollComplete', (wf) => {
          if (wf && wf.actor?.id === actor.id && wf.item?.id === item.id) {
            setTimeout(() => resolve(wf), 150);
          }
        });
      }));
    }
    const outcome = await Promise.race(racers);

    const afterRes = snapshotActorResources(actor, item);
    const resourceDiff = diffActorResources(beforeRes, afterRes);
    const chatDelta = (game.messages?.size ?? beforeChat) - beforeChat;
    const workflow = hasMidi ? extractMidiWorkflowSummary(outcome) : null;
    let vanilla = null;
    if (!hasMidi && params.vanillaFallback !== false) {
      const targetTokens = Array.from(game.user?.targets ?? []);
      vanilla = await resolveVanillaAction({
        actor,
        item,
        activity,
        targetTokens,
        advantage,
        disadvantage,
        autoRollDamage: params.autoRollDamage || 'onHit',
        applyDamage: params.applyDamage !== false,
        chat: params.chat !== false,
      });
    }
    const fallbackHints = [];
    if (capturedWarnings.length > 0 || capturedErrors.length > 0) {
      fallbackHints.push('检测到 FVTT 警告/错误通知，建议核对资源是否已实际扣除并按描述手动接管。');
    }
    if (beforeRes.unresolvedTargets.length > 0) {
      fallbackHints.push(`存在未重绑定的耗用项 UUID: ${beforeRes.unresolvedTargets.join(', ')}（可调 gm.op rebind_consumptions 修复或手动 consume_uses）。`);
    }
    if (consumeSpellSlot && spellLevel > 0) {
      const slotDiff = resourceDiff.slots[`spell${spellLevel}`];
      if (!slotDiff || slotDiff.delta >= 0) {
        fallbackHints.push(`${spellLevel}环法术位未自动扣除，可调 player.update_state(spellSlotDelta: { "${spellLevel}": -1 }) 手动扣除。`);
      }
    }
    if (consumeResources && expectedItemTargets.length > 0 && Object.keys(resourceDiff.itemUses).length === 0) {
      fallbackHints.push('预期扣除的物品/特性充能未发生变化，可调 player.manage_item(op: "consume_uses", delta: -1) 手动扣除。');
    }
    if (chatDelta === 0) {
      fallbackHints.push('未生成聊天卡，可能需要使用 player.roll 与 player.request_check 手动接管结算。');
    }
    if (workflow && workflow.isHit === false && typeof workflow.attackTotal === "number" && Number.isFinite(workflow.attackTotal)) {
      const tgtTokens = Array.from(game.user?.targets ?? []);
      const hitByAc = tgtTokens.find((t) => {
        const ac = Number(t?.actor?.system?.attributes?.ac?.value);
        return Number.isFinite(ac) && ac > 0 && workflow.attackTotal >= ac;
      });
      if (hitByAc) {
        const ac = Number(hitByAc.actor.system.attributes.ac.value);
        fallbackHints.push(`Midi-QOL 标记 isHit=false，但攻击总值(${workflow.attackTotal}) >= 目标 ${hitByAc.name} AC(${ac})，疑似被反应弹窗拦截/超时误判；请核对聊天卡或请 DM 裁定，必要时用 player.roll 补骰伤害。`);
      }
    }

    return {
      ok: true,
      engine: vanilla ? 'vanilla-resolver' : engine,
      actorName: actor.name,
      itemId: item.id,
      itemName: item.name,
      itemType: item.type,
      matchedBy,
      candidates,
      activityId: activity._id || activity.id,
      activityType: activity.type,
      spellLevel,
      ...(prepInfo ? { spellPrepState: prepInfo.prepState } : {}),
      ...(unpreparedWarning ? { unpreparedWarning } : {}),
      ...(rangeWarning ? { rangeWarning } : {}),
      chatDelta,
      hasOutcome: Boolean(outcome),
      workflow,
      vanilla,
      damageTotal: workflow?.damageTotal ?? vanilla?.damageTotal ?? 0,
      warnings: capturedWarnings,
      errors: capturedErrors,
      resourceDiff,
      needsManualFallback: fallbackHints.length > 0 || Boolean(vanilla?.gmActionRequired),
      fallbackHints: vanilla?.gmActionRequired
        ? [...fallbackHints, '世界未启用 Midi-QOL（或当前为玩家身份），已走原生骰子结算并发送 GM 提醒卡片。']
        : fallbackHints,
      itemDescription: stripHtmlSummary(item.system?.description?.value, 280),
    };
  } catch (err) {
    const afterRes = snapshotActorResources(actor, item);
    const targetHpDiff = [];
    for (const t of activeTargets) {
      const doc = t?.document || t;
      const tId = String(doc?.id || t?.id || '');
      const snap = targetHpBefore.get(tId);
      if (!snap) continue;
      const tActor = doc?.actor || t?.actor;
      const afterHp = Number(tActor?.system?.attributes?.hp?.value ?? snap.before);
      targetHpDiff.push({
        tokenId: snap.tokenId,
        name: snap.name,
        before: snap.before,
        after: afterHp,
        delta: afterHp - snap.before,
        max: snap.max,
      });
    }
    const allMsgs = Array.from(game.messages?.values?.() ?? []);
    const recentChat = allMsgs
      .slice(-3)
      .map((m) => summarizeChatMessage(m, { viewerUserId: game.user?.id ?? null, isGM: Boolean(game.user?.isGM) }))
      .filter(Boolean);
    const isTimeout = err?.code === 'ACTIVITY_TIMEOUT';
    return {
      ok: false,
      engine: hasMidi ? 'midi-qol' : 'dnd5e',
      error: {
        code: err?.code || 'ACTIVITY_ERROR',
        message: err?.message || String(err),
      },
      actorName: actor.name,
      itemId: item.id,
      itemName: item.name,
      matchedBy,
      candidates,
      activityId: activity._id || activity.id,
      activityType: activity.type,
      chatDelta: (game.messages?.size ?? beforeChat) - beforeChat,
      workflow: null,
      targetHpDiff,
      recentChat,
      warnings: capturedWarnings,
      errors: capturedErrors,
      resourceDiff: diffActorResources(beforeRes, afterRes),
      needsManualFallback: true,
      fallbackHints: isTimeout
        ? ['等待 Midi-QOL 超时，已自动抓拍 recentChat 与 targetHpDiff；请先核对掷骰/扣血是否已生效，严禁盲目重掷。']
        : ['执行异常，请按 itemDescription 使用 player.roll / player.manage_item / player.update_state / player.request_check 手动接管。'],
      itemDescription: stripHtmlSummary(item.system?.description?.value, 280),
    };
  } finally {
    clearTimeout(timer);
    if (rollCompleteHookId !== null && HooksApi && typeof HooksApi.off === 'function') {
      try { HooksApi.off('midi-qol.RollComplete', rollCompleteHookId); } catch { /* ignore */ }
    }
    if (HooksApi && typeof HooksApi.off === 'function') {
      for (const [evName, hId] of skipHooks) {
        try { HooksApi.off(evName, hId); } catch { /* ignore */ }
      }
    }
    if (origWarn && notif) notif.warn = origWarn;
    if (origError && notif) notif.error = origError;
    if (params.clearTargetsAfter) {
      try { await handlePlayerTarget({ clear: true }); } catch { /* ignore */ }
    }
    if (autoTemplateDoc && params.keepTemplate !== true && scene?.deleteEmbeddedDocuments) {
      try { await scene.deleteEmbeddedDocuments('MeasuredTemplate', [autoTemplateDoc.id]); } catch { /* ignore */ }
    }
  }
}

/** player.target：全仿真锁定目标（有画布时走 Token.setTarget + broadcastActivity 显示屏幕锁定准星光标） */
function tokenCenterPx(t){if(!t)return null;if(t.center&&Number.isFinite(t.center.x)&&Number.isFinite(t.center.y))return{x:Math.round(t.center.x),y:Math.round(t.center.y)};const d=t.document||t,g=Number(globalThis.canvas?.scene?.grid?.size||100),x=Number(d.x??t.x??0)+Number(d.width??t.width??1)*g/2,y=Number(d.y??t.y??0)+Number(d.height??t.height??1)*g/2;return Number.isFinite(x)&&Number.isFinite(y)?{x:Math.round(x),y:Math.round(y)}:null;}
function broadcastCursorActivity(c,extra={}){try{if(!globalThis.canvas?.ready||typeof game.user?.broadcastActivity!=="function")return;const o={...extra};if(c&&Number.isFinite(c.x)&&Number.isFinite(c.y))o.cursor={x:Math.round(c.x),y:Math.round(c.y)};game.user.broadcastActivity(o);}catch{}}
export async function handlePlayerTarget(params = {}) {
  const rawIds = Array.isArray(params.tokenIds) ? params.tokenIds.map(String).filter(Boolean) : [];
  const clear = Boolean(params.clear) && rawIds.length === 0;
  const append = Boolean(params.append);
  const ids = clear ? [] : rawIds;
  const canvasTokens = globalThis.canvas?.tokens;
  const hasCanvasPlaceables = Boolean(canvasTokens && typeof canvasTokens.get === 'function' && globalThis.canvas?.ready);

  let mode = 'user-updateTokenTargets';
  let cursorPoint = null;
  if (hasCanvasPlaceables && game.user) {
    mode = 'canvas-setTarget';
    if (!append) {
      for (const oldTok of Array.from(game.user.targets ?? [])) {
        if (typeof oldTok?.setTarget === 'function') {
          oldTok.setTarget(false, { user: game.user, releaseOthers: false, groupSelection: false });
        }
      }
    }
    if (ids.length > 0) {
      let applied = 0;
      for (let i = 0; i < ids.length; i += 1) {
        const tok = canvasTokens.get(ids[i]);
        if (tok && typeof tok.setTarget === 'function') {
          tok.setTarget(true, {
            user: game.user,
            releaseOthers: !append && i === 0,
            groupSelection: i > 0 || append,
          });
          if (!cursorPoint) cursorPoint = tokenCenterPx(tok);
          applied += 1;
        }
      }
      if (applied === 0 && typeof game.user.updateTokenTargets === 'function') {
        game.user.updateTokenTargets(ids);
        mode = 'user-updateTokenTargets';
      }
    } else if (typeof game.user.updateTokenTargets === 'function') {
      game.user.updateTokenTargets([]);
    }
    broadcastCursorActivity(cursorPoint, { targets: Array.from(game.user.targets ?? []).map((t) => t.id) });
  } else if (typeof game.user?.updateTokenTargets === 'function') {
    game.user.updateTokenTargets(ids);
  } else {
    const err = new Error('当前环境不支持 updateTokenTargets / setTarget');
    err.code = 'UNSUPPORTED';
    throw err;
  }

  const finalTargets = Array.from(game.user?.targets ?? []);
  return {
    ok: true,
    mode,
    targetIds: finalTargets.map((t) => t.id),
    targetNames: finalTargets.map((t) => t.name || ''),
  };
}

/** player.get_chat_log：读取当前用户可见的最近聊天与 Midi 战报摘要（自动过滤他人密语） */
export async function handlePlayerGetChatLog(params = {}) {
  const limit = Math.max(1, Math.min(60, Number(params.limit) || 20));
  const viewerUserId = game.user?.id || null;
  const isGM = params.enforcePlayerView ? false : Boolean(game.user?.isGM);
  const all = Array.from(game.messages?.values?.() ?? []);
  const visible = [];
  for (let i = all.length - 1; i >= 0 && visible.length < limit; i -= 1) {
    const row = summarizeChatMessage(all[i], { viewerUserId, isGM });
    if (row) visible.push(row);
  }
  visible.reverse();
  return {
    ok: true,
    totalMessages: all.length,
    returned: visible.length,
    messages: visible,
  };
}

/** player.move_token：数据层移动 Token（绝不切换用户场景视图） */
export async function handlePlayerMoveToken(params = {}) {
  const { actor, tokenDoc, scene } = resolveActorAndToken(params);
  if (!scene || !tokenDoc) {
    const err = new Error('找不到目标 Token 或活跃场景');
    err.code = 'TOKEN_NOT_FOUND';
    throw err;
  }
  requireOwnerOrGm(actor || tokenDoc.actor);

  const gridSize = Number(scene.grid?.size || 100);
  const gridDistance = Number(scene.grid?.distance || 5);
  const snapToGrid = params.snapToGrid !== false;
  let newX = params.x !== undefined ? Number(params.x) : (params.gx !== undefined ? Number(params.gx) * gridSize : tokenDoc.x);
  let newY = params.y !== undefined ? Number(params.y) : (params.gy !== undefined ? Number(params.gy) * gridSize : tokenDoc.y);
  let alreadyInRange = false;
  let distanceToTargetFt = null;

  if (params.towardTokenId) {
    const targetTok = scene.tokens?.get?.(String(params.towardTokenId)) || null;
    if (!targetTok) {
      const err = new Error(`找不到目标 Token: ${params.towardTokenId}`);
      err.code = 'TARGET_TOKEN_NOT_FOUND';
      throw err;
    }
    const stopDistFt = params.stopDistanceFt !== undefined && Number.isFinite(Number(params.stopDistanceFt))
      ? Math.max(gridDistance, Number(params.stopDistanceFt))
      : gridDistance;
    const maxMoveFt = params.maxMoveFt !== undefined && Number.isFinite(Number(params.maxMoveFt))
      ? Math.max(0, Number(params.maxMoveFt))
      : null;

    const myGx = Math.round(Number(tokenDoc.x ?? 0) / gridSize);
    const myGy = Math.round(Number(tokenDoc.y ?? 0) / gridSize);
    const tgtGx = Math.round(Number(targetTok.x ?? 0) / gridSize);
    const tgtGy = Math.round(Number(targetTok.y ?? 0) / gridSize);
    const cheb = (ax, ay, bx, by) => Math.max(Math.abs(ax - bx), Math.abs(ay - by));
    const curDistGrid = cheb(myGx, myGy, tgtGx, tgtGy);
    const stopDistGrid = Math.max(1, Math.floor(stopDistFt / gridDistance));

    if (curDistGrid <= stopDistGrid) {
      newX = myGx * gridSize;
      newY = myGy * gridSize;
      alreadyInRange = true;
      distanceToTargetFt = curDistGrid * gridDistance;
    } else {
      const dx = tgtGx - myGx;
      const dy = tgtGy - myGy;
      const maxSteps = maxMoveFt !== null ? Math.floor(maxMoveFt / gridDistance) : curDistGrid;
      const needSteps = Math.max(0, curDistGrid - stopDistGrid);
      const steps = Math.min(needSteps, maxSteps);
      const scale = curDistGrid > 0 ? steps / curDistGrid : 0;
      let destGx = myGx + Math.round(dx * scale);
      let destGy = myGy + Math.round(dy * scale);
      if (destGx === tgtGx && destGy === tgtGy) {
        destGx -= Math.sign(dx);
        if (destGx === tgtGx) destGy -= Math.sign(dy);
      }
      newX = destGx * gridSize;
      newY = destGy * gridSize;
      distanceToTargetFt = cheb(destGx, destGy, tgtGx, tgtGy) * gridDistance;
    }
  } else if (snapToGrid && (params.x !== undefined || params.y !== undefined)) {
    newX = Math.round(newX / gridSize) * gridSize;
    newY = Math.round(newY / gridSize) * gridSize;
  }

  if (params.checkWalls) {
    const walls = Array.from(scene.walls?.values?.() ?? []).map((w) => ({
      c: Array.from(w.c || []),
      sight: w.sight ?? 20,
      move: w.move ?? 20,
      door: w.door ?? 0,
      ds: w.ds ?? 0,
      dir: w.dir ?? 0,
    }));
    const wPx = (tokenDoc.width ?? 1) * gridSize;
    const hPx = (tokenDoc.height ?? 1) * gridSize;
    const blocked = isLineOfSightBlocked(
      tokenDoc.x + wPx / 2,
      tokenDoc.y + hPx / 2,
      newX + wPx / 2,
      newY + hPx / 2,
      walls,
      'move'
    );
    if (blocked) {
      const err = new Error('目标路径被墙体或关闭的门阻挡');
      err.code = 'MOVE_BLOCKED_BY_WALL';
      throw err;
    }
  }

  const from = { x: tokenDoc.x, y: tokenDoc.y };
  const wPx = (tokenDoc.width ?? 1) * gridSize;
  const hPx = (tokenDoc.height ?? 1) * gridSize;
  const destCenter = { x: newX + wPx / 2, y: newY + hPx / 2 };
  broadcastCursorActivity(destCenter);
  await tokenDoc.update({ x: newX, y: newY });
  return {
    ok: true,
    sceneId: scene.id,
    tokenId: tokenDoc.id,
    from,
    to: { x: newX, y: newY },
    gridPos: { gx: Math.round(newX / gridSize), gy: Math.round(newY / gridSize) },
    ...(alreadyInRange ? { alreadyInRange: true } : {}),
    ...(distanceToTargetFt !== null ? { distanceToTargetFt } : {}),
    cursor: { x: Math.round(destCenter.x), y: Math.round(destCenter.y) },
  };
}

/** player.rest：原生短休 / 长休（跳过弹窗） */
export async function handlePlayerRest(params = {}) {
  const { actor } = resolveActorAndToken(params);
  if (!actor) {
    const err = new Error('找不到玩家角色');
    err.code = 'ACTOR_NOT_FOUND';
    throw err;
  }
  requireOwnerOrGm(actor);
  const kind = String(params.kind || 'short').toLowerCase();
  const chat = params.chat !== false;
  if (kind === 'long') {
    await actor.longRest({ dialog: false, chat });
  } else {
    await actor.shortRest({ dialog: false, chat });
  }
  return {
    ok: true,
    kind,
    actorId: actor.id,
    name: actor.name,
    hp: {
      value: actor.system?.attributes?.hp?.value ?? null,
      max: actor.system?.attributes?.hp?.max ?? null,
    },
  };
}

/** player.say：以角色身份发送聊天消息 */
export async function handlePlayerSay(params = {}) {
  const { actor } = resolveActorAndToken(params);
  const content = String(params.content || '').trim();
  if (!content) {
    const err = new Error('content 不能为空');
    err.code = 'MISSING_PARAM';
    throw err;
  }
  const msgData = {
    content,
    speaker: actor ? ChatMessage.getSpeaker({ actor }) : ChatMessage.getSpeaker(),
    flags: { 'fvtt-bridge': { fromBot: true } },
    ...(Array.isArray(params.whisperUserIds) && params.whisperUserIds.length > 0
      ? { whisper: params.whisperUserIds }
      : {}),
  };
  const created = await ChatMessage.create(msgData);
  return { ok: true, messageId: created?.id ?? null };
}

/** player.end_turn：结束当前回合（非 GM 严格校验是否轮到自己） */
export async function handlePlayerEndTurn(params = {}) {
  const combat = (params.combatId ? game.combats?.get?.(params.combatId) : null) || game.combat;
  if (!combat) {
    const err = new Error('当前没有进行中的战斗');
    err.code = 'NO_COMBAT';
    throw err;
  }

  const current = combat.combatant;
  if (!game.user?.isGM) {
    const myActorId = params.actorId || game.user?.character?.id || null;
    const ownsTurn = Boolean(
      current && (
        (myActorId && current.actorId === myActorId) ||
        current.isOwner === true ||
        current.actor?.isOwner === true
      )
    );
    if (!ownsTurn) {
      const err = new Error(`当前回合是「${current?.name || '他人'}」，不能替他人结束回合`);
      err.code = 'NOT_YOUR_TURN';
      throw err;
    }
  }

  const prev = { round: combat.round, turn: combat.turn, name: current?.name ?? '' };
  await combat.nextTurn();
  const skippedDefeated = [];
  if (game.user?.isGM) {
    const maxSkips = Math.max(0, Number(combat.combatants?.size ?? 0));
    for (let i = 0; i < maxSkips; i += 1) {
      const cur = combat.combatant;
      const curActor = cur?.actor;
      const curHp = Number(curActor?.system?.attributes?.hp?.value);
      const isDownNpc = Boolean(cur && curActor?.type === 'npc' && Number.isFinite(curHp) && curHp <= 0);
      if (!isDownNpc) break;
      if (!cur.defeated && typeof cur.update === 'function') {
        try { await cur.update({ defeated: true }); } catch { /* ignore */ }
      }
      skippedDefeated.push(cur.name || cur.id);
      await combat.nextTurn();
    }
  }
  const next = combat.combatant;
  return {
    ok: true,
    combatId: combat.id,
    previous: prev,
    round: combat.round,
    turn: combat.turn,
    nextActiveName: next?.name ?? '',
    nextActiveActorId: next?.actorId ?? null,
    ...(skippedDefeated.length > 0 ? { skippedDefeated } : {}),
  };
}

/** player.manage_item：装备/卸下、准备/取消准备法术、同调/取消同调、数量与剩余次数 */
export async function handlePlayerManageItem(params = {}) {
  const { actor } = resolveActorAndToken(params);
  if (!actor) {
    const err = new Error('找不到玩家角色');
    err.code = 'ACTOR_NOT_FOUND';
    throw err;
  }
  requireOwnerOrGm(actor);

  const { item } = matchItem(actor, params);
  if (!item) {
    const err = new Error(`找不到条目: ${params.itemId || params.itemName}`);
    err.code = 'ITEM_NOT_FOUND';
    throw err;
  }

  const op = String(params.op || '').trim().toLowerCase();
  let update = null;

  if (op === 'equip') update = { 'system.equipped': true };
  else if (op === 'unequip') update = { 'system.equipped': false };
  else if (op === 'prepare') update = { 'system.prepared': 1 };
  else if (op === 'unprepare') update = { 'system.prepared': 0 };
  else if (op === 'attune') update = { 'system.attuned': true };
  else if (op === 'unattune') update = { 'system.attuned': false };
  else if (op === 'set_quantity') {
    const q = Math.max(0, Number(params.value ?? 0));
    update = { 'system.quantity': Number.isFinite(q) ? q : 0 };
  } else if (op === 'set_uses') {
    const maxUses = Number(item.system?.uses?.max ?? 0);
    const remain = Math.max(0, Number(params.value ?? 0));
    const spent = maxUses > 0 ? Math.max(0, maxUses - remain) : Math.max(0, remain);
    update = { 'system.uses.spent': spent };
  } else if (op === 'consume_uses' || op === 'uses_delta') {
    const maxUses = Number(item.system?.uses?.max ?? 0);
    const curSpent = Number(item.system?.uses?.spent ?? 0);
    const delta = Number(params.delta ?? params.value ?? -1);
    const nextSpentRaw = Math.max(0, curSpent - (Number.isFinite(delta) ? delta : -1));
    const nextSpent = maxUses > 0 ? Math.min(maxUses, nextSpentRaw) : nextSpentRaw;
    update = { 'system.uses.spent': nextSpent };
  } else {
    const err = new Error(
      `未知 manage_item op: ${op}（仅支持 equip/unequip/prepare/unprepare/attune/unattune/set_quantity/set_uses/consume_uses；新建/修改/删除世界或角色物品、子职、特性请使用 document.upsert / document.delete 或 fvtt_document）`,
    );
    err.code = 'UNKNOWN_OP';
    throw err;
  }

  await item.update(update);
  const maxU = Number(item.system?.uses?.max ?? 0);
  const spentU = Number(item.system?.uses?.spent ?? 0);
  return {
    ok: true,
    op,
    actorId: actor.id,
    itemId: item.id,
    itemName: item.name,
    equipped: item.system?.equipped ?? null,
    prepared: item.system?.prepared ?? null,
    attuned: item.system?.attuned ?? null,
    quantity: item.system?.quantity ?? null,
    uses: item.system?.uses ? { max: maxU, spent: spentU, remaining: maxU > 0 ? Math.max(0, maxU - spentU) : null } : null,
  };
}

/** player.update_state：安全调整 HP/临时HP、开关状态效果、调整金币 */
export async function handlePlayerUpdateState(params = {}) {
  const { actor } = resolveActorAndToken(params);
  if (!actor) {
    const err = new Error('找不到玩家角色');
    err.code = 'ACTOR_NOT_FOUND';
    throw err;
  }
  requireOwnerOrGm(actor);

  const update = {};
  const hpObj = actor.system?.attributes?.hp || {};
  const maxHp = Number(hpObj.max ?? 0) + Number(hpObj.tempmax ?? 0);
  const curHp = Number(hpObj.value ?? 0);

  if (params.hpSet !== undefined) {
    const nextHp = maxHp > 0 ? Math.max(0, Math.min(maxHp, Number(params.hpSet))) : Math.max(0, Number(params.hpSet));
    update['system.attributes.hp.value'] = nextHp;
  } else if (params.hpDelta !== undefined) {
    const raw = curHp + Number(params.hpDelta);
    const nextHp = maxHp > 0 ? Math.max(0, Math.min(maxHp, raw)) : Math.max(0, raw);
    update['system.attributes.hp.value'] = nextHp;
  }

  if (params.tempHp !== undefined) {
    update['system.attributes.hp.temp'] = Math.max(0, Number(params.tempHp) || 0);
  }

  if (params.currencySet && typeof params.currencySet === 'object') {
    for (const unit of ['pp', 'gp', 'ep', 'sp', 'cp']) {
      if (params.currencySet[unit] !== undefined) {
        update[`system.currency.${unit}`] = Math.max(0, Number(params.currencySet[unit]) || 0);
      }
    }
  } else if (params.currencyDelta && typeof params.currencyDelta === 'object') {
    const cur = actor.system?.currency || {};
    for (const unit of ['pp', 'gp', 'ep', 'sp', 'cp']) {
      if (params.currencyDelta[unit] !== undefined) {
        update[`system.currency.${unit}`] = Math.max(0, Number(cur[unit] ?? 0) + Number(params.currencyDelta[unit] || 0));
      }
    }
  }

  const normalizeSlotKey = (k) => (k === 'pact' ? 'pact' : (/^[1-9]$/.test(String(k)) ? `spell${k}` : String(k)));
  if (params.spellSlotSet && typeof params.spellSlotSet === 'object') {
    for (const [k, rawVal] of Object.entries(params.spellSlotSet)) {
      const slotKey = normalizeSlotKey(k);
      const maxVal = Number(actor.system?.spells?.[slotKey]?.max ?? 0);
      const clamped = maxVal > 0 ? Math.max(0, Math.min(maxVal, Number(rawVal) || 0)) : Math.max(0, Number(rawVal) || 0);
      update[`system.spells.${slotKey}.value`] = clamped;
    }
  } else if (params.spellSlotDelta && typeof params.spellSlotDelta === 'object') {
    for (const [k, rawDelta] of Object.entries(params.spellSlotDelta)) {
      const slotKey = normalizeSlotKey(k);
      const curSlot = actor.system?.spells?.[slotKey] || {};
      const maxVal = Number(curSlot.max ?? 0);
      const rawNext = Number(curSlot.value ?? 0) + (Number(rawDelta) || 0);
      const clamped = maxVal > 0 ? Math.max(0, Math.min(maxVal, rawNext)) : Math.max(0, rawNext);
      update[`system.spells.${slotKey}.value`] = clamped;
    }
  }

  if (params.inspiration !== undefined) {
    update['system.attributes.inspiration'] = Boolean(params.inspiration);
  }

  if (Object.keys(update).length > 0) {
    await actor.update(update);
  }

  let statusResult = null;
  const removedEffects = [];
  if (params.dropConcentration === true) {
    if (typeof actor.endConcentration === 'function') {
      await actor.endConcentration();
    } else {
      const concEffects = Array.from(actor.effects?.values?.() ?? []).filter((e) => e.statuses?.has?.('concentrating'));
      if (concEffects.length > 0 && typeof actor.deleteEmbeddedDocuments === 'function') {
        await actor.deleteEmbeddedDocuments('ActiveEffect', concEffects.map((e) => e.id));
      }
    }
  }
  const wantClearReaction = params.clearReaction === true;
  const removeIdsSet = new Set(
    Array.isArray(params.removeEffectIds)
      ? params.removeEffectIds.map((x) => String(x || '').trim()).filter(Boolean)
      : [],
  );
  const removeNames = Array.isArray(params.removeEffectNames)
    ? params.removeEffectNames.map((x) => String(x || '').trim().toLowerCase()).filter(Boolean)
    : [];
  if (wantClearReaction || removeIdsSet.size > 0 || removeNames.length > 0) {
    const allEffs = Array.from(actor.effects?.values?.() ?? []);
    const matched = [];
    const seenIds = new Set();
    for (const e of allEffs) {
      if (!e || !e.id || seenIds.has(e.id)) continue;
      const eName = String(e.name || '').trim();
      const eNameLower = eName.toLowerCase();
      const isReaction = wantClearReaction && (
        e.id === 'dnd5ereaction000'
        || Boolean(e.statuses?.has?.('reaction'))
        || /已使用反应|reaction/i.test(eName)
      );
      const isById = removeIdsSet.has(e.id);
      const isByName = removeNames.some((n) => eNameLower === n || eNameLower.includes(n));
      if (isReaction || isById || isByName) {
        seenIds.add(e.id);
        matched.push({ id: e.id, name: eName });
      }
    }
    if (matched.length > 0 && typeof actor.deleteEmbeddedDocuments === 'function') {
      await actor.deleteEmbeddedDocuments('ActiveEffect', matched.map((m) => m.id));
      removedEffects.push(...matched);
    }
  }
  const rawToggleStatus = params.toggleStatus ?? params.status;
  if (rawToggleStatus) {
    const statusId = String(rawToggleStatus).trim();
    const opts = params.statusActive !== undefined ? { active: Boolean(params.statusActive) } : {};
    if (typeof actor.toggleStatusEffect === 'function') {
      const toggled = await actor.toggleStatusEffect(statusId, opts);
      statusResult = { statusId, active: Boolean(toggled) };
    }
  }

  const slotsOut = {};
  for (const k of SLOT_KEYS) {
    const s = actor.system?.spells?.[k];
    if (Number(s?.max || 0) > 0) slotsOut[k] = { value: Number(s?.value || 0), max: Number(s.max) };
  }

  return {
    ok: true,
    actorId: actor.id,
    name: actor.name,
    hp: {
      value: actor.system?.attributes?.hp?.value ?? null,
      max: actor.system?.attributes?.hp?.max ?? null,
      temp: actor.system?.attributes?.hp?.temp ?? 0,
    },
    spells: slotsOut,
    inspiration: Boolean(actor.system?.attributes?.inspiration),
    currency: actor.system?.currency ?? null,
    status: statusResult,
    removedEffects,
  };
}

/** player.request_check：发送结构化豁免/检定请求卡到公屏（LLM 手动接管迫使目标豁免） */
export async function handlePlayerRequestCheck(params = {}) {
  const { actor, scene } = resolveActorAndToken(params);
  const sourceName = String(params.sourceName || '未知特性/法术').trim();
  const checkType = String(params.checkType || 'save').toLowerCase();
  const key = String(params.key || '').trim();
  const dc = params.dc !== undefined && params.dc !== null ? Number(params.dc) : null;
  const onSave = String(params.onSave || '').trim();
  const note = String(params.note || '').trim();

  const targets = Array.isArray(params.targetNames) ? params.targetNames.map(String).filter(Boolean) : [];
  if (Array.isArray(params.targetIds) && scene?.tokens) {
    for (const tid of params.targetIds) {
      const t = scene.tokens.get(tid);
      if (t?.name && !targets.includes(t.name)) targets.push(t.name);
    }
  }

  let damageRoll = null;
  if (params.damageFormula) {
    if (params.rollDamage) {
      const r = new Roll(String(params.damageFormula));
      await r.evaluate();
      damageRoll = { formula: r.formula, total: r.total };
    } else {
      damageRoll = { formula: String(params.damageFormula), total: null };
    }
  }

  const labelMap = { save: '豁免', skill: '技能检定', ability: '属性检定' };
  const onSaveMap = { half: '成功减半', none: '成功无伤' };
  const lines = [
    `<p><strong>【手动接管 · ${sourceName}】</strong> ${labelMap[checkType] || '检定'}请求</p>`,
    `<ul>`,
    targets.length > 0 ? `<li><strong>目标</strong>：${targets.join('、')}</li>` : '',
    `<li><strong>要求</strong>：${key ? key.toUpperCase() + ' ' : ''}${labelMap[checkType] || checkType}${dc !== null ? ` DC ${dc}` : ''}</li>`,
    damageRoll
      ? `<li><strong>伤害</strong>：${damageRoll.total !== null ? `<b>${damageRoll.total}</b>（${damageRoll.formula}）` : damageRoll.formula}${params.damageType ? ` ${params.damageType}` : ''}${onSaveMap[onSave] ? `，${onSaveMap[onSave]}` : ''}</li>`
      : '',
    note ? `<li><strong>说明</strong>：${note}</li>` : '',
    `</ul>`,
    `<p style="opacity:0.75;font-size:12px;">请 GM / 目标玩家完成豁免与伤害结算。</p>`,
  ].filter(Boolean).join('');

  const created = await ChatMessage.create({
    content: lines,
    speaker: actor ? ChatMessage.getSpeaker({ actor }) : ChatMessage.getSpeaker(),
  });

  return {
    ok: true,
    messageId: created?.id ?? null,
    sourceName,
    targets,
    checkType,
    key,
    dc,
    damageRoll,
  };
}

/** player.logout：优雅断开桥接并登出 Foundry 会话，避免服务端残留幽灵在线态 */
export async function handlePlayerLogout() {
  setTimeout(() => {
    try {
      globalThis.game?.fvttBridge?.disconnect?.();
    } catch { /* ignore */ }
    try {
      if (typeof globalThis.game?.logOut === 'function') {
        globalThis.game.logOut();
        return;
      }
      void fetch('/join', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'action=logout',
      }).catch(() => {});
    } catch { /* ignore */ }
  }, 150);
  return { ok: true, loggedOut: true };
}

/**
 * canvas.screenshot：截取当前战场画布（#board），大地图自动聚焦战斗/活跃单位，小地图居中适配全图。
 * 严格遵守玩家视野与战争迷雾（非 GM 或 enforcePlayerView=true 时不聚焦隐藏 Token）。
 */
export async function handleCanvasScreenshot(params = {}) {
  const game = globalThis.game;
  const canvas = globalThis.canvas;
  if (!canvas?.ready || !canvas?.scene) {
    const err = new Error('当前未开启真实画布（canvas 未就绪），请先进入跑团模式（join_ttrpg）。');
    err.code = 'CANVAS_NOT_READY';
    throw err;
  }
  const scene = canvas.scene;
  const gridSize = Math.max(10, Number(scene.grid?.size || 100));
  const dims = canvas.dimensions || {};
  const sceneRect = dims.sceneRect || {
    x: Number(dims.sceneX ?? 0),
    y: Number(dims.sceneY ?? 0),
    width: Number(dims.sceneWidth ?? scene.width ?? 1440),
    height: Number(dims.sceneHeight ?? scene.height ?? 900),
  };
  const boardEl = globalThis.document?.getElementById?.('board') || canvas.app?.canvas || canvas.app?.view;
  const viewW = Math.max(320, Number(boardEl?.clientWidth || globalThis.window?.innerWidth || 1440));
  const viewH = Math.max(240, Number(boardEl?.clientHeight || globalThis.window?.innerHeight || 900));

  const enforcePlayer = params.enforcePlayerView !== false || !game?.user?.isGM;
  const allTokens = Array.from(scene.tokens?.values?.() ?? []).filter((t) => !(enforcePlayer && t.hidden));
  const focusIds = Array.isArray(params.focusTokenIds) ? new Set(params.focusTokenIds.map(String)) : null;

  let focusTokens = [];
  if (focusIds && focusIds.size > 0) {
    focusTokens = allTokens.filter((t) => focusIds.has(String(t.id)));
  } else if (params.actorId) {
    focusTokens = allTokens.filter((t) => String(t.actorId) === String(params.actorId));
  }
  if (focusTokens.length === 0) {
    const combat = game?.combat || game?.combats?.active;
    if (combat?.combatants?.size) {
      const cTokenIds = new Set(Array.from(combat.combatants.values()).map((c) => String(c.tokenId || '')));
      focusTokens = allTokens.filter((t) => cTokenIds.has(String(t.id)));
    }
  }
  if (focusTokens.length === 0) {
    focusTokens = allTokens;
  }

  const reqMode = String(params.mode || 'auto').toLowerCase();
  const sceneGridW = sceneRect.width / gridSize;
  const sceneGridH = sceneRect.height / gridSize;
  const isSmallScene = sceneGridW <= 26 && sceneGridH <= 26;
  const mode = reqMode === 'full' ? 'full' : reqMode === 'combat' ? 'combat' : (isSmallScene || focusTokens.length === 0 ? 'full' : 'combat');

  const prevView = canvas.scene?._viewPosition ? { ...canvas.scene._viewPosition } : null;
  let targetX = sceneRect.x + sceneRect.width / 2;
  let targetY = sceneRect.y + sceneRect.height / 2;
  let targetScale = Math.min(viewW / Math.max(1, sceneRect.width), viewH / Math.max(1, sceneRect.height)) * 0.92;
  targetScale = Math.max(0.2, Math.min(1.5, targetScale));

  if (mode === 'combat' && focusTokens.length > 0) {
    const marginPx = Math.max(1, Math.min(8, Number(params.marginGrids ?? 3))) * gridSize;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const t of focusTokens) {
      const x1 = Number(t.x ?? 0);
      const y1 = Number(t.y ?? 0);
      const x2 = x1 + Math.max(1, Number(t.width ?? 1)) * gridSize;
      const y2 = y1 + Math.max(1, Number(t.height ?? 1)) * gridSize;
      if (x1 < minX) minX = x1;
      if (y1 < minY) minY = y1;
      if (x2 > maxX) maxX = x2;
      if (y2 > maxY) maxY = y2;
    }
    const boxW = Math.max(gridSize * 6, (maxX - minX) + marginPx * 2);
    const boxH = Math.max(gridSize * 6, (maxY - minY) + marginPx * 2);
    targetX = (minX + maxX) / 2;
    targetY = (minY + maxY) / 2;
    targetScale = Math.min(viewW / boxW, viewH / boxH) * 0.9;
    targetScale = Math.max(0.35, Math.min(1.35, targetScale));
  }

  if (typeof canvas.animatePan === 'function') {
    await canvas.animatePan({ x: targetX, y: targetY, scale: targetScale, duration: 0 });
  }
  try { canvas.perception?.update?.({ refreshVision: true, refreshLighting: true }); } catch {}
  await new Promise((r) => {
    let d = false; const f = () => { if (!d) { d = true; r(); } };
    setTimeout(f, 180);
    if (typeof globalThis.requestAnimationFrame === 'function') {
      globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(f));
    }
  });
  const isDark = (el) => {
    try {
      const doc = globalThis.document; if (!doc || !el?.width || !el?.height) return false;
      const c = doc.createElement('canvas'); c.width = 32; c.height = 18;
      const ctx = c.getContext('2d', { willReadFrequently: true }); if (!ctx) return false;
      ctx.drawImage(el, 0, 0, 32, 18);
      const px = ctx.getImageData(0, 0, 32, 18).data;
      let lit = 0; for (let i = 0; i < px.length; i += 4) if (px[i] > 10 || px[i+1] > 10 || px[i+2] > 10) lit++;
      return lit < 6;
    } catch { return false; }
  };
  const syncRender = () => {
    if (canvas.app?.renderer?.render && canvas.stage) canvas.app.renderer.render(canvas.stage);
    else if (typeof canvas.app?.render === 'function') canvas.app.render();
  };
  const quality = Math.max(0.4, Math.min(0.95, Number(params.quality ?? 0.8)));
  let dataUrl = '';
  const captureOnce = async () => {
    let dark = false;
    if (boardEl?.toDataURL) {
      try {
        syncRender(); dark = isDark(boardEl);
        const u = boardEl.toDataURL('image/jpeg', quality);
        if (u && u.length >= 1000 && !dark) return { url: u, dark: false };
        if (u) dataUrl = u;
      } catch {}
    }
    const ex = canvas.app?.renderer?.extract;
    if (ex) {
      try {
        syncRender();
        const out = typeof ex.canvas === 'function' ? ex.canvas(canvas.stage) : null;
        if (out?.toDataURL) {
          const d2 = isDark(out); const u2 = out.toDataURL('image/jpeg', quality);
          if (u2 && u2.length >= 1000 && (!d2 || !dataUrl)) return { url: u2, dark: d2 };
        }
      } catch {}
      if (typeof ex.base64 === 'function') {
        try { const u3 = await ex.base64(canvas.stage, 'image/jpeg', quality); if (u3?.length >= 1000) return { url: u3, dark: false }; }
        catch { try { const u4 = await ex.base64({ target: canvas.stage, format: 'jpg', quality }); if (u4?.length >= 1000) return { url: u4, dark: false }; } catch {} }
      }
    }
    return { url: dataUrl, dark };
  };
  let cap = await captureOnce();
  if (cap.dark) { await new Promise((r) => setTimeout(r, 400)); cap = await captureOnce(); }
  dataUrl = cap.url || dataUrl;
  if (params.restoreView === true && prevView && typeof canvas.animatePan === 'function') {
    try { await canvas.animatePan({ ...prevView, duration: 0 }); } catch { /* ignore */ }
  }
  if (!dataUrl || !dataUrl.includes('base64,')) {
    const err = new Error('无法从画布提取截图数据（WebGL 缓冲区为空）。');
    err.code = 'SCREENSHOT_EMPTY';
    throw err;
  }
  const dataBase64 = dataUrl.slice(dataUrl.indexOf('base64,') + 7);
  return {
    ok: true,
    mimeType: 'image/jpeg',
    dataBase64,
    sizeBytes: Math.floor((dataBase64.length * 3) / 4),
    width: viewW,
    height: viewH,
    mode,
    sceneName: scene.name,
    scale: Number(targetScale.toFixed(3)),
    focusedTokens: focusTokens.map((t) => t.name).slice(0, 20),
  };
}
