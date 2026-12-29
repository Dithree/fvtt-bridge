/**
 * Foundry VTT 多会话注册与 RPC 请求路由器。
 * 支持按 sessionId / role / world 智能匹配，默认优先选择 gm 会话。
 */
import { randomUUID } from 'node:crypto';

export class SessionRegistry {
  constructor() {
    /** @type {Map<string, { sessionId: string, conn: any, meta: object, connectedAt: number, lastSeenAt: number, lastBusinessAt: number }>} */
    this.sessions = new Map();
    /** @type {Map<string, { resolve: Function, reject: Function, timer: any, sessionId: string, action: string, createdAt: number }>} */
    this.pending = new Map();
  }

  register(conn, initialMeta = {}) {
    const sessionId = initialMeta.sessionId || `sess-${randomUUID().slice(0, 12)}`;
    const now = Date.now();
    const entry = {
      sessionId,
      conn,
      meta: {
        role: initialMeta.role || (initialMeta.isGM ? 'gm' : 'player'),
        ...initialMeta,
      },
      connectedAt: now,
      lastSeenAt: now,
      lastBusinessAt: now,
    };
    this.sessions.set(sessionId, entry);
    return entry;
  }

  updateHello(sessionId, sessionMeta = {}) {
    const entry = this.sessions.get(sessionId);
    if (!entry) return null;
    entry.meta = {
      ...entry.meta,
      ...sessionMeta,
      role: sessionMeta.role || (sessionMeta.isGM ? 'gm' : entry.meta.role || 'player'),
    };
    entry.lastSeenAt = Date.now();
    return entry;
  }

  touch(sessionId) {
    const entry = this.sessions.get(sessionId);
    if (entry) entry.lastSeenAt = Date.now();
  }

  touchBusiness(sessionId) {
    const entry = this.sessions.get(sessionId);
    if (entry) {
      const now = Date.now();
      entry.lastSeenAt = now;
      entry.lastBusinessAt = now;
    }
  }

  remove(sessionId, reason = 'disconnected') {
    const entry = this.sessions.get(sessionId);
    if (!entry) return false;
    this.sessions.delete(sessionId);

    // 立即 reject 该会话上所有未决 RPC，避免调用方傻等超时
    for (const [reqId, p] of this.pending.entries()) {
      if (p.sessionId === sessionId) {
        clearTimeout(p.timer);
        this.pending.delete(reqId);
        const err = new Error(`Foundry 会话 ${sessionId} 已断开（${reason}），RPC ${p.action} 中止`);
        err.code = 'SESSION_DISCONNECTED';
        p.reject(err);
      }
    }
    return true;
  }

  listPublic() {
    return Array.from(this.sessions.values()).map((s) => ({
      sessionId: s.sessionId,
      ...s.meta,
      connectedAt: s.connectedAt,
      lastSeenAt: s.lastSeenAt,
      lastBusinessAt: s.lastBusinessAt,
    }));
  }

  /** 按 target { sessionId?, role?, world? } 路由目标会话 */
  pickSession(target = {}) {
    const all = Array.from(this.sessions.values()).filter((s) => s.conn && !s.conn.closed);
    if (all.length === 0) return null;

    if (target?.sessionId) {
      return all.find((s) => s.sessionId === target.sessionId) || null;
    }

    let candidates = all;
    if (target?.world) {
      candidates = candidates.filter((s) => s.meta.worldId === target.world || s.meta.worldTitle === target.world);
      if (candidates.length === 0) return null;
    }

    if (target?.role) {
      candidates = candidates.filter((s) => s.meta.role === target.role);
      if (candidates.length === 0) return null;
      return candidates[candidates.length - 1];
    }

    // 默认优先 gm，其次最近活跃的任意会话
    const gmSessions = candidates.filter((s) => s.meta.role === 'gm' || s.meta.isGM === true);
    if (gmSessions.length > 0) {
      return gmSessions[gmSessions.length - 1];
    }
    return candidates[candidates.length - 1];
  }

  sendRpc(action, params = {}, { target = {}, timeoutMs = 20000 } = {}) {
    const session = this.pickSession(target);
    if (!session) {
      const err = new Error('当前没有匹配的 Foundry VTT 在线会话，请确认已启用 FVTT Bridge 模块并连接到 Hub');
      err.code = 'NO_SESSION';
      return Promise.reject(err);
    }

    const id = `rpc-${randomUUID()}`;
    const clampedTimeout = Math.max(500, Math.min(120000, Number(timeoutMs) || 20000));

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!this.pending.has(id)) return;
        this.pending.delete(id);
        const err = new Error(`RPC ${action} 等待会话 ${session.sessionId} 响应超时（${clampedTimeout}ms）`);
        err.code = 'RPC_TIMEOUT';
        reject(err);
      }, clampedTimeout);

      this.pending.set(id, {
        resolve,
        reject,
        timer,
        sessionId: session.sessionId,
        action,
        createdAt: Date.now(),
      });

      const sent = session.conn.sendJson({
        type: 'rpc_request',
        id,
        action,
        params,
      });

      if (!sent) {
        clearTimeout(timer);
        this.pending.delete(id);
        const err = new Error(`向会话 ${session.sessionId} 发送 RPC ${action} 失败`);
        err.code = 'SEND_FAILED';
        reject(err);
        return;
      }
      if (action !== 'player.logout') {
        this.touchBusiness(session.sessionId);
      }
    });
  }

  handleRpcResponse(sessionId, msg) {
    const id = msg?.id;
    if (!id || !this.pending.has(id)) return false;
    const p = this.pending.get(id);
    if (p.sessionId !== sessionId) return false;
    clearTimeout(p.timer);
    this.pending.delete(id);
    if (p.action !== 'player.logout') {
      this.touchBusiness(sessionId);
    }

    if (msg.ok) {
      p.resolve({ sessionId, result: msg.result });
    } else {
      const errInfo = msg.error || {};
      const err = new Error(errInfo.message || `RPC ${p.action} 执行失败`);
      err.code = errInfo.code || 'RPC_ERROR';
      err.details = errInfo.details ?? null;
      p.reject(err);
    }
    return true;
  }

  closeAll(reason = 'hub-shutdown') {
    for (const s of Array.from(this.sessions.values())) {
      try {
        s.conn.close(1001, reason);
      } catch {
        // 忽略
      }
      this.remove(s.sessionId, reason);
    }
  }
}
