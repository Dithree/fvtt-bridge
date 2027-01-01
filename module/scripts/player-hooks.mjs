/**
 * 通用事件总线：监听 Foundry 核心事件与可选自动化模块钩子，向 Bridge Hub 推送。
 * 通过函数标记去重，避免热加载时钩子堆积。
 * 为后续 QQ-Bot / 外部玩家客户端预留，无需改动模块架构。
 */
import {
  closeLiveReactionDialog,
  parsePromptFromChatMessage,
  recordPrompt,
  registerLiveReactionDialog,
} from './handlers/player-prompts.mjs';

const INSTALLED_FLAG = Symbol.for('fvtt-bridge.hooks-installed');

function stripChatHtml(raw, maxLen = 1200) {
  return String(raw || '')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/<[^>\n]*$/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

export function installPlayerHooks(emitEvent, debug = () => false) {
  const HooksApi = globalThis.Hooks;
  if (!HooksApi || typeof HooksApi.on !== 'function') return false;
  if (globalThis[INSTALLED_FLAG]) return true;
  globalThis[INSTALLED_FLAG] = true;

  const send = (event, payload) => {
    try {
      emitEvent(event, payload);
    } catch (err) {
      if (debug()) console.warn('[fvtt-bridge] emitEvent failed:', event, err);
    }
  };

  HooksApi.on('updateCombat', (combat, changed) => {
    if (!combat) return;
    if (changed.turn !== undefined || changed.round !== undefined) {
      const active = combat.combatant;
      const prevId = combat.previous?.combatantId ?? null;
      const prev = prevId ? combat.combatants?.get?.(prevId) ?? null : null;
      const myCharId = globalThis.game?.user?.character?.id ?? null;
      const isOwnedByMe = (c) => {
        if (!c) return false;
        if (myCharId && c.actorId === myCharId) return true;
        return Boolean(c.actor?.isOwner && !globalThis.game?.user?.isGM);
      };
      const payload = {
        combatId: combat.id,
        round: combat.round,
        turn: combat.turn,
        combatantId: active?.id ?? null,
        actorId: active?.actorId ?? null,
        tokenId: active?.tokenId ?? null,
        name: active?.name ?? '',
        isMine: isOwnedByMe(active),
        previousCombatantId: prev?.id ?? null,
        previousActorId: prev?.actorId ?? null,
        previousTokenId: prev?.tokenId ?? null,
        previousName: prev?.name ?? '',
        previousIsMine: isOwnedByMe(prev),
      };
      send('combat.turn_change', payload);
      if (myCharId && active?.actorId === myCharId) {
        send('combat.my_turn', payload);
      }
    }
  });

  HooksApi.on('createChatMessage', (msg) => {
    if (!msg) return;
    const prompt = parsePromptFromChatMessage(msg);
    if (prompt) {
      const stored = recordPrompt(prompt);
      if (stored) send('prompt.requested', stored);
    }
    send('chat.message', {
      id: msg.id,
      speaker: msg.speaker || {},
      authorId: msg.author?.id ?? null,
      authorName: msg.author?.name ?? '',
      content: stripChatHtml(msg.content, 1200),
      rolls: (msg.rolls || []).map((r) => ({ formula: r.formula, total: r.total })),
      isWhisper: Array.isArray(msg.whisper) && msg.whisper.length > 0,
    });
  });

  HooksApi.on('updateActor', (actor, changes) => {
    const hpChange = changes?.system?.attributes?.hp;
    if (!actor || !hpChange) return;
    send('actor.hp_change', {
      actorId: actor.id,
      name: actor.name,
      hp: {
        value: actor.system?.attributes?.hp?.value ?? null,
        max: actor.system?.attributes?.hp?.max ?? null,
        temp: actor.system?.attributes?.hp?.temp ?? 0,
      },
      delta: hpChange,
    });
  });

  // 可选 midi-qol 钩子（未安装时静默不触发）
  HooksApi.on('midi-qol.RollComplete', (workflow) => {
    if (!workflow) return;
    send('midi.roll_complete', {
      workflowId: workflow.id ?? null,
      itemName: workflow.item?.name ?? '',
      actorId: workflow.actor?.id ?? null,
      tokenId: workflow.token?.id ?? null,
      attackTotal: workflow.attackTotal ?? workflow.attackRoll?.total ?? null,
      isCritical: Boolean(workflow.isCritical),
      isFumble: Boolean(workflow.isFumble),
      hitCount: workflow.hitTargets?.size ?? 0,
      failedSaveCount: workflow.failedSaves?.size ?? 0,
      damageTotal: workflow.damageTotal ?? null,
    });
  });

  // 拦截 midi-qol 实时反应弹窗（ReactionDialog / ApplicationV2）
  HooksApi.on('renderReactionDialog', (app) => {
    const stored = registerLiveReactionDialog(app);
    if (stored) send('prompt.requested', stored);
  });

  HooksApi.on('closeReactionDialog', (app) => {
    const promptId = closeLiveReactionDialog(app);
    if (promptId) send('prompt.closed', { promptId, source: 'midi-qol-reaction' });
  });

  HooksApi.on('canvasReady', () => {
    send('scene.ready', {
      sceneId: globalThis.canvas?.scene?.id ?? null,
      sceneName: globalThis.canvas?.scene?.name ?? null,
    });
  });

  return true;
}
