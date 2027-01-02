import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { startHub } from '../hub.mjs';
import { loadBridgeSettings, readHeadlessPassword, saveBridgeSettings } from '../settings-store.mjs';
import { validateSshTarget } from '../ssh-tunnel.mjs';

function makeTmpDir() {
  return mkdtempSync(join(tmpdir(), 'fvtt-bridge-hub-test-'));
}

async function connectMockWs(wsUrl, sessionMeta, rpcHandler, token = '') {
  const url = token ? `${wsUrl}?token=${encodeURIComponent(token)}` : wsUrl;
  const ws = new WebSocket(url);
  let welcome = null;

  await new Promise((resolve, reject) => {
    ws.addEventListener('open', () => {
      ws.send(JSON.stringify({
        type: 'hello',
        token,
        protocolVersion: 1,
        session: sessionMeta,
      }));
    }, { once: true });

    ws.addEventListener('message', async (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.type === 'welcome') {
        welcome = msg;
        resolve();
        return;
      }
      if (msg.type === 'rpc_request' && rpcHandler) {
        try {
          const result = await rpcHandler(msg.action, msg.params);
          ws.send(JSON.stringify({ type: 'rpc_response', id: msg.id, ok: true, result }));
        } catch (err) {
          ws.send(JSON.stringify({
            type: 'rpc_response',
            id: msg.id,
            ok: false,
            error: { code: err.code || 'MOCK_ERROR', message: err.message },
          }));
        }
      }
    });

    ws.addEventListener('error', (err) => reject(err), { once: true });
    ws.addEventListener('close', (ev) => {
      if (!welcome) reject(new Error(`WS closed before welcome: ${ev.code} ${ev.reason}`));
    }, { once: true });
  });

  return {
    ws,
    sessionId: welcome.sessionId,
    close: () => new Promise((resolve) => {
      if (ws.readyState >= 2) return resolve();
      ws.addEventListener('close', () => resolve(), { once: true });
      ws.close();
    }),
  };
}

test('hub: health/sessions, multi-session routing (gm/player/world/sessionId)', async () => {
  const dir = makeTmpDir();
  const hub = await startHub({ port: 0, dataDir: dir });
  try {
    const h = await (await fetch(`${hub.url}/health`)).json();
    assert.equal(h.ok, true);
    assert.equal(h.sessions.length, 0);

    const gm = await connectMockWs(
      hub.wsUrl,
      { role: 'gm', isGM: true, worldId: 'newwo', userName: 'Gamemaster' },
      (action, params) => ({ from: 'gm', action, params })
    );
    const player = await connectMockWs(
      hub.wsUrl,
      { role: 'player', isGM: false, worldId: 'testworld', userName: 'TestPlayer' },
      (action, params) => ({ from: 'player', action, params })
    );

    try {
      const sessRes = await (await fetch(`${hub.url}/sessions`)).json();
      assert.equal(sessRes.sessions.length, 2);

      // 默认优先 gm
      const def = await (await fetch(`${hub.url}/rpc`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'world.status' }),
      })).json();
      assert.equal(def.ok, true);
      assert.equal(def.result.from, 'gm');

      // 按 role=player
      const pRes = await (await fetch(`${hub.url}/rpc`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'world.status', target: { role: 'player' } }),
      })).json();
      assert.equal(pRes.ok, true);
      assert.equal(pRes.result.from, 'player');

      // 按 world=testworld
      const wRes = await (await fetch(`${hub.url}/rpc`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'world.status', target: { world: 'testworld' } }),
      })).json();
      assert.equal(wRes.ok, true);
      assert.equal(wRes.result.from, 'player');

      // 按 sessionId
      const sRes = await (await fetch(`${hub.url}/rpc`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'ping', target: { sessionId: gm.sessionId } }),
      })).json();
      assert.equal(sRes.ok, true);
      assert.equal(sRes.sessionId, gm.sessionId);
    } finally {
      await gm.close();
      await player.close();
    }
  } finally {
    await hub.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('hub: >128KB large payload lossless round-trip', async () => {
  const dir = makeTmpDir();
  const hub = await startHub({ port: 0, dataDir: dir });
  try {
    const bigText = '中文大包测试_'.repeat(12000); // > 180KB UTF-8
    const gm = await connectMockWs(
      hub.wsUrl,
      { role: 'gm', isGM: true, worldId: 'newwo' },
      (_action, params) => ({ echoLen: params.blob.length, digest: params.blob.slice(-20) })
    );
    try {
      const res = await (await fetch(`${hub.url}/rpc`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'document.upsert', params: { blob: bigText } }),
      })).json();
      assert.equal(res.ok, true);
      assert.equal(res.result.echoLen, bigText.length);
      assert.equal(res.result.digest, bigText.slice(-20));
    } finally {
      await gm.close();
    }
  } finally {
    await hub.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('hub: rpc error, timeout, and immediate reject on disconnect', async () => {
  const dir = makeTmpDir();
  const hub = await startHub({ port: 0, dataDir: dir });
  try {
    const gm = await connectMockWs(
      hub.wsUrl,
      { role: 'gm', isGM: true, worldId: 'newwo' },
      async (action) => {
        if (action === 'fail') {
          const e = new Error('不允许操作');
          e.code = 'REAL_PC_PROTECTED';
          throw e;
        }
        if (action === 'slow') {
          await new Promise((r) => setTimeout(r, 3000));
          return { late: true };
        }
        return { ok: true };
      }
    );

    const errRes = await (await fetch(`${hub.url}/rpc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'fail' }),
    })).json();
    assert.equal(errRes.ok, false);
    assert.equal(errRes.error.code, 'REAL_PC_PROTECTED');

    const timeoutRes = await (await fetch(`${hub.url}/rpc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'slow', timeoutMs: 550 }),
    })).json();
    assert.equal(timeoutRes.ok, false);
    assert.equal(timeoutRes.error.code, 'RPC_TIMEOUT');

    // 启动挂起 RPC 后立刻断开连接，必须秒级返回 SESSION_DISCONNECTED
    const t0 = Date.now();
    const pendingPromise = fetch(`${hub.url}/rpc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'slow', timeoutMs: 8000 }),
    }).then((r) => r.json());
    await new Promise((r) => setTimeout(r, 80));
    await gm.close();
    const discRes = await pendingPromise;
    assert.equal(discRes.ok, false);
    assert.equal(discRes.error.code, 'SESSION_DISCONNECTED');
    assert.ok(Date.now() - t0 < 2000, '断连后应立即中止 pending RPC');
  } finally {
    await hub.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('hub: SSE /events receives async Foundry event', async () => {
  const dir = makeTmpDir();
  const hub = await startHub({ port: 0, dataDir: dir });
  try {
    const controller = new AbortController();
    const sseRes = await fetch(`${hub.url}/events`, { signal: controller.signal });
    const reader = sseRes.body.getReader();
    const decoder = new TextDecoder();

    const readPromise = (async () => {
      let buf = '';
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        if (buf.includes('event: combat.turn_start')) return buf;
      }
      return buf;
    })();

    const gm = await connectMockWs(hub.wsUrl, { role: 'gm', isGM: true, worldId: 'newwo' });
    gm.ws.send(JSON.stringify({ type: 'event', event: 'combat.turn_start', payload: { round: 2 } }));

    const text = await readPromise;
    assert.ok(text.includes('event: combat.turn_start'));
    assert.ok(text.includes('"round":2'));
    controller.abort();
    await gm.close();
  } finally {
    await hub.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('hub: undo save, persist reload, and restore', async () => {
  const dir = makeTmpDir();
  let hub = await startHub({ port: 0, dataDir: dir });
  let snapshotId;
  try {
    const saved = await (await fetch(`${hub.url}/undo/save`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        label: '创建测试怪',
        worldId: 'newwo',
        docType: 'Actor',
        id: 'AbCdEf1234567890',
        beforeSnapshot: null,
      }),
    })).json();
    assert.equal(saved.ok, true);
    snapshotId = saved.snapshotId;
  } finally {
    await hub.close();
  }

  // 重启 Hub 验证落盘持久化
  hub = await startHub({ port: 0, dataDir: dir });
  try {
    const listed = await (await fetch(`${hub.url}/undo?limit=10`)).json();
    assert.equal(listed.snapshots.length, 1);
    assert.equal(listed.snapshots[0].snapshotId, snapshotId);

    const gm = await connectMockWs(
      hub.wsUrl,
      { role: 'gm', isGM: true, worldId: 'newwo' },
      (action, params) => {
        assert.equal(action, 'document.restore_snapshot');
        assert.equal(params.snapshot.snapshotId, snapshotId);
        return { restored: true };
      }
    );
    try {
      const rest = await (await fetch(`${hub.url}/undo/restore`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ snapshotId }),
      })).json();
      assert.equal(rest.ok, true);
      assert.equal(rest.result.restored, true);
    } finally {
      await gm.close();
    }
  } finally {
    await hub.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('hub: token validation (bad token rejected, requireToken rejects empty)', async () => {
  const dir = makeTmpDir();
  const hub = await startHub({ port: 0, dataDir: dir, allowLocalNoToken: false });
  try {
    await assert.rejects(() => connectMockWs(hub.wsUrl, { role: 'gm' }, null, ''));
    await assert.rejects(() => connectMockWs(hub.wsUrl, { role: 'gm' }, null, 'wrong-token'));
    const ok = await connectMockWs(hub.wsUrl, { role: 'gm' }, null, hub.token);
    await ok.close();
  } finally {
    await hub.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('hub: lastBusinessAt ignores ping heartbeats and updates on event/RPC', async () => {
  const dir = makeTmpDir();
  const hub = await startHub({ port: 0, dataDir: dir });
  try {
    const p = await connectMockWs(hub.wsUrl, { role: 'player', isGM: false });
    try {
      const s0 = (await (await fetch(`${hub.url}/sessions`)).json()).sessions.find((s) => s.sessionId === p.sessionId);
      const biz0 = s0.lastBusinessAt;
      await new Promise((r) => setTimeout(r, 30));
      p.ws.send(JSON.stringify({ type: 'ping', ts: Date.now() }));
      await new Promise((r) => setTimeout(r, 40));
      const s1 = (await (await fetch(`${hub.url}/sessions`)).json()).sessions.find((s) => s.sessionId === p.sessionId);
      assert.equal(s1.lastBusinessAt, biz0, 'ping heartbeat must NOT refresh lastBusinessAt');
      assert.ok(s1.lastSeenAt >= s0.lastSeenAt, 'ping heartbeat should refresh lastSeenAt');

      await new Promise((r) => setTimeout(r, 30));
      p.ws.send(JSON.stringify({ type: 'event', event: 'chat.message', payload: { text: 'hi' } }));
      await new Promise((r) => setTimeout(r, 40));
      const s2 = (await (await fetch(`${hub.url}/sessions`)).json()).sessions.find((s) => s.sessionId === p.sessionId);
      assert.ok(s2.lastBusinessAt > biz0, 'non-heartbeat event must refresh lastBusinessAt');
    } finally {
      await p.close();
    }
  } finally {
    await hub.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('hub: POST /assets/upload auto-falls back to file.upload RPC when uploadDir is empty', async () => {
  const dir = makeTmpDir();
  const hub = await startHub({ port: 0, dataDir: dir, uploadDir: '', uploadMode: 'auto' });
  try {
    const health = await (await fetch(`${hub.url}/health`)).json();
    assert.equal(health.uploadMode, 'auto');

    const gm = await connectMockWs(
      hub.wsUrl,
      { role: 'gm', isGM: true, worldId: 'newwo' },
      (action, params) => {
        assert.equal(action, 'file.upload');
        assert.equal(params.targetDir, 'fvtt-bridge-uploads/portraits');
        assert.equal(params.filename, 'test.png');
        return { ok: true, relPath: `${params.targetDir}/${params.filename}`, via: 'foundry-filepicker' };
      },
    );
    try {
      const pngB64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/j0EAAAAASUVORK5CYII=';
      const resp = await (await fetch(`${hub.url}/assets/upload`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ subdir: 'portraits', filename: 'test.png', mimeType: 'image/png', dataBase64: pngB64 }),
      })).json();
      assert.equal(resp.ok, true);
      assert.equal(resp.via, 'foundry-filepicker');
      assert.equal(resp.relPath, 'fvtt-bridge-uploads/portraits/test.png');
    } finally {
      await gm.close();
    }
  } finally {
    await hub.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('hub: /factory/lookup, /factory/build, and /factory/validate work end-to-end', async () => {
  const dir = makeTmpDir();
  const hub = await startHub({ port: 0, dataDir: dir });
  try {
    const lk = await (await fetch(`${hub.url}/factory/lookup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ category: 'icon', query: 'katana', limit: 3 }),
    })).json();
    assert.ok(Array.isArray(lk.results) && lk.results.length > 0);

    const built = await (await fetch(`${hub.url}/factory/build`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'feat', spec: { name: '剑圣测试特性', description: '<p>ok</p>' } }),
    })).json();
    assert.equal(built.ok, true);
    assert.equal(built.document._id.length, 16);

    const badVal = await (await fetch(`${hub.url}/factory/validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ document: { _id: 'tooLongId12345678', type: 'feat', name: 'bad' } }),
    })).json();
    assert.equal(badVal.ok, false);
    assert.ok(badVal.validation.errors.length > 0);
  } finally {
    await hub.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('settings-store preserves comments/secrets and validateSshTarget rejects unsafe targets', () => {
  const dir = makeTmpDir();
  const envPath = join(dir, '.env');
  const prevTarget = process.env.FVTT_SSH_TARGET;
  const prevAuto = process.env.FVTT_AUTO_START_TUNNEL;
  try {
    writeFileSync(envPath, '# keep comment\nFVTT_BRIDGE_TOKEN=super-secret-value\nFVTT_SSH_TARGET=old@host\n', 'utf8');
    const saved = saveBridgeSettings(envPath, {
      FVTT_SSH_TARGET: 'root@example.com',
      FVTT_AUTO_START_TUNNEL: true,
      FVTT_BRIDGE_TOKEN: 'should-be-ignored',
    });
    assert.equal(saved.values.FVTT_SSH_TARGET, 'root@example.com');
    assert.equal(saved.values.FVTT_AUTO_START_TUNNEL, 'true');
    assert.equal(saved.hasToken, true);
    assert.equal(JSON.stringify(saved).includes('super-secret-value'), false);
    const raw = readFileSync(envPath, 'utf8');
    assert.ok(raw.includes('# keep comment'));
    assert.ok(raw.includes('FVTT_BRIDGE_TOKEN=super-secret-value'));
    assert.ok(raw.includes('FVTT_SSH_TARGET=root@example.com'));

    const reloaded = loadBridgeSettings(envPath);
    assert.equal(reloaded.values.FVTT_SSH_TARGET, 'root@example.com');
    assert.equal(validateSshTarget('root@example.com'), 'root@example.com');
    assert.throws(() => validateSshTarget('-oProxyCommand=id'));
    assert.throws(() => validateSshTarget('root@host;rm -rf /'));
    assert.throws(() => validateSshTarget(''));
  } finally {
    if (prevTarget === undefined) delete process.env.FVTT_SSH_TARGET; else process.env.FVTT_SSH_TARGET = prevTarget;
    if (prevAuto === undefined) delete process.env.FVTT_AUTO_START_TUNNEL; else process.env.FVTT_AUTO_START_TUNNEL = prevAuto;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('hub: serves /settings HTML, /api/settings GET/POST, and /tunnel/status', async () => {
  const dir = makeTmpDir();
  const envPath = join(dir, '.env');
  const prevTarget = process.env.FVTT_SSH_TARGET;
  const hub = await startHub({ port: 0, dataDir: dir, envFilePath: envPath, disableAutoTunnel: true });
  try {
    const htmlRes = await fetch(`${hub.url}/settings`);
    assert.equal(htmlRes.status, 200);
    assert.ok((htmlRes.headers.get('content-type') || '').includes('text/html'));
    const html = await htmlRes.text();
    assert.ok(html.includes('FVTT Bridge 设置'));

    const getRes = await (await fetch(`${hub.url}/api/settings`)).json();
    assert.equal(getRes.ok, true);
    assert.equal(getRes.hub.version, '1.7.4');

    const postRes = await (await fetch(`${hub.url}/api/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ settings: { FVTT_SSH_TARGET: 'user@example.org', FVTT_TUNNEL_LOCAL_PORT: '30011' } }),
    })).json();
    assert.equal(postRes.ok, true);
    assert.equal(postRes.settings.values.FVTT_SSH_TARGET, 'user@example.org');

    const stRes = await (await fetch(`${hub.url}/tunnel/status`)).json();
    assert.equal(stRes.ok, true);
    assert.equal(stRes.tunnel.localPort, 30011);
  } finally {
    if (prevTarget === undefined) delete process.env.FVTT_SSH_TARGET; else process.env.FVTT_SSH_TARGET = prevTarget;
    await hub.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('settings-store normalizes headless settings and supports write-only playerPassword save/clear', () => {
  const dir = makeTmpDir();
  const envPath = join(dir, '.env');
  const savedKeys = [
    'FVTT_URL',
    'FVTT_HEADLESS_USER',
    'FVTT_HEADLESS_ROLE',
    'FVTT_AUTO_HEADLESS_LOGIN',
    'FVTT_HEADLESS_CANVAS',
    'FVTT_HEADLESS_IDLE_SEC',
    'FVTT_PLAYER_PASSWORD',
    'FVTT_PLAYER_USER',
  ];
  const prev = Object.fromEntries(savedKeys.map((k) => [k, process.env[k]]));
  try {
    writeFileSync(envPath, '# keep headless comment\nFVTT_PLAYER_USER=legacy-bot\n', 'utf8');
    assert.equal(loadBridgeSettings(envPath).values.FVTT_HEADLESS_USER, 'legacy-bot');

    const saved = saveBridgeSettings(envPath, {
      FVTT_URL: 'http://127.0.0.1:30000/',
      FVTT_HEADLESS_USER: 'mcp-api',
      FVTT_HEADLESS_ROLE: 'auto',
      FVTT_AUTO_HEADLESS_LOGIN: true,
      FVTT_HEADLESS_CANVAS: false,
      FVTT_HEADLESS_IDLE_SEC: '120',
      FVTT_PLAYER_PASSWORD: 'ignored-in-patch-password',
    }, { playerPassword: 'real-secret-password' });

    assert.equal(saved.values.FVTT_URL, 'http://127.0.0.1:30000');
    assert.equal(saved.values.FVTT_HEADLESS_USER, 'mcp-api');
    assert.equal(saved.values.FVTT_HEADLESS_ROLE, 'auto');
    assert.equal(saved.values.FVTT_AUTO_HEADLESS_LOGIN, 'true');
    assert.equal(saved.values.FVTT_HEADLESS_CANVAS, 'false');
    assert.equal(saved.values.FVTT_HEADLESS_IDLE_SEC, '120');
    assert.equal(saved.hasPlayerPassword, true);
    assert.equal(JSON.stringify(saved).includes('real-secret-password'), false);
    assert.equal(JSON.stringify(saved).includes('ignored-in-patch-password'), false);
    assert.equal(readHeadlessPassword(envPath), 'real-secret-password');

    const cleared = saveBridgeSettings(envPath, {}, { clearPlayerPassword: true });
    assert.equal(cleared.hasPlayerPassword, false);
    assert.equal(readHeadlessPassword(envPath), '');

    assert.throws(() => saveBridgeSettings(envPath, { FVTT_HEADLESS_ROLE: 'admin' }));
    assert.throws(() => saveBridgeSettings(envPath, { FVTT_HEADLESS_IDLE_SEC: '999999' }));
    assert.throws(() => saveBridgeSettings(envPath, { FVTT_URL: 'ftp://example.com' }));
  } finally {
    for (const k of savedKeys) {
      if (prev[k] === undefined) delete process.env[k]; else process.env[k] = prev[k];
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

test('hub: auto-launches headless session on NO_SESSION RPC and supports /headless start/stop', async () => {
  const dir = makeTmpDir();
  const envPath = join(dir, '.env');
  const mockScript = join(dir, 'mock-headless.mjs');
  const savedKeys = [
    'FVTT_HEADLESS_USER',
    'FVTT_HEADLESS_ROLE',
    'FVTT_AUTO_HEADLESS_LOGIN',
    'FVTT_SSH_TARGET',
    'FVTT_PLAYER_PASSWORD',
  ];
  const prev = Object.fromEntries(savedKeys.map((k) => [k, process.env[k]]));
  writeFileSync(mockScript, `
const args = process.argv.slice(2);
const val = (flag) => {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : '';
};
const hubUrl = val('--hub');
const token = val('--token');
const user = val('--user') || 'mcp-api';
const role = val('--role') === 'player' ? 'player' : 'gm';
const ws = new WebSocket(token ? hubUrl + '?token=' + encodeURIComponent(token) : hubUrl);
ws.addEventListener('open', () => {
  ws.send(JSON.stringify({
    type: 'hello',
    token,
    protocolVersion: 1,
    session: { role, isGM: role === 'gm', userName: user, worldId: 'newwo' },
  }));
});
ws.addEventListener('message', (ev) => {
  const msg = JSON.parse(String(ev.data));
  if (msg.type === 'rpc_request') {
    if (msg.action === 'player.logout') {
      ws.send(JSON.stringify({ type: 'rpc_response', id: msg.id, ok: true, result: { bye: true } }));
      ws.close();
      process.exit(0);
    }
    ws.send(JSON.stringify({
      type: 'rpc_response',
      id: msg.id,
      ok: true,
      result: { action: msg.action, user, role, passedRole: val('--role') },
    }));
  }
});
setInterval(() => {}, 1000);
`, 'utf8');

  writeFileSync(envPath, [
    'FVTT_HEADLESS_USER=mcp-api',
    'FVTT_HEADLESS_ROLE=auto',
    'FVTT_AUTO_HEADLESS_LOGIN=true',
    'FVTT_SSH_TARGET=',
  ].join('\n') + '\n', 'utf8');

  const hub = await startHub({
    port: 0,
    dataDir: dir,
    envFilePath: envPath,
    playerScriptPath: mockScript,
    disableAutoTunnel: true,
    disableAutoHeadless: false,
  });
  try {
    // 首次 RPC 在会话为空时应自动唤醒无头会话并重试成功
    const rpcRes = await (await fetch(`${hub.url}/rpc`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'world.status' }),
    })).json();
    assert.equal(rpcRes.ok, true);
    assert.equal(rpcRes.autoLaunched || rpcRes.result.user === 'mcp-api', true);
    assert.equal(rpcRes.result.user, 'mcp-api');
    assert.equal(rpcRes.result.role, 'gm');
    assert.equal(rpcRes.result.passedRole, 'auto');

    // 再次 /headless/start 应复用已有会话不重复拉起
    const reuse = await (await fetch(`${hub.url}/headless/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    })).json();
    assert.equal(reuse.ok, true);
    assert.equal(reuse.alreadyConnected, true);

    const stBefore = await (await fetch(`${hub.url}/headless/status`)).json();
    assert.equal(stBefore.ok, true);
    assert.equal(stBefore.headless.managed.length, 1);

    const stopped = await (await fetch(`${hub.url}/headless/stop`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    })).json();
    assert.equal(stopped.ok, true);
    assert.equal(stopped.stoppedCount, 1);
  } finally {
    await hub.close();
    for (const k of savedKeys) {
      if (prev[k] === undefined) delete process.env[k]; else process.env[k] = prev[k];
    }
    rmSync(dir, { recursive: true, force: true });
  }
});
