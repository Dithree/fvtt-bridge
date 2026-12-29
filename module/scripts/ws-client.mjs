/**
 * 浏览器端 WebSocket 桥接客户端：指数退避重连、心跳、hello/welcome、RPC 分发与事件发送。
 */
export class BridgeWsClient {
  constructor({
    getUrl,
    getToken,
    getSessionMeta,
    onRpc,
    onStateChange,
    debug = () => false,
  }) {
    this.getUrl = getUrl;
    this.getToken = getToken;
    this.getSessionMeta = getSessionMeta;
    this.onRpc = onRpc;
    this.onStateChange = onStateChange || (() => {});
    this.debug = debug;

    this.ws = null;
    this.state = 'disconnected';
    this.sessionId = null;
    this.manualStop = false;
    this.reconnectDelayMs = 1000;
    this.reconnectTimer = null;
    this.pingTimer = null;
  }

  _log(...args) {
    if (this.debug()) {
      console.log('[fvtt-bridge]', ...args);
    }
  }

  _setState(state, detail = '') {
    this.state = state;
    this.onStateChange(state, detail);
  }

  connect() {
    this.manualStop = false;
    this._clearTimers();
    if (this.ws && (this.ws.readyState === 0 || this.ws.readyState === 1)) {
      return;
    }

    const baseUrl = String(this.getUrl() || 'ws://127.0.0.1:30990/ws').trim();
    const token = String(this.getToken() || '').trim();
    let fullUrl = baseUrl;
    if (token) {
      const sep = baseUrl.includes('?') ? '&' : '?';
      fullUrl = `${baseUrl}${sep}token=${encodeURIComponent(token)}`;
    }

    this._setState('connecting', baseUrl);
    let ws;
    try {
      ws = new WebSocket(fullUrl);
    } catch (err) {
      this._setState('error', err?.message || String(err));
      this._scheduleReconnect();
      return;
    }
    this.ws = ws;

    ws.addEventListener('open', () => {
      this._log('WS 已连接，发送 hello');
      this.reconnectDelayMs = 1000;
      const meta = this.getSessionMeta();
      ws.send(JSON.stringify({
        type: 'hello',
        token,
        protocolVersion: 1,
        session: meta,
      }));
      this._startHeartbeat();
    });

    ws.addEventListener('message', async (ev) => {
      let msg;
      try {
        msg = JSON.parse(String(ev.data));
      } catch {
        return;
      }

      if (msg.type === 'welcome') {
        this.sessionId = msg.sessionId || null;
        this._setState('connected', this.sessionId || '');
        this._log('握手成功 sessionId=', this.sessionId);
        return;
      }

      if (msg.type === 'ping') {
        ws.send(JSON.stringify({ type: 'pong', ts: msg.ts ?? Date.now() }));
        return;
      }

      if (msg.type === 'pong') {
        return;
      }

      if (msg.type === 'rpc_request') {
        const { id, action, params } = msg;
        this._log('RPC 请求:', action, id);
        try {
          const result = await this.onRpc(action, params || {});
          if (ws.readyState === 1) {
            ws.send(JSON.stringify({
              type: 'rpc_response',
              id,
              ok: true,
              result,
            }));
          }
        } catch (err) {
          if (ws.readyState === 1) {
            ws.send(JSON.stringify({
              type: 'rpc_response',
              id,
              ok: false,
              error: {
                code: err?.code || 'HANDLER_ERROR',
                message: err?.message || String(err),
                details: err?.details ?? null,
              },
            }));
          }
        }
      }
    });

    ws.addEventListener('close', (ev) => {
      this._clearPing();
      this.sessionId = null;
      if (this.ws === ws) this.ws = null;
      this._log('WS 断开:', ev.code, ev.reason);
      if (this.manualStop) {
        this._setState('disconnected', 'manual');
        return;
      }
      this._setState(ev.code === 4001 ? 'error' : 'disconnected', ev.reason || String(ev.code));
      if (ev.code !== 4001) {
        this._scheduleReconnect();
      }
    });

    ws.addEventListener('error', () => {
      this._setState('error', 'ws-error');
    });
  }

  disconnect() {
    this.manualStop = true;
    this._clearTimers();
    if (this.ws) {
      try {
        this.ws.close(1000, 'manual-disconnect');
      } catch {
        // 忽略
      }
      this.ws = null;
    }
    this.sessionId = null;
    this._setState('disconnected', 'manual');
  }

  emitEvent(event, payload = {}) {
    if (!this.ws || this.ws.readyState !== 1 || !this.sessionId) return false;
    try {
      this.ws.send(JSON.stringify({
        type: 'event',
        event: String(event),
        payload,
        ts: Date.now(),
      }));
      return true;
    } catch {
      return false;
    }
  }

  _startHeartbeat() {
    this._clearPing();
    this.pingTimer = setInterval(() => {
      if (this.ws && this.ws.readyState === 1) {
        try {
          this.ws.send(JSON.stringify({ type: 'ping', ts: Date.now() }));
        } catch {
          // 忽略
        }
      }
    }, 20000);
  }

  _clearPing() {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  _clearTimers() {
    this._clearPing();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  _scheduleReconnect() {
    if (this.manualStop || this.reconnectTimer) return;
    const delay = this.reconnectDelayMs;
    this.reconnectDelayMs = Math.min(30000, this.reconnectDelayMs * 2);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }
}
