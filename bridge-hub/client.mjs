/**
 * Bridge Hub 轻量 HTTP 客户端，供 MCP Server / CLI 复用。
 * 支持自动探测并后台拉起本地 bridge-hub/hub.mjs。
 */
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const DEFAULT_HUB_SCRIPT = join(HERE, 'hub.mjs');

async function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

export function createHubClient({
  host = process.env.FVTT_BRIDGE_HOST || '127.0.0.1',
  port = Number(process.env.FVTT_BRIDGE_PORT || 30990),
  token = process.env.FVTT_BRIDGE_TOKEN || '',
  hubScriptPath = DEFAULT_HUB_SCRIPT,
  autoStart = true,
} = {}) {
  const baseUrl = `http://${host}:${port}`;

  async function requestJson(method, path, body = undefined, timeoutMs = 15000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const headers = {};
      if (token) headers['X-Bridge-Token'] = token;
      const init = { method, headers, signal: controller.signal };
      if (body !== undefined) {
        headers['Content-Type'] = 'application/json';
        init.body = JSON.stringify(body);
      }
      const res = await fetch(`${baseUrl}${path}`, init);
      const data = await res.json();
      return { status: res.status, data };
    } finally {
      clearTimeout(timer);
    }
  }

  async function health(timeoutMs = 2000) {
    const { data } = await requestJson('GET', '/health', undefined, timeoutMs);
    return data;
  }

  async function ensureHubRunning(maxWaitMs = 5000) {
    try {
      return await health(1200);
    } catch {
      if (!autoStart) {
        throw new Error(`无法连接 FVTT Bridge Hub (${baseUrl})，且 autoStart 已关闭`);
      }
    }

    const child = spawn(process.execPath, [hubScriptPath], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env: {
        ...process.env,
        FVTT_BRIDGE_HOST: host,
        FVTT_BRIDGE_PORT: String(port),
        ...(token ? { FVTT_BRIDGE_TOKEN: token } : {}),
      },
    });
    child.unref();

    const deadline = Date.now() + maxWaitMs;
    let lastErr;
    while (Date.now() < deadline) {
      await sleep(150);
      try {
        return await health(1000);
      } catch (e) {
        lastErr = e;
      }
    }
    throw new Error(`自动拉起 FVTT Bridge Hub (${baseUrl}) 超时: ${lastErr?.message || 'unknown'}`);
  }

  async function sessions() {
    await ensureHubRunning();
    const { data } = await requestJson('GET', '/sessions');
    return data;
  }

  async function rpc(action, params = {}, { target = {}, timeoutMs = 25000 } = {}) {
    await ensureHubRunning();
    const { data } = await requestJson(
      'POST',
      '/rpc',
      { action, params, target, timeoutMs },
      Math.max(timeoutMs + 3000, 135000)
    );
    return data;
  }

  async function listUndo(limit = 20) {
    await ensureHubRunning();
    const { data } = await requestJson('GET', `/undo?limit=${encodeURIComponent(limit)}`);
    return data;
  }

  async function saveUndo(entry) {
    await ensureHubRunning();
    const { data } = await requestJson('POST', '/undo/save', entry);
    return data;
  }

  async function restoreUndo(snapshotId, target = undefined, timeoutMs = 25000) {
    await ensureHubRunning();
    const { data } = await requestJson('POST', '/undo/restore', { snapshotId, target, timeoutMs }, timeoutMs + 3000);
    return data;
  }

  async function getSettings() {
    await ensureHubRunning();
    const { data } = await requestJson('GET', '/api/settings');
    return data;
  }

  async function saveSettings(settings = {}, opts = {}) {
    await ensureHubRunning();
    const body = { settings };
    if (typeof opts?.playerPassword === 'string' && opts.playerPassword.length > 0) {
      body.playerPassword = opts.playerPassword;
    }
    if (opts?.clearPlayerPassword === true) {
      body.clearPlayerPassword = true;
    }
    const { data } = await requestJson('POST', '/api/settings', body);
    return data;
  }

  async function tunnelStatus() {
    await ensureHubRunning();
    const { data } = await requestJson('GET', '/tunnel/status');
    return data;
  }

  async function tunnelStart(opts = {}) {
    await ensureHubRunning();
    const { data } = await requestJson('POST', '/tunnel/start', opts, 20000);
    return data;
  }

  async function tunnelStop() {
    await ensureHubRunning();
    const { data } = await requestJson('POST', '/tunnel/stop', {}, 10000);
    return data;
  }

  async function headlessStatus() {
    await ensureHubRunning();
    const { data } = await requestJson('GET', '/headless/status');
    return data;
  }

  async function headlessStart(opts = {}) {
    await ensureHubRunning();
    const { data } = await requestJson('POST', '/headless/start', opts, 135000);
    return data;
  }

  async function headlessStop() {
    await ensureHubRunning();
    const { data } = await requestJson('POST', '/headless/stop', {}, 15000);
    return data;
  }

  return {
    baseUrl,
    health,
    ensureHubRunning,
    sessions,
    rpc,
    listUndo,
    saveUndo,
    restoreUndo,
    getSettings,
    saveSettings,
    tunnelStatus,
    tunnelStart,
    tunnelStop,
    headlessStatus,
    headlessStart,
    headlessStop,
  };
}
