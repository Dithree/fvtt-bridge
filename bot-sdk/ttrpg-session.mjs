/**
 * 通用 FVTT 跑团三态会话编排器（IDLE / LOOKUP / TTRPG_ACTIVE）。
 * - LOOKUP：按需拉起无画布轻模式（省内存）；
 * - TTRPG_ACTIVE：自动升级真画布 + 挂载 createFvttEventDigest + 订阅 SSE；
 * - 内置单飞锁、空闲自动优雅下线、自回声自动登记与传奇动作独立计数器。
 */
import { createFvttEventDigest } from './event-digest.mjs';
import { buildTtrpgResidentPrompt } from './tactics-store.mjs';

export function createTtrpgSessionManager({
  bot,
  fvttUrl = '',
  user = '',
  userId = '',
  password = '',
  role = 'player',
  idleSec = 300,
  ttrpgIdleSec = 1800,
  tacticsDir = '',
  onImmediate = () => {},
  onDigest = () => {},
  onStatusChange = () => {},
  debounceMs = 3000,
  now = () => Date.now(),
} = {}) {
  if (!bot) throw new Error('createTtrpgSessionManager 需要传入 bot (createFvttBotClient 实例)');

  let mode = 'IDLE'; // IDLE | LOOKUP | TTRPG_ACTIVE
  let launchId = null;
  let sessionId = null;
  let userName = user || '';
  let worldId = null;
  let canvas = false;
  let lastBusinessAt = 0;
  let launchPromise = null;
  let idleTimer = null;
  let legendaryState = null;

  const eventDigest = createFvttEventDigest({
    onImmediate,
    onDigest,
    selfUserNames: user ? [user] : [],
    debounceMs,
    getLegendaryState: () => (legendaryState ? { ...legendaryState } : null),
    resetLegendaryActions: () => {
      if (legendaryState) legendaryState.remaining = legendaryState.max;
    },
    now,
  });

  function status() {
    return {
      mode,
      launchId,
      sessionId,
      userName: userName || null,
      worldId,
      canvas,
      lastBusinessAt,
      idleSeconds: lastBusinessAt ? Math.max(0, Math.round((now() - lastBusinessAt) / 1000)) : 0,
      legendaryState: legendaryState ? { ...legendaryState } : null,
    };
  }

  function emitStatus() {
    try { onStatusChange(status()); } catch { /* ignore */ }
  }

  function stopIdleGuard() {
    if (idleTimer) {
      clearInterval(idleTimer);
      idleTimer = null;
    }
  }

  function startIdleGuard() {
    stopIdleGuard();
    const limit = mode === 'TTRPG_ACTIVE' ? Number(ttrpgIdleSec) : Number(idleSec);
    if (!Number.isFinite(limit) || limit <= 0) return;
    idleTimer = setInterval(() => {
      if (mode === 'IDLE' || !lastBusinessAt) return;
      if (now() - lastBusinessAt >= limit * 1000) {
        void leave(`idle>${limit}s`);
      }
    }, 15_000);
    idleTimer.unref?.();
  }

  async function ensureConnected(target = 'lookup') {
    const targetMode = target === 'ttrpg' ? 'TTRPG_ACTIVE' : 'LOOKUP';
    const needCanvas = targetMode === 'TTRPG_ACTIVE';
    if (launchPromise) return await launchPromise;

    if (mode !== 'IDLE' && sessionId) {
      if (mode === targetMode || (mode === 'TTRPG_ACTIVE' && targetMode === 'LOOKUP')) {
        lastBusinessAt = now();
        return status();
      }
      // LOOKUP -> TTRPG_ACTIVE：优雅下线后以 canvas: true 重拉
      await leave('upgrade_to_ttrpg');
    }

    launchPromise = (async () => {
      const res = await bot.launchPlayer({
        ...(fvttUrl ? { url: fvttUrl } : {}),
        ...(user ? { user } : {}),
        ...(userId ? { userId } : {}),
        ...(password !== undefined && password !== '' ? { password } : {}),
        ...(role ? { role } : {}),
        canvas: needCanvas,
        idleSec: needCanvas ? ttrpgIdleSec : idleSec,
      });
      if (!res?.ok || !res?.session?.sessionId) {
        throw new Error(res?.error?.message || '拉起 FVTT 无头会话失败');
      }
      mode = targetMode;
      launchId = res.launchId || null;
      sessionId = res.session.sessionId;
      userName = res.session.userName || user || '';
      worldId = res.session.worldId || null;
      canvas = needCanvas;
      lastBusinessAt = now();
      if (userName) eventDigest.setSelfUserNames([userName, ...(user ? [user] : [])]);
      if (targetMode === 'TTRPG_ACTIVE') {
        eventDigest.attachToBot(bot);
        bot.subscribeEvents?.();
      }
      startIdleGuard();
      emitStatus();
      return status();
    })();

    try {
      return await launchPromise;
    } finally {
      launchPromise = null;
    }
  }

  async function rpc(action, params = {}, { autoMode = null, timeoutMs = 25000 } = {}) {
    const needUpgrade = autoMode === 'ttrpg' && mode === 'LOOKUP';
    if (mode === 'IDLE' || !sessionId || needUpgrade) {
      if (!autoMode) {
        return { ok: false, error: { code: 'NOT_CONNECTED', message: '当前未连接 FVTT 会话，请先调用 ensureConnected()' } };
      }
      await ensureConnected(autoMode);
    }
    lastBusinessAt = now();
    if (action === 'player.use_action') {
      eventDigest.recordSelfAction({ actorId: params.actorId || '', tokenId: params.tokenId || '' });
    } else if (action === 'player.end_turn') {
      eventDigest.recordSelfEndTurn();
    }
    return await bot.rawRpc(action, params, { target: { sessionId }, timeoutMs });
  }

  async function leave(reason = 'manual') {
    stopIdleGuard();
    eventDigest.detach();
    eventDigest.flush();
    const oldLaunchId = launchId;
    const oldSessionId = sessionId;
    mode = 'IDLE';
    launchId = null;
    sessionId = null;
    canvas = false;
    lastBusinessAt = 0;
    if (oldLaunchId || oldSessionId) {
      try {
        await bot.stopPlayer({ launchId: oldLaunchId, sessionId: oldSessionId });
      } catch { /* ignore */ }
    }
    emitStatus();
    return { ok: true, reason, status: status() };
  }

  function setLegendary(actorName, max) {
    const m = Math.max(0, Number(max) || 0);
    if (!actorName || m === 0) {
      legendaryState = null;
      return null;
    }
    legendaryState = { actorName: String(actorName).trim(), remaining: m, max: m };
    return { ...legendaryState };
  }

  function consumeLegendary(cost = 1) {
    if (!legendaryState) return null;
    legendaryState.remaining = Math.max(0, legendaryState.remaining - Math.max(1, Number(cost) || 1));
    return { ...legendaryState };
  }

  function resetLegendary() {
    if (!legendaryState) return null;
    legendaryState.remaining = legendaryState.max;
    return { ...legendaryState };
  }

  function getResidentPrompt(opts = {}) {
    return buildTtrpgResidentPrompt({
      tacticsDir: opts.tacticsDir || tacticsDir,
      activeActorNames: opts.activeActorNames || [],
      legendaryState: opts.legendaryState || legendaryState,
      extraRules: opts.extraRules || [],
    });
  }

  function destroy() {
    stopIdleGuard();
    eventDigest.destroy();
  }

  return {
    status,
    ensureConnected,
    rpc,
    leave,
    destroy,
    eventDigest,
    setLegendary,
    consumeLegendary,
    resetLegendary,
    getLegendaryState: () => (legendaryState ? { ...legendaryState } : null),
    getResidentPrompt,
  };
}
