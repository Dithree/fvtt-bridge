/**
 * FVTT Bridge 通用模块入口。
 * 支持 GM 直连（创作/备团/沙箱测试）与未来无头玩家 Bot（预留权限面与 canvas.tearDown）。
 */
import { dispatchRpc } from './handlers/index.mjs';
import { installPlayerHooks, parseWakeKeywords } from './player-hooks.mjs';
import { BridgeWsClient } from './ws-client.mjs';

const MODULE_ID = 'fvtt-bridge';
const CLIENT_ID_KEY = 'fvtt-bridge.clientId';

function getOrCreateClientId() {
  try {
    let id = globalThis.sessionStorage?.getItem(CLIENT_ID_KEY);
    if (!id) {
      id = (globalThis.crypto?.randomUUID?.() || `client-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`);
      globalThis.sessionStorage?.setItem(CLIENT_ID_KEY, id);
    }
    return id;
  } catch {
    return `client-${Date.now()}`;
  }
}

function getSetting(key, fallback) {
  try {
    return game.settings.get(MODULE_ID, key);
  } catch {
    return fallback;
  }
}

function buildSessionMeta() {
  const user = game.user;
  const roleOverride = String(getSetting('roleOverride', 'auto') || 'auto');
  const isGM = Boolean(user?.isGM);
  const role = roleOverride === 'auto' ? (isGM ? 'gm' : 'player') : roleOverride;

  const modules = {};
  for (const mod of game.modules?.values?.() ?? []) {
    if (mod.active) modules[mod.id] = mod.version || '';
  }

  const capabilities = isGM && role !== 'player'
    ? ['gm.write', 'gm.compendium', 'gm.sandbox', 'spatial.tactics', 'sheet.summary', 'player.events']
    : ['spatial.tactics', 'sheet.summary', 'player.events'];

  const activeScene = game.scenes?.active || globalThis.canvas?.scene || null;
  return {
    clientId: getOrCreateClientId(),
    role,
    userId: user?.id ?? null,
    userName: user?.name ?? '',
    isGM,
    characterId: user?.character?.id ?? null,
    worldId: game.world?.id ?? '',
    worldTitle: game.world?.title ?? '',
    foundryVersion: game.version ?? '',
    systemId: game.system?.id ?? '',
    systemVersion: game.system?.version ?? '',
    activeSceneId: activeScene?.id ?? null,
    activeSceneName: activeScene?.name ?? '',
    // Foundry v13 使用 canvas.app.ticker；拆画布后 canvas.ready 仍可能为 true，需以 ticker.started 为准
    canvasActive: Boolean(globalThis.canvas?.ready && (globalThis.canvas?.app?.ticker?.started || globalThis.canvas?.ticker?.started)),
    modules,
    capabilities,
  };
}

async function setCanvasMode(enabled) {
  if (!globalThis.canvas) return { canvasActive: false };
  if (enabled === false) {
    if (typeof globalThis.canvas.tearDown === 'function') {
      await globalThis.canvas.tearDown();
    }
    try { globalThis.canvas.app?.ticker?.stop?.(); } catch {}
    return { canvasActive: Boolean(globalThis.canvas?.ready && (globalThis.canvas?.app?.ticker?.started || globalThis.canvas?.ticker?.started)) };
  }
  if (game.scenes?.active && typeof game.scenes.active.view === 'function') {
    await game.scenes.active.view();
  }
  return { canvasActive: Boolean(globalThis.canvas?.ready && (globalThis.canvas?.app?.ticker?.started || globalThis.canvas?.ticker?.started)) };
}

Hooks.once('init', () => {
  game.settings.register(MODULE_ID, 'hubUrl', {
    name: game.i18n?.localize?.('FVTT_BRIDGE.Settings.HubUrl.Name') || 'Bridge Hub WebSocket URL',
    hint: game.i18n?.localize?.('FVTT_BRIDGE.Settings.HubUrl.Hint') || 'ws://127.0.0.1:30990/ws',
    scope: 'client',
    config: true,
    type: String,
    default: 'ws://127.0.0.1:30990/ws',
  });

  game.settings.register(MODULE_ID, 'authToken', {
    name: game.i18n?.localize?.('FVTT_BRIDGE.Settings.AuthToken.Name') || 'Bridge Auth Token',
    hint: game.i18n?.localize?.('FVTT_BRIDGE.Settings.AuthToken.Hint') || 'Local default mode can be blank.',
    scope: 'client',
    config: true,
    type: String,
    default: '',
  });

  game.settings.register(MODULE_ID, 'autoConnect', {
    name: game.i18n?.localize?.('FVTT_BRIDGE.Settings.AutoConnect.Name') || 'Auto Connect',
    hint: game.i18n?.localize?.('FVTT_BRIDGE.Settings.AutoConnect.Hint') || 'Connect automatically on ready.',
    scope: 'client',
    config: true,
    type: Boolean,
    default: false,
  });

  game.settings.register(MODULE_ID, 'autoConnectGm', {
    name: 'GM Auto Connect',
    hint: 'Automatically connect GM browser sessions to Bridge Hub (non-GM players remain disabled).',
    scope: 'world',
    config: true,
    type: Boolean,
    default: false,
  });

  game.settings.register(MODULE_ID, 'gmForceLocalHub', {
    name: 'GM Force Local Hub',
    hint: 'When enabled, non-player GM browser sessions connect to local ws://127.0.0.1:30990/ws with blank token (disabled by default; ignored when roleOverride is player).',
    scope: 'world',
    config: true,
    type: Boolean,
    default: false,
  });

  game.settings.register(MODULE_ID, 'roleOverride', {
    name: game.i18n?.localize?.('FVTT_BRIDGE.Settings.RoleOverride.Name') || 'Role Override',
    hint: game.i18n?.localize?.('FVTT_BRIDGE.Settings.RoleOverride.Hint') || 'auto / gm / player',
    scope: 'client',
    config: true,
    type: String,
    choices: { auto: 'auto', gm: 'gm', player: 'player' },
    default: 'auto',
  });

  game.settings.register(MODULE_ID, 'debugLog', {
    name: game.i18n?.localize?.('FVTT_BRIDGE.Settings.DebugLog.Name') || 'Debug Logging',
    hint: game.i18n?.localize?.('FVTT_BRIDGE.Settings.DebugLog.Hint') || 'Log RPC calls in console.',
    scope: 'client',
    config: true,
    type: Boolean,
    default: false,
  });

  game.settings.register(MODULE_ID, 'whitelistedBotUsers', {
    name: '白名单 Bot 用户（允许请求代建空白 PC 卡）',
    hint: '逗号分隔的用户 ID 或用户名；仅在线 GM 端生效。留空表示拒绝所有非 GM 建卡请求。',
    scope: 'world',
    config: true,
    type: String,
    default: '',
  });

  game.settings.register(MODULE_ID, 'chatWakeKeywords', {
    name: game.i18n?.localize?.('FVTT_BRIDGE.Settings.ChatWakeKeywords.Name') || 'AI Chat Wake Keywords',
    hint: game.i18n?.localize?.('FVTT_BRIDGE.Settings.ChatWakeKeywords.Hint') || 'Comma-separated keywords (e.g. @ai, @BotName) in FVTT chat that emit chat.wake to wake an external bot. Leave blank to disable.',
    scope: 'world',
    config: true,
    type: String,
    default: '@ai',
  });

  game.settings.register(MODULE_ID, 'chatWakeGmOnly', {
    name: game.i18n?.localize?.('FVTT_BRIDGE.Settings.ChatWakeGmOnly.Name') || 'GM-Only Chat Wake',
    hint: game.i18n?.localize?.('FVTT_BRIDGE.Settings.ChatWakeGmOnly.Hint') || 'When enabled, only GM chat messages trigger chat.wake.',
    scope: 'world',
    config: true,
    type: Boolean,
    default: false,
  });
});

function installGmSocketListener() {
  if (!game.user?.isGM || !game.socket) return;
  const channel = 'module.fvtt-bridge';
  game.socket.on(channel, async (msg) => {
    if (msg?.type !== 'createBlankPc' || !msg.requestId) return;
    const rawList = String(getSetting('whitelistedBotUsers', '') || '');
    const allowed = rawList.split(',').map((s) => s.trim()).filter(Boolean);
    const ok = allowed.includes(String(msg.requesterId)) || allowed.includes(String(msg.requesterName));
    if (!ok) {
      game.socket.emit(channel, {
        type: 'createBlankPcResult',
        requestId: msg.requestId,
        ok: false,
        error: { code: 'NOT_WHITELISTED', message: `用户 ${msg.requesterName || msg.requesterId} 不在 whitelistedBotUsers 白名单内` },
      });
      return;
    }
    try {
      const ownership = { default: 0, [msg.requesterId]: 3 };
      const actor = await Actor.create({
        name: String(msg.name || '新建角色'),
        type: 'character',
        img: 'systems/dnd5e/icons/svg/actors/character.svg',
        ownership,
      });
      game.socket.emit(channel, {
        type: 'createBlankPcResult',
        requestId: msg.requestId,
        ok: true,
        id: actor.id,
        uuid: actor.uuid,
        name: actor.name,
      });
    } catch (err) {
      game.socket.emit(channel, {
        type: 'createBlankPcResult',
        requestId: msg.requestId,
        ok: false,
        error: { code: 'CREATE_FAILED', message: err?.message || String(err) },
      });
    }
  });
}

Hooks.once('ready', () => {
  const useGmLocalHub = () =>
    Boolean(game.user?.isGM)
    && String(getSetting('roleOverride', 'auto') || 'auto') !== 'player'
    && Boolean(getSetting('gmForceLocalHub', false));
  const client = new BridgeWsClient({
    getUrl: () => (useGmLocalHub() ? 'ws://127.0.0.1:30990/ws' : getSetting('hubUrl', 'ws://127.0.0.1:30990/ws')),
    getToken: () => (useGmLocalHub() ? '' : getSetting('authToken', '')),
    getSessionMeta: buildSessionMeta,
    onRpc: (action, params) => dispatchRpc(action, params, { setCanvasMode, getSessionMeta: buildSessionMeta }),
    debug: () => Boolean(getSetting('debugLog', false)),
  });

  installPlayerHooks(
    (ev, payload) => client.emitEvent(ev, payload),
    () => Boolean(getSetting('debugLog', false)),
    {
      getWakeConfig: () => ({
        keywords: parseWakeKeywords(getSetting('chatWakeKeywords', '@ai')),
        gmOnly: Boolean(getSetting('chatWakeGmOnly', false)),
      }),
    },
  );
  installGmSocketListener();

  game.fvttBridge = {
    version: game.modules?.get?.(MODULE_ID)?.version || '1.6.9',
    connect: () => client.connect(),
    disconnect: () => client.disconnect(),
    getStatus: () => ({
      state: client.state,
      sessionId: client.sessionId,
      session: buildSessionMeta(),
    }),
    setCanvasMode,
    emitEvent: (ev, payload) => client.emitEvent(ev, payload),
  };

  if (getSetting('autoConnect', false) || (Boolean(game.user?.isGM) && getSetting('autoConnectGm', false))) {
    client.connect();
  }
});
