/**
 * 通用 FVTT SSE 事件瘦身与反应安全双层投递中间件（零第三方依赖，平台无关）。
 * 解决外部 AI-PL Bot 常见痛点：
 * - 自回声与重复消息去重；
 * - 丢弃重复 HP 更新卡片，压缩战斗统计/重复子射线卡片进被动缓冲；
 * - 保留首张敌方法术卡（不漏法术反制/护盾术反应窗口）；
 * - 过滤 Midi-QOL 纯豁免哨兵值（attackTotal <= -99）与无豁免误报；
 * - 说话人标签格式化为「角色（用户名）」；
 * - combat.turn_change 附带精简网格坐标并过滤自身 end_turn 空转唤醒；
 * - combat.my_turn / prompt.requested / chat.wake / 传奇动作窗口即时必醒。
 */
const MAX_PASSIVE_LINES = 24;
const MAX_SEEN_CHAT_IDS = 128;

function cleanInline(s) {
  return String(s ?? '').replace(/\s+/g, ' ').trim();
}

function stripHtmlShort(s, maxLen = 220) {
  return String(s ?? '')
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

export function extractSpeakerName(payload = {}) {
  const rawSpeaker = payload.speaker;
  if (typeof rawSpeaker === 'string') {
    const s = rawSpeaker.trim();
    if (s) return s;
  } else if (rawSpeaker && typeof rawSpeaker === 'object') {
    const alias = rawSpeaker.alias;
    if (typeof alias === 'string' && alias.trim()) return alias.trim();
  }
  for (const key of ['alias', 'authorName', 'userName']) {
    const v = payload[key];
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return '';
}

/** 若玩家/GM 选中了怪物 Token 发言（alias ≠ authorName），自动标成「角色名（账号名）」防止认错发言人。 */
export function formatSpeakerLabel(payload = {}) {
  const speaker = extractSpeakerName(payload);
  const author = cleanInline(payload.authorName ?? payload.userName ?? '');
  if (
    speaker
    && author
    && !speaker.toLowerCase().includes(author.toLowerCase())
    && !author.toLowerCase().includes(speaker.toLowerCase())
    && !/\[ai\]/i.test(speaker)
  ) {
    return `${speaker}（${author}）`;
  }
  return speaker || author || '某人';
}

export function summarizeSystemCard(payload = {}, content = '') {
  const rawType = String(payload.cardType ?? '').trim().toLowerCase();
  const isHp = payload.isHpUpdateCard === true || /^(?:HP\s*更新|HP\s*Update)(?:\s|[-:：]|$)/i.test(content);
  if (isHp || rawType === 'hp_update') {
    return { cardType: 'hp_update', shortText: '' };
  }
  if (/combat\s*stats|fight\s*#\d+|被击败的敌人/i.test(content)) {
    return { cardType: 'combat_stats', shortText: content.slice(0, 64) };
  }
  const titleRaw = cleanInline(payload.cardTitle ?? '');
  const fallbackHead = cleanInline(content.split(/[·•\n。]/)[0] ?? content).slice(0, 32);
  const title = (titleRaw || fallbackHead).slice(0, 36);
  const lvlMatch = content.match(/(\d+\s*环|戏法)/);
  const isDamage = rawType === 'damage' || /伤害\s*→|damage\s*→/i.test(content);
  if (isDamage) {
    return { cardType: 'damage', shortText: content.slice(0, 48) };
  }
  const isSpell = rawType === 'spell' || Boolean(lvlMatch) || /\d+(?:st|nd|rd|th)-level|cantrip/i.test(content);
  if (isSpell) {
    const label = lvlMatch && !title.includes(lvlMatch[1]) ? `${title}(${lvlMatch[1].replace(/\s+/g, '')})` : title;
    return { cardType: 'spell', shortText: `施放 ${label}` };
  }
  if (rawType === 'feat' || /特性|feat/i.test(content)) {
    return { cardType: 'feat', shortText: title };
  }
  return { cardType: 'other', shortText: title };
}

export function createFvttEventDigest({
  onImmediate = () => {},
  onDigest = () => {},
  selfUserNames = [],
  debounceMs = 3000,
  repeatSpellTtlMs = 20_000,
  selfEchoTtlMs = 15_000,
  selfEndTurnTtlMs = 6_000,
  digestDedupMs = 10_000,
  getLegendaryState = () => null,
  resetLegendaryActions = () => {},
  now = () => Date.now(),
} = {}) {
  const selfNamesLower = new Set(
    (Array.isArray(selfUserNames) ? selfUserNames : [selfUserNames])
      .map((s) => cleanInline(s).toLowerCase())
      .filter(Boolean),
  );
  const seenChatIds = new Set();
  const seenChatQueue = [];
  const recentSpellCards = new Map();
  const recentDigestAt = new Map();
  let recentSelfActions = [];
  let lastSelfEndTurnAt = 0;
  let passiveLines = [];
  let digestLines = [];
  let digestTimer = null;
  let unsubs = [];

  function setSelfUserNames(names = []) {
    selfNamesLower.clear();
    for (const n of Array.isArray(names) ? names : [names]) {
      const lower = cleanInline(n).toLowerCase();
      if (lower) selfNamesLower.add(lower);
    }
  }

  function isSelfPayload(payload) {
    if (payload?.fromBot === true) return true;
    const author = cleanInline(payload?.authorName ?? payload?.userName ?? '').toLowerCase();
    return Boolean(author && selfNamesLower.has(author));
  }

  function markSeenChatId(id) {
    const clean = cleanInline(id);
    if (!clean) return true;
    if (seenChatIds.has(clean)) return false;
    seenChatIds.add(clean);
    seenChatQueue.push(clean);
    if (seenChatQueue.length > MAX_SEEN_CHAT_IDS) {
      const dropped = seenChatQueue.shift();
      if (dropped) seenChatIds.delete(dropped);
    }
    return true;
  }

  function pushPassiveLine(line) {
    const cleanLine = cleanInline(line);
    if (!cleanLine) return;
    if (passiveLines[passiveLines.length - 1] === cleanLine) return;
    passiveLines.push(cleanLine);
    if (passiveLines.length > MAX_PASSIVE_LINES) {
      passiveLines.splice(0, passiveLines.length - MAX_PASSIVE_LINES);
    }
  }

  function drainPassiveLines() {
    if (passiveLines.length === 0) return [];
    const out = passiveLines;
    passiveLines = [];
    return out;
  }

  function emitImmediate(eventName, text, payload) {
    const background = drainPassiveLines();
    const finalText = background.length > 0 ? `${text}\n[期间背景] ${background.join('；')}` : text;
    try {
      onImmediate({ event: eventName, text: finalText, payload, background });
    } catch { /* 隔离外部回调异常 */ }
  }

  function flush() {
    if (digestTimer) {
      clearTimeout(digestTimer);
      digestTimer = null;
    }
    if (!digestLines.length) return null;
    const background = drainPassiveLines();
    const lines = digestLines;
    digestLines = [];
    const allLines = [...background, ...lines];
    const text = `[FVTT 战况（内部参考，禁直报数值）]\n${allLines.map((x) => `- ${x}`).join('\n')}`;
    const result = { lines, background, text };
    try {
      onDigest(result);
    } catch { /* 隔离外部回调异常 */ }
    return result;
  }

  function queueDigest(line) {
    const cleanLine = cleanInline(line);
    if (!cleanLine) return;
    const nowTs = now();
    const prevTs = recentDigestAt.get(cleanLine);
    if (prevTs !== undefined && nowTs - prevTs < digestDedupMs) return;
    recentDigestAt.set(cleanLine, nowTs);
    if (recentDigestAt.size > 64) {
      for (const [k, ts] of recentDigestAt) {
        if (nowTs - ts > digestDedupMs * 3) recentDigestAt.delete(k);
      }
    }
    digestLines.push(cleanLine);
    if (digestLines.length > 8) digestLines.splice(0, digestLines.length - 8);
    if (digestTimer) return;
    if (debounceMs <= 0) {
      flush();
      return;
    }
    digestTimer = setTimeout(() => {
      digestTimer = null;
      flush();
    }, debounceMs);
    digestTimer.unref?.();
  }

  function recordSelfAction({ actorId = '', tokenId = '' } = {}) {
    const nowTs = now();
    recentSelfActions.push({
      actorId: cleanInline(actorId),
      tokenId: cleanInline(tokenId),
      at: nowTs,
    });
    if (recentSelfActions.length > 16) recentSelfActions.splice(0, recentSelfActions.length - 16);
  }

  function recordSelfEndTurn() {
    lastSelfEndTurnAt = now();
  }

  function handleEvent(eventName, envelope = {}) {
    const payload = envelope?.payload && typeof envelope.payload === 'object' ? envelope.payload : (envelope || {});

    if (eventName === 'chat.wake') {
      if (isSelfPayload(payload)) return { action: 'ignored_self' };
      const content = stripHtmlShort(payload.content ?? payload.text ?? '');
      if (!content) return { action: 'ignored_empty' };
      if (!markSeenChatId(payload.id)) return { action: 'ignored_dup' };
      const speaker = extractSpeakerName(payload) || '玩家';
      emitImmediate('chat.wake', `[FVTT 聊天框消息] ${speaker}：${content}`, payload);
      return { action: 'immediate', event: 'chat.wake' };
    }

    if (eventName === 'combat.my_turn') {
      const round = payload.round ?? '?';
      const actorName = cleanInline(payload.actorName ?? payload.name ?? '你') || '你';
      const laBefore = getLegendaryState();
      if (laBefore && (!actorName || actorName.includes(laBefore.actorName) || laBefore.actorName.includes(actorName))) {
        resetLegendaryActions();
      }
      const la = getLegendaryState();
      const laNote = la && la.max > 0 ? `（传奇动作已重置为 ${la.remaining}/${la.max} 点）` : '';
      emitImmediate(
        'combat.my_turn',
        `[FVTT 必醒·轮到你的回合] 第 ${round} 轮，当前行动角色：${actorName}${laNote}。`,
        payload,
      );
      return { action: 'immediate', event: 'combat.my_turn' };
    }

    if (eventName === 'prompt.requested') {
      const title = cleanInline(payload.title ?? payload.label ?? payload.promptType ?? '检定/反应请求') || '检定/反应请求';
      const desc = stripHtmlShort(payload.description ?? payload.content ?? '');
      emitImmediate('prompt.requested', `[FVTT 必醒·DM/模块请求] ${title}${desc ? `：${desc}` : ''}`, payload);
      return { action: 'immediate', event: 'prompt.requested' };
    }

    if (eventName === 'chat.message') {
      if (isSelfPayload(payload)) return { action: 'ignored_self' };
      if (!markSeenChatId(payload.id)) return { action: 'ignored_dup' };
      const speakerLabel = formatSpeakerLabel(payload);
      const content = stripHtmlShort(payload.content ?? payload.text ?? '');
      const parts = [];
      if (Array.isArray(payload.rolls)) {
        for (const item of payload.rolls) {
          if (!item || typeof item !== 'object') continue;
          const formula = typeof item.formula === 'string' ? item.formula.trim() : '';
          const total = item.total !== undefined && item.total !== null ? String(item.total) : '';
          if (formula && total) parts.push(`${formula}=${total}`);
          else if (formula || total) parts.push(formula || total);
        }
      }
      const rollText = parts.length ? `[骰果: ${parts.join(', ')}]` : '';
      if (!content && !rollText) return { action: 'ignored_empty' };

      const isSystemCard = payload.isSystemCard === true || /^(?:HP\s*更新|HP\s*Update)(?:\s|[-:：]|$)/i.test(content);
      if (isSystemCard) {
        const { cardType, shortText } = summarizeSystemCard(payload, content);
        if (cardType === 'hp_update') return { action: 'dropped_hp_update' };
        const line = `卡片 · ${speakerLabel}：${[shortText, rollText].filter(Boolean).join(' ')}`;
        if (cardType === 'combat_stats' || cardType === 'feat' || cardType === 'other' || cardType === 'damage') {
          pushPassiveLine(line);
          return { action: 'passive', cardType };
        }
        if (cardType === 'spell') {
          const spellKey = `${speakerLabel}|${shortText.replace(/\(\d+环\)/, '').trim().toLowerCase()}`;
          const nowTs = now();
          const lastAt = recentSpellCards.get(spellKey);
          recentSpellCards.set(spellKey, nowTs);
          if (recentSpellCards.size > 32) {
            for (const [k, ts] of recentSpellCards) {
              if (nowTs - ts > repeatSpellTtlMs * 2) recentSpellCards.delete(k);
            }
          }
          if (lastAt !== undefined && nowTs - lastAt < repeatSpellTtlMs) {
            pushPassiveLine(line);
            return { action: 'passive', cardType: 'spell_repeat' };
          }
          queueDigest(line);
          return { action: 'digest', cardType: 'spell' };
        }
      }

      queueDigest(`聊天 · ${speakerLabel}：${[content, rollText].filter(Boolean).join(' ')}`);
      return { action: 'digest', event: 'chat.message' };
    }

    if (eventName === 'midi.roll_complete') {
      const evActorId = cleanInline(payload.actorId ?? '');
      const evTokenId = cleanInline(payload.tokenId ?? '');
      const nowTs = now();
      recentSelfActions = recentSelfActions.filter((x) => nowTs - x.at < selfEchoTtlMs);
      const isSelfEcho = (evActorId || evTokenId) && recentSelfActions.some(
        (x) => (evTokenId && x.tokenId === evTokenId) || (evActorId && x.actorId === evActorId),
      );
      if (isSelfEcho) return { action: 'ignored_self_echo' };

      const itemName = cleanInline(payload.itemName ?? payload.name ?? '动作') || '动作';
      const actorName = cleanInline(payload.actorName ?? '');
      const atkRaw = payload.attackTotal;
      const attackTotal = typeof atkRaw === 'number' && Number.isFinite(atkRaw) && atkRaw > -99
        ? `命中值 ${atkRaw}`
        : '';
      const isCritical = payload.isCritical === true ? '【重击】' : '';
      const isFumble = payload.isFumble === true ? '【大失败】' : '';
      const hitCount = Number(payload.hitCount ?? 0);
      const hitText = Number.isFinite(hitCount) && hitCount > 0 ? `命中 ${hitCount} 目标` : '';
      const failedSaveCount = Number(payload.failedSaveCount ?? 0);
      const failedSaveText = payload.hasSave !== false && Number.isFinite(failedSaveCount) && failedSaveCount > 0
        ? `${failedSaveCount} 目标豁免失败`
        : '';
      const damageTotal = payload.damageTotal !== undefined && payload.damageTotal !== null ? `伤害 ${payload.damageTotal}` : '';
      const extras = [attackTotal, isCritical, isFumble, hitText, failedSaveText, damageTotal].filter(Boolean);
      queueDigest(`战报 · ${actorName ? `${actorName} ` : ''}${itemName}${extras.length ? ` ${extras.join(' ')}` : ''}`);
      return { action: 'digest', event: 'midi.roll_complete' };
    }

    if (eventName === 'combat.turn_change') {
      const round = payload.round ?? '?';
      const name = cleanInline(payload.name ?? payload.actorName ?? '');
      const prevName = cleanInline(payload.previousName ?? '');
      const prevIsMine = payload.previousIsMine === true;
      const isMine = payload.isMine === true;
      const activeActorType = cleanInline(payload.activeActorType ?? '').toLowerCase();
      const nowTs = now();

      const la = getLegendaryState();
      let laTriggered = false;
      if (la && la.remaining > 0 && prevName && !prevIsMine) {
        laTriggered = true;
        emitImmediate(
          'legendary.window',
          `[FVTT 必醒·传奇动作窗口] 「${prevName}」刚结束回合（第 ${round} 轮 → 下一位：${name || '未知'}）。「${la.actorName}」剩余传奇动作 ${la.remaining}/${la.max} 点。`,
          payload,
        );
      }

      if (isMine || (name && selfNamesLower.has(name.toLowerCase()))) {
        return { action: laTriggered ? 'immediate_legendary' : 'ignored_self_turn' };
      }

      let posText = '';
      if (Array.isArray(payload.tokens) && payload.tokens.length > 0) {
        const coords = payload.tokens
          .filter((t) => t && typeof t === 'object' && !t.defeated)
          .slice(0, 8)
          .map((t) => {
            const tn = cleanInline(t.name ?? '').slice(0, 10);
            return tn && t.gx !== undefined && t.gy !== undefined ? `${tn}(${t.gx},${t.gy})` : '';
          })
          .filter(Boolean);
        if (coords.length > 0) posText = ` | 坐标: ${coords.join(' ')}`;
      }
      const line = `回合推进 · 第 ${round} 轮${prevName ? `（${prevName} 结束）` : ''} → 当前行动：${name || '未知角色'}${posText}`;

      const isOwnEndTurnEcho = lastSelfEndTurnAt > 0
        && nowTs - lastSelfEndTurnAt < selfEndTurnTtlMs
        && activeActorType !== 'npc';
      if (isOwnEndTurnEcho) {
        pushPassiveLine(line);
        return { action: 'passive', event: 'combat.turn_change' };
      }
      queueDigest(line);
      return { action: 'digest', event: 'combat.turn_change' };
    }

    if (eventName === 'actor.hp_change') {
      const name = cleanInline(payload.name ?? '角色') || '角色';
      const hp = payload.hp;
      if (hp && typeof hp.value === 'number') {
        queueDigest(`血量变化 · ${name} HP ${hp.value}/${hp.max ?? '?'}${hp.temp ? ` (+${hp.temp} 临时)` : ''}${hp.value === 0 ? ' 【0 HP/倒地】' : ''}`);
        return { action: 'digest', event: 'actor.hp_change' };
      }
      return { action: 'ignored_empty' };
    }

    return { action: 'ignored_unknown' };
  }

  function attachToBot(bot) {
    detach();
    const events = ['chat.wake', 'chat.message', 'combat.my_turn', 'combat.turn_change', 'prompt.requested', 'midi.roll_complete', 'actor.hp_change'];
    unsubs = events.map((ev) => bot.on(ev, (payload) => handleEvent(ev, payload)));
    return detach;
  }

  function detach() {
    for (const u of unsubs) {
      try { u(); } catch { /* ignore */ }
    }
    unsubs = [];
  }

  function destroy() {
    detach();
    if (digestTimer) {
      clearTimeout(digestTimer);
      digestTimer = null;
    }
    passiveLines = [];
    digestLines = [];
  }

  return {
    handleEvent,
    attachToBot,
    detach,
    flush,
    destroy,
    recordSelfAction,
    recordSelfEndTurn,
    setSelfUserNames,
    getPassiveLines: () => [...passiveLines],
    getDigestLines: () => [...digestLines],
  };
}
