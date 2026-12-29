/**
 * DM 检定/豁免请求与 midi-qol 实时反应弹窗（ReactionDialog）统一拦截队列。
 * 最多保留 50 条记录，并通过 emitEvent('prompt.requested') 实时推给 Hub SSE。
 */
import { handlePlayerRoll } from './player-actions.mjs';

const MAX_PROMPTS = 50;
/** @type {Array<object>} */
const promptQueue = [];
/** @type {Map<string, any>} promptId -> live ReactionDialog app 实例 */
const liveReactionApps = new Map();
/** @type {WeakMap<object, string>} app -> promptId */
const appToPromptId = new WeakMap();

export function recordPrompt(prompt) {
  if (!prompt || !prompt.promptId) return null;
  if (promptQueue.some((p) => p.promptId === prompt.promptId)) return null;
  const stored = {
    ...prompt,
    status: 'pending',
    createdAt: Date.now(),
    respondedAt: null,
    result: null,
  };
  promptQueue.push(stored);
  if (promptQueue.length > MAX_PROMPTS) {
    const removed = promptQueue.splice(0, promptQueue.length - MAX_PROMPTS);
    for (const r of removed) liveReactionApps.delete(r.promptId);
  }
  return stored;
}

/** 拦截 midi-qol ReactionDialog（ApplicationV2）渲染事件并入队 */
export function registerLiveReactionDialog(app) {
  if (!app || typeof app !== 'object') return null;
  const existingId = appToPromptId.get(app);
  if (existingId) return null;

  const opts = app.options || {};
  const actor = opts.actor || null;
  const activities = Array.isArray(opts.activities) ? opts.activities : [];
  const promptId = `midi-react-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

  const choices = activities.map((act) => ({
    key: act.uuid || act._id || act.id || '',
    itemName: act.item?.name || act.itemName || '',
    activityName: act.name || act.type || '',
    activityType: act.type || '',
  }));

  const stored = recordPrompt({
    promptId,
    source: 'midi-qol-reaction',
    kind: 'reaction',
    key: 'reaction',
    dc: null,
    timeoutSec: opts.timeout ?? null,
    targetActorIds: actor?.id ? [actor.id] : [],
    targetTokenIds: [],
    choices,
    raw: {
      title: opts.title || actor?.name || '反应询问',
      content: String(opts.content || '').slice(0, 600),
    },
  });

  if (stored) {
    liveReactionApps.set(promptId, app);
    appToPromptId.set(app, promptId);
  }
  return stored;
}

/** ReactionDialog 关闭或超时时释放引用并标记过期 */
export function closeLiveReactionDialog(app) {
  if (!app || typeof app !== 'object') return null;
  const promptId = appToPromptId.get(app);
  if (!promptId) return null;
  liveReactionApps.delete(promptId);
  appToPromptId.delete(app);

  const p = promptQueue.find((x) => x.promptId === promptId);
  if (p && p.status === 'pending') {
    p.status = 'expired';
    p.respondedAt = Date.now();
  }
  return promptId;
}

export function getPendingPrompts({ actorId = null, tokenId = null, includeResponded = false } = {}) {
  return promptQueue.filter((p) => {
    if (!includeResponded && p.status !== 'pending') return false;
    if (!actorId && !tokenId) return true;
    if (Array.isArray(p.targetActorIds) && p.targetActorIds.length > 0) {
      if (actorId && p.targetActorIds.includes(actorId)) return true;
      if (tokenId && Array.isArray(p.targetTokenIds) && p.targetTokenIds.includes(tokenId)) return true;
      return false;
    }
    return true;
  });
}

/** 从 ChatMessage 提取 monks-tokenbar 与 epic-rolls-5e 的请求结构（未知结构返回 null） */
export function parsePromptFromChatMessage(msg) {
  const mtb = msg?.flags?.['monks-tokenbar'];
  if (mtb && typeof mtb === 'object') {
    const rawRoll = String(mtb.roll || mtb.request || mtb.key || '');
    if (rawRoll || mtb.tokens || mtb.requests) {
      let kind = 'save';
      let key = '';
      const m = rawRoll.match(/^(save|skill|ability):([a-z]+)$/i);
      if (m) {
        kind = m[1].toLowerCase();
        key = m[2].toLowerCase();
      } else if (rawRoll) {
        key = rawRoll.toLowerCase();
      }

      const tokens = Array.isArray(mtb.tokens) ? mtb.tokens : [];
      return {
        promptId: `mtb-${msg.id}`,
        source: 'monks-tokenbar',
        messageId: msg.id,
        kind,
        key,
        dc: mtb.dc ?? null,
        targetTokenIds: tokens.map((t) => t?.id || t?.tokenId).filter(Boolean),
        targetActorIds: tokens.map((t) => t?.actorId).filter(Boolean),
        raw: { roll: rawRoll, flavor: mtb.flavor || '' },
      };
    }
  }

  const epic = msg?.flags?.['epic-rolls-5e'];
  if (epic && typeof epic === 'object') {
    const rollType = String(epic.type || epic.rollType || epic.kind || 'save').toLowerCase();
    const key = String(epic.key || epic.ability || epic.skill || '').toLowerCase();
    const actors = Array.isArray(epic.actors) ? epic.actors : [];
    return {
      promptId: `epic-${msg.id}`,
      source: 'epic-rolls-5e',
      messageId: msg.id,
      kind: ['save', 'skill', 'ability'].includes(rollType) ? rollType : 'save',
      key,
      dc: epic.dc ?? null,
      targetTokenIds: Array.isArray(epic.tokens) ? epic.tokens.filter(Boolean) : [],
      targetActorIds: actors.map((a) => (typeof a === 'string' ? a : a?.id || a?.actorId)).filter(Boolean),
      raw: { title: epic.title || epic.name || '' },
    };
  }

  return null;
}

export async function handlePlayerPrompts(params = {}) {
  return {
    total: promptQueue.length,
    pending: getPendingPrompts({
      actorId: params.actorId || null,
      tokenId: params.tokenId || null,
      includeResponded: Boolean(params.includeResponded),
    }),
  };
}

export async function handlePlayerRespondPrompt(params = {}) {
  const promptId = String(params.promptId || '').trim();
  const prompt = promptQueue.find((p) => p.promptId === promptId);
  if (!prompt) {
    const err = new Error(`找不到检定/反应请求: ${promptId}`);
    err.code = 'PROMPT_NOT_FOUND';
    throw err;
  }

  // 处理 midi-qol 实时反应弹窗
  if (prompt.source === 'midi-qol-reaction') {
    const app = liveReactionApps.get(promptId);
    if (!app) {
      prompt.status = 'expired';
      const err = new Error(`反应弹窗已关闭或超时: ${promptId}`);
      err.code = 'PROMPT_EXPIRED';
      throw err;
    }

    const choice = params.choice;
    const isDecline = choice === false || choice === null || choice === undefined
      || ['none', 'skip', 'no', 'decline', ''].includes(String(choice).trim().toLowerCase());

    if (isDecline) {
      liveReactionApps.delete(promptId);
      appToPromptId.delete(app);
      prompt.status = 'declined';
      prompt.respondedAt = Date.now();
      if (typeof app.close === 'function') await app.close();
      return { ok: true, promptId, source: 'midi-qol-reaction', action: 'declined' };
    }

    const q = String(choice).trim().toLowerCase();
    const matched = (prompt.choices || []).find((c) =>
      String(c.key).toLowerCase() === q ||
      String(c.itemName).toLowerCase() === q ||
      String(c.activityName).toLowerCase() === q
    ) || (prompt.choices || []).find((c) =>
      String(c.itemName).toLowerCase().includes(q) ||
      String(c.activityName).toLowerCase().includes(q)
    );

    if (!matched) {
      const err = new Error(`未在反应选项中找到匹配项: ${choice}`);
      err.code = 'REACTION_CHOICE_NOT_FOUND';
      err.details = { choices: prompt.choices };
      throw err;
    }

    liveReactionApps.delete(promptId);
    appToPromptId.delete(app);
    prompt.status = 'responded';
    prompt.respondedAt = Date.now();
    prompt.result = { chosen: matched };

    if (typeof app.options?.callback === 'function') {
      await app.options.callback(app, { key: matched.key });
    }
    return {
      ok: true,
      promptId,
      source: 'midi-qol-reaction',
      action: 'responded',
      chosen: matched,
    };
  }

  // 处理常规 monks-tokenbar / epic-rolls-5e 检定请求
  const rollRes = await handlePlayerRoll({
    actorId: params.actorId,
    tokenId: params.tokenId,
    kind: params.kind || prompt.kind || 'save',
    key: params.key || prompt.key || 'dex',
    advantage: Boolean(params.advantage),
    disadvantage: Boolean(params.disadvantage),
  });

  prompt.status = 'responded';
  prompt.respondedAt = Date.now();
  prompt.result = rollRes;
  return {
    ok: true,
    promptId,
    roll: rollRes,
    dc: prompt.dc,
    passed: prompt.dc !== null && rollRes.total !== null ? rollRes.total >= Number(prompt.dc) : null,
  };
}
