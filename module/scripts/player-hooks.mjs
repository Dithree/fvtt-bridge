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

export function parseWakeKeywords(raw) {
  if (Array.isArray(raw)) {
    return [...new Set(raw.map((s) => String(s || '').trim()).filter(Boolean))];
  }
  return [...new Set(
    String(raw ?? '')
      .split(/[,，;\n]+/)
      .map((s) => s.trim())
      .filter(Boolean),
  )];
}

export function matchWakeKeyword(text, keywords) {
  const clean = String(text || '').trim();
  if (!clean || !Array.isArray(keywords) || keywords.length === 0) return null;
  const lower = clean.toLowerCase();
  for (const kw of keywords) {
    const trimmed = String(kw || '').trim();
    if (!trimmed) continue;
    if (lower.includes(trimmed.toLowerCase())) return trimmed;
  }
  return null;
}

export function isSystemChatCard(msg) {
  if (!msg || typeof msg !== 'object') return false;
  const flags = msg.flags && typeof msg.flags === 'object' ? msg.flags : {};
  if (flags['midi-qol'] || flags.dnd5e?.roll || flags.dnd5e?.item || flags.dnd5e?.use || flags.dnd5e?.activity) {
    return true;
  }
  const rawContent = String(msg.content || '');
  return /class=["'][^"']*(?:dnd5e|midi-qol|chat-card|item-card)/i.test(rawContent);
}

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

export function installPlayerHooks(emitEvent, debug = () => false, options = {}) {
  const HooksApi = globalThis.Hooks;
  if (!HooksApi || typeof HooksApi.on !== 'function') return false;
  if (globalThis[INSTALLED_FLAG] && !options.force) return true;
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
      const sc = combat.scene || globalThis.game?.scenes?.active || globalThis.canvas?.scene || null;
      const gSize = Number(sc?.grid?.size || 100);
      const gDist = Number(sc?.grid?.distance || 5);
      const defeatedTokenIds = new Set(
        Array.from(combat.combatants?.values?.() ?? [])
          .filter((c) => Boolean(c.defeated))
          .map((c) => c.tokenId)
          .filter(Boolean),
      );
      const tokens = Array.from(sc?.tokens?.values?.() ?? [])
        .slice(0, 12)
        .map((t) => {
          const hp = t.actor?.system?.attributes?.hp;
          return {
            id: t.id,
            name: t.name ?? '',
            x: t.x ?? 0,
            y: t.y ?? 0,
            gx: Math.round(Number(t.x ?? 0) / gSize),
            gy: Math.round(Number(t.y ?? 0) / gSize),
            hp: hp?.value ?? null,
            maxHp: hp?.max ?? null,
            defeated: defeatedTokenIds.has(t.id),
          };
        });
      const payload = {
        combatId: combat.id,
        round: combat.round,
        turn: combat.turn,
        combatantId: active?.id ?? null,
        actorId: active?.actorId ?? null,
        tokenId: active?.tokenId ?? null,
        name: active?.name ?? '',
        activeActorType: active?.actor?.type ?? null,
        isMine: isOwnedByMe(active),
        previousCombatantId: prev?.id ?? null,
        previousActorId: prev?.actorId ?? null,
        previousTokenId: prev?.tokenId ?? null,
        previousName: prev?.name ?? '',
        previousIsMine: isOwnedByMe(prev),
        gridSize: gSize,
        gridDistance: gDist,
        tokens,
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
    const content = stripChatHtml(msg.content, 1200);
    const rolls = (msg.rolls || []).map((r) => ({ formula: r.formula, total: r.total }));
    const fromBot = Boolean(msg.flags?.['fvtt-bridge']?.fromBot);
    const isSystemCard = isSystemChatCard(msg);
    const authorIsGM = Boolean(msg.author?.isGM);
    const isHpUpdateCard = Boolean(
      isSystemCard && /^(?:HP\s*更新|HP\s*Update)(?:\s|[-:：]|$)/i.test(content)
    );
    let cardType = null;
    let cardTitle = null;
    if (isSystemCard) {
      const flaggedItemName = msg.flags?.dnd5e?.use?.itemName
        || msg.flags?.['midi-qol']?.itemName
        || msg.flags?.dnd5e?.item?.name
        || '';
      const rawTitle = String(flaggedItemName || content.split(/\s+[·•\n]\s*|\s{2,}/)[0] || content).trim();
      cardTitle = rawTitle.slice(0, 40);
      if (isHpUpdateCard) cardType = 'hp_update';
      else if (/伤害\s*→|damage\s*→/i.test(content)) cardType = 'damage';
      else if (/\d+\s*环|戏法|cantrip|\d+(?:st|nd|rd|th)-level/i.test(content)) cardType = 'spell';
      else if (/特性|feat/i.test(content)) cardType = 'feat';
      else cardType = 'other';
    }

    send('chat.message', {
      id: msg.id,
      speaker: msg.speaker || {},
      authorId: msg.author?.id ?? null,
      authorName: msg.author?.name ?? '',
      authorIsGM,
      content,
      rolls,
      isWhisper: Array.isArray(msg.whisper) && msg.whisper.length > 0,
      fromBot,
      isSystemCard,
      isHpUpdateCard,
      ...(cardType ? { cardType } : {}),
      ...(cardTitle ? { cardTitle } : {}),
    });

    if (!fromBot && !isSystemCard && rolls.length === 0 && content) {
      let wakeCfg;
      try {
        wakeCfg = typeof options.getWakeConfig === 'function'
          ? options.getWakeConfig()
          : {
              keywords: parseWakeKeywords(globalThis.game?.settings?.get?.('fvtt-bridge', 'chatWakeKeywords') ?? '@ai'),
              gmOnly: Boolean(globalThis.game?.settings?.get?.('fvtt-bridge', 'chatWakeGmOnly')),
            };
      } catch {
        wakeCfg = { keywords: ['@ai'], gmOnly: false };
      }
      const keywords = parseWakeKeywords(wakeCfg?.keywords);
      const gmOnly = Boolean(wakeCfg?.gmOnly);
      if ((!gmOnly || authorIsGM) && keywords.length > 0) {
        const matchedKeyword = matchWakeKeyword(content, keywords);
        if (matchedKeyword) {
          send('chat.wake', {
            id: msg.id,
            speaker: msg.speaker || {},
            authorId: msg.author?.id ?? null,
            authorName: msg.author?.name ?? '',
            authorIsGM,
            content,
            matchedKeyword,
            worldId: globalThis.game?.world?.id ?? '',
          });
        }
      }
    }
  });

  HooksApi.on('updateActor', (actor, changes) => {
    const hpChange = changes?.system?.attributes?.hp;
    if (!actor || !hpChange) return;
    send('actor.hp_change', {
      actorId: actor.id,
      actorType: actor.type ?? null,
      tokenId: actor.token?.id ?? null,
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
    const hasSave = Boolean(
      workflow.hasSave
      || workflow.saveDC
      || workflow.activity?.type === 'save'
      || workflow.item?.system?.save?.ability
      || workflow.saveItem
    );
    const targetNames = Array.from(workflow.targets ?? [])
      .slice(0, 4)
      .map((t) => t?.name || t?.document?.name || '')
      .filter(Boolean);
    send('midi.roll_complete', {
      workflowId: workflow.id ?? null,
      itemName: workflow.item?.name ?? '',
      actorId: workflow.actor?.id ?? null,
      actorName: workflow.actor?.name ?? '',
      actorType: workflow.actor?.type ?? '',
      tokenId: workflow.token?.id ?? null,
      targetNames,
      attackTotal: workflow.attackTotal ?? workflow.attackRoll?.total ?? null,
      isCritical: Boolean(workflow.isCritical),
      isFumble: Boolean(workflow.isFumble),
      hitCount: workflow.hitTargets?.size ?? 0,
      hasSave,
      failedSaveCount: hasSave ? (workflow.failedSaves?.size ?? 0) : 0,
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
