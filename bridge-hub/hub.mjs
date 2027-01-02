/**
 * FVTT Bridge 本地单端口 HTTP + WebSocket 中枢（零第三方依赖）。
 * 默认监听 127.0.0.1:30990，供 Foundry 模块（WS）、MCP Server 与未来外部 Bot（HTTP/SSE）共用。
 */
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createChatWakeWatcher } from './chat-wake-watcher.mjs';
import { createPlayerLauncher } from './player-launcher.mjs';
import { SessionRegistry } from './session-registry.mjs';
import { UndoStore } from './undo-store.mjs';
import { acceptWebSocketUpgrade } from './ws-server.mjs';
import { createContentFactory } from '../content-factory/index.mjs';
import { loadBridgeSettings, saveBridgeSettings } from './settings-store.mjs';
import { createSshTunnelManager } from './ssh-tunnel.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const HUB_VERSION = '1.7.2';
export const DEFAULT_HOST = '127.0.0.1';
export const DEFAULT_PORT = 30990;

function isLoopbackHost(host) {
  return host === '127.0.0.1' || host === '::1' || host === 'localhost';
}

function loadOrCreateToken(dataDir, explicitToken) {
  if (explicitToken) return String(explicitToken).trim();
  const envTok = String(process.env.FVTT_BRIDGE_TOKEN || '').trim();
  if (envTok) return envTok;

  mkdirSync(dataDir, { recursive: true });
  const tokenFile = join(dataDir, '.bridge-token');
  if (existsSync(tokenFile)) {
    const existing = readFileSync(tokenFile, 'utf8').trim();
    if (existing.length >= 16) return existing;
  }
  const generated = randomBytes(16).toString('hex');
  writeFileSync(tokenFile, `${generated}\n`, 'utf8');
  return generated;
}

function readJsonBody(req, maxBytes = 32 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        const err = new Error('请求体超过上限');
        err.code = 'BODY_TOO_LARGE';
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (e) {
        const err = new Error(`JSON 解析失败: ${e.message}`);
        err.code = 'INVALID_JSON';
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function setLocalCors(req, res) {
  const origin = String(req.headers.origin || '');
  if (!origin) return;
  try {
    const u = new URL(origin);
    if (isLoopbackHost(u.hostname)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Bridge-Token');
    }
  } catch {
    // 忽略非法 Origin
  }
}

function sendJson(res, statusCode, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body, 'utf8'),
  });
  res.end(body);
}

const ALLOWED_IMAGE_EXT_BY_MIME = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
};

const ALLOWED_IMAGE_MIME_BY_EXT = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

function sanitizeUploadFilename(rawName, rawMime) {
  const mimeLower = String(rawMime || '').trim().toLowerCase().split(';')[0].trim();
  const baseRaw = String(rawName || '')
    .trim()
    .replace(/[\x00-\x1f\x7f]/g, '')
    .split(/[\\/]/)
    .pop() || '';
  const safeBase = baseRaw.replace(/\.\./g, '_').replace(/[^\p{L}\p{N}._-]/gu, '_').trim();
  const dotIdx = safeBase.lastIndexOf('.');
  let stem = dotIdx > 0 ? safeBase.slice(0, dotIdx) : safeBase;
  let ext = dotIdx > 0 ? safeBase.slice(dotIdx).toLowerCase() : '';

  if (ext && !ALLOWED_IMAGE_MIME_BY_EXT[ext]) {
    return { error: `不支持的图片扩展名: ${ext}` };
  }
  if (!ext) {
    ext = ALLOWED_IMAGE_EXT_BY_MIME[mimeLower] || '';
    if (!ext) return { error: `不支持的图片类型: ${mimeLower || '未知'}` };
  }
  if (!stem || stem === '.' || stem === '_') {
    stem = `upload-${Date.now()}`;
  }
  if (stem.length > 80) stem = stem.slice(0, 80);
  const resolvedMime = ALLOWED_IMAGE_MIME_BY_EXT[ext] || mimeLower || 'application/octet-stream';
  return { filename: `${stem}${ext}`, mimeType: resolvedMime };
}

function sanitizeUploadSubdir(rawSubdir) {
  if (rawSubdir === undefined || rawSubdir === null) return { subdir: '' };
  const s = String(rawSubdir).trim();
  if (!s) return { subdir: '' };
  if (/[\x00-\x1f\x7f\\/]/.test(s) || s.includes('..') || s.startsWith('.')) {
    return { error: `非法子目录名: ${s}` };
  }
  const clean = s.replace(/[^\p{L}\p{N}._-]/gu, '_').trim();
  if (!clean || clean.startsWith('.')) return { error: `非法子目录名: ${s}` };
  return { subdir: clean };
}

/** 验证 token：显式带了错误 token 一律拒绝；空 token 仅在 allowLocalNoToken 时放行 */
function isTokenValid(provided, expectedToken, allowLocalNoToken) {
  const p = String(provided || '').trim();
  if (!p) return Boolean(allowLocalNoToken);
  return p === expectedToken;
}

export async function startHub(options = {}) {
  const host = options.host || process.env.FVTT_BRIDGE_HOST || DEFAULT_HOST;
  const port = options.port !== undefined
    ? Number(options.port)
    : Number(process.env.FVTT_BRIDGE_PORT || DEFAULT_PORT);
  const dataDir = options.dataDir || HERE;
  const token = loadOrCreateToken(dataDir, options.token);
  const uploadDir = String(options.uploadDir || process.env.FVTT_UPLOAD_DIR || '').trim();
  const rawUploadMode = String(options.uploadMode || process.env.FVTT_UPLOAD_MODE || 'auto').trim().toLowerCase();
  const uploadMode = rawUploadMode === 'local' || rawUploadMode === 'rpc' ? rawUploadMode : 'auto';
  const uploadRelPrefix = String(options.uploadRelPrefix || process.env.FVTT_UPLOAD_REL_PREFIX || 'fvtt-bridge-uploads')
    .trim()
    .replace(/^\/+|\/+$/g, '');
  const envFilePath = options.envFilePath || join(HERE, '..', '.env');
  const settingsUiPath = options.settingsUiPath || join(HERE, '..', 'mcp-server', 'ui', 'settings.html');
  const sshTunnel = createSshTunnelManager({ getConfig: () => loadBridgeSettings(envFilePath).values });

  const requireTokenEnv = String(process.env.FVTT_BRIDGE_REQUIRE_TOKEN || '') === '1';
  const allowNoTokenEnv = process.env.FVTT_BRIDGE_ALLOW_LOCAL_NO_TOKEN;
  let allowLocalNoToken;
  if (options.allowLocalNoToken !== undefined) {
    allowLocalNoToken = Boolean(options.allowLocalNoToken);
  } else if (requireTokenEnv) {
    allowLocalNoToken = false;
  } else if (allowNoTokenEnv !== undefined) {
    allowLocalNoToken = allowNoTokenEnv !== '0' && allowNoTokenEnv !== 'false';
  } else {
    allowLocalNoToken = isLoopbackHost(host);
  }

  const undoFilePath = options.undoFilePath || join(dataDir, '.undo-snapshots.json');
  const registry = new SessionRegistry();
  const undoStore = new UndoStore(undoFilePath, { maxEntries: options.maxUndoEntries || 100 });
  const factory = createContentFactory(options.factoryOptions || {});
  /** @type {Set<import('node:http').ServerResponse>} */
  const sseClients = new Set();
  const recentWsEvents = [];
  const recordWsEvent = (ev) => {
    recentWsEvents.push({ ts: new Date().toISOString(), ...ev });
    if (recentWsEvents.length > 10) recentWsEvents.shift();
  };
  const startedAt = Date.now();
  let actualPortRef = port;
  const playerLauncher = createPlayerLauncher({
    registry,
    wsUrlProvider: () => `ws://${host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host}:${actualPortRef}/ws`,
    token,
  });

  function broadcastEvent(eventName, payload, sessionId) {
    const data = JSON.stringify({ event: eventName, payload, sessionId, ts: Date.now() });
    const frame = `event: ${eventName}\ndata: ${data}\n\n`;
    for (const res of Array.from(sseClients)) {
      try {
        res.write(frame);
      } catch {
        sseClients.delete(res);
      }
    }
  }

  const wakeWatcherWorldsDir = String(options.worldsDir || process.env.FVTT_WORLDS_DIR || '').trim();
  const wakeWatcherDisabled = String(process.env.FVTT_WAKE_WATCHER || '').trim() === '0';
  const wakeWatcher = (!wakeWatcherDisabled && wakeWatcherWorldsDir)
    ? createChatWakeWatcher({
      worldsDir: wakeWatcherWorldsDir,
      fvttUrl: options.fvttUrl || process.env.FVTT_URL || 'http://127.0.0.1:30000',
      explicitWorld: options.wakeWorld || process.env.FVTT_WAKE_WORLD || '',
      keywords: options.wakeKeywords ?? (process.env.FVTT_WAKE_KEYWORDS || '@ai'),
      pollMs: options.wakePollMs ?? Number(process.env.FVTT_WAKE_POLL_MS || 1000),
      hasActiveSession: () => registry.listPublic().length > 0,
      onWake: (payload) => broadcastEvent('chat.wake', payload, 'server-wal'),
    })
    : null;
  wakeWatcher?.start();

  const server = createServer(async (req, res) => {
    setLocalCors(req, res);
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const urlObj = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    const pathname = urlObj.pathname;

    try {
      if (req.method === 'GET' && pathname === '/health') {
        return sendJson(res, 200, {
          ok: true,
          version: HUB_VERSION,
          pid: process.pid,
          host,
          port: server.address()?.port ?? port,
          uptimeSec: Math.round((Date.now() - startedAt) / 1000),
          sessions: registry.listPublic(),
          tokenRequired: !allowLocalNoToken,
          uploadMode,
          undoCount: undoStore.count,
          wakeWatcher: wakeWatcher ? wakeWatcher.getStatus() : { enabled: false },
          recentWsEvents,
        });
      }

      if (req.method === 'GET' && pathname === '/sessions') {
        return sendJson(res, 200, { ok: true, sessions: registry.listPublic() });
      }

      if (req.method === 'GET' && (pathname === '/' || pathname === '/settings')) {
        try {
          const html = readFileSync(settingsUiPath, 'utf8');
          res.writeHead(200, {
            'Content-Type': 'text/html; charset=utf-8',
            'Cache-Control': 'no-store',
          });
          res.end(html);
          return;
        } catch {
          return sendJson(res, 404, { ok: false, error: { code: 'SETTINGS_UI_NOT_FOUND', message: '找不到设置页文件: ' + settingsUiPath } });
        }
      }

      // 除 /health 与 /sessions 外，非本地回环模式一律强制校验 Bridge Token
      if (!allowLocalNoToken && (
        pathname === '/rpc'
        || pathname === '/events'
        || pathname === '/assets/upload'
        || pathname.startsWith('/factory/')
        || pathname === '/undo'
        || pathname.startsWith('/undo/')
        || pathname.startsWith('/player/')
        || pathname === '/api/settings'
        || pathname.startsWith('/tunnel/')
      )) {
        const authHdr = String(req.headers.authorization || '').trim();
        const bearerTok = /^bearer\s+(.+)$/i.exec(authHdr)?.[1]?.trim() || '';
        const providedTok = req.headers['x-bridge-token'] || bearerTok || urlObj.searchParams.get('token') || '';
        if (!isTokenValid(providedTok, token, allowLocalNoToken)) {
          return sendJson(res, 401, {
            ok: false,
            error: { code: 'UNAUTHORIZED', message: 'Bridge Token 校验失败' },
          });
        }
      }

      if (req.method === 'GET' && pathname === '/api/settings') {
        const settings = loadBridgeSettings(envFilePath);
        return sendJson(res, 200, {
          ok: true,
          settings,
          hub: {
            version: HUB_VERSION,
            host,
            port: server.address()?.port ?? port,
            uptimeSec: Math.round((Date.now() - startedAt) / 1000),
            sessions: registry.listPublic(),
            tokenRequired: !allowLocalNoToken,
          },
          tunnel: await sshTunnel.status(),
        });
      }

      if (req.method === 'POST' && pathname === '/api/settings') {
        const body = await readJsonBody(req);
        const patch = body?.settings || body || {};
        try {
          const settings = saveBridgeSettings(envFilePath, patch);
          return sendJson(res, 200, { ok: true, saved: true, settings, tunnel: await sshTunnel.status() });
        } catch (err) {
          return sendJson(res, 400, {
            ok: false,
            error: { code: err?.code || 'INVALID_SETTING', message: err?.message || String(err) },
          });
        }
      }

      if (req.method === 'GET' && pathname === '/tunnel/status') {
        return sendJson(res, 200, { ok: true, tunnel: await sshTunnel.status() });
      }

      if (req.method === 'POST' && pathname === '/tunnel/start') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, await sshTunnel.start(body || {}));
      }

      if (req.method === 'POST' && pathname === '/tunnel/stop') {
        return sendJson(res, 200, await sshTunnel.stop());
      }

      if (req.method === 'POST' && pathname === '/factory/lookup') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, factory.lookupReference(body || {}));
      }

      if (req.method === 'POST' && pathname === '/factory/build') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, factory.buildDocument(body || {}));
      }

      if (req.method === 'POST' && pathname === '/factory/validate') {
        const body = await readJsonBody(req);
        const validation = factory.validateDocument(body?.document, body?.options || {});
        return sendJson(res, 200, { ok: validation.valid, validation });
      }

      if (req.method === 'POST' && pathname === '/assets/upload') {
        const useLocal = uploadMode === 'local' || (uploadMode === 'auto' && Boolean(uploadDir));
        if (useLocal && !uploadDir) {
          return sendJson(res, 503, {
            ok: false,
            error: { code: 'UPLOAD_NOT_CONFIGURED', message: 'FVTT_UPLOAD_MODE=local 但未配置 FVTT_UPLOAD_DIR' },
          });
        }
        const body = await readJsonBody(req, 16 * 1024 * 1024);
        const subCheck = sanitizeUploadSubdir(body?.subdir);
        if (subCheck.error) {
          return sendJson(res, 400, { ok: false, error: { code: 'INVALID_SUBDIR', message: subCheck.error } });
        }
        const rawDataUri = String(body?.dataBase64 || '').trim();
        const dataUriMatch = /^data:([^;,]+);base64,/i.exec(rawDataUri);
        const mimeHint = body?.mimeType || (dataUriMatch ? dataUriMatch[1] : '');
        const b64 = dataUriMatch ? rawDataUri.slice(dataUriMatch[0].length) : rawDataUri;
        const nameCheck = sanitizeUploadFilename(body?.filename, mimeHint);
        if (nameCheck.error) {
          return sendJson(res, 400, { ok: false, error: { code: 'INVALID_FILE_TYPE', message: nameCheck.error } });
        }
        const buf = Buffer.from(b64, 'base64');
        if (!buf.length) {
          return sendJson(res, 400, { ok: false, error: { code: 'EMPTY_FILE', message: '上传文件内容为空' } });
        }
        if (buf.length > MAX_UPLOAD_BYTES) {
          return sendJson(res, 413, { ok: false, error: { code: 'FILE_TOO_LARGE', message: '上传文件超过 10MB 上限' } });
        }
        const relPath = `${uploadRelPrefix}/${subCheck.subdir ? `${subCheck.subdir}/` : ''}${nameCheck.filename}`;
        if (useLocal) {
          const targetDir = subCheck.subdir ? join(uploadDir, subCheck.subdir) : uploadDir;
          mkdirSync(targetDir, { recursive: true, mode: 0o755 });
          const targetPath = join(targetDir, nameCheck.filename);
          writeFileSync(targetPath, buf);
          try { chmodSync(targetPath, 0o644); } catch { /* Windows 忽略 */ }
          return sendJson(res, 200, {
            ok: true,
            filename: nameCheck.filename,
            relPath,
            sizeBytes: buf.length,
            mimeType: nameCheck.mimeType,
            via: 'local-fs',
          });
        }
        const targetDir = subCheck.subdir ? `${uploadRelPrefix}/${subCheck.subdir}` : uploadRelPrefix;
        try {
          const rpcRes = await registry.sendRpc(
            'file.upload',
            { targetDir, filename: nameCheck.filename, mimeType: nameCheck.mimeType, dataBase64: b64 },
            { target: body?.target || {}, timeoutMs: 45_000 },
          );
          return sendJson(res, 200, {
            ok: true,
            filename: nameCheck.filename,
            relPath: rpcRes?.result?.relPath || relPath,
            sizeBytes: buf.length,
            mimeType: nameCheck.mimeType,
            via: 'foundry-filepicker',
          });
        } catch (rpcErr) {
          const code = rpcErr?.code || 'UPLOAD_RPC_FAILED';
          const status = code === 'NO_SESSION' ? 503 : 502;
          const msg = code === 'NO_SESSION'
            ? '未配置本地 FVTT_UPLOAD_DIR，且当前无在线 Foundry 会话可执行 file.upload RPC'
            : (rpcErr?.message || '远程 file.upload RPC 失败');
          return sendJson(res, status, { ok: false, error: { code, message: msg } });
        }
      }

      if (req.method === 'GET' && pathname === '/events') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
        });
        res.write(': connected\n\n');
        sseClients.add(res);
        req.on('close', () => sseClients.delete(res));
        return;
      }

      if (req.method === 'POST' && pathname === '/rpc') {
        const body = await readJsonBody(req);
        const action = String(body?.action || '').trim();
        if (!action) {
          return sendJson(res, 400, { ok: false, error: { code: 'MISSING_ACTION', message: '缺少 action 参数' } });
        }
        try {
          const { sessionId, result } = await registry.sendRpc(action, body.params || {}, {
            target: body.target || {},
            timeoutMs: body.timeoutMs,
          });
          return sendJson(res, 200, { ok: true, sessionId, result });
        } catch (err) {
          return sendJson(res, 200, {
            ok: false,
            error: {
              code: err?.code || 'RPC_ERROR',
              message: err?.message || String(err),
              details: err?.details ?? null,
            },
          });
        }
      }

      if (req.method === 'GET' && pathname === '/undo') {
        const limit = Number(urlObj.searchParams.get('limit') || 20);
        return sendJson(res, 200, { ok: true, snapshots: undoStore.list(limit) });
      }

      if (req.method === 'POST' && pathname === '/undo/save') {
        const body = await readJsonBody(req);
        const rec = undoStore.save(body || {});
        return sendJson(res, 200, { ok: true, snapshotId: rec.snapshotId, snapshot: rec });
      }

      if (req.method === 'POST' && pathname === '/undo/restore') {
        const body = await readJsonBody(req);
        const snapshotId = String(body?.snapshotId || '').trim();
        const rec = snapshotId
          ? undoStore.get(snapshotId)
          : undoStore.entries[undoStore.entries.length - 1] || null;
        if (!rec) {
          return sendJson(res, 404, { ok: false, error: { code: 'UNDO_NOT_FOUND', message: `找不到 Undo 快照: ${snapshotId || '(latest)'}` } });
        }
        try {
          const { sessionId, result } = await registry.sendRpc(
            'document.restore_snapshot',
            { snapshot: rec },
            { target: body.target || (rec.worldId ? { world: rec.worldId } : {}), timeoutMs: body.timeoutMs }
          );
          undoStore.markRestored(rec.snapshotId);
          return sendJson(res, 200, { ok: true, sessionId, snapshotId: rec.snapshotId, result });
        } catch (err) {
          return sendJson(res, 200, {
            ok: false,
            snapshotId: rec.snapshotId,
            error: {
              code: err?.code || 'UNDO_RESTORE_FAILED',
              message: err?.message || String(err),
              details: err?.details ?? null,
            },
          });
        }
      }

      if (req.method === 'GET' && pathname === '/player/list') {
        return sendJson(res, 200, { ok: true, players: playerLauncher.list() });
      }

      if (req.method === 'POST' && pathname === '/player/launch') {
        const body = await readJsonBody(req);
        try {
          const launched = await playerLauncher.launch(body || {});
          return sendJson(res, 200, launched);
        } catch (err) {
          return sendJson(res, 200, {
            ok: false,
            error: { code: 'PLAYER_LAUNCH_FAILED', message: err?.message || String(err) },
          });
        }
      }

      if (req.method === 'POST' && pathname === '/player/stop') {
        const body = await readJsonBody(req);
        return sendJson(res, 200, await playerLauncher.stop(body || {}));
      }

      sendJson(res, 404, { ok: false, error: { code: 'NOT_FOUND', message: `未知路由: ${req.method} ${pathname}` } });
    } catch (err) {
      sendJson(res, 500, {
        ok: false,
        error: { code: err?.code || 'INTERNAL_ERROR', message: err?.message || String(err) },
      });
    }
  });

  server.on('upgrade', (req, socket, head) => {
    const urlObj = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    const origin = String(req.headers.origin || '');
    if (urlObj.pathname !== '/ws') {
      recordWsEvent({ stage: 'upgrade_reject', pathname: urlObj.pathname, origin, hasQueryToken: urlObj.searchParams.has('token'), reason: 'bad_path' });
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    const queryToken = urlObj.searchParams.get('token') || '';
    if (queryToken && queryToken !== token) {
      recordWsEvent({ stage: 'upgrade_reject', pathname: urlObj.pathname, origin, hasQueryToken: true, reason: 'bad_query_token' });
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    const conn = acceptWebSocketUpgrade(req, socket, head);
    if (!conn) {
      recordWsEvent({ stage: 'upgrade_reject', pathname: urlObj.pathname, origin, hasQueryToken: Boolean(queryToken), reason: 'bad_ws_headers' });
      return;
    }

    const entry = registry.register(conn, { role: 'unknown' });
    let authenticated = Boolean(queryToken === token);
    let helloReceived = false;

    const authTimer = setTimeout(() => {
      if (!helloReceived) {
        recordWsEvent({ stage: 'hello_timeout', pathname: urlObj.pathname, origin, hasQueryToken: Boolean(queryToken), reason: 'hello-timeout' });
        conn.close(4008, 'hello-timeout');
      }
    }, 10000);
    authTimer.unref?.();

    conn.on('message', (raw, isBinary) => {
      if (isBinary) return;
      registry.touch(entry.sessionId);
      let msg;
      try {
        msg = JSON.parse(raw);
      } catch {
        conn.sendJson({ type: 'error', code: 'INVALID_JSON', message: '无法解析 JSON 消息' });
        return;
      }

      if (msg.type === 'hello') {
        const helloToken = msg.token || queryToken;
        if (!isTokenValid(helloToken, token, allowLocalNoToken)) {
          recordWsEvent({ stage: 'hello_reject', pathname: urlObj.pathname, origin, hasQueryToken: Boolean(queryToken), reason: 'unauthorized' });
          conn.sendJson({ type: 'error', code: 'UNAUTHORIZED', message: 'Bridge Token 校验失败' });
          conn.close(4001, 'unauthorized');
          return;
        }
        authenticated = true;
        helloReceived = true;
        clearTimeout(authTimer);
        registry.updateHello(entry.sessionId, msg.session || {});
        recordWsEvent({ stage: 'connected', pathname: urlObj.pathname, origin, hasQueryToken: Boolean(queryToken), reason: 'ok' });
        conn.sendJson({
          type: 'welcome',
          sessionId: entry.sessionId,
          serverVersion: HUB_VERSION,
          protocolVersion: 1,
        });
        broadcastEvent('bridge.session_connected', { sessionId: entry.sessionId, ...entry.meta }, entry.sessionId);
        return;
      }

      if (msg.type === 'ping') {
        conn.sendJson({ type: 'pong', ts: msg.ts ?? Date.now() });
        return;
      }

      if (msg.type === 'pong') {
        return;
      }

      if (!authenticated) {
        conn.close(4001, 'not-authenticated');
        return;
      }

      if (msg.type === 'rpc_response') {
        registry.handleRpcResponse(entry.sessionId, msg);
        return;
      }

      if (msg.type === 'event') {
        const evName = String(msg.event || 'foundry.event');
        registry.touchBusiness(entry.sessionId);
        broadcastEvent(evName, msg.payload ?? {}, entry.sessionId);
      }
    });

    conn.on('close', (code, reason) => {
      clearTimeout(authTimer);
      registry.remove(entry.sessionId, `${code}:${reason}`);
      broadcastEvent('bridge.session_disconnected', { sessionId: entry.sessionId, code, reason }, entry.sessionId);
    });

    conn.on('error', () => {
      // 错误事件由 close 收尾清理
    });
  });

  // SSE 定期心跳，防止中间层超时断连
  const ssePingTimer = setInterval(() => {
    for (const res of Array.from(sseClients)) {
      try {
        res.write(': ping\n\n');
      } catch {
        sseClients.delete(res);
      }
    }
  }, 15000);
  ssePingTimer.unref?.();

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      server.removeListener('error', reject);
      resolve();
    });
  });

  const actualPort = server.address().port;
  actualPortRef = actualPort;

  const bootSettings = loadBridgeSettings(envFilePath);
  if (
    isLoopbackHost(host)
    && bootSettings.values.FVTT_AUTO_START_TUNNEL === 'true'
    && bootSettings.values.FVTT_SSH_TARGET
    && options.disableAutoTunnel !== true
  ) {
    sshTunnel.start().catch(() => {});
  }
  const httpUrl = `http://${host}:${actualPort}`;
  const wsUrl = `ws://${host}:${actualPort}/ws`;

  return {
    host,
    port: actualPort,
    token,
    url: httpUrl,
    wsUrl,
    registry,
    undoStore,
    playerLauncher,
    sshTunnel,
    async close() {
      wakeWatcher?.stop();
      sshTunnel.stopSync();
      playerLauncher.stopAll();
      clearInterval(ssePingTimer);
      for (const res of Array.from(sseClients)) {
        try {
          res.end();
        } catch {
          // 忽略
        }
      }
      sseClients.clear();
      registry.closeAll('hub-shutdown');
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

// 作为主脚本直接启动时运行监听
const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  startHub()
    .then((hub) => {
      console.log(`[fvtt-bridge-hub] v${HUB_VERSION} listening on ${hub.url} (ws: ${hub.wsUrl})`);
      const shutdown = () => {
        hub.close().finally(() => process.exit(0));
      };
      process.on('SIGINT', shutdown);
      process.on('SIGTERM', shutdown);
    })
    .catch((err) => {
      console.error(`[fvtt-bridge-hub] 启动失败: ${err?.stack || err}`);
      process.exit(1);
    });
}
