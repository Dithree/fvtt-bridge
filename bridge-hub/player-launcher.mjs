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

  async function stopRecord(m) {
    if (!m) return;
    if (m.sessionId && registry?.sendRpc) {
      try {
        await registry.sendRpc('player.logout', {}, { target: { sessionId: m.sessionId }, timeoutMs: 3000 });
      } catch { /* ignore */ }
    }
    try {
      m.proc.kill('SIGTERM');
    } catch { /* ignore */ }
    managed.delete(m.launchId);
  }

  async function launch(opts = {}) {
    const launchId = `pl-${randomUUID().slice(0, 8)}`;
    const userLabel = String(opts.user || opts.userId || 'auto-player');

    // 同账号再次 launch 时先停止旧托管进程，防止多开无头 Chrome 互踢与内存泄漏
    if (opts.allowDuplicate !== true) {
      const userKey = userLabel.toLowerCase();
      for (const existing of Array.from(managed.values())) {
        if (String(existing.user || '').toLowerCase() === userKey) {
          await stopRecord(existing);
        }
      }
    }

    const beforeIds = new Set(registry.listPublic().map((s) => s.sessionId));

    const args = [playerScriptPath, '--hub', wsUrlProvider()];
    if (token) args.push('--token', token);
    if (opts.url) args.push('--url', String(opts.url));
    if (opts.user) args.push('--user', String(opts.user));
    if (opts.userId) args.push('--user-id', String(opts.userId));
    if (opts.password !== undefined) args.push('--password', String(opts.password));
    if (opts.role) args.push('--role', String(opts.role));
    if (opts.cdpPort) args.push('--cdp-port', String(opts.cdpPort));
    if (opts.idleSec !== undefined) args.push('--idle-sec', String(opts.idleSec));
    if (opts.chromePath) args.push('--chrome-path', String(opts.chromePath));
    if (opts.canvasFps !== undefined) args.push('--canvas-fps', String(opts.canvasFps));
    if (opts.canvas) args.push('--canvas');

    const proc = spawn(process.execPath, args, {
      stdio: ['ignore', 'ignore', 'pipe'],
      windowsHide: true,
    });
    let stderrBuf = '';
    proc.stderr?.on('data', (chunk) => {
      stderrBuf = (stderrBuf + String(chunk)).slice(-2048);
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

    const waitMs = Math.max(5000, Math.min(180000, Number(opts.waitMs) || 120000));
    const deadline = Date.now() + waitMs;
    while (Date.now() < deadline) {
      if (proc.exitCode !== null) {
        managed.delete(launchId);
        const detail = stderrBuf.trim() ? `: ${stderrBuf.trim()}` : '';
        throw new Error(`无头玩家进程启动后异常退出 (exitCode=${proc.exitCode})${detail}`);
      }
      const sessions = registry.listPublic();
      // 仅匹配已完成 hello 认证的会话（忽略 role === 'unknown' 的未认证临时连接）
      const newSessions = sessions.filter((s) => !beforeIds.has(s.sessionId) && s.role && s.role !== 'unknown');
      const wantRole = opts.role && String(opts.role).toLowerCase() !== 'auto'
        ? String(opts.role).toLowerCase()
        : '';
      const joined = (opts.user
        ? newSessions.find((s) => String(s.userName || '').toLowerCase() === String(opts.user).trim().toLowerCase())
        : null)
        || (wantRole ? newSessions.find((s) => s.role === wantRole) : null)
        || newSessions.find((s) => s.role === 'gm')
        || newSessions.find((s) => s.role === 'player')
        || newSessions[0];
      if (joined) {
        record.sessionId = joined.sessionId;
        return { ok: true, launchId, pid: proc.pid, session: joined };
      }
      await new Promise((r) => setTimeout(r, 500));
    }

    // 超时未完成认证上线时主动清理子进程，避免残留僵尸 Chrome
    await stopRecord(record);
    return {
      ok: false,
      error: {
        code: 'PLAYER_LAUNCH_TIMEOUT',
        message: '无头玩家等待认证上线超时，已自动清理进程',
      },
    };
  }

  async function stop({ launchId, sessionId, all } = {}) {
    if (all === true) {
      const list = Array.from(managed.values());
      const stoppedList = [];
      for (const m of list) {
        await stopRecord(m);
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
    await stopRecord(target);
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
