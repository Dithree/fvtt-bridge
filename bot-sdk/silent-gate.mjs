/**
 * silent-gate.mjs — 静默守卫与消息合并省钱模块（默认开启，所有参数集中在 .env）。
 *
 * 复刻古宫花核心省钱机制：
 * 1. 直通关键词（@ / .aipl / 轮到你 / 先攻 / 豁免等）零开销直接放行；
 * 2. 普通群聊先过廉价模型的静默守卫（SILENT_GATE_MODEL，提示词可配置），
 *    仅当确实需要 AI-PL 插话或行动时才唤醒昂贵的主对话模型；
 * 3. 滚动静默合并器（SilentWakeScheduler）：群聊连发消息自动合并成 1 次唤醒，
 *    语义 `投递时刻 = min(首条 + maxWaitMs, 末条 + delayMs)`。
 */
import { existsSync, readFileSync } from 'node:fs';

export const DEFAULT_SILENT_GATE_PROMPT = [
  '你是群聊静默守卫（省钱过滤器）。判断最新群消息是否需要桌游 AI 助手/AI-PL 发言。',
  '以下情况输出 REPLY：有人直接呼叫/提问助手、DM 要求检定/豁免/行动、轮到助手角色回合、有人询问 D&D 规则或查书、或明显在等助手接话。',
  '以下情况输出 SILENT：群友之间的日常闲聊、与助手无关的刷屏/表情包、DM 正在单独和别的玩家结算且未涉及助手。',
  '严格只输出 JSON：{"decision":"REPLY"|"SILENT","reason":"不超过15字的简短理由"}。',
].join('\n');

export function resolveSilentGatePrompt({ prompt = '', promptFile = '' } = {}) {
  if (promptFile && existsSync(promptFile)) {
    const txt = readFileSync(promptFile, 'utf8').trim();
    if (txt) return txt;
  }
  if (prompt && String(prompt).trim()) return String(prompt).trim();
  return DEFAULT_SILENT_GATE_PROMPT;
}

/**
 * 评估一条消息是否放行唤醒主模型。
 */
export async function evaluateSilentGate({
  message = '',
  recentContext = [],
  addressed = false,
  enabled = true,
  alwaysPassKeywords = ['@', 'aipl', '轮到你', '先攻', '豁免', '检定', '回合'],
  prompt = '',
  promptFile = '',
  llmConfig = null,
  fetchImpl = globalThis.fetch,
  timeoutMs = 8000,
} = {}) {
  const text = String(message || '').trim();
  if (!enabled) {
    return { pass: true, decision: 'REPLY', stage: 'disabled', reason: '静默守卫已关闭' };
  }
  if (addressed) {
    return { pass: true, decision: 'REPLY', stage: 'addressed', reason: '直接提及/指令调用' };
  }
  const lower = text.toLowerCase();
  for (const kw of alwaysPassKeywords || []) {
    const k = String(kw || '').trim().toLowerCase();
    if (k && lower.includes(k)) {
      return { pass: true, decision: 'REPLY', stage: 'keyword', reason: `命中直通关键词「${kw}」` };
    }
  }

  // 若未配置网关密钥，安全放行（不误杀）
  if (!llmConfig?.apiBase || !llmConfig?.apiKey || !llmConfig?.model || typeof fetchImpl !== 'function') {
    return { pass: true, decision: 'REPLY', stage: 'no_llm_fallback', reason: '未配置静默守卫模型，默认放行' };
  }

  const sysPrompt = resolveSilentGatePrompt({ prompt, promptFile });
  const endpoint = `${String(llmConfig.apiBase).replace(/\/+$/, '')}/chat/completions`;
  const userContent = recentContext.length > 0
    ? `最近消息：\n${recentContext.slice(-5).join('\n')}\n\n最新消息：${text}`
    : `最新消息：${text}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), Math.max(2000, Number(timeoutMs) || 8000));
  try {
    const resp = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${llmConfig.apiKey}`,
      },
      body: JSON.stringify({
        model: llmConfig.model,
        temperature: 0,
        max_tokens: 80,
        messages: [
          { role: 'system', content: sysPrompt },
          { role: 'user', content: userContent },
        ],
      }),
      signal: controller.signal,
    });
    if (!resp.ok) {
      return { pass: true, decision: 'REPLY', stage: 'http_fallback', reason: `守卫 HTTP ${resp.status}，默认放行` };
    }
    const data = await resp.json();
    const raw = String(data?.choices?.[0]?.message?.content || '').trim();
    const m = raw.match(/\{[\s\S]*\}/);
    if (m) {
      const parsed = JSON.parse(m[0]);
      const decision = String(parsed.decision || '').toUpperCase() === 'SILENT' ? 'SILENT' : 'REPLY';
      return {
        pass: decision === 'REPLY',
        decision,
        stage: 'llm_gate',
        model: llmConfig.model,
        reason: String(parsed.reason || ''),
      };
    }
    const isSilent = /\bSILENT\b/i.test(raw) && !/\bREPLY\b/i.test(raw);
    return {
      pass: !isSilent,
      decision: isSilent ? 'SILENT' : 'REPLY',
      stage: 'llm_gate_text',
      model: llmConfig.model,
      reason: raw.slice(0, 40),
    };
  } catch (err) {
    return { pass: true, decision: 'REPLY', stage: 'error_fallback', reason: `守卫异常(${err?.message || 'timeout'})，默认放行` };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 滚动静默合并调度器：把群聊连续消息合并为 1 次唤醒。
 * 投递时刻 = min(首条 + maxWaitMs, 末条 + delayMs)
 */
export function createSilentWakeScheduler({ delayMs = 15000, maxWaitMs = 120000, onFire } = {}) {
  let timer = null;
  let firstAt = null;
  let buffer = [];

  function flushNow() {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    const batch = buffer;
    buffer = [];
    firstAt = null;
    if (batch.length > 0 && typeof onFire === 'function') {
      onFire(batch);
    }
  }

  function push(item) {
    const now = Date.now();
    if (firstAt === null) firstAt = now;
    buffer.push(item);

    if (timer) clearTimeout(timer);
    const remainingMax = maxWaitMs > 0 ? Math.max(0, firstAt + maxWaitMs - now) : delayMs;
    const wait = Math.min(delayMs, remainingMax);
    if (wait <= 0) {
      flushNow();
      return;
    }
    timer = setTimeout(flushNow, wait);
  }

  function cancel() {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    buffer = [];
    firstAt = null;
  }

  return {
    push,
    flushNow,
    cancel,
    pendingCount: () => buffer.length,
  };
}
