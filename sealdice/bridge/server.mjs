#!/usr/bin/env node
/**
 * fvtt-bridge -- 海豹骰（SealDice）本地 HTTP 桥 + 静默守卫 + 战场截图 + 独立 AI-PL 对话入口
 * ---------------------------------------------------------------------------
 * 监听 127.0.0.1:8788（与查书桥 8787 错开），提供：
 * - GET  /health               查看桥状态、全部开关（人设/脑口分离/多群隔离/静默守卫/战场截图/集群规则）与网关状态
 * - GET  /tools                返回 20 个 fvtt_bot_* 工具 JSON Schema（供 aiplugin4 自动注册）
 * - POST /call                 执行指定 fvtt_bot_* 工具（走安全隔离玩家通道）
 * - POST /screenshot           截取 FVTT 战场快照并缓存为可被海豹 CQ 码直接访问的 JPEG URL / Base64
 * - GET  /screenshot/:id.jpg   供海豹骰 [CQ:image,file=http://127.0.0.1:8788/screenshot/:id.jpg] 直接拉取
 * - POST /aipl/gate            调用静默守卫评估群消息是否需要唤醒主模型（省钱过滤）
 * - POST /aipl/chat            完整 AI-PL 对话入口（3 层人设 + 脑口分离 + 多群隔离 + 静默守卫 + 先查笔记再查书 + 工具循环）
 * - POST /aipl/reset           清空当前群/全局对话记忆
 * - POST /aipl/tactics         为当前作用域追加/查看怪物或角色战术卡
 */
import http from 'node:http';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadUnifiedConfig } from '../../bot-sdk/env-config.mjs';
import { buildPortableSystemPrompt, splitBrainAndMouth, createScopedStore } from '../../bot-sdk/persona-runtime.mjs';
import { evaluateSilentGate } from '../../bot-sdk/silent-gate.mjs';
import { FVTT_PLAYER_TOOLS, callFvttPlayerTool } from '../../mcp-server/player-tool-specs.mjs';

const PKG = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
const VERSION = PKG.version || '1.4.0';
const MAX_BODY = 2 * 1024 * 1024;
const MAX_CACHED_SHOTS = 12;

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (c) => {
      total += c.length;
      if (total > MAX_BODY) {
        reject(new Error('请求体超过 2MB 上限'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8').trim();
        resolve(raw ? JSON.parse(raw) : {});
      } catch (e) {
        reject(new Error(`非法 JSON: ${e.message}`));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, obj) {
  const body = Buffer.from(JSON.stringify(obj, null, 2), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'X-Fvtt-Bridge-Sealdice': VERSION,
  });
  res.end(body);
}

function sendText(res, status, text) {
  const body = Buffer.from(String(text ?? ''), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'X-Fvtt-Bridge-Sealdice': VERSION,
  });
  res.end(body);
}

function toOpenAiTools(toolList) {
  return toolList.map((t) => ({
    type: 'function',
    function: {
      name: t.name,
      description: t.description,
      parameters: t.inputSchema || { type: 'object', properties: {} },
    },
  }));
}

export function formatSealDiceImageCode({ imageUrl, base64, format = 'cq_url' } = {}) {
  const fmt = String(format || 'cq_url').toLowerCase();
  if (fmt === 'cq_base64' && base64) {
    return `[CQ:image,file=base64://${base64}]`;
  }
  if (fmt === 'seal_tag' && imageUrl) {
    return `[图:${imageUrl}]`;
  }
  if (imageUrl) {
    return `[CQ:image,file=${imageUrl}]`;
  }
  if (base64) {
    return `[CQ:image,file=base64://${base64}]`;
  }
  return '';
}

export function createSealDiceFvttServer({
  config = loadUnifiedConfig(),
  toolCaller = callFvttPlayerTool,
  fetchImpl = globalThis.fetch,
} = {}) {
  const store = createScopedStore({
    multiGroupIsolation: config.multiGroupIsolation.enabled,
  });
  const screenshotCache = new Map();

  function cacheScreenshotBuffer(buf) {
    const id = `${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
    screenshotCache.set(id, buf);
    if (screenshotCache.size > MAX_CACHED_SHOTS) {
      const oldest = screenshotCache.keys().next().value;
      if (oldest !== undefined) screenshotCache.delete(oldest);
    }
    return id;
  }

  async function runAiplChat({
    message,
    groupId = '',
    userId = '',
    senderName = '',
    extraPrompt = '',
    checkGate = false,
    addressed = true,
  } = {}) {
    const scopeCtx = { groupId, userId };
    const scope = store.getScope(scopeCtx);

    if (checkGate && config.silentGate.enabled) {
      const gate = await evaluateSilentGate({
        message,
        recentContext: scope.history.slice(-5).map((m) => `${m.role}: ${m.content}`),
        addressed,
        enabled: config.silentGate.enabled,
        alwaysPassKeywords: config.silentGate.alwaysPassKeywords,
        prompt: config.silentGate.prompt,
        promptFile: config.silentGate.promptFile,
        llmConfig: config.silentGate.llm,
        fetchImpl,
      });
      if (!gate.pass) {
        return {
          ok: true,
          silenced: true,
          gate,
          scopeKey: scope.key,
          mouth: '',
          thought: '',
          toolCallsUsed: [],
        };
      }
    }

    const llm = config.llm.fvtt;
    if (!llm.apiBase || !llm.apiKey) {
      return {
        ok: false,
        error: '尚未在 .env 中配置 LLM_API_BASE / LLM_API_KEY（或 FVTT_LLM_*）。如果你使用 aiplugin4，请直接与 aiplugin4 对话；若想启用独立 AI-PL 入口，请在 .env 中填入网关与密钥。',
      };
    }

    const sysPrompt = buildPortableSystemPrompt({
      personaEnabled: config.persona.enabled,
      brainMouthSplitEnabled: config.brainMouthSplit.enabled,
      personaName: config.persona.name,
      personaStyle: config.persona.style,
      personaFile: config.persona.file,
      mode: 'ttrpg',
      scopedMemoryText: scope.memoryNote,
      tacticsCards: scope.tacticsCards,
      extraPrompt: [
        '规则问答原则：先查内置经验笔记库，笔记里没有结论再去翻全书原文，严禁凭记忆编造数值。',
        extraPrompt,
      ].filter(Boolean).join('\n'),
    });

    const userContent = senderName ? `[${senderName}] ${message}` : String(message || '');
    store.pushMessage(scopeCtx, 'user', userContent);

    const endpoint = `${String(llm.apiBase).replace(/\/+$/, '')}/chat/completions`;
    const messages = [
      ...(sysPrompt ? [{ role: 'system', content: sysPrompt }] : []),
      ...scope.history,
    ];
    const openAiTools = toOpenAiTools(FVTT_PLAYER_TOOLS);
    const toolCallsUsed = [];

    let finalRaw = '';
    for (let round = 0; round < 6; round++) {
      const resp = await fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${llm.apiKey}`,
        },
        body: JSON.stringify({
          model: llm.model,
          messages,
          tools: openAiTools,
          tool_choice: 'auto',
        }),
      });
      if (!resp.ok) {
        const errText = await resp.text().catch(() => '');
        return { ok: false, error: `LLM 网关返回 HTTP ${resp.status}: ${errText.slice(0, 200)}` };
      }
      const data = await resp.json();
      const choiceMsg = data?.choices?.[0]?.message || {};
      const calls = Array.isArray(choiceMsg.tool_calls) ? choiceMsg.tool_calls : [];

      if (calls.length === 0) {
        finalRaw = String(choiceMsg.content || '').trim();
        break;
      }

      messages.push({
        role: 'assistant',
        content: choiceMsg.content || '',
        tool_calls: calls,
      });

      for (const tc of calls) {
        const fnName = tc?.function?.name || '';
        let fnArgs = {};
        try {
          fnArgs = tc?.function?.arguments ? JSON.parse(tc.function.arguments) : {};
        } catch { fnArgs = {}; }
        let toolOut;
        try {
          toolOut = await toolCaller(fnName, fnArgs);
        } catch (err) {
          toolOut = { ok: false, error: { message: err?.message || String(err) } };
        }
        toolCallsUsed.push({ name: fnName, ok: toolOut?.ok !== false });
        messages.push({
          role: 'tool',
          tool_call_id: tc.id || `call_${round}`,
          content: JSON.stringify(toolOut),
        });
      }
    }

    const { thought, mouth } = splitBrainAndMouth(finalRaw, {
      enabled: config.brainMouthSplit.enabled,
    });
    store.pushMessage(scopeCtx, 'assistant', mouth);

    return {
      ok: true,
      silenced: false,
      scopeKey: scope.key,
      model: llm.model,
      mouth,
      thought,
      toolCallsUsed,
    };
  }

  const server = http.createServer(async (req, res) => {
    const hostHeader = req.headers.host || `${config.sealdice.fvttBridgeHost}:${config.sealdice.fvttBridgePort}`;
    const urlObj = new URL(req.url || '/', `http://${hostHeader}`);
    const pathname = urlObj.pathname;

    try {
      if (req.method === 'GET' && pathname === '/health') {
        sendJson(res, 200, {
          ok: true,
          service: 'fvtt-bridge-sealdice',
          version: VERSION,
          toolsCount: FVTT_PLAYER_TOOLS.length,
          switches: {
            personaEnabled: config.persona.enabled,
            brainMouthSplitEnabled: config.brainMouthSplit.enabled,
            multiGroupIsolationEnabled: config.multiGroupIsolation.enabled,
            silentGateEnabled: config.silentGate.enabled,
            screenshotEnabled: config.screenshot.enabled,
            mobRule: config.combat.mobRule,
            tacticalSubagent: config.combat.tacticalSubagent,
            vanillaFallback: config.combat.vanillaFallback,
          },
          sealdiceImageFormat: config.screenshot.sealdiceImageFormat,
          llmConfigured: Boolean(config.llm.fvtt.apiBase && config.llm.fvtt.apiKey),
          llmModel: config.llm.fvtt.model || null,
          silentGateModel: config.silentGate.llm.model || null,
          loadedEnvFrom: config.loadedFrom,
        });
        return;
      }

      if (req.method === 'GET' && pathname === '/tools') {
        sendJson(res, 200, {
          ok: true,
          version: VERSION,
          tools: FVTT_PLAYER_TOOLS,
        });
        return;
      }

      if (req.method === 'GET' && pathname.startsWith('/screenshot/') && pathname.endsWith('.jpg')) {
        const id = pathname.slice('/screenshot/'.length, -'.jpg'.length);
        const buf = screenshotCache.get(id);
        if (!buf) {
          sendText(res, 404, '截图已过期或不存在');
          return;
        }
        res.writeHead(200, {
          'Content-Type': 'image/jpeg',
          'Content-Length': buf.length,
          'Cache-Control': 'no-store',
        });
        res.end(buf);
        return;
      }

      if (req.method === 'POST' && pathname === '/screenshot') {
        if (!config.screenshot.enabled) {
          sendJson(res, 403, { ok: false, error: '战场截图功能已在 .env 中关闭（FVTT_SCREENSHOT_ENABLED=false）' });
          return;
        }
        const body = await readJsonBody(req);
        const mode = body?.mode || config.screenshot.defaultMode || 'combat';
        const shot = await toolCaller('fvtt_bot_screenshot', {
          mode,
          maxWidth: body?.maxWidth || 1440,
          maxHeight: body?.maxHeight || 900,
          quality: body?.quality || 0.82,
        });
        const rawRes = shot?.result || shot || {};
        const dataUrl = rawRes.dataUrl || rawRes.imageDataUrl || '';
        const b64 = rawRes.base64 || (dataUrl.includes(',') ? dataUrl.split(',')[1] : '');
        if (!shot?.ok || !b64) {
          sendJson(res, 502, {
            ok: false,
            error: shot?.friendlyMessage || shot?.error?.message || '获取 FVTT 战场截图失败，请确认玩家客户端在线且已加载场景。',
          });
          return;
        }
        const buf = Buffer.from(b64, 'base64');
        const id = cacheScreenshotBuffer(buf);
        const imageUrl = `http://${hostHeader}/screenshot/${id}.jpg`;
        const cqCode = formatSealDiceImageCode({
          imageUrl,
          base64: b64,
          format: body?.imageFormat || config.screenshot.sealdiceImageFormat,
        });
        sendJson(res, 200, {
          ok: true,
          id,
          mode: rawRes.mode || mode,
          width: rawRes.width || null,
          height: rawRes.height || null,
          bytes: buf.length,
          imageUrl,
          cqCode,
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/call') {
        const body = await readJsonBody(req);
        const name = String(body?.name || '').trim();
        const args = body?.arguments && typeof body.arguments === 'object' ? body.arguments : {};
        if (!name) {
          sendJson(res, 400, { ok: false, error: '缺少工具名 name' });
          return;
        }
        const result = await toolCaller(name, args);
        sendJson(res, 200, result);
        return;
      }

      if (req.method === 'POST' && pathname === '/aipl/gate') {
        const body = await readJsonBody(req);
        const gate = await evaluateSilentGate({
          message: body?.message || '',
          recentContext: Array.isArray(body?.recentContext) ? body.recentContext : [],
          addressed: Boolean(body?.addressed),
          enabled: config.silentGate.enabled,
          alwaysPassKeywords: config.silentGate.alwaysPassKeywords,
          prompt: config.silentGate.prompt,
          promptFile: config.silentGate.promptFile,
          llmConfig: config.silentGate.llm,
          fetchImpl,
        });
        sendJson(res, 200, { ok: true, gate });
        return;
      }

      if (req.method === 'POST' && pathname === '/aipl/chat') {
        const body = await readJsonBody(req);
        const msg = String(body?.message || '').trim();
        if (!msg) {
          sendJson(res, 400, { ok: false, error: 'message 不能为空' });
          return;
        }
        const out = await runAiplChat(body);
        sendJson(res, out.ok ? 200 : 400, out);
        return;
      }

      if (req.method === 'POST' && pathname === '/aipl/reset') {
        const body = await readJsonBody(req);
        const cleared = store.clearScope({ groupId: body?.groupId, userId: body?.userId });
        sendJson(res, 200, { ok: true, clearedScope: cleared });
        return;
      }

      if (req.method === 'POST' && pathname === '/aipl/tactics') {
        const body = await readJsonBody(req);
        const scope = store.getScope({ groupId: body?.groupId, userId: body?.userId });
        if (body?.clear) {
          scope.tacticsCards = [];
        } else if (body?.card && String(body.card).trim()) {
          scope.tacticsCards.push(String(body.card).trim());
        }
        sendJson(res, 200, { ok: true, scopeKey: scope.key, tacticsCards: scope.tacticsCards });
        return;
      }

      sendText(res, 404, `未知接口: ${req.method} ${pathname}`);
    } catch (err) {
      sendJson(res, 500, { ok: false, error: err?.message || String(err) });
    }
  });

  return { server, store, config };
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const config = loadUnifiedConfig();
  const { server } = createSealDiceFvttServer({ config });
  const host = config.sealdice.fvttBridgeHost || '127.0.0.1';
  const port = config.sealdice.fvttBridgePort || 8788;
  server.listen(port, host, () => {
    console.log(`[fvtt-bridge 海豹桥 v${VERSION}] 已启动：http://${host}:${port}`);
    console.log(
      `  开关：人设=${config.persona.enabled} | 脑口分离=${config.brainMouthSplit.enabled} | 静默守卫=${config.silentGate.enabled} | 战场截图=${config.screenshot.enabled} | 多群隔离=${config.multiGroupIsolation.enabled} | 集群规则=${config.combat.mobRule}`,
    );
  });
}
