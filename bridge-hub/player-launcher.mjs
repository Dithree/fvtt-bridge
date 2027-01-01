/**
 * Hub 托管的无头玩家子进程按需唤醒/停止管理器。
 * 供 POST /player/launch、POST /player/stop、GET /player/list 调用。
 */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_PLAYER_SCRIPT = join(HERE, '..', 'tools', 'headless-player.mjs');

export function createPlayerLauncher({
  registry,
  wsUrlProvider,
  token,
  playerScriptPath = DEFAULT_PLAYER_SCRIPT,
} = {}) {
  /** @type {Map<string, { launchId: string, proc: any, user: string, startedAt: number, sessionId: string | null, canvas: boolean }>} */
  const managed = new Map();

  function list() {
    return Array.from(managed.values()).map((m) => ({
      launchId: m.launchId,
      pid: m.proc.pid,
      user: m.user,
      sessionId: m.sessionId,
      canvas: m.canvas,
      startedAt: m.startedAt,
      running: m.proc.exitCode === null && !m.proc.killed,
    }));
  }

  async function launch(opts = {}) {
    const launchId = `pl-${randomUUID().slice(0, 8)}`;
    const userLabel = String(opts.user || opts.userId || 'auto-player');
    const beforeIds = new Set(registry.listPublic().map((s) => s.sessionId));

    const args = [playerScriptPath, '--hub', wsUrlProvider()];
    if (token) args.push('--token', token);
    if (opts.url) args.push('--url', String(opts.url));
    if (opts.user) args.push('--user', String(opts.user));
    if (opts.userId) args.push('--user-id', String(opts.userId));
    if (opts.password !== undefined) args.push('--password', String(opts.password));
    if (opts.cdpPort) args.push('--cdp-port', String(opts.cdpPort));
    if (opts.idleSec !== undefined) args.push('--idle-sec', String(opts.idleSec));
    if (opts.chromePath) args.push('--chrome-path', String(opts.chromePath));
    if (opts.canvas) args.push('--canvas');

    const proc = spawn(process.execPath, args, {
      stdio: 'ignore',
      windowsHide: true,
    });

    const record = {
      launchId,
      proc,
      user: userLabel,
      canvas: Boolean(opts.canvas),
      startedAt: Date.now(),
      sessionId: null,
    };
    managed.set(launchId, record);

    proc.once('exit', () => {
      managed.delete(launchId);
    });

    const waitMs = Math.max(5000, Math.min(90000, Number(opts.waitMs) || 60000));
    const deadline = Date.now() + waitMs;
    while (Date.now() < deadline) {
      if (proc.exitCode !== null) {
        managed.delete(launchId);
        throw new Error(`无头玩家进程启动后异常退出 (exitCode=${proc.exitCode})`);
      }
      const sessions = registry.listPublic();
      const newSessions = sessions.filter((s) => !beforeIds.has(s.sessionId));
      const joined = (opts.user
        ? newSessions.find((s) => String(s.userName || '').toLowerCase() === String(opts.user).trim().toLowerCase())
        : null)
        || newSessions.find((s) => s.role === 'player')
        || newSessions[0];
      if (joined) {
        record.sessionId = joined.sessionId;
        return { ok: true, launchId, pid: proc.pid, session: joined };
      }
      await new Promise((r) => setTimeout(r, 500));
    }

    return {
      ok: true,
      launchId,
      pid: proc.pid,
      session: null,
      note: '进程已启动，等待世界加载超时，请稍后查询 /sessions',
    };
  }

  async function stop({ launchId, sessionId, all } = {}) {
    const tryLogoutAndKill = async (m) => {
      if (m.sessionId && registry?.sendRpc) {
        try {
          await registry.sendRpc('player.logout', {}, { target: { sessionId: m.sessionId }, timeoutMs: 3000 });
        } catch { /* ignore */ }
      }
      try {
        m.proc.kill('SIGTERM');
      } catch { /* ignore */ }
    };
    if (all === true) {
      const list = Array.from(managed.values());
      const stoppedList = [];
      for (const m of list) {
        await tryLogoutAndKill(m);
        managed.delete(m.launchId);
        stoppedList.push({ launchId: m.launchId, pid: m.proc.pid, user: m.user });
      }
      return { ok: true, stopped: true, stoppedCount: stoppedList.length, stoppedList };
    }
    let target = null;
    if (launchId) target = managed.get(launchId);
    if (!target && sessionId) {
      target = Array.from(managed.values()).find((m) => m.sessionId === sessionId) || null;
    }
    if (!target) {
      return { ok: false, error: { code: 'PLAYER_NOT_FOUND', message: '找不到对应的托管无头玩家进程' } };
    }
    // 先通知 Foundry 客户端优雅登出，避免服务端残留 10~15s 幽灵在线态
    if (target.sessionId && registry?.sendRpc) {
      try {
        await registry.sendRpc('player.logout', {}, { target: { sessionId: target.sessionId }, timeoutMs: 3000 });
      } catch { /* ignore */ }
    }
    try {
      target.proc.kill('SIGTERM');
    } catch { /* ignore */ }
    managed.delete(target.launchId);
    return { ok: true, stopped: true, launchId: target.launchId, pid: target.proc.pid };
  }

  function stopAll() {
    for (const m of Array.from(managed.values())) {
      try { m.proc.kill(); } catch { /* ignore */ }
    }
    managed.clear();
  }

  return { list, launch, stop, stopAll };
}
