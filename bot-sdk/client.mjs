/**
 * fvtt-bridge 通用外部 Bot SDK（纯 Node ESM 零第三方依赖）。
 * 供任意聊天机器人（QQ-Bot、Discord、飞书、自研 Agent）通过 HTTP RPC + SSE 事件推送即插即用接入 FVTT。
 */
import { createHubClient } from '../bridge-hub/client.mjs';
import { compactRawDocumentResponse } from './doc-compact.mjs';
import { planHordeTurn } from './tactical-subagent.mjs';

const ERROR_MESSAGES = {
  NO_SESSION: '目前没有在线的 FVTT 玩家客户端，请先登录或调用 launchPlayer() 唤醒无头玩家。',
  ACTOR_NOT_FOUND: '没找到对应的角色卡，请确认角色 ID 或是否已在 FVTT 里绑定角色。',
  NOT_OWNER: '当前账号没有这张角色卡的拥有者（OWNER）权限，无法执行操作。',
  FORBIDDEN_ROLE: '当前玩家账号没有执行此操作的权限。',
  NOT_WHITELISTED: '当前账号不在 FVTT Bridge 的白名单（whitelistedBotUsers）内，无法请求 GM 代建空白卡。',
  GM_SOCKET_TIMEOUT: '等在线 GM 代建空白角色卡超时了，请确认有 GM 在线并已启用 FVTT Bridge。',
  ITEM_NOT_FOUND: '在角色卡上没找到对应的武器/法术/特性。',
  ACTIVITY_TIMEOUT: '技能或法术执行超时，可能触发了尚未适配的弹窗。',
  MOVE_BLOCKED_BY_WALL: '目标移动路径被墙体或关着的门挡住了。',
  PROMPT_NOT_FOUND: '找不到这条 DM 检定请求，可能已过期。',
  REAL_PC_PROTECTED: '安全保护：拒绝删除非 ZZZ_ 前缀的真实玩家角色卡。',
  NOT_YOUR_TURN: '现在还没轮到你的回合，不能替别人结束回合。',
  NO_COMBAT: '当前没有进行中的战斗。',
  ASI_LIMIT_EXCEEDED: '属性加点超过可用点数或单属性上限。',
  PROMPT_EXPIRED: '这条反应弹窗已经关闭或超时了。',
  REACTION_CHOICE_NOT_FOUND: '反应选项里没有找到你指定的技能/法术。',
  SESSION_DISCONNECTED: 'FVTT 客户端连接中断了，请稍后重试。',
};

/** 把桥接错误对象翻译成可直接发到群聊的中文人话 */
export function formatBotError(err) {
  const code = err?.code || err?.error?.code || '';
  const rawMsg = err?.message || err?.error?.message || String(err || '未知错误');
  return ERROR_MESSAGES[code] || rawMsg;
}

export function createFvttBotClient({
  host = process.env.FVTT_BRIDGE_HOST || '127.0.0.1',
  port = Number(process.env.FVTT_BRIDGE_PORT || 30990),
  token = process.env.FVTT_BRIDGE_TOKEN || '',
  world = '',
  sessionId = '',
  role = 'player',
  actorId = '',
  autoStartHub = true,
} = {}) {
  const hub = createHubClient({ host, port, token, autoStart: autoStartHub });
  const listeners = new Map();
  let sseController = null;
  let sseClosed = true;
  let reconnectTimer = null;

  function buildTarget(override = {}) {
    const t = { ...override };
    if (!t.sessionId && sessionId) t.sessionId = sessionId;
    if (!t.world && world) t.world = world;
    if (!t.role && !t.sessionId && role) t.role = role;
    return t;
  }

  function withActor(params = {}) {
    if (params.actorId || params.tokenId || !actorId) return params;
    return { actorId, ...params };
  }

  async function call(action, params = {}, options = {}) {
    const res = await hub.rpc(action, params, {
      target: buildTarget(options.target),
      timeoutMs: options.timeoutMs || 25000,
    });
    if (!res?.ok) {
      const errInfo = res?.error || { code: 'RPC_ERROR', message: 'RPC 调用失败' };
      return { ok: false, error: errInfo, friendlyMessage: formatBotError(errInfo) };
    }
    return { ok: true, sessionId: res.sessionId, result: res.result };
  }

  async function postHub(path, body) {
    await hub.ensureHubRunning();
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers['X-Bridge-Token'] = token;
    const res = await fetch(`${hub.baseUrl}${path}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body || {}),
    });
    return await res.json();
  }

  async function getHub(path) {
    await hub.ensureHubRunning();
    const headers = {};
    if (token) headers['X-Bridge-Token'] = token;
    const res = await fetch(`${hub.baseUrl}${path}`, { headers });
    return await res.json();
  }

  function dispatchEvent(eventName, payload) {
    const exact = listeners.get(eventName);
    if (exact) {
      for (const fn of exact) {
        try { fn(payload, eventName); } catch { /* 隔离业务异常 */ }
      }
    }
    const wild = listeners.get('*');
    if (wild) {
      for (const fn of wild) {
        try { fn(payload, eventName); } catch { /* 隔离业务异常 */ }
      }
    }
  }

  function on(eventName, handler) {
    if (!listeners.has(eventName)) listeners.set(eventName, new Set());
    listeners.get(eventName).add(handler);
    return () => listeners.get(eventName)?.delete(handler);
  }

  async function runSseLoop() {
    while (!sseClosed) {
      try {
        await hub.ensureHubRunning();
        sseController = new AbortController();
        const headers = {};
        if (token) headers['X-Bridge-Token'] = token;
        const res = await fetch(`${hub.baseUrl}/events`, { headers, signal: sseController.signal });
        if (!res.ok || !res.body) throw new Error(`SSE 连接失败 HTTP ${res.status}`);

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let curEvent = 'message';
        let curData = [];

        while (!sseClosed) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let nl;
          while ((nl = buffer.indexOf('\n')) !== -1) {
            const line = buffer.slice(0, nl).replace(/\r$/, '');
            buffer = buffer.slice(nl + 1);
            if (!line) {
              if (curData.length > 0) {
                const raw = curData.join('\n');
                let parsed = raw;
                try { parsed = JSON.parse(raw); } catch { /* 保持原文 */ }
                dispatchEvent(curEvent, parsed);
                curEvent = 'message';
                curData = [];
              }
              continue;
            }
            if (line.startsWith(':')) continue;
            if (line.startsWith('event:')) curEvent = line.slice(6).trim();
            else if (line.startsWith('data:')) curData.push(line.slice(5).trim());
          }
        }
      } catch {
        if (sseClosed) break;
        await new Promise((resolve) => {
          reconnectTimer = setTimeout(resolve, 2000);
          reconnectTimer.unref?.();
        });
      }
    }
  }

  function subscribeEvents() {
    if (!sseClosed) return;
    sseClosed = false;
    runSseLoop();
  }

  function close() {
    sseClosed = true;
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    try { sseController?.abort(); } catch { /* ignore */ }
    sseController = null;
  }

  return {
    hub,
    on,
    subscribeEvents,
    close,
    health: () => hub.health(),
    sessions: () => hub.sessions(),
    listManagedPlayers: () => getHub('/player/list'),
    launchPlayer: (opts = {}) => postHub('/player/launch', opts),
    stopPlayer: (opts = {}) => postHub('/player/stop', opts),
    stopAllPlayers: () => postHub('/player/stop', { all: true }),
    getContext: (params = {}, opts) => call('player.get_context', withActor(params), opts),
    getChatLog: (params = {}, opts) => call('player.get_chat_log', params, opts),
    roll: (params = {}, opts) => call('player.roll', withActor(params), opts),
    useAction: (params = {}, opts) => call('player.use_action', withActor(params), opts),
    target: (params = {}, opts) => call('player.target', params, opts),
    moveToken: (params = {}, opts) => call('player.move_token', withActor(params), opts),
    rest: (params = {}, opts) => call('player.rest', withActor(params), opts),
    say: (params = {}, opts) => call('player.say', withActor(params), opts),
    requestCheck: (params = {}, opts) => call('player.request_check', withActor(params), opts),
    getTactics: (params = {}, opts) => call('scene.tactics', params, opts),
    listPrompts: (params = {}, opts) => call('player.prompts', withActor(params), opts),
    respondPrompt: (params = {}, opts) => call('player.respond_prompt', withActor(params), opts),
    searchCompendium: (params = {}, opts) => call('compendium.search', params, opts),
    createBlankPc: (params = {}, opts) => call('pc.create_blank', params, opts),
    assemblePc: (params = {}, opts) => call('pc.assemble', params, opts),
    importPcFromSpec: (params = {}, opts) => call('pc.import_from_spec', params, opts),
    importCharacter: (spec = {}, opts) => call('pc.import_from_spec', spec, opts),
    rebindConsumptions: (params = {}, opts) => call('pc.rebind_consumptions', params, opts),
    exportSheetSummary: (params = {}, opts) => call('document.export_summary', withActor(params), opts),
    getDocument: async (params = {}, opts = {}) => {
      const res = await call('document.get', params, opts);
      if (opts?.compact === true && (params?.mode === 'raw' || res?.result?.raw)) {
        return compactRawDocumentResponse(res, {
          fullRaw: opts.fullRaw === true,
          itemFilter: params?.itemFilter || opts.itemFilter || '',
          maxChars: opts.maxChars,
        });
      }
      return res;
    },
    gmOp: (params = {}, opts) => call('gm.op', params, opts),
    headlessStatus: () => hub.headlessStatus(),
    headlessStart: (opts = {}) => hub.headlessStart(opts),
    headlessStop: () => hub.headlessStop(),
    upsertDocument: (params = {}, opts) => call('document.upsert', params, opts),
    deleteDocument: (params = {}, opts) => call('document.delete', params, opts),
    manageActor: (params = {}, opts) => call('actor.manage', params, opts),
    uploadFile: (params = {}, opts) => call('file.upload', params, opts),
    factoryLookup: (params = {}) => postHub('/factory/lookup', params),
    factoryBuild: (params = {}) => postHub('/factory/build', params),
    factoryValidate: (params = {}) => postHub('/factory/validate', params),
    endTurn: (params = {}, opts) => call('player.end_turn', withActor(params), opts),
    manageItem: (params = {}, opts) => call('player.manage_item', withActor(params), opts),
    updateState: (params = {}, opts) => call('player.update_state', withActor(params), opts),
    inspectAdvancements: (params = {}, opts) => call('pc.advancement_inspect', withActor(params), opts),
    applyAdvancements: (params = {}, opts) => call('pc.advancement_apply', withActor(params), opts),
    swapPcItem: (params = {}, opts) => call('pc.swap_item', withActor(params), opts),
    batchAct: (params = {}, opts) => call('player.batch_act', params, opts),
    screenshot: (params = {}, opts) => call('canvas.screenshot', params, opts),
    planHorde: (params = {}) => planHordeTurn(params),
    rawRpc: call,
  };
}
